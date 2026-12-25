import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { makeGraph } from '../../ui/src/modules/scan/production/flow/defaults.ts'
import type { Box, Project, Run } from '../../ui/src/modules/scan/production/types.ts'
import type { Job } from '../server/run.ts'

// Native captures paths at module load. Keep even an optional live worker and its
// index in this test process's private directory. No HTTP server or GUI is needed.
const scratch = mkdtempSync(join(tmpdir(), 'lapin-approval-'))
const env = { LAPIN_STUDIO_HOME: scratch, LAPIN_POINTCLOUD_CACHE: join(scratch, 'cache'), LAPIN_SCAN_DIR: scratch }
const previous = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]))
Object.assign(process.env, env)
after(() => {
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5 })
})
const { Store, digestFile } = await import('../server/store.ts')
const { Runner, sameObservation } = await import('../server/run.ts')
const { Problem } = await import('../server/policy.ts')
const { getWorkingFile } = await import('../editor/bridge.ts')
const { cloudCache, root } = await import('../server/native.ts')
assert.equal(cloudCache, env.LAPIN_POINTCLOUD_CACHE)

function refuses(action: () => unknown, status?: number) {
  assert.throws(action, e => e instanceof Problem && (status === undefined || e.status === status))
}

// Approval handles immutable byte streams. Use small, distinguishable payloads for
// these tests, and exercise the actual engine separately in the final test.
function fixture() {
  const dir = mkdtempSync(join(scratch, 'store-'))
  const store = new Store(dir)
  const runner = new Runner(store)
  runner.pump = () => {} // Allow deterministic inspection of the queue before dispatch.
  const box: Box = [-0.1, -0.1, -0.1, 4.1, 5.1, 3.1]
  function project(name: string) {
    const source = join(dir, name + '.xyz')
    writeFileSync(source, '0 0 0\n')
    const p = store.addSource(source)
    p.scan = { points: 1, samples: 1, box, core: box, bounds: box, hasColor: false, format: 'xyz' }
    return p
  }
  const p = project('room')
  const job = (target: Project = p): Job => ({
    project: target.id, graph: makeGraph(store.data.agents), prompt: '测量墙体及门洞', box: [...box],
  })
  function draft() {
    const r = runner.submit(job())
    r.status = 'review'
    for (const step of Object.values(r.steps)) step.state = 'done'
    r.elements = [
      { key: 'W001', id: 'candidate-wall', kind: 'wall', modelId: 'wall-id', confidence: 0.85, issues: [] },
      { key: 'D001', id: 'candidate-door', kind: 'door', hostKey: 'W001', modelId: 'door-id', confidence: 0.8, issues: [] },
    ]
    const folder = store.runDir(r)
    mkdirSync(folder, { recursive: true })
    const file = join(folder, 'draft.lapin')
    writeFileSync(file, 'draft ' + r.id)
    const hash = r.draftHash = digestFile(file)
    store.persist()
    return { r, folder, file, hash }
  }
  return { store, runner, p, project, job, draft }
}

test('审批需核对当前草稿、风险与遗漏，批准后保留可复核的版本和人工记录', () => {
  const { store, p, draft } = fixture()
  const { r, hash, file } = draft()
  const output = store.versionFile(p, 1)
  refuses(() => store.approve(r, '0'.repeat(64), true, ''), 409)
  r.elements[0].issues.push('墙厚待核')
  refuses(() => store.approve(r, hash, false, ''), 409)
  r.elements[0].issues = []
  r.skipped.push({ key: 'O002', reason: '缺少进深证据' })
  refuses(() => store.approve(r, hash, false, ''), 409)
  assert.equal(existsSync(output), false)
  assert.equal(p.versions.length, 0)
  assert.equal(r.status, 'review')
  store.approve(r, hash, true, '已核对未采纳洞口')
  assert.deepEqual(readFileSync(output), readFileSync(file))
  writeFileSync(file, 'later draft edit')
  assert.equal(digestFile(output), hash)
  const reopened = new Store(store.dir)
  const approved = reopened.run(r.id)
  assert.equal(approved.status, 'merged')
  assert.equal(approved.log.at(-1)?.agent, 'human')
  assert.equal(approved.decision, '已核对未采纳洞口')
  assert.deepEqual(reopened.project(p.id).versions, [
    { number: 1, runId: r.id, time: approved.approved, digest: hash, count: 2 },
  ])
  refuses(() => reopened.approve(approved, hash, true, ''), 409)
})

