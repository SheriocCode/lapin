import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { makeGraph } from '../../ui/src/modules/scan/production/flow/defaults.ts'
import { withStudio } from './browser.mjs'

// Intercept all provider requests. Verify the visible choice, including an unavailable
// Codex after a failed request, without contacting either remote service.
test('团队会审默认 Codex，失败后不跨模型重试，允许明确切换 OpenCode', {timeout:180000}, async()=>{
  await withStudio(async ({origin,browser,project,store,runner})=>{
    const page=await browser.newPage({viewport:{width:1460,height:910}})
    const errors=[],calls=[]
    page.on('pageerror',e=>errors.push(e.message))
    const graph=makeGraph(store.data.agents)
    graph.nodes.find(n=>n.type==='detect').params.kinds=['wall']
    graph.nodes.find(n=>n.type==='filter').params.minConfidence=0
    const run=runner.submit({project:project.id,graph,prompt:'墙体会审',box:[-.1,-.1,-.1,4.1,5.1,3.1]})
    for(let i=0;i<600&&['queued','running'].includes(run.status);i++)await delay(150)
    assert.equal(run.status,'review',run.error)
    await page.route(origin+'/api/state',async route=>{
      const response=await route.fetch()
      const json=await response.json()
      json.providers=[
        {id:'opencode',name:'OpenCode',model:'mock-open',local:false},
        {id:'codex',name:'Codex',model:'mock-codex',local:false},
      ]
      await route.fulfill({response,json})
    })
    await page.route(origin+'/api/plan',r=>r.abort())
    await page.route(origin+'/api/ask',async route=>{
      const request=route.request().postDataJSON()
      calls.push(request)
      if(calls.length===1)return route.fulfill({status:503,json:{error:'测试模型不可用'}})
      const entry={question:request.prompt,agent:request.agent,selected:request.selected,
        provider:request.provider,model:request.model,answer:'建议复测墙厚。',time:Date.now(),trace:[],changes:{}}
      ;(run.discussion??=[]).push(entry)
      store.persist()
      await route.fulfill({json:entry})
    })
    await page.goto(origin+'/?view=task&run='+run.id)
    const picker=page.getByLabel('会审模型')
    const bar=page.locator('.ls-consultBar')
    const question=page.getByLabel('咨询审查员')
    const send=bar.locator('button[title="咨询审查员"]')
    const retry=page.getByRole('button',{name:'仅重试该成员'})
    assert.equal(await picker.inputValue(),'codex')
    await bar.getByText('mock-codex',{exact:true}).waitFor()
    await question.fill('检查几何证据')
    await send.click()
    await retry.waitFor()
    assert.equal(calls.length,1)
    await picker.selectOption('opencode')
    await page.getByText('切回原模型后可重试').waitFor()
    assert.equal(await retry.count(),0)
    await picker.selectOption('codex')
    await retry.click()
    await page.getByText('建议复测墙厚。').waitFor()
    await picker.selectOption('opencode')
    await question.fill('核对覆盖率')
    await send.click()
    await page.locator('.ls-messageGroup').last().getByText('OpenCode · mock-open',{exact:true}).waitFor()
    assert.deepEqual(calls.map(c=>[c.provider,c.model,c.allowRemote]),[
      ['codex','mock-codex',true],['codex','mock-codex',true],['opencode','mock-open',true],
    ])
    assert.deepEqual(errors,[])
  })
})
