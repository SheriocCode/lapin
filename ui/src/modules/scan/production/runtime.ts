import { indexDocuments } from './modelIdentity'
import { studioFetch, studioUrl } from '../../../engine/studio'
import { useEffect, useRef, useState } from 'react'
import { AlertCircle, CircleDashed, CircleSlash, Clock3, FileCheck2, LoaderCircle, OctagonX, Pause } from 'lucide-react'
import type { RunStatus, StudioState } from './types'

export async function api<T=void>(path:string,body?:unknown,signal?:AbortSignal): Promise<T> {
  const response=await studioFetch('/api/'+path,body===undefined?{signal}:{signal,method:'POST',headers:{
    'X-Lapin-Studio':'1','Content-Type':'application/json'},body:JSON.stringify(body)})
  const data=await response.json()
  if (response.status===404&&path.startsWith('direct/')&&data.error==='未找到操作')
    throw Error('此开发服务尚未加载新版审查功能。请在该端口重启 pnpm dev，未保存的改动会丢失。')
  if (!response.ok) throw Error(data.error||'点云任务请求失败')
  return data as T
}
export function useStudio() {
  const [state,setState]=useState<StudioState>()
  const [offline,setOffline]=useState(false)
  const seq=useRef(-1)
  async function refresh() {
    try {
      const data=await api<StudioState>('state')
      if (seq.current<=data.revision) {seq.current=data.revision; indexDocuments(data); setState(data)}
      setOffline(false)
    } catch {setOffline(true)}
  }
  useEffect(()=>{
    void refresh()
    const stream=new EventSource(studioUrl('/api/events'))
    stream.onmessage=e=>{if(Number(e.data)!==seq.current) void refresh()}
    stream.onerror=()=>{seq.current=-1;setOffline(true)}
    stream.onopen=()=>{setOffline(false)}
    return ()=>stream.close()
  },[])
  return {state,refresh,offline}
}
export const states: Record<RunStatus,[string,typeof Clock3,string]> = {
  queued:['排队中',Clock3,'quiet'],running:['执行中',LoaderCircle,'aqua'], paused:['已暂停',Pause,'amber'],
  review:['待审查',CircleDashed,'amber'], failed:['执行失败',AlertCircle,'red'], rejected:['已退回',OctagonX,'red'],
  superseded:['已有修订',FileCheck2,'quiet'],merged:['已合入',FileCheck2,'aqua'],cancelled:['已取消',CircleSlash,'quiet'],
}
export const dateTime=(t:number)=>new Date(t).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})
export const clock=(t:number)=>new Date(t).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})
export const count=(n:number)=>n.toLocaleString('en-US')
export const seconds=(n:number)=>n<1000 ? n+' ms' : (n/1000).toFixed(1)+' s'
export const percent=(n?:number)=>typeof n==='number'?Math.round(n*100)+'%':'—'
