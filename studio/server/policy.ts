import type { Agent, Box, Change, FlowNode, Graph, Kind, ToolType } from '../../ui/src/modules/scan/production/types.ts'
import { kinds, tools } from '../../ui/src/modules/scan/production/flow/defaults.ts'
import { isPilot } from '../../ui/src/modules/scan/production/autonomy.ts'

export const builtin: Agent[] = [
  { id: 'lead', name: '项目统筹', role: '拆解任务 · 整理交付', color: '#66e4ca', tools: ['source', 'scope', 'filter', 'union', 'save'],
    instructions: '按用户指定的范围拆分任务。汇总异常并提交草稿，禁止自动批准。' },
  { id: 'survey', name: '测绘工程师', role: '点云索引 · 分区采样', color: '#86baff', tools: ['source', 'scope', 'detect', 'filter'],
    instructions: '使用原始测量坐标，先检查范围与点密度。' },
  { id: 'architect', name: '建筑建模师', role: '构件识别 · 原生建模', color: '#b99afa', tools: ['detect', 'filter', 'union', 'build'],
    instructions: '保留宿主墙与洞口关系，标明推测的墙厚。' },
  { id: 'structure', name: '结构建模师', role: '梁柱候选 · 高程核对', color: '#96c991', tools: ['detect', 'filter', 'union', 'build'],
    instructions: '梁柱是几何候选，不能推断结构用途。对未观察到顶面的柱保留复核标记。' },
  { id: 'quality', name: '质量审查员', role: '证据筛选 · 偏差复测', color: '#f1ba79', tools: ['filter', 'union', 'check', 'save'],
    instructions: '结合覆盖率、P95 和单面观测标注需要人工复核的构件。' },
]

