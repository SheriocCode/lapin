import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent, PointerEvent } from 'react'
import {
  ChevronDown, Copy, Funnel, GitFork, GitMerge, Keyboard, LayoutGrid, Link2Off, Maximize,
  Minus, Plus, Redo2, Undo2, Workflow, X,
} from 'lucide-react'
import type { FlowNode, FlowProps, Graph } from '../types.ts'
import { makeGraph, newNode } from './defaults.ts'
import {
  H, W, anchor, arrange, canBranch, center, clamp, curve, detach, displayOrder, extra, fit,
  invalidEdge, localPoint, ports, sameEdge, screenPoint, spareSpot, zoomAt,
} from './graph.ts'
import type { Box, Edge, Point, Port, View } from './graph.ts'
import { Inspector, NodeCard } from './Node.tsx'
import './flow.css'

type Wire = { node: string; port: Port; at: Point; over?: string }
type Drag = { pointerId: number; start: Point } & (
  | { type: 'pan'; view: View }
  | { type: 'move'; node: FlowNode }
  | { type: 'wire' }
)
type History = { past: Graph[]; future: Graph[] }
const midpoint = (box: Box) => ({ x: box.width / 2, y: box.height / 2 })
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
const edgeTo = (wire: Wire, id: string) => wire.port === 'out'
  ? { from: wire.node, to: id } : { from: id, to: wire.node }
const shortId = (type: string) => type + '-' + crypto.randomUUID().slice(0, 8)
const eventPoint = (el: HTMLElement, event: { clientX: number; clientY: number }) => {
  const rect = el.getBoundingClientRect()
  return { x: event.clientX - rect.left, y: event.clientY - rect.top }
}
const keyMap = [
  ['平移画布', '拖动空白 / 中键'], ['缩放画布', '滚轮 / ＋ －'], ['适应画布', 'F'],
  ['移动节点', '方向键'], ['复制节点', 'Ctrl D'], ['删除节点或连线', 'Delete'],
  ['撤销 / 重做', 'Ctrl Z / Ctrl Y'], ['取消操作', 'Esc'],
]

function nodeIssue(graph: Graph, node: FlowNode) {
  const inputs = graph.edges.filter(e => e.to === node.id).length
  if (node.type === 'union' && inputs < 2) return '需多路输入'
  if (node.type !== 'source' && !inputs) return '缺少输入'
  if (node.type !== 'save' && !graph.edges.some(e => e.from === node.id)) return '缺少输出'
}

