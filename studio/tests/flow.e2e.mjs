// node --experimental-strip-types --test studio/tests/flow.e2e.mjs
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { scanTool, withStudio } from './browser.mjs'

async function drag(page, from, to) {
  const center = async locator => {
    const b = await locator.boundingBox()
    assert.ok(b)
    return [b.x + b.width / 2, b.y + b.height / 2]
  }
  const start = await center(from)
  const end = Array.isArray(to) ? to.map((offset, i) => start[i] + offset) : await center(to)
  await page.mouse.move(...start)
  await page.mouse.down()
  await page.mouse.move(...end, { steps: 9 })
  await page.mouse.up()
}

test('Lapin 本地规划、工具授权、分支连线、模板复用、运行与审查', { timeout: 240000 }, async () => {
  await withStudio(async ({ origin, browser, store, project }) => {
    const page = await browser.newPage({ viewport: { width: 1540, height: 950 } })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    // Even when a developer machine has other providers installed, only the
    // local rules planner may receive this synthetic task.
    await page.route(origin + '/api/plan', route =>
      route.request().postDataJSON().provider === 'local' ? route.continue() : route.abort())
    await page.route(origin + '/api/ask', route => route.abort())
    const response = async (action, click) => {
      const [reply] = await Promise.all([page.waitForResponse(origin + '/api/' + action), click()])
      const result = await reply.json()
      assert.ok(reply.ok(), result.error)
      return result
    }
    const res = await page.goto(origin + '/?view=task&workflow=1&project=' + project.id, { waitUntil: 'domcontentloaded' })
    assert.ok(res.ok(), 'Build Lapin with Scan2BIM enabled before running this test')
    await page.locator('[data-scan-view="task"]').waitFor({ timeout: 90000 })
    const prompt = '只建模墙体，墙厚 210 mm，置信度 0%，容差 25 mm。'
    await page.getByLabel('规划模型').selectOption('local')
    await page.getByLabel('任务指令').fill(prompt)
    const plan = await response('plan', () => page.locator('.ls-composer').getByText('规划', { exact: true }).click())
    assert.deepEqual(plan.graph.nodes.find(n => n.type === 'detect').params.kinds, ['wall'])
    const flow = page.locator('.flow')
    const inspector = flow.locator('.flow-inspector')
    const agent = inspector.locator('.flow-control select')
    const node = id => flow.locator('[data-flow-id="' + id + '"]')
    const open = id => node(id).locator('.flow-card-body').click()
    const close = () => inspector.getByLabel('关闭设置').click()
    const edit = async (label, value) => {
      const field = inspector.getByLabel(label, { exact: true })
      await field.fill(String(value))
      await field.press('Enter')
      assert.equal(await field.inputValue(), String(value))
    }
    await flow.waitFor()
    assert.equal(await flow.locator('.flow-card').count(), 7)
    await open('build')
    assert.equal(await inspector.getByLabel('单面墙假设厚度').inputValue(), '210')
    await edit('单面墙假设厚度', 225)
    await close()

    // A filter-only role is selectable for filters and absent on build nodes.
    const name = '墙体复核员'
    await scanTool(page, 'team')
    const team = page.locator('.team-page')
    const saveRole = () => response('agent', () => team.locator('button[type="submit"]').click())
    const permission = label => team.locator('.team-permissions').getByText(label, { exact: true })
    await team.getByText('新增角色').click()
    await team.getByLabel('角色名称').fill(name)
    await team.getByLabel('职责').fill('复核墙体候选')
    assert.ok(await team.locator('button[type="submit"]').isDisabled())
    await permission('筛选候选').click()
    await saveRole()
    await team.getByText('角色已创建').waitFor()
    const role = store.data.agents.find(a => a.name === name)
    assert.deepEqual(role.tools, ['filter'])
    await scanTool(page, 'flow')
    await open('build')
    assert.equal(await agent.locator('option[value="' + role.id + '"]').count(), 0)
    await close()
    await open('filter')
    await agent.selectOption(role.id)
    await close()
    await node('filter').getByText(name).waitFor()

    // The graph must detect freshly revoked permissions and refuse to run.
    async function updateTools() {
      await scanTool(page, 'team')
      await team.locator('.team-member').filter({ hasText: name }).click()
      await permission('偏差复测').click()
      await permission('筛选候选').click()
      await saveRole()
      await team.getByText('角色已保存').waitFor()
      await scanTool(page, 'flow')
    }
    await updateTools()
    await node('filter').getByText('无权限').waitFor()
    const execute = page.locator('.ls-toolbar').getByText('运行工作流')
    if (await execute.isEnabled()) {
      const [rejected] = await Promise.all([page.waitForResponse(origin + '/api/run'), execute.click()])
      assert.equal(rejected.status(), 400)
    }
    assert.equal(store.data.runs.length, 0)
    await updateTools()
    assert.deepEqual(role.tools, ['filter'])

    // Add a parallel branch, disconnect it, then wire its ports with the mouse.
    await flow.locator('.flow-add').click()
    await flow.getByText('并行筛选并合并').click()
    assert.equal(await flow.locator('.flow-card').count(), 9)
    await edit('节点名称', '短墙复核')
    await edit('最短墙长', 1.3)
    await inspector.locator('button[title*="断开与合并候选"]').click()
    await close()
    const branch = flow.locator('[data-flow-id^="filter-"]')
    const union = flow.locator('[data-flow-id^="union-"]')
    await branch.getByText('缺少输出').waitFor()
    await drag(page, branch.locator('.flow-socket-out'), union.locator('.flow-socket-in'))
    await branch.getByText('缺少输出').waitFor({ state: 'hidden' })
    assert.equal(await flow.locator('.flow-edge').count(), 9)
    const x = () => branch.evaluate(el => el.style.left)
    const before = await x()
    await drag(page, branch.locator('.flow-card-body'), [48, 24])
    const moved = await x()
    assert.notEqual(moved, before)
    await flow.getByTitle('撤销 (Ctrl+Z)').click()
    assert.equal(await x(), before)
    await flow.press('Control+y')
    assert.equal(await x(), moved)
    await flow.press('Control+z')
    assert.equal(await x(), before)

    // Save a template, reset the graph and then restore the edited version.
    const template = '并行墙体复核'
    const modal = page.locator('dialog.ls-modal')
    const templates = () => page.locator('.ls-toolbar').getByText('模板', { exact: true }).click()
    await templates()
    await modal.locator('input').fill(template)
    await response('template', () => modal.locator('button[type="submit"]').click())
    await modal.waitFor({ state: 'hidden' })
    await templates()
    await modal.getByText('默认建模工作流').click()
    assert.equal(await flow.locator('.flow-card').count(), 7)
    await templates()
    await modal.getByText(template).click()
    await branch.getByText('短墙复核').waitFor()
    const saved = store.data.templates.find(t => t.name === template)
    assert.equal(saved.graph.nodes.find(n => n.type === 'build').params.thickness, .225)
    assert.equal(saved.graph.nodes.find(n => n.label === '短墙复核').params.minLength, 1.3)

    const { id } = await response('run', () => execute.click())
    const run = store.run(id)
    assert.deepEqual(run.graph, saved.graph)
    await page.locator('.ls-runPanel .ls-result, .ls-runPanel .ls-error').first().waitFor({ timeout: 90000 })
    assert.equal(run.status, 'review', run.error)
    assert.equal(run.graph.nodes.find(n => n.id === 'filter').agent, role.id)
    assert.ok(run.log.some(entry => entry.agent === role.id && entry.node === 'filter'))
    assert.equal(await page.locator('.ls-step.done').count(), 9)
    assert.ok(existsSync(join(store.runDir(run), 'draft.lapin')))
    await scanTool(page, 'flow')
    await open('filter')
    assert.ok(await agent.isDisabled())
    assert.equal(await agent.inputValue(), role.id)
    assert.equal(await flow.locator('.flow-card.flow-done').count(), 9)
    assert.equal(await flow.locator('.flow-add').count(), 0)
    await close()
    await page.locator('.ls-runPanel').getByText('审查草稿').click()
    await page.locator('[data-scan-view="review"]').waitFor()
    assert.ok(run.elements.length > 0)
    assert.equal(await page.locator('.ls-row').count(), run.elements.length)
    await page.locator('.ls-row').first().click()
    assert.equal(await page.locator('.ls-guid').textContent(), run.elements[0].modelId)
    await scanTool(page, 'team')
    await team.locator('.team-member').filter({ hasText: name }).click()
    await team.getByText('运行记录', { exact: true }).click()
    await team.locator('.team-record').waitFor()
    assert.deepEqual(await team.locator('.team-totals b').allTextContents(), ['1', '1'])
    assert.equal(project.versions.length, 0)
    assert.deepEqual(errors, [])
  })
})
