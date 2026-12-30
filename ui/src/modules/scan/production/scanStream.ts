import { studioFetch } from '../../../engine/studio'
import { Box3, Vector3, type Camera, type Scene } from 'three'
import { densityPolicy, detailFrustum, insideCut } from './cloudDensity'
import { useClip3d } from '@lapin/viewport/section3d'
import { pointBudget, PointCloudLayer, type Tile, type Hierarchy, type NodeRow } from '@lapin/viewport/pointClouds3d'
import type { DisplayQuality, LodCamera } from '@lapin/viewport/lod'
import { checkDirectPath } from '../workCopy'
import { paintBlock, readLayers, readSamples, useCloudOverlay } from './cloudOverlay'
import { placedBox, placePoints, type Placements } from './surveyPlacement'
import type { ScanSource } from './types'

type Index = { min:number[]; step:number[]; size:number; intensityRange:[number,number]; nodes:[string,number][] }
type Station = { source:ScanSource; placement?:number[]; rev:string; limit:number }
type Resource = Station & { tree:Hierarchy; tiles?:{url:string;index:Index;counts:Map<string,number>}; missing?:boolean }
export type Stream = { project:string; resources:Map<string,Resource>; sync?:()=>void }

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

// Present a failed station as a single leaf, preserving the same placement,
// picking and clipping as its neighbours. Fetch its preview only when in view.
function sampled(station:Station):Resource {
  const {source,placement,limit,rev}=station
  const scan=source.scan!
  const b=placedBox(scan.bounds,placement)
  const count=Math.min(limit,scan.samples)
  return {source,placement,limit,rev:rev+'/sample/'+count,tree:{
    id:source.id,box:b,core:scan.core&&placedBox(scan.core,placement),points:count,
    nodes:[['r',count,b[0],b[1],b[2],b[3],b[4],b[5],0]],color:scan.hasColor,
    intensity:true,classification:false,intensityRange:[0,255]
  }}
}
async function sampleTile(project:string,r:Resource,signal:AbortSignal):Promise<Tile>{
  const {source,tree,placement}=r
  const n=source.scan!.samples
  const data=await readSamples(project,source.id,n,signal)
  const xyz=new Float32Array(data),rgba=new Uint8Array(data)
  const count=tree.points,positions=new Float32Array(count*3),colors=new Int32Array(count),values=new Int32Array(count)
  for(let i=0;i<count;i++){
    const k=4*Math.floor(i*n/count),c=k*4+12
    positions[3*i]=xyz[k];positions[3*i+1]=xyz[k+1];positions[3*i+2]=xyz[k+2]
    colors[i]=rgba[c]<<16|rgba[c+1]<<8|rgba[c+2]
    values[i]=rgba[c+3]
  }
  if(placement)placePoints(positions,3,placement)
  return {link:source.id,name:'r',positions,colors,values}
}
export async function readDisplay(project:string,draft:string|undefined,sources:ScanSource[],signal:AbortSignal,
  report:(msg:string)=>void,placements?:Placements,previous?:Stream) {
  const large=sources.some(s=>s.scan!.points>s.scan!.samples)||sources.reduce((n,s)=>n+s.scan!.points,0)>2_000_000
  if(!large)return readLayers(project,draft,sources,signal,report,placements)
  if(draft)await checkDirectPath(project,draft)
  const rows:Resource[]=[]
  let next=0
  async function worker(){
    while(next<sources.length){
      signal.throwIfAborted()
      const i=next++,source=sources[i],placement=placements?.get(source.id)
      const rev=JSON.stringify([source.id,source.previewId,source.revision,source.bytes,source.output,source.scan,placement])
      const station={source,placement,rev,limit:Math.floor(2_000_000/sources.length)}
      const cached=previous?.resources.get(source.id)
      if(source.tilesMissing){rows[i]=sampled(station);continue}
      if(cached?.tiles&&cached.rev===rev){rows[i]={...cached,limit:station.limit};continue}
      const url='/api/projects/'+project+'/scans/'+source.id+'/tiles'
      try{
        const index:Index=await (await request(url,signal)).json()
        rows[i]={...station,tree:hierarchy(index,source,placement),tiles:{url,index,counts:new Map(index.nodes)}}
      }catch{
        signal.throwIfAborted()
        rows[i]=sampled(station)
      }
    }
  }
  await Promise.all(Array.from({length:Math.min(4,sources.length)},worker))
  return {project,resources:new Map(rows.map(r=>[r.source.id,r]))} as Stream
}

async function fetchTiles(r:Resource,names:string[],signal:AbortSignal) {
  const {url,index,counts}=r.tiles!
  const res=await request(url+'?nodes='+names.join(','),signal)
  const data=await res.arrayBuffer()
  signal.throwIfAborted()
  const tiles=unpack(r.source.id,names,data,index,counts,r.placement)
  await Promise.all(tiles.map(async tile=>{
    const digest=await crypto.subtle.digest('SHA-256',tile.positions.buffer as ArrayBuffer)
    tile.order=Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('')
  }))
  signal.throwIfAborted()
  return tiles
}

