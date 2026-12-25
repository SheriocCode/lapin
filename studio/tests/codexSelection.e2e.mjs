// Test the actual working model, local point-cloud measurements and UI. Only the model is simulated.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import test from 'node:test'
import {scanTool,withStudio} from './browser.mjs'
import {offsetRoom} from './offsetRoom.mjs'

test('Codex tools measure a real selected wall before and after an approved edit, preserving the draft', {timeout:180000},async()=>{
  await withStudio(async world=>{
    const {origin,browser,store,project}=world
    const run=await offsetRoom(world)
    const id=run.elements[0].modelId
    const dir=store.runDir(run)
    const file=join(dir,'draft.lapin')
    const original=readFileSync(file)
    const page=await browser.newPage({viewport:{width:1440,height:920}})
    page.setDefaultTimeout(55000)
    const errors=[],queries=[],evidence=[],images=[]
    page.on('pageerror',e=>errors.push(e.message))
    page.on('websocket',ws=>ws.on('framesent',frame=>{
      if(typeof frame.payload==='string'){
        const {params}=JSON.parse(frame.payload)
        if(params?.name==='scan.deviation')queries.push(params.args.ids)
      }
    }))
    await page.route(origin+'/api/state',async route=>{
      const response=await route.fetch()
      const json=await response.json()
      json.providers=[{id:'codex',name:'Codex',model:'synthetic',local:false}]
      await route.fulfill({response,json})
    })
    await page.route(origin+'/api/codex/turn',route=>route.fulfill({
      contentType:'application/x-ndjson',
      body:[
        {tool:'lapin_selection',ticket:'1',channel:'mock'},
        {tool:'lapin_measure',ticket:'2',channel:'mock'},
        {tool:'lapin_section',ticket:'sec',channel:'mock',section:{plane:'XY',positionPct:50,thicknessMm:150}},
        {tool:'lapin_preview_wall',ticket:'3',channel:'mock',move:{id,dxMm:0,dyMm:-10}},
        {text:'已试移，等待人工确认。'},{done:true},
      ].map(row=>JSON.stringify(row)+'\n').join(''),
    }))
    await page.route(origin+'/api/codex/result',route=>{
      const {result,image}=route.request().postDataJSON()
      evidence.push(result)
      if(image)images.push(image)
      return route.fulfill({json:{ok:true}})
    })
    await page.goto(origin+'/?view=review&run='+run.id)
    await page.locator('.ls-row').filter({has:page.getByText('W001',{exact:true})}).click()
    await scanTool(page,'codex')
    await page.getByRole('button',{name:'本机剖面'}).click()
    const local=page.locator('.ls-section-editor')
    await local.locator('.ls-section-card,[role=status]').first().waitFor()
    await local.locator('.ls-section-card,[role=status]:not(:has-text("正在"))').first().waitFor()
    assert.match(await local.innerText(),/草稿区域采样/)
    await local.getByRole('button',{name:'沿墙'}).click()
    await local.getByText('沿墙 剖面',{exact:true}).waitFor()
    assert.equal(await local.getByLabel('切片厚度').inputValue(),'500')
    await local.getByRole('button',{name:'横切墙'}).click()
    await local.getByText('墙面附近有点的高度段').waitFor()
    assert.equal(await local.locator('.ls-section-bands span').count(),16)
    if(process.env.LAPIN_CODEX_CAPTURE==='1'){
      await page.setViewportSize({width:1600,height:1160})
      await page.screenshot({path:'.artifacts/codex-cross.png'})
      await page.setViewportSize({width:1440,height:920})
    }
    await local.getByRole('button',{name:'将剖面参数填入指令'}).click()
    assert.match(await page.getByLabel('给 Codex 的指令').inputValue(),/CROSS.*50%.*150 mm/)
    assert.equal(evidence.length,0)
    await page.getByRole('tab',{name:'复测结果'}).click()
    await page.getByRole('button',{name:/^(在三维视图中编辑|在 Lapin 中编辑)$/}).click()
    await page.waitForFunction(()=>Number(document.querySelector('[data-testid="view3d"]')?.dataset.cloudPoints)>0)
    await scanTool(page,'codex')
    const panel=page.locator('.ls-codex')
    await panel.getByRole('button',{name:'本机剖面'}).click()
    await panel.getByRole('button',{name:'横切墙'}).click()
    await local.getByText('墙面附近有点的高度段').waitFor()
    assert.match(await local.innerText(),/工程近面点/)
    await panel.getByRole('button',{name:'收起剖面'}).click()
    await panel.getByLabel('给 Codex 的指令').fill('测量并沿 Y 负向试移 10 mm')
    await panel.getByLabel('发送给 Codex').click()
    await panel.locator('.ls-codex-trial,[role=alert]').first().waitFor()
    assert.equal(JSON.parse(evidence[0]).wall.id,id)
    assert.ok(JSON.parse(evidence[1]).elements[0].points>0)
    assert.ok(evidence.every(x=>!x.includes('room.xyz')&&!x.includes('.lapin')))
    const section=JSON.parse(evidence[2])
    assert.ok(section.samples>0)
    assert.equal(section.source,'工程近面点')
    assert.equal(section.imageAttached,false)
    assert.equal(images.length,0)
    assert.ok(section.deviation.absP95Mm>30)
    assert.match(evidence[3],/试移通过/)
    await panel.getByRole('button',{name:'放弃'}).click()
    await panel.getByLabel('本轮允许发送剖面图').check()
    await panel.getByLabel('给 Codex 的指令').fill('复查剖面，预览相同位移')
    await panel.getByLabel('发送给 Codex').click()
    await panel.getByRole('button',{name:'应用平移'}).waitFor()
    assert.match(images[0],/^data:image\/png;base64,/)
    assert.equal(images[0],await panel.locator('.ls-section-image img').getAttribute('src'))
    assert.equal(await panel.locator('.ls-section-card + .ls-codex-assistant').count(),1)
    assert.equal(await panel.getByLabel('本轮允许发送剖面图').isChecked(),false)
    assert.deepEqual(queries,[[id],[id]])
    await panel.getByRole('button',{name:'应用平移'}).click()
    const summary=await panel.locator('.ls-codex-local').innerText()
    assert.match(summary,/两端位移已核对/)
    assert.match(summary,/局部复测.*P95.*覆盖率/)
    assert.deepEqual(queries,[[id],[id],[id]])
    assert.deepEqual(readFileSync(file),original)
    assert.deepEqual(readFileSync(join(dir,'working.lapin')),original)
    assert.equal(project.versions.length,0)
    assert.deepEqual(errors,[])
  })
})
