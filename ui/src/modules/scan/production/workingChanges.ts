import { useEffect, useState } from 'react'
import { engine, useSession } from '@lapin/engine/session'
import type { Project, DirectDraft } from './types'
import { workingBase, type Diff } from './revisionView'

type Current=Diff&{version:number}
export function useWorkingChanges(p:Project,d:DirectDraft){
  const path=useSession(s=>s.doc?.path)
  const version=useSession(s=>s.version)
  const {survey,draft,base,digest,revision}=workingBase(p,d)
  const [result,setResult]=useState<{key:string;revision:number;diff:Current}>()
  const [error,report]=useState('')
  const [pending,lock]=useState(false)
  const [restoreError,setRestoreError]=useState('')
  const key=JSON.stringify([path,p.id,d.id,base,digest,revision])
  useEffect(()=>{
    let active=true
    report('');setRestoreError('')
    // Coalesce a drag or repeated arrow presses. Never write the model to inspect it.
    const timer=setTimeout(()=>{
      if(!path||!digest)return
      engine.call<Current>('project.changes',{path,survey,draft,base,digest,revision}).then(diff=>{
        if(!active)return
        for(const rows of [diff.added,diff.changed,diff.removed])rows.sort((a,b)=>(b.at??0)-(a.at??0))
        setResult({key,revision:version,diff})
      }).catch(e=>{if(active)report(e instanceof Error?e.message:String(e))})
    },120)
    return ()=>{active=false;clearTimeout(timer)}
  },[key,version,survey,draft,base,digest,path,revision])
  const diff=result?.key===key?result.diff:undefined
  const ready=!!diff&&result?.revision===version&&!pending&&!error
  async function restore(id:string){
    if(!ready||!diff||version!==useSession.getState().version)return
    lock(true)
    try{
      await engine.call('project.restoreElement',{path,survey,draft,base,digest,revision,version:diff.version,id})
    }catch(e){setRestoreError(e instanceof Error?e.message:String(e))}
    finally{lock(false)}
  }
  return {diff,ready,error:error||restoreError,restore}
}

export function editTime(at:number){
  const date=new Date(at)
  return date.toDateString()===new Date().toDateString()
    ?date.toLocaleTimeString('zh-CN',{hour12:false})
    :date.toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})
}
