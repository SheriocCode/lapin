// BUG-001. Standalone diagnostic, deliberately outside the normal Studio test globs.
// node --experimental-strip-types studio/tests/upstream/column-vertical-move.mjs
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { localEngine } from '../../server/directWorkspace.ts'
import { root } from '../../server/native.ts'

function engineForTest() {
  // Follow the desktop launcher unless the caller explicitly selected a build.
  const marker = join(root, '.artifacts/desktop-engine-slot')
  if (!process.env.LAPIN_STUDIO_DEV && existsSync(marker)) {
    const slot = readFileSync(marker, 'utf8').trim()
    if (slot) {
      assert.match(slot, /^\d{1,5}$/)
      Object.assign(process.env, { LAPIN_STUDIO_DEV: '1', LAPIN_DEV_SLOT: slot })
    }
  }
  const config = localEngine()
  assert.ok(config, 'Build the matching Studio engine and modules and check .NET availability')
  console.log('BUG-001 ·', relative(root, config.engine.host))
  return config
}

function run({ engine, dotnet, env }, job) {
  const out = execFileSync(dotnet, [engine.host, '--product', engine.product, '--modules-dir', engine.modules, '--run', '-'], {
    input: JSON.stringify(job), encoding: 'utf8', windowsHide: true, env, timeout: 120000,
  })
  const data = JSON.parse(out)
  assert.ok(data.ok && !data.engine?.absent?.length && !data.open?.absent?.length, 'Incomplete engine or project')
  assert.equal(data.steps.length, job.steps.length)
  return data.steps.map(({ error, result }, i) => {
    if (error) throw new Error('Step ' + i + ': ' + JSON.stringify(error))
    return result
  })
}

const command = (command, args) => ({ method: 'doc.execute', params: { command, args } })
const ref = (step, path = 'id') => ({ $step: step, path })
const body = id => ({ method: 'doc.query', params: { name: 'element.bodies', args: { id } } })

// Exact, binary-representable test dimensions in metres. Read geometry, not the stored height.
function bounds(result) {
  const [column] = result.elements
  assert.equal(column.ifcClass, 'IfcColumn')
  const z = column.parts.flatMap(part => part.vertices.map(v => v[2]))
  assert.ok(z.length && z.every(Number.isFinite), 'Missing or invalid column mesh')
  return [Math.min(...z), Math.max(...z)]
}

function check(config, dir) {
  const file = join(dir, 'columns.lapin')
  const steps = []
  const add = step => steps.push(step) - 1
  const typeId = ref(add(command('structure.createColumnType', {
    name: 'D510', section: { kind: 'circle', width: 0.51, depth: 0.51 },
  })))
  const cases = []
  function scenario(label, op, up, height = 5.5, connected = false) {
    const attrs = connected ? { top: 'above', topOffset: height - 3 } : { height }
    const source = ref(add(command('structure.addColumn', { typeId, x: cases.length * 3, y: 0, ...attrs })))
    if (!cases.length) {
      const floor = ref(add(body(source)), 'elements.0.storey')
      add(command('storey.update', { id: floor, elevation: 0, height: 3 }))
    }
    const before = add(body(source))
    const move = add(command('element.transform', {
      ids: [source], op, by: up ? [0, 0] : [0.5, 0], ...(up ? { up } : {}),
    }))
    const target = op === 'copy' ? ref(move, 'ids.0') : source
    const after = add(body(target))
    const original = op === 'copy' ? add(body(source)) : null
    cases.push({ label, before, after, original, height, up, connected })
  }
  scenario('move +Z', 'move', 0.5)
  scenario('move -Z', 'move', -0.5)
  scenario('copy +Z', 'copy', 0.5)
  scenario('copy -Z', 'copy', -0.5)
  scenario('short +Z', 'move', 0.5, 2)
  scenario('move X', 'move', 0)
  scenario('copy X', 'copy', 0)
  scenario('connected +Z', 'move', 0.5, 5.5, true)

  const created = run(config, { plain: true, steps, saveAs: file })
  const floor = created[cases[0].before].elements[0].storey
  const queries = cases.map(c => body(created[c.after].elements[0].id))
  // A free column must remain independent of the storey height, even after reopening.
  const reopened = run(config, { open: file, steps: [
    ...queries, command('storey.update', { id: floor, height: 4 }), ...queries,
  ] })
  let failures = 0
  for (const [i, c] of cases.entries()) {
    const { label, before, after, original, height, up, connected } = c
    assert.deepEqual(bounds(created[before]), [0, height], label + ' initial geometry')
    assert.equal(reopened[i].elements[0].id, created[after].elements[0].id, label + ' reopened target')
    const expected = [up, height + up]
    const lifted = [up, expected[1] + (connected ? 1 : 0)]
    const checks = [
      ['transform', created[after], expected],
      ['reopen', reopened[i], expected],
      ['storey 4 m', reopened[i + cases.length + 1], lifted],
    ]
    if (original !== null) {
      assert.notEqual(created[original].elements[0].id, created[after].elements[0].id)
      checks.push(['original', created[original], [0, height]])
    }
    const problems = []
    for (const [stage, result, want] of checks) {
      const [min, max] = bounds(result)
      if (min !== want[0] || max !== want[1])
        problems.push(`${stage}: Z=[${min}, ${max}], H=${max - min}, expected Z=[${want.join(', ')}]`)
    }
    if (problems.length) failures++
    console.log(problems.length ? 'FAIL' : 'PASS', label, problems.join(' | '))
  }
  console.log(`BUG-001 · ${cases.length - failures}/${cases.length} passed (metres)`)
  return failures ? 1 : 0
}

try {
  const config = engineForTest()
  const dir = mkdtempSync(join(tmpdir(), 'lapin-column-check-'))
  try { process.exitCode = check(config, dir) }
  finally { rmSync(dir, { recursive: true, force: true }) }
} catch (error) {
  console.error('BUG-001 · could not complete verification', error)
  process.exitCode = 2
}
