import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { createServer } from 'node:net'
import { basename, dirname, extname, isAbsolute, join, relative, sep } from 'node:path'
import { cloudCache, home, root, bundled, dotnet, packaged } from '../server/native.ts'
import { Problem } from '../server/policy.ts'
import { digestFile } from '../server/store.ts'

// Resolve the matching set as a unit. Never combine the modules from one engine with the other's host.
export function deployment() {
  if(packaged){
    const host=join(root,'engine/host/Lapin.Host.dll'), product=join(root,'engine/product.json'), modules=join(root,'engine/modules')
    if([host,product,...['architecture','structure','scan'].map(m=>join(modules,m,'module.json'))].every(f=>existsSync(f)))return {host,product,modules}
    return
  }
  const slot=process.env.LAPIN_DEV_SLOT || ''
  if(!/^\d{0,5}$/.test(slot))return
  for (const config of process.env.LAPIN_STUDIO_DEV==='1'?['StudioDev'+slot]:['Studio', 'Release']) {
    const host = join(root, 'engine/src/Host/Lapin.Host/bin', config, 'net10.0/Lapin.Host.dll')
    const build = join(root, config==='StudioDev'+slot?'.artifacts/dev-engine'+slot:'.artifacts/studio-engine')
    const product = config==='Release'?join(root,'.artifacts/product.json'):join(build,'product.json')
    const modules = config==='Release'?join(root,'engine/artifacts/modules'):join(build,'modules')
    if ([host, product, ...['architecture', 'structure', 'scan'].map(m => join(modules, m, 'module.json'))]
      .every(f => existsSync(f))) return { host, product, modules }
  }
}
type Active = {url:string; windowToken?:string; process:ChildProcess}
let session: Promise<Active> | undefined

export function editorAvailable() { return !!deployment() }

// The reviewer edits an independent working copy, never the original draft.
export function getWorkingFile(dir:string, create=false) {
  const file=join(dir,'working.lapin')
  if(create && !existsSync(file)) copyFileSync(join(dir,'draft.lapin'),file,constants.COPYFILE_EXCL)
  const stat=lstatSync(file,{throwIfNoEntry:false})
  if (stat && (!stat.isFile() || stat.nlink!==1)) throw new Problem('工作副本必须为独立本地文件。',409)
  return stat?file:undefined
}

// Request a separate dynamic loopback port. Never attach to an instance found by probing.
function reservePort() {
  const server = createServer()
  return new Promise<number>((resolve, reject) => {
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => {
        if (!address || typeof address === 'string') reject(new Error('无法分配编辑器端口。'))
        else resolve(address.port)
      })
    })
  })
}

async function rpc<T>(url: string, method: 'doc.nodes', params: Record<string,string> = {}) {
  const ws = new WebSocket(url)
  ws.binaryType = 'arraybuffer'
  let timer: NodeJS.Timeout | undefined
  try {
    return await new Promise<T>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Lapin 编辑器响应超时。')), 90000)
      ws.onopen = () => ws.send(JSON.stringify({ id: 1, method, params }))
      ws.onerror = () => reject(new Error('无法连接Lapin 建模进程。'))
      ws.onclose = () => reject(new Error('Lapin 建模进程已断开。'))
      ws.onmessage = ({ data }) => {
        try {
          const b = Buffer.from(data)
          const msg = JSON.parse(b.toString('latin1', 0, 4) === 'LPF1'
            ? b.toString('utf8', 8, 8 + b.readUInt32LE(4)) : b.toString('utf8'))
          if (msg.event || msg.id !== 1) return
          if (msg.error) reject(new Error(msg.error))
          else resolve(msg.result)
        } catch (error) { reject(error) }
      }
    })
  } finally {
    clearTimeout(timer)
    ws.close()
  }
}

function waitForPort(child: ChildProcess, port: number) {
  let output = '', last = ''
  child.stderr?.setEncoding('utf8').on('data', s => { last = (last + s).slice(-500) })
  return new Promise<string | undefined>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Lapin 建模进程启动超时。')), 90000)
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('exit', code => { clearTimeout(timer); reject(new Error('Lapin 建模进程退出 (' + code + ') ' + last)) })
    child.stdout?.setEncoding('utf8').on('data', s => {
      output = (output + s).slice(-8192)
      const match = output.match(/LAPIN_HOST_READY\s*\{"port":(\d+)(?:,"window":"([0-9a-f]{64})")?\}/)
      if (!match) return
      clearTimeout(timer)
      if (Number(match[1]) !== port) reject(new Error('Lapin 建模端口不匹配。'))
      else resolve(match[2])
    })
  })
}

