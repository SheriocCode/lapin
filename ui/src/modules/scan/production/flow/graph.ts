import type { FlowNode, Graph, ToolType } from '../types.ts'

export type Edge = Graph['edges'][number]
export type Point = { x: number; y: number }
export type Port = 'in' | 'out'
export type Side = 'left' | 'right' | 'top' | 'bottom'
export type View = Point & { zoom: number }
export type Box = { width: number; height: number }

export const W = 194
export const H = 134
const DX = W + 60
const DY = H + 86

const next: Record<ToolType, ToolType[]> = {
  source: ['scope'], scope: ['detect'],
  detect: ['filter', 'union', 'build'], filter: ['filter', 'union', 'build'],
  union: ['filter', 'union', 'build'], build: ['check'], check: ['save'], save: [],
}
export const extra = (type: ToolType) => type === 'filter' || type === 'union'
export const canBranch = (type: ToolType) => type === 'detect' || extra(type)
export const sameEdge = (a: Edge, b: Edge) => a.from === b.from && a.to === b.to
export const center = ({ x, y }: Point) => ({ x: x + W / 2, y: y + H / 2 })

export function invalidEdge(graph: Graph, edge: Edge): string | undefined {
  if (graph.edges.length >= 96) return '工作流最多支持 96 条连线'
  const from = graph.nodes.find(n => n.id === edge.from)
  const to = graph.nodes.find(n => n.id === edge.to)
  if (!from || !to) return '找不到要连接的节点'
  if (from.id === to.id) return '节点不能连接自身'
  if (!next[from.type].includes(to.type)) return '这两个节点的输入与输出不匹配'
  if (graph.edges.some(e => sameEdge(e, edge))) return '已有相同连线'
  if (to.type !== 'union' && graph.edges.some(e => e.to === to.id))
    return '此节点已有输入。需要接入多路候选时，请先合并候选。'
  if (!canBranch(from.type) && graph.edges.some(e => e.from === from.id))
    return '此节点只允许一条输出'
  const reachable = new Set([to.id])
  for (const id of reachable) {
    if (id === from.id) return '这条连线会构成循环'
    for (const e of graph.edges) if (e.from === id) reachable.add(e.to)
  }
}

// Number nodes by dependencies, not their creation order. Keep disconnected nodes
// visible while the user is still editing an incomplete graph.
export function displayOrder(graph: Graph) {
  const order = new Map<string, number>()
  const queue = graph.nodes.filter(n => n.type === 'source').map(n => n.id)
  for (const id of queue) {
    if (order.has(id)) continue
    order.set(id, order.size + 1)
    for (const { from, to } of graph.edges) {
      if (from === id && graph.edges.every(e => e.to !== to || order.has(e.from))) queue.push(to)
    }
  }
  for (const n of graph.nodes) if (!order.has(n.id)) order.set(n.id, order.size + 1)
  return order
}

export function detach(graph: Graph, id: string): Graph {
  const cleaned = {
    nodes: graph.nodes.filter(n => n.id !== id),
    edges: graph.edges.filter(e => e.from !== id && e.to !== id),
  }
  const inputs = graph.edges.filter(e => e.to === id)
  // A removed merge with several inputs has no single correct replacement.
  if (inputs.length === 1) {
    for (const edge of graph.edges) {
      if (edge.from !== id) continue
      const bypass = { from: inputs[0].from, to: edge.to }
      if (!invalidEdge(cleaned, bypass)) cleaned.edges.push(bypass)
    }
  }
  return cleaned
}

export function arrange(graph: Graph): Graph {
  const places = new Map<string, Point>()
  const middle = graph.nodes.filter(n => extra(n.type))
  const lane = new Map(middle.map(n => [n.id, 0]))
  // Longest dependency path determines the tier. Bound iterations for malformed imports.
  for (let i = 1; i < middle.length; i++) {
    let changed = false
    for (const edge of graph.edges) {
      const prev = lane.get(edge.from)
      const cur = lane.get(edge.to)
      if (cur !== undefined && prev !== undefined && cur <= prev) {
        lane.set(edge.to, Math.min(middle.length - 1, prev + 1))
        changed = true
      }
    }
    if (!changed) break
  }
  const tiers = Array.from(new Set(lane.values())).sort((a, b) => a - b)
    .map(rank => middle.filter(n => lane.get(n.id) === rank))
  const head = ['source', 'scope', 'detect']
  const tail = ['build', 'check', 'save']
  const idsFor = (types: string[]) => types.flatMap(t => graph.nodes.filter(n => n.type === t).map(n => n.id))
  if (tiers.every(tier => tier.length === 1)) {
    const order = [...idsFor(head), ...tiers.flat().map(n => n.id), ...idsFor(tail)]
    const cols = order.length === 6 ? 3 : 4
    order.forEach((id, i) => {
      const row = Math.floor(i / cols)
      const col = i % cols
      places.set(id, { x: (row % 2 ? cols - 1 - col : col) * DX, y: row * DY })
    })
  } else {
    idsFor(head).forEach((id, i) => places.set(id, { x: (i - 2) * DX, y: 0 }))
    tiers.forEach((tier, rank) => {
      tier.forEach((node, i) => places.set(node.id, { x: (i - (tier.length - 1) / 2) * DX, y: (rank + 1) * DY }))
    })
    idsFor(tail).forEach((id, i) => places.set(id, { x: -i * DX, y: (tiers.length + 1) * DY }))
  }
  return { ...graph, nodes: graph.nodes.map(n => ({ ...n, ...places.get(n.id) })) }
}

