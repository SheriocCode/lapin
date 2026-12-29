import type { RelationDetail } from './relationChanges'
import { useLayoutEffect } from 'react'
import { create } from 'zustand'
import { BufferGeometry, DoubleSide, EdgesGeometry, Float32BufferAttribute, Group, LineBasicMaterial,
  LineSegments, Mesh, MeshBasicMaterial, Uint32BufferAttribute, type Scene } from 'three'
import type { Overlay3DProps } from '@lapin/platform/module'
import { setLooks, type Look } from '@lapin/platform/looks'
import { useUi } from '@lapin/app/store'
import { engine, useSession } from '@lapin/engine/session'
import { useCamera } from '@lapin/viewport/camera'
import { showChanges } from '../agentState'
import type { DirectDraft, Project } from './types'
import { api } from './runtime'

export type Measurement={key:string;before:number|number[];after:number|number[]}
export type Part={
  id:string;name:string;type:string;geometryOnly?:boolean;at?:number;fields?:string[]
  values?:Measurement[];openingValues?:Measurement[];host?:string;fill?:string;focusId?:string
}
type Original={id:string;positions:number[]|Float32Array;indices:number[]|Int32Array}
export type Diff=Record<'added'|'changed'|'removed',Part[]>&{
  other?:(Part&{change:"added"|"changed"|"removed"})[]
  relationDetails?:RelationDetail[]
  relations:{added:number;changed:number;removed:number;rekeyed?:number}
  metadata?:{added:number;changed:number;removed:number}
  views?:{id:string;name:string;change:'added'|'changed'|'removed';previousName?:string|null}[]
  preview?:Original[]|null
  // Substitute only the parts of the selected version that differ from the open file.
  replacement?:{hidden:string[];meshes:Original[]}
}
export type Mode='before'|'delta'|'after'
export type Pair={history?:boolean;version:number;path:string;mounted:string;before:string;after:string;mode:Mode;only:boolean;diff?:Diff;error?:string;primary?:Diff;relatedRows?:Part[];showRelated?:boolean}
export const usePair=create<{pair?:Pair}>(()=>({}))
export function updatePair(change:Partial<Pick<Pair,'only'|'mode'|'showRelated'>>){
  const {pair}=usePair.getState()
  if(pair)usePair.setState({pair:{...pair,...change}})
}
export function workingBase(p:Project,d:DirectDraft,head=p.versions.at(-1)){
  return {survey:p.id,draft:d.id,base:head?.number??0,digest:head?.digest??d.revision?.hash??d.hash,revision:!!d.revision}
}
let request:AbortController|undefined
export function endPair(){
  request?.abort()
  usePair.setState({pair:undefined})
}
export const baseline='@baseline'
export const working='@working'
export function comparisonBase(p:Project){
  return p.versions.at(-1)?.directId??baseline
}
// The engine preview includes derived meshes (e.g. a wall cut by a door).
// The engine has already excluded equivalent surfaces. Show related changes by default.
export function splitPreview(diff:Diff,live:Diff){
  const direct=new Set([...live.added,...live.changed,...live.removed].flatMap(p=>[p.id,p.focusId]))
  const relatedRows=diff.changed.filter(p=>p.geometryOnly&&!direct.has(p.id)&&!p.openingValues?.length)
  if(!relatedRows.length)return {}
  const derived=new Set(relatedRows.map(p=>p.id))
  const primary={...diff,changed:diff.changed.filter(p=>!derived.has(p.id)),
    preview:diff.preview?.filter(p=>!derived.has(p.id))??diff.preview}
  return {primary,relatedRows,showRelated:true}
}
export function renderDiff(pair:Pair){
  // Full before must show the actual original meshes, even with derived highlights off.
  return pair.showRelated||pair.mode==='before'&&!pair.only?pair.diff:pair.primary??pair.diff
}
export async function compareWith(p:Project,d:DirectDraft,selection?:{before:string;after:string},live?:Diff) {
  const before=selection?.before??comparisonBase(p)
  const after=selection?.after??working
  if(!before||before===after)return
  if(selection&&![before,after].every(id=>p.versions.some(v=>v.directId===id)))return
  const path=useSession.getState().doc?.path
  if(!path)return
  const version=useSession.getState().version
  endPair()
  const controller=request=new AbortController()
  const pair:Pair={version,path,mounted:d.id,before,after,history:!!selection,only:false,mode:'delta'}
  usePair.setState({pair})
  showChanges()
  try{
    const preview=(head?:Project['versions'][number])=>engine.call<Diff>('project.changes',{
      path,...workingBase(p,d,head),preview:true})
    const diff=await (selection?api<Diff>('direct/compare',{project:p.id,before,after},controller.signal):preview())
    controller.signal.throwIfAborted()
    if(selection){
      const right=await preview(p.versions.find(v=>v.directId===after))
      if(!right.preview)throw Error('所选版本与当前模型差异过大，无法生成三维预览。')
      diff.replacement={hidden:[...right.added,...right.changed].map(x=>x.id),meshes:right.preview}
    }
    if(selection&&!diff.preview)throw Error('版本差异过大，无法生成三维预览。')
    if(!controller.signal.aborted)usePair.setState({pair:{...pair,diff,...(live?splitPreview(diff,live):{})}})
  }catch(e){
    if(!controller.signal.aborted)usePair.setState({pair:{...pair,error:e instanceof Error?e.message:'无法比较这两稿。'}})
  }
}
export const palette={added:'#16bfa3',changed:'#f09a32',removed:'#ee5465'}
export function comparisonLooks(diff:Diff,ids:Iterable<string>,mode:Mode,only:boolean){
  const looks:Record<string,Look>=Object.create(null)
  if(only)for(const id of ids)looks[id]={hidden:true}
  if(mode!=='after'||only)for(const group of ['added','changed'] as const)
    for(const item of diff[group])looks[item.id]=mode==='before'?{hidden:true}:mode==='delta'?{color:palette[group]}:{}
  for(const id of diff.replacement?.hidden??[])looks[id]={hidden:true}
  return looks
}

