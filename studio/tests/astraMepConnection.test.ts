import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import test from 'node:test'
import {isDeepStrictEqual} from 'node:util'
import type {TurnOptions} from '../server/codex.ts'
import {command} from './nativeCommand.ts'

type Entity={id:string}
type Snapshot={
  version:number
  nodes:Entity[]
  relations:(Entity & {class:string;relating:string;related:string[]})[]
  state:{dirty:boolean;path:string}
}
type End={runId?:string;station?:number;nodeId?:string;port?:string}
type Network=(Entity & {nodes:Entity[];runs:(Entity & {end?:End})[]})[]
type Open=(Entity & {end:string})[]
type Edit={command:string;args:object}
const byId=(a:Entity,b:Entity)=>a.id.localeCompare(b.id)
function topology(network:Network,open:Open){
  for(const system of network){
    system.nodes.sort(byId)
    system.runs.sort(byId)
  }
  return {network:network.sort(byId),open:open.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)))}
}
function endpoint(network:Network,id:string){
  const run=network.flatMap(s=>s.runs).find(r=>r.id===id)
  assert.ok(run)
  return run.end
}

test('projectTurn preserves MEP connection integrity',async t=>{
  const root=resolve(import.meta.dirname,'../../.artifacts')
  mkdirSync(root,{recursive:true})
  const home=mkdtempSync(join(root,'astra-connect-'))
  const env={LAPIN_STUDIO_HOME:home,LAPIN_USER_DIR:join(home,'user'),LAPIN_POINTCLOUD_CACHE:join(home,'cache'),
    CODEX_HOME:join(home,'empty'),STUDIO_CODEX_BIN:join(home,'missing.exe'),LAPIN_ASTRA_LIVE_TEST:''}
  mkdirSync(env.CODEX_HOME)
  const previous={...process.env}
  Object.assign(process.env,env)
  const original=globalThis.WebSocket
  let closeStore:(()=>void)|undefined
  t.after(()=>{
    globalThis.WebSocket=original
    closeStore?.()
    for(const key of Object.keys(env)){
      if(previous[key]===undefined)delete process.env[key]
      else process.env[key]=previous[key]
    }
    rmSync(home,{recursive:true,force:true,maxRetries:6,retryDelay:150})
  })
  const {engineAddress,editorAvailable,closeEditors}=await import('../editor/bridge.ts')
  if(!editorAvailable()){
    assert.notEqual(process.env.LAPIN_STUDIO_DEV,'1')
    return t.skip('Build the Studio engine or select a dev slot')
  }
  const {projectTurn}=await import('../server/astraTurn.ts')
  const {Store,digestFile}=await import('../server/store.ts')
  const {ProjectDirectory,createProjectDirectory}=await import('../server/projectDirectory.ts')
  const store=new Store(new ProjectDirectory(createProjectDirectory(join(home,'Synthetic'))))
  closeStore=()=>store.close()
  store.index=async()=>{}
  const file=store.makeImport('sample.xyz')
  writeFileSync(file,'0 0 0\n')
  const p=store.addSource(file,'Synthetic',digestFile(file))
  let {url}=await engineAddress()
  let source='',main='',old='',meter=''
  const rpc=<T=void>(method:string,args:Record<string,unknown>={})=>command<T>(url,method,args)
  const snapshot=()=>rpc<Snapshot>('doc.nodes')
  const history=()=>rpc<{undoCount:number;redoCount:number}>('doc.history')
  async function read(){
    const {nodes,relations}=await snapshot()
    const query=<T>(name:string)=>rpc<T>('doc.query',{name,args:{}})
    const quantities=await rpc<Record<string,{quantities:{name:string;value:number}[]}[]>>('quantities.many',{ids:[source]})
    const length=quantities[source][0].quantities.find(q=>q.name==='Length')?.value
    assert.ok(length && length>0)
    return {nodes:nodes.sort(byId),relations:relations.sort(byId),length,
      ...topology(await query<Network>('mep.network'),await query<Open>('mep.openPorts'))}
  }
  type Graph=Awaited<ReturnType<typeof read>>
  const saved:{name:string;path:string;expected:Graph}[]=[]
  const execute=(o:TurnOptions,{command,args}:Edit)=>o.call('lapin_execute',{command,args:JSON.stringify(args)})
  async function turn(id:string,run:(o:TurnOptions)=>Promise<void>){
    const data={id,view:'3d',selection:[],files:[],version:(await snapshot()).version,confirm:true,text:'test'}
    return projectTurn(store,p,data,new AbortController().signal,async o=>{
      await run(o)
      return {answer:'ok',threadId:'synthetic'}
    })
  }

  // Observe actual outbound edits and native errors without altering either payload.
  const sent:Edit[]=[],errors:string[]=[]
  let commits=0
  globalThis.WebSocket=class extends original {
    override send(body:string){
      const {id,method,params}=JSON.parse(body)
      if(method==='doc.commit')commits++
      if(method==='project.astra'&&params.op==='execute'){
        sent.push(params.call)
        const observe=(event:MessageEvent)=>{
          const b=Buffer.from(event.data)
          const reply=JSON.parse(b.toString('ascii',0,4)==='LPF1'?b.toString('utf8',8,8+b.readUInt32LE(4)):b.toString())
          if(reply.id!==id)return
          this.removeEventListener('message',observe)
          if(reply.error)errors.push(reply.error)
        }
        this.addEventListener('message',observe)
      }
      super.send(body)
    }
  }
  try{
    const draft=()=>{
      const id=randomUUID(),modelFile=id+'.lapin'
      p.direct=[{id,modelFile,goal:'test',started:1,ended:2,status:'ready',commands:0}]
      return {id,path:store.storage.project!.model(modelFile,true)}
    }
    const base=draft()
    await rpc('project.new',{plain:true})
    await rpc('project.save',{path:base.path})
    await turn(base.id,async o=>{
      const create=async(command:string,args:object):Promise<string>=>{
        const {result}=JSON.parse(await execute(o,{command:'mep.'+command,args}))
        assert.ok(result.id)
        return result.id
      }
      const systemId=await create('createSystem',{service:'coldWater'})
      const draw=(points:number[][])=>create('drawRun',{systemId,points,elevation:1.25})
      main=await draw([[0,0],[12,0]])
      old=await draw([[0,6],[12,6]])
      source=await draw([[7,10],[7,6]])
      meter=await create('placeNode',{role:'waterMeter',systemId,x:4.1,y:0,connect:false})
    })
    const connect=(args:object):Edit=>({command:'mep.connect',args:{runId:source,...args}})
    const target=(args:object={})=>({to:{runId:main,...args}})
    const first=connect(target({station:3}))
    function check(graph:Graph,want?:End){
      const links=graph.relations.filter(r=>r.class==='IfcRelConnectsPorts')
      assert.deepEqual(links.map(r=>[r.relating,r.related]),want?[[source,[want.runId??want.nodeId]]]:[])
      const end=endpoint(graph.network,source)
      if(want)for(const [key,value] of Object.entries(want))assert.equal(end?.[key as keyof End],value)
      else assert.ok(!end)
      assert.equal(graph.open.some(p=>p.id===source&&p.end==='end'),!want)
      if(!want?.nodeId)assert.equal(graph.length,want?.runId===main?10:4)
    }
    const prior={runId:old,station:5}
    const connected=draft()
    await rpc('project.save',{path:base.path})
    const free=await read()
    check(free)
    saved.push({name:'contact without edge',path:base.path,expected:free})
    await rpc('project.save',{path:connected.path})
    await turn(connected.id,async o=>{await execute(o,connect({end:'end',to:prior}))})
    const linked=await read()
    check(linked,prior)
    await rpc('project.save',{path:connected.path})
    saved.push({name:'existing branch',path:connected.path,expected:linked})

    type Case={name:string;args:object;want?:End;free?:boolean;mode?:'tools'|'batch'}
    const station=(station:number)=>({runId:main,station})
    const node={nodeId:meter,port:'in'}
    const probe='SyntheticInvalidStation'
    const cases:Case[]=[
      {name:'branch',free:true,args:target({station:3}),want:station(3)},
      {name:'replace branch',args:target({station:3}),want:station(3)},
      {name:'clamp string',args:target({station:'14'}),want:station(12)},
      {name:'start station',args:target({station:0}),want:station(0)},
      {name:'plan point',args:target({at:[2,1]}),want:station(2)},
      {name:'project source',args:target(),want:station(7)},
      {name:'meter',args:{to:node},want:node},
      {name:'flat meter',args:node,want:node},
      {name:'invalid source end',free:true,args:{end:'END',...target({station:3})}},
      {name:'invalid replacement end',args:{end:'END',...target({station:3})}},
      {name:'empty',args:{to:{}}},
      {name:'wrong target key',args:{to:{targetRunId:main}}},
      {name:'wrong station key',args:target({Station:3})},
      {name:'null station',args:target({station:null})},
      {name:'invalid station',args:target({station:probe})},
      {name:'bad point',args:target({at:[2,probe]})},
      {name:'two locations',args:target({station:3,at:[2,1]})},
      {name:'bad station with valid point',args:target({station:probe,at:[2,1]})},
      {name:'two targets',args:target({nodeId:meter})},
      {name:'outer node',args:{...node,...target({station:3})}},
      {name:'outer station',args:{station:3,...target()}},
    ]
    for(const mode of ['tools','batch'] as const){
      cases.push({name:mode+' self connection',mode,args:{to:{runId:source}}},
        {name:mode+' empty',mode,args:{to:{}}},
        {name:mode+' bad station',mode,args:target({station:probe})})
    }
    for(const {name,args,want,mode,free:unlinked} of cases)await t.test(name,async()=>{
      const {id,path}=draft()
      await rpc('project.open',{path:unlinked?base.path:connected.path})
      await rpc('project.save',{path})
      const bytes=readFileSync(path)
      const before=await read(),stack=await history()
      assert.deepEqual(before,unlinked?free:linked)
      const last=connect(args)
      const edits=mode==='batch'?[{command:'edit.batch',args:{steps:[first,last]}}]:mode==='tools'?[first,last]:[last]
      sent.length=errors.length=commits=0
      let toolError:unknown,turnError:unknown,intermediate:End|undefined
      let result,aborted=false
      try{
        result=await turn(id,async o=>{
          if(mode==='tools'){
            await execute(o,first)
            const network=JSON.parse(await o.call('lapin_query',{name:'mep.network',args:'{}'}))
            intermediate=endpoint(network,source)
          }
          // Even if the assistant catches the tool error and returns success, the turn must fail.
          try{await execute(o,edits.at(-1)!)}catch(e){toolError=e;aborted=o.signal?.aborted===true}
        })
      }catch(e){turnError=e}
      const after=await read()
      const copy=join(home,name+'.lapin')
      const message=p.dialogue!.at(-1)!
      const trace=message.trace!
      const done=await history()
      const state=(await snapshot()).state
      assert.ok(bytes.equals(readFileSync(path)))
      await rpc('project.save',{path:copy})
      saved.push({name,path:copy,expected:want?after:before})
      assert.deepEqual(sent,edits)
      assert.equal(trace.steps.filter(s=>s.kind==='notice').length,0)
      if(mode==='tools'){
        assert.equal(intermediate?.runId,main)
        assert.equal(intermediate?.station,3)
      }
      if(want){
        assert.ifError(turnError)
        assert.ifError(toolError)
        assert.deepEqual(result,{writes:1})
        assert.equal(commits,1)
        assert.equal(message.edits,1)
        assert.equal(trace.status,'done')
        assert.equal(done.undoCount,stack.undoCount+1)
        assert.equal(done.redoCount,0)
        assert.ok(state.dirty)
        check(after,want)
        await rpc('doc.undo')
        assert.deepEqual(await read(),before)
        await rpc('doc.redo')
        assert.deepEqual(await read(),after)
      }else{
        assert.ok(toolError instanceof Error && turnError instanceof Error && aborted,'expected fatal edit rejection')
        assert.equal(errors.length,1)
        const visible=JSON.stringify([toolError.message,turnError.message,message])
        assert.ok(!visible.includes(errors[0])&&!visible.includes(probe),'native error or argument leaked')
        assert.equal(trace.status,'failed')
        assert.equal(trace.steps.filter(s=>s.kind==='tool'&&s.edit&&s.status==='failed').length,1)
        if(mode==='batch')assert.ok(trace.steps.some(s=>s.kind==='tool'&&s.batchFailure?.stage==='step'&&s.batchFailure.step===2))
        assert.equal(message.edits,0)
        assert.equal(commits,0)
        assert.deepEqual(done,stack)
        assert.equal(state.dirty,false)
        assert.deepEqual(after,before)
      }
    })
    await closeEditors()
    url=(await engineAddress()).url
    for(const {name,path,expected} of saved)await t.test('reopen '+name,async()=>{
      await rpc('project.open',{path})
      assert.equal((await snapshot()).state.dirty,false)
      assert.equal((await history()).undoCount,0)
      const actual=await read()
      for(const key of Object.keys(expected) as (keyof Graph)[])
        assert.ok(isDeepStrictEqual(actual[key],expected[key]),'reopened '+key+' changed')
    })
  }finally{await closeEditors()}
})
