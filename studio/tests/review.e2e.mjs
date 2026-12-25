import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { makeGraph } from '../../ui/src/modules/scan/production/flow/defaults.ts'
import { scanTool, withStudio } from './browser.mjs'

// All publication in this test is confined to the generated room's temporary store.
test('Lapin 窗口中修订、复测、确认、正式版导出与过期草稿隔离', {timeout:240000}, async()=>{
  await withStudio(async ({origin,browser,project,store,runner})=>{
    const page=await browser.newPage({viewport:{width:1460,height:910}})
    const errors=[]
    page.on('pageerror',e=>errors.push(e.message))
    await page.route(origin+'/api/ask',route=>route.abort())
    await page.route(origin+'/api/plan',route=>route.abort())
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
    const transition=async(path,click)=>{
      const [response]=await Promise.all([page.waitForResponse(origin+'/api/'+path),click()])
      const result=await response.json()
      assert.ok(response.ok(),result.error)
      return result
    }
    const go=name=>page.getByRole('button',{name,exact:true}).click()
    await page.goto(origin+'/?view=review&run='+original.id)
    await page.locator('.ls-row').first().click()
    await page.getByLabel('修订墙厚').fill(String(revision))
    await page.locator('.ls-changeForm textarea').fill(description)
    assert.equal(await page.locator('.ls-review .ls-composeZone').getByText('批准合入').count(),0)
    await go('生成修订草稿')
    const edited=await transition('run',()=>go('重新建模'))
    await page.locator('.ls-runPanel .ls-result,.ls-runPanel .ls-error').first().waitFor({timeout:90000})
    const run=store.run(edited.id)
    assert.equal(run.parent,original.id)
    assert.equal(run.status,'review',run.error)
    assert.equal(original.status,'superseded')
    assert.equal(original.replacedBy,run.id)
    assert.equal(run.changes[wall.key].comment,description)
    assert.equal(run.elements.find(e=>e.key===wall.key).thickness,revision/1000)
    assert.equal(project.versions.length,0)
    assert.deepEqual(readFileSync(join(store.runDir(original),'draft.lapin')),input)
    await go('审查草稿')
    await page.locator('.ls-row').first().click()
    await go('标记已核对')
    await page.getByLabel('核对说明').fill('核实了实际尺寸')
    await transition('inspect',()=>go('确认核对'))
    await page.locator('.ls-confirmed').waitFor()
    assert.equal(run.inspections[wall.key].note,'核实了实际尺寸')
    await go('批准合入')
    const dialog=page.locator('dialog.ls-modal')
    assert.equal(await dialog.getByText('确认合入').isDisabled(),true)
    await dialog.locator('.ls-checkline').click()
    await dialog.locator('textarea').fill('合成房间 · 仅测试')
    await transition('action',()=>go('确认合入'))
    await page.locator('.ls-version').waitFor()
    assert.equal(project.versions.length,1)
    assert.equal(run.status,'merged')
    const link=await page.locator('.ls-version a').first().getAttribute('href')
    const approved=Buffer.from(await (await fetch(origin+link)).arrayBuffer())
    assert.deepEqual(approved,readFileSync(join(store.runDir(run),'draft.lapin')))
    const ifc=await page.locator('.ls-version a').last().getAttribute('href')
    assert.match(await (await fetch(origin+ifc)).text(),/IFCWALL/i)
    await go('审查记录')
    assert.equal(await page.locator('.ls-review .ls-composeZone').count(),0)
    await scanTool(page,'export')
    const report=await dialog.locator('a[href$="report.json"]').getAttribute('href')
    const exported=await (await fetch(origin+report)).json()
    assert.equal(exported.decision,'合成房间 · 仅测试')
    assert.equal(exported.inspections[wall.key].note,'核实了实际尺寸')
    await dialog.getByTitle('关闭').click()
    await page.getByTitle('查看上一份草稿').click()
    await page.getByText('查看更新的修订草稿',{exact:true}).waitFor()
    assert.equal(await page.getByText('批准合入').count(),0)
    await go('查看更新的修订草稿')
    await page.locator('.ls-review').getByText('合成房间 · 仅测试').waitFor()
    assert.deepEqual(errors,[])
  })
})
