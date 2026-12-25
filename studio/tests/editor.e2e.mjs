// node --experimental-strip-types --test studio/tests/editor.e2e.mjs
// Uses the normal Lapin window, ribbon, properties and project file actions.
// The worker, local host and Lapin UI with Scan2BIM enabled need to be built.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { makeGraph } from '../../ui/src/modules/scan/production/flow/defaults.ts'
import { scanTool, withStudio } from './browser.mjs'

async function waitForReview(run) {
  const deadline = Date.now() + 90000
  while (['queued', 'running'].includes(run.status) && Date.now() < deadline) await delay(150)
  assert.equal(run.status, 'review', run.error)
}

async function readScope(page, command) {
  await scanTool(page, command)
  await page.locator('[data-scan-view="task"]').waitFor()
  const toggle = page.locator('.ls-scope [data-group="scope"] .dframe-group-toggle')
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
  const fields = page.locator('.ls-coordinates')
  await fields.waitFor()
  const values = []
  for (const end of ['最小值', '最大值']) for (const axis of ['X', 'Y', 'Z']) {
    const value = await fields.getByLabel(axis + end).inputValue()
    assert.ok(value && Number.isFinite(Number(value)))
    values.push(Number(value))
  }
  await page.locator('.view-tab').filter({ hasText: /^(三维|3D)$/ }).click()
  await page.getByTestId('view3d').waitFor()
  return values
}

function margin(box, horizontal, vertical) {
  return box.map((n, i) => Number((n + (i < 3 ? -1 : 1) * (i % 3 === 2 ? vertical : horizontal)).toFixed(4)))
}

