import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { makeGraph } from '../../ui/src/modules/scan/production/flow/defaults.ts'
import { scanTool, withStudio } from './browser.mjs'

// An intercepted provider keeps this regression reproducible and offline. Actual MCP is tested separately.
test('并行会审只提交当前选区与角色，保留人工调整及不可变原稿', {timeout:180000}, async()=>{
  await withStudio(async ({origin,browser,project,store,runner})=>{
    const page=await browser.newPage({viewport:{width:1460,height:910}})
    const errors=[],called=[]
    page.on('pageerror',e=>errors.push(e.message))
    const graph=makeGraph(store.data.agents)
    graph.nodes.find(n=>n.type==='detect').params.kinds=['wall']
    graph.nodes.find(n=>n.type==='filter').params.minConfidence=0
    const run=runner.submit({project:project.id,graph,prompt:'抽检墙体',box:[-.1,-.1,-.1,4.1,5.1,3.1]})
    for(let i=0;i<600&&['queued','running'].includes(run.status);i++)await delay(150)
    assert.equal(run.status,'review',run.error)
    const original=readFileSync(join(store.runDir(run),'draft.lapin'))
    const wall=run.elements[0]
    const peer=run.elements[1]
    // Exercise the major overlap navigation with a controlled warning on the room's first two walls.
    wall.overlapKeys=[peer.key]
    wall.evidence={...wall.evidence,overlapArea:1.5,overlapRatio:.75}
    wall.issues.push('测试重叠警告')
    await page.route(origin+'/api/state',async route=>{
      const response=await route.fetch()
      const json=await response.json()
      json.providers=[{id:'opencode',name:'OpenCode',model:'synthetic',local:false}]
      await route.fulfill({response,json})
    })
    let concurrent=0,maxConcurrent=0
    await page.route(origin+'/api/plan',r=>r.abort())
    await page.route(origin+'/api/ask',async route=>{
      const request=route.request().postDataJSON()
      called.push(request)
      concurrent++
      maxConcurrent=Math.max(maxConcurrent,concurrent)
      await delay(280)
      const role=request.agent
      const entry={
        question:request.prompt,agent:role,selected:request.selected,
        answer:role==='quality'?'建议厚度 **250 mm**，请核对尺寸。':'建议从墙背补测。',
        time:Date.now(),trace:['brief','evidence','submit_revision'],
        changes:role==='quality'?{[wall.key]:{thickness:.25,comment:'复核依据'}}:{},
      }
      ;(run.discussion??=[]).push(entry)
      store.persist()
      await route.fulfill({json:entry})
      concurrent--
    })
    await page.goto(origin+'/?view=review&run='+run.id)
    const row=key=>page.locator('.ls-row').filter({hasText:key})
    await row(wall.key).click()
    await page.getByText('定位重叠构件 '+peer.key).click()
    await page.locator('.ls-row.chosen').getByText(peer.key,{exact:true}).waitFor()
    await row(wall.key).click()
    await page.getByRole('button',{name:'批准合入',exact:true}).click()
    const dialog=page.locator('dialog.ls-modal')
    await dialog.getByText(/存在显著实体重叠/).waitFor()
    await dialog.locator('.ls-icon').first().click()
    const thickness=page.getByLabel('修订墙厚')
    await thickness.fill('230')
    await thickness.press('Tab')
    await scanTool(page,'task')
    const picker=page.locator('.ls-reviewers')
    await picker.locator('summary').click()
    await picker.locator('label').filter({hasText:'测绘工程师'}).click()
    await picker.locator('label').filter({hasText:'建筑建模师'}).click()
    assert.equal(await picker.locator('input:disabled').count(),2)
    await picker.locator('label').filter({hasText:'建筑建模师'}).click()
    await picker.locator('summary').click()
    await page.locator('textarea[aria-label="咨询审查员"]').fill('请核实厚度并给出复测建议')
    await page.locator('button[title="咨询审查员"]').click()
    await page.getByText('建议从墙背补测。').waitFor()
    await page.getByRole('button',{name:'加入审查清单'}).click()
    await thickness.waitFor()
    assert.equal(Number(await thickness.inputValue()),230)
    assert.equal(await page.locator('.ls-changeForm textarea').inputValue(),'复核依据')
    assert.equal(maxConcurrent,2)
    assert.deepEqual(called.map(s=>s.agent).sort(),['quality','survey'])
    for (const c of called) {
      assert.deepEqual(c.selected,[wall.key])
      assert.equal(c.hash,run.draftHash)
      assert.equal(c.allowRemote,true)
      assert.deepEqual(Object.keys(c).sort(),['agent','allowRemote','hash','id','prompt','selected'])
    }
    assert.equal(store.data.runs.length,1)
    assert.equal(project.versions.length,0)
    assert.deepEqual(readFileSync(join(store.runDir(run),'draft.lapin')),original)
    assert.deepEqual(errors,[])
  })
})
