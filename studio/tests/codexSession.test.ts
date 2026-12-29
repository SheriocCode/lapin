import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test,after } from 'node:test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { CodexClient } from '../server/codexClient.ts'

const dir=mkdtempSync(join(tmpdir(),'lapin-codex-test-'))
process.env.LAPIN_STUDIO_HOME=dir
const {streamAstra}=await import('../server/astraStream.ts')
const {runCodex,conversation,codexControl,codexBusy,codexModel,validateMove}=await import('../server/codex.ts')
after(()=>rmSync(dir,{recursive:true,force:true}))
const scope='b'.repeat(64)
const req={scope,allowRemote:true,prompt:'检查选择'}
const identity={threadId:'thread-x',turnId:'turn-y'}
class Fake extends CodexClient {
  static live:Fake
  methods:string[]=[]
  event:ConstructorParameters<typeof CodexClient>[1]
  tool:ConstructorParameters<typeof CodexClient>[2]
  ended=false
  constructor(...args:ConstructorParameters<typeof CodexClient>){
    super(...args)
    this.event=args[1]
    this.tool=args[2]
    Fake.live=this
  }
  override async start(){}
  override async request<T>(method:string,params:any):Promise<T>{
    this.methods.push(method)
    if(method.startsWith('thread/')){
      if(method==='thread/resume')assert.equal(params.threadId,identity.threadId)
      assert.equal(params.sandbox,'read-only')
      return {thread:{id:identity.threadId},model:codexModel} as T
    }
    if(method==='turn/steer')assert.equal(params.expectedTurnId,identity.turnId)
    return {turn:{id:identity.turnId}} as T
  }
  completeTurn(){
    this.event('item/agentMessage/delta',{...identity,itemId:'a',delta:'检查'})
    this.event('item/completed',{...identity,item:{id:'a',type:'agentMessage',text:'检查完毕'}})
    this.event('turn/completed',{...identity,turn:{id:identity.turnId,status:'completed'}})
  }
  override close(){this.ended=true}
}
test('Conversation binds tool responses to the active turn and ticket, streams, steers and resumes by project',async()=>{
  const events:any[]=[]
  const run=conversation(req,e=>events.push(e),new AbortController().signal,Fake)
  await new Promise(resolve=>setImmediate(resolve))
  const c=Fake.live
  const channel=events[0].channel
  assert.ok(codexBusy())
  await assert.rejects(conversation(req,()=>{},new AbortController().signal,Fake),/其他请求/)
  await codexControl('steer',{channel,text:'同时检查连接'})
  const call={...identity,tool:'lapin_selection',arguments:{}}
  await assert.rejects(c.tool({...call,turnId:'wrong'}))
  await assert.rejects(c.tool({...call,tool:'project.save'}))
  const result=c.tool(call)
  const ticket=events.at(-1).ticket
  assert.throws(()=>codexControl('result',{channel,ticket:'other',result:'bad'}))
  codexControl('result',{channel,ticket,result:'synthetic'})
  assert.equal(await result,'synthetic')
  assert.throws(()=>codexControl('result',{channel,ticket,result:'replay'}))
  assert.throws(()=>codexControl('result',{channel,result:'missing ticket'}))
  c.event('turn/completed',{...identity,threadId:'other',turn:{id:identity.turnId,status:'failed'}})
  c.completeTurn()
  await run
  assert.equal(events.at(-1).done,true)
  assert.equal(c.ended,true)
  assert.ok(!codexBusy())
  const h=await codexControl('history',{scope})
  assert.deepEqual(h?.lines.map(s=>s.text),[req.prompt,'同时检查连接','检查完毕'])
  assert.throws(()=>codexControl('steer',{channel,text:'late'}))
  assert.deepEqual(await codexControl('history',{scope:'a'.repeat(64)}),{lines:[]})
  const next=conversation(req,()=>{},new AbortController().signal,Fake)
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(Fake.live.methods,['thread/resume','turn/start'])
  Fake.live.completeTurn()
  await next
})
test('Consent, scope and interruption guard model access. Aborted turns are not recorded.',async()=>{
  const cancel=new AbortController()
  await assert.rejects(conversation({...req,allowRemote:false},()=>{},cancel.signal,Fake))
  await assert.rejects(conversation({...req,scope:'../project'},()=>{},cancel.signal,Fake))
  const run=conversation({...req,fresh:true},()=>{},cancel.signal,Fake)
  await new Promise(resolve=>setImmediate(resolve))
  cancel.abort()
  await assert.rejects(run,/已停止/)
  assert.deepEqual(Fake.live.methods,['thread/start','turn/start','turn/interrupt'])
  assert.equal(Fake.live.ended,true)
  assert.equal(codexBusy(),false)
})
test('Section images need per-turn consent, a matching tool, a bounded raster and a live ticket',async()=>{
  const png=Buffer.alloc(40)
  png.write('89504e470d0a1a0a',0,'hex')
  png.write('IHDR',12)
  png.writeUInt32BE(640,16);png.writeUInt32BE(384,20)
  const image='data:image/png;base64,'+png.toString('base64')
  for(const allowSectionImages of [false,true]){
    const events:any[]=[]
    const run=conversation({...req,allowSectionImages},e=>events.push(e),new AbortController().signal,Fake)
    await new Promise(resolve=>setImmediate(resolve))
    const c=Fake.live
    const args={plane:'XY',positionPct:50,thicknessMm:150}
    const call={...identity,tool:'lapin_section',arguments:args}
    await assert.rejects(c.tool({...call,arguments:{...args,plane:'unsupported'}}))
    const received:string[]=[]
    for(let i=0;i<4;i++){
      const answer=c.tool(call,uri=>received.push(uri))
      const e=events.at(-1)
      assert.deepEqual(e.section,args)
      const payload={channel:e.channel,ticket:e.ticket,result:'section'}
      assert.throws(()=>codexControl('result',{...payload,image:'https://example.invalid/'}))
      if(!allowSectionImages)assert.throws(()=>codexControl('result',{...payload,image}))
      codexControl('result',{...payload,image:allowSectionImages?image:undefined})
      assert.equal(await answer,'section')
    }
    assert.equal(received.length,allowSectionImages?4:0)
    await assert.rejects(c.tool(call),/四个剖面/)
    const text=c.tool({...call,tool:'lapin_selection',arguments:{}},uri=>received.push(uri))
    const event=events.at(-1)
    assert.throws(()=>codexControl('result',{...event,result:'wall',image}))
    codexControl('result',{...event,result:'wall'})
    await text
    c.completeTurn()
    await run
    assert.ok(!JSON.stringify(await codexControl('history',{scope})).includes(image))
  }
})
test('Wall displacement is finite and bounded in millimetres',()=>{
  for(const [dxMm,dyMm] of [[0,0],[900,900],[-1001,0],[NaN,0],[0,Infinity],[.01,0]]){
    assert.throws(()=>validateMove({id:'wall',dxMm,dyMm}))
  }
  assert.deepEqual(validateMove({id:'W7',dxMm:-100,dyMm:0,command:'save'}),{id:'W7',dxMm:-100,dyMm:0})
})