test('草稿内容变化、空模型或未处于待审状态均不能合入', () => {
  const { store, p, draft } = fixture()
  const { r, hash, file } = draft()
  for (const status of ['failed', 'cancelled', 'paused', 'running', 'rejected', 'superseded'] as const) {
    r.status = status
    refuses(() => store.approve(r, hash, true, ''), 409)
  }
  r.status = 'review'
  const elements = r.elements
  r.elements = []
  refuses(() => store.approve(r, hash, true, ''))
  r.elements = elements
  appendFileSync(file, 'changed after review')
  refuses(() => store.approve(r, hash, true, ''), 409)
  refuses(() => store.approve(r, digestFile(file), true, ''), 409)
  assert.equal(p.versions.length, 0)
  assert.equal(existsSync(store.versionFile(p, 1)), false)
})

test('逐项核对需匹配待审版本和构件，允许撤销且不会代替最终审批', () => {
  const { store, draft, p } = fixture()
  const { r, hash } = draft()
  r.elements[0].issues.push('核对厚度')
  refuses(() => store.inspect(r, 'wrong', 'W001', true, ''), 409)
  refuses(() => store.inspect(r, hash, 'W999', true, ''))
  store.inspect(r, hash, 'W001', true, '已核对墙厚')
  assert.equal(new Store(store.dir).run(r.id).inspections?.W001.note, '已核对墙厚')
  refuses(() => store.approve(r, hash, false, ''), 409)
  store.inspect(r, hash, 'W001', false, '')
  assert.equal(r.inspections?.W001, undefined)
  assert.equal(p.versions.length, 0)
})

test('同基底只能先合入一份，过时工作副本、旧批注和外部改写的正式文件会阻止后续合入', () => {
  const { store, runner, p, draft, job } = fixture()
  const a = draft(), b = draft()
  const stale = getWorkingFile(b.folder, true)!
  store.approve(a.r, a.hash, false, '')
  refuses(() => store.approve(b.r, b.hash, true, ''), 409)
  refuses(() => runner.recheck(b.r, stale), 409)
  refuses(() => runner.submit({ ...job(), parent: b.r.id, changes: { W001: { thickness: 0.25 } } }), 409)
  assert.equal(b.r.status, 'review')
  assert.equal(digestFile(store.versionFile(p, 1)), a.hash)
  const next = draft()
  assert.equal(next.r.base, 1)
  writeFileSync(store.versionFile(p, 1), 'out of band edit')
  refuses(() => store.approve(next.r, next.hash, true, ''), 409)
  assert.equal(p.versions.length, 1)
  assert.equal(existsSync(store.versionFile(p, 2)), false)
})

test('清单写入失败可在重启后重试，仅复用内容相同的版本文件', () => {
  const { store, p, draft } = fixture()
  const { r, hash } = draft()
  const output = store.versionFile(p, 1)
  mkdirSync(join(store.projectDir(p), 'versions'), { recursive: true })
  writeFileSync(output, 'unrelated version')
  refuses(() => store.approve(r, hash, true, ''), 409)
  assert.equal(readFileSync(output, 'utf8'), 'unrelated version')
  rmSync(output)
  store.persist = () => { throw new Error('simulated manifest write failure') }
  assert.throws(() => store.approve(r, hash, true, ''), /simulated manifest/)
  assert.equal(store.run(r.id).status, 'review')
  assert.equal(p.versions.length, 0)
  const restarted = new Store(store.dir)
  assert.equal(restarted.run(r.id).status, 'review')
  restarted.approve(restarted.run(r.id), hash, true, '')
  assert.equal(digestFile(output), hash)
  assert.equal(restarted.project(p.id).versions.length, 1)
})

test('重启后未完成的任务明确失败，清除旧暂停请求并保留待审和正式版本', () => {
  const { store, p, runner, job, draft } = fixture()
  const accepted = draft()
  store.approve(accepted.r, accepted.hash, false, '')
  const waiting = draft()
  const interrupted = (['running', 'paused', 'queued'] as const).map(status => {
    const r = runner.submit(job())
    r.status = status
    if (status === 'running') r.steps.source.state = 'running'
    if (status !== 'queued') r.pauseRequested = true
    return r.id
  })
  store.persist()
  const afterRestart = new Store(store.dir)
  const fresh = new Runner(afterRestart)
  for (const id of interrupted) {
    const r = afterRestart.run(id)
    assert.equal(r.status, 'failed')
    assert.ok(r.ended && r.error)
    assert.notEqual(r.steps.source.state, 'running')
    assert.ok(!r.pauseRequested)
    refuses(() => fresh.action(r, 'resume'))
  }
  assert.equal(afterRestart.run(waiting.r.id).status, 'review')
  assert.equal(afterRestart.run(accepted.r.id).status, 'merged')
  assert.equal(afterRestart.project(p.id).versions.length, 1)
})

