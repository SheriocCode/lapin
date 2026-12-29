import { studioFetch } from '../../../engine/studio'
import { Box3, Vector3, type Camera, type Scene } from 'three'
import { densityPolicy, detailFrustum, insideCut } from './cloudDensity'
import { useClip3d } from '@lapin/viewport/section3d'
import { pointBudget, PointCloudLayer, type Tile, type Hierarchy, type NodeRow } from '@lapin/viewport/pointClouds3d'
import type { DisplayQuality, LodCamera } from '@lapin/viewport/lod'
import { checkDirectPath } from '../workCopy'
import { readLayers, useCloudOverlay } from './cloudOverlay'
import { placedBox, placePoints, type Placements } from './surveyPlacement'
import type { ScanSource } from './types'

type Index = { min:number[]; step:number[]; size:number; intensityRange:[number,number]; nodes:[string,number][] }
type Resource = { url:string; index:Index; tree:Hierarchy; counts:Map<string,number>; placement?:number[] }
export type Stream = { resources:Map<string,Resource>; fallback:(id:string)=>void }

// Same cube ordering and grid spacing as Lapin.PointClouds.PointStore v1.
export function hierarchy(index:Index,s:ScanSource,placement?:number[]):Hierarchy {
  const scan=s.scan!
  const nodes=index.nodes.map(([name,count]):NodeRow=>{
    let [x,y,z]=index.min, size=index.size
    for (const ch of name.slice(1)) {
      const k=Number(ch)
      size/=2
      if(k&4)x+=size
      if(k&2)y+=size
      if(k&1)z+=size
    }
    return [name,count,...placedBox([x,y,z,x+size,y+size,z+size],placement),size/128]
  })
  return {id:s.id,nodes,points:scan.points,box:placedBox(scan.bounds,placement),core:scan.core&&placedBox(scan.core,placement),intensityRange:index.intensityRange,
    color:scan.hasColor,intensity:true,classification:true}
}

export function unpack(id:string,names:string[],data:ArrayBuffer,index:Index,counts:Map<string,number>,placement?:number[]):Tile[] {
  let at=0
  const bytes=new DataView(data)
  const tiles=names.map(name=>{
    const n=counts.get(name)
    if(n===undefined||at+18*n>data.byteLength)throw Error('分块不完整')
    const positions=new Float32Array(3*n), colors=new Int32Array(n), values=new Int32Array(n)
    for(let i=0;i<n;i++){
      const rgb=at+12*n+3*i
      for(let j=0;j<3;j++)positions[3*i+j]=index.min[j]+bytes.getInt32(at+12*i+4*j,true)*index.step[j]
      colors[i]=bytes.getUint8(rgb)<<16|bytes.getUint8(rgb+1)<<8|bytes.getUint8(rgb+2)
      values[i]=bytes.getUint16(at+15*n+2*i,true)|bytes.getUint8(at+17*n+i)<<16
    }
    if(placement)placePoints(positions,3,placement)
    at+=18*n
    return {link:id,name,positions,colors,values}
  })
  if(at!==data.byteLength)throw Error('分块记录长度不匹配')
  return tiles
}

async function request(url:string,signal:AbortSignal) {
  const res=await studioFetch(url,{mode:'same-origin',cache:'no-store',redirect:'error',signal})
  if(!res.ok) throw Error('无法读取本机分块索引')
  return res
}

export async function readDisplay(project:string,draft:string|undefined,sources:ScanSource[],signal:AbortSignal,
  report:(msg:string)=>void,fallback:(id:string)=>void,previewOnly:boolean,placements?:Placements) {
  const large=sources.some(s=>s.scan!.points>s.scan!.samples)||sources.reduce((n,s)=>n+s.scan!.points,0)>2_000_000
  if(large&&!previewOnly){
    if(draft)await checkDirectPath(project,draft)
    const resources=new Map<string,Resource>()
    for(const s of sources){
      try {
        const url='/api/projects/'+project+'/scans/'+s.id+'/tiles'
        const index:Index=await (await request(url,signal)).json()
        const placement=placements?.get(s.id)
        if(placements&&!placement)throw Error('本稿缺少该站的坐标变换。')
        resources.set(s.id,{url,index,tree:hierarchy(index,s,placement),counts:new Map(index.nodes),placement})
      } catch {
        signal.throwIfAborted()
        fallback(s.id)
        return
      }
    }
    return {resources,fallback}
  }
  return readLayers(project,draft,sources,signal,report,placements)
}

