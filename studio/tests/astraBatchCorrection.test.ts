import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {batchDetail,classifyAstraFailure} from '../server/astraFailure.ts'
import {Problem} from '../server/policy.ts'
import {command} from './nativeCommand.ts'

const system='mep.createSystem'
const batch='edit.batch'
const make=(service:unknown,name='Synthetic')=>({command:system,args:{service,name}})
const floor=(id:string)=>({command:'storey.update',args:{id,name:'Edited',height:4}})
const edit=(steps:unknown[],extra={})=>({command:batch,args:JSON.stringify({steps,...extra})})
const good=make('coldWater'),bad=make('ColdWater')
type Snapshot={version:number;nodes:{id:string;type:string;name:string;props:Record<string,unknown>}[]
  relations:{class:string;relating:string;related:string[]}[]}

test('projectTurn corrects only one unsent batch on the active model',async t=>{
  const home=realpathSync.native(mkdtempSync(join(tmpdir(),'batch-correction-')))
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
  const direct={command:system,args:JSON.stringify(good.args)}
  const calls:{op:string;call?:{command:string;args:unknown}}[]=[]
  let socket:WebSocket|undefined
  let damage=false,timeout:(()=>void)|undefined
  globalThis.WebSocket=class extends original {
    override send(body:string){
      const {method,params}=JSON.parse(body)
      if(method==='project.astra'&&params.op==='check')socket=this
      if(this===socket&&['begin','execute','doc.commit'].includes(params.op??method))
        calls.push({op:params.op??method,call:params.call})
      if(this===socket&&params.op==='nodes'){
        if(timeout)return timeout()
        if(damage&&calls.some(c=>c.call?.command===batch)){
          // Preserve counts and use real endpoints, but misdirect the service edge.
          const receive=this.onmessage!
          this.onmessage=event=>{
            const b=Buffer.from(event.data)
            const reply=JSON.parse(b.toString('ascii',0,4)==='LPF1'?b.toString('utf8',8,8+b.readUInt32LE(4)):b.toString())
            if(reply.id!==JSON.parse(body).id)return receive.call(this,event)
            const graph:Snapshot=reply.result
            const edge=graph.relations.find(r=>r.class==='IfcRelServicesBuildings')!
            edge.related=[graph.nodes.find(n=>n.type==='IfcBuildingStorey')!.id]
            damage=false
            receive.call(this,new MessageEvent('message',{data:JSON.stringify(reply)}))
          }
        }
      }
      super.send(body)
    }
  }
  try{
    for(const kind of [system,batch]){
      for(const [index,service] of ['gas','hotWater','ColdWater ',' ColdWater','cold_water','CW','unknown','SyntheticProbeTOKEN993','ｃoldWater','gaſ','ColdWater'].entries()){
        const legal=service==='gas'||service==='hotWater'
        await t.test(kind+(legal?' accepts canonical service ':' blocks unrelated value ')+
          (legal?service:index),async()=>{
          const id=randomUUID(),modelFile=id+'.lapin'
          const path=store.storage.project!.model(modelFile,true)
          p.direct=[{id,modelFile,goal:'test',started:1,ended:2,status:'ready',commands:0}]
          await command(url,'project.new',{plain:true})
          await command(url,'project.save',{path})
          const before=await snapshot()
          const data={id,view:'3d',selection:[],files:[],version:before.version,confirm:true,text:'test'}
          calls.length=0
          let reached=false
          const turn=projectTurn(store,p,data,new AbortController().signal,async o=>{
            const send=(value:string)=>{
              const input=kind===batch?edit([make(value)]):{command:system,args:JSON.stringify(make(value).args)}
              // Tool names are trimmed before dispatch. An inexact name must not bypass the gate.
              if(service==='ColdWater')input.command+=' '
              return o.call('lapin_execute',input)
            }
            if(legal)await send(service)
            else{
              await assert.rejects(send(service),e=>e instanceof Problem&&!e.message.includes(service)&&!e.message.includes('重试'))
              assert.ok(o.signal?.aborted)
              await assert.rejects(send('coldWater'))
            }
            reached=true
            return {answer:'ok',threadId:'synthetic'}
          })
          if(legal)assert.deepEqual(await turn,{writes:1})
          else await assert.rejects(turn)
          assert.ok(reached)
          assert.deepEqual(calls.map(c=>c.call?.command??c.op),legal?['begin',kind,'doc.commit']:[])
          assert.doesNotMatch(JSON.stringify(p.dialogue!.at(-1)),/SyntheticProbeTOKEN993/)
          const after=await snapshot()
          if(legal)assert.equal(after.nodes.find(n=>n.type==='IfcDistributionSystem')?.props.service,service)
          else{
            assert.deepEqual(after.nodes,before.nodes)
            assert.deepEqual(after.relations,before.relations)
          }
        })
      }
    }
    for(const kind of [system,batch])for(const replacement of ['gas','hotWater']){
      await t.test(kind+' rejects service change to '+replacement,async()=>{
        const id=randomUUID(),modelFile=id+'.lapin'
        const path=store.storage.project!.model(modelFile,true)
        p.direct=[{id,modelFile,goal:'test',started:1,ended:2,status:'ready',commands:0}]
        await command(url,'project.new',{plain:true})
        await command(url,'project.save',{path})
        const before=await snapshot()
        const level=floor(before.nodes.find(n=>n.type==='IfcBuildingStorey')!.id)
        const data={id,view:'3d',selection:[],files:[],version:before.version,confirm:true,text:'test'}
        const prior=replacement==='hotWater'
        calls.length=0
        let refused=false
        const turn=projectTurn(store,p,data,new AbortController().signal,async o=>{
          const send=(service:string)=>o.call('lapin_execute',kind===batch?edit([level,make(service)]):
            {command:system,args:JSON.stringify(make(service).args)})
          if(prior)await o.call('lapin_execute',{command:level.command,args:JSON.stringify(level.args)})
          await assert.rejects(send('ColdWater'),e=>e instanceof Problem&&e.message.includes('重试一次'))
          assert.ok(!o.signal?.aborted)
          await o.call('lapin_catalogue',{filter:system})
          try{await send(replacement)}catch{
            refused=true
            assert.ok(o.signal?.aborted)
            await assert.rejects(send('coldWater'))
          }
          return {answer:'ok',threadId:'synthetic'}
        })
        const [outcome]=await Promise.allSettled([turn])
        const sent=calls.map(c=>c.call?.command??c.op)
        let after=await snapshot()
        for(let i=0;i<100&&prior&&refused&&after.nodes.some(n=>n.name==='Edited');i++){
          await delay(30)
          after=await snapshot()
        }
        const undo=(await history()).undoCount
        await command(url,'project.save',{path})
        await command(url,'project.new',{plain:true})
        await command(url,'project.open',{path})
        const reopened=await snapshot()
        const services=reopened.nodes.filter(n=>n.type==='IfcDistributionSystem').map(n=>n.props.service)
        assert.deepEqual({sent,services,undo,refused,status:outcome.status},
          {sent:prior?['begin','storey.update']:[],services:[],undo:0,refused:true,status:'rejected'})
        for(const graph of [after,reopened]){
          assert.deepEqual(graph.nodes,before.nodes)
          assert.deepEqual(graph.relations,before.relations)
        }
      })
    }
    for(const scenario of ['direct','correct','single','continue','prior floor','prior system','existing system',
      'abandon','rename','reorder','switch','duplicate','second system','second batch','second refusal',
      'parallel','parallel fix','cancel','disconnect','conflict','sent failure','multiple','unknown','timeout','wrong pair','later damage','direct then batch']){
      await t.test(scenario,async child=>{
        const id=randomUUID(),modelFile=id+'.lapin'
        const path=store.storage.project!.model(modelFile,true)
        p.direct=[{id,modelFile,goal:'test',started:1,ended:2,status:'ready',commands:0}]
        await command(url,'project.new',{plain:true})
        if(scenario==='existing system')await command(url,'doc.execute',good)
        await command(url,'project.save',{path})
        const before=await snapshot(),initial=(await history()).undoCount
        const level=before.nodes.find(n=>n.type==='IfcBuildingStorey')!
        const building=before.nodes.find(n=>n.type==='IfcBuilding')!
        const first=floor(level.id),update={command:first.command,args:JSON.stringify(first.args)}
        const one=scenario==='single'
        const fixed=edit(one?[good]:[first,good])
        const rejected=edit(one?[bad]:[first,bad])
        const data={id,view:'3d',selection:[],files:[],version:before.version,confirm:true,text:'test'}
        const success=['direct','correct','single','continue','prior floor'].includes(scenario)
        const prior=['prior floor','abandon','rename','reorder','switch','prior system'].includes(scenario)
        const expected:string[]=[]
        const controller=new AbortController()
        damage=false
        calls.length=0
        let reached=false
        const turn=projectTurn(store,p,data,controller.signal,async o=>{
          const send=(a:typeof fixed)=>o.call('lapin_execute',a)
          const execute=async(a:typeof fixed)=>{expected.push(a.command);await send(a)}
          if(prior)await execute(scenario==='prior system'?direct:update)
          const count=calls.length
          if(scenario==='direct')await execute(fixed)
          else if(scenario==='direct then batch'){
            await assert.rejects(send({command:system,args:JSON.stringify(bad.args)}))
            await execute(direct)
            await assert.rejects(send(rejected))
            assert.ok(o.signal?.aborted)
          }else if(scenario==='sent failure'){
            expected.push(batch)
            await assert.rejects(send(edit([good,floor('missing')])),e=>batchDetail(e)?.stage==='step')
            assert.ok(o.signal?.aborted)
            await assert.rejects(send(fixed))
          }else if(scenario==='parallel'){
            const results=await Promise.allSettled([send(rejected),send(fixed)])
            assert.deepEqual(results.map(r=>r.status),['rejected','rejected'])
            assert.ok(o.signal?.aborted)
          }else if(['multiple','unknown','existing system','prior system'].includes(scenario)){
            const input=scenario==='multiple'?edit([good,bad]):scenario==='unknown'?edit([{command:'unknown'},bad]):rejected
            await assert.rejects(send(input),e=>batchDetail(e)?.stage==='preflight')
            assert.ok(o.signal?.aborted)
            await assert.rejects(send(fixed))
          }else{
            await assert.rejects(send(rejected),e=>{
              assert.ok(e instanceof Problem)
              assert.deepEqual(batchDetail(e),{stage:'preflight',reason:'service_rejected',step:one?1:2})
              assert.match(e.message,/未发送.*lapin_catalogue.*ASCII.*不得更换服务.*重试一次/)
              assert.doesNotMatch(e.message,/Synthetic|ColdWater|Edited/)
              assert.ok(!e.message.includes(level.id))
              return true
            })
            assert.equal(calls.length,count)
            assert.ok(!o.signal?.aborted)
            assert.match(await o.call('lapin_catalogue',{filter:system}),/coldWater/)
            await o.call('lapin_nodes',{ids:[level.id]})
            await o.call('lapin_query',{name:'layers.classMap',args:'{}'})
            if(scenario==='cancel')controller.abort()
            else if(scenario==='timeout'){
              child.mock.timers.enable({apis:['setTimeout']})
              timeout=()=>child.mock.timers.tick(90000)
              try{
                await assert.rejects(send(fixed),e=>classifyAstraFailure(e)==='editor_timeout')
                assert.ok(o.signal?.aborted)
              }finally{timeout=undefined;child.mock.timers.reset()}
            }else if(scenario==='wrong pair'||scenario==='later damage'){
              if(scenario==='later damage')await execute(fixed)
              damage=true
              const input=scenario==='later damage'?update:fixed
              expected.push(input.command)
              await assert.rejects(send(input))
              assert.ok(!damage&&o.signal?.aborted)
            }else if(scenario==='disconnect'){socket!.close();await assert.rejects(send(fixed))}
            else if(scenario==='conflict'){
              await command(url,'doc.execute',first)
              await assert.rejects(send(fixed))
            }else if(scenario==='parallel fix'){
              const results=await Promise.allSettled([send(fixed),send(fixed)])
              assert.deepEqual(results.map(r=>r.status),['rejected','rejected'])
            }else if(scenario==='rename')await assert.rejects(send(edit([first,make('coldWater','Other')])))
            else if(scenario==='reorder')await assert.rejects(send(edit([good,first])))
            else if(scenario==='switch')await assert.rejects(send(direct))
            else if(scenario!=='abandon'){
              await execute(fixed)
              if(scenario==='continue')await execute({...update,args:JSON.stringify({...first.args,name:'Continued'})})
              if(scenario==='duplicate')await assert.rejects(send(fixed))
              if(scenario==='second system')await assert.rejects(send(direct))
              if(scenario==='second batch')await assert.rejects(send(edit([make('gas')])))
              if(scenario==='second refusal')await assert.rejects(send({command:system,args:JSON.stringify(bad.args)}))
            }
          }
          reached=true
          return {answer:'ok',threadId:'synthetic'}
        })
        if(success)assert.deepEqual(await turn,{writes:scenario==='continue'||prior?2:1})
        else await assert.rejects(turn)
        assert.ok(reached)
        assert.deepEqual(calls.map(c=>c.call?.command??c.op),[...expected.length?['begin',...expected]:[],...success?['doc.commit']:[]])
        if(expected.includes(batch)&&scenario!=='sent failure'){
          assert.deepEqual(calls.filter(c=>c.op==='execute'&&c.call?.command===batch).map(c=>c.call),
            [{command:batch,args:JSON.parse(fixed.args)}])
        }
        const message=p.dialogue!.at(-1)!
        assert.equal(message.edits,success?expected.length:0)
        if(scenario==='correct')assert.ok(message.trace!.steps.some(s=>s.kind==='notice'&&s.text.includes('本批次未发送')))
        if(scenario==='conflict'){
          assert.equal((await snapshot()).nodes.find(n=>n.id===level.id)?.name,'Edited')
          await command(url,'doc.undo',{})
        }
        assert.equal((await history()).undoCount,initial+(success?1:0))
        if(success){
          const edited=await snapshot()
          const systems=edited.nodes.filter(n=>n.type==='IfcDistributionSystem')
          assert.equal(systems.length,1)
          assert.equal(systems[0].props.service,'coldWater')
          assert.equal(systems[0].name,good.args.name)
          if(!one)assert.equal(edited.nodes.find(n=>n.id===level.id)?.props.height,4)
          assert.equal(edited.nodes.find(n=>n.id===level.id)?.name,one?level.name:scenario==='continue'?'Continued':'Edited')
          const links=edited.relations.filter(r=>r.class==='IfcRelServicesBuildings')
          assert.equal(links.length,1)
          assert.equal(links[0].relating,systems[0].id)
          assert.deepEqual(links[0].related,[building.id])
          await command(url,'doc.undo',{})
          const undone=await snapshot()
          assert.deepEqual(undone.nodes,before.nodes)
          assert.deepEqual(undone.relations,before.relations)
          await command(url,'doc.redo',{})
          const redone=await snapshot()
          assert.deepEqual(redone.nodes,edited.nodes)
          assert.deepEqual(redone.relations,edited.relations)
          await command(url,'project.save',{path})
          await command(url,'project.new',{plain:true})
          await command(url,'project.open',{path})
          const reopened=await snapshot()
          assert.deepEqual(reopened.nodes,edited.nodes)
          assert.deepEqual(reopened.relations,edited.relations)
        }else{
          let after=await snapshot()
          for(let i=0;i<100&&JSON.stringify(after.nodes)!==JSON.stringify(before.nodes);i++){await delay(30);after=await snapshot()}
          assert.deepEqual(after.nodes,before.nodes)
          assert.deepEqual(after.relations,before.relations)
        }
      })
    }
  }finally{store.close()}
})
