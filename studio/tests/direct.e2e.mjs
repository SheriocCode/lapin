// Native editor and real test project, no Codex account or external requests.
// node --experimental-strip-types --test studio/tests/direct.e2e.mjs
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { makeGraph } from '../../ui/src/modules/scan/production/flow/defaults.ts'
import { withStudio } from './browser.mjs'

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
      const state=await res.json()
      // Emulate a LAZ project where the latest activity was a legacy node job.
      const entry=state.projects.find(p=>p.id===project.id)
      entry.file='survey.laz'
      assert.equal(state.runs,undefined)
      await route.fulfill({response:res,json:{...state,directEnabled:true}})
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
    const row=page.locator('[data-version="delivery-1"]')
    const versions=()=>page.locator('[data-agent-dock=browser]').getByRole('tab',{name:'工程',exact:true}).click()
    const tool=name=>page.locator('[data-agent-dock=right]').getByRole('tab',{name,exact:true}).click()
    await versions()
    await row.waitFor({timeout:45000})
    const nativeTasks=async()=>{
      await page.getByTestId('view3d').waitFor()
      await page.locator('[data-native-tasks]').waitFor()
      assert.equal(await page.locator('[data-scan-view=task],.sv-canvas,[aria-label="建模方式"]').count(),0)
      for(const tool of ['flow','templates','run','team','selection','export','review']){
        assert.equal(await page.locator('[data-tip-tool="scanAgent.'+tool+'"]:visible').count(),0,tool)
      }
      assert.equal(await page.getByText('团队与工具',{exact:true}).count(),0)
    }
    await tool('助手')
    await nativeTasks()
    await page.keyboard.press('Control+k')
    await page.locator('.palette-input input').fill('工作流')
    assert.equal(await page.locator('.palette-list [role=option]').filter({hasText:'Scan2BIM'}).count(),0)
    await page.keyboard.press('Escape')
    const legacy=page.locator('.revision-graph .rev-row').filter({hasText:run.title})
    await versions()
    assert.equal(await legacy.count(),0)
    await page.getByLabel('协作方式').selectOption('commission')
    await page.getByRole('textbox',{name:'建模目标'}).waitFor()
    await nativeTasks()
    assert.equal(new URL(page.url()).searchParams.get('run'),'new')
    await page.reload({waitUntil:'domcontentloaded'})
    await page.getByRole('textbox',{name:'建模目标'}).waitFor()
    await nativeTasks()
    await versions()
    assert.equal(await legacy.count(),0)
    await row.click()
    await page.locator('.rev-preview').getByRole('button',{name:'详情'}).click()
    await page.locator('.ls-taskDetail summary').filter({hasText:'交付说明'}).click()
    await page.getByText(draft.message).waitFor()
    // An old bookmark with a real workflow ID must resolve to the native delivery.
    await page.goto(origin+'/?view=task&project='+project.id+'&run='+run.id+'&workflow=1&element=W001',{waitUntil:'domcontentloaded'})
    const button=name=>page.getByRole('button',{name,exact:true}).first()
    const cloud=page.locator('[data-direct-cloud]').first()
    const view=page.getByTestId('view3d')
    await view.waitFor({timeout:45000})
    await cloud.waitFor()
    assert.equal(await page.locator('[data-scan-view=task],.sv-canvas').count(),0)
    assert.equal(await page.getByRole('tab',{name:'点云任务'}).count(),0)
    await page.waitForURL(u=>u.searchParams.get('run')===draft.id&&!u.searchParams.has('workflow')&&!u.searchParams.has('element'))
    assert.equal(await page.locator('[data-scan-view],.sv-canvas').count(),0)
    await button('发起修订').waitFor({timeout:45000})
    const working=join(dir,'working.lapin')
    assert.deepEqual(readFileSync(working),bytes)
    assert.deepEqual(readFileSync(source),bytes)
    assert.ok(opened.some(path=>path?.replaceAll('\\','/')===working.replaceAll('\\','/')))
    await cloud.waitFor()
    const layer=await cloud.elementHandle()
    assert.equal(await page.getByRole('tab',{name:'问答'}).count(),0)
    assert.equal(await page.locator('.astra-notes,.astra-next p').count(),0)
    await button('委托与交付').click()
    await page.locator('.ls-taskDetail summary').filter({hasText:'交付说明'}).click()
    await page.getByText(draft.message).waitFor()
    assert.equal(await button('打开稿件审查').count(),0)
    await page.getByRole('button',{name:/返回稿.*审查/}).click()
    await button('发起修订').waitFor()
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
    await tool('助手')
    const question=page.getByLabel('给 Codex 的指令')
    await question.fill('在现有模型上检查通行关系')
    await tool('审查')
    await tool('助手')
    assert.equal(await question.inputValue(),'在现有模型上检查通行关系')
    await button('转为修订').click()
    assert.equal(await goal.inputValue(),'在现有模型上检查通行关系')
    assert.equal(submissions.length,0)
    await page.getByTitle('收起修订，保留输入').click()
    await button('继续修订').click()
    await page.locator('[data-agent-dock=right]').getByRole('tab',{name:'属性',exact:true}).click()
    await tool('助手')
    await page.getByLabel('协作方式').selectOption('revise')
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
