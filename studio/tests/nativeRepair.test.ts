import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import test, { type TestContext } from 'node:test'

const root = resolve(import.meta.dirname, '../..')
const worker = resolve(process.env.LAPIN_STUDIO_WORKER || join(root, 'studio/worker/bin/Release/net10.0/Studio.Worker.dll'))
const sdk = join(root, '../tools/dotnet')
const dotnet = join(sdk, process.platform === 'win32' ? 'dotnet.exe' : 'dotnet')
const cache = resolve(process.env.LAPIN_POINTCLOUD_CACHE || join(root, '.artifacts/worker-test/cache'))
const check = { op: 'check', tolerance: 0.03 }
const save = { op: 'save' }
const repair = (edits: Record<string, unknown>) => ({ op: 'repair', edits })
const revise = (changes: Record<string, unknown>) => ({ op: 'revise', changes })
type Item = { key: string; id: string; kind: string; start: number[]; end: number[]; top: number; base: number; hostKey: string
  width: number; height: number; bottom: number
  single: boolean; assumedThickness: boolean; confidence: number; thickness: number; thicknessSource: string
  frameDepth: number; frameOffset: number; evidence: Record<string, unknown>; warnings: string[] }
const ids = (items: Item[]) => Object.fromEntries(items.map(e => [e.id, e.key]))
const item = (items: Item[], key: string) => {
  const picked = items.find(e => e.key === key)
  assert.ok(picked, key)
  return picked
}
const close = (x: number, y: number) => assert.ok(Math.abs(x-y) < 1e-6, x + ' != ' + y)
function trialFolder(t: TestContext) {
  const rootDir = join(root, '.artifacts/repair-dev')
  mkdirSync(rootDir, { recursive: true })
  const work = mkdtempSync(join(rootDir, 'regression-'))
  t.after(() => rmSync(work, { recursive:true, force:true, maxRetries:3 }))
  return work
}
function batch(dir: string, input: Record<string, unknown>[], failures: number[] = [], cacheDir = cache) {
  mkdirSync(dir)
  const env = { ...process.env, ...(existsSync(dotnet) ? { DOTNET_ROOT: sdk } : {}), LAPIN_POINTCLOUD_CACHE: cacheDir }
  for (const key of Object.keys(env)) if (/token|credential|api.?key|secret|password/i.test(key)) Reflect.deleteProperty(env, key)
  const child = spawnSync(existsSync(dotnet) ? dotnet : 'dotnet', [worker], {
    cwd: dir, env, encoding:'utf8', windowsHide:true, timeout:180000, maxBuffer:16 * 1024 * 1024,
    input: input.map((o, i) => JSON.stringify(i ? o : { ...o, op:'open', dir, sample:false })
      .replace('"overflow-number"', '1e999')).join('\n') + '\n',
  })
  assert.equal(child.status, 0, child.stderr || child.error?.message)
  const replies = child.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line)).filter(m => 'ok' in m)
  assert.equal(replies.length, input.length)
  for (const [i, reply] of replies.entries()) {
    assert.equal(reply.ok, !failures.includes(i), 'operation ' + i + ': ' + (reply.error || child.stderr))
    if (!reply.ok) assert.ok(reply.error)
  }
  return replies.map(m => m.result ?? m.error)
}

test('native repair rolls back a whole step, protects inherited elements and requires a fresh check', t => {
  const work = trialFolder(t)
  const room = join(work, 'room.xyz')
  const lines: string[] = []
  let seed = 1224
  const unit = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
  for (let i = 0; i < 24000; i++) {
    const x = (unit()*4).toFixed(5), y = (unit()*5).toFixed(5), z = (unit()*3).toFixed(5)
    lines.push(['0', y, z].join(' '), ['4', y, z].join(' '), [x, '0', z].join(' '), [x, '5', z].join(' '),
      [x, y, '0'].join(' '), [x, y, '3'].join(' '))
  }
  writeFileSync(room, lines.join('\n')+'\n')
  const local = (name: string, commands: Record<string, unknown>[], failures: number[] = []) =>
    batch(join(work, name), commands, failures, join(work, 'index'))
  const detect = { op:'detect', density:.035, kinds:['wall'], box:[-.1,-.1,-.1,4.1,5.1,3.1] }
  const [, , built] = local('original', [{ source:room }, detect, { op:'build', keys:['W001','W002','W003'] }, check, save])
  const editable = join(work, 'original/draft.lapin')
  const snapshot = readFileSync(editable)
  const priorKeys = ids(built.elements)
  const original = { source:room, editable, priorKeys, refine:true }
  local('wrong-key', [{ ...original, priorKeys: { ...priorKeys, [built.elements[0].id]:'W002' } }], [0])
  local('manual', [{ ...original, refine:false }, repair({ W001:{ top:2.95 } }), revise({ W001:{ omit:true } })], [1,2])
  const [baseline, before, , , , , , after, updated, , , written] = local('attempt', [
    original, check, repair({ W001:{ top:2.85 }, W002:{ top:-2 } }),
    repair({ W001:{ shift:'overflow-number' } }), repair({ W001:{ delete:true } }),
    repair({ W001:{ top:null } }), repair({ W001:{ thickness:0 } }), check,
    repair({ W001:{ top:2.92 } }), save, check, save,
  ], [2,3,4,5,6,9])
  assert.deepEqual(after.elements, before.elements, 'partial edits leaked out of a failed batch')
  assert.equal(written.verified, true)
  assert.deepEqual(ids(updated.elements), priorKeys)
  assert.deepEqual(ids(updated.candidates), ids(baseline.candidates))
  close(item(updated.candidates, 'W001').top, 2.92)
  const revised = join(work, 'attempt/draft.lapin')
  const subset = { ...priorKeys }
  delete subset[item(built.elements,'W003').id]
  const [opened, , checked, saved] = local('subset', [
    { ...original, editable:revised, priorKeys:subset }, repair({ W003:{ top:3.2 } }), check, save,
  ], [1])
  assert.equal(opened.previous, 1)
  assert.deepEqual(ids(checked.elements), subset)
  assert.equal(saved.previous, 1)
  assert.equal(saved.elements, 3)
  const mesh = JSON.parse(readFileSync(join(work,'subset/mesh.json'),'utf8')).elements
  assert.equal(mesh.find((e: Item) => e.key.startsWith('previous:')).id, item(built.elements,'W003').id)
  const [inherited] = local('inherited', [{ ...original, base:editable }, repair({ W001:{ top:3.1 } })], [1])
  assert.equal(inherited.previous, 3)
  assert.equal(inherited.candidates.length, 0)
  const [, , , , reviewed, reviewCheck, reviewSave] = local('reviewed', [
    { ...original, editable:revised }, repair({ W002:{ omit:true } }), revise({ W001:{ kind:'window' } }),
    revise({ W002:{ omit:true }, W003:{ top:-10 } }),
    revise({ W003:{ omit:true }, W001:{ comment:'保留复测结果' } }), check, save,
  ], [1,2,3])
  assert.deepEqual(ids(reviewed.elements), subset)
  assert.deepEqual(ids(reviewCheck.elements), subset)
  assert.equal(reviewSave.elements, 2)
  close(item(reviewed.candidates, 'W001').top, 2.92)
  assert.deepEqual(readFileSync(editable), snapshot)
})
