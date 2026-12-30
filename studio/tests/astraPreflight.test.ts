import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import test from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import catalogue from '../../engine/src/Platform/Lapin.Protocol/catalogue.json' with {type:'json'}
import {astraPreflight} from '../server/astraPreflight.ts'
import {batchDetail,classifyAstraFailure} from '../server/astraFailure.ts'
import {Problem} from '../server/policy.ts'
import {command} from './nativeCommand.ts'

const system='mep.createSystem'
const secret='C:/private/fake-script.ps1'
const bad={service:'ColdWater',name:'private-name'}
const good={...bad,service:'coldWater'}
const edit=(args:object,command=system)=>({command,args:JSON.stringify(args)})
const entry=catalogue.commands.find(item=>item.name===system)!
const current={format:catalogue.format,commands:[entry]}
const serial=()=>true
const gateWithBuilding=()=>astraPreflight(async()=>({nodes:[{id:'B',type:'IfcBuilding'}],relations:[]}))

test('only a complete live definition and flat unambiguous arguments permit correction',async()=>{
  const [service,...rest]=entry.args
  const altered=(change:object)=>({...entry,args:[{...service,...change},...rest]})
  for(const commands of [[],[entry,entry],[{...entry,name:system+'X'}],[{...entry,args:[service]}],
    [altered({default:'gas'})],[altered({values:['heating']})],[altered({values:Array(11).fill('heating')})],
    [altered({doc:secret.repeat(5000)})],[{...entry,args:[service,service,...rest]}]]){
    await assert.rejects(gateWithBuilding().check(edit(bad),bad,async()=>({...current,commands}),serial),Problem)
  }
  const timeout=new Problem('timeout',504)
  await assert.rejects(gateWithBuilding().check(edit(bad),bad,async()=>{throw timeout},serial),e=>e===timeout)
  const changed=gateWithBuilding()
  assert.ok(await changed.check(edit(bad),bad,async()=>current,serial) instanceof Problem)
  await assert.rejects(changed.check(edit(good),good,async()=>({...current,commands:[]}),serial),Problem)
  for(const args of [{...bad,name:1},{...bad,service:' '},{...bad,extra:true},{...bad,defaults:{size:-1}},
    {...bad,defaults:{}},{...bad,defaults:null},{...bad,['__proto__']:{}}, {...bad,name:{nested:secret}}]){
    await assert.rejects(gateWithBuilding().check(edit(args),args,async()=>current,serial),Problem)
  }
  const duplicate='{"service":"gas","servi\\u0063e":"ColdWater"}'
  await assert.rejects(gateWithBuilding().check({command:system,args:duplicate},JSON.parse(duplicate),async()=>current,serial),Problem)
  for(const args of [{},{service:null},good,{service:3},Object.create(bad)]){
    assert.equal(await gateWithBuilding().check(edit(args),args,async()=>assert.fail(),serial),undefined)
  }
  for(const retry of [edit({}),edit({service:null}),edit({service:'gas'}),edit({...bad,service:'COLDWATER'}),edit(bad),edit(good,'storey.update'),edit(good,system+' ')]){
    const gate=gateWithBuilding()
    assert.ok(await gate.check(edit(bad),bad,async()=>current,serial) instanceof Problem)
    await assert.rejects(gate.check(retry,JSON.parse(retry.args),async()=>current,serial),Problem)
  }
})

