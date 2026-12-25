// After pnpm studio:build, run node --experimental-strip-types studio/tests/codex-wall.mjs
// Exercise the real native editor and Three overlay via Vite. No model or project files required.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createServer as createVite } from '../../ui/node_modules/vite/dist/node/index.js'
import { launchBrowser } from './browser.mjs'

async function populate(page, origin) {
  await page.goto(origin + '/?view=task', { timeout: 90000 })
  await page.locator('[data-scan-view="task"]').waitFor({ timeout: 90000 })
  await page.waitForFunction(async () => {
    const { useSession } = await import('/src/engine/session.ts')
    return !!useSession.getState().doc && useSession.getState().connected
  })
  const fixture = await page.evaluate(async () => {
    const { ensureStorey, execute, useSession } = await import('/src/engine/session.ts')
    const { emptyPane, select, useUi } = await import('/src/app/store.ts')
    const { newProject } = await import('/src/engine/files.ts')
    if (useSession.getState().doc.path || useSession.getState().doc.dirty || !await newProject(undefined, true))
      throw new Error('Expected a fresh editor')
    const storeyId = await ensureStorey()
    const wall = await execute('architecture.addWall', { storeyId, x1: 0, y1: 0, x2: 6, y2: 0 })
    const neighbor = await execute('architecture.addWall', { storeyId, x1: 6, y1: 0, x2: 6, y2: 5 })
    if (!wall?.id || !neighbor?.id) throw new Error(useSession.getState().error || 'Missing synthetic walls')
    await execute('architecture.addDoor', { wallId: wall.id, x: 2, y: 0 })
    const door = [...useSession.getState().nodes.values()].find(n => n.type === 'IfcDoor')
    if (!door) throw new Error(useSession.getState().error || 'Missing synthetic door')
    useUi.setState({ ...emptyPane('3d'), tool: null })
    select(wall.id)
    return { wall: wall.id, neighbor: neighbor.id, door: door.id }
  })
  await page.getByTestId('view3d').waitFor({ timeout: 60000 })
  return fixture
}

/** Run in a fresh process. Reuse Studio binaries to leave any running dev editor untouched. */
export async function withWallProject(callback, setup=populate) {
  const home = mkdtempSync(join(tmpdir(), 'lapin-wall-e2e-'))
  const scans = join(home, 'input')
  mkdirSync(scans)
  const port = Number(process.env.STUDIO_PORT || 15192)
  const origin = 'http://127.0.0.1:' + port
  const root = resolve(import.meta.dirname, '../..')
  const env = { LAPIN_STUDIO_HOME: home, LAPIN_SCAN_DIR: scans, LAPIN_USER_DIR: join(home, 'user'),
    LAPIN_POINTCLOUD_CACHE: join(home, 'cache'), LAPIN_STUDIO_DEV: '0', VITE_LAPIN_AGENTS: '1',
    LAPIN_PRODUCT_FILE: join(root, '.artifacts/studio-engine/product.json') }
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]))
  Object.assign(process.env, env)
  let browser, app, vite, closeEditors
  try {
    assert.equal((await import('../server/native.ts')).home, home, 'Use a fresh test process')
    const { createStudio } = await import('../server/main.ts')
    closeEditors = (await import('../editor/bridge.ts')).closeEditors
    const nonce = randomBytes(24).toString('base64')
    vite = await createVite({ root: join(root, 'ui'), html: { cspNonce: nonce },
      server: { middlewareMode: true, hmr: false, cors: false, watch: null } })
    app = createStudio(port, undefined, { ready: true, nonce,
      serve(req, res) { vite.middlewares(req, res, () => res.writeHead(404).end()) },
    })
    app.server.listen(port, '127.0.0.1')
    await once(app.server, 'listening')
    browser = await launchBrowser()
    const page = await browser.newPage({ viewport: { width: 1540, height: 950 } })
    const errors = [], rpc = []
    page.on('pageerror', e => { errors.push(e.message); console.error(e.message) })
    page.on('websocket', ws => ws.on('framesent', frame => {
      if (!ws.url().endsWith('/ws') || typeof frame.payload !== 'string') return
      rpc.push(JSON.parse(frame.payload))
    }))
    const data = await setup(page, origin)
    const result = await callback({ page, origin, rpc, ...data })
    assert.deepEqual(errors, [])
    return result
  } finally {
    await browser?.close()
    app?.server.closeAllConnections()
    app?.server.close()
    await closeEditors?.(true)
    await vite?.close()
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    if (dirname(resolve(home)) === resolve(tmpdir()) && /^lapin-wall-e2e-[\w-]+$/.test(basename(home)))
      rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 })
  }
}

async function testWall({ page, rpc, wall, neighbor, door }) {
  const start = rpc.length
  const read = () => page.evaluate(async ({ wall, neighbor }) => {
    const { useSession } = await import('/src/engine/session.ts')
    const { captureWall } = await import('/src/modules/scan/codexWall.ts')
    const s = useSession.getState()
    return { context: captureWall(), first: s.nodes.get(wall).props, second: s.nodes.get(neighbor).props }
  }, { wall, neighbor })
  const prior = await read()
  assert.equal(prior.context?.id, wall)
  assert.deepEqual(prior.context.joined, [neighbor])
  assert.deepEqual(prior.context.hosted, [door])
  const review = await page.evaluate(async () => {
    const { captureWall, previewWallMove, applyWallMove } = await import('/src/modules/scan/codexWall.ts')
    const before = captureWall()
    window.applyTrial = () => applyWallMove(before, 0, -100)
    return previewWallMove(before, 0, -100)
  })
  const ghost = page.locator('[data-codex-wall-ghost="' + wall + '"]')
  await ghost.waitFor({ state: 'attached' })
  assert.deepEqual(await read(), prior)
  assert.ok(rpc.slice(start).some(r => r.method === 'doc.preview' && r.params.impact))
  assert.ok(!rpc.slice(start).some(r => r.method === 'doc.execute'))
  const report = await page.evaluate(() => window.applyTrial())
  await ghost.waitFor({ state: 'detached' })
  const after = await read()
  for (const end of ['start', 'end']) {
    assert.equal(after.first[end][0], prior.first[end][0])
    assert.ok(Math.abs(after.first[end][1] - prior.first[end][1] + .1) < 1e-6)
  }
  assert.deepEqual(after.second.start, after.first.end)
  assert.deepEqual(after.second.end, prior.second.end)
  assert.deepEqual(after.context.joined, [neighbor])
  assert.deepEqual(after.context.hosted, [door])
  assert.match(report, /门窗宿主保留 1\/1/)
  assert.deepEqual(rpc.slice(start).filter(r => r.method === 'doc.execute').map(r => r.params.command), ['architecture.updateWall'])
  await page.evaluate(async () => { await (await import('/src/engine/session.ts')).undo() })
  const restored = await read()
  assert.deepEqual([restored.first, restored.second], [prior.first, prior.second])
  assert.deepEqual(restored.context.hosted, [door])
  assert.ok(!rpc.some(r => r.method === 'project.save'))
  console.log('PASS · ' + review + ' ' + report + ' 一次撤销已还原两面墙及宿主关系。')
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await withWallProject(testWall)
