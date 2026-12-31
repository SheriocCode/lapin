import { useEffect, useState } from 'react'
import type { AstraConnectionInfo, AstraConnectionProps } from './AstraConnection'
import type { StudioState } from './types'

export type Info = AstraConnectionInfo & {modelSource:'default'|'override'|'settings'}
export type Mode = NonNullable<AstraConnectionProps['mode']>
type Result = NonNullable<AstraConnectionProps['lastTask']>
export type History = {lastTask?:Result; lastSuccessAt?:number}

export function taskFailure(error:unknown) {
  const message=error instanceof Error ? error.message : ''
  if (/登录已失效|codex login/.test(message)) return 'Codex 登录已失效，请在 Astra 设置中重新登录。'
  if (/额度不足/.test(message)) return 'Codex 可用额度不足。'
  if (/请求频繁/.test(message)) return 'Codex 请求频繁，请稍后重试。'
  if (/超时/.test(message)) return '请求超时，请先核对本轮结果。'
  if (/断开|中断/.test(message)) return '连接中断，请先核对本轮结果。'
  if (/工作模型已变/.test(message)) return '工作模型已变化，请重新打开。'
  return '任务未完成，请核对本机状态、模型权限和网络。'
}

export function completed(history:History,lastTask:Result):History {
  return {lastTask,lastSuccessAt:lastTask.result==='success'?lastTask.at:history.lastSuccessAt}
}

// Only follow a rebuild accepted in this window. Imported drafts and reopened history are not task results.
export function useTaskHistory(state?:StudioState) {
  const [history,setHistory]=useState<History>({})
  const [build,track]=useState<{project:string;id:string}>()
  const draft=build && state?.projects.find(p=>p.id===build.project)?.direct?.find(d=>d.id===build.id)
  function finish(result:Result['result'],reason?:string,at=Date.now()) {
    setHistory(prev=>completed(prev,{result,at,reason}))
  }
  useEffect(()=>{
    if(!draft?.ended)return
    if(draft.status==='ready')finish('success',undefined,draft.ended)
    else if(draft.status==='cancelled')finish('stopped',undefined,draft.ended)
    else if(draft.status==='failed')finish('failed',taskFailure(new Error(draft.message)),draft.ended)
    else return
    track(undefined)
  },[draft])
  return {history,finish,track}
}
export type Tasks=ReturnType<typeof useTaskHistory>

export function blocked(info:Info|undefined,mode:Mode) {
  if(!info)return false
  return info.cli==='missing'||info.cli==='invalid'||
    (info.service==='ready'&&info.auth==='signed-out')||
    (mode==='rebuild'&&info.engine==='missing')
}
