import { useLayoutEffect } from 'react'
import { create } from 'zustand'
import { BufferGeometry, DoubleSide, EdgesGeometry, Float32BufferAttribute, Group, LineBasicMaterial,
  LineSegments, Mesh, MeshBasicMaterial, type Scene } from 'three'
import type { Overlay3DProps } from '@lapin/platform/module'
import { setLooks, type Look } from '@lapin/platform/looks'
import { useUi } from '@lapin/app/store'
import { useSession } from '@lapin/engine/session'
import { useCamera } from '@lapin/viewport/camera'
import { showAstra } from '../agentState'
import type { DirectDraft, Project } from './types'
import { api } from './runtime'

type Part={id:string;name:string;type:string;geometryOnly?:boolean}
type Original={id:string;positions:number[];indices:number[]}
export type Diff=Record<'added'|'changed'|'removed',Part[]>&{
  relations:{added:number;changed:number;removed:number}
  views?:{id:string;name:string;change:'added'|'changed'|'removed';previousName?:string|null}[]
  preview?:Original[]|null
}
export type Mode='before'|'delta'|'after'
export type Pair={path:string;before:string;after:string;mode:Mode;only:boolean;diff?:Diff;error?:string}
export const usePair=create<{pair?:Pair}>(()=>({}))
export function updatePair(change:Partial<Pick<Pair,'only'|'mode'>>){
  const {pair}=usePair.getState()
  if(pair)usePair.setState({pair:{...pair,...change}})
}
// One mounted document, one frozen delivery. Switching display modes or
// reopening the review panel must not start another native comparison.
let loaded:{key:string;result:Promise<Diff>}|undefined
export function forgetDelivery(){loaded=undefined}
export function delivery(p:Project,d:DirectDraft){
  const key=JSON.stringify([p.id,d.id,d.revision?.hash,d.hash])
  if(loaded?.key===key)return loaded.result
  const result=api<Diff>('direct/diff',{project:p.id,id:d.id})
  loaded={key,result}
  result.catch(()=>{if(loaded?.result===result)loaded=undefined})
  return result
}
let request:AbortController|undefined
export function endPair(){
  request?.abort()
  usePair.setState({pair:undefined})
}
export const baseline='@baseline'
export function options(p:Project,d:DirectDraft) {
  const drafts=(p.direct??[]).filter(x=>x.id!==d.id&&x.status==='ready'&&x.hash&&x.sourceHash&&x.sourceHash===d.sourceHash)
  const parent=drafts.find(x=>x.id===d.revision?.id)
  const frozen=d.revision&&(parent?.hash!==d.revision.hash)
  const suggested=d.revision?(frozen?baseline:parent!.id):(drafts.find(x=>x.started<=d.started)??drafts.at(-1))?.id
  return {drafts,frozen,suggested}
}
export async function compareWith(p:Project,d:DirectDraft,before:string) {
  const path=useSession.getState().doc?.path
  if(!path||useSession.getState().doc?.dirty)return
  endPair()
  const controller=request=new AbortController()
  const pair:Pair={path,before,after:d.id,only:false,mode:'delta'}
  usePair.setState({pair})
  showAstra()
  try{
    const ctx=await api<{hash:string}>('direct/context',{project:p.id,id:d.id},controller.signal)
    if(ctx.hash!==d.hash)throw Error('当前副本有已保存的人工修改，请先将编辑另存为待审稿。')
    const diff=await (before===baseline||(before===d.revision?.id&&d.revision.hash===p.direct?.find(x=>x.id===before)?.hash)
      ?delivery(p,d)
      :api<Diff>('direct/compare',{project:p.id,before,after:d.id},controller.signal))
    if(!controller.signal.aborted)usePair.setState({pair:{...pair,diff}})
  }catch(e){
    if(!controller.signal.aborted)usePair.setState({pair:{...pair,error:e instanceof Error?e.message:'无法比较这两稿。'}})
  }
}
export const palette={added:'#16bfa3',changed:'#f09a32',removed:'#ee5465'}
export function comparisonLooks(diff:Diff,ids:Iterable<string>,mode:Mode,only:boolean){
  const looks:Record<string,Look>=Object.create(null)
  if(only)for(const id of ids)looks[id]={hidden:true}
  if(mode==='after'&&!only)return looks
  for(const group of ['added','changed'] as const)
    for(const item of diff[group])looks[item.id]=mode==='before'?{hidden:true}:mode==='delta'?{color:palette[group]}:{}
  return looks
}

// Attach originals once per comparison. Switching sides doesn't touch the
// document, selection, camera or undo stack. Originals never intercept picks.
export function originals(scene:Scene,items:Original[]){
  const layer=new Group()
  layer.name='astra-originals'
  const surface=new MeshBasicMaterial({color:'#d3d1ca',side:DoubleSide,polygonOffset:true,polygonOffsetFactor:1,polygonOffsetUnits:1})
  const ink=new LineBasicMaterial({color:'#48433b'})
  const ghost=new MeshBasicMaterial({color:palette.removed,side:DoubleSide,transparent:true,opacity:.22,depthWrite:false})
  const outline=new LineBasicMaterial({color:palette.removed,transparent:true,opacity:.95})
  const parts=items.map(item=>{
    const g=new BufferGeometry()
    g.setAttribute('position',new Float32BufferAttribute(item.positions,3))
    g.setIndex(item.indices)
    const body=new Mesh(g,surface)
    const lines=new LineSegments(new EdgesGeometry(g,20),ink)
    body.raycast=lines.raycast=()=>undefined
    layer.add(body,lines)
    return {body,lines}
  })
  scene.add(layer)
  return {
    display(mode:Mode){
      layer.visible=mode!=='after'
      for(const {body,lines} of parts){
        body.material=mode==='before'?surface:ghost
        lines.material=mode==='before'?ink:outline
      }
    },
    dispose(){
      scene.remove(layer)
      for(const {body,lines} of parts){body.geometry.dispose();lines.geometry.dispose()}
      for(const m of [surface,ink,ghost,outline])m.dispose()
    }
  }
}

export function Revision3D({scene,canvas,invalidate}:Overlay3DProps) {
  const path=useSession(s=>s.doc?.path)
  const dirty=useSession(s=>s.doc?.dirty)
  const active=useUi(s=>s.view==='3d')
  const diff=usePair(s=>active&&!dirty&&s.pair?.path===path?s.pair?.diff:undefined)
  useLayoutEffect(()=>{
    if(!scene||!diff)return
    let frame=0,release:(()=>void)|undefined
    const attach=()=>{
      if(!scene.current){frame=requestAnimationFrame(attach);return}
      const host=canvas.current
      const meshes=originals(scene.current,diff.preview??[])
      const show=()=>{
        const pair=usePair.getState().pair
        if(pair?.diff!==diff)return
        meshes.display(pair.mode)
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
    if(!pair?.diff)return
    setLooks('astra-compare',comparisonLooks(pair.diff,nodes.keys(),pair.mode,pair.only))
    return ()=>setLooks('astra-compare',{})
  },[pair,nodes])
}

export function frameChanges(diff:Diff,focus?:string) {
  const api=useCamera.getState().api
  if(!api?.fitBox)return
  const ids=[...diff.added,...diff.changed].map(x=>x.id).filter(id=>!focus||focus===id)
  const box=ids.length?api.boxOf?.(ids):null
  const min=box?{...box.min}:{x:Infinity,y:Infinity,z:Infinity}
  const max=box?{...box.max}:{x:-Infinity,y:-Infinity,z:-Infinity}
  for(const {id,positions:v} of diff.preview??[]){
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
