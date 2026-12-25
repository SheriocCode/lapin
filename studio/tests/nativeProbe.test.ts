// node --experimental-strip-types --test studio/tests/nativeProbe.test.ts
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'

const root = resolve(import.meta.dirname, '../..')
const worker = resolve(process.env.LAPIN_TEST_PROBE_DLL || join(root, 'studio/worker/bin/Release/net10.0/Studio.Worker.dll'))
const sdk = join(root, '../tools/dotnet')
const exe = join(sdk, process.platform === 'win32' ? 'dotnet.exe' : 'dotnet')
type Action = Record<string, unknown>
type Response = { ok: boolean, error?: string, result: Record<string, unknown> }
type Observation = {
  key: string, kind: string, points: number, box: number[], summary: string,
  metrics: Record<string, number | boolean | string>,
  profile: { axis: string, start: number, step: number, counts: number[] },
  options: { label: string, reason: string, strength: number, edits: Record<string, Record<string, number>> }[]
}

function request(work: string, ops: Action[], cache = join(work, 'cache')) {
  const env = { ...process.env, LAPIN_POINTCLOUD_CACHE: cache, ...(existsSync(exe) ? { DOTNET_ROOT: sdk } : {}) }
  for (const key of Object.keys(env)) if (/token|credential|api.?key|secret|password/i.test(key)) Reflect.deleteProperty(env, key)
  const child = spawnSync(existsSync(exe) ? exe : 'dotnet', [worker], {
    cwd: work, env, encoding: 'utf8', timeout: 180000, maxBuffer: 16 * 1024 * 1024, windowsHide: true,
    input: ops.map(o => JSON.stringify(o)).join('\n') + '\n',
  })
  assert.equal(child.status, 0, child.stderr || child.error?.message)
  const rows: Response[] = child.stdout.trim().split(/\r?\n/).map(l => JSON.parse(l)).filter(r => 'ok' in r)
  assert.equal(rows.length, ops.length, child.stderr)
  return rows
}

function success(r: Response) {
  assert.equal(r.ok, true, r.error)
  return r.result
}

function observations(r: Response): Observation[] {
  const list = success(r).observations as Observation[]
  for (const item of list) {
    assert.ok(item.summary && item.points > 0)
    assert.ok(item.box.length === 6 && item.box.every(Number.isFinite))
    assert.ok(item.profile.counts.length <= 80 && item.profile.counts.length > 0)
    assert.ok(Number.isFinite(item.profile.start) && item.profile.step > 0)
    assert.ok(item.profile.counts.every(x => x >= 0 && Number.isSafeInteger(x)))
    assert.ok(item.profile.counts.reduce((a, b) => a + b, 0) <= item.points)
    for (const choice of item.options) {
      assert.ok(choice.label && choice.reason && choice.strength >= 0 && choice.strength <= 1)
      for (const patch of Object.values(choice.edits)) {
        assert.ok(Object.values(patch).every(Number.isFinite))
        assert.ok(Object.keys(patch).every(k => ['shift', 'thickness', 'base', 'top', 'frameDepth', 'frameOffset'].includes(k)))
      }
    }
  }
  return list
}

test('native probe follows the live shifted wall, uses full scan points without preview files, and leaves the input draft unchanged', t => {
  const work = mkdtempSync(join(tmpdir(), 'lapin-probe-'))
  t.after(() => rmSync(work, { recursive: true, force: true, maxRetries: 3 }))
  const source = join(work, 'room.xyz')
  let seed = 202612
  const random = () => ((seed = Math.imul(1664525, seed) + 1013904223 >>> 0) / 4294967296)
  const rows = []
  for (let i = 0; i < 24000; i++) {
    const x = (random() * 4).toFixed(4), y = (random() * 5).toFixed(4), z = (random() * 3).toFixed(4)
    rows.push(`0 ${y} ${z}`, `4 ${y} ${z}`, `${x} 0 ${z}`, `${x} 5 ${z}`, `${x} ${y} 0`, `${x} ${y} 3`)
  }
  writeFileSync(source, rows.join('\n') + '\n')
  const open = { op: 'open', source, dir: work, sample: false }
  const probe = { op: 'probe', keys: ['W001'], tolerance: .03 }
  const check = { op: 'check', tolerance: .03 }
  const first = request(work, [
    open, probe, { op: 'detect', box: [-.1, -.1, -.1, 4.1, 5.1, 3.1], kinds: ['wall'], density: .035 },
    { op: 'build', keys: ['W001'], thickness: .2 }, probe, check, probe, { op: 'save' },
    { ...probe, keys: ['bad'] }, { ...probe, tolerance: 0 },
  ])
  assert.equal(first[1].ok, false)
  assert.equal(first[8].ok, false)
  assert.equal(first[9].ok, false)
  for (const n of [0, 2, 3, 4, 5, 6, 7]) success(first[n])
  const [initial] = observations(first[4])
  assert.deepEqual(observations(first[6]), [initial])
  assert.ok(initial.points >= 23000)
  assert.equal(initial.metrics.pairedFaces, false)
  assert.equal(initial.options.length, 0)
  assert.equal(existsSync(join(work, 'cloud.bin')), false)
  assert.equal(existsSync(join(work, 'region.bin')), false)
  const draft = join(work, 'draft.lapin')
  const before = readFileSync(draft)
  const dir = join(work, 'trial')
  mkdirSync(dir)
  const [wall] = first[3].result.elements as { id: string }[]
  const editable = { ...open, editable: draft, dir, priorKeys: { [wall.id]: 'W001' } }
  const reopened = request(work, [editable, probe])
  success(reopened[0])
  assert.deepEqual(observations(reopened[1]), [initial])

  const trial = { ...editable, refine: true }
  const move = { op: 'repair', edits: { W001: { shift: .045 } } }
  const shifted = request(work, [trial, move, probe, check])
  shifted.forEach(success)
  const [found] = observations(shifted[2])
  const option = found.options.find(o => Math.abs(o.edits.W001?.shift + .045) < .003)
  assert.ok(option, JSON.stringify(found))
  const restored = request(work, [trial, move, { op: 'repair', edits: option.edits }, probe, check])
  restored.forEach(success)
  const [fixed] = observations(restored[3])
  assert.ok(Math.abs(Number(fixed.metrics.shift)) < .003)
  const p95 = (r: Response) => (r.result.elements as { deviation: { p95: number } }[])[0].deviation.p95
  assert.ok(p95(restored[4]) < p95(shifted[3]))
  const clipped = request(work, [trial, { op: 'repair', edits: { W001: { top: 2.6 } } }, probe])
  clipped.forEach(success)
  const [short] = observations(clipped[2])
  assert.ok(short.options.some(o => Math.abs(o.edits.W001.top - 3) < .01))
  assert.deepEqual(readFileSync(draft), before)
})
