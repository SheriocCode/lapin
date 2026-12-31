import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { AstraConnection } from './AstraConnection'
import { blocked, type Info, type Mode, type History } from './connectionState'
import { api } from './runtime'

export function ConnectionPanel({mode,busy,history,children}:{
  mode:Mode;busy:boolean;history:History;children:(disabled:boolean)=>ReactNode
}) {
  const root=useRef<HTMLDivElement>(null)
  const request=useRef<AbortController|null>(null)
  const [status,set]=useState<{info?:Info;checking?:boolean;failed?:boolean}>({})
  const [visible,show]=useState(false)
  const checked=useRef(false)
  useEffect(()=>{
    let intersecting=false
    const update=()=>show(intersecting&&!document.hidden)
    const observer=new IntersectionObserver(([entry])=>{
      intersecting=entry.isIntersecting
      update()
    })
    observer.observe(root.current!)
    document.addEventListener('visibilitychange',update)
    return ()=>{
      document.removeEventListener('visibilitychange',update)
      observer.disconnect()
      request.current?.abort()
      request.current=null
    }
  },[])
  const check=useCallback(async (refresh:boolean)=>{
    if(!visible||busy||request.current)return
    checked.current=true
    const controller=request.current=new AbortController()
    set({checking:true})
    try {
      const info=await api<Info>('astra/connection',{refresh},controller.signal)
      if(!controller.signal.aborted)set(info && Number.isFinite(info.checkedAt) ? {info} : {failed:true})
    } catch {
      if(!controller.signal.aborted)set({failed:true})
    } finally {
      if(request.current===controller)request.current=null
    }
  },[visible,busy])
  useEffect(()=>{
    if(!checked.current)void check(false)
    function invalidate(){
      checked.current=false
      request.current?.abort()
      request.current=null
      set({})
      void check(true)
    }
    window.addEventListener('studio-astra-changed',invalidate)
    return ()=>window.removeEventListener('studio-astra-changed',invalidate)
  },[check])
  return <>
    <div ref={root} style={{flex:'none'}}>
      <AstraConnection {...status} {...history} mode={mode} modelSource={status.info?.modelSource}
        busy={busy} onRefresh={()=>void check(true)}/>
    </div>
    {children(blocked(status.info,mode))}
  </>
}
