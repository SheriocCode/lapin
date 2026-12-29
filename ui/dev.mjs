// Serve React and the Studio API from one loopback origin, with one native editor.
import { randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { once } from 'node:events'
import { join, resolve } from 'node:path'
import { createServer as createVite } from 'vite'

const root = resolve(import.meta.dirname, '..')
const port = Number(process.env.STUDIO_PORT || 5190)
// An editor holds its DLLs on Windows. A second dev server must never rebuild
// the first one's module directory, even if both use the same checkout.
const slot = port === 5190 ? '' : String(port)
process.env.LAPIN_STUDIO_DEV = '1'
process.env.LAPIN_DEV_SLOT = slot
process.env.LAPIN_STUDIO_WORKER ??= join(root, 'studio/worker/bin/StudioDev' + slot, 'net10.0/Studio.Worker.dll')
const { createStudio } = await import('../studio/server/main.ts')
const { closeEditors, engineAddress } = await import('../studio/editor/bridge.ts')

const host = '127.0.0.1'
const origin = 'http://' + host + ':' + port
const nonce = randomBytes(24).toString('base64')
let vite

export async function startDev(projectStore) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('Invalid STUDIO_PORT')
  process.env.VITE_LAPIN_AGENTS = '1'
  process.env.LAPIN_PRODUCT_FILE = join(root, '.artifacts/dev-engine' + slot, 'product.json')
  const ui = {
    ready: false,
    nonce,
    serve(req, res) {
      vite.middlewares(req, res, () => res.writeHead(404).end())
    },
    async close() { await vite?.close() },
  }
  const app = createStudio(port, projectStore, ui)
  const { server, store } = app
  // Claim the port before starting a build or writing to the project store.
  // Do not accept commands until the editor and Vite are both ready.
  server.listen(port, host)
  try {
    await once(server, 'listening')
    console.log('Checking the Lapin engine and Scan2BIM worker…')
    const build = spawnSync(process.execPath, ['studio/build.mjs', 'engine', 'worker'], {
      cwd: root, stdio: 'inherit', windowsHide: true,
    })
    if (build.status !== 0) throw build.error || Error('Native build failed.')
    vite = await createVite({
      root: import.meta.dirname,
      html: { cspNonce: nonce },
      server: {
        host, port, middlewareMode: true, cors: false,
        hmr: { server, clientPort: port },
        open: false,
      },
    })
    const editor = await engineAddress()
    store.discover()
    const project = store.data.projects.find(p => p.available)
    if (project) void store.index(project)
    ui.ready = true
    console.log('Lapin · Vite HMR + Scan2BIM  ' + origin + '/?view=task')
    console.log('Native editor  ' + editor.url + '   ·   Ctrl+C to stop')
    let stopping = false
    const stop = async () => {
      if (stopping) return
      stopping = true
      try {
        await app.prepareStop()
        app.shutdown()
      } catch (error) {
        console.error(error.message)
        stopping = false
      }
    }
    process.on('SIGINT', stop)
    process.on('SIGTERM', stop)
  } catch (error) {
    if (server.listening) app.shutdown()
    await closeEditors().catch(() => {})
    throw error
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) startDev().catch(error => {
  console.error(error.code === 'EADDRINUSE'
    ? origin + ' is already in use. Stop Lapin with pnpm studio:stop before switching modes.'
    : error)
  process.exitCode = 1
})
