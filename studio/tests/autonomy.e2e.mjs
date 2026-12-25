import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { withStudio } from './browser.mjs'
import { offsetRoom, settled } from './offsetRoom.mjs'

test('有意错移 45 mm 的原生墙自动复位，保留初检，受人工核对保护，正式版不变', {timeout:210000},async()=>{
  await withStudio(async world=>{
    const {browser,origin,store,runner,project}=world
    const original=await offsetRoom(world)
    const bytes=readFileSync(join(store.runDir(original),'draft.lapin'))
    const page=await browser.newPage({viewport:{width:1440,height:900}})
    page.setDefaultTimeout(65000)
    const errors=[]
    page.on('pageerror',err=>errors.push(err.message))
    const api=(path,data)=>fetch(origin+'/api/'+path,{method:'POST',headers:{'Content-Type':'application/json','X-Lapin-Studio':'1'},body:JSON.stringify(data)})
    const request={id:original.id,hash:original.draftHash}
    assert.equal((await api('refine',{...request,hash:'stale'})).status,409)
    assert.equal((await api('refine',{...request,mode:'opencode'})).status,400)
    assert.equal((await api('refine',{...request,keys:['W888']})).status,400)
    assert.equal((await api('refine',{...request,limit:17})).status,400)
    assert.equal((await api('adopt-opening',{...request,key:'O003',proposalHash:'invalid',confirm:true})).status,409)
    const pauseBeforeTrial=()=>{
      const current=store.data.runs[0]
      if(current.audit?.phase!=='planning'||!current.audit.observations.length)return
      store.off('changed',pauseBeforeTrial)
      runner.action(current,'pause')
    }
    store.on('changed',pauseBeforeTrial)
    await page.goto(origin+'/?view=task&run='+original.id)
    await page.locator('.ls-refineBody').getByRole('button',{name:'自查并试修'}).click()
    await page.getByRole('button',{name:'跟随 Agent',exact:true}).click()
    await page.getByRole('button',{name:'停止跟随',exact:true}).waitFor()
    assert.match(await page.locator('.ls-liveModel:visible').first().innerText(),/初检模型/)
    const live=store.data.runs[0]
    assert.equal(live.status,'paused')
    const endpoint=origin+'/api/runs/'+live.id+'/progress/'
    assert.equal((await fetch(endpoint+'0/mesh.json')).status,200)
    assert.equal((await fetch(endpoint+'1/mesh.json')).status,404)
    runner.action(live,'resume')
    await page.locator('.ls-runPanel .ls-outcome').getByText('保留稿已重开复测').waitFor()
    const r=await settled(runner,store.data.runs[0])
    assert.equal(original.status,'superseded')
    assert.equal(original.replacedBy,r.id)
    assert.equal(r.status,'review')
    assert.equal(r.elements[0].modelId,original.elements[0].modelId)
    assert.ok(r.elements[0].p95<original.elements[0].p95-.03)
    assert.equal(r.audit.original.hash,original.draftHash)
    assert.equal(r.audit.trials[0].status,'kept')
    assert.ok(r.audit.trials[0].comparisons[0].paired.count>40)
    assert.equal(r.audit.followup[0].options.length,0)
    assert.equal(project.versions.length,0)
    const url=origin+'/api/runs/'+r.id+'/'
    assert.equal((await fetch(endpoint+'1/mesh.json')).status,200)
    assert.equal((await fetch(endpoint+'99/mesh.json')).status,404)
    assert.deepEqual(Buffer.from(await (await fetch(url+'baseline/draft.lapin')).arrayBuffer()),bytes)
    assert.match(await (await fetch(url+'handoff.md')).text(),/第 1 轮/)
    assert.equal((await (await fetch(url+'audit.json')).json()).verified,true)
    assert.equal((await fetch(url+'alternatives/O003/mesh.json')).status,404)
    await page.getByRole('button',{name:'初检',exact:true}).click()
    await page.locator('.ls-initialNotice').click()
    await page.locator('.ls-notable').click()
    await page.locator('.ls-profile:visible').first().waitFor()
    await page.locator('.ls-panelTabs').getByText('执行过程').click()
    await page.locator('.ls-round:visible').first().locator('summary').click()
    await page.locator('.ls-round[open]:visible').getByText(/固定采样点/).first().waitFor()
    store.inspect(r,r.draftHash,'W001',true,'保留此墙')
    const rerun=runner.refine(r,r.draftHash,'local',false,['W001'],1)
    assert.throws(()=>runner.refine(r,r.draftHash,'local',false))
    runner.action(rerun,'pause')
    for(let i=0;i<600&&rerun.status==='running';i++)await new Promise(res=>setTimeout(res,100))
    assert.equal(rerun.status,'paused')
    runner.action(rerun,'resume')
    await settled(runner,rerun)
    assert.deepEqual(rerun.audit.locked,['W001'])
    assert.equal(rerun.draftHash,r.draftHash)
    assert.equal(rerun.audit.trials.length,0)
    assert.equal(rerun.inspections.W001.note,'保留此墙')
    const discarded=runner.refine(rerun,rerun.draftHash,'local',false)
    runner.action(discarded,'cancel')
    assert.equal(discarded.status,'cancelled')
    assert.equal(rerun.status,'review')
    assert.deepEqual(readFileSync(join(store.runDir(original),'draft.lapin')),bytes)
    assert.equal(project.versions.length,0)
    assert.deepEqual(errors,[])
  })
})
