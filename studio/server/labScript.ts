import { Worker } from 'node:worker_threads'
import { insist, Problem, record } from './policy.ts'

const KiB = 1024
const timeout = 10_000

// Results belong to the local experiment. A caller must separately decide which
// aggregates are safe to disclose to its model. Never forward arbitrary JSON.
export async function runScript(code: string, input: Record<string, unknown>, points: Float32Array,
  signal: AbortSignal): Promise<unknown> {
  signal.throwIfAborted()
  insist(typeof code === 'string' && code.trim() && Buffer.byteLength(code) <= 64 * KiB, '脚本须非空且不超过 64 KiB。')
  insist(points instanceof Float32Array && points.length % 3 === 0 && points.length <= 700000 * 3,
    '需要按 XYZ 排列的点云样本，最多 70 万点。')
  insist(record(input), '请提供实验元数据。')
  const metadata = JSON.stringify(input)
  insist(Buffer.byteLength(metadata) <= 2 * KiB * KiB, '实验元数据超过 2 MiB。')
  // Copy the exact view, not the backing store. The original stays with Lapin
  // for subsequent trials, even on cancellation or guest memory exhaustion.
  const data = points.slice().buffer
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./labWorker.mjs', import.meta.url), {
      workerData: { code, metadata, data, timeout, maxBytes: 64 * KiB },
      env: {}, execArgv: [], transferList: [data], stdout: true, stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16 },
    })
    worker.stdout.resume()
    worker.stderr.resume()
    let closed = false
    const finish = (error?: Error, value?: unknown) => {
      if (closed) return
      closed = true
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      void worker.terminate()
      if (error) reject(error)
      else resolve(value)
    }
    const cancel = () => finish(new Problem('脚本实验已取消。', 409))
    // Also covers interpreter startup, compilation and long native operations.
    const timer = setTimeout(() => finish(new Problem('脚本超时，请减少计算量。')), timeout + 1500)
    signal.addEventListener('abort', cancel, { once: true })
    worker.once('error', () => finish(new Problem('脚本进程失败，请检查运行环境或减少内存。')))
    worker.once('exit', () => finish(new Problem('脚本进程提前退出。')))
    worker.once('message', ({ error, json }) => {
      if (error) return finish(new Problem(error))
      try {
        const value = JSON.parse(json)
        insist(record(value) || Array.isArray(value), '请用 return 返回一个对象或数组。')
        finish(undefined, value)
      } catch {
        finish(new Problem('请用 return 返回一个 JSON 对象或数组。'))
      }
    })
  })
}
