// node --experimental-strip-types --test studio/tests/viewer.e2e.mjs
// Build the worker, host and .artifacts/agent-ui first. LAPIN_VIEWER_SHOTS=1
// retains screenshots in .artifacts/viewer-dev. No existing server is used.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { makeGraph } from '../../ui/src/modules/scan/production/flow/defaults.ts'
import { withStudio } from './browser.mjs'

const wide = {width:1280, height:720}
const narrow = {width:960, height:700}
const canvas = page => page.locator('.sv-canvas:visible')
const button = (page, name) => page.locator('.sv-root:visible').getByRole('button',{ name, exact:true })

async function frame(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
}

async function capture(page, label) {
  if (process.env.LAPIN_VIEWER_SHOTS !== '1') return
  const dir = join(import.meta.dirname, '../../.artifacts/viewer-dev')
  mkdirSync(dir, {recursive:true})
  await frame(page)
  await page.screenshot({path:join(dir,'e2e-'+label+'.png')})
}

async function visit(page, origin, view, run) {
  const url = new URL(origin)
  url.searchParams.set('view', view)
  if (run) url.searchParams.set('run',run.id)
  const response = await page.goto(url.href,{waitUntil:'domcontentloaded'})
  assert.ok(response.ok(),'Build Lapin with Scan2BIM enabled before running this test')
  await page.locator('[data-scan-view="'+view+'"] .sv-canvas').waitFor({timeout:90000})
  await page.locator('#splash').waitFor({state:'hidden'})
  await page.locator('.sv-status').waitFor({state:'hidden', timeout:30000})
  if (run) await button(page,'叠加').waitFor()
  else await button(page,'框选范围').waitFor()
  assert.equal(page.frames().length, 1, 'The viewer must belong to the native Lapin window')
  assert.equal(new URL(page.url()).origin, origin)
  assert.equal(await canvas(page).count(),1)
  await frame(page)
}

async function theme(page, name) {
  const html = page.locator('html')
  if (await html.getAttribute('data-theme') !== name) {
    await page.locator('.tabs-row .icon').filter({has:page.locator('svg.lucide-moon, svg.lucide-sun')}).click()
    await page.locator('html[data-theme="'+name+'"]').waitFor()
  }
  await frame(page)
  const colors = await page.locator('.sv-top .sv-control').first().evaluate(el => {
    const css = getComputedStyle(el)
    const normalize = v => {
      const ctx = document.createElement('canvas').getContext('2d')
      ctx.fillStyle = v.trim()
      return ctx.fillStyle
    }
    return {actual:normalize(css.backgroundColor), panel:normalize(css.getPropertyValue('--panel'))}
  })
  assert.equal(colors.actual, colors.panel, 'Viewer controls must follow the native panel colour')
}

// Check hit-testing, not only visibility. Narrow docks can leave a nominally
// visible Viewer button covered by the native inspector or another action.
async function layout(page) {
  await frame(page)
  const result = await page.locator('.sv-root:visible').evaluate(root => {
    const b = root.getBoundingClientRect()
    const hidden = []
    for (const el of root.querySelectorAll('.sv-control button:enabled,.sv-context button:enabled')) {
      const r = el.getBoundingClientRect()
      if (!r.width || !r.height) continue
      const top = document.elementFromPoint(r.x+r.width/2, r.y+r.height/2)
      if (!el.contains(top) || r.x < b.x-1 || r.right > b.right+1 || r.top < b.top-1 || r.bottom > b.bottom+1)
        hidden.push([el.getAttribute('aria-label') || el.title,top?.closest('button')?.outerHTML.slice(0,120)])
    }
    return {width:Math.round(b.width),height:Math.round(b.height),hidden}
  })
  assert.ok(result.width >= 260 && result.height >= 260, JSON.stringify(result))
  assert.deepEqual(result.hidden, [], 'Viewer controls are obscured at '+JSON.stringify(page.viewportSize()))
}

async function drag(page, fraction) {
  const {x,y,width,height} = await canvas(page).boundingBox()
  const dx = Math.min(width,height)*fraction
  await page.mouse.move(x+width/2-dx,y+height/2-dx)
  await page.mouse.down()
  await page.mouse.move(x+width/2+dx,y+height/2+dx,{steps:6})
  await page.mouse.up()
}

