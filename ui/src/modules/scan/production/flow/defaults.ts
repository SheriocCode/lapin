import type { Agent, FlowNode, Graph, ToolType } from '../types.ts'
import { arrange } from './graph.ts'

export const tools = {
  source: { label: '关联点云', owner: 'survey', info: '读取项目中关联的点云，作为本次工作流的输入。' },
  scope: { label: '裁剪采样', owner: 'survey', info: '按模型视图中设置的空间范围选取点云。' },
  detect: { label: '构件检测', owner: 'architect', info: '从点云几何特征中识别候选构件。' },
  filter: { label: '筛选候选', owner: 'quality', info: '按类别、置信度和最短墙长筛选候选构件。' },
  union: { label: '合并候选', owner: 'quality', info: '汇总多条分支中的候选构件，移除重复项。' },
  build: { label: '原生建模', owner: 'architect', info: '将保留的候选构件转换为可编辑的 BIM 构件。' },
  check: { label: '偏差复测', owner: 'quality', info: '对照点云检查模型偏差和覆盖率。' },
  save: { label: '封装草稿', owner: 'lead', info: '将建模结果和复测信息整理为待审查的草稿。' },
} satisfies Record<ToolType, { label: string; owner: string; info: string }>

export const kinds = {
  wall: '墙', slab: '楼板', door: '门', window: '窗', opening: '洞口', column: '柱', beam: '梁',
}

export function defaults(type: ToolType): FlowNode['params'] {
  switch (type) {
    case 'detect': return { kinds: ['wall', 'slab', 'door', 'window', 'opening'], density: 0.035, manhattan: false }
    case 'filter': return { kinds: Object.keys(kinds), minConfidence: 0.5, minLength: 1, skipWeakOpenings: true }
    case 'build': return { thickness: 0.2 }
    case 'check': return { tolerance: 0.03, minCoverage: 0.25, autonomy: 'local', maxTrials: 8 }
    default: return {}
  }
}

export function newNode(type: ToolType, agents: Agent[], id: string = type): FlowNode {
  const tool = tools[type]
  const permitted = agents.filter(agent => agent.tools.includes(type))
  return {
    id, type, label: tool.label, x: 0, y: 0,
    agent: (permitted.find(a => a.id === tool.owner) ?? permitted[0])?.id ?? tool.owner,
    params: defaults(type),
  }
}

export function makeGraph(agents: Agent[]): Graph {
  const order: ToolType[] = ['source', 'scope', 'detect', 'filter', 'build', 'check', 'save']
  const nodes = order.map(type => newNode(type, agents))
  return arrange({
    nodes,
    edges: nodes.slice(1).map(({ id }, i) => ({ from: nodes[i].id, to: id })),
  })
}
