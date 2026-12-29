import { useCamera } from '@lapin/viewport/camera'
import { currentDirectCopy } from '../workCopy'
import type { CloudViewRequest } from './types'
import { useEffect } from 'react'
import { notifyProblem, useUi } from '@lapin/app/store'
import { api } from './runtime'
import { filterStations, useCloudOverlay, visibleSources } from './cloudOverlay'
import { placedBox, type Placements } from './surveyPlacement'
import { sourcesOf } from './scanSources'
import type { Project,ScanSource } from './types'

// Empty engineering projects can preview Workspace files without creating a survey.
export const emptyDisplay:Project={id:'00000000000000000000',file:'',name:'',bytes:0,available:false,versions:[]}

export function withResults(p:Project){
  const results=useCloudOverlay.getState().results
  return results?.project===p.id?{...p,references:[...p.references??[],...results.items]}:p
}

export function useDisplayProject(p:Project){
  const results=useCloudOverlay(s=>s.results)
  return results?.project===p.id?{...p,references:[...p.references??[],...results.items]}:p
}

export function setShown(p:Project,ids:Set<string>){
  useCloudOverlay.setState({visibility:{project:p.id,on:!!ids.size},layers:{
    project:p.id,hidden:[],only:[...ids]
  }})
}

export function shown(p:Project,draft?:string){
  const {layers,visibility}=useCloudOverlay.getState()
  const on=visibility?.project===p.id?visibility.on:!draft
  return new Set(on?visibleSources(p,layers).map(s=>s.id):[])
}

const pending=new Map<string,Promise<ScanSource>>()
export function loadResult(id:string,p:Project,name:string,rebuild=false){
  const key=JSON.stringify([id,p.id,name])
  const current=pending.get(key)
  if(current)return current
  const request=api<ScanSource>('engineering/cloud',{id,project:p.id,name,rebuild}).then(source=>{
    useCloudOverlay.setState(state=>{
      const prior=state.results?.project===p.id?state.results.items:[]
      const results={project:p.id,items:[...prior.filter(s=>s.output!==name),source]}
      const layers=state.layers?.project===p.id?state.layers:{project:p.id,hidden:[]}
      if(layers.only||prior.some(s=>s.id===source.id)||layers.hidden.includes(source.id))return {results}
      return {results,layers:{...layers,hidden:[...layers.hidden,source.id]}}
    })
    return source
  }).finally(()=>pending.delete(key))
  pending.set(key,request)
  return request
}

// Poll only opened products. The server checks file identity before every read.
export function useResultRefresh(id:string|undefined,p:Project){
  const results=useCloudOverlay(s=>s.results)
  useEffect(()=>{
    if(!id||results?.project!==p.id||!results.items.length)return
    const controller=new AbortController()
    let active=false
    const poll=async()=>{
      if(active)return
      active=true
      try{
        const check=results.items.map(s=>s.id)
        const previews=Object.fromEntries(results.items.map(s=>[s.id,s.previewId]))
        const changed=await api<string[]>('engineering/cloud',{id,project:p.id,check,previews},controller.signal)
        if(!changed.length||controller.signal.aborted)return
        const stale=results.items.filter(s=>changed.includes(s.id))
        await Promise.all(stale.map(async s=>{
          try{await loadResult(id,p,s.output!)}
          catch(e){
            useCloudOverlay.setState(state=>state.results?.items.includes(s)?{
              results:{project:p.id,items:state.results.items.filter(item=>item!==s)}
            }:{})
            notifyProblem(s.file+' · '+(e as Error).message)
          }
        }))
      }catch(e){if(!controller.signal.aborted)notifyProblem((e as Error).message)}
      finally{active=false}
    }
    const timer=setInterval(poll,4000)
    return ()=>{controller.abort();clearInterval(timer)}
  },[id,p.id,results])
}

// Only explicit, live previews can override a file's coordinates.
export function displayPlacements(p:Project,draft?:string):Placements|undefined{
  const {temporary}=useCloudOverlay.getState()
  if(!temporary||temporary.project!==p.id||temporary.draft!==draft)return
  const result:Placements=new Map()
  for(const s of sourcesOf(p)){
    const temp=temporary.matrices.get(s.id)
    if(temp&&temp.preview===s.previewId)result.set(s.id,temp.matrix)
  }
  return result.size?result:undefined
}

export function applyCloudView(base:Project,request:CloudViewRequest){
  const {project,draft,items,action,matrix}=request
  if(project!==base.id||draft!==currentDirectCopy()?.id||useUi.getState().view!=='3d'){
    notifyProblem('请打开对应工作模型的三维视图，点云显示请求未应用。')
    return
  }
  const before=withResults(base)
  const ids=shown(before,draft)
  const state=useCloudOverlay.getState()
  const outputs=items.filter(s=>s.output)
  if(outputs.length){
    const old=state.results?.project===project?state.results.items:[]
    useCloudOverlay.setState({results:{project,items:[...old.filter(s=>!outputs.some(v=>v.id===s.id)),...outputs]}})
  }
  const p=withResults(base)
  if(action==='place'||action==='reset'){
    const prior=state.temporary
    const matrices=new Map(prior?.project===project&&prior.draft===draft?prior.matrices:[])
    for(const s of items)if(matrix)matrices.set(s.id,{matrix,preview:s.previewId});else matrices.delete(s.id)
    useCloudOverlay.setState({temporary:matrices.size?{project,draft,matrices}:undefined})
    if(action==='reset')return
  }
  if(action==='only'){
    filterStations(p,draft,items,before)
    return
  }
  for(const s of items)if(action==='hide')ids.delete(s.id);else ids.add(s.id)
  setShown(p,ids)
  if(action!=='focus')return
  const placements=displayPlacements(p,draft)
  const boxes=visibleSources(p).filter(s=>items.some(i=>i.id===s.id))
    .map(s=>placedBox(s.scan!.core,placements?.get(s.id)))
  if(!boxes.length)return
  const edge=(i:number)=>i<3?Math.min(...boxes.map(b=>b[i])):Math.max(...boxes.map(b=>b[i]))
  useCamera.getState().api?.fitBox?.({min:{x:edge(0),y:edge(1),z:edge(2)},max:{x:edge(3),y:edge(4),z:edge(5)}},true)
}
