import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

type Graph = {
  nodes: {id:string; name:string; type:string; props:Record<string,unknown>}[]
  relations: {id:string; class:string; relating:string; related:string[]}[]
}
type Snapshot = Graph & {version:number; state:{dirty:boolean; path:string; canUndo:boolean; canRedo:boolean}}
type History = {undoCount:number; redoCount:number; undo:{label:string}[]}

function graph({nodes,relations}:Graph) {
  const byId = (a:{id:string}, b:{id:string}) => a.id.localeCompare(b.id)
  return {nodes:[...nodes].sort(byId),relations:[...relations].sort(byId)}
}

// A native rejection is distinct from losing the socket or timing out.
class Rejected extends Error {}

async function connect(url:string) {
  const socket = new WebSocket(url)
  socket.binaryType = 'arraybuffer'
  await once(socket,'open',{signal:AbortSignal.timeout(15000)})
  const events:string[] = []
  const broadcasts = new EventEmitter()
  let sequence = 0
  // One outstanding call per connection. The owner cannot process cancel.long itself.
  function rpc<T = void>(method:string, params:object = {}, onProgress?:()=>void) {
    return new Promise<T>((resolve,reject)=>{
      const id = ++sequence
      const timer = setTimeout(()=>reject(Error(method+' timed out')),30000)
      socket.onclose = socket.onerror = ()=>{ clearTimeout(timer); reject(Error(method+' disconnected')) }
      socket.onmessage = ({data})=>{
        try {
          const b = Buffer.from(data)
          const reply = JSON.parse(b.toString('ascii',0,4)==='LPF1'
            ? b.toString('utf8',8,8+b.readUInt32LE(4)) : b.toString())
          if (reply.event) {
            events.push(reply.event)
            if (reply.event==='diff') broadcasts.emit('diff')
            if (reply.event==='progress') onProgress?.()
            return
          }
          if (reply.id!==id) return
          clearTimeout(timer)
          if ('error' in reply) reject(new Rejected(method))
          else resolve(reply.result)
        } catch (error) { clearTimeout(timer); reject(error) }
      }
      socket.send(JSON.stringify({id,method,params}))
    })
  }
  return {rpc,events,broadcasts,close:()=>socket.close()}
}

const system = (name:string,service='coldWater')=>({command:'mep.createSystem',args:{name,service}})
const steps = [system('A'),system('B'),system('C')]
const batch = (steps:object[])=>({command:'edit.batch',args:{steps}})
const mapping = {name:'layers.classMap',args:{}}

