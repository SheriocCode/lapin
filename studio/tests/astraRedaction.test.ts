import assert from 'node:assert/strict'
import type { ServerResponse } from 'node:http'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { classifyAstraFailure } from '../server/astraFailure.ts'
import { Problem } from '../server/policy.ts'

const marker='SyntheticProbeTOKEN993'
const secret=marker+' C:/private/file\n    at native(frame)'
const service='A system carries one of: heating, coldWater, hotWater, drainage, supplyAir, extractAir, electrical, gas, fuelOil, fireAlarm, fireWater.'
const manual='该操作需要在 Lapin 中手动执行。'

test('native reply text cannot reach tool exceptions or terminal NDJSON frames',async t=>{
  const hooks=registerHooks({resolve(specifier,context,next){
    if(context.parentURL?.endsWith('/astraEditor.ts')&&specifier==='../editor/bridge.ts')
      return {shortCircuit:true,url:'data:text/javascript,export const activeEditorUrl=async()=>%22ws://synthetic.invalid%22'}
    return next(specifier,context)
  }})
  const {connectAstra}=await import('../server/astraEditor.ts').finally(()=>hooks.deregister())
  const {streamAstra}=await import('../server/astraStream.ts')
  const original=globalThis.WebSocket
  t.after(()=>{globalThis.WebSocket=original})
  for(const [op,error,code,kind] of [
    ['execute',secret+service,undefined,'unknown'],
    ['execute',service+secret,undefined,'unknown'],
    ['query',service,undefined,'unknown'],
    ['query',manual+secret,undefined,'unknown'],
    ['query',secret,'invalid-argument','native_rejected'],
    ['execute',manual,undefined,'native_rejected'],
    ['execute',service,undefined,'service_rejected'],
    ['execute','disconnect',undefined,'editor_connection']
  ] as const){
    class Socket {
      static OPEN=1
      readyState=1
      onmessage!:(event:{data:string})=>void
      onclose!:()=>void
      close(){this.readyState=3;this.onclose()}
      send(body:string){
        const {id,params}=JSON.parse(body)
        if(params.op===op&&error==='disconnect')return this.close()
        this.onmessage({data:JSON.stringify(params.op===op?{id,error,code}:{id,result:{}})})
      }
    }
    globalThis.WebSocket=Socket as unknown as typeof WebSocket
    const signal=new AbortController().signal
    const editor=await connectAstra('synthetic',0,signal)
    const lines:string[]=[]
    const res={writeHead(){},write(line:string){lines.push(line)},end(){}} as unknown as ServerResponse
    let tool:unknown
    await streamAstra(res,signal,async()=>{
      try{
        if(op==='query')await editor.query('synthetic',{id:marker})
        else await editor.execute('test','mep.createSystem',{id:marker})
      }catch(e){tool=e;throw e}
      finally{await editor.dispose()}
    })
    assert.ok(tool instanceof Problem)
    assert.equal(classifyAstraFailure(tool),kind)
    assert.deepEqual(JSON.parse(lines.at(-1)!),{error:tool.message})
    assert.doesNotMatch(lines.join('')+tool.stack,/SyntheticProbe|C:\/private\/file|native\(frame\)/)
    if(kind==='unknown')assert.equal(tool.message,'原生操作失败，请核对当前模型和命令参数。')
    if(kind==='service_rejected')assert.equal(tool.message,service)
    if(error===manual)assert.equal(tool.message,manual)
  }
})
