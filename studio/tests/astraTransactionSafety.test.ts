import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { command } from './nativeCommand.ts'

type Graph = {
  nodes: {id:string; type:string; name:string; props:Record<string,unknown>}[]
  relations: {id:string; class:string; relating:string; related:string[]}[]
}
type Snapshot = Graph & {version:number; state:{dirty:boolean; path:string; canUndo:boolean; canRedo:boolean}}
type History = {undoCount:number; redoCount:number; undo:{label:string}[]}

function graph({nodes,relations}:Graph) {
  const byId = (a:{id:string}, b:{id:string}) => a.id.localeCompare(b.id)
  return {nodes:[...nodes].sort(byId), relations:[...relations].sort(byId)}
}

// Keep the native step on one socket. Observe broadcasts as well as request replies.
async function connect(url:string) {
  const ws = new WebSocket(url)
  ws.binaryType = 'arraybuffer'
  await once(ws,'open',{signal:AbortSignal.timeout(15000)})
  const events:string[] = []
  let sequence = 0
  function rpc<T = void>(method:string, params:object = {}) {
    return new Promise<T>((accept,reject)=>{
      const id = ++sequence
      const timer = setTimeout(()=>reject(Error(method+' timeout')),30000)
      ws.onclose = ws.onerror = ()=>{ clearTimeout(timer); reject(Error(method+' disconnected')) }
      ws.onmessage = ({data})=>{
        try {
          const bytes = Buffer.from(data)
          const reply = JSON.parse(bytes.toString('ascii',0,4)==='LPF1'
            ? bytes.toString('utf8',8,8+bytes.readUInt32LE(4)) : bytes.toString())
          if (reply.event) { events.push(reply.event); return }
          if (reply.id !== id) return
          clearTimeout(timer)
          if (reply.error) reject(Error(reply.error))
          else accept(reply.result)
        } catch (error) { clearTimeout(timer); reject(error) }
      }
      ws.send(JSON.stringify({id,method,params}))
    })
  }
  return {rpc,events,close:()=>ws.close()}
}

const invalid = {command:'mep.createSystem',args:{service:'ColdWater'}}
const valid = {command:'mep.createSystem',args:{service:'coldWater'}}
const serviceError = /^Error: A system carries one of: .*\bcoldWater\b/

