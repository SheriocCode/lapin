import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isDeepStrictEqual } from 'node:util'
import { compareB4Graphs } from './b4GraphDiff.ts'

const secret = 'SENSITIVE_FAKE_837'
const node = (id: string, def: unknown = 0) => ({ id, type: 'LapinSolidType', props: { def } })
const edge = { id: 'r', class: 'IfcRelDefinesByType', relating: 'a', related: ['b', 'c'] }
const graph = { nodes: [node('b'), node('a')], relations: [edge, { ...edge, id: 's' }] }

test('only outer arrays sort by ID, without mutating inputs', () => {
  const reversed = { nodes: [...graph.nodes].reverse(), relations: [...graph.relations].reverse(), version: 9 }
  assert.deepEqual(compareB4Graphs(graph, reversed), { matches: true, differences: [] })
  assert.equal(graph.nodes[0].id, 'b')
  assert.equal(reversed.relations[0].id, 's')
})

test('same verdict as the original comparator including duplicate order and negative zero', () => {
  const rows = [node('a'), node('a', -0), node('b', [[1, 2]])]
  const ordered = (nodes: typeof rows) => ({
    nodes: [...nodes].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0), relations: [],
  })
  for (const nodes of [rows, [...rows].reverse(), rows.slice(1), [...rows, rows[1]],
    [rows[0], rows[0], rows[2]], [rows[0], rows[1], node('b', [[2, 1]])]]) {
    const result = compareB4Graphs({ nodes: rows, relations: [] }, { nodes, relations: [] })
    assert.equal(result.matches, isDeepStrictEqual(ordered(nodes), ordered(rows)))
    assert.equal(result.differences.length === 0, result.matches)
  }
})

test('additions and removals align by ID and count repeated rows', () => {
  const result = compareB4Graphs(graph, { nodes: [node('b'), node('z'), node('z')], relations: [edge] })
  assert.deepEqual(result.differences.map(d => [d.group, d.field, d.count]), [
    ['nodes', 'removed', 1], ['nodes', 'added', 2], ['relations', 'removed', 1],
  ])
})

test('distinguish definition, other properties, and both endpoints including array order', () => {
  const result = compareB4Graphs(graph, {
    nodes: graph.nodes.map(n => ({ ...n, props: { def: { nested: [secret] }, [secret]: undefined } })),
    relations: [{ ...edge, relating: secret, related: ['c', 'b'] }, graph.relations[1]],
  }, 'rollback')
  assert.deepEqual(result.differences, [
    { stage: 'rollback', group: 'nodes', category: 'LapinSolidType', field: 'def', count: 2 },
    { stage: 'rollback', group: 'nodes', category: 'LapinSolidType', field: 'props', count: 2 },
    { stage: 'rollback', group: 'relations', category: 'IfcRelDefinesByType', field: 'relating', count: 1 },
    { stage: 'rollback', group: 'relations', category: 'IfcRelDefinesByType', field: 'related', count: 1 },
  ])
})

test('untrusted stage, class, ID, dynamic keys and contents cannot enter output', () => {
  const row = { id: secret, type: '__proto__', class: secret, [secret]: secret }
  const next = { ...row, [secret]: 'C:/private' }
  const result = compareB4Graphs({ nodes: [row], relations: [row] }, { nodes: [next], relations: [next] }, secret)
  assert.deepEqual(result, { matches: false, differences: ['nodes', 'relations'].map(group => ({
    stage: 'unknown', group, category: 'unknown', field: 'unknown', count: 1,
  })) })
})

test('missing snapshots and diagnostic exceptions fail closed without revealing errors', () => {
  const bad = { id: '0', get type(): never { throw Error(secret) } }
  for (const value of [null, undefined, {}, { nodes: [] }, { nodes: [{}], relations: [] },
    { nodes: [bad], relations: [] }]) {
    const result = compareB4Graphs(value === null ? null : graph, value)
    assert.deepEqual(result, { matches: false, differences: [
      { stage: 'reopen', group: 'unknown', category: 'unknown', field: 'unknown', count: 1 },
    ] })
  }
})