export function spareSpot(nodes: FlowNode[], point: Point): Point {
  const target = { ...point }
  while (nodes.some(n => Math.abs(n.x - target.x) < W + 12 && Math.abs(n.y - target.y) < H + 12)) {
    target.y += H + 40
  }
  return target
}

const opposite: Record<Side, Side> = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' }
const normals: Record<Side, Point> = {
  left: { x: -1, y: 0 }, right: { x: 1, y: 0 }, top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 },
}

export function ports(node: FlowNode, graph: Graph): Record<Port, Side> {
  const direction = (port: Port): Side | undefined => {
    let x = 0, y = 0
    for (const e of graph.edges) {
      const key = port === 'in' ? e.to === node.id && e.from : e.from === node.id && e.to
      if (!key) continue
      const neighbor = graph.nodes.find(n => n.id === key)
      if (!neighbor) continue
      x += neighbor.x - node.x
      y += neighbor.y - node.y
    }
    if (x === 0 && y === 0) return
    if (Math.abs(y) / H > Math.abs(x) / W) return y < 0 ? 'top' : 'bottom'
    return x < 0 ? 'left' : 'right'
  }
  const input = direction('in')
  const output = direction('out')
  return {
    in: input ?? (output ? opposite[output] : 'left'),
    out: output && output !== input ? output : input ? opposite[input] : 'right',
  }
}

export function anchor(node: Point, side: Side): Point {
  const c = center(node)
  return { x: c.x + normals[side].x * W / 2, y: c.y + normals[side].y * H / 2 }
}

export function curve(a: Point, b: Point, start: Side, end?: Side) {
  const d = Math.min(155, Math.max(28, Math.hypot(a.x - b.x, a.y - b.y) * 0.43))
  const p = { x: a.x + normals[start].x * d, y: a.y + normals[start].y * d }
  const q = end ? { x: b.x + normals[end].x * d, y: b.y + normals[end].y * d } : b
  return {
    path: `M${a.x} ${a.y} C${p.x} ${p.y} ${q.x} ${q.y} ${b.x} ${b.y}`,
    mid: { x: (a.x + b.x + 3 * (p.x + q.x)) / 8, y: (a.y + b.y + 3 * (p.y + q.y)) / 8 },
    angle: Math.atan2(q.y + b.y - p.y - a.y, q.x + b.x - p.x - a.x) * 180 / Math.PI,
  }
}

export const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v))
export const localPoint = (p: Point, view: View) => ({ x: (p.x - view.x) / view.zoom, y: (p.y - view.y) / view.zoom })
export const screenPoint = (p: Point, view: View) => ({ x: p.x * view.zoom + view.x, y: p.y * view.zoom + view.y })

export function zoomAt(view: View, at: Point, scale: number): View {
  const zoom = clamp(scale, 0.16, 2.5)
  const pivot = localPoint(at, view)
  return { x: at.x - pivot.x * zoom, y: at.y - pivot.y * zoom, zoom }
}

export function fit(nodes: FlowNode[], box: Box): View {
  if (!nodes.length) return { x: 0, y: 0, zoom: 1 }
  const left = Math.min(...nodes.map(n => n.x))
  const top = Math.min(...nodes.map(n => n.y))
  const width = Math.max(...nodes.map(n => n.x)) + W - left
  const height = Math.max(...nodes.map(n => n.y)) + H - top
  const zoom = clamp(Math.min((box.width - 64) / width, (box.height - 142) / height), 0.16, 1.15)
  return { x: (box.width - width * zoom) / 2 - left * zoom, y: (box.height - height * zoom) / 2 - top * zoom, zoom }
}