test('project.astra edit.batch atomicity',async t=>{
  const home = mkdtempSync(join(tmpdir(),'astra-batch-'))
  const env = {
    LAPIN_STUDIO_HOME:home, LAPIN_USER_DIR:join(home,'user'), LAPIN_POINTCLOUD_CACHE:join(home,'cache'),
    CODEX_HOME:join(home,'empty'), STUDIO_CODEX_BIN:join(home,'missing.exe'), LAPIN_ASTRA_LIVE_TEST:'',
  }
  mkdirSync(env.CODEX_HOME)
  const previous = {...process.env}
  Object.assign(process.env,env)
  t.after(async()=>{
    await closeEditors()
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
  const files:{path:string; expected:Graph; originalMap:{csv:string}}[] = []

  for (const scenario of ['cancel','first','middle','last','write then throw','skip row','disconnect','direct','corrected before send'] as const) {
    await t.test(scenario,async child=>{
      // Run cancellation first on a fresh dispatcher so its initial progress is never throttled.
      const {url} = await engineAddress()
      const owner = await connect(url)
      child.after(owner.close)
      const {rpc,events} = owner
      const path = join(home,scenario+'.lapin')
      await rpc('project.new',{plain:true})
      await rpc('project.save',{path})
      const saved = readFileSync(path)
      const snapshot = ()=>rpc<Snapshot>('doc.nodes')
      const history = ()=>rpc<History>('doc.history')
      const initial = await snapshot()
      const prior = await history()
      assert.equal(prior.undoCount,0)
      assert.equal(prior.redoCount,0)
      const floor = initial.nodes.find(n=>n.type==='IfcBuildingStorey')
      const building = initial.nodes.find(n=>n.type==='IfcBuilding')
      assert.ok(floor && building)
      const op = <T = void>(op:string,call?:object,progress?:()=>void)=>
        rpc<T>('project.astra',{op,path,version:initial.version,call},progress)
      const originalMap = await op<{csv:string}>('query',mapping)
      await op('begin')
      await op('execute',{command:'storey.update',args:{id:floor.id,name:'Edited',height:4}})
      const before = await snapshot()
      assert.ok(before.version>initial.version)
      assert.equal(before.nodes.find(n=>n.id===floor.id)?.props.height,4)
      assert.notDeepEqual(graph(before),graph(initial))
      assert.deepEqual(await history(),prior)
      events.length = 0

      let expected = initial
      if (scenario==='direct' || scenario==='corrected before send') {
        // Independent positive controls. Only the final, valid input crosses the socket.
        const draft = [steps[0],system('B','ColdWater'),steps[2]]
        const input = scenario==='direct' ? steps : [draft[0],system(draft[1].args.name,'coldWater'),draft[2]]
        assert.deepEqual(input,steps)
        const results = await op<{id:string}[]>('execute',batch(input))
        const edited = await snapshot()
        assert.ok(edited.version>before.version && events.includes('diff'))
        assert.deepEqual(await history(),prior)
        assert.deepEqual(graph(await op<Graph>('nodes')),graph(edited))
        assert.equal(results.length,steps.length)
        const nodes = [...before.nodes], relations = [...before.relations]
        for (const [i,{id}] of results.entries()) {
          const node = edited.nodes.find(n=>n.id===id)
          assert.ok(node)
          assert.equal(node.type,'IfcDistributionSystem')
          assert.equal(node.name,steps[i].args.name)
          assert.equal(node.props.service,'coldWater')
          nodes.push(node)
        }
        // Baseline only: History.Relate unrelates the building from earlier systems
        // of this relation class. Three created systems do not imply three links.
        const link = edited.relations.find(r=>r.relating===results[2].id)
        assert.ok(link)
        assert.equal(link.class,'IfcRelServicesBuildings')
        assert.deepEqual(link.related,[building.id])
        relations.push(link)
        assert.deepEqual(graph(edited),graph({nodes,relations}))
        await rpc('doc.commit')
        const committed = await snapshot()
        assert.deepEqual(graph(committed),graph(edited))
        assert.ok(committed.version>edited.version && committed.state.dirty && committed.state.canUndo)
        const done = await history()
        assert.equal(done.undoCount,1)
        assert.equal(done.undo[0].label,'Astra')
        assert.equal(done.redoCount,0)
        await rpc('doc.undo')
        const undone = await snapshot()
        assert.deepEqual(graph(undone),graph(initial))
        assert.ok(undone.version>committed.version && undone.state.canRedo)
        assert.equal((await history()).undoCount,0)
        assert.equal((await history()).redoCount,1)
        await rpc('doc.redo')
        const redone = await snapshot()
        assert.ok(redone.version>undone.version)
        assert.deepEqual(graph(redone),graph(edited))
        assert.deepEqual(await history(),done)
        assert.ok(saved.equals(readFileSync(path)))
        await rpc('project.save',{path})
        assert.ok(!saved.equals(readFileSync(path)))
        expected = edited
      } else {
        const observer = await connect(url)
        child.after(observer.close)
        let pending = before
        if (scenario==='skip row') {
          const [,result] = await op<{skipped:number}[]>('execute',batch([
            steps[0],{command:'layers.setClassMap',args:{csv:'IfcWall,Synthetic\nmalformed'}},
          ]))
          assert.equal(result.skipped,1)
          assert.match((await op<{csv:string}>('query',mapping)).csv,/Synthetic/)
          pending = await snapshot()
          assert.ok(pending.version>before.version && events.includes('diff'))
          assert.equal(pending.nodes.length,before.nodes.length+1)
          assert.equal(pending.relations.length,before.relations.length+1)
        } else {
          if (scenario==='cancel') {
            // Give the second socket work to interrupt. A late cancellation that returns
            // success from cancel.long but lets the batch finish must fail this test.
            let cancel:Promise<{cancelled:boolean}> | undefined
            const levels = {command:'storey.createMany',args:{elevation:10,heights:Array(100).fill(3)}}
            await assert.rejects(op('execute',batch([steps[0],...Array(100).fill(levels)]),()=>{
              cancel ??= observer.rpc('cancel.long')
            }),Rejected)
            assert.ok(cancel && (await cancel).cancelled)
          } else {
            // The fixture fixes the rejection site. Progress is throttled and cannot locate it.
            const index = scenario==='first'?0:scenario==='last'?2:1
            const invalid = scenario==='write then throw'
              // createMany adds a node and relation at 9999 before checking 10002.
              ? {command:'storey.createMany',args:{elevation:9999,heights:[3,3]}}
              : system(steps[index].args.name,'ColdWater')
            await assert.rejects(op('execute',batch(steps.map((s,i)=>i===index?invalid:s))),Rejected)
          }
          if (scenario==='first') assert.ok(!events.includes('progress'))
          assert.ok(!events.includes('diff'))
          assert.deepEqual(await snapshot(),before)
        }
        assert.deepEqual(graph(await op<Graph>('nodes')),graph(pending))
        assert.deepEqual(await history(),prior)
        assert.ok(saved.equals(readFileSync(path)))
        // Drain prior broadcasts before waiting for the rollback on another connection.
        assert.deepEqual(await observer.rpc('doc.history'),prior)
        const diff = once(observer.broadcasts,'diff',{signal:AbortSignal.timeout(15000)})
        await Promise.all([diff,scenario==='disconnect' ? owner.close() : rpc('doc.rollback')])
        const restored = await observer.rpc<Snapshot>('doc.nodes')
        assert.ok(restored.version>pending.version)
        assert.deepEqual(graph(restored),graph(initial))
        assert.deepEqual(restored.state,initial.state)
        assert.deepEqual(await observer.rpc('doc.history'),prior)
        assert.deepEqual(await observer.rpc('project.astra',{op:'query',path,version:restored.version,call:mapping}),originalMap)
        assert.ok(saved.equals(readFileSync(path)))
        observer.close()
      }
      files.push({path,expected,originalMap})
    })
  }
  await closeEditors()
  await t.test('reopen saved files in a fresh host',async child=>{
    const reopened = await connect((await engineAddress()).url)
    child.after(reopened.close)
    for (const {path,expected,originalMap} of files) {
      await reopened.rpc('project.open',{path})
      const disk = await reopened.rpc<Snapshot>('doc.nodes')
      assert.equal(disk.state.path,path)
      assert.equal(disk.state.dirty,false)
      const stack = await reopened.rpc<History>('doc.history')
      assert.equal(stack.undoCount,0)
      assert.equal(stack.redoCount,0)
      assert.deepEqual(graph(disk),graph(expected))
      assert.deepEqual(await reopened.rpc('project.astra',{op:'query',path,version:disk.version,call:mapping}),originalMap)
    }
  })
})
