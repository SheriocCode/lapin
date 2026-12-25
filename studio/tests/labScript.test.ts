import assert from 'node:assert/strict'
import test from 'node:test'
import { runScript } from '../server/labScript.ts'

const run = (code: string) => runScript(code, {}, new Float32Array(3), new AbortController().signal)

test('A script gets its own XYZ view and may compute statistics over 700,000 synthetic points', async () => {
  const xyz = new Float32Array(2100002)
  xyz[0] = -998
  xyz[1] = 3
  xyz[2100000] = 7
  xyz[2100001] = -999
  const input = { threshold: 1 }
  const stats = await runScript(`
    let n = 0, sum = 0
    for (let i=0; i<points.length; i++) {
      if (points[i] > input.threshold) { n++; sum += points[i] }
    }
    input.threshold = 0
    points[0] = -2
    return {n, sum, length: points.length, bytes: points.buffer.byteLength}
  `, input, xyz.subarray(1, xyz.length - 1), new AbortController().signal)
  assert.deepEqual(stats, {n: 2, sum: 10, length: 2100000, bytes: 8400000})
  assert.equal(input.threshold, 1)
  assert.equal(xyz[1], 3)
})

test('QuickJS has no Node, worker or network capabilities and starts fresh each time', async () => {
  const names = ['require', 'process', 'fetch', 'WebSocket', 'WebAssembly', 'parentPort', 'postMessage', 'console', 'testMarker']
  const probe = 'return ' + JSON.stringify(names) + '.map(k => typeof globalThis[k])'
  assert.deepEqual(await run('globalThis.testMarker=1; ' + probe), [...names.slice(1).map(()=>'undefined'), 'number'])
  assert.deepEqual(await run(probe), names.map(()=>'undefined'))
})

test('Errors identify guest line numbers without returning user data, host paths or stacks', async () => {
  await assert.rejects(run('const a = 1;\nreturn badRef'), {message: '脚本 ReferenceError，第 2 行。'})
  await assert.rejects(run('const a = ;'), {message: '脚本 SyntaxError，第 1 行。'})
  await assert.rejects(run('throw new Error("PRIVATE")'), {message: '脚本 Error，第 1 行。'})
  await assert.rejects(run('return new Float32Array(1e9)'), /RangeError|内存/)
  await assert.rejects(run('return {p: NaN}'), /TypeError/)
  await assert.rejects(run('return Promise.resolve(2)'), /同步/)
})

test('Input and output limits apply to bytes and reject malformed samples', async () => {
  const signal = new AbortController().signal
  await assert.rejects(run(''), /脚本/)
  await assert.rejects(run('x'.repeat(65537)), /64 KiB/)
  await assert.rejects(runScript('return {}', {}, new Float32Array(4), signal), /XYZ/)
  await assert.rejects(runScript('return {}', {}, new Float32Array(2100003), signal), /70 万/)
  await assert.rejects(runScript('return {}', {x:'x'.repeat(2097152)}, new Float32Array(3), signal), /2 MiB/)
  await assert.rejects(run('return ["墙".repeat(22000)]'), /64 KiB/)
})

test('Cancellation and wall time both stop a runaway guest and allow another trial', {timeout:30000}, async () => {
  const controller = new AbortController()
  const task = runScript('for (;;) {}', {}, new Float32Array(3), controller.signal)
  setTimeout(() => controller.abort(), 200)
  await assert.rejects(task, /取消/)
  await assert.rejects(runScript('return {}', {}, new Float32Array(3), controller.signal), {name: 'AbortError'})
  await assert.rejects(run('for (;;) {}'), /超时/)
  assert.deepEqual(await run('return [1]'), [1])
})