test('Lapin 原生审查、修改墙高、撤销、重做、读取所选与剖切框范围、保存并复测', { timeout: 270000 }, async () => {
  await withStudio(async ({ origin, browser, project, store, runner }) => {
    const graph = makeGraph(store.data.agents)
    graph.nodes.find(n => n.type === 'detect').params.kinds = ['wall']
    graph.nodes.find(n => n.type === 'filter').params.minConfidence = 0
    const run = runner.submit({
      project: project.id, graph, prompt: '识别测试房间四面墙',
      box: [-.1, -.1, -.1, 4.1, 5.1, 3.1],
    })
    await waitForReview(run)
    const wall = run.elements.findLast(e => e.kind === 'wall')
    assert.ok(wall?.modelId)
    const file = join(store.runDir(run), 'draft.lapin')
    const original = readFileSync(file)
    const working = join(store.runDir(run), 'working.lapin')

    const page = await browser.newPage({ viewport: { width: 1540, height: 950 } })
    const errors = [], rpc = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('websocket', ws => ws.on('framesent', frame => {
      if (typeof frame.payload !== 'string') return
      const { method, params } = JSON.parse(frame.payload)
      rpc.push({ method, path: params?.path, command: params?.command, query: params?.name, ids: params?.args?.ids })
    }))
    const res = await page.goto(origin + '/?view=review&run=' + run.id, { waitUntil: 'domcontentloaded' })
    assert.ok(res.ok(), 'Build Lapin with Scan2BIM enabled before running this test')
    await page.locator('[data-scan-view="review"]').waitFor({ timeout: 90000 })
    assert.equal(page.frames().length, 1)
    await page.getByRole('button', { name: /^(打开三维工作副本|进入 Lapin 建模)$/ }).waitFor()
    const edit = page.getByRole('button', { name: /^(在三维视图中编辑|在 Lapin 中编辑)$/ })
    const row = page.locator('.ls-row').filter({ has: page.getByText(wall.key, { exact: true }) })
    await row.click()
    await edit.click()
    await page.getByTestId('view3d').waitFor({ timeout: 90000 })
    const height = page.locator('input[data-field="wall-height"]:visible').first()
    const before = Number(await height.inputValue())
    assert.ok(before > 0)
    assert.deepEqual(readFileSync(working), original)

    // Check the actual native point layer, section controls and signed distance
    // overlay on the selected wall. None of these should write a project edit.
    await page.waitForFunction(() => Number(document.querySelector('[data-testid="view3d"]')?.dataset.cloudPoints) > 0)
    const sectionButton = page.locator('[data-tip-tool="scanAgent.sectionSelection"]:visible').first()
    const start = rpc.length
    await scanTool(page, 'sectionSelection')
    await page.locator('.section-box').waitFor()
    assert.match(await sectionButton.getAttribute('class'), /\bon\b/)
    await scanTool(page, 'measure')
    const dialog = page.getByTestId('scan-dialog')
    await dialog.getByTestId('scan-show').click()
    await page.waitForFunction(() => Number(document.querySelector('[data-scan-deviation]')?.dataset.scanDeviation) > 0)
    assert.deepEqual(rpc.slice(start).find(r => r.query === 'scan.deviation')?.ids, [wall.modelId])
    await dialog.getByTestId('scan-show').click()
    await page.locator('[data-scan-deviation]').waitFor({ state: 'detached' })
    await dialog.locator('.dialog-head button').click()
    await scanTool(page, 'sectionSelection')
    await page.locator('.section-box').waitFor({ state: 'hidden' })
    assert.doesNotMatch(await sectionButton.getAttribute('class'), /\bon\b/)
    assert.deepEqual(rpc.slice(start).filter(r => r.method === 'doc.execute' || r.method === 'project.save'), [])
    assert.deepEqual(readFileSync(working), original)
    const after = before + 125
    const waitForHeight = value => page.waitForFunction(expected =>
      Math.abs(Number(document.querySelector('input[data-field="wall-height"]')?.value) - expected) < .1, value)
    await height.fill(String(after))
    await height.press('Enter')
    const quick = page.locator('.quick-access .qa-btn:not(.qa-arrow)')
    await quick.nth(2).click() // Native Undo
    await waitForHeight(before)
    await quick.nth(3).click() // Native Redo
    await waitForHeight(after)
    assert.ok(rpc.some(r => r.method === 'doc.execute' && r.command === 'element.update'))
    assert.ok(rpc.some(r => r.method === 'doc.undo'))
    assert.ok(rpc.some(r => r.method === 'doc.redo'))

    // File → Open must still protect unsaved work and leave it intact on Cancel.
    await quick.first().click()
    const warning = page.locator('.ask-box')
    await warning.locator('.ask-message').waitFor()
    assert.equal(await warning.locator('input').count(), 0)
    await warning.locator('button.btn:not(.primary)').click()
    await warning.waitFor({ state: 'hidden' })
    await waitForHeight(after)

    // Revisit the selection in review, then return to the same working file.
    // This must neither ask to discard nor lose the unsaved wall edit.
    await scanTool(page, 'inspect')
    await page.locator('.ls-row.chosen').getByText(wall.key, { exact: true }).waitFor()
    await edit.click()
    await page.getByTestId('view3d').waitFor()
    await height.waitFor()
    await waitForHeight(after)
    assert.deepEqual(rpc.filter(r => r.method === 'project.open').map(r => r.path), [working])

    // Use the exported wall geometry plus the live, unsaved height change.
    // Lapin's own "Fit to selection" keeps 100 mm all around. The Scan2BIM
    // selection command must apply 350/150 mm to the unpadded geometry.
    const mesh = JSON.parse(readFileSync(join(store.runDir(run), 'mesh.json'), 'utf8'))
    const bounds = mesh.elements.find(e => e.id === wall.modelId).bounds
    bounds[5] += (after - before) / 1000
    await page.locator('button[data-tab="view"]').click()
    await page.locator('[data-split-arrow="view.sectionBoxTools"]').click()
    await page.getByText(/剖面框.*适合选择|Section box: fit to selection/).click()
    await page.locator('.section-box').waitFor()
    const section = await readScope(page, 'section')
    await waitForHeight(after)
    await sectionButton.waitFor()
    assert.ok(await sectionButton.isDisabled(), 'An existing native section box must stay under user control')
    const selection = await readScope(page, 'selection')
    await waitForHeight(after)
    assert.equal(store.data.runs.length, 1)

    const [response] = await Promise.all([
      page.waitForResponse(origin + '/api/recheck', { timeout: 60000 }),
      scanTool(page, 'recheck'),
    ])
    const result = await response.json()
    assert.ok(response.ok(), result.error)
    const revision = store.run(result.id)
    assert.equal(revision.manual, true)
    assert.equal(revision.parent, run.id)
    await waitForReview(revision)
    const changed = revision.elements.find(e => e.modelId === wall.modelId)
    assert.equal(changed?.key, wall.key)
    assert.ok(Math.abs(changed.height * 1000 - after) < .1)
    assert.equal(revision.steps.detect.state, 'skipped')
    assert.equal(revision.steps.build.state, 'skipped')
    assert.equal(revision.steps.check.state, 'done')
    assert.deepEqual(rpc.filter(r => r.method === 'project.save').map(r => r.path), [working])
    assert.notDeepEqual(readFileSync(working), original)
    assert.deepEqual(readFileSync(file), original)
    assert.equal(project.versions.length, 0)
    assert.deepEqual(section, margin(bounds, .1, .1))
    assert.deepEqual(selection, margin(bounds, .35, .15))
    assert.deepEqual(errors, [])
  })
})
