import type { ServerResponse } from 'node:http'
import { runCodex } from './codex.ts'
import { Problem } from './policy.ts'
import { batchDetail } from './astraFailure.ts'

import { toolLabels,type ProcessSink } from './astraProcess.ts'

// Project events are filtered by the process recorder before streaming.
// The terminal frame follows the edit transaction and dialogue persistence.
export async function streamAstra(res:ServerResponse,signal:AbortSignal,
  execute:(run:typeof runCodex,emit:ProcessSink)=>Promise<unknown>,invoke=runCodex){
  res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8','Cache-Control':'no-store'})
  const emit=(frame:object)=>{
    if(!signal.aborted&&!res.destroyed)res.write(JSON.stringify(frame)+'\n')
  }
  let sent='',pending='',timer:NodeJS.Timeout|undefined
  function flush(){
    clearTimeout(timer)
    timer=undefined
    if(sent===pending)return
    emit(pending.startsWith(sent)?{delta:pending.slice(sent.length)}:{text:pending})
    sent=pending
  }
  let actions=0
  const activity=(label:string,completed=false)=>{
    flush()
    if(completed)actions++
    emit({activity:label,actions})
  }
  activity('正在连接 Codex')
  try{
    await execute(options=>invoke({...options,activity,update:text=>{
      pending=text
      timer??=setTimeout(flush,60)
    },call:async(key,args,attach)=>{
      const label=toolLabels[key]
      if(label)activity('正在'+label)
      try{
        const result=await options.call(key,args,attach)
        if(label)activity(label+'完成',true)
        return result
      }catch(e){
        if(label)activity(label+'未完成')
        throw e
      }
    }}),emit)
    flush()
    emit({done:true})
  }catch(e){
    flush()
    const batchFailure=batchDetail(e)
    emit({error:e instanceof Problem?e.message:'Astra 会话中断，请核对当前模型。',...(batchFailure?{batchFailure}:{})})
  }finally{
    clearTimeout(timer)
    res.end()
  }
}
