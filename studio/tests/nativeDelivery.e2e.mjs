import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { scanTool, withStudio } from './browser.mjs'
import { command } from './nativeCommand.ts'

test('file selection is independent of visibility and the model survives a restart', {timeout:180000},async()=>{
  await withStudio(async({browser,origin,store,project,home,source,restart})=>{
    const {engineAddress}=await import('../editor/bridge.ts')
    const {digestFile}=await import('../server/store.ts')
    const {saveInputs}=await import('../server/scanInputs.ts')
    const append=async name=>{
      const file=join(home,name+'.xyz')
      writeFileSync(file,readFileSync(source,'utf8')+'1 2 '+name+'\n')
      const {source:id}=await store.importScan(file,digestFile(file),project)
      const s=store.scanSource(project,id)
      const until=Date.now()+30000
      while(store.indexing.has(id)&&Date.now()<until)await delay(50)
      assert.ok(s.scan,s.error)
      return s
    }
    const second=await append('2')
    const set=await saveInputs(store,project,{name:'大厅与走廊',selection:[project,second].map(s=>({id:s.id,revision:s.revision}))})
    const {url}=await engineAddress()
    const file=join(home,'intake.lapin')
    await command(url,'project.new',{plain:true})
    await command(url,'doc.execute',{command:'architecture.addWall',args:{x1:0,y1:0,x2:4,y2:0,height:3}})
    await command(url,'project.save',{path:file})
    const original=digestFile(file)
    const errors=[],starts=[]
    const open=async (run,list)=>{
      const page=await browser.newPage({viewport:{width:1600,height:960}})
      if(list)await page.route('**/api/state*',list)
      page.setDefaultTimeout(20000)
      page.on('pageerror',e=>errors.push(e.message))
      await page.route('**/api/direct/start',route=>{starts.push(route.request().postDataJSON());return route.fulfill({status:409,json:{error:'测试拦截建模'}})})
      await page.goto(origin+'/?view=task&project='+project.id+'&run='+run,{waitUntil:'domcontentloaded'})
      await page.getByTestId('view3d').waitFor()
      return page
    }
    const page=await open('new')
    await scanTool(page,'existing')
    const dialog=page.locator('dialog.ls-modal')
    await dialog.getByLabel('关联资料',{exact:true}).selectOption(set.id)
    await dialog.getByRole('checkbox').check()
    const [response]=await Promise.all([page.waitForResponse(origin+'/api/direct/attach'),
      dialog.getByRole('button',{name:'关联点云并打开副本'}).click()])
    const data=await response.json()
    assert.ok(response.ok(),data.error)
    const draft=join(store.projectDir(project),'direct',data.id,'draft.lapin')
    assert.equal(digestFile(draft),original)
    await page.locator('.astra-bar').getByText('工作模型',{exact:true}).waitFor()
    await page.close()
    const reloaded=await restart()
    const current=reloaded.project(project.id)
    assert.equal(current.direct[0].inputSnapshot.items.length,2)
    // Simulate a large directory without starting another 19 point indexes.
    const longDirectory=async route=>{
      const response=await route.fetch()
      const state=await response.json()
      const p=state.projects.find(p=>p.id===project.id)
      p.references.push(...Array.from({length:19},(_,i)=>({...p.references[0],
        id:(i+100).toString(16).padStart(20,'0'),file:'staircase-floor-'+(i+3)+'.xyz',available:false})))
      await route.fulfill({response,json:state})
    }
    const task=await open(data.id,longDirectory)
    const tree=task.locator('.engineering-models')
    const right=task.locator('[data-agent-dock=right]')
    const eye=tree.getByLabel('显示 '+second.file,{exact:true})
    await right.getByRole('button',{name:'引用点云'}).click()
    const ref=right.getByLabel('引用 '+second.file,{exact:true})
    await ref.waitFor()
    await tree.getByLabel('显示 staircase-floor-21.xyz').scrollIntoViewIfNeeded()
    await tree.getByText('运行产物',{exact:true}).waitFor()
    assert.equal(await tree.locator('.project-source').count(),21)
    assert.equal(await tree.getByRole('checkbox').count(),0)
    const before=await eye.getAttribute('aria-pressed')
    await ref.check()
    assert.equal(await eye.getAttribute('aria-pressed'),before)
    assert.equal(await right.getByLabel('引用 '+project.file,{exact:true}).isChecked(),false)
    await right.getByLabel('发消息给 Astra').fill('只重建楼梯')
    await right.getByRole('button',{name:'重建模型'}).click()
    await right.getByText('测试拦截建模').waitFor()
    assert.equal(starts.length,1)
    const chosen=reloaded.data.inputSets[project.id].find(s=>s.id===starts[0].inputSet)
    assert.deepEqual(chosen.items.map(i=>i.id),[second.id])
    assert.equal(digestFile(draft),original)
    assert.deepEqual(errors,[])
  })
})