async function start():Promise<Active> {
  const install=deployment()
  if(!install) throw new Problem('缺少 Lapin.Host 或模块。请运行 pnpm studio:build。',503)
  const {host, product, modules}=install
  const userDir=process.env.LAPIN_USER_DIR || join(home,'user')
  mkdirSync(userDir, { recursive: true })
  const env: NodeJS.ProcessEnv = { ...process.env, LAPIN_POINTCLOUD_CACHE: cloudCache,
    DOTNET_CLI_TELEMETRY_OPTOUT: '1', ...(existsSync(dotnet) ? { DOTNET_ROOT: bundled } : {}) }
  for (const key of Object.keys(env)) if (/token|credential|api.?key|secret|password/i.test(key)) delete env[key]
  const port = await reservePort()
  const url = 'ws://127.0.0.1:' + port + '/ws'
  const child = spawn(packaged || existsSync(dotnet) ? dotnet : 'dotnet', [
    host, '--product', product, '--modules-dir', modules, '--user-dir', userDir,
    '--port', String(port), '--parent-pid', String(process.pid),
  ], { cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  const owner = session
  child.once('exit', () => { if(session===owner) session=undefined })
  try {
    const windowToken = await waitForPort(child, port)
    const health = await fetch('http://127.0.0.1:' + port + '/health', {
      headers: { Origin: 'http://127.0.0.1:5190' }, redirect: 'error', signal: AbortSignal.timeout(10000),
    })
    const hello = await health.json()
    if (!health.ok || hello.engine !== 'lapin' || hello.pid !== child.pid || hello.port !== port)
      throw new Error('未能核实独立建模进程的身份。')
    return { url, windowToken, process: child }
  } catch (error) {
    if (child.exitCode == null) child.kill()
    throw error
  }
}


function ensureSession() {
  if(!session) {
    const current=start()
    session=current
    current.catch(()=>{if(session===current)session=undefined})
  }
  return session
}

export async function engineAddress() {
  const {url}=await ensureSession()
  return {url}
}

// Only the desktop shell's private startup pipe receives the window capability.
// HTTP clients and Astra keep the ordinary program address.
export async function desktopWindowAddress() {
  const {url,windowToken}=await ensureSession()
  return {url:windowToken ? url+'?window='+windowToken : url}
}

// Use only the document already open in this host. No path comes from the
// review request and looking up the document must never launch a new editor.
export async function savedProjectSnapshot(workspace = home): Promise<{path:string; digest:string; file:string}> {
  const current = session
  if (!current) throw new Problem('请先在 Lapin 中打开已保存的工程。', 409)
  try {
    const { url } = await current
    const { state } = await rpc<{state:{path:string|null; dirty:boolean}}>(url, 'doc.nodes')
    if (session !== current || !state) throw new Problem('当前工程已切换，请重试。', 409)
    if (state.dirty !== false) throw new Problem('当前工程有未保存的改动，请先保存再复测。', 409)
    const source = state.path
    if (typeof source !== 'string' || !isAbsolute(source) || extname(source).toLowerCase() !== '.lapin'
        || (process.platform === 'win32' && !/^[a-z]:[\\/][^:]*$/i.test(source)))
      throw new Problem('请先将当前工程保存为本机 .lapin 文件。', 409)
    const stat = lstatSync(source, {throwIfNoEntry:false})
    if (!stat?.isFile() || stat.nlink !== 1 || !stat.size)
      throw new Problem('工程文件不存在或不是独立本地文件，请另存后重试。', 409)
    const path = realpathSync.native(source)
    for (const name of [source, path]) {
      if (basename(name).toLowerCase() === 'working.lapin')
        throw new Problem('当前为工作副本，请使用「保存并复测」。', 409)
      const projects = join(realpathSync.native(workspace), 'projects')
      const [project, collection] = relative(projects, dirname(name)).split(sep)
      if (project !== '..' && /^(runs|versions)$/i.test(collection))
        throw new Problem('任务文件和正式版本请通过审查页创建工作副本。', 409)
    }
    const digest = digestFile(path)
    const after = lstatSync(path)
    if (after.dev !== stat.dev || after.ino !== stat.ino || after.size !== stat.size || after.ctimeMs !== stat.ctimeMs)
      throw new Problem('读取期间工程文件已变化，请保存后重试。', 409)
    return {path, digest, file:basename(path)}
  } catch (error) {
    if (error instanceof Problem) throw error
    throw new Problem('无法读取当前工程，请确认文件可用并重新打开。', 409)
  }
}

// A review is bound to the saved copy currently visible in this native host.
export async function verifyOpenWorkingCopy(file:string):Promise<void> {
  const current=session
  if(!current)throw new Problem('请先在 Lapin 中打开待审工作副本。',409)
  try {
    const {url}=await current
    const {state}=await rpc<{state:{path?:string;dirty:boolean}}>(url,'doc.nodes')
    if(session!==current||!state?.path||realpathSync.native(state.path)!==realpathSync.native(file))
      throw new Problem('当前工程已切换，请重新打开待审副本。',409)
    if(state.dirty!==false)throw new Problem('工作副本有未保存的编辑，请先保存。',409)
  } catch(e) {
    if(e instanceof Problem)throw e
    throw new Problem('无法核对当前工作副本，请重新打开。',409)
  }
}

// Explicit service shutdown discards unsaved in-memory changes. Saving and
// reviewing a working copy still require the checks above.
export async function closeEditors() {
  const current=session
  if(!current)return
  const active=await current
  if(session===current)session=undefined
  active.process.kill()
}

export async function activeEditorUrl(){
  const owner=session
  if(!owner)throw new Problem('请先打开工作模型。',409)
  const {url}=await owner
  if(session!==owner)throw new Problem('工程已经关闭。',409)
  return url
}