// Make a real plan selection and check the values transferred into Lapin's
// native coordinate fields. The Z band must survive both crop and reset.
async function cropTask(page, project) {
  await layout(page)
  await canvas(page).press('b')
  await page.locator('.sv-root[data-tool="box"]').waitFor()
  await page.locator('.sv-plan-axes [data-testid="ucs-icon"]').waitFor({state:'attached'})
  await drag(page,0.27)
  await page.locator('.sv-root[data-tool="orbit"]').waitFor()
  const scope = page.locator('.ls-scope')
  await scope.locator('.dframe-group-toggle').click()
  const coordinates = () => scope.locator('.ls-coordinates input').evaluateAll(fields => fields.map(input => Number(input.value)))
  const [x0,x1,y0,y1,z0,z1] = await coordinates()
  const bounds = project.scan.bounds
  assert.ok(x0>=bounds[0] && x1<=bounds[3] && x0<x1 && y0>=bounds[1] && y1<=bounds[4] && y0<y1)
  const b = project.scan.box
  assert.deepEqual([z0,z1],[b[2],b[5]])
  assert.ok((x1-x0)*(y1-y0) < (b[3]-b[0])*(b[4]-b[1]))
  await scope.getByRole('button',{name:'恢复建议范围'}).scrollIntoViewIfNeeded()
  await capture(page,'crop')
  await scope.getByRole('button',{name:'恢复建议范围'}).click()
  const expected = [b[0],b[3],b[1],b[4],b[2],b[5]]
  await page.waitForFunction(values => {
    const fields = document.querySelectorAll('.ls-scope .ls-coordinates input')
    return values.every((value, i) => Number(fields[i]?.value) === value)
  }, expected)
  assert.deepEqual(await coordinates(),expected)
}

async function roomRun(project,store,runner) {
  const graph = makeGraph(store.data.agents)
  graph.nodes.find(n => n.type === 'detect').params.kinds = ['wall']
  graph.nodes.find(n => n.type === 'filter').params.minConfidence = 0
  graph.nodes.find(n => n.type === 'check').params.tolerance = .025
  const run = runner.submit({project:project.id,graph,prompt:'核对房间四面墙',box:[-.1,-.1,-.1,4.1,5.1,3.1]})
  const deadline = Date.now()+90000
  while (['queued','running'].includes(run.status) && Date.now()<deadline) await delay(150)
  assert.equal(run.status,'review',run.error)
  assert.equal(run.elements.filter(e => e.kind === 'wall').length,4)
  return run
}

async function pickWall(page, run) {
  const {x,y,width,height} = await canvas(page).boundingBox()
  const px = x+width/2
  const label = page.locator('.sv-tooltip')
  for (const ratio of [.14,.08,.18,.02,-.17]) {
    const py = y+height/2+ratio*Math.min(width,height)
    await page.mouse.move(px,py)
    await frame(page)
    if (!await label.isVisible()) continue
    const text = await label.innerText()
    const wall = run.elements.find(e=>text.includes(e.key))
    assert.ok(wall && wall.kind === 'wall',text)
    await page.mouse.click(px,py)
    await button(page,'独显').waitFor()
    return wall.key
  }
  assert.fail('No pickable wall in the front half of the synthetic room')
}

