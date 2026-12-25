import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import test from 'node:test'

const root = resolve(import.meta.dirname, '../..')
const worker = resolve(process.env.LAPIN_STUDIO_WORKER || join(root, 'studio/worker/bin/Release/net10.0/Studio.Worker.dll'))
const sdk = join(root, '../tools/dotnet')
const executable = join(sdk, process.platform === 'win32' ? 'dotnet.exe' : 'dotnet')

type MeshItem = { key: string; previous: boolean; id: string; positions: number[]; indices: number[]; edges: number[] }
type Options = { source: string; work: string; n: number; box: number[]; keys: string[]; kinds: string[]; cacheDir: string }
type Item = { key: string; id: string; existingId?: string; hostKey?: string; thickness: number; deviation: { points: number }
  weakOpening?: boolean; warnings: string[]; evidence: Record<string, number | string | boolean | string[]> }

function temporaryFolder() {
  const scratch = join(root, '.artifacts/worker-test')
  mkdirSync(scratch, { recursive: true })
  return mkdtempSync(join(scratch, 'regression-'))
}

// One process per task. The only shared data are the point-cloud index and a read-only baseline.
function request({ work, cacheDir }: Options, operations: Record<string, unknown>[]) {
  const env = { ...process.env, ...(existsSync(executable) ? { DOTNET_ROOT: sdk } : {}), LAPIN_POINTCLOUD_CACHE: cacheDir }
  for (const key of Object.keys(env)) if (/token|credential|api.?key|secret|password/i.test(key)) Reflect.deleteProperty(env, key)
  const child = spawnSync(existsSync(executable) ? executable : 'dotnet', [worker], {
    env, cwd: work, encoding: 'utf8', timeout: 180000, maxBuffer: 8 * 1024 * 1024, windowsHide: true,
    input: operations.map(o => JSON.stringify(o)).join('\n') + '\n',
  })
  assert.equal(child.status, 0, child.stderr || child.error?.message)
  const lines = child.stdout.trim().split(/\r?\n/).map(s => JSON.parse(s))
  const messages = lines.filter(m => 'ok' in m)
  assert.ok(lines.some(m => typeof m.progress === 'number'))
  assert.equal(messages.length, operations.length)
  for (const m of messages) assert.equal(m.ok, true, m.error || child.stderr)
  return messages.map(m => m.result)
}

function run(options: Options, base?: string) {
  const { source, work, n, box, keys, kinds } = options
  const dir = join(work, base ? 'next' : 'draft')
  mkdirSync(dir)
  const [opened, sample, detected, built, check, saved] = request(options, [
    { op: 'open', dir, source, base, sample: !base }, { op: 'sample', box },
    { op: 'detect', box, density: 0.035, kinds, manhattan: false },
    { op: 'build', keys, thickness: 0.2, overrides: { W001: { thickness: 0.211 } } },
    { op: 'check', tolerance: 0.03 }, { op: 'save' },
  ])
  assert.equal(opened.points, n)
  if (base) assert.equal(opened.samples, 0)
  else assert.equal(statSync(join(dir, 'cloud.bin')).size, Math.min(n, 1_000_000) * 16)
  assert.ok(sample.points > 0 && sample.points <= n)
  assert.equal(statSync(join(dir, 'region.bin')).size, Math.min(sample.points, 700_000) * 16)
  assert.ok(detected.planes > 0 && detected.points > 0)
  for (const key of keys) assert.ok(detected.candidates.some((c: Item) => c.key === key))
  assert.equal(saved.verified, true)
  assert.equal(saved.elements, keys.length)
  assert.equal(saved.schema, 'IFC4')
  assert.equal(check.tolerance, 0.03)
  const mesh: MeshItem[] = JSON.parse(readFileSync(join(dir, 'mesh.json'), 'utf8')).elements
  const ifc = readFileSync(join(dir, 'draft.ifc'), 'utf8')
  assert.equal(mesh.length, keys.length)
  for (const m of mesh) {
    assert.equal(m.previous, !!base)
    assert.equal(m.key.startsWith('previous:'), !!base)
    assert.ok(m.indices.length && m.indices.every(i => i >= 0 && i < m.positions.length / 3))
    assert.ok(ifc.includes(m.id))
  }
  if (base) {
    assert.equal(built.elements.length, 0)
    assert.equal(built.skipped.length, keys.length)
    assert.equal(check.elements.length, 0)
    assert.equal(saved.previous, keys.length)
  } else {
    assert.equal(built.skipped.length, 0)
    assert.equal(built.elements.find((e: Item) => e.key === 'W001').thickness, 0.211)
    assert.equal(check.elements.length, keys.length)
    assert.ok(check.elements.every((e: Item) => e.deviation.points > 0 && mesh.some(m => m.key === e.key && m.id === e.id)))
    assert.equal(saved.added, keys.length)
  }
  const priorKeys = Object.fromEntries(mesh.map(m => [m.id, m.key]))
  const metrics = new Map<string, Item>(check.elements.map((e: Item) => [e.key, e]))
  return { dir, ids: Object.keys(priorKeys).sort(), candidates: detected.candidates as Item[], priorKeys, metrics }
}