export class Problem extends Error {
  status: number
  constructor(message: string, status = 400) {
    super(message)
    this.status = status
  }
}
export function insist(test: unknown, message: string, status = 400): asserts test {
  if (!test) throw new Problem(message, status)
}
export const record = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x)
export function string(x: unknown, limit = 200, name = '名称') {
  insist(typeof x === 'string' && x.trim().length && x.length <= limit, name + '需为 1–' + limit + ' 个字符')
  return x.trim()
}
export function between(x: unknown, lo: number, hi: number, name: string) {
  insist(typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi, name + '应在 ' + lo + ' 到 ' + hi + ' 之间')
  return x
}
export function validateBox(box: Box, bounds: Box) {
  insist(Array.isArray(box) && box.length === 6 && box.every(Number.isFinite), '请指定六个有效的范围坐标')
  for (let i = 0; i < 3; i++) {
    insist(box[i + 3] - box[i] > .04 && box[i] < bounds[i + 3] && box[i + 3] > bounds[i], '区域无效或完全位于点云范围外')
  }
  return box
}
export function validateAgent(agent: Agent): Agent {
  insist(record(agent) && Array.isArray(agent.tools) && agent.tools.length <= 8 && agent.tools.length &&
    agent.tools.every(t => Object.hasOwn(tools, t)), '角色必须具有有效工具权限')
  insist(/^#[a-f0-9]{6}$/i.test(agent.color), '请选择有效颜色')
  return { id: agent.id, name: string(agent.name, 18), role: string(agent.role, 50,'职责'), color: agent.color,
    tools: [...new Set(agent.tools)], instructions: agent.instructions ? string(agent.instructions, 500,'指令') : '' }
}
export function kindsParam(value: unknown): Kind[] {
  insist(Array.isArray(value) && value.length && value.length <= 7 &&
    value.every(v => typeof v === 'string' && Object.hasOwn(kinds, v)), '请至少保留一种有效的构件类别')
  return [...new Set(value)] as Kind[]
}
function parameters(n: FlowNode) {
  const p = n.params
  insist(record(p), '缺少节点参数')
  if (n.type === 'detect') {
    kindsParam(p.kinds)
    between(p.density, .01, .1, '体素边长')
    insist(typeof p.manhattan === 'boolean', '正交约束应为开关')
  }
  if (n.type === 'filter') {
    kindsParam(p.kinds)
    between(p.minConfidence, 0, 1, '最低置信度')
    between(p.minLength, 0, 20, '最短墙长')
    insist(p.skipWeakOpenings===undefined || typeof p.skipWeakOpenings==='boolean','洞口筛选设置无效')
  }
  if (n.type === 'build') between(p.thickness, .03, 1.5, '单面墙厚度')
  if (n.type === 'check') {
    between(p.tolerance, .001, .3, 'P95 容差')
    between(p.minCoverage, 0, 1, '最低覆盖率')
    insist(p.autonomy===undefined || p.autonomy==='off' || p.autonomy==='local' || isPilot(p.autonomy),'自动复核方式无效')
    if(p.maxTrials!==undefined)insist(Number.isInteger(between(p.maxTrials,1,16,'试修次数')),'试修次数需为整数')
  }
}
const next: Record<ToolType, ToolType[]> = {
  source: ['scope'], scope: ['detect'], detect: ['filter','union','build'],
  filter: ['filter','union','build'], union: ['filter','union','build'],
  build: ['check'], check: ['save'], save: [],
}
// The client supplies a plan, never an executable command, file name or approval.
export function schedule(graph: Graph, agents: Agent[]) {
  insist(graph && Array.isArray(graph.nodes) && graph.nodes.length <= 32 &&
    Array.isArray(graph.edges) && graph.edges.length <= 96, '工作流不完整，或超过 32 个节点')
  const map = new Map<string, FlowNode>()
  const inputs = new Map<string, string[]>()
  const outputs = new Map<string, string[]>()
  for (const n of graph.nodes) {
    insist(n && typeof n.id === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(n.id) &&
      !Object.hasOwn(Object.prototype, n.id) && !map.has(n.id) && Object.hasOwn(next,n.type), '节点 ID 或类型不合法')
    string(n.label,32,'节点名')
    insist(Number.isFinite(n.x) && Number.isFinite(n.y), '节点坐标无效')
    insist(agents.some(a => a.id === n.agent && a.tools.includes(n.type)), '请给「' + n.label + '」分配具有对应权限的角色')
    parameters(n)
    map.set(n.id,n)
    inputs.set(n.id,[])
    outputs.set(n.id,[])
  }
  for (const type of ['source','scope','detect','build','check','save'] as const)
    insist(graph.nodes.filter(n => n.type === type).length === 1, '需且仅需一个「' + tools[type].label + '」节点')
  for (const edge of graph.edges) {
    const from = map.get(edge?.from), to = map.get(edge?.to)
    insist(from && to && next[from.type].includes(to.type) && !inputs.get(to.id)!.includes(from.id),
      '节点连线重复或数据类型不匹配')
    inputs.get(to.id)!.push(from.id)
    outputs.get(from.id)!.push(to.id)
  }
  for (const n of graph.nodes) {
    const count = inputs.get(n.id)!.length
    insist((n.type === 'source' ? count === 0 : n.type === 'union' ? count >= 2 : count === 1)
      && (n.type === 'save' || outputs.get(n.id)!.length), '请补全「' + n.label + '」的连线')
  }
  const queue = graph.nodes.filter(n => n.type === 'source')
  const done = new Set<string>()
  for (const node of queue) {
    done.add(node.id)
    for (const id of outputs.get(node.id)!)
      if (inputs.get(id)!.every(x => done.has(x))) queue.push(map.get(id)!)
  }
  insist(done.size === graph.nodes.length,'工作流中有循环或不可达节点')
  return { queue, inputs }
}
export function validateChanges(raw: unknown) {
  insist(record(raw) && Object.keys(raw).length <= 5000, '修改条目超出范围')
  const result: Record<string,Change> = {}
  for (const [key,change] of Object.entries(raw)) {
    insist(/^[a-zA-Z0-9-]{1,80}$/.test(key) && !Object.hasOwn(Object.prototype,key) && record(change), '构件标识无效')
    const v: Change = {}
    if (change.omit !== undefined) { insist(typeof change.omit === 'boolean','无效排除操作'); v.omit = change.omit }
    if (change.regularize !== undefined) {
      insist(typeof change.regularize==='boolean','板边规整开关无效')
      if(change.regularize)v.regularize=true
    }
    if (change.thickness !== undefined) v.thickness = between(change.thickness,.03,1.5,'墙厚')
    if (change.kind !== undefined) {
      insist(typeof change.kind==='string' && ['opening','door','window'].includes(change.kind),'只能调整洞口类别')
      v.kind = change.kind as Kind
    }
    for (const k of ['base','top'] as const) if (change[k] !== undefined) v[k] = between(change[k],-1e5,1e5,'高程')
    if (change.comment) v.comment = string(change.comment,500,'批注')
    result[key] = v
  }
  return result
}
