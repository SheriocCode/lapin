// Optional live integration with a generated room. Never discovers user scans.
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
import {offsetRoom,settled} from './offsetRoom.mjs'
import {withStudio} from './browser.mjs'

if(process.env.LAPIN_CODEX_LIVE!=='1')throw Error('Set LAPIN_CODEX_LIVE=1 to run the synthetic Codex test.')
await withStudio(async world=>{
  const {project,runner,store}=world
  if(process.argv[2]==='--offset'){
    const original=await offsetRoom(world)
    const fixed=await settled(runner,runner.refine(original,original.draftHash,'codex',true,['W001'],3))
    const {pilot,trials,verified}=fixed.audit
    console.log('Codex',pilot.trace,pilot.fallback||'')
    console.log('Trials',trials.map(t=>[t.source,t.status]),'P95 mm',original.elements[0].p95*1000,'->',fixed.elements[0].p95*1000)
    assert.equal(verified,true)
    assert.ok(!pilot.fallback&&pilot.trace.includes('compare')&&pilot.trace.includes('finish'))
    assert.ok(trials.some(t=>t.source==='codex'&&t.status==='kept'))
    assert.ok(fixed.elements[0].p95<original.elements[0].p95-.03)
    assert.equal(project.versions.length,0)
    return
  }
  const {plan}=await import('../server/planner.ts')
  const {reviewProposal}=await import('../server/review.ts')
  const prompt='仅建模合成房间的墙体。单面墙厚为 180 mm，容差 25 mm。'
  const proposal=await plan(store.data.agents,{provider:'codex',prompt,allowRemote:true})
  const params=proposal.graph.nodes.find(n=>n.type==='check').params
  assert.equal(params.tolerance,.025)
  params.autonomy='codex'
  params.maxTrials=2
  proposal.graph.nodes.find(n=>n.type==='filter').params.minConfidence=0
  console.log('Plan',proposal.planner,proposal.title)
  const run=runner.submit({...proposal,project:project.id,prompt,box:[-.1,-.1,-.1,4.1,5.1,3.1],allowEvidence:true})
  for(let n=0;n<900&&['queued','running'].includes(run.status);n++)await wait(400)
  assert.equal(run.status,'review',run.error)
  assert.equal(project.versions.length,0)
  assert.ok(run.elements.length)
  console.log('Draft',run.status,run.elements.length,'pilot',run.audit?.pilot?.trace,'trials',run.audit?.trials.length)
  assert.ok(!run.audit?.pilot?.fallback,run.audit?.pilot?.fallback)
  assert.ok(run.audit?.pilot?.trace.includes('probe'))
  const response=await reviewProposal(run,{provider:'codex',selected:[run.elements[0].key],prompt:'概述这面墙的测量证据和风险。无需修改。'})
  assert.equal(response.provider,'codex')
  assert.ok(response.trace.includes('evidence')&&response.trace.includes('submit_revision'))
  assert.equal(project.versions.length,0)
  console.log('Review',response.trace,response.answer)
})