function replay(options: Options) {
  const first = run(options)
  const base = join(first.dir, 'draft.lapin')
  const original = readFileSync(base)
  // Re-saving without moving anything must not turn single-face observations into new walls.
  const dir = join(options.work, 'revision')
  mkdirSync(dir)
  const editable = join(options.work, 'working.lapin')
  copyFileSync(base, editable)
  const [opened, check, saved] = request(options, [
    { op: 'open', source: options.source, dir, base, editable, priorKeys: first.priorKeys, sample: false },
    { op: 'check', tolerance: 0.03 }, { op: 'save' },
  ])
  assert.deepEqual(opened.changes, { added: 0, modified: 0, removed: 0 })
  for (const items of [opened.candidates, check.elements]) {
    assert.deepEqual(Object.fromEntries(items.map((e: Item) => [e.id, e.key])), first.priorKeys)
  }
  for (const element of check.elements) {
    assert.deepEqual(element.evidence, first.metrics.get(element.key)?.evidence, 'Unmodified geometry must retain its evidence')
    assert.deepEqual(element.warnings, first.metrics.get(element.key)?.warnings)
  }
  assert.equal(saved.verified, true)
  assert.deepEqual(readFileSync(editable), original)
  const next = run(options, join(dir, 'draft.lapin'))
  assert.deepEqual(next.ids, first.ids)
  assert.deepEqual(readFileSync(base), original, 'Opening a baseline must not change it')
  for (const key of options.keys) {
    const duplicate = next.candidates.find(c => c.key === key)
    assert.ok(duplicate?.existingId && first.ids.includes(duplicate.existingId))
  }
  return first
}

// A deterministic room with four walls, floor and ceiling. Requires no private survey data.
test('native worker models a room, measures surfaces, verifies IFC and reopens without duplicating walls', t => {
  const work = temporaryFolder()
  t.after(() => rmSync(work, { recursive: true, force: true, maxRetries: 3 }))
  const source = join(work, 'room.xyz')
  const rows: number[][] = []
  let seed = 202612
  const random = () => ((seed = Math.imul(1664525, seed) + 1013904223 >>> 0) / 4294967296)
  for (let i = 0; i < 24000; ++i) {
    const x = random() * 4, y = random() * 5, z = random() * 3
    rows.push([0, y, z], [4, y, z], [x, 0, z], [x, 5, z], [x, y, 0], [x, y, 3])
  }
  writeFileSync(source, rows.map(r => r.map(v => v.toFixed(4)).join(' ')).join('\n') + '\n')
  replay({ source, work, n: rows.length, box: [-0.1, -0.1, -0.1, 4.1, 5.1, 3.1],
    keys: ['W001', 'W002', 'W003', 'W004'], kinds: ['wall'], cacheDir: join(work, 'cache') })
})
