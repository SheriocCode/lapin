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
const refusals=new Set(['not-found','wrong-kind','nothing-selected','invalid-argument','no-project','host-only',
  'refused-pinned','refused-reference','refused-locked','refused-hosted','would-self-intersect','refused-geometry','nothing-to-paste'])

export function classifyAstraFailure(error:unknown,reply?:{method:string;params:object;code:unknown}):AstraFailure{
  if(!reply)return error instanceof Error?failures.get(error)??'unknown':'unknown'
  const {method,params,code}=reply
  if(method!=='project.astra'||!record(params)||typeof error!=='string')return 'unknown'
  if(error==='当前模型已有其他编辑或已切换，请重新发送。'||error==='Astra 编辑会话已结束。')return 'transaction_conflict'
  if(params.op!=='execute'&&params.op!=='query')return 'unknown'
  if(params.op==='execute'&&record(params.call)&&params.call.command==='mep.createSystem'&&error===serviceRefusal)return 'service_rejected'
  if(typeof code==='string'&&refusals.has(code)||error==='该操作需要在 Lapin 中手动执行。')return 'native_rejected'
  return 'unknown'
}

export function editorFailure(message:string,status:number,kind:AstraFailure){
  return markFailure(new Problem(message,status),kind)
}