// Attach originals once per comparison. Switching sides doesn't touch the
// document, selection, camera or undo stack. Originals never intercept picks.
export function originals(scene:Scene,items:Original[],diff?:Diff){
  const highlights=new Map<string,MeshBasicMaterial>()
  const added=new MeshBasicMaterial({color:palette.added,side:DoubleSide})
  const changed=new MeshBasicMaterial({color:palette.changed,side:DoubleSide})
  for(const item of diff?.added??[])highlights.set(item.id,added)
  for(const item of diff?.changed??[])highlights.set(item.id,changed)
  const layer=new Group()
  layer.name='astra-originals'
  const surface=new MeshBasicMaterial({color:'#d3d1ca',side:DoubleSide,polygonOffset:true,polygonOffsetFactor:1,polygonOffsetUnits:1})
  const ink=new LineBasicMaterial({color:'#48433b'})
  const ghost=new MeshBasicMaterial({color:palette.removed,side:DoubleSide,transparent:true,opacity:.22,depthWrite:false})
  const outline=new LineBasicMaterial({color:palette.removed,transparent:true,opacity:.95})
  const parts=[...items,...(diff?.replacement?.meshes??[])].map((item,index)=>{
    const g=new BufferGeometry()
    g.setAttribute('position',new Float32BufferAttribute(item.positions,3))
    // Native previews use LPF1 typed buffers. Three only wraps plain arrays in setIndex.
    g.setIndex(new Uint32BufferAttribute(item.indices,1))
    const body=new Mesh(g,surface)
    const lines=new LineSegments(new EdgesGeometry(g,20),ink)
    body.raycast=lines.raycast=()=>undefined
    layer.add(body,lines)
    return {body,lines,right:index>=items.length,highlight:highlights.get(item.id)}
  })
  scene.add(layer)
  return {
    display(mode:Mode,only=false){
      layer.visible=mode!=='after'||!!diff?.replacement
      for(const {body,lines,right,highlight} of parts){
        if(right){
          body.visible=lines.visible=highlight?mode!=='before':!only
          body.material=mode==='delta'&&highlight?highlight:surface
          continue
        }
        body.visible=lines.visible=mode!=='after'
        body.material=mode==='before'?surface:ghost
        lines.material=mode==='before'?ink:outline
      }
    },
    dispose(){
      scene.remove(layer)
      for(const {body,lines} of parts){body.geometry.dispose();lines.geometry.dispose()}
      for(const m of [surface,ink,ghost,outline,added,changed])m.dispose()
    }
  }
}