// Walk every indexed node exactly once, independently of camera and display LOD.
export async function* surveyBatches(stream:Stream,signal:AbortSignal,order?:Map<string,string>) {
  const snapshot=stream.resources
  for(const r of snapshot.values()){
    if(!r.tiles||r.missing)throw Error('需要完整的点云索引，请在工程设置中重建异常项。')
    const nodes=r.tiles.index.nodes
    let at=0
    while(at<nodes.length){
      if(stream.resources!==snapshot||stream.resources.get(r.source.id)!==r)throw Error('点云已更新，请重新计算。')
      const names:string[]=[]
      let count=0
      while(at<nodes.length&&names.length<12&&count<250000){
        const [name,n]=nodes[at++]
        names.push(name)
        count+=n
      }
      const tiles=await fetchTiles(r,names,signal)
      const xyz=new Float32Array(count*3)
      let offset=0
      const ranges=tiles.map(tile=>{
        const start=offset
        xyz.set(tile.positions,start)
        offset+=tile.positions.length
        const key=tile.link+'/'+tile.name
        order?.set(key,tile.order!)
        return {key,start:start/3,end:offset/3}
      })
      yield {xyz,ranges}
    }
  }
}

export function mountStream(scene:Scene,host:HTMLElement|null,stream:Stream,standalone:boolean,invalidate:()=>void) {
  const abort=new AbortController()
  const layer=new PointCloudLayer({
    status:async()=>({state:'ready'}),
    hierarchy:async id=>stream.resources.get(id)?.tree??null,
    tiles:async(id,names)=>{
      const r=stream.resources.get(id)
      if(!r||r.missing)return []
      try {
        if(!r.tiles)return [await sampleTile(stream.project,r,abort.signal)]
        return await fetchTiles(r,names,abort.signal)
      } catch {
        // Ignore late failures from removed/replaced stations and concurrent batches.
        const current=stream.resources.get(id)
        if(!abort.signal.aborted&&current?.rev===r.rev&&!current.missing){
          stream.resources.set(id,current.tiles?sampled(current):{...current,missing:true})
          sync()
        }
        return []
      }
    },
  },invalidate)
  const bounds=new Box3(), extent=new Box3()
  const stats=new Map<string,{drawn:number;wanted:number;limited:boolean}>()
  const sync=()=>{
    const {resources}=stream
    const issues=new Map<string,'sample'|'missing'>()
    bounds.makeEmpty()
    extent.makeEmpty()
    stats.clear()
    for(const [id,{tree,tiles,missing}] of resources){
      if(!tiles)issues.set(id,missing?'missing':'sample')
      if(missing)continue
      extent.union(new Box3(new Vector3(...tree.box.slice(0,3)),new Vector3(...tree.box.slice(3))))
      const b=tree.core??tree.box
      bounds.union(new Box3(new Vector3(...b.slice(0,3)),new Vector3(...b.slice(3))))
    }
    scene.userData.surveyExtent=extent
    if(standalone)scene.userData.lapinSurveyFit=bounds.isEmpty()?undefined:bounds
    useCloudOverlay.setState({issues})
    styleLayer()
  }
  const tints=new Map<string,(name:string,order?:string)=>ReturnType<typeof paintBlock>>()
  const styleLayer=()=>{
    const {style,fit}=useCloudOverlay.getState()
    const painting=fit?.cloud===stream
    if(painting)for(const id of stream.resources.keys()){
      if(!tints.has(id))tints.set(id,(name,order)=>paintBlock(fit,id+'/'+name,3,order))
    }
    layer.sync([...stream.resources.values()].filter(r=>!r.missing).map(({source,rev})=>({
      id:source.id,rev,shown:true,halftone:false,hiddenClasses:[],pointSize:style.size,
      colorMode:painting?'rgb':style.color==='height'?'elevation':style.color==='intensity'?'intensity':'rgb',
      overlay:{opacity:style.opacity,through:style.through,mono:!painting&&style.color==='mono',
        tint:painting?tints.get(source.id):undefined},
    })))
  }
  stream.sync=sync
  const stop=useCloudOverlay.subscribe((s,prev)=>{
    if(s.fit!==prev.fit)tints.clear()
    if(s.style!==prev.style||s.fit!==prev.fit)styleLayer()
    if(s.density!==prev.density||s.limit!==prev.limit||s.focus!==prev.focus)invalidate()
  })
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
    if(stats.size!==layer.group.children.length)return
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
    delete stream.sync
    abort.abort()
    clearTimeout(settle)
    stop()
    delete scene.userData.lapinSurveyUpdate
    if(scene.userData.surveyExtent===extent)delete scene.userData.surveyExtent
    if(scene.userData.lapinSurveyFit===bounds)delete scene.userData.lapinSurveyFit
    scene.remove(layer.group)
    layer.dispose()
    invalidate()
  }
}