test('点云在待审期间变化后禁止新任务、工作副本复测及合入', () => {
  const { store, runner, p, job, draft } = fixture()
  const { r, folder, hash } = draft()
  const working = getWorkingFile(folder, true)!
  appendFileSync(store.source(p), '1 1 1\n')
  refuses(() => runner.submit(job()), 409)
  refuses(() => runner.recheck(r, working), 409)
  refuses(() => store.approve(r, hash, true, ''), 409)
  assert.equal(r.status, 'review')
  assert.equal(p.versions.length, 0)
  assert.equal(existsSync(store.versionFile(p, 1)), false)
})

test('已批准工程的工作副本可连续编辑，复测固定输入快照并继承实际发布版本', () => {
  const { store, runner, p, draft } = fixture()
  const { r, folder, file, hash } = draft()
  store.approve(r, hash, false, '')
  assert.equal(getWorkingFile(folder), undefined)
  const working = getWorkingFile(folder, true)!
  assert.equal(digestFile(working), hash)
  writeFileSync(working, 'first saved edit')
  assert.equal(getWorkingFile(folder, true), working)
  const child = runner.recheck(r, working)
  writeFileSync(working, 'second saved edit')
  assert.equal(readFileSync(join(store.runDir(child), 'input.lapin'), 'utf8'), 'first saved edit')
  assert.equal(child.base, 1)
  assert.equal(child.parent, r.id)
  assert.equal(child.manual, true)
  for (const key of ['detect', 'filter', 'build']) assert.equal(child.steps[key].state, 'skipped')
  for (const key of ['source', 'scope', 'check', 'save']) assert.equal(child.steps[key].state, 'pending')
  assert.equal(digestFile(file), hash)
  assert.equal(digestFile(store.versionFile(p, 1)), hash)
  runner.action(child, 'cancel')
  assert.equal(child.status, 'cancelled')
  refuses(() => runner.action(child, 'resume'))
  refuses(() => runner.action(child, 'cancel'))
})

test('批注必须关联相同项目、相同检测条件下对应类别的真实构件', () => {
  const { runner, store, project, draft, job } = fixture()
  const { r } = draft()
  const wall = { W001: { thickness: 0.23 } }
  refuses(() => runner.submit({ ...job(), changes: wall }))
  refuses(() => runner.submit({ ...job(project('other')), parent: r.id, changes: wall }))
  const revision = { ...job(), parent: r.id, changes: wall }
  refuses(() => runner.submit({ ...revision, box: [0, 0, 0, 2, 2, 2] }))
  const graph = structuredClone(revision.graph)
  graph.nodes.find(n => n.type === 'detect')!.params.density = 0.05
  refuses(() => runner.submit({ ...revision, graph }))
  const invalid: NonNullable<Job['changes']>[] = [
    { W999: { omit: true } }, { W001: { kind: 'window' } }, { D001: { top: 2.5 } }, { D001: { thickness: 0.2 } },
  ]
  for (const changes of invalid) refuses(() => runner.submit({ ...revision, changes }))
  assert.equal(store.data.runs.length, 1)
  const child = runner.submit({ ...revision, changes: { ...wall, D001: { kind: 'opening' } } })
  assert.deepEqual(child.changes, { ...wall, D001: { kind: 'opening' } })
  assert.deepEqual(r.changes, {})
  assert.equal(child.status, 'queued')
})

test('手工建模后的编号不能用于重新检测时自动套用尺寸', () => {
  const { runner, job, draft } = fixture()
  const { r } = draft()
  r.manual = true
  refuses(() => runner.submit({ ...job(), parent: r.id, changes: { W001: { thickness: 0.25 } } }))
})

test('检测会话 ID 可变，原始形状、洞口位置及其宿主必须一致', () => {
  const wall = { key: 'W001', id: 'first-wall', kind: 'wall' as const, confidence: 0.8, start: [0, 0], end: [4, 0] }
  const door = { key: 'D001', id: 'first-door', kind: 'door' as const, confidence: 0.8, at: [2, 0], hostKey: 'W001' }
  const before = [wall, door]
  const current = [{ ...wall, id: 'other-wall' }, { ...door, id: 'other-door' }]
  assert.equal(sameObservation(before, current, 'D001'), true)
  assert.equal(sameObservation(before, current, 'W999'), false)
  const movedDoor = { ...door, at: [1, 0] }
  const longerWall = { ...wall, end: [5, 0] }
  assert.equal(sameObservation(before, [wall, movedDoor], 'D001'), false)
  assert.equal(sameObservation(before, [longerWall, door], 'D001'), false)
  assert.equal(sameObservation(before, [door], 'D001'), false)
})

