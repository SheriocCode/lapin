import { batchFailureText,batchReasons,type AstraBatchFailure,type AstraFailure } from '../../ui/src/modules/scan/production/types.ts'
import catalogue from '../../engine/src/Platform/Lapin.Protocol/catalogue.json' with {type:'json'}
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

type EditorReply={method:string;params:object;code:unknown;batchFailure?:unknown}
const commands=new Set(catalogue.commands.map(c=>c.name))
const details=new WeakMap<Error,AstraBatchFailure>()
export function batchDetail(error:unknown){
  return error instanceof Error?details.get(error):undefined
}
export function batchProblem(detail:AstraBatchFailure,kind:AstraFailure,status:number){
  const error=editorFailure(batchFailureText(detail,kind),status,kind)
  details.set(error,Object.freeze(detail))
  return error
}

// Local stages are never accepted from the wire. Rebuild the complete
// diagnostic from allowed fields, or discard it as a unit.
function verifiedDetail(value:unknown,args:unknown):AstraBatchFailure|undefined{
  if(!record(value)||!record(args)||!Object.hasOwn(value,'stage')||!Object.hasOwn(value,'reason'))return
  const {stage,reason,step,command}=value
  if(typeof reason!=='string'||!Object.hasOwn(batchReasons,reason))return
  const known=reason as keyof typeof batchReasons
  const keys=Object.keys(value)
  if(stage==='batch')return keys.length===2?{stage,reason:known}:undefined
  if(stage!=='step'||!Object.hasOwn(value,'step')||!Array.isArray(args.steps)||typeof step!=='number'||
    !Number.isSafeInteger(step)||step<1||step>args.steps.length)return
  if(keys.length===3)return {stage,step,reason:known}
  const original:unknown=args.steps[step-1]
  if(keys.length!==4||!Object.hasOwn(value,'command')||typeof command!=='string'||!commands.has(command)||
    !record(original)||original.command!==command||reason==='unknown_command')return
  return {stage,step,command,reason:known}
}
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
  const {method,params}=reply
  if(method==='project.astra'&&record(params)&&params.op==='execute'&&record(params.call)&&params.call.command==='edit.batch'){
    const detail=typeof error==='string'&&error?verifiedDetail(reply.batchFailure,params.call.args):undefined
    return batchProblem(detail??{stage:'unknown'},kind,409)
  }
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
