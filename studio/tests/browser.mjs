import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'

function headlessExecutable() {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  if (existsSync(chromium.executablePath())) return chromium.executablePath()
  const base = process.platform === 'win32' ? process.env.LOCALAPPDATA
    : process.platform === 'darwin' ? join(homedir(), 'Library', 'Caches') : join(homedir(), '.cache')
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || (base && join(base, 'ms-playwright'))
  if (!cache || !existsSync(cache)) return
  const shells = readdirSync(cache).filter(name => /^chromium_headless_shell-\d+$/.test(name)).sort().reverse()
  for (const shell of shells) {
    const dir = join(cache, shell)
    const entry = readdirSync(dir, { recursive: true })
      .find(file => /^(?:chrome-headless-shell|headless_shell)(?:\.exe)?$/.test(basename(file)))
    if (entry) return join(dir, entry)
  }
}

export function launchBrowser() {
  return chromium.launch({
    executablePath: headlessExecutable(), headless: true, timeout: 60000,
    args: process.platform==='win32'&&process.env.LAPIN_TEST_D3D11==='1'
      ? ['--enable-gpu','--use-angle=d3d11']
      : ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
  })
}

export async function openCodex(page) {
  const right=page.locator('[data-agent-dock=right]')
  await right.getByRole('tab',{name:'助手',exact:true}).click()
  await right.getByLabel('协作方式').selectOption('ask')
}

export async function scanTool(page, tool) {
  const button = page.locator('[data-tip-tool="scanAgent.' + tool + '"]:visible').first()
  if (!await button.isVisible()) await page.locator('button[data-tab="scanAgent"]').click()
  await button.click()
}

export function makeRoom(source) {
  let seed = 202612
  const random = () => ((seed = Math.imul(1664525, seed) + 1013904223 >>> 0) / 4294967296)
  const points = []
  for (let i = 0; i < 24000; ++i) {
    const x = (4 * random()).toFixed(4), y = (5 * random()).toFixed(4), z = (3 * random()).toFixed(4)
    points.push(`0 ${y} ${z}`, `4 ${y} ${z}`, `${x} 0 ${z}`, `${x} 5 ${z}`, `${x} ${y} 0`, `${x} ${y} 3`)
  }
  writeFileSync(source, points.join('\n') + '\n')
}

export async function reservePort() {
  const temp = createServer()
  temp.listen(0, '127.0.0.1')
  await once(temp, 'listening')
  const port = temp.address().port
  await new Promise(resolve => temp.close(resolve))
  return port
}

// Call once per test process. Native paths are captured on module load, so
// set these before importing any part of the Studio server.
export async function withStudio(callback) {
  const home = mkdtempSync(join(tmpdir(), 'lapin-studio-e2e-'))
  const scans = join(home, 'scans')
  const source = join(scans, 'room.xyz')
  const env = {
    LAPIN_STUDIO_HOME: home, LAPIN_POINTCLOUD_CACHE: join(home, 'cache'), LAPIN_SCAN_DIR: scans,
    STUDIO_INFERENCE_DIR: join(home, 'no-models'), STUDIO_OPENAI_URL: '', STUDIO_OLLAMA_MODEL: '',
  }
  const previous = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]))
  Object.assign(process.env, env)
  let browser, studio, closeEditors
  try {
    mkdirSync(scans)
    makeRoom(source)
    const native = await import('../server/native.ts')
    assert.equal(native.home, home, 'Run this test in its own process before loading Studio modules')
    const { createStudio } = await import('../server/main.ts')
    closeEditors = (await import('../editor/bridge.ts')).closeEditors
    const port = await reservePort()
    studio = createStudio(port)
    const { server, store, runner } = studio
    const project = store.addSource(source)
    await store.index(project)
    assert.ok(project.scan, project.error)
    server.listen(port, '127.0.0.1')
    await once(server, 'listening')
    browser = await launchBrowser()
    async function restart() {
      await studio.prepareStop()
      const closed=once(studio.server,'close')
      studio.shutdown()
      await closed
      studio=createStudio(port)
      studio.server.listen(port,'127.0.0.1')
      await once(studio.server,'listening')
      return studio.store
    }
    return await callback({ browser, origin: 'http://127.0.0.1:' + port, home, store, runner, project, source, restart })
  } finally {
    try {
      await browser?.close()
      if (studio) {
        const { runner, server, store } = studio
        for (const run of store.data.runs) if (['queued', 'running', 'paused'].includes(run.status)) runner.action(run, 'cancel')
        for (const controller of store.indexing.values()) controller.abort()
        server.closeAllConnections()
        server.close()
        // The host belongs to this isolated scratch project, including after
        // an assertion failure with unsaved test changes.
        await closeEditors()
        for (let tries = 0; tries < 40 && (runner.control.size || store.indexing.size); tries++) await delay(50)
      }
    } finally {
      for (const [name, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
      if (dirname(resolve(home)) === resolve(tmpdir()) && /^lapin-studio-e2e-[\w-]+$/.test(basename(home)))
        rmSync(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 })
    }
  }
}