export default function Flow({ graph, onChange, readOnly, steps, agents, active, onSelect }: FlowProps) {
  const root = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag>()
  const space = useRef(false)
  const [box, setBox] = useState<Box>({ width: 0, height: 0 })
  const [view, setView] = useState<View>({ x: 0, y: 0, zoom: 1 })
  const [selection, setSelection] = useState<string>()
  const [edge, setEdge] = useState<Edge>()
  const [wire, setWire] = useState<Wire>()
  const [moving, setMoving] = useState<FlowNode>()
  const [panning, setPanning] = useState(false)
  const [menu, setMenu] = useState<'add' | 'keys'>()
  const [toast, setToast] = useState('')
  const [history, setHistory] = useState<History>({ past: [], future: [] })
  const previous = useRef(graph)
  const viewport = useRef(box)
  const inspectorView = useRef<{ before: View; after: View }>()
  const timer = useRef<number>()
  const focus = () => root.current?.focus({ preventScroll: true })
  const selected = graph.nodes.find(n => n.id === selection)
  const order = useMemo(() => displayOrder(graph), [graph])
  const rendered = useMemo(() => moving
    ? { ...graph, nodes: graph.nodes.map(n => n.id === moving.id ? moving : n) }
    : graph, [graph, moving])
  const layout = useMemo(() => {
    const nodes = new Map(rendered.nodes.map(n => [n.id, { ...n, sides: ports(n, rendered) }]))
    const links = rendered.edges.flatMap(e => {
      const a = nodes.get(e.from), b = nodes.get(e.to)
      if (!a || !b) return []
      const route = curve(anchor(a, a.sides.out), anchor(b, b.sides.in), a.sides.out, b.sides.in)
      return [{ ...route, ...e, canInsert: canBranch(a.type) }]
    })
    return { nodes, links }
  }, [rendered])
  const link = edge && layout.links.find(l => sameEdge(l, edge))
  const origin = wire && layout.nodes.get(wire.node)
  const activeWire = wire && origin && curve(anchor(origin, origin.sides[wire.port]), wire.at, origin.sides[wire.port])
  const nodes = Array.from(layout.nodes.values())
  const visibleBox = { ...box, width: box.width - (selected && box.width > 540 ? 306 : 0) }

  function inform(message: string) {
    setToast(message)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setToast(''), 3000)
  }

  useEffect(() => () => window.clearTimeout(timer.current), [])
  useLayoutEffect(() => {
    const el = root.current!
    const update = () => {
      if (el.clientWidth && el.clientHeight) setBox({ width: el.clientWidth, height: el.clientHeight })
    }
    const observer = new ResizeObserver(update)
    observer.observe(el)
    update()
    const wheel = (event: WheelEvent) => {
      if ((event.target as Element).closest('[data-flow-panel]')) return
      event.preventDefault()
      const pos = eventPoint(el, event)
      const amount = event.deltaY * (event.deltaMode === 1 ? 16 : 1)
      setView(v => zoomAt(v, pos, v.zoom * Math.exp(clamp(-amount * .0018, -.36, .36))))
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => {
      observer.disconnect()
      el.removeEventListener('wheel', wheel)
    }
  }, [])

  useLayoutEffect(() => {
    const replaced = previous.current !== graph && JSON.stringify(previous.current) !== JSON.stringify(graph)
    previous.current = graph
    if (replaced || viewport.current.width !== box.width || viewport.current.height !== box.height) {
      viewport.current = box
      setView(fit(graph.nodes, box))
    }
    if (replaced) {
      setHistory({ past: [], future: [] })
      setSelection(undefined)
      setMenu(undefined)
      setEdge(undefined)
    }
    if (replaced || readOnly) {
      drag.current = undefined
      setMoving(undefined)
      setPanning(false)
      setWire(undefined)
    }
  }, [box, graph, readOnly])

  function choose(id?: string) {
    if (!id && inspectorView.current) {
      if (inspectorView.current.after === view) setView(inspectorView.current.before)
      inspectorView.current = undefined
    }
    setSelection(id)
    setEdge(undefined)
    setMenu(undefined)
    setWire(undefined)
    onSelect?.(id)
  }

  function reveal(node: FlowNode, initial: View = view) {
    if (box.width <= 540) return
    const pos = screenPoint(center(node), initial)
    const padX = W * initial.zoom / 2 + 24
    const padY = H * initial.zoom / 2 + 72
    const x = clamp(pos.x, padX, Math.max(padX, box.width - 306 - padX))
    const y = clamp(pos.y, padY, Math.max(padY, box.height - padY))
    const after = { ...initial, x: initial.x + x - pos.x, y: initial.y + y - pos.y }
    const before = inspectorView.current?.after === initial ? inspectorView.current.before : initial
    inspectorView.current = { before, after }
    setView(after)
  }

  function edit(next: Graph) {
    if (readOnly || JSON.stringify(next) === JSON.stringify(graph)) return
    setHistory({ past: [...history.past.slice(-59), graph], future: [] })
    previous.current = next
    onChange(next)
    setEdge(undefined)
    setWire(undefined)
    setMenu(undefined)
  }

  function travel(back: boolean) {
    const { past, future } = history
    const next = back ? past.at(-1) : future[0]
    if (!next || readOnly) return
    setHistory(back
      ? { past: past.slice(0, -1), future: [graph, ...future] }
      : { past: [...past, graph], future: future.slice(1) })
    previous.current = next
    choose(next.nodes.find(n => n.id === selection)?.id)
    onChange(next)
    focus()
  }

  function patch(node: FlowNode, changes: Partial<FlowNode>) {
    edit({ ...graph, nodes: graph.nodes.map(n => n.id === node.id ? { ...n, ...changes } : n) })
  }

  function remove() {
    if (readOnly) return
    if (edge) disconnect(edge)
    else if (selected) {
      if (!extra(selected.type)) return inform('保留必要节点，可在节点设置中调整参数')
      edit(detach(graph, selected.id))
      choose()
      focus()
    }
  }

  function disconnect(e: Edge) {
    edit({ ...graph, edges: graph.edges.filter(l => !sameEdge(l, e)) })
  }

  function connect(e: Edge) {
    if (readOnly) return
    const error = invalidEdge(graph, e)
    setWire(undefined)
    if (error) return inform(error)
    edit({ ...graph, edges: [...graph.edges, e] })
  }

  function organize(next: Graph) {
    const result = arrange(next)
    choose()
    edit(result)
    setView(fit(result.nodes, box))
    focus()
  }

  const candidateEdge = selected && canBranch(selected.type) && graph.edges.find(e => e.from === selected.id)
  const build = graph.nodes.find(n => n.type === 'build')
  const insertion = link?.canInsert ? link
    : candidateEdge || graph.edges.find(e => e.to === build?.id)

  function add(type: 'filter' | 'union', mode: 'insert' | 'duplicate' | 'branch' = 'insert') {
    if (readOnly || graph.nodes.length >= 32) return inform('工作流最多支持 32 个节点')
    const copy = mode === 'duplicate' && selected && extra(selected.type) ? selected : undefined
    const id = shortId(type)
    const node = copy
      ? { ...copy, id, label: copy.label.slice(0, 28) + ' 副本', params: structuredClone(copy.params) }
      : newNode(type, agents, id)
    const next = { nodes: [...graph.nodes, node], edges: [...graph.edges] }
    let shouldArrange = true
    if (mode === 'branch' && insertion) {
      const { from, to } = insertion
      const existing = layout.nodes.get(to)
      const split = layout.nodes.get(from)
      const input = split?.type === 'filter' ? graph.edges.find(e => e.to === from)?.from : from
      if (!input) return inform('请先连接筛选节点的输入')
      if (existing?.type === 'union') {
        next.edges.push({ from: input, to: id }, { from: id, to })
      } else {
        if (graph.nodes.length > 30) return inform('创建分支需增加筛选与合并节点，最多支持 32 个节点')
        const merge = newNode('union', agents, shortId('union'))
        next.nodes.push(merge)
        next.edges = next.edges.filter(e => !sameEdge(e, insertion))
        next.edges.push({ from: input, to: id }, { from: id, to: merge.id }, { from, to: merge.id }, { from: merge.id, to })
      }
    } else if (!copy && insertion) {
      next.edges = next.edges.filter(e => !sameEdge(e, insertion))
      next.edges.push({ from: insertion.from, to: id }, { from: id, to: insertion.to })
      if (type === 'union') {
        const dangling = graph.nodes.filter(n => canBranch(n.type) && !graph.edges.some(e => e.from === n.id))
        for (const n of dangling) {
          const e = { from: n.id, to: id }
          if (!invalidEdge(next, e)) next.edges.push(e)
        }
      }
    } else {
      const at = copy ? { x: copy.x, y: copy.y + H + 36 } : localPoint(midpoint(visibleBox), view)
      Object.assign(node, spareSpot(graph.nodes, at))
      shouldArrange = false
      if (copy) {
        for (const prev of graph.edges.filter(e => e.to === copy.id)) {
          const incoming = { from: prev.from, to: id }
          if (!invalidEdge(next, incoming)) next.edges.push(incoming)
        }
        for (const out of graph.edges.filter(e => e.from === copy.id)) {
          const outgoing = { from: id, to: out.to }
          if (!invalidEdge(next, outgoing)) next.edges.push(outgoing)
        }
      }
    }
    const result = shouldArrange ? arrange(next) : next
    if (result.edges.length > 96) return inform('工作流最多支持 96 条连线')
    const added = result.nodes.find(n => n.id === id)!
    edit(result)
    choose(id)
    const initial = shouldArrange ? fit(result.nodes, box) : view
    if (box.width <= 540) setView(initial)
    else reveal(added, initial)
    if (nodeIssue(result, added)) inform(type === 'union' ? '请连接至少两路候选输入' : '请补全新节点的连线')
    focus()
  }

  function activate(node: FlowNode, port?: Port) {
    if (wire && !readOnly) {
      if (node.id === wire.node) setWire(undefined)
      else if (wire.port === port) { setWire(undefined); inform('请选择另一端的输入或输出端口') }
      else connect(edgeTo(wire, node.id))
    } else if (port && !readOnly) {
      setMenu(undefined)
      setEdge(undefined)
      const side = layout.nodes.get(node.id)!.sides[port]
      setWire({ node: node.id, port, at: anchor(node, side) })
    } else {
      choose(node.id)
      reveal(node)
    }
  }

  function pointerDown(event: PointerEvent, node?: FlowNode, port?: Port) {
    if (event.button > 1 || drag.current || (event.target as Element).closest('[data-flow-panel]')) return
    const el = root.current!
    const start = eventPoint(el, event)
    const base = { start, pointerId: event.pointerId }
    event.stopPropagation()
    event.preventDefault()
    focus()
    setMenu(undefined)
    setToast('')
    if (event.button === 1 || space.current || !node) {
      setWire(undefined)
      drag.current = { ...base, type: 'pan', view }
      setPanning(true)
    } else if (wire) {
      activate(node, port)
      return
    } else if (port && !readOnly) {
      setEdge(undefined)
      setWire({ node: node.id, port, at: localPoint(start, view) })
      drag.current = { ...base, type: 'wire' }
    } else {
      drag.current = { ...base, type: 'move', node }
    }
    el.setPointerCapture(event.pointerId)
  }

  function pointerMove(event: PointerEvent) {
    const d = drag.current
    if ((!d && !wire) || (d && d.pointerId !== event.pointerId)) return
    const point = eventPoint(root.current!, event)
    if (wire) {
      const target = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-flow-id]')
      setWire({ ...wire, at: localPoint(point, view), over: target?.dataset.flowId })
    }
    if (!d) return
    const dx = point.x - d.start.x, dy = point.y - d.start.y
    if (d.type === 'pan') setView({ ...view, x: d.view.x + dx, y: d.view.y + dy })
    if (d.type === 'move' && !readOnly && (moving || distance(point, d.start) > 3)) {
      const snap = event.altKey ? 1 : 4
      setMoving({
        ...d.node,
        x: Math.round((d.node.x + dx / view.zoom) / snap) * snap,
        y: Math.round((d.node.y + dy / view.zoom) / snap) * snap,
      })
    }
  }

  function cancelDrag() {
    if (drag.current && root.current?.hasPointerCapture(drag.current.pointerId))
      root.current.releasePointerCapture(drag.current.pointerId)
    drag.current = undefined
    setPanning(false)
    setMoving(undefined)
  }

  function pointerUp(event: PointerEvent) {
    const d = drag.current
    if (!d || d.pointerId !== event.pointerId) return
    const point = eventPoint(root.current!, event)
    const isClick = distance(point, d.start) < 4
    cancelDrag()
    if (d.type === 'pan' && isClick && event.button === 0 && !space.current) choose()
    if (d.type === 'move') {
      if (moving && !readOnly) patch(moving, { x: moving.x, y: moving.y })
      else if (isClick) activate(d.node)
    }
    if (d.type === 'wire' && wire && !isClick) {
      const target = document.elementFromPoint(event.clientX, event.clientY)
      const other = target?.closest<HTMLElement>('[data-flow-id]')
      if (target?.closest('.flow-socket-' + wire.port)) {
        setWire(undefined)
        inform('请连接一个输出和一个输入端口')
      } else if (other?.dataset.flowId) connect(edgeTo(wire, other.dataset.flowId))
      else setWire(undefined)
    }
  }

  function zoom(scale: number) {
    setView(v => zoomAt(v, midpoint(visibleBox), scale))
  }

  function keyDown(event: KeyboardEvent) {
    const key = event.key.toLowerCase()
    const field = (event.target as Element).closest('input, select, textarea, [contenteditable=true]')
    if (key === 'escape') {
      event.preventDefault()
      if (drag.current || wire) { cancelDrag(); setWire(undefined) }
      else if (menu) setMenu(undefined)
      else { choose(); focus() }
      return
    }
    if (field || drag.current) return
    const cmd = event.ctrlKey || event.metaKey
    if (event.code === 'Space' && event.target === root.current) {
      space.current = true
      event.preventDefault()
      return
    }
    if (cmd && (key === 'z' || key === 'y')) travel(key === 'z' && !event.shiftKey)
    else if (cmd && key === 'd' && selected && extra(selected.type)) add(selected.type === 'filter' ? 'filter' : 'union', 'duplicate')
    else if (cmd) return
    else if (key === 'delete' || key === 'backspace') remove()
    else if (key === '+' || key === '=') zoom(view.zoom * 1.2)
    else if (key === '-') zoom(view.zoom / 1.2)
    else if (key === '1') zoom(1)
    else if (key === 'f' || key === '0') setView(fit(graph.nodes, visibleBox))
    else if (key === '?') setMenu(menu === 'keys' ? undefined : 'keys')
    else if (key.startsWith('arrow')) {
      const step = event.shiftKey ? 32 : 4
      const dx = key === 'arrowleft' ? -step : key === 'arrowright' ? step : 0
      const dy = key === 'arrowup' ? -step : key === 'arrowdown' ? step : 0
      if (selected && !readOnly) patch(selected, { x: selected.x + dx, y: selected.y + dy })
      else setView(v => ({ ...v, x: v.x - dx * 4, y: v.y - dy * 4 }))
    } else return
    event.preventDefault()
    event.stopPropagation()
  }

  const size = 22 * view.zoom * (view.zoom < .5 ? 2 : 1)
  const anchorPos = link && screenPoint(link.mid, view)
  const selectedId = moving?.id ?? selection ?? active
  // With both native docks open a fitted graph can be under 50%. Keep labels
  // legible without changing the graph's coordinates or moving the ports.
  const detail = view.zoom < .52 ? 'label' : view.zoom < .72 ? 'compact' : view.zoom < .95 ? 'reduced' : undefined

  return <div ref={root} className={`flow${panning ? ' flow-panning' : ''}${wire ? ' flow-wiring' : ''}${moving ? ' flow-moving' : ''}`}
    tabIndex={0} role="region" aria-label="工作流画布" data-flow-detail={detail} style={{
      '--flow-scale': clamp(1 / view.zoom, 1, 2.6),
      backgroundSize: `${size}px ${size}px`, backgroundPosition: `${view.x}px ${view.y}px`,
    } as CSSProperties}
    onPointerDown={event => pointerDown(event)} onPointerMove={pointerMove} onPointerUp={pointerUp}
    onPointerCancel={() => { cancelDrag(); setWire(undefined) }} onKeyDown={keyDown}
    onKeyUp={event => { if (event.code === 'Space') space.current = false }}
    onBlur={() => { space.current = false }}>
    <div className="flow-world" style={{
      transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`, visibility: box.width ? 'visible' : 'hidden',
    }}>
      <svg className="flow-wires" aria-hidden="true">
        {layout.links.map(route => {
          const { from, to, path, mid, angle } = route
          const highlighted = link === route || from === selectedId || to === selectedId
          const state = steps[to]?.state
          return <g key={`${from}→${to}`}
            className={`flow-edge${highlighted ? ' is-on' : ''}${state ? ' flow-edge-' + state : ''}`}
            onPointerDown={event => {
              if (event.button !== 0 || readOnly || space.current) return
              event.stopPropagation()
              focus()
              choose()
              setEdge({ from, to })
            }}>
            <path className="flow-line" d={path}/>
            <path className="flow-arrow" d="M-3.5 -4 L1.5 0 L-3.5 4"
              transform={`translate(${mid.x} ${mid.y}) rotate(${angle})`}/>
            {!readOnly && <path className="flow-hit" d={path}/>}
          </g>
        })}
        {activeWire && <path className="flow-line flow-wire" d={activeWire.path}/>}
      </svg>
      {nodes.map((node, i) => {
        const agent = agents.find(a => a.id === node.agent)
        const invalid = !agent?.tools.includes(node.type) ? '无权限' : nodeIssue(graph, node)
        return <NodeCard key={node.id} node={node} number={order.get(node.id) ?? i + 1} agent={agent} invalid={invalid}
          step={steps[node.id]} readOnly={readOnly} selected={selectedId === node.id}
          incoming={graph.edges.filter(e => e.to === node.id).length} sides={node.sides}
          wired={wire?.node === node.id ? wire.port : undefined}
          target={wire?.over === node.id && !invalidEdge(graph, edgeTo(wire, node.id))}
          onDown={(event, port) => pointerDown(event, node, port)}
          onActivate={port => activate(node, port)}/>
      })}
    </div>

    {!readOnly && graph.nodes.length > 0 && <div className="flow-tools flow-glass" data-flow-panel>
      <button type="button" className="flow-add" aria-expanded={menu === 'add'} onClick={() => setMenu(menu === 'add' ? undefined : 'add')}>
        <Plus size={16}/>添加节点<ChevronDown size={13}/>
      </button>
      <i/>
      <button type="button" className="flow-icon" title="撤销 (Ctrl+Z)" disabled={!history.past.length} onClick={() => travel(true)}><Undo2 size={15}/></button>
      <button type="button" className="flow-icon" title="重做 (Ctrl+Y)" disabled={!history.future.length} onClick={() => travel(false)}><Redo2 size={15}/></button>
      <i/>
      <button type="button" className="flow-icon" title="自动布局" onClick={() => organize(graph)}><LayoutGrid size={15}/></button>
      {menu === 'add' && <div className="flow-menu flow-glass">
        <button type="button" onClick={() => add('filter')} disabled={nodes.length >= 32}><Funnel size={16}/>筛选候选</button>
        <button type="button" onClick={() => add('union')} disabled={nodes.length >= 32}><GitMerge size={16}/>合并候选</button>
        <button type="button" onClick={() => add('filter', 'branch')} disabled={!insertion || nodes.length >= 32}><GitFork size={16}/>并行筛选并合并</button>
        {selected && extra(selected.type) && <button type="button" disabled={nodes.length >= 32}
          onClick={() => add(selected.type === 'filter' ? 'filter' : 'union', 'duplicate')}><Copy size={16}/>复制所选节点</button>}
      </div>}
    </div>}
    {!nodes.length && <div className="flow-empty" data-flow-panel>
      <Workflow size={32}/><strong>画布为空</strong>
      {!readOnly && <button type="button" onClick={() => organize(makeGraph(agents))}>载入标准工作流</button>}
    </div>}
    {anchorPos && link && !readOnly && !moving && <div className="flow-edge-tools flow-glass" data-flow-panel
      style={{ left: clamp(anchorPos.x, 116, box.width - 116), top: clamp(anchorPos.y - 42, 74, box.height - 60) }}>
      {link.canInsert && <>
        <button type="button" onClick={() => add('filter')} title="在这条连线上插入筛选节点"><Funnel size={13}/>筛选</button>
        <button type="button" onClick={() => add('union')} title="在这条连线上插入合并节点"><GitMerge size={13}/>合并</button>
        <i/>
      </>}
      <button type="button" className="flow-danger" onClick={() => disconnect(link)}><Link2Off size={13}/>断开</button>
    </div>}

    <div className="flow-zoom flow-glass" data-flow-panel>
      <button type="button" className="flow-icon" title="缩小 (-)" onClick={() => zoom(view.zoom / 1.2)} disabled={view.zoom <= .16}><Minus size={15}/></button>
      <button type="button" className="flow-ratio" title="还原至 100% (1)" onClick={() => zoom(1)}>{Math.round(view.zoom * 100)}%</button>
      <button type="button" className="flow-icon" title="放大 (+)" onClick={() => zoom(view.zoom * 1.2)} disabled={view.zoom >= 2.5}><Plus size={15}/></button>
      <i/>
      <button type="button" className="flow-icon" title="适应画布 (F)" onClick={() => setView(fit(nodes, visibleBox))}><Maximize size={14}/></button>
      <button type="button" className="flow-icon" title="快捷键 (?)" aria-expanded={menu === 'keys'} onClick={() => setMenu(menu === 'keys' ? undefined : 'keys')}>
        <Keyboard size={16}/>
      </button>
      {menu === 'keys' && <div className="flow-keys flow-glass">
        <header><strong>画布快捷键</strong><button type="button" className="flow-icon" title="关闭快捷键" onClick={() => setMenu(undefined)}><X size={14}/></button></header>
        {keyMap.map(([label, key]) => <div key={key}><span>{label}</span><kbd>{key}</kbd></div>)}
      </div>}
    </div>

    {selected && <Inspector key={selected.id} graph={graph} node={selected} step={steps[selected.id]} agents={agents}
      readOnly={readOnly} onClose={() => { choose(); focus() }} update={changes => patch(selected, changes)}
      onDuplicate={() => add(selected.type === 'filter' ? 'filter' : 'union', 'duplicate')}
      onDelete={remove} onDisconnect={disconnect} onConnect={connect}/>}
    {(toast || wire) && <div className="flow-toast flow-glass" role="status">
      {toast || (wire?.port === 'out' ? '选择下游节点，按 Esc 取消' : '选择上游节点，按 Esc 取消')}
    </div>}
  </div>
}
