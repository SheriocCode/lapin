import { useEffect, useRef, useState } from 'react'
import { newProject } from '@lapin/engine/files'
import { useSession } from '@lapin/engine/session'
import { notifyProblem, useUi } from '@lapin/app/store'
import { showAstra, showScan, useAstraDock } from '../agentState'
import { currentDirectCopy, openWorkCopy } from '../workCopy'
import { emptySurveyView, useCloudOverlay } from './cloudOverlay'
import { endPair } from './revisionView'
import { api } from './runtime'
import type { Project, StudioState } from './types'

type Route={project:string;run:string}
const preference='lapin.studio.project'
function startup(){
  const query=new URLSearchParams(location.search)
  return {project:query.get('project')||'',run:query.get('run')||'',task:!!query.get('view')}
}

// A project click means "open the project". Pending/failed attempts are
// records, not documents. A specific draft never silently falls back.
export function destination(project:Project,id?:string){
  const target=project.direct?.find(d=>d.status==='ready'&&(!id||d.id===id))
  if(!id)return target
  if(!target)throw Error('目标稿件暂不可用，请刷新项目目录。')
  return target
}

export function mountedProject(state:StudioState,path?:string|null){
  const copy=path?currentDirectCopy(path):undefined
  const project=copy&&state.projects.find(p=>p.id===copy.project)
  const draft=project?.direct?.find(d=>d.id===copy?.id&&d.status==='ready')
  return project&&draft?{project,draft}:undefined
}

export type Visit=(project:Project,id?:string,modelId?:string)=>Promise<void>

// Keep the transition outside the keyed editor. Do not publish the destination
// to the tree, URL, assistant or recent projects before Lapin accepts the file.
export function useProjectSession(state?:StudioState){
  const [initial]=useState(startup)
  const [route,setRoute]=useState<Route>(()=>({project:initial.project||localStorage.getItem(preference)||'',run:initial.run}))
  const path=useSession(s=>s.doc?.path)
  const ready=useSession(s=>!!s.info&&!!s.doc)
  const mounted=state&&mountedProject(state,path)
  const opening=useRef(false)
  const [pending,setPending]=useState('')
  const restored=useRef(false)
  const project=state?.projects.find(p=>p.id===route.project)??mounted?.project??
    state?.projects.find(p=>p.available)??state?.projects[0]
  function choose(project:string,run=''){
    setRoute({project,run})
    localStorage.setItem(preference,project)
  }
  const visit:Visit=async(next,id,modelId)=>{
    if(opening.current)throw Error('正在打开工程，请稍候。')
    const draft=destination(next,id)
    opening.current=true
    setPending(next.name)
    try{
      if(draft){
        await openWorkCopy(draft.id,modelId,next.id)
        const actual=currentDirectCopy()
        if(actual?.project!==next.id||actual.id!==draft.id)throw Error('打开的工程已变化，请重新选择。')
        endPair()
        choose(next.id,draft.id)
        showAstra()
        if(next.id!==mounted?.project.id||draft.survey)useAstraDock.setState({clouds:true})
        useUi.setState({tab:'scanAgent'})
      }else{
        // Use Lapin's discard/cancel lifecycle; never preview another project's
        // scans on the previous model or clear it by assigning a fake path.
        if(!emptySurveyView(useSession.getState())&&!await newProject(undefined,true))return
        if(!emptySurveyView(useSession.getState()))throw Error('当前文档仍有模型，无法切换到点云预览。')
        endPair()
        useCloudOverlay.setState({framed:undefined,layers:undefined,rawDraft:undefined,visibility:{project:next.id,on:true}})
        choose(next.id)
        showScan()
      }
    }finally{opening.current=false;setPending('')}
  }
  const report=(error:unknown)=>notifyProblem(error instanceof Error?error.message:'工程切换失败。')
  function open(id:string,imported=false){
    const next=state?.projects.find(p=>p.id===id)
    if(imported&&next?.id===project?.id&&(mounted?.project.id===id||useAstraDock.getState().tasks))return
    void (async()=>{
      const target=next??(await api<StudioState>('state')).projects.find(p=>p.id===id)
      if(!target)throw Error('未找到该项目。')
      await visit(target)
    })().catch(report)
  }
  useEffect(()=>{
    if(!state||!ready||opening.current)return
    if(!restored.current){
      restored.current=true
      // Unknown task IDs resolve at project scope. Never revive another editor
      // or replace an unrelated, unsaved document from a URL.
      const requested=project?.direct?.find(d=>d.id===initial.run)
      const obsolete=initial.run&&initial.run!=='new'&&!requested
      const target=requested?.status==='ready'?requested:project&&destination(project)
      if(initial.task&&project&&project.id===initial.project&&!useSession.getState().doc?.dirty&&
          ((obsolete&&(mounted||emptySurveyView(useSession.getState())||!path))||
           (mounted&&mounted.project.id!==project.id&&target))){
        void visit(project,target?.id).catch(e=>{
          if(mounted){choose(mounted.project.id,mounted.draft.id);showAstra()}
          report(e)
        })
        return
      }
    }
    if(mounted&&mounted.project.id!==route.project){
      choose(mounted.project.id,mounted.draft.id)
      showAstra()
    }
  },[state,ready,path,route.project,pending])
  return {project,target:route.run,visit,open,pending}
}