test('Astra streams public text and operations before completion, without command payloads',async t=>{
  let release!:()=>void
  const pause=new Promise<void>(resolve=>{release=resolve})
  const server=createServer((_,res)=>{
    void streamAstra(res,new AbortController().signal,async run=>{
      await run({key:'progress',instructions:'',prompt:'test',tools:[],call:async()=>''})
    },o=>runCodex(o,Fake))
    setImmediate(async()=>{
      const c=Fake.live
      c.event('turn/started',{...identity,turn:{id:identity.turnId}})
      c.event('item/agentMessage/delta',{...identity,itemId:'a',delta:'检查'})
      c.event('item/started',{...identity,item:{type:'commandExecution',command:'private'}})
      c.event('item/completed',{...identity,item:{type:'commandExecution',aggregatedOutput:'private',exitCode:0}})
      c.event('item/completed',{...identity,item:{type:'reasoning',text:'private'}})
      await pause
      c.event('item/completed',{...identity,item:{id:'a',type:'agentMessage',text:'检查完成'}})
      c.event('turn/completed',{...identity,turn:{id:identity.turnId,status:'completed'}})
    })
  })
  server.listen(0,'127.0.0.1')
  t.after(()=>{release();server.closeAllConnections();server.close()})
  await once(server,'listening')
  const addr=server.address()
  assert.ok(addr&&typeof addr!=='string')
  const response=await fetch('http://127.0.0.1:'+addr.port,{signal:AbortSignal.timeout(5000)})
  const reader=response.body!.getReader()
  let raw=''
  const decoder=new TextDecoder()
  while(true){
    const {done,value}=await reader.read()
    if(done)break
    raw+=decoder.decode(value,{stream:true})
    if(raw.includes('命令执行完成')){
      assert.match(raw,/检查/)
      release()
    }
  }
  assert.doesNotMatch(raw,/private/)
  const frames=raw.trim().split('\n').map(line=>JSON.parse(line))
  assert.equal(frames.map(f=>f.delta).join(''),'检查完成')
  assert.ok(frames.some(f=>f.actions===1))
  assert.deepEqual(frames.at(-1),{done:true})
})

test('project stream exposes only public messages and filtered command records with stable slots',async()=>{
  const {capture}=await import('../server/astraProcess.ts')
  const frames:unknown[]=[]
  const log=capture(dir,undefined,f=>frames.push(f))
  const run=runCodex({key:'public-events',prompt:'synthetic',instructions:'',tools:[],call:async()=>'',
    message:log.message,event:log.event},Fake)
  await new Promise(resolve=>setImmediate(resolve))
  const client=Fake.live
  const item={id:'cmd',type:'commandExecution',command:'python check.py'}
  client.event('item/agentMessage/delta',{...identity,itemId:'initial',delta:'检查'})
  client.event('item/completed',{...identity,item:{type:'reasoning',id:'x',text:'private'}})
  client.event('item/started',{...identity,item})
  client.event('item/completed',{...identity,turnId:'other',item:{...item,aggregatedOutput:'private'}})
  client.event('item/commandExecution/outputDelta',{...identity,itemId:'cmd',delta:'count=5\ntoken=private\n'})
  client.event('item/completed',{...identity,item:{...item,exitCode:0,durationMs:42}})
  client.event('item/completed',{...identity,item:{id:'initial',type:'agentMessage',text:'先检查点数'}})
  client.completeTurn()
  const result=await run
  const trace=log.finish('done')
  assert.equal(result.answer,'先检查点数\n\n检查完毕')
  assert.deepEqual(trace.steps.map(s=>s.kind),['message','command','message'])
  assert.doesNotMatch(JSON.stringify(frames),/private|reasoning/)
  assert.match(JSON.stringify(frames),/count=5/)
})
