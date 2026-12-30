import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync,realpathSync,rmSync,writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { classifyAstraFailure } from '../server/astraFailure.ts'
import { Problem } from '../server/policy.ts'
import { createProjectDirectory,ProjectDirectory } from '../server/projectDirectory.ts'
import { Store,digestFile } from '../server/store.ts'
import type { ProcessFrame } from '../server/astraProcess.ts'

const refusal='A system carries one of: heating, coldWater, hotWater, drainage, supplyAir, extractAir, electrical, gas, fuelOil, fireAlarm, fireWater.'
const conflict='当前模型已有其他编辑或已切换，请重新发送。'
const secret='fake_token=C:/private/key'
test('only complete, attributable editor refusals receive specific categories',()=>{
  const reply={method:'project.astra',params:{op:'execute',call:{command:'mep.createSystem'}},code:undefined}
  for(const text of [refusal,conflict]){
    assert.equal(classifyAstraFailure(new Problem(text,409)),'unknown')
    for(const value of [secret+text,text+secret,text+'\n',[text]])assert.equal(classifyAstraFailure(value,reply),'unknown')
  }
  assert.equal(classifyAstraFailure(refusal,{...reply,params:{op:'execute',call:{command:'other'}}}),'unknown')
  assert.equal(classifyAstraFailure(refusal,{...reply,params:{op:'begin'}}),'unknown')
  assert.equal(classifyAstraFailure(new SyntaxError(secret)),'unknown')
  assert.equal(classifyAstraFailure({failureKind:'service_rejected',status:409}),'unknown')
  assert.equal(classifyAstraFailure(secret,{...reply,code:'invalid-argument'}),'native_rejected')
  assert.equal(classifyAstraFailure(secret,{...reply,code:'invalid-argument-extra'}),'unknown')
})