test('native project.astra transaction boundaries',async t=>{
  const artifacts = resolve(import.meta.dirname,'../../.artifacts')
  mkdirSync(artifacts,{recursive:true})
  const home = mkdtempSync(join(artifacts,'astra-tx-'))
  const env = {
    LAPIN_STUDIO_HOME:home, LAPIN_USER_DIR:join(home,'user'), LAPIN_POINTCLOUD_CACHE:join(home,'cache'),
    CODEX_HOME:join(home,'empty'), STUDIO_CODEX_BIN:join(home,'missing.exe'),
  }
  mkdirSync(env.CODEX_HOME)
  const previous = {...process.env}
  Object.assign(process.env,env)
  t.after(()=>{
    for (const key of Object.keys(env)) {
      if (previous[key]===undefined) delete process.env[key]
      else process.env[key]=previous[key]
    }
    rmSync(home,{recursive:true,force:true,maxRetries:6,retryDelay:150})
  })
  const {engineAddress,editorAvailable,closeEditors} = await import('../editor/bridge.ts')
  if (!editorAvailable()) {
    assert.notEqual(process.env.LAPIN_STUDIO_DEV,'1','Selected Studio dev engine is missing')
    return t.skip('Build the Studio engine or select a dev slot')
  }
  try {
    const {url} = await engineAddress()
    for (const scenario of ['first','after storey.update','batch rollback','disconnect'] as const) {
      await t.test(scenario,async child=>{
        const path = join(home,scenario+'.lapin')
        const {rpc,events,close} = await connect(url)
        child.after(close)
        await rpc('project.new',{plain:true})
        await rpc('project.save',{path})
        const saved = readFileSync(path)
        const snapshot = ()=>rpc<Snapshot>('doc.nodes')
        const history = ()=>rpc<History>('doc.history')
        const initial = await snapshot()
        const original = graph(initial)
        const floor = original.nodes.find(n=>n.type==='IfcBuildingStorey')
        const building = original.nodes.find(n=>n.type==='IfcBuilding')
        assert.ok(floor && building)
        const prior = await history()
        assert.equal(prior.undoCount,0)
        const op = <T = void>(op:string,call?:object)=>rpc<T>('project.astra',{path,version:initial.version,op,call})
        await op('begin')
        if (scenario!=='first') {
          await op('execute',{command:'storey.update',args:{id:floor.id,name:'Edited',height:4}})
        }
        const before = await snapshot()
        assert.equal(before.nodes.find(n=>n.id===floor.id)?.props.height,scenario==='first'?floor.props.height:4)
        const stack = await history()
        assert.deepEqual(stack,prior)
        events.length = 0
        const batch = scenario==='batch rollback'
        // CoreModule runs the first handler and emits progress before the second throws.
        await assert.rejects(op('execute',batch?{command:'edit.batch',args:{steps:[valid,invalid]}}:invalid),serviceError)
        assert.deepEqual(await snapshot(),before)
        assert.deepEqual(graph(await op<Graph>('nodes')),graph(before))
        assert.deepEqual(await history(),stack)
        assert.deepEqual(events,batch?['progress']:[])
        assert.ok(saved.equals(readFileSync(path)))

        if (batch) {
          // createMany writes a storey and relation at 9999 before checking the next level at 10002.
          await assert.rejects(op('execute',{command:'storey.createMany',args:{elevation:9999,heights:[3,3]}}),/10002/)
          assert.deepEqual(await snapshot(),before)
          assert.deepEqual(await history(),stack)
          await rpc('doc.rollback')
          assert.deepEqual(graph(await snapshot()),original)
          assert.deepEqual(await history(),prior)
          return
        }

        const {id} = await op<{id:string}>('execute',valid)
        const edited = await snapshot()
        const system = edited.nodes.find(n=>n.id===id)
        assert.equal(system?.type,'IfcDistributionSystem')
        assert.equal(system?.props.service,'coldWater')
        const link = edited.relations.find(r=>r.relating===id)
        assert.equal(link?.class,'IfcRelServicesBuildings')
        assert.deepEqual(link?.related,[building.id])
        assert.deepEqual(graph({nodes:edited.nodes.filter(n=>n!==system),relations:edited.relations.filter(r=>r!==link)}),graph(before))
        assert.ok(edited.version>before.version)
        assert.ok(events.includes('diff'))
        assert.deepEqual(await history(),prior)
        assert.ok(saved.equals(readFileSync(path)))

        if (scenario==='disconnect') {
          // A successful batch reply can include a skipped row and an effective write.
          const query = {name:'layers.classMap',args:{}}
          const priorMap = await op<{csv:string}>('query',query)
          const [result] = await op<{skipped:number}[]>('execute',{command:'edit.batch',args:{steps:[
            {command:'layers.setClassMap',args:{csv:'IfcWall,Synthetic\nmalformed'}},
          ]}})
          assert.equal(result.skipped,1)
          const map = await op<{csv:string}>('query',query)
          assert.match(map.csv,/Synthetic/)
          const pending = await command<Snapshot>(url,'doc.nodes',{})
          assert.ok(pending.version>edited.version)
          close()
          let restored = pending
          for (let i=0; i<100 && restored.version===pending.version; i++) {
            await delay(30)
            restored = await command<Snapshot>(url,'doc.nodes',{})
          }
          assert.ok(restored.version>pending.version)
          assert.deepEqual(graph(restored),original)
          assert.deepEqual(restored.state,initial.state)
          assert.deepEqual(await command(url,'doc.history',{}),prior)
          assert.ok(saved.equals(readFileSync(path)))
          const restoredMap = await command<{csv:string}>(url,'project.astra',{op:'query',path,version:restored.version,call:query})
          assert.deepEqual(restoredMap,priorMap)
          return
        }

        await rpc('doc.commit')
        const committed = await snapshot()
        assert.deepEqual(graph(committed),graph(edited))
        assert.ok(committed.state.dirty && committed.state.canUndo)
        assert.ok(committed.version>edited.version)
        const done = await history()
        assert.equal(done.undoCount,1)
        assert.equal(done.undo[0].label,'Astra')
        assert.equal(done.redoCount,0)
        assert.ok(saved.equals(readFileSync(path)))
        await rpc('doc.undo')
        const undone = await snapshot()
        assert.deepEqual(graph(undone),original)
        assert.ok(undone.version>committed.version && undone.state.canRedo)
        assert.equal((await history()).undoCount,0)
        assert.equal((await history()).redoCount,1)
        await rpc('doc.redo')
        assert.deepEqual(graph(await snapshot()),graph(edited))
        await rpc('project.save',{path})
        assert.ok(!saved.equals(readFileSync(path)))
        await rpc('project.new',{plain:true})
        await rpc('project.open',{path})
        const reopened = await snapshot()
        assert.equal(reopened.state.dirty,false)
        assert.equal(reopened.state.path,path)
        assert.deepEqual(graph(reopened),graph(edited))
      })
    }
  } finally { await closeEditors() }
})
