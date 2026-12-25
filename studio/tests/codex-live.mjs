// Explicit opt-in. Sends only a generated test wall and a fixed test instruction through the local Codex login.
import assert from 'node:assert/strict'
import { withWallProject } from './codex-wall.mjs'
import { scanTool } from './browser.mjs'

if(process.env.LAPIN_CODEX_LIVE!=='1')throw Error('Set LAPIN_CODEX_LIVE=1 to run the synthetic Codex test.')
await withWallProject(async({page,rpc,wall})=>{
  await scanTool(page,'codex')
  const panel=page.locator('.ls-codex')
  const input=panel.getByLabel('给 Codex 的指令')
  await input.fill('合成测试。读取选择，把这面墙按世界坐标 Y 轴负方向平移 100 mm，请调用工具试移，简要说明影响。')
  const start=rpc.length
  await panel.getByLabel('发送给 Codex').click({timeout:12000})
  const review=panel.getByRole('button',{name:'应用平移'})
  await panel.locator('.ls-codex-trial, [role=alert]').first().waitFor({timeout:180000})
  if(await panel.getByRole('alert').count())throw Error(await panel.getByRole('alert').first().innerText())
  await page.locator('[data-codex-wall-ghost="'+wall+'"]').waitFor({state:'attached'})
  assert.match(await panel.locator('.ls-codex-trial').innerText(),/ΔX 0 mm · ΔY -100 mm/)
  assert.ok(!rpc.slice(start).some(r=>r.method==='doc.execute'))
  await panel.locator('.ls-codex-assistant').first().waitFor({timeout:90000})
  await panel.getByLabel('发送给 Codex').waitFor({timeout:90000})
  if(process.env.LAPIN_CODEX_CAPTURE==='1')await page.screenshot({path:'.artifacts/codex-preview.png'})
  await review.click()
  await panel.locator('.ls-codex-local').waitFor()
  const result=await panel.locator('.ls-codex-local').innerText()
  assert.match(result,/门窗宿主保留 1\/1/)
  assert.match(result,/相邻墙轴线变化 1\/1/)
  assert.equal(rpc.slice(start).filter(r=>r.method==='doc.execute').length,1)
  assert.ok(!rpc.some(r=>r.method==='project.save'))
  console.log('Astra + Lapin · '+result)
})
