import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { withStudio } from './browser.mjs'
import { command } from './nativeCommand.ts'

test('directory, engine, levels and review stay on the same project', {timeout:180000},async()=>{
  await withStudio(async({browser,origin,store,project,source})=>{
    const {engineAddress,verifyOpenWorkingCopy}=await import('../editor/bridge.ts')
    const {digestFile}=await import('../server/store.ts')
    const {url}=await engineAddress()
    const another=async name=>{
      const input=join(dirname(source),name+'.xyz')
      copyFileSync(source,input)
      const p=store.addSource(input,name)
      await store.index(p)
      return p
    }
    const single=await another('一层工程')
    const survey=await another('单独扫描')
    const create=async(p,id,names)=>{
      const dir=join(store.projectDir(p),'direct',id)
      mkdirSync(dir,{recursive:true})
      const file=join(dir,'draft.lapin')
      await command(url,'project.new',{storeys:names.map((name,i)=>({name,height:3,elevation:i*3}))})
      await command(url,'doc.execute',{command:'architecture.addWall',args:{x1:0,y1:0,x2:4,y2:0,height:3*names.length}})
      await command(url,'project.save',{path:file})
      p.direct=[{id,started:Date.now(),ended:Date.now(),goal:id,status:'ready',elements:1,
        sourceHash:digestFile(store.source(p)),hash:digestFile(file),commands:0}]
      store.persist()
      return join(dir,'working.lapin')
    }
    const building=await create(project,'building',['入口层','二层走廊','三层教室'])
    const floor=await create(single,'single',['只有大厅'])
    const page=await browser.newPage({viewport:{width:1550,height:960}})
    page.setDefaultTimeout(20000)
    const errors=[]
    page.on('pageerror',e=>errors.push(e.message))
    await page.goto(origin+'/?view=task&project='+project.id+'&run=building',{waitUntil:'domcontentloaded'})
    const left=page.locator('[data-agent-dock=browser]')
    const button=name=>page.getByRole('button',{name,exact:true}).first()
    const picker=left.getByLabel('单独查看楼层')
    const visit=async name=>{
      await left.getByTitle('切换点云项目').click()
      await left.locator('.field-directory').getByTitle(name,{exact:true}).click()
    }
    await button('打开稿件审查').click({timeout:45000})
    await picker.waitFor()
    await picker.selectOption({index:2})
    await button('退出单层查看').waitFor()
    await page.locator('[data-section-box]').waitFor({state:'attached'})
    assert.equal(await page.locator('[data-section-box]').isVisible(),false)
    assert.match(await picker.locator('option:checked').innerText(),/二层走廊/)
    await button('本层水平剖切').click()
    assert.equal(await button('本层水平剖切').getAttribute('aria-pressed'),'true')
    await button('上一层').click()
    assert.match(await picker.locator('option:checked').innerText(),/三层教室/)
    await verifyOpenWorkingCopy(building)
    await button('恢复整栋').click()
    assert.equal(await picker.inputValue(),'')
    await left.getByRole('tab',{name:'项目浏览器'}).click()
    await left.locator('button.tree-item').filter({hasText:'入口层'}).first().click()
    await button('退出单层查看').waitFor()
    await left.getByTitle('切换点云项目').click()
    await left.getByLabel('搜索项目').waitFor()
    await page.keyboard.press('Escape')
    await left.getByRole('tab',{name:'楼层与点云',exact:true}).click()
    assert.match(await picker.locator('option:checked').innerText(),/入口层/)
    // A refused open must keep the old shape, cut, URL and review together.
    await page.route('**/api/direct/working',r=>r.fulfill({status:409,json:{error:'模拟工程打开失败'}}),{times:1})
    await visit(single.name)
    await page.getByText('模拟工程打开失败').first().waitFor()
    await verifyOpenWorkingCopy(building)
    assert.equal(new URL(page.url()).searchParams.get('project'),project.id)
    assert.match(await picker.locator('option:checked').innerText(),/入口层/)
    await visit(single.name)
    await page.waitForURL(u=>u.searchParams.get('project')===single.id&&u.searchParams.get('run')==='single')
    await picker.waitFor()
    await verifyOpenWorkingCopy(floor)
    assert.equal(await picker.inputValue(),'')
    assert.match(await picker.innerText(),/只有大厅/)
    assert.doesNotMatch(await picker.innerText(),/二层走廊/)
    assert.equal(await page.getByText('当前工程未关联此点云').count(),0)
    await visit(project.name)
    await page.waitForURL(u=>u.searchParams.get('project')===project.id)
    await verifyOpenWorkingCopy(building)
    await visit(survey.name)
    await page.waitForURL(u=>u.searchParams.get('project')===survey.id)
    await page.locator('[data-direct-cloud]').first().waitFor()
    await assert.rejects(verifyOpenWorkingCopy(building))
    assert.equal(await picker.count(),0)
    await visit(single.name)
    await picker.waitFor()
    await verifyOpenWorkingCopy(floor)
    assert.deepEqual(errors,[])
  })
})
