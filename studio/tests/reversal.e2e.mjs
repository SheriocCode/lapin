import { test } from 'node:test'
import assert from 'node:assert/strict'
import { withStudio } from './browser.mjs'
import { offsetRoom, settled } from './offsetRoom.mjs'

// The inward shift captures unrelated floor and side-wall samples in the
// baseline search band. This is a deliberate veto, not a second success case.
test('相反方向的 45 mm 错位遇到邻接面干扰时，保留同点反证并撤回', {timeout:210000},async()=>{
  await withStudio(async world=>{
    const parent=await offsetRoom(world,true)
    const {runner,project,store,origin}=world
    const r=await settled(runner,runner.refine(parent,parent.draftHash,'local',false))
    const t=r.audit.trials[0]
    assert.equal(t.status,'reverted')
    assert.ok(t.reasons.some(v=>v.includes('相同点集')))
    const c=t.comparisons.find(v=>v.key==='W001')
    assert.ok(c.after.p95<c.before.p95)
    assert.ok(c.paired.after.p95>c.paired.before.p95+.002)
    assert.equal(r.draftHash,parent.draftHash)
    assert.equal(r.elements[0].p95,parent.elements[0].p95)
    assert.equal((await fetch(origin+'/api/runs/'+r.id+'/progress/1/mesh.json')).status,404)
    const repeat=await settled(runner,runner.refine(r,r.draftHash,'local',false))
    assert.equal(repeat.status,'review')
    assert.equal(repeat.audit.trials.length,0)
    assert.equal(repeat.audit.remembered[0].run,r.id)
    assert.equal(repeat.audit.remembered[0].key,'W001')
    const pauseAtPlan=()=>{
      const current=store.data.runs[0]
      if(current.audit?.phase!=='planning'||!current.audit.observations.length)return
      store.off('changed',pauseAtPlan)
      runner.action(current,'pause')
    }
    store.on('changed',pauseAtPlan)
    const early=runner.refine(repeat,repeat.draftHash,'local',false,['W001'])
    for(let i=0;i<600&&early.status==='running';i++)await new Promise(res=>setTimeout(res,100))
    assert.equal(early.status,'paused')
    runner.action(early,'handoff')
    await settled(runner,early)
    assert.equal(early.status,'review')
    assert.equal(early.audit.trials.length,0)
    assert.equal(early.audit.verified,true)
    assert.match(early.audit.stopped,/提前交审/)
    assert.equal(early.draftHash,r.draftHash)
    const retry=await settled(runner,runner.refine(early,early.draftHash,'local',false,['W001']))
    assert.equal(retry.audit.trials.length,1)
    assert.equal(retry.audit.trials[0].status,'reverted')
    assert.equal(project.versions.length,0)
  })
})
