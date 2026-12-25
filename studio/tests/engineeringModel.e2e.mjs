import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { withStudio } from './browser.mjs'
import { offsetRoom } from './offsetRoom.mjs'

test('An isolated action fixes the synthetic wall using its own local axis and retests the unchanged point set',{timeout:120000},async()=>{
  await withStudio(async world=>{
    const {home,store,project}=world
    const run=await offsetRoom(world)
    const {prepareEngineering}=await import('../server/engineeringModel.ts')
    const {digestFile}=await import('../server/store.ts')
    const signal=new AbortController().signal
    const file=join(store.runDir(run),'draft.lapin')
    const before=readFileSync(file)
    const lab=await prepareEngineering(store,run,'W001',signal)
    assert.equal(lab.points.length,run.samples*3)
    assert.equal(lab.input.kind,'wall')
    assert.equal(lab.input.baseline.p95,.045)
    assert.ok(lab.input.target.start&&lab.input.target.end)
    assert.doesNotMatch(JSON.stringify(lab.input),/room\.xyz|\.lapin|W001|modelId|path|project/)
    const attempt=(dir,action)=>lab.trial(join(home,dir),[action],signal)
    const invalid=await attempt('foreign',{op:'wall',id:'W002',shift:.045})
    assert.equal(invalid.status,'rejected')
    const failed=await attempt('wrong-way',{op:'wall',shift:-.045})
    assert.equal(failed.status,'rejected')
    assert.equal(failed.hash,undefined)
    const repaired=await attempt('correct',{op:'wall',shift:.045})
    assert.equal(repaired.status,'ready',repaired.reason)
    assert.equal(repaired.p95,0)
    assert.ok(repaired.paired.count>100)
    assert.ok(repaired.paired.after.mean<repaired.paired.before.mean)
    const folder=join(home,'correct')
    const audit=JSON.parse(readFileSync(join(folder,'engineering.json'),'utf8'))
    assert.equal(audit.baseHash,run.draftHash)
    for(const [field,name] of [['hash','draft.lapin'],['meshHash','mesh.json'],['ifcHash','draft.ifc']])
      assert.equal(audit[field],digestFile(join(folder,name)))
    await assert.rejects(attempt('correct',{op:'wall',shift:.045}),/EEXIST/)
    await assert.rejects(lab.trial(store.runDir(run),[{op:'wall',shift:.045}],signal),/EEXIST/)
    await assert.rejects(lab.trial(join(home,'cancelled'),[],AbortSignal.abort()))
    run.inspections={W001:{time:Date.now(),note:'locked'}}
    await assert.rejects(attempt('locked',{op:'wall',shift:.045}),/锁定/)
    assert.deepEqual(readFileSync(file),before)
    assert.equal(project.versions.length,0)
  })
})
