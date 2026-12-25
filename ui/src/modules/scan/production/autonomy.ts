import type { Box, Kind, ReviewItem } from './types'

export const pilotNames = {codex:'Codex',opencode:'OpenCode'}
export type PilotMode = keyof typeof pilotNames
export const isPilot = (mode:unknown):mode is PilotMode => typeof mode==='string' && Object.hasOwn(pilotNames,mode)
export type AutonomyMode = 'local' | PilotMode
export type Dimension = 'thickness' | 'shift' | 'top' | 'base' | 'frameOffset' | 'frameDepth'
export type Adjustments = Record<string, Partial<Record<Dimension, number>>>
export type Proposal = {
  id: string
  label: string
  reason: string
  edits: Adjustments
  strength: number
}
export type ColumnSection = {
  size: number
  step: number
  radius: number
  low: number
  high: number
  samples: number
  density: string
  floorDensity?: string
  floorSamples?: number
  arms?: [number,number,number,number][]
}
export type Observation = {
  key: string
  kind: Kind
  box?: Box
  points: number
  summary: string
  metrics: Record<string, number | string | boolean | ColumnSection | undefined> & { section?: ColumnSection }
  options: Proposal[]
  profile?: { axis: 'lateral' | 'height' | 'frame' | 'radius'; start: number; step: number; counts: number[] }
}
export type EvidenceScore = Pick<ReviewItem, 'key' | 'kind' | 'p95' | 'mean' | 'coverage' | 'within' | 'measured' | 'issues'>
export type PairedScore = {
  count: number
  before: { p95: number; mean: number; within: number }
  after: { p95: number; mean: number; within: number }
}
export type Comparison = { key: string; before: EvidenceScore; after: EvidenceScore; paired?: PairedScore }
export type Trial = {
  number: number
  parent: number
  source: AutonomyMode
  started: number
  ended?: number
  proposals: Proposal[]
  intent: string
  status: 'running' | 'kept' | 'reverted' | 'error'
  reasons: string[]
  comparisons: Comparison[]
  hash?: string
}
export type Finding = {
  category: 'column' | 'conflict' | 'geometry' | 'boundary' | 'missing' | 'uncertain' | 'protected' | 'ok'
  key: string
  state: 'resolved' | 'improved' | 'deferred' | 'verified' | 'locked'
  action: string
}
export interface Discovery {
  key: string
  hostKey: string
  along: number
  width: number
  bottom: number
  head: number
  summary: string
  strength: number
  metrics: Record<string, number | boolean | string>
  relatedKeys: string[]
  box: Box
  profile?: {cols:number; rows:number; counts:number[]; start:number; bottom:number; stepX:number; stepZ:number}
  status: 'found' | 'testing' | 'ready' | 'blocked' | 'conflict'
  crossCheck?: {
    changed:number
    supported:number
    support:{key:string;count:number}[]
    assembly:PairedScore
  }
  reason?: string
  hash?: string
  modelId?: string
  comparisons?: Comparison[]
}
export interface Attribution {
  key: string
  band: number
  samples: number
  shared: number
  sharedWith: {key:string;count:number}[]
  opening?: string
  wall?: string
  jamb: number
  assembly: number
  levels: {samples:number;shared:number}[]
}
export interface ColumnTrial {
  keys: string[]
  tests: Array<{
    number:number
    keys:string[]
    walls:string[]
    status:'testing'|'verified'|'blocked'
    reason:string
    comparisons?:Comparison[]
    recheck?:Attribution[]
    hash?:string
  }>
  retained?: number
  status:'testing'|'verified'|'blocked'
  reason:string
  baseHash:string
  hash?:string
  remaining?:number
  warnings?:number
}
export interface Audit {
  mode: AutonomyMode
  parentHash?: string
  scope?: string[]
  phase: 'waiting' | 'measuring' | 'probing' | 'planning' | 'repairing' | 'comparing' | 'exploring' | 'verifying' | 'complete'
  limit: number
  message: string
  locked: string[]
  original?: { hash: string; elements: EvidenceScore[] }
  observations: Observation[]
  remembered?: {run:string; trial:number; key:string; label:string; reasons:string[]}[]
  followup?: Observation[]
  discoveries?: Discovery[]
  columns?: Attribution[]
  columnTrial?: ColumnTrial
  wallsExplored?: number
  exploredOn?: string
  trials: Trial[]
  findings: Finding[]
  stopRequested?: boolean
  pilot?: { summary?: string; session?: string; trace: string[]; fallback?: string }
  retained: number
  skipped?: number
  stopped?: string
  verified?: boolean
}

export const stages: Record<Audit['phase'], string> = {
  waiting: '准备自查', measuring: '初次复测', probing: '查找证据', planning: '选择方案',
  repairing: '副本试修', comparing: '同点对照', exploring: '检查遗漏', verifying: '重开验证', complete: '移交审查',
}

export const categoryNames: Record<Finding['category'], string> = {
  column: '疑似误检柱', conflict: '构件关系', geometry: '偏差与标高', boundary: '范围截断', missing: '缺少测量面',
  uncertain: '识别与覆盖', protected: '人工保留', ok: '已通过复测',
}
export const outcomeNames: Record<Finding['state'], string> = {
  resolved: '已修复', improved: '有改善', deferred: '需判断', verified: '已验证', locked: '人工保留',
}
export const dimensionNames: Record<Dimension, string> = {
  thickness: '厚度', shift: '横移', top: '顶标高', base: '底标高', frameOffset: '框偏移', frameDepth: '框深',
}
export function describeEdits(edits: Adjustments) {
  return Object.entries(edits).map(([key, dims]) =>
    key + ' ' + Object.entries(dims).map(([name, value]) =>
      dimensionNames[name as Dimension] + ' ' + Math.round(Number(value) * 1000) + ' mm').join('、')).join(' · ')
}