async function inspect(page,run) {
  await layout(page)
  const key = await pickWall(page,run)
  const chosen = page.locator('.ls-row.chosen code')
  await chosen.waitFor()
  assert.equal(await chosen.innerText(),key)
  assert.equal(await page.locator('.ls-fieldHeading h3 code').innerText(),key)
  await layout(page)
  const c = canvas(page)
  await c.evaluate(el => {
    window.viewerLeaks = []
    window.addEventListener('keydown',e => {
      if (el === e.target && !['Control','Shift','Meta','Alt'].includes(e.key)) window.viewerLeaks.push(e.key)
    })
  })
  for (const key of ['Delete','Backspace','ArrowLeft','Control+z','Control+y','w','a']) await c.press(key)
  assert.equal(await chosen.innerText(),key)
  await c.press('i')
  await button(page,'退出独显').waitFor()
  await c.press('d')
  const legend = page.locator('.sv-deviation')
  await legend.locator('.sv-range').waitFor()
  const text = await legend.innerText()
  assert.ok(text.includes(key) && text.includes('无符号') && text.includes('非全量复测'),text)
  assert.match(text,/25 mm/)
  assert.match(text,/≤ 100 mm\s+[1-9][,\d]* 点/)
  assert.ok(text.includes('范围内抽样 '+run.samples.toLocaleString('en-US')+' 点'),text)
  await layout(page)
  const {x,y,width,height} = await c.boundingBox()
  await page.mouse.move(x+width/2,y+height/2)
  await page.locator('.sv-tooltip strong').waitFor()
  assert.match(await page.locator('.sv-tooltip strong').innerText(),/距表面 [\d.]+ mm/)
  await capture(page,'deviation-'+page.viewportSize().width)
  await c.press('Escape')
  await legend.waitFor({state:'hidden'})
  await c.press('Escape')
  await button(page,'独显').waitFor()
  await c.press('r')
  await page.locator('.sv-root[data-tool="ruler"]').waitFor()
  await drag(page,.12)
  await page.getByTestId('datum-mark').waitFor()
  await c.press('Escape')
  await page.getByTestId('datum-mark').waitFor({state:'hidden'})
  assert.deepEqual(await page.evaluate(()=>window.viewerLeaks),[], 'Review actions leaked into native CAD shortcuts')
  assert.equal(await chosen.innerText(),key)
  const next = page.locator('.ls-row').filter({hasNotText:key}).first()
  const other = await next.locator('code').innerText()
  await next.click()
  await frame(page)
  assert.equal(await chosen.innerText(),other)
  await page.locator('.ls-fieldHeading [title="定位构件"]').click()
  await button(page,'水平剖切').click()
  await button(page,'剖至中部').click()
  await button(page,'关闭剖切设置').click()
  await page.locator('.sv-tags .sv-trigger').filter({hasText:'1.50 m'}).waitFor()
  for (const mode of ['模型','点云','叠加']) {
    await button(page,mode).click()
    await frame(page)
    assert.equal(await button(page,mode).getAttribute('aria-pressed'),'true')
  }
  await button(page,'显示设置').click()
  assert.equal(await button(page,'原色').count(),0,'Uncoloured XYZ samples have no original RGB channel')
  await button(page,'单色').click()
  await page.locator('.sv-display input[type=range]').first().press('End')
  await frame(page)
  assert.equal(await page.locator('.sv-display output').first().innerText(),'5.0 px')
  await capture(page,'options-'+page.viewportSize().width)
  await button(page,'关闭设置').click()
  await layout(page)

  // An inspection belongs to this draft alone. Exercise the native dialog
  // and undo the mark before testing the other window size.
  const note = '按选中构件的表面距离色标核对'
  await page.getByRole('button',{name:'标记已核对',exact:true}).click()
  await page.getByLabel('核对说明').fill(note)
  await page.getByRole('button',{name:'确认核对',exact:true}).click()
  await page.locator('.ls-confirmed').filter({hasText:note}).waitFor({state:'attached'})
  assert.equal(run.inspections?.[other]?.note,note)
  assert.equal(await chosen.innerText(),other)
  await page.locator('.ls-confirmed').scrollIntoViewIfNeeded()
  await capture(page,'inspected-'+page.viewportSize().width)
  await page.getByRole('button',{name:'撤销核对',exact:true}).click()
  await page.locator('.ls-confirmed').waitFor({state:'detached'})
  assert.equal(run.inspections?.[other],undefined)
}

test('原生 Lapin 窗口 · 范围、审查、距离色标、快捷键、浅色与石墨主题', {timeout:240000}, async () => {
  await withStudio(async ({browser,origin,project,store,runner,home}) => {
    assert.notEqual(new URL(origin).port,'5190')
    const previous = process.env.LAPIN_USER_DIR
    process.env.LAPIN_USER_DIR = join(home,'user')
    const errors = [], edits = []
    let page
    // Consecutive early hard reloads in one window trigger Lapin's real
    // interrupted-start recovery UI. Give each deep link its own browser profile.
    async function start(viewport,view,run) {
      await page?.close()
      page = await browser.newPage({viewport,locale:'zh-CN',reducedMotion:'reduce'})
      page.setDefaultTimeout(12000)
      page.on('pageerror',e=>errors.push(e.message))
      page.on('websocket',ws=>ws.on('framesent',({payload})=>{
        if (typeof payload!=='string') return
        const {method} = JSON.parse(payload)
        if (['doc.execute','doc.undo','doc.redo','project.save'].includes(method)) edits.push(method)
      }))
      await visit(page,origin,view,run)
    }
    try {
      await start(wide,'task')
      await theme(page,'graphite')
      await capture(page,'new-task')
      await cropTask(page,project)
      const run = await roomRun(project,store,runner)
      const file = join(store.runDir(run),'draft.lapin')
      const original = readFileSync(file)
      for (const viewport of [wide,narrow]) {
        await start(viewport,'task',run)
        await theme(page, viewport===wide?'paper':'graphite')
        const key = await pickWall(page,run)
        await capture(page,'task-'+viewport.width)
        await layout(page)
        await page.locator('.ls-toolbar').getByRole('button',{name:'审查 '+key,exact:true}).click()
        await page.locator('[data-scan-view="review"] .sv-canvas').waitFor()
        await page.locator('.ls-row.chosen').filter({hasText:key}).waitFor()
        await start(viewport,'review',run)
        await theme(page, viewport===wide?'graphite':'paper')
        await capture(page,'review-'+viewport.width)
        await inspect(page,run)
      }
      assert.equal(run.status,'review')
      assert.equal(project.versions.length,0)
      assert.deepEqual(readFileSync(file),original)
      assert.deepEqual(edits,[])
      assert.deepEqual(errors,[])
    } catch (e) {
      if (page && !page.isClosed()) await capture(page,'failure')
      throw e
    } finally {
      if (previous===undefined) delete process.env.LAPIN_USER_DIR
      else process.env.LAPIN_USER_DIR=previous
    }
  })
})
