import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import type { Graph } from '../../ui/src/modules/scan/production/types.ts'
import { makeGraph, newNode } from '../../ui/src/modules/scan/production/flow/defaults.ts'
import {
  H, W, arrange, detach, displayOrder, fit, invalidEdge, localPoint, ports, screenPoint, zoomAt,
} from '../../ui/src/modules/scan/production/flow/graph.ts'
import { builtin, schedule } from '../server/policy.ts'

function branched(): Graph {
  const graph = makeGraph(builtin)
  graph.nodes.push(newNode('filter', builtin, 'other-filter'), newNode('union', builtin))
  graph.edges = graph.edges.filter(e => e.to !== 'build')
  graph.edges.push(
    { from: 'detect', to: 'other-filter' },
    { from: 'filter', to: 'union' },
    { from: 'other-filter', to: 'union' },
    { from: 'union', to: 'build' },
  )
  return graph
}

test('the starter graph is runnable, uses authorized roles and has independent parameter objects', () => {
  const first = makeGraph(builtin), second = makeGraph(builtin)
  const { queue } = schedule(first, builtin)
  assert.deepEqual(queue.map(n => n.id), ['source', 'scope', 'detect', 'filter', 'build', 'check', 'save'])
  assert.deepEqual(queue.map(n => n.agent), ['survey', 'survey', 'architect', 'quality', 'architect', 'quality', 'lead'])
  assert.equal(queue[3].params.minConfidence, 0.5)
  const categories = queue[3].params.kinds as string[]
  categories.pop()
  assert.equal((second.nodes[3].params.kinds as string[]).length, 7)
  const alternate = builtin.map(a => a.id === 'survey' ? { ...a, tools: a.tools.filter(t => t !== 'source') } : a)
  assert.equal(schedule(makeGraph(alternate), alternate).queue[0].agent, 'lead')
})

test('connections guard against wrong direction, duplicate edges, extra inputs and cycles', () => {
  const graph = branched()
  assert.match(invalidEdge(graph, { from: 'detect', to: 'filter' })!, /已有相同连线/)
  assert.match(invalidEdge(graph, { from: 'source', to: 'build' })!, /不匹配/)
  assert.match(invalidEdge(graph, { from: 'filter', to: 'build' })!, /已有输入/)
  assert.match(invalidEdge(graph, { from: 'union', to: 'union' })!, /自身/)
  graph.nodes.push(newNode('filter', builtin, 'late-filter'))
  graph.edges.push({ from: 'union', to: 'late-filter' })
  assert.match(invalidEdge(graph, { from: 'late-filter', to: 'union' })!, /循环/)
  assert.equal(invalidEdge(graph, { from: 'detect', to: 'union' }), undefined)
})

test('branch ordering matches the scheduler and the merge waits for both inputs', () => {
  const graph = branched()
  const { queue, inputs } = schedule(graph, builtin)
  assert.deepEqual([...displayOrder(graph).keys()], queue.map(node => node.id))
  assert.deepEqual(inputs.get('union'), ['filter', 'other-filter'])
  graph.edges = graph.edges.filter(e => e.from !== 'other-filter')
  assert.throws(() => schedule(graph, builtin), /补全/)
  assert.equal(displayOrder(graph).size, graph.nodes.length)
})

test('deleting a filter reconnects its neighbors but removing a merge cannot silently drop a branch', () => {
  const before = makeGraph(builtin)
  const after = detach(before, 'filter')
  assert.equal(before.nodes.length, 7)
  assert.equal(schedule(after, builtin).queue.length, 6)
  assert.ok(after.edges.some(e => e.from === 'detect' && e.to === 'build'))
  const split = detach(branched(), 'union')
  assert.ok(!split.edges.some(e => e.to === 'build'))
  assert.throws(() => schedule(split, builtin), /补全/)
})

test('arranging and fitting linear and branched graphs preserves semantic data and avoids overlapping cards', () => {
  for (const graph of [makeGraph(builtin), branched(), detach(makeGraph(builtin), 'filter')]) {
    const result = arrange(graph)
    assert.deepEqual(arrange(result), result)
    assert.deepEqual(result.edges, graph.edges)
    assert.deepEqual(result.nodes.map(n => n.params), graph.nodes.map(n => n.params))
    const view = fit(result.nodes, { width: 900, height: 660 })
    for (const node of result.nodes) {
      const point = screenPoint(node, view)
      assert.ok(point.x >= 0 && point.x + W * view.zoom <= 900)
      assert.ok(point.y >= 0 && point.y + H * view.zoom <= 660)
      for (const other of result.nodes) if (node !== other) {
        assert.ok(Math.abs(other.x - node.x) >= W || Math.abs(other.y - node.y) >= H)
      }
      const sides = ports(node, result)
      assert.notEqual(sides.in, sides.out)
    }
  }
})

test('zoom keeps the same graph point beneath the cursor, including at zoom limits', () => {
  const view = { x: -34, y: 84, zoom: .76 }
  const at = { x: 517, y: 251 }
  const point = localPoint(at, view)
  for (const scale of [.01, .8, 1.5, 12]) {
    const next = zoomAt(view, at, scale)
    const result = screenPoint(point, next)
    assert.ok(Math.abs(result.x - at.x) < 1e-8 && Math.abs(result.y - at.y) < 1e-8)
    assert.ok(next.zoom >= .16 && next.zoom <= 2.5)
  }
})
