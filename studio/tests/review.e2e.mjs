import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { makeGraph } from '../../ui/src/modules/scan/production/flow/defaults.ts'
import { withStudio } from './browser.mjs'

// All publication in this test is confined to the generated room's temporary store.
test('本机服务修订、复测、确认、正式版导出与过期草稿隔离', {timeout:240000}, async()=>{
  await withStudio(async ({origin,project,store,runner})=>{
    const graph=makeGraph(store.data.agents)
    graph.nodes.find(n=>n.type==='detect').params.kinds=['wall']
    graph.nodes.find(n=>n.type==='filter').params.minConfidence=0
    const original=runner.submit({project:project.id,graph,prompt:'复核围墙',box:[-.1,-.1,-.1,4.1,5.1,3.1]})
    for(let i=0;i<600&&['queued','running'].includes(original.status);i++)await delay(150)
    assert.equal(original.status,'review',original.error)
    const input=readFileSync(join(store.runDir(original),'draft.lapin'))
    const wall=original.elements[0]
    const revision=Number(wall.thickness)*1000===260?285:260
    const description='按图纸修订单面墙，留存核查记录'
    const post=async(path,data)=>fetch(origin+'/api/'+path,{method:'POST',
      headers:{'Content-Type':'application/json','X-Lapin-Studio':'1'},body:JSON.stringify(data)})
    const request={project:project.id,graph,prompt:original.prompt,box:original.box,parent:original.id,
      changes:{[wall.key]:{thickness:revision/1000,comment:description}}}
    const response=await post('run',request)
    const edited=await response.json()
    assert.ok(response.ok,edited.error)
    const run=store.run(edited.id)
    for(let i=0;i<600&&['queued','running'].includes(run.status);i++)await delay(150)
    assert.equal((await post('run',request)).status,409)
    assert.equal(run.parent,original.id)
    assert.equal(run.status,'review',run.error)
    assert.equal(original.status,'superseded')
    assert.equal(original.replacedBy,run.id)
    assert.equal(run.changes[wall.key].comment,description)
    assert.equal(run.elements.find(e=>e.key===wall.key).thickness,revision/1000)
    assert.equal(project.versions.length,0)
    assert.deepEqual(readFileSync(join(store.runDir(original),'draft.lapin')),input)
    const identity={id:run.id,hash:run.draftHash}
    assert.ok((await post('inspect',{...identity,key:wall.key,confirm:true,note:'核实了实际尺寸'})).ok)
    assert.equal(run.inspections[wall.key].note,'核实了实际尺寸')
    assert.ok((await post('action',{...identity,op:'approve',acceptWarnings:true,note:'合成房间 · 仅测试'})).ok)
    assert.equal(project.versions.length,1)
    assert.equal(run.status,'merged')
    const approved=await fetch(origin+'/api/projects/'+project.id+'/v1.lapin')
    assert.deepEqual(Buffer.from(await approved.arrayBuffer()),readFileSync(join(store.runDir(run),'draft.lapin')))
    const base=origin+'/api/runs/'+run.id+'/'
    assert.match(await (await fetch(base+'draft.ifc')).text(),/IFCWALL/i)
    const exported=await (await fetch(base+'report.json')).json()
    assert.equal(exported.decision,'合成房间 · 仅测试')
    assert.equal(exported.inspections[wall.key].note,'核实了实际尺寸')
  })
})
