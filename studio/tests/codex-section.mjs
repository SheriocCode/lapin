// Explicit opt-in, generated room only. The real CLI gets a local raster of the synthetic section.
import assert from 'node:assert/strict'
import {withStudio,scanTool} from './browser.mjs'
import {offsetRoom} from './offsetRoom.mjs'
if(process.env.LAPIN_CODEX_LIVE!=='1')throw Error('Set LAPIN_CODEX_LIVE=1 for the synthetic visual test.')
await withStudio(async world=>{
  const {origin,browser}=world
  const run=await offsetRoom(world)
  const page=await browser.newPage({viewport:{width:1500,height:960}})
  const calls=[]
  page.on('request',r=>{
    if(r.url()===origin+'/api/codex/result'){
      const {result,image}=r.postDataJSON()
      calls.push({size:image?.length,summary:result})
    }
  })
  await page.goto(origin+'/?view=review&run='+run.id)
  await page.locator('.ls-row').filter({has:page.getByText('W001',{exact:true})}).click()
  await page.getByRole('button',{name:/^(在三维视图中编辑|在 Lapin 中编辑)$/}).click()
  await page.waitForFunction(()=>Number(document.querySelector('[data-testid="view3d"]')?.dataset.cloudPoints)>0)
  await scanTool(page,'codex')
  const panel=page.locator('.ls-codex')
  await panel.getByLabel('本轮允许发送剖面图').check()
  await panel.getByLabel('给 Codex 的指令').fill('合成实验。请调用 lapin_section 查看 XY 50% 切片，厚度 150 mm。读图中右下方比例尺的数值及单位。接着自选两个不同位置横切墙身（CROSS），用 lapin_measure 核查整面墙。请报告 XY 图的比例尺和整墙 P95，判断能否从扫描确认墙厚。不要修改。')
  await panel.getByLabel('发送给 Codex').click()
  await panel.getByRole('button',{name:'停止',exact:true}).or(panel.getByRole('alert')).first().waitFor({timeout:60000})
  await panel.locator('.ls-codex-assistant, [role=alert]').first().waitFor({timeout:180000})
  await panel.getByLabel('发送给 Codex').waitFor({timeout:180000})
  const result=await panel.innerText()
  console.log(result.slice(-800))
  assert.ok(calls.some(c=>c.size>100&&JSON.parse(c.summary).imageAttached===true))
  const slices=calls.filter(c=>c.size).map(c=>JSON.parse(c.summary))
  console.log(slices.map(s=>[s.plane,s.positionPct,s.samples,s.wallSupport?.pairedBands]))
  assert.ok(slices.some(s=>s.plane==='XY'&&s.positionPct===50&&s.thicknessMm===150))
  assert.ok(new Set(slices.filter(s=>s.plane==='CROSS'&&s.wallSupport).map(s=>s.positionPct)).size>=2)
  assert.equal(await panel.getByRole('alert').count(),0)
  const answer=await panel.locator('.ls-codex-assistant').last().innerText()
  assert.match(answer,/(?:2(?:\.0+)?|二|两)\s*(?:m\b|米)/i)
  assert.match(answer,/(?:45\s*(?:mm|毫米)|4\.5\s*(?:cm|厘米)|0\.045\s*(?:m|米))/i)
  assert.equal(await panel.getByLabel('本轮允许发送剖面图').isChecked(),false)
  if(process.env.LAPIN_CODEX_CAPTURE==='1')await page.screenshot({path:'.artifacts/codex-section.png'})
})