const dll = join(root, 'studio/worker/bin/Release/net10.0/Studio.Worker.dll')
test('合成房间真实队列支持暂停、取消及恢复，只有成功的修订和副本复测才替代待审版本', {
  skip: existsSync(dll) ? false : '未编译原生建模进程',
  timeout: 180000,
}, async () => {
  const store = new Store(mkdtempSync(join(scratch, 'native-')))
  const source = join(store.dir, 'room.xyz')
  let seed = 202612
  const random = () => ((seed = Math.imul(1664525, seed) + 1013904223 >>> 0) / 4294967296)
  const points = []
  for (let i = 0; i < 14000; i++) {
    const x = (4 * random()).toFixed(4), y = (5 * random()).toFixed(4), z = (3 * random()).toFixed(4)
    points.push('0 ' + y + ' ' + z, '4 ' + y + ' ' + z, x + ' 0 ' + z, x + ' 5 ' + z, x + ' ' + y + ' 0', x + ' ' + y + ' 3')
  }
  writeFileSync(source, points.join('\n') + '\n')
  const p = store.addSource(source)
  await store.index(p)
  assert.equal(p.scan?.points, points.length, p.error)
  const runner = new Runner(store)
  const graph = makeGraph(store.data.agents)
  graph.nodes.find(n => n.type === 'detect')!.params.kinds = ['wall']
  graph.nodes.find(n => n.type === 'filter')!.params.minConfidence = 0
  const initial: Job = { project: p.id, graph, prompt: '四面墙', box: [-.1, -.1, -.1, 4.1, 5.1, 3.1] }
  async function wait(r: Run, status: Run['status']) {
    const timeout = Date.now() + 60000
    while (runner.control.has(r.id) && !(status === 'paused' && r.status === 'paused') && Date.now() < timeout)
      await delay(20)
    assert.equal(r.status, status, r.error)
  }
  try {
    const first = runner.submit(initial)
    runner.action(first, 'pause')
    refuses(() => runner.action(first, 'pause'))
    await wait(first, 'paused')
    assert.equal(first.steps.source.state, 'done')
    assert.equal(first.steps.scope.state, 'pending')
    runner.action(first, 'resume')
    await wait(first, 'review')
    assert.equal(first.elements.length, 4)
    const edit = { ...initial, parent: first.id, changes: { W001: { thickness: 0.235 } } }
    const cancelled = runner.submit(edit)
    runner.action(cancelled, 'pause')
    await wait(cancelled, 'paused')
    runner.action(cancelled, 'cancel')
    await wait(cancelled, 'cancelled')
    assert.equal(cancelled.draftHash, undefined)
    assert.equal(first.status, 'review')

    const detection = join(store.runDir(first), 'detection.json')
    const original = readFileSync(detection)
    const changed = JSON.parse(original.toString('utf8'))
    changed.candidates.find((c: { key: string }) => c.key === 'W001').start[0] += 1
    writeFileSync(detection, JSON.stringify(changed))
    const mismatch = runner.submit(edit)
    await wait(mismatch, 'failed')
    assert.match(mismatch.error!, /返工目标已变化/)
    assert.equal(first.status, 'review')
    assert.equal(first.replacedBy, undefined)
    writeFileSync(detection, original)

    const revised = runner.submit(edit)
    await wait(revised, 'review')
    assert.equal(revised.elements.find(e => e.key === 'W001')?.thickness, 0.235)
    assert.equal(first.status, 'superseded')
    assert.equal(first.replacedBy, revised.id)
    refuses(() => store.approve(first, first.draftHash!, true, ''), 409)
    refuses(() => runner.submit(edit), 409)
    const working = getWorkingFile(store.runDir(revised), true)!
    const checked = runner.recheck(revised, working)
    await wait(checked, 'review')
    assert.equal(revised.status, 'superseded')
    assert.equal(revised.replacedBy, checked.id)
    assert.equal(checked.manual, true)
    assert.equal(checked.elements.length, 4)
    assert.equal(checked.elements.find(e => e.key === 'W001')?.thickness, 0.235)
    assert.equal(p.versions.length, 0)
    store.approve(checked, checked.draftHash!, true, '复核完成')
    const saved = new Store(store.dir)
    assert.equal(saved.run(first.id).replacedBy, revised.id)
    assert.equal(saved.run(revised.id).replacedBy, checked.id)
    assert.equal(saved.run(checked.id).status, 'merged')
    assert.equal(saved.project(p.id).versions.length, 1)
  } finally {
    for (const run of store.data.runs)
      if (['queued', 'running', 'paused'].includes(run.status)) runner.action(run, 'cancel')
    for (let i = 0; runner.control.size && i < 200; i++) await delay(20)
    assert.equal(runner.control.size, 0)
  }
})
