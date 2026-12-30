import type { AstraFailure } from '../../ui/src/modules/scan/production/types.ts'
import { Problem, record } from './policy.ts'

// Keep provenance local to the actual exception, including SyntaxError. Never
// trust an arbitrary error's status, message or self-reported failureKind.
const failures=new WeakMap<object,AstraFailure>()
export function markFailure<T>(error:T,kind:AstraFailure):T{
  if(error instanceof Error)failures.set(error,kind)
  return error
}

// Exact wire contract from Systems.Create and EngineDispatcher.Edits.
const serviceRefusal='A system carries one of: heating, coldWater, hotWater, drainage, supplyAir, extractAir, electrical, gas, fuelOil, fireAlarm, fireWater.'
const conflict='当前模型已有其他编辑或已切换，请重新发送。'
const ended='Astra 编辑会话已结束。'
const manual='该操作需要在 Lapin 中手动执行。'
const incompleteRevert='请先核对该步涉及的全部构件，不能只撤销其中一部分。'
const refusals=new Set(['not-found','wrong-kind','nothing-selected','invalid-argument','no-project','host-only',
  'refused-pinned','refused-reference','refused-locked','refused-hosted','would-self-intersect','refused-geometry','nothing-to-paste'])

type EditorReply={method:string;params:object;code:unknown}
export function classifyAstraFailure(error:unknown,reply?:EditorReply):AstraFailure{
  if(!reply)return error instanceof Error?failures.get(error)??'unknown':'unknown'
  const {method,params,code}=reply
  if(method!=='project.astra'||!record(params)||typeof error!=='string')return 'unknown'
  if(error===conflict||error===ended)return 'transaction_conflict'
  if(params.op!=='execute'&&params.op!=='query')return 'unknown'
  if(params.op==='execute'&&record(params.call)&&params.call.command==='mep.createSystem'&&error===serviceRefusal)return 'service_rejected'
  if(typeof code==='string'&&refusals.has(code)||error===manual)return 'native_rejected'
  return 'unknown'
}

// Classify the original reply once. Only local constants cross the socket
// boundary, even when a recognized code accompanies arbitrary error text.
export function nativeFailure(error:unknown,reply:EditorReply){
  const kind=classifyAstraFailure(error,reply)
  let message='原生操作失败，请核对当前模型和命令参数。'
  if(kind==='transaction_conflict')message=error===ended?ended:conflict
  else if(kind==='service_rejected')message=serviceRefusal
  else if(kind==='native_rejected')message=error===manual?manual:'原生编辑器拒绝了该操作，请核对目标构件和命令参数。'
  else if(reply.method==='project.astra'&&record(reply.params)&&reply.params.op==='revert'&&error===incompleteRevert)
    message=incompleteRevert
  return editorFailure(message,409,kind)
}

export function editorFailure(message:string,status:number,kind:AstraFailure){
  return markFailure(new Problem(message,status),kind)
}
