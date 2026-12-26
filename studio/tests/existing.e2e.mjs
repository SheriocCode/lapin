import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { makeGraph } from '../../ui/src/modules/scan/production/flow/defaults.ts'
import { scanTool, withStudio } from './browser.mjs'

async function ready(run) {
  const deadline=Date.now()+90000
  while (['queued','running'].includes(run.status) && Date.now()<deadline) await delay(150)
  assert.equal(run.status,'review',run.error)
}
test('文件打开已有工程，读取原生文档快照并复测同源点云，原文件与版本保持不变', {timeout:240000}, async()=>{
  const outside=mkdtempSync(join(tmpdir(),'lapin-existing-'))
  try {
    await withStudio(async ({origin,browser,project,store,runner})=>{
      const graph=makeGraph(store.data.agents)
      graph.nodes.find(n=>n.type==='detect').params.kinds=['wall']
      graph.nodes.find(n=>n.type==='filter').params.minConfidence=0
      const first=runner.submit({project:project.id,graph,prompt:'搭建临时房间',box:[-.1,-.1,-.1,4.1,5.1,3.1]})
      await ready(first)
      const original=readFileSync(join(store.runDir(first),'draft.lapin'))
      const file='本机 1 号工程.lapin'
      const filename=join(outside,file)
      writeFileSync(filename,original,{flag:'wx'})
      const page=await browser.newPage({viewport:{width:1600,height:910}})
      const errors=[],writes=[]
      page.on('pageerror',e=>errors.push(e.message))
      page.on('websocket',ws=>ws.on('framesent',frame=>{
        if(typeof frame.payload!=='string')return
        const {method}=JSON.parse(frame.payload)
        if(['doc.execute','project.save'].includes(method)) writes.push(method)
      }))
      await page.route(origin+'/api/ask',r=>r.abort())
      await page.route(origin+'/api/plan',r=>r.abort())
      await page.goto(origin+'/?view=task&run='+first.id)
      await page.locator('.ls-runPanel').waitFor()
      const headers={'Content-Type':'application/json','X-Lapin-Studio':'1'}
      // Nothing is open in this engine. A posted file or path must never substitute for the active document.
      const denied=await fetch(origin+'/api/saved-project',{method:'POST',headers,body:JSON.stringify({file,path:filename,project:project.id})})
      assert.equal(denied.ok,false)
      assert.equal(store.data.runs.length,1)
      await page.locator('.quick-access .qa-btn:not(.qa-arrow)').first().click()
      const picker=page.locator('.ask-box input')
      await picker.fill(filename)
      await picker.press('Enter')
      await page.locator('.status-file').filter({hasText:'本机 1 号工程'}).waitFor()
      const stale=await fetch(origin+'/api/saved-project',{method:'POST',headers,body:JSON.stringify({file:'已切换.lapin',project:project.id})})
      assert.equal(stale.status,409)
      assert.equal(store.data.runs.length,1)
      await scanTool(page,'existing')
      await page.locator('dialog.ls-modal').getByText(file,{exact:true}).waitFor()
      const remeasure=page.getByRole('button',{name:'复制并复测'})
      await remeasure.waitFor()
      const [response]=await Promise.all([page.waitForResponse(origin+'/api/saved-project'),remeasure.click()])
      const data=await response.json()
      assert.equal(response.ok(),true,data.error)
      const current=store.run(data.id)
      await ready(current)
      assert.equal(current.existing.file,file)
      assert.equal(current.existing.digest,first.draftHash)
      assert.equal(current.manual,true)
      assert.deepEqual(readFileSync(join(store.runDir(current),'input.lapin')),original)
      assert.equal(current.steps.detect.state,'skipped')
      assert.equal(current.steps.build.state,'skipped')
      assert.equal(current.steps.check.state,'done')
      assert.deepEqual(current.elements.map(e=>e.modelId).sort(),first.elements.map(e=>e.modelId).sort())
      await page.locator('.ls-runPanel .ls-result').waitFor()
      await scanTool(page,'review')
      await page.locator('.ls-review').getByText(file,{exact:true}).waitFor()
      assert.deepEqual(readFileSync(filename),original)
      assert.equal(first.status,'review')
      assert.equal(project.versions.length,0)
      assert.deepEqual(writes,[])
      assert.deepEqual(errors,[])
    })
  } finally {rmSync(outside,{recursive:true,force:true,maxRetries:5})}
})