test('editor failures survive inner cancellation, rollback and conversation reopen',async t=>{
  // Replace only address discovery. Exercise the real socket protocol and turn queue in memory.
  const hooks=registerHooks({resolve(specifier,context,next){
    if(context.parentURL?.endsWith('/astraEditor.ts')&&specifier==='../editor/bridge.ts')
      return {shortCircuit:true,url:'data:text/javascript,export const activeEditorUrl=async()=>%22ws://synthetic.invalid%22'}
    return next(specifier,context)
  }})
  const {projectTurn}=await import('../server/astraTurn.ts').finally(()=>hooks.deregister())
  const home=realpathSync.native(mkdtempSync(join(tmpdir(),'astra-failure-')))
  const entry=createProjectDirectory(join(home,'Synthetic'))
  const store=new Store(new ProjectDirectory(entry))
  const original=globalThis.WebSocket
  t.after(()=>{globalThis.WebSocket=original;store.close();rmSync(home,{recursive:true,force:true,maxRetries:5})})
  store.index=async()=>{}
  const file=store.makeImport('sample.xyz')
  writeFileSync(file,'0 0 0\n')
  const p=store.addSource(file,'Synthetic',digestFile(file))
  const id=randomUUID(),modelFile='test.lapin'
  writeFileSync(store.storage.project!.model(modelFile,true),'synthetic')
  p.direct=[{id,modelFile,goal:'test',started:1,ended:2,status:'ready',commands:0}]
  const data={id,view:'3d',selection:[],files:[],version:0,confirm:true,text:'test'}
  const cases=[
    ['invalid_arguments','{'+secret,undefined],
    ['invalid_arguments','[]',undefined],
    ['invalid_arguments','{'+secret,undefined,'structure.createColumnType'],
    ['native_rejected','{}',secret,'structure.createColumnType','invalid-argument'],
    ['unknown','{}',secret,'structure.createColumnType'],
    ['service_rejected','{"id":"SyntheticProbeTOKEN993"}',refusal],
    ['transaction_conflict','{}',conflict],
    ['native_rejected','{}','该操作需要在 Lapin 中手动执行。'],
    ['unknown','{}',refusal+secret],
    ['editor_connection','{}','disconnect'],
    ['editor_timeout','{}','timeout'],
    [undefined,'{}',undefined]
  ] as const
  for(const [kind,args,error,command='mep.createSystem',code] of cases){
    const ops:string[]=[],frames:ProcessFrame[]=[]
    let pending=0,committed=0,rolledBack=0
    if(error==='timeout')t.mock.timers.enable({apis:['setTimeout']})
    class Socket {
      static OPEN=1
      readyState=1
      onmessage!:(event:{data:string})=>void
      onclose!:()=>void
      close(){
        if(this.readyState!==1)return
        this.readyState=3
        // The editor discards its connection-owned step on disconnect.
        rolledBack+=pending
        pending=0
        this.onclose()
      }
      send(body:string){
        const {id,method,params}=JSON.parse(body)
        ops.push(params.op??method)
        const fail=params.call?.command===command
        if(fail&&error==='disconnect')return this.close()
        if(fail&&error==='timeout')return t.mock.timers.tick(90000)
        if(params.op==='execute'&&!(fail&&error))pending++
        if(method==='doc.commit'){committed=pending;pending=0}
        this.onmessage({data:JSON.stringify({id,error:fail?error:undefined,code:fail?code:undefined,result:{}})})
      }
    }
    globalThis.WebSocket=Socket as unknown as typeof WebSocket
    let inner:unknown,tool:unknown
    const turn=projectTurn(store,p,data,new AbortController().signal,async o=>{
      await o.call('lapin_execute',{command:'storey.update',args:'{}'})
      try{
        const create=o.call('lapin_execute',{command,args})
        if(kind==='service_rejected'||code==='invalid-argument'){
          const queued=o.call('lapin_execute',{command:'storey.update',args})
          await Promise.all([create,queued])
        }else await create
      }
      catch(e){
        tool=e
        assert.ok(o.signal?.aborted)
        inner=new Problem('stopped',409)
        throw inner
      }
      return {answer:'ok',threadId:'synthetic'}
    },frame=>frames.push(frame))
    if(kind){
      await assert.rejects(turn,e=>e instanceof Problem&&e.status===409&&e.message.startsWith('本轮未保留修改。')&&!e.message.includes(secret)&&classifyAstraFailure(e)===kind)
      assert.ok(inner instanceof Problem)
      assert.equal(classifyAstraFailure(inner),'unknown')
      assert.equal(classifyAstraFailure(tool),kind)
      if(tool instanceof Problem)assert.ok(!tool.message.includes(secret))
      assert.equal(p.dialogue!.at(-1)!.edits,0)
    }else assert.deepEqual(await turn,{writes:2})
    if(error==='timeout')t.mock.timers.reset()
    assert.deepEqual(ops,['check','begin','execute',...(kind==='invalid_arguments'?[]:['execute']),...(kind?[]:['doc.commit'])])
    assert.deepEqual([pending,committed,rolledBack],kind?[0,0,1]:[0,2,0])
    assert.ok(!JSON.stringify(frames).includes(secret))
    assert.ok(frames.some(f=>'step' in f&&f.step.kind==='tool'&&f.step.index===1&&f.step.failureKind===kind))
  }
  store.close()
  const db=new ProjectDirectory(entry)
  try{
    const rows=db.load().projects[0].dialogue!
    assert.equal(rows.length,cases.length)
    assert.ok(!JSON.stringify(rows).includes(secret))
    assert.ok(!JSON.stringify(rows).includes('SyntheticProbeTOKEN993'))
    rows.forEach(({trace},i)=>{
      const [kind,,,,code]=cases[i],step=trace!.steps[1]
      assert.equal(trace!.status,kind?'failed':'done')
      assert.ok(step.kind==='tool'&&step.status===(kind?'failed':'done')&&step.failureKind===kind)
      if(kind==='service_rejected'||code==='invalid-argument'){
        const queued=trace!.steps[2]
        assert.ok(queued.kind==='tool'&&queued.status==='failed'&&queued.failureKind==='unknown')
      }
    })
  }finally{db.close()}
})
