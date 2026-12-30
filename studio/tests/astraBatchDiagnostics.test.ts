import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync,realpathSync,rmSync,writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Problem } from '../server/policy.ts'
import { createProjectDirectory,ProjectDirectory } from '../server/projectDirectory.ts'
import { Store,digestFile } from '../server/store.ts'
import type { ServerResponse } from 'node:http'
import { batchDetail,nativeFailure } from '../server/astraFailure.ts'
import { astraPreflight } from '../server/astraPreflight.ts'
import catalogue from '../../engine/src/Platform/Lapin.Protocol/catalogue.json' with {type:'json'}
import { batchFailureText,type AstraBatchFailure } from '../../ui/src/modules/scan/production/types.ts'

const secret='SyntheticProbeTOKEN993'
const command='edit.batch'
const steps=['storey.update','mep.createSystem',secret].map(command=>({command,args:{id:secret}}))
const middle={stage:'step',step:2,command:'mep.createSystem',reason:'command_rejected'} as const
const unknown={stage:'unknown'} as const

test('direct service correction receives a non-batch preflight hint',async()=>{
  const gate=astraPreflight(async()=>({nodes:[{id:'B',type:'IfcBuilding'}],relations:[]}))
  const check=(service:string)=> {
    const args={service}
    return gate.check({command:middle.command,args:JSON.stringify(args)},args,async()=>catalogue,()=>true)
  }
  await assert.rejects(check(secret),e=>e instanceof Problem&&!e.message.includes(secret)&&!e.message.includes('重试'))
  const refusal=await check('ColdWater')
  assert.ok(refusal instanceof Problem)
  assert.match(refusal.message,/未发送/)
  assert.ok(!refusal.message.includes(secret))
  assert.equal(batchDetail(refusal),undefined)
  assert.equal(await check('coldWater'),undefined)
  gate.requireCorrection()
})

test('only exact native execute diagnostics match the submitted step and compiled catalogue',()=>{
  const params={op:'execute',call:{command,args:{steps}}}
  const reply={method:'project.astra',params,code:'invalid-argument',batchFailure:middle}
  const detail=(batchFailure:unknown)=>batchDetail(nativeFailure(secret,{...reply,batchFailure}))
  for(const value of [undefined,null,[],secret,{},Object.create(middle),{...middle,stage:'begin'},{...middle,stage:'batch'},
    {...middle,id:secret},{...middle,reason:'constructor'},{...middle,reason:secret},{...middle,command:secret,step:3},
    {...middle,command:'storey.update'},{...middle,command:null},{...middle,reason:'unknown_command'},
    ...[undefined,null,'2',false,0,-1,1.5,4,Infinity].map(step=>({stage:'step',reason:'unknown',step}))])
    assert.deepEqual(detail(value),unknown)
  for(const value of [middle,{stage:'batch',reason:'invalid_structure'},{stage:'step',step:3,reason:'unknown_command'},
    {stage:'step',step:1,reason:'exception'},{stage:'step',step:2,reason:'cancelled'}])
    assert.deepEqual(detail(value),value)
  for(const other of [{...reply,method:'other'},...['begin','query','check'].map(op=>({...reply,params:{...params,op}})),
    {...reply,params:{...params,call:steps[1]}}])
    assert.equal(batchDetail(nativeFailure(secret,other)),undefined)
  assert.equal(batchDetail(Object.assign(new Problem(secret,409),{batchFailure:middle})),undefined)
})

test('batch diagnostics agree across tool, queued failure, stream and project reopen without replay',async t=>{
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
  const {streamAstra}=await import('../server/astraStream.ts')
  const cases:[string,AstraBatchFailure?][]=[
    ['queued',middle],['legacy',unknown],['parse',{stage:'arguments'}],['begin',{stage:'begin'}],
    ['disconnect',unknown],['malicious',unknown],['structure',{stage:'batch',reason:'invalid_structure'}],
    ['middle',middle],['success']
  ]
  for(const [mode,expected] of cases){
    const ops:string[]=[],lines:string[]=[]
    class Socket {
      static OPEN=1
      readyState=1
      onmessage!:(event:{data:string})=>void
      onclose!:()=>void
      close(){this.readyState=3;this.onclose()}
      send(body:string){
        const {id,method,params}=JSON.parse(body)
        ops.push(params.op??method)
        const send=(value:object)=>this.onmessage({data:JSON.stringify({id,...value})})
        if(params.op==='begin'&&mode==='begin')return send({error:secret,batchFailure:middle})
        if(params.op==='execute'){
          send({id:id-1,error:secret,batchFailure:middle})
          send({event:'progress',error:secret,batchFailure:middle})
          if(mode==='disconnect')return this.close()
          if(mode!=='success')return send({error:secret,code:'invalid-argument',
            batchFailure:mode==='legacy'?undefined:mode==='malicious'?{...middle,path:secret}:expected})
        }
        send({result:{},batchFailure:middle})
      }
    }
    globalThis.WebSocket=Socket as unknown as typeof WebSocket
    const res={writeHead(){},write(line:string){lines.push(line)},end(){}} as unknown as ServerResponse
    const signal=new AbortController().signal
    let tool:unknown
    await streamAstra(res,signal,(run,emit)=>projectTurn(store,p,data,signal,run,emit),async o=>{
      const args=mode==='parse'?'{'+secret:JSON.stringify({steps,id:secret,batchFailure:middle})
      const first=o.call('lapin_execute',{command,args,batchFailure:middle})
      try{
        if(mode==='queued')await Promise.all([first,o.call('lapin_execute',{command,args})])
        else await first
      }catch(e){tool=e;throw new Problem('interrupted',409)}
      return {answer:'ok',threadId:'synthetic'}
    })
    assert.deepEqual(ops,['check',...(mode==='parse'?[]:['begin']),...(['begin','parse'].includes(mode)?[]:['execute']),
      ...(expected?[]:['doc.commit'])])
    const frames=lines.map(line=>JSON.parse(line))
    const row=frames.filter(f=>f.step?.index===0).at(-1).step
    assert.deepEqual(row.batchFailure,expected)
    assert.deepEqual(batchDetail(tool),expected)
    if(expected){
      assert.ok(tool instanceof Problem)
      assert.equal(tool.message,batchFailureText(expected,row.failureKind))
      assert.deepEqual(frames.at(-1),{error:tool.message,batchFailure:expected})
      assert.doesNotMatch(tool.message,/回滚|重试|未保留|重新发送/)
      assert.equal(row.target,undefined)
    }else assert.deepEqual(frames.at(-1),{done:true})
    if(mode==='queued'){
      const queued=frames.filter(f=>f.step?.index===1).at(-1).step
      assert.equal(queued.failureKind,'unknown')
      assert.equal(queued.batchFailure,undefined)
    }
    assert.ok(!lines.join('').includes(secret))
  }
  store.close()
  const db=new ProjectDirectory(entry)
  try{
    const rows=db.load().projects[0].dialogue!
    assert.equal(rows.length,cases.length)
    assert.ok(!JSON.stringify(rows).includes(secret))
    rows.forEach(({trace,edits},i)=>{
      const first=trace!.steps[0],expected=cases[i][1]
      assert.ok(first.kind==='tool')
      assert.deepEqual(first.batchFailure,expected)
      assert.equal(edits,expected?0:1)
      assert.equal(trace!.status,expected?'failed':'done')
    })
  }finally{db.close()}
})
