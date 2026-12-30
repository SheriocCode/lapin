import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import catalogue from '../../engine/src/Platform/Lapin.Protocol/catalogue.json' with {type:'json'}
import {astraPreflight} from '../server/astraPreflight.ts'
import {batchDetail,classifyAstraFailure,nativeFailure} from '../server/astraFailure.ts'
import {Problem} from '../server/policy.ts'
import {command} from './nativeCommand.ts'

const system='mep.createSystem'
const batch='edit.batch'
const make=(service:unknown,name='Synthetic')=>({command:system,args:{service,name}})
const floor=(id:string)=>({command:'storey.update',args:{id,name:'Edited',height:4}})
const edit=(steps:unknown[],extra={})=>({command:batch,args:JSON.stringify({steps,...extra})})
const good=make('coldWater'),bad=make('ColdWater')
const current=async()=>catalogue
const serial=()=>true
const graph={nodes:[{id:'B',type:'IfcBuilding'},{id:'F',type:'IfcBuildingStorey'}],relations:[]}
const read=async()=>graph
type Gate=ReturnType<typeof astraPreflight>
type Call=ReturnType<typeof edit>
async function reject(gate:Gate,call:Call,active:()=>Promise<unknown>=current,single=serial){
  try{await gate.check(call,JSON.parse(call.args),active,single)}
  catch(e){assert.ok(e instanceof Problem);return e}
  return assert.fail('Expected a local rejection')
}

test('structure is independent of the catalogue, with no native step claim',async()=>{
  for(const steps of [null,{},[],[null],[{}],[{command:2}],[{command:' '}],[floor('F'),{command:batch}]]){
    const error=await reject(astraPreflight(),{command:batch,args:JSON.stringify({steps})},async()=>assert.fail())
    assert.equal(classifyAstraFailure(error),'invalid_arguments')
    assert.deepEqual(batchDetail(error),{stage:'preflight',reason:Array.isArray(steps)&&steps.length===2?'nested_batch':'invalid_structure',
      ...Array.isArray(steps)&&steps.length?{step:steps.length}:{}})
    assert.match(error.message,/未发送/)
  }
  await reject(astraPreflight(),edit([good],{label:4}),async()=>assert.fail())
  const forged=nativeFailure('synthetic',{method:'project.astra',params:{op:'execute',call:{command:batch,args:{steps:[bad]}}},
    code:'invalid-argument',batchFailure:{stage:'preflight',reason:'service_rejected',step:1}})
  assert.deepEqual(batchDetail(forged),{stage:'unknown'})
})

test('native defaults, coercion, dynamic commands and prior-step references pass through',async()=>{
  for(const steps of [[good],[make(null)],[make(undefined)],[make(true)],[make(3)],[make({})],
    [{command:system,args:[]},{command:system}],[{command:'MEP.createSystem',args:bad.args}],
    [{command:'storey.create',args:{height:'4'}},floor('later')],[good,good]]){
    const call=edit(steps,{label:null})
    assert.equal(await astraPreflight().check(call,JSON.parse(call.args),async()=>assert.fail(),serial),undefined)
  }
})