export function mountStream(scene:Scene,host:HTMLElement|null,stream:Stream,standalone:boolean,invalidate:()=>void) {
  const {resources}=stream
  const abort=new AbortController()
  const layer=new PointCloudLayer({
    status:async()=>({state:'ready'}),
    hierarchy:async id=>resources.get(id)!.tree,
    tiles:async(id,names)=>{
      const source=resources.get(id)!
      try {
        const res=await request(source.url+'?nodes='+names.join(','),abort.signal)
        const data=await res.arrayBuffer()
        abort.signal.throwIfAborted()
        return unpack(id,names,data,source.index,source.counts,source.placement)
      } catch {
        if(!abort.signal.aborted){abort.abort();stream.fallback(id)}
        return []
      }
    },
  },invalidate)
  const bounds=new Box3()
  for(const {tree} of resources.values()){
    const b=tree.core??tree.box
    bounds.union(new Box3(new Vector3(...b.slice(0,3)),new Vector3(...b.slice(3))))
  }
  if(standalone) scene.userData.lapinSurveyFit=bounds
  const sync=()=>{
    const style=useCloudOverlay.getState().style
    layer.sync([...resources.keys()].map(id=>({
      id,rev:id,shown:true,halftone:false,hiddenClasses:[],pointSize:style.size,
      colorMode:style.color==='height'?'elevation':style.color==='intensity'?'intensity':'rgb',
      overlay:{opacity:style.opacity,through:style.through,mono:style.color==='mono'},
    })))
  }
  const stop=useCloudOverlay.subscribe((s,prev)=>{
    if(s.style!==prev.style)sync()
    if(s.density!==prev.density||s.limit!==prev.limit||s.focus!==prev.focus)invalidate()
  })
  const stats=new Map<string,{drawn:number;wanted:number;limited:boolean}>()
  layer.onStatus=(id,state)=>{
    if(state.drawn!=null)stats.set(id,{drawn:state.drawn,wanted:state.wanted??0,limited:!!state.limited})
  }
  let last='',settle:ReturnType<typeof setTimeout>|undefined
  scene.userData.lapinSurveyUpdate=(camera:Camera,lod:LodCamera,quality:DisplayQuality,ratio:number,moving=false)=>{
    if(abort.signal.aborted)return
    if(moving){
      clearTimeout(settle)
      settle=setTimeout(()=>{settle=undefined;invalidate()},180)
    }
    const {density,limit,focus}=useCloudOverlay.getState()
    const region=focus&&focus!=='draw'?detailFrustum(camera,focus):undefined
    const active=moving||settle!==undefined
    const policy=densityPolicy(region&&density!=='custom'?'full':density,limit,pointBudget(quality),active)
    const {planes}=useClip3d.getState()
    layer.setPixelRatio(ratio)
    layer.update(camera,lod,quality,false,{...policy,intersects:planes.length||region?
      box=>(!region||region.intersectsBox(box))&&insideCut(box,planes):undefined})
    if(stats.size!==resources.size)return
    let count=0,wanted=0,limited=false
    for(const row of stats.values()){count+=row.drawn;wanted+=row.wanted;limited||=row.limited}
    const detail={budget:policy.budget,full:policy.full,moving:active,wanted,limited}
    const key=[count,wanted,limited,active,policy.budget,policy.full].join('/')
    if(last===key)return
    last=key
    if(host)host.dataset.directCloud=String(count)
    useCloudOverlay.setState({drawn:count,detail})
  }
  layer.group.name='astra-scan-preview'
  scene.add(layer.group)
  sync()
  return ()=>{
    abort.abort()
    clearTimeout(settle)
    stop()
    delete scene.userData.lapinSurveyUpdate
    if(scene.userData.lapinSurveyFit===bounds)delete scene.userData.lapinSurveyFit
    scene.remove(layer.group)
    layer.dispose()
    invalidate()
  }
}
