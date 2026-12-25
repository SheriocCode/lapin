// Explicit opt-in, outside the ordinary test glob. Sends a single generated
// wall's anonymous metrics to the user's configured OpenCode model.
import assert from 'node:assert/strict'
import { withStudio } from './browser.mjs'
import { offsetRoom, settled } from './offsetRoom.mjs'

if(process.argv.length!==3 || process.argv[2]!=='--synthetic-room')throw Error('Only --synthetic-room is supported.')
await withStudio(async world=>{
  const run=await offsetRoom(world)
  const {runner,project}=world
  const fixed=await settled(runner,runner.refine(run,run.draftHash,'opencode',true,['W001'],3))
  const a=fixed.audit
  console.log('OpenCode',a.pilot.trace,a.pilot.fallback||'')
  console.log('Model calls',a.trials.map(t=>[t.source,t.status,t.reasons]))
  console.log('Synthetic P95 mm',run.elements[0].p95*1000,'->',fixed.elements[0].p95*1000)
  assert.equal(a.verified,true)
  assert.ok(!a.pilot.fallback && a.pilot.trace.includes('probe') && a.pilot.trace.includes('finish'))
  assert.ok(a.trials.some(t=>t.source==='opencode'&&t.status==='kept'))
  assert.ok(fixed.elements[0].p95<run.elements[0].p95)
  assert.equal(project.versions.length,0)
})
