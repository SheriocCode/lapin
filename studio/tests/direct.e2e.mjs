// Native editor and real test project, no Codex account or external requests.
// node --experimental-strip-types --test studio/tests/direct.e2e.mjs
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { makeGraph } from '../../ui/src/modules/scan/production/flow/defaults.ts'
import { scanTool, withStudio } from './browser.mjs'

test('Astra delivery survives reload and opens an independent working file through Lapin', {timeout:180000},async()=>{
  await withStudio(async({browser,origin,store,project,runner})=>{
    const graph=makeGraph(store.data.agents)
    graph.nodes.find(n=>n.type==='detect').params.kinds=['wall']
    graph.nodes.find(n=>n.type==='filter').params.minConfidence=0
    const run=runner.submit({project:project.id,graph,prompt:'生成独立测试工程',box:[-.1,-.1,-.1,4.1,5.1,3.1]})
    const until=Date.now()+70000
    while(['queued','running'].includes(run.status)&&Date.now()<until)await delay(100)
    assert.equal(run.status,'review',run.error)
    const dir=join(store.projectDir(project),'direct','delivery-1')
    mkdirSync(dir,{recursive:true})
    const source=join(dir,'draft.lapin')
    copyFileSync(join(store.runDir(run),'draft.lapin'),source)
    const bytes=readFileSync(source)
    const draft={id:'delivery-1',status:'ready',goal:'检查试验间',commands:4,started:Date.now(),ended:Date.now(),
      hash:run.draftHash,elements:run.elements.length,context:'沿用首层标高',
      review:{decision:'rejected',hash:run.draftHash,note:'保留门洞',time:Date.now()},message:'请核对通行。'}
    project.direct=[draft]
    store.persist()
    const page=await browser.newPage({viewport:{width:1440,height:900}})
    const submissions=[]
    // Simulate an enabled developer machine without invoking an account or a provider.
    await page.route('**/api/state',async route=>{
      const res=await route.fetch()
      await route.fulfill({response:res,json:{...await res.json(),directEnabled:true}})
    })
    await page.route('**/api/direct/start',route=>{
      submissions.push(route.request().postDataJSON())
      return route.fulfill({status:409,json:{error:'测试拒绝过期请求'}})
    })
    const opened=[]
    const errors=[]
    page.on('pageerror',error=>errors.push(error.message))
    page.on('websocket',ws=>ws.on('framesent',({payload})=>{
      if(typeof payload!=='string')return
      const {method,params}=JSON.parse(payload)
      if(method==='project.open')opened.push(params.path)
    }))
    await page.goto(origin+'/?view=task',{waitUntil:'domcontentloaded'})
    const row=page.locator('.ls-taskList button').filter({hasText:draft.goal})
    await row.waitFor({timeout:45000})
    await page.locator('.ls-taskList button').filter({hasText:run.title}).click()
    await row.click()
    await page.getByText(draft.message).waitFor()
    await page.reload({waitUntil:'domcontentloaded'})
    const button=name=>page.getByRole('button',{name,exact:true}).first()
    const cloud=page.locator('[data-direct-cloud]').first()
    const view=page.getByTestId('view3d')
    await view.waitFor({timeout:45000})
    await cloud.waitFor()
    assert.equal(await page.locator('[data-scan-view=task],.sv-canvas').count(),0)
    assert.equal(await page.getByRole('tab',{name:'点云任务'}).count(),0)
    await button('打开工作副本').click()
    await button('委托 Astra 修订').waitFor({timeout:45000})
    const working=join(dir,'working.lapin')
    assert.deepEqual(readFileSync(working),bytes)
    assert.deepEqual(readFileSync(source),bytes)
    assert.ok(opened.some(path=>path?.replaceAll('\\','/')===working.replaceAll('\\','/')))
    await cloud.waitFor()
    const layer=await cloud.elementHandle()
    await scanTool(page,'task')
    await page.getByText(draft.message).waitFor()
    assert.equal(await button('打开工作副本').count(),0)
    await page.getByRole('button',{name:/返回稿.*审查/}).click()
    await button('委托 Astra 修订').waitFor()
    assert.ok(await layer.evaluate(el=>el.isConnected))
    assert.ok(await view.isVisible())
    assert.equal(opened.length,1)
    assert.equal(Number(await cloud.getAttribute('data-direct-cloud')),project.scan.samples)
    await button('点云显示设置').click()
    await page.getByText('显示模型遮挡的点').click()
    await button('点云显示设置').click()
    await button('叠加点云').click()
    await cloud.waitFor({state:'detached'})
    const goal=page.getByRole('textbox',{name:'修订要求'})
    await goal.fill('在现有模型上检查通行关系')
    await page.locator('[data-agent-dock=right]').getByRole('tab',{name:'属性',exact:true}).click()
    await page.getByRole('tab',{name:'Astra',exact:true}).click()
    assert.equal(await goal.inputValue(),'在现有模型上检查通行关系')
    await button('委托 Astra 修订').click()
    await button('授权并开始修订').waitFor()
    const context=page.getByRole('textbox',{name:'本轮沿用的工程约束'})
    assert.equal(await context.inputValue(),'沿用首层标高')
    await button('带入审查意见').click()
    assert.equal(await context.inputValue(),'沿用首层标高\n保留门洞')
    assert.equal(submissions.length,0)
    await button('授权并开始修订').click()
    await page.getByText('测试拒绝过期请求').waitFor()
    assert.equal(submissions.length,1)
    assert.equal(submissions[0].context,'沿用首层标高\n保留门洞')
    assert.equal(submissions[0].revision.id,draft.id)
    assert.equal(submissions[0].revision.hash,draft.hash)
    assert.equal(submissions[0].revision.view,'3d')
    assert.deepEqual(submissions[0].revision.selection,[])
    assert.ok(!JSON.stringify(submissions).includes('working.lapin'))
    assert.deepEqual(readFileSync(working),bytes)
    assert.deepEqual(readFileSync(source),bytes)
    assert.deepEqual(project.versions,[])
    assert.deepEqual(errors,[])
  })
})
