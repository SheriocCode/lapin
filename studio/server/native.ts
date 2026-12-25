import { spawn } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { existsSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { Problem } from './policy.ts'

export const root = resolve(import.meta.dirname, '../..')
export const home = resolve(process.env.LAPIN_STUDIO_HOME || join(root, '.artifacts/studio'))
export const dataDir = resolve(process.env.LAPIN_SCAN_DIR || join(root, '../zj_test_data'))
export const cloudCache = resolve(process.env.LAPIN_POINTCLOUD_CACHE || join(home,'cache'))
const bundled = join(root, '../tools/dotnet')
const dotnet = join(bundled, process.platform === 'win32' ? 'dotnet.exe' : 'dotnet')
const worker = resolve(process.env.LAPIN_STUDIO_WORKER || join(root,'studio/worker/bin/Release/net10.0/Studio.Worker.dll'))

type Pending = {
  resolve: (result: unknown) => void
  reject: (e: Error) => void
  notify: (progress: number, message: string) => void
}
export class Native {
  process: ChildProcessWithoutNullStreams
  pending?: Pending
  lastError = ''
  closed = false
  constructor(signal: AbortSignal) {
    if (!existsSync(worker)) throw new Problem('未找到建模引擎，请运行 pnpm studio:build',503)
    const env = { ...process.env, LAPIN_POINTCLOUD_CACHE: cloudCache }
    // The worker receives no provider keys. Its only inputs are local files and typed operations.
    for (const key of Object.keys(env)) if (/token|credential|api.?key|secret|password/i.test(key)) Reflect.deleteProperty(env,key)
    if (existsSync(dotnet)) Object.assign(env, { DOTNET_ROOT: bundled })
    const child = this.process = spawn(existsSync(dotnet) ? dotnet : 'dotnet',[worker],
      { cwd:root, env, windowsHide:true, stdio:'pipe' })
    const stop = () => this.close()
    const fail = (e: Error) => {
      this.closed = true
      this.pending?.reject(e)
      this.pending = undefined
      signal.removeEventListener('abort',stop)
    }
    child.on('error',fail)
    child.stdin.on('error',fail)
    child.on('close',code => fail(new Error('建模进程已退出 (' + code + ') ' + this.lastError.slice(-500))))
    child.stderr.setEncoding('utf8').on('data', s => { this.lastError = (this.lastError + s).slice(-2000) })
    createInterface({input:child.stdout}).on('line',line => {
      const p = this.pending
      if (!p) return
      try {
        const data = JSON.parse(line)
        if (typeof data.progress === 'number') { p.notify(data.progress, data.message || ''); return }
        if (data.ok === true) p.resolve(data.result)
        else if (data.ok === false) p.reject(new Error(String(data.error)))
        else throw Error('未知的引擎响应')
      } catch (e) {
        p.reject(new Error('建模引擎响应无效 · ' + (e as Error).message))
      }
      this.pending = undefined
    })
    if (signal.aborted) stop()
    else signal.addEventListener('abort',stop,{once:true})
  }
  call<T>(input: Record<string,unknown>, notify: Pending['notify'] = () => {}) {
    return new Promise<T>((resolve,reject) => {
      if (this.closed || this.pending) return reject(new Error('引擎会话不再可用'))
      const timeout = setTimeout(() => {
        reject(new Error('建模步骤超过 20 分钟，已释放该引擎'))
        this.close()
      },20*60*1000)
      this.pending = { resolve: x => {clearTimeout(timeout); resolve(x as T)},
        reject: e => {clearTimeout(timeout); reject(e)}, notify }
      this.process.stdin.write(JSON.stringify(input) + '\n')
    })
  }
  close() {
    if (this.closed) return
    this.closed = true
    this.pending?.reject(new Error('建模任务已取消'))
    this.pending = undefined
    this.process.stdin.end()
    if (this.process.exitCode === null) this.process.kill()
  }
}