test('only the verified live service enum rejects a string, only the original unsent error permits comparison',async()=>{
  const original=edit([floor('F'),bad]),fixed=edit([floor('F'),good])
  const gate=astraPreflight()
  const entry=catalogue.commands.find(x=>x.name===system)!
  const ambiguous={...entry,args:entry.args.map(a=>a.name==='service'?{...a,values:['coldWater','coldwater']}:a)}
  const stale=[{...catalogue,commands:catalogue.commands.map(c=>c===entry?ambiguous:c)},{},null,{...catalogue,format:0},{...catalogue,commands:[entry,entry]},
    {...catalogue,commands:[{...entry,args:[...entry.args,entry.args[0]]}]},
    {...catalogue,commands:[{...entry,args:entry.args.map(a=>({...a,values:['ColdWater']}))}]}]
  for(const active of stale){
    await assert.rejects(gate.check(original,JSON.parse(original.args),async()=>active,serial),
      e=>e instanceof Problem&&!/ColdWater|Synthetic|重试/.test(e.message)&&batchDetail(e)===undefined)
  }
  assert.equal(await gate.recheckBatch(undefined,fixed,current,read,serial),false)
  const error=await reject(gate,original)
  assert.deepEqual(batchDetail(error),{stage:'preflight',reason:'service_rejected',step:2})
  assert.equal(classifyAstraFailure(error),'service_rejected')
  assert.doesNotMatch(error.message,/ColdWater|Synthetic|重试/)
  assert.equal(await gate.recheckBatch(error,fixed,current,read,serial),true)
  assert.equal(await gate.recheckBatch(new Problem(error.message),fixed,current,read,serial),false)
  for(const active of stale)assert.equal(await gate.recheckBatch(error,fixed,async()=>active,read,serial),false)
  for(const state of [null,{}, {...graph,relations:undefined},{nodes:[],relations:[]},
    {...graph,nodes:[...graph.nodes,{id:'A',type:'IfcDistributionSystem'}]},
    {...graph,relations:[{class:'IfcRelServicesBuildings',relating:'F',related:['B']}]},
    {...graph,relations:[{relating:'F',related:['B']}]}]){
    assert.equal(await gate.recheckBatch(error,fixed,current,async()=>state,serial),false)
  }
  for(const call of [original,edit([good]),edit([floor('other'),good]),edit([good,floor('F')]),
    edit([floor('F'),make('COLDWATER')]),edit([floor('F'),make('gas')]),edit([floor('F'),make('hotWater')]),edit([floor('F'),make('gas','Changed')]),edit([floor('F'),good],{label:'changed'}),
    {...fixed,args:fixed.args.replace('"id"',String.raw`"i\u0064":"other","id"`)}]){
    assert.equal(await gate.recheckBatch(error,call,current,read,serial),false)
  }
  assert.equal(await gate.recheckBatch(error,fixed,current,read,()=>false),false)
  await gate.check(fixed,JSON.parse(fixed.args),current,serial)
  assert.equal(await gate.recheckBatch(error,fixed,current,read,serial),false)
})

test('multi-system, ambiguous and unproven batches never qualify even with a valid replacement',async()=>{
  const gate=astraPreflight()
  for(const call of [edit([good,bad]),edit([bad,bad]),edit([{command:'other',args:{}},bad]),
    edit([{command:system,args:{...bad.args,defaults:{}}}]),edit([bad],{extra:true}),
    {...edit([bad]),args:edit([bad]).args.replace('"service"',String.raw`"serv\u0069ce":"gas","service"`)},
    {...edit([bad]),args:edit([bad]).args.replace('"steps"','"steps":[],"steps"')}]){
    const error=await reject(gate,call)
    const fixed={...call,args:JSON.stringify(JSON.parse(call.args.replaceAll('ColdWater','coldWater')))}
    assert.equal(await gate.recheckBatch(error,fixed,current,read,serial),false)
  }
  const queued=await reject(gate,edit([bad]),current,()=>false)
  assert.equal(await gate.recheckBatch(queued,edit([good]),current,read,serial),false)
  const single=await reject(gate,edit([bad]))
  assert.equal(await gate.recheckBatch(single,edit([good]),current,read,serial),true)
})

type Snapshot={version:number;nodes:{id:string;type:string;name:string;props:Record<string,unknown>}[]
  relations:{class:string;relating:string;related:string[]}[]}