type Snapshot={version:number;nodes:{id:string;type:string;name:string;props:Record<string,unknown>}[];relations:unknown[]}
test('simulated assistant on one native Astra socket per turn',async t=>{
  const root=resolve(import.meta.dirname,'../../.artifacts')
  mkdirSync(root,{recursive:true})
  const home=realpathSync.native(mkdtempSync(join(root,'preflight-test-')))
  const env={LAPIN_STUDIO_HOME:home,LAPIN_USER_DIR:join(home,'user'),LAPIN_POINTCLOUD_CACHE:join(home,'cache'),
    CODEX_HOME:join(home,'empty'),STUDIO_CODEX_BIN:join(home,'missing.exe')}
  mkdirSync(env.CODEX_HOME)
  const previous={...process.env}
  Object.assign(process.env,env)
  let close=async()=>{}
  t.after(async()=>{
    await close()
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
  close=async()=>{store.close();await closeEditors()}
  store.index=async()=>{}
  const file=store.makeImport('sample.xyz')
  writeFileSync(file,'0 0 0\n')
  const p=store.addSource(file,'Synthetic',digestFile(file))
  const {url}=await engineAddress()
  const snapshot=()=>command<Snapshot>(url,'doc.nodes',{})
  const history=()=>command<{undoCount:number}>(url,'doc.history',{})
  const original=globalThis.WebSocket
  for(const scenario of ['first','after floor','abandon','queued','queued retry','cancel','disconnect','conflict','second refusal','batch','secret','invalid second system','sent failure']){
    await t.test(scenario,async child=>{
      const id=randomUUID(),modelFile=id+'.lapin'
      const path=store.storage.project!.model(modelFile,true)
      p.direct=[{id,modelFile,goal:'test',started:1,ended:2,status:'ready',commands:0}]
      await command(url,'project.new',{plain:true})
      await command(url,'project.save',{path})
      const before=await snapshot()
      const floor=before.nodes.find(n=>n.type==='IfcBuildingStorey')!
      const data={id,view:'3d',selection:[],files:[],version:before.version,confirm:true,text:'test'}
      const ops:string[]=[]
      let socket:WebSocket|undefined
      globalThis.WebSocket=class extends original {
        override send(body:string){
          const {method,params}=JSON.parse(body)
          if(params.op==='check')socket=this
          if(this===socket)ops.push(params.op??method)
          super.send(body)
        }
      }
      child.after(()=>{globalThis.WebSocket=original})
      const controller=new AbortController()
      const success=scenario==='first'||scenario==='after floor'
      const prior=scenario!=='first'&&scenario!=='conflict'
      let reached=false
      const turn=projectTurn(store,p,data,controller.signal,async o=>{
        const execute=(args:object,cmd=system)=>o.call('lapin_execute',edit(args,cmd))
        if(prior)await execute({id:floor.id,name:'Edited',height:4},'storey.update')
        const prefix=prior?['check','begin','execute']:['check']
        if(scenario==='queued'){
          const results=await Promise.allSettled([execute(bad),execute(good)])
          assert.deepEqual(results.map(r=>r.status),['rejected','rejected'])
          assert.ok(o.signal?.aborted)
          assert.deepEqual(ops,prefix)
        }else if(scenario==='secret'){
          await assert.rejects(execute({...bad,service:secret}),e=>e instanceof Problem&&!/private|重试/.test(e.message))
          assert.ok(o.signal?.aborted)
          await assert.rejects(execute(good))
          assert.deepEqual(ops,[...prefix,'session.catalogue'])
        }else if(scenario==='batch'){
          // The second step depends on a model lookup that only the engine can reject.
          await assert.rejects(execute({steps:[{command:system,args:good},{command:'storey.update',args:{id:'missing'}}]},'edit.batch'),
            e=>{assert.deepEqual(batchDetail(e),{stage:'step',step:2,command:'storey.update',reason:'command_rejected'});return true})
          assert.ok(o.signal?.aborted)
          assert.deepEqual(ops,[...prefix,'execute'])
        }else{
          await assert.rejects(execute(bad),e=>{
            assert.ok(e instanceof Problem)
            assert.equal(classifyAstraFailure(e),'service_rejected')
            assert.match(e.message,/未发送.*coldWater.*重试一次/)
            assert.match(e.message,/lapin_catalogue.*ASCII.*不得更换服务/)
            assert.doesNotMatch(e.message,/private/)
            return true
          })
          assert.deepEqual(ops,[...prefix,'session.catalogue','nodes'])
          assert.ok(!o.signal?.aborted)
          const result=await o.call('lapin_catalogue',{filter:system})
          assert.match(result,/coldWater/)
          await o.call('lapin_query',{name:'layers.classMap',args:'{}'})
          if(scenario==='cancel')controller.abort()
          else if(scenario==='conflict'){
            await command(url,'doc.execute', {command:'storey.update',args:{id:floor.id,name:'Manual',height:4}})
            await assert.rejects(execute(good))
            assert.ok(o.signal?.aborted)
          }else if(scenario==='queued retry'){
            const results=await Promise.allSettled([execute(good),execute(good)])
            assert.deepEqual(results.map(r=>r.status),['rejected','rejected'])
            assert.equal(ops.filter(op=>op==='execute').length,1)
          }else if(scenario==='disconnect'){
            socket!.close()
            await assert.rejects(execute(good))
          }else if(scenario!=='abandon'){
            await execute(good)
            if(scenario==='second refusal')await assert.rejects(execute(bad))
            if(scenario==='invalid second system'){
              await assert.rejects(execute({service:{}}))
              assert.equal(ops.filter(op=>op==='execute').length,2)
            }
            if(scenario==='sent failure'){
              await assert.rejects(execute({id:'missing'},'storey.update'))
              assert.equal(ops.filter(op=>op==='execute').length,3)
            }
          }
        }
        reached=true
        return {answer:'ok',threadId:'synthetic'}
      })
      if(success)assert.deepEqual(await turn,{writes:prior?2:1})
      else await assert.rejects(turn)
      assert.ok(reached)
      const message=p.dialogue!.at(-1)!
      assert.equal(message.edits,success?(prior?2:1):0)
      assert.doesNotMatch(JSON.stringify(message),/private/)
      if(success){
        assert.ok(message.trace!.steps.some(s=>s.kind==='tool'&&s.status==='failed'&&s.failureKind==='service_rejected'))
        assert.ok(message.trace!.steps.some(s=>s.kind==='notice'&&s.text.includes('本次编辑未发送')))
        assert.equal(ops.filter(op=>op==='begin').length,1)
        assert.equal(ops.filter(op=>op==='execute').length,prior?2:1)
        assert.equal(ops.filter(op=>op==='doc.commit').length,1)
        assert.equal((await history()).undoCount,1)
        const edited=await snapshot()
        assert.equal(edited.nodes.find(n=>n.type==='IfcDistributionSystem')?.props.service,'coldWater')
        if(prior)assert.equal(edited.nodes.find(n=>n.id===floor.id)?.props.height,4)
        await command(url,'doc.undo',{})
      }else assert.ok(!ops.includes('doc.commit'))
      if(scenario==='conflict'){
        assert.equal((await snapshot()).nodes.find(n=>n.id===floor.id)?.name,'Manual')
        assert.equal((await history()).undoCount,1)
        await command(url,'doc.undo',{})
      }
      let after=await snapshot()
      for(let i=0;i<100&&after.nodes.some(n=>n.id===floor.id&&n.name==='Edited');i++){
        await delay(30)
        after=await snapshot()
      }
      assert.deepEqual(after.nodes,before.nodes)
      assert.deepEqual(after.relations,before.relations)
      assert.equal((await history()).undoCount,0)
      if(success){
        await command(url,'doc.redo',{})
        const edited=await snapshot()
        await command(url,'project.save',{path})
        await command(url,'project.new',{plain:true})
        await command(url,'project.open',{path})
        const reopened=await snapshot()
        assert.deepEqual(reopened.nodes,edited.nodes)
        assert.deepEqual(reopened.relations,edited.relations)
      }
    })
  }
})