export function Revision3D({scene,canvas,invalidate}:Overlay3DProps) {
  const path=useSession(s=>s.doc?.path)
  const version=useSession(s=>s.version)
  const active=useUi(s=>s.view==='3d')
  const diff=usePair(s=>active&&s.pair?.version===version&&s.pair.path===path?renderDiff(s.pair):undefined)
  useLayoutEffect(()=>{
    if(!scene||!diff)return
    let frame=0,release:(()=>void)|undefined
    const attach=()=>{
      if(!scene.current){frame=requestAnimationFrame(attach);return}
      const host=canvas.current
      const meshes=originals(scene.current,diff.preview??[],diff)
      const show=()=>{
        const pair=usePair.getState().pair
        if(!pair||renderDiff(pair)!==diff)return
        meshes.display(pair.mode,pair.only)
        if(host)host.dataset.astraCompare=pair.mode
        invalidate?.current?.()
      }
      show()
      const off=usePair.subscribe(show)
      release=()=>{off();meshes.dispose();if(host)delete host.dataset.astraCompare;invalidate?.current?.()}
    }
    attach()
    return ()=>{cancelAnimationFrame(frame);release?.()}
  },[scene,canvas,diff,invalidate])
  return null
}

export function useComparisonLooks(pair?:Pair){
  const nodes=useSession(s=>s.nodes)
  useLayoutEffect(()=>{
    const diff=pair&&renderDiff(pair)
    if(!pair||!diff)return
    setLooks('astra-compare',comparisonLooks(diff,nodes.keys(),pair.mode,pair.only))
    return ()=>setLooks('astra-compare',{})
  },[pair,nodes])
}

export function frameChanges(diff:Diff,focus?:string) {
  const api=useCamera.getState().api
  if(!api?.fitBox)return
  const ids=[...diff.added,...diff.changed].map(x=>x.id).filter(id=>!focus||focus===id)
  const hidden=new Set(diff.replacement?.hidden)
  const visible=ids.filter(id=>!hidden.has(id))
  const box=visible.length?api.boxOf?.(visible):null
  const min=box?{...box.min}:{x:Infinity,y:Infinity,z:Infinity}
  const max=box?{...box.max}:{x:-Infinity,y:-Infinity,z:-Infinity}
  const targets=new Set(ids)
  const replacements=diff.replacement?.meshes.filter(m=>targets.has(m.id))??[]
  for(const {id,positions:v} of [...(diff.preview??[]),...replacements]){
    if(focus&&focus!==id)continue
    for(let i=0;i<v.length;i+=3){
      min.x=Math.min(min.x,v[i]);min.y=Math.min(min.y,v[i+1]);min.z=Math.min(min.z,v[i+2])
      max.x=Math.max(max.x,v[i]);max.y=Math.max(max.y,v[i+1]);max.z=Math.max(max.z,v[i+2])
    }
  }
  if(Number.isFinite(min.x)){
    if(useCamera.getState().ortho)api.setOrtho(true,{zoom:1})
    api.fitBox({min,max})
  }
}