test('native socket: no send on rejection, same-turn system excluded, valid batch undo and reopen',async t=>{
  const home=realpathSync.native(mkdtempSync(join(tmpdir(),'batch-check-')))
  const env={LAPIN_STUDIO_HOME:home,LAPIN_USER_DIR:join(home,'user'),LAPIN_POINTCLOUD_CACHE:join(home,'cache'),
    CODEX_HOME:join(home,'empty'),STUDIO_CODEX_BIN:join(home,'missing.exe'),LAPIN_ASTRA_LIVE_TEST:''}
  mkdirSync(env.CODEX_HOME)
  const previous={...process.env},original=globalThis.WebSocket
  Object.assign(process.env,env)
  const {engineAddress,editorAvailable,closeEditors}=await import('../editor/bridge.ts')
  t.after(async()=>{
    globalThis.WebSocket=original
    await closeEditors()
    for(const key of Object.keys(env)){
      if(previous[key]===undefined)delete process.env[key]
      else process.env[key]=previous[key]
    }
    rmSync(home,{recursive:true,force:true,maxRetries:6,retryDelay:150})
  })
  if(!editorAvailable()){
    assert.notEqual(process.env.LAPIN_STUDIO_DEV,'1')
    return t.skip('Build the Studio engine or select a dev slot')
  }
  const {projectTurn}=await import('../server/astraTurn.ts')
  const {Store,digestFile}=await import('../server/store.ts')
  const {ProjectDirectory,createProjectDirectory}=await import('../server/projectDirectory.ts')
  const store=new Store(new ProjectDirectory(createProjectDirectory(join(home,'Synthetic'))))
  store.index=async()=>{}
  const file=store.makeImport('sample.xyz')
  writeFileSync(file,'0 0 0\n')
  const p=store.addSource(file,'Synthetic',digestFile(file))
  const {url}=await engineAddress()
  const snapshot=()=>command<Snapshot>(url,'doc.nodes',{})
  const history=()=>command<{undoCount:number}>(url,'doc.history',{})
  const ops:string[]=[]
  globalThis.WebSocket=class extends original {
    override send(body:string){
      const {method,params}=JSON.parse(body)
      if(method==='project.astra'||method==='doc.commit')ops.push(params.op??method)
      super.send(body)
    }
  }
  try{
    for(const scenario of ['structure','enum','prior system','direct','manually corrected']){
      await t.test(scenario,async()=>{
        const id=randomUUID(),modelFile=id+'.lapin'
        const path=store.storage.project!.model(modelFile,true)
        p.direct=[{id,modelFile,goal:'test',started:1,ended:2,status:'ready',commands:0}]
        await command(url,'project.new',{plain:true})
        await command(url,'project.save',{path})
        const before=await snapshot()
        const level=before.nodes.find(n=>n.type==='IfcBuildingStorey')!
        const building=before.nodes.find(n=>n.type==='IfcBuilding')!
        const first=floor(level.id),fixed=edit([first,good])
        const data={id,view:'3d',selection:[],files:[],version:before.version,confirm:true,text:'test'}
        const success=scenario==='direct'||scenario==='manually corrected'
        const prior=scenario==='prior system'
        ops.length=0
        let reached=false
        const turn=projectTurn(store,p,data,new AbortController().signal,async o=>{
          if(prior)await o.call('lapin_execute',{command:system,args:JSON.stringify(good.args)})
          if(prior||scenario==='manually corrected'){
            const gate=astraPreflight()
            const active=()=>command(url,'session.catalogue',{})
            const error=await reject(gate,edit([first,bad]),active)
            assert.equal(await gate.recheckBatch(error,fixed,active,snapshot,serial),!prior)
          }
          if(success)await o.call('lapin_execute',fixed)
          else{
            const start=ops.length
            const call=scenario==='structure'?edit([]):edit([first,bad])
            await assert.rejects(o.call('lapin_execute',call),e=>{
              assert.equal(batchDetail(e)?.stage,'preflight')
              return true
            })
            assert.equal(o.signal?.aborted,scenario!=='enum')
            if(scenario!=='enum')await assert.rejects(o.call('lapin_execute',fixed))
            assert.deepEqual(ops.slice(start).filter(op=>op==='begin'||op==='execute'),[])
          }
          reached=true
          return {answer:'ok',threadId:'synthetic'}
        })
        if(success)assert.deepEqual(await turn,{writes:1})
        else await assert.rejects(turn,e=>batchDetail(e)?.stage==='preflight')
        assert.ok(reached)
        assert.deepEqual(ops.filter(op=>op!=='check'&&op!=='nodes'),success?['begin','execute','doc.commit']:prior?['begin','execute']:[])
        assert.equal((await history()).undoCount,success?1:0)
        if(success){
          const edited=await snapshot()
          const systems=edited.nodes.filter(n=>n.type==='IfcDistributionSystem')
          assert.equal(systems.length,1)
          assert.equal(systems[0].props.service,'coldWater')
          assert.equal(edited.nodes.find(n=>n.id===level.id)?.name,'Edited')
          const links=edited.relations.filter(r=>r.class==='IfcRelServicesBuildings')
          assert.equal(links.length,1)
          assert.equal(links[0].relating,systems[0].id)
          assert.deepEqual(links[0].related,[building.id])
          await command(url,'doc.undo',{})
          const undone=await snapshot()
          assert.deepEqual(undone.nodes,before.nodes)
          assert.deepEqual(undone.relations,before.relations)
          await command(url,'doc.redo',{})
          await command(url,'project.save',{path})
          await command(url,'project.new',{plain:true})
          await command(url,'project.open',{path})
          const reopened=await snapshot()
          assert.deepEqual(reopened.nodes,edited.nodes)
          assert.deepEqual(reopened.relations,edited.relations)
        }else{
          let after=await snapshot()
          for(let i=0;i<100&&after.nodes.length!==before.nodes.length;i++){await delay(30);after=await snapshot()}
          assert.deepEqual(after.nodes,before.nodes)
          assert.deepEqual(after.relations,before.relations)
        }
      })
    }
  }finally{store.close()}
})
