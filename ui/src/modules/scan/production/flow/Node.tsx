import { useId, useState } from 'react'
import type { CSSProperties, PointerEvent } from 'react'
import {
  AlertCircle, ArrowRight, Box, Check, CheckCircle2, ChevronDown, CircleDashed, Copy,
  FileBox, Funnel, GitMerge, Layers3, Link2Off, LoaderCircle, RotateCcw, Scan,
  ScanLine, SkipForward, Trash2, X,
} from 'lucide-react'
import type { Agent, FlowNode, Graph, Step } from '../types.ts'
import { isPilot } from '../autonomy.ts'
import { defaults, kinds, tools } from './defaults.ts'
import { H, W, canBranch, extra, invalidEdge } from './graph.ts'
import type { Edge, Port, Side } from './graph.ts'

const icons = {
  source: Layers3, scope: Scan, detect: ScanLine, filter: Funnel,
  union: GitMerge, build: Box, check: CheckCircle2, save: FileBox,
}
const states = {
  pending: { label: '待运行', icon: CircleDashed },
  running: { label: '运行中', icon: LoaderCircle },
  done: { label: '已完成', icon: Check },
  failed: { label: '失败', icon: AlertCircle },
  skipped: { label: '已跳过', icon: SkipForward },
}
function duration(ms?: number) {
  if (ms === undefined) return ''
  if (ms < 1000) return `${Math.round(ms)} ms`
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`
  return `${Math.floor(ms / 60000)}m ${Math.floor(ms / 1000) % 60}s`
}
const scaled = (v: unknown, factor: number) => Number((Number(v) * factor).toFixed(3))
function summary({ type, params: p }: FlowNode, count: number) {
  switch (type) {
    case 'source': return '读取项目点云文件'
    case 'scope': return '使用模型视图的选区'
    case 'detect': return `${Array.isArray(p.kinds) ? p.kinds.length : 0} 类构件  ·  ${scaled(p.density, 1000)} mm`
    case 'filter': return `置信度≥${scaled(p.minConfidence, 100)}% · 墙≥${p.minLength} m`
    case 'union': return `${count} 路输入  ·  合并去重`
    case 'build': return `单面墙厚 ${scaled(p.thickness, 1000)} mm`
    case 'check': return `P95≤${scaled(p.tolerance, 1000)} mm · 覆盖≥${scaled(p.minCoverage, 100)}%`
    case 'save': return '生成待审查的模型草稿'
  }
}

interface CardProps {
  node: FlowNode
  agent?: Agent
  step?: Step
  number: number
  selected: boolean
  readOnly: boolean
  incoming: number
  sides: Record<Port, Side>
  invalid?: string
  wired?: Port
  target?: boolean
  onDown: (event: PointerEvent, port?: Port) => void
  onActivate: (port?: Port) => void
}

export function NodeCard(props: CardProps) {
  const { node, agent, step, number, selected, readOnly, sides, wired, invalid, target } = props
  const Icon = icons[node.type]
  const state = step?.state ?? 'pending'
  const Status = states[state].icon
  const time = duration(step?.ms)
  const text = summary(node, props.incoming)
  const percent = Math.round((step?.progress ?? 0) * 100)
  const style = {
    left: node.x, top: node.y, width: W, height: H, '--flow-color': agent?.color ?? '#a7b4c0',
  } as CSSProperties

  return (
    <div data-flow-id={node.id} style={style}
      className={`flow-card flow-${state}${selected ? ' is-selected' : ''}${target ? ' is-target' : ''}`}>
      <button type="button" className="flow-card-body" aria-pressed={selected}
        title={invalid || step?.message || tools[node.type].info}
        onPointerDown={event => props.onDown(event)}
        onClick={event => { if (event.detail === 0) props.onActivate() }}>
        <span className="flow-node-head">
          <span className="flow-glyph"><Icon size={17} strokeWidth={1.8}/></span>
          <strong title={node.label}>{node.label}</strong>
          <span className="flow-order">{String(number).padStart(2, '0')}</span>
        </span>
        <span className="flow-node-summary" title={text}>{text}</span>
        <span className="flow-node-base">
          <span className="flow-person"><i/>{agent?.name ?? node.agent}</span>
          {invalid
            ? <span className="flow-mark flow-warning" title={invalid}><AlertCircle size={12}/>{invalid}</span>
            : <span className="flow-mark" title={states[state].label}>
              <Status size={12} className={state === 'running' ? 'flow-spin' : undefined}/>
              {state === 'running' && percent > 0 ? `${percent}%` : state === 'done' && time ? time : states[state].label}
            </span>}
        </span>
        {state === 'running' && <span className="flow-progress" style={{width: `${percent}%`}}/>}
      </button>
      {(['in', 'out'] as const).map(port => {
        if (port === 'in' ? node.type === 'source' : node.type === 'save') return null
        const name = port === 'in' ? '输入' : '输出'
        return <button type="button" key={port} aria-label={`${node.label}的${name}端口`}
          title={readOnly ? name : `${name}端口 · 单击或拖动连线`}
          className={`flow-socket flow-socket-${port} flow-socket-${sides[port]}${wired === port ? ' is-wired' : ''}`}
          disabled={readOnly} onPointerDown={event => props.onDown(event, port)}
          onClick={event => { if (event.detail === 0) props.onActivate(port) }}/>
      })}
    </div>
  )
}

interface FieldProps {
  label: string
  value: number
  min: number
  max: number
  step?: number
  unit: string
  onChange: (n: number) => void
}

function NumericField({ label, value, min, max, step = 1, unit, onChange }: FieldProps) {
  const [text, setText] = useState<string>()
  const id = useId()
  return <div className="flow-field">
    <label htmlFor={id}>{label}</label>
    <div className="flow-number">
      <input id={id} type="number" value={text ?? value} min={min} max={max} step={step}
        onChange={event => setText(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Enter') event.currentTarget.blur()
          if (event.key === 'Escape') { setText(undefined); event.stopPropagation() }
        }}
        onBlur={event => {
          const n = event.target.valueAsNumber
          setText(undefined)
          if (Number.isFinite(n) && n !== value) onChange(Math.max(min, Math.min(max, n)))
        }}/>
      <span>{unit}</span>
    </div>
  </div>
}

function Parameters({ node, update }: { node: FlowNode; update: (changes: Partial<FlowNode>) => void }) {
  const p = node.params
  const change = (key: string, value: unknown) => update({ params: { ...p, [key]: value } })
  const selected = Array.isArray(p.kinds) ? p.kinds : []
  const field = (name: string, label: string, unit: string, min: number, max: number, step = 1) => {
    const factor = unit === 'mm' ? 1000 : unit === '%' ? 100 : 1
    return <NumericField label={label} value={scaled(p[name], factor)} min={min} max={max} step={step} unit={unit}
      onChange={n => change(name, n / factor)}/>
  }

  return <>
    {(node.type === 'filter' || node.type === 'detect') && <>
      <span className="flow-field-label">构件类别</span>
      <div className="flow-kinds">
        {Object.entries(kinds).map(([id, label]) => {
          const chosen = selected.includes(id)
          return <button type="button" key={id} aria-pressed={chosen} disabled={chosen && selected.length === 1}
            title={chosen && selected.length === 1 ? '至少保留一个类别' : label}
            onClick={() => change('kinds', chosen ? selected.filter(k => k !== id) : [...selected, id])}>
            {label}
          </button>
        })}
      </div>
    </>}
    {node.type === 'detect' && <>
      {field('density', '体素边长', 'mm', 10, 100)}
      <label className="flow-switch">正交约束
        <input type="checkbox" checked={!!p.manhattan} onChange={e => change('manhattan', e.target.checked)}/>
      </label>
    </>}
    {node.type === 'filter' && <>
      {field('minConfidence', '最低置信度', '%', 0, 100)}
      {field('minLength', '最短墙长', 'm', 0, 20, 0.1)}
      <label className="flow-switch" title="跳过单面可见、缺少洞深或边框证据且误差较大的裸洞口">跳过证据不足的洞口
        <input type="checkbox" checked={p.skipWeakOpenings!==false} onChange={e=>change('skipWeakOpenings',e.target.checked)}/>
      </label>
    </>}
    {node.type === 'build' && field('thickness', '单面墙假设厚度', 'mm', 30, 1500)}
    {node.type === 'check' && <>
      {field('tolerance', 'P95 误差上限', 'mm', 1, 300)}
      {field('minCoverage', '最低覆盖率', '%', 0, 100)}
      <label className="flow-field-label" htmlFor="ls-auto-mode">复测后</label>
      <select id="ls-auto-mode" value={String(p.autonomy??'local')} onChange={e=>change('autonomy',e.target.value)}>
        <option value="local">本机自查与试修</option>
        <option value="codex">Codex 协作试修</option>
        <option value="opencode">OpenCode 协作试修</option>
        <option value="off">仅交审，不试修</option>
      </select>
      {p.autonomy!=='off'&&<NumericField label="最多试修" value={Number(p.maxTrials??8)} min={1} max={16} step={1} unit="次"
        onChange={n=>change('maxTrials',Math.round(n))}/>}
      {isPilot(p.autonomy)&&<small>执行前需确认发送复测摘要。原始点云留在本机。</small>}
    </>}
  </>
}

interface InspectorProps {
  graph: Graph
  node: FlowNode
  step?: Step
  agents: Agent[]
  readOnly: boolean
  onClose: () => void
  update: (changes: Partial<FlowNode>) => void
  onDuplicate: () => void
  onDelete: () => void
  onDisconnect: (edge: Edge) => void
  onConnect: (edge: Edge) => void
}

export function Inspector(props: InspectorProps) {
  const { node, step, agents, graph, readOnly, update } = props
  const Icon = icons[node.type]
  const allowed = agents.filter(a => a.tools.includes(node.type))
  const [name, setName] = useState<string>()
  const agent = allowed.find(a => a.id === node.agent)
  const hasParams = Object.keys(defaults(node.type)).length > 0
  const links = graph.edges.filter(e => e.from === node.id || e.to === node.id)
  const adjacent = (e: Edge) => graph.nodes.find(n => n.id === (node.id === e.from ? e.to : e.from))
  const candidates = graph.nodes.flatMap(n => {
    const edge = { from: n.id, to: node.id }
    return invalidEdge(graph, edge) ? [] : [{ edge, label: n.label }]
  })

  return <aside className="flow-inspector flow-glass" aria-label="节点设置" data-flow-panel>
    <header>
      <Icon size={16}/><strong>{tools[node.type].label}</strong>
      <button type="button" className="flow-icon" title="关闭设置 (Esc)" aria-label="关闭设置" onClick={props.onClose}><X size={16}/></button>
    </header>
    <div className="flow-scroll">
      <p>{tools[node.type].info}</p>
      {step && <div className={`flow-result flow-${step.state}`} role="status">
        <strong>{states[step.state].label}</strong><span>{duration(step.ms)}</span>
        {step.message && <p>{step.message}</p>}
      </div>}
      <fieldset disabled={readOnly}>
        <label className="flow-control">节点名称
          <input type="text" value={name ?? node.label} maxLength={32} onChange={e => setName(e.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur()
              if (event.key === 'Escape') { setName(undefined); event.stopPropagation() }
            }}
            onBlur={event => {
              const label = event.target.value.trim()
              setName(undefined)
              if (label && label !== node.label) update({ label })
            }}/>
        </label>
        <label className="flow-control">执行 Agent
          <span className="flow-select">
            <select value={node.agent} onChange={e => update({ agent: e.target.value })}>
              {!agent && <option value={node.agent} disabled>请选择有权限的 Agent</option>}
              {allowed.map(a => <option value={a.id} key={a.id}>{a.name} · {a.role}</option>)}
            </select>
            <ChevronDown size={14}/>
          </span>
        </label>
        {hasParams && <>
          <div className="flow-section">
            <span>参数</span>
            {!readOnly && <button type="button" title="恢复本节点默认参数" onClick={() => update({ params: defaults(node.type) })}>
              <RotateCcw size={12}/>重置
            </button>}
          </div>
          <Parameters node={node} update={update}/>
        </>}
        <div className="flow-section">连线</div>
        {!links.length && <p>尚未连接</p>}
        {links.map(edge => {
          const other = adjacent(edge)
          const incoming = edge.to === node.id
          return <div className="flow-link" key={`${edge.from}→${edge.to}`}>
            <span>{incoming ? '输入' : '输出'}</span>
            <ArrowRight size={13}/><span title={other?.id}>{other?.label}</span>
            {!readOnly && <button type="button" className="flow-icon" title={`断开与${other?.label}的连接`}
              onClick={() => props.onDisconnect(edge)}><Link2Off size={13}/></button>}
          </div>
        })}
        {!readOnly && !!candidates.length && <div className="flow-select">
          <select value="" aria-label="添加上游输入" onChange={e => props.onConnect({ from: e.target.value, to: node.id })}>
            <option value="" disabled>＋ 连接上游节点</option>
            {candidates.map(({ edge, label }) => <option key={edge.from} value={edge.from}>{label} · {edge.from}</option>)}
          </select>
          <ChevronDown size={14}/>
        </div>}
      </fieldset>
      {!readOnly && canBranch(node.type) && <p>拖动输出端口可创建分支。多路候选可通过「合并候选」接入建模节点。</p>}
    </div>
    {!readOnly && extra(node.type) && <footer>
      <button type="button" onClick={props.onDuplicate} disabled={graph.nodes.length >= 32} title="复制并复用参数 (Ctrl+D)"><Copy size={14}/>复制节点</button>
      <button type="button" className="flow-danger" onClick={props.onDelete} title="删除节点 (Delete)"><Trash2 size={14}/>删除</button>
    </footer>}
  </aside>
}
