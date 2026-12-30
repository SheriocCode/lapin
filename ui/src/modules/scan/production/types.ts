import type { Audit } from './autonomy'

export type Box = [number, number, number, number, number, number]
export type MeshElement = {
  key: string
  id: string
  kind: string
  positions: number[]
  indices: number[]
  edges: number[]
  bounds?: Box
  previous?: boolean
}
export interface ViewerProps {
  cloudUrl: string
  tolerance?: number
  regionUrl?: string
  meshUrl?: string
  hasColor: boolean
  bounds: Box
  box: Box
  onBox?: (box: Box) => void
  selected?: string
  onSelect?: (key?: string) => void
  issues: string[]
  excluded: string[]
  focus?: { key: string; seq: number }
  initialMode?: 'cloud' | 'model' | 'overlay'
  resetKey: string
}
export type ToolType = 'source' | 'scope' | 'detect' | 'filter' | 'union' | 'build' | 'check' | 'save'
export interface FlowNode {
  id: string
  type: ToolType
  x: number
  y: number
  agent: string
  label: string
  params: Record<string, unknown>
}
export interface Graph {
  nodes: FlowNode[]
  edges: { from: string; to: string }[]
}
export interface Agent {
  id: string
  name: string
  role: string
  color: string
  tools: ToolType[]
  instructions?: string
}
export interface Step {
  state: 'pending' | 'running' | 'done' | 'failed' | 'skipped'
  message?: string
  progress?: number
  ms?: number
}
export interface FlowProps {
  graph: Graph
  onChange: (graph: Graph) => void
  readOnly: boolean
  steps: Record<string, Step>
  active?: string
  onSelect?: (id?: string) => void
  agents: Agent[]
}
export type Kind = 'wall' | 'door' | 'window' | 'opening' | 'slab' | 'column' | 'beam'
export interface Scan {
  sourceUnits?: string|null
  crs?: string|null
  bounds: Box
  core: Box
  box: Box
  points: number
  samples: number
  hasColor: boolean
  format: string
}
export type Version = { number: number; runId: string; directId?: string; time: number; digest: string; count: number }
export type ScanIdentity = {
  id:string; revision:number; file:string; label?:string; group?:string; bytes:number; points?:number
}
export type InputSet = {
  id:string; name:string; created:number; scope:'local'
  items:(ScanIdentity & {digest:string; role:'primary'|'reference'})[]
}
/** A modeller's claim for this specific draft. Coordinates are in metres.
 * The optional 3×4 rigid transform maps scanner XYZ to model XYZ, by rows. */
export type SurveyEvidence = {
  input: 'density'
  cellM: number
  stations: {source:string; note:string; transform?:number[]}[]
}
export type SampleFrame={revision:number; digest:string; transform?:number[]}
export type FieldMark={
  /** Empty selection. Point is a rendered sample in this frozen source frame. */
  sample?:SampleFrame
  origin?: {draft:string;mark:string}
  id:string; note:string; source?:string; time:number; resolved:boolean; revision:string
  point:[number,number,number]; selection:string[]
  view:{azimuth:number; pitch:number; distance:number; target:[number,number,number]; ortho:boolean; twoPoint:boolean; zoom:number; fov:number}
  cut?:{min:[number,number,number];max:[number,number,number];rot:number;hidden:boolean}
}
export type DirectDraft = {
  modelFile?:string
  baseVersion?:number
  marks?: FieldMark[]
  survey?: SurveyEvidence
  /** Human notes for this delivery only. A checkpoint starts a fresh review. */
  stationReview?: {source:string; state:'checked'|'issue'|'pending'; note:string; time:number; revision:string}[]
  /** Server projection only. IDs whose registered content still matches this snapshot. */
  matchingSources?:string[]
  /** Local, immutable copy of the chosen sources. Never grants a model access. */
  inputSnapshot?: InputSet
  scanInput?: ScanIdentity & {scope:'primary'; setId?:string; setName?:string}
  id: string
  imported?: boolean
  /** Links reported by the local producer for this delivery, not a geometric proof. */
  localDelivery?: {source:string;elements:string[]}[]
  /** Separate locally verified copy of a failed attempt. Never grants access to the failed draft. */
  recoveredFrom?: string
  completion?: { completed:boolean; failed:boolean; exitCode:number|null; streamErrors:number }
  candidateHash?: string
  checkpoint?: boolean
  context?: string
  review?: { decision:'accepted'|'rejected'; hash:string; time:number; note:string; version?:number }
  revision?: {
    id: string
    hash: string
    selection: string[]
    view: '3d' | 'plan' | 'drawing'
    viewId?: string
  }
  goal: string
  started: number
  ended?: number
  status: 'preparing' | 'modeling' | 'checking' | 'ready' | 'failed' | 'cancelled'
  commands: number
  failedCommands?: number
  cliVersion?: string
  usage?: { input:number; cached:number; output:number }
  message?: string
  elements?: number
  hash?: string
  sourceHash?: string
}
export type ScanSource = {
  /** Session-only display resource. Never added to a source manifest. */
  output?:string
  backups?:{id:string;time:number;digest:string;bytes:number}[]
  tilesMissing?: boolean
  previewId?: string
  label?: string
  group?: string
  revision?: number
  id: string; file: string; bytes: number; scan?: Scan
  progress?: number; message?: string; error?: string; available: boolean
}
// The original input keeps its historic fields and preview URL. Additional
// references are local display resources, never implicit modeling inputs.
export type Project = ScanSource & {
  dialogue?: AstraMessage[]
  name: string; versions: Version[]; direct?: DirectDraft[]
  references?: ScanSource[]
  detached?: ScanSource[]
}
export type Planner = 'codex' | 'opencode' | 'local' | 'qwen' | 'ollama' | 'openai'
export type OutlineTrial = {
  key:string
  baseHash:string
  hash?:string
  status:'ready'|'blocked'
  reason:string
  before: [number,number][]
  after: [number,number][]
  areaBefore:number
  areaAfter:number
  p95Before?:number
  p95After?:number
  coverageBefore?:number
  coverageAfter?:number
  paired?:import('./autonomy').PairedScore
  time:number
}
export type Change = { regularize?: boolean; omit?: boolean; thickness?: number; kind?: Kind; base?: number; top?: number; comment?: string }
export interface LogEntry {
  agent: string
  node?: string
  time: number
  text: string
  detail?: string
  tone?: 'warn' | 'error'
}
export type Candidate = {
  key: string; id: string; kind: Kind; hostKey?: string; single?: boolean; height?: number
  length?: number; width?: number; thickness?: number; area?: number; base?: number; top?: number
  proposal?: boolean; along?: number; assumedThickness?: boolean; measuredThickness?: number; thicknessSource?: string; frameOffset?: number; frameDepth?: number
  outline?: [number,number][]
  weakOpening?: boolean; confidence: number; notes?: string[]; deviation?: { p95?: number; points?: number }
}
export interface ReviewItem extends Candidate {
  modelId: string
  issues: string[]
  p95?: number
  mean?: number
  within?: number
  coverage?: number
  measured?: number
  evidence?: Record<string,string|number|boolean|string[]>
  overlapKeys?: string[]
  assumed?: boolean
}
export type RunStatus = 'queued' | 'running' | 'paused' | 'review' | 'failed' | 'cancelled' | 'merged' | 'rejected' | 'superseded'
export interface Run {
  id: string; project: string; title: string; prompt: string; graph: Graph; box: Box; agents: Agent[]
  status: RunStatus; created: number; ended?: number; started?: number; base: number
  steps: Record<string, Step>; log: LogEntry[]; error?: string; planner: string
  changes: Record<string, Change>; parent?: string; note?: string
  elements: ReviewItem[]; skipped: { key: string; reason: string }[]
  samples?: number; points?: number; planes?: number; candidates?: number
  draftHash?: string; detectionHash?: string; approved?: number; rejected?: number; decision?: string
  inherited?: {hash:string; inspections?:Run['inspections']; edits?:Record<string,Change>; opening?:{key:string; modelId:string; hash:string}}
  audit?: Audit
  manual?:boolean
  existing?:{file:string;digest:string}
  replacedBy?:string
  inspections?:Record<string,{time:number;note:string}>
  delta?:{added:number;modified:number;removed:number}
  pauseRequested?: boolean
  session?: string
  trace?: string[]
  slabTrials?: OutlineTrial[]
  slabRevision?: OutlineTrial[]
  discussion?: { question:string; agent?:string; provider?:'codex'|'opencode'; model?:string; selected?:string[]; answer:string; time:number; trace:string[]; changes:Record<string,Change>; session?:string }[]
}
export type Template = { id: string; name: string; graph: Graph }
export interface EngineeringProject { id:string; name:string; models:string[]; images?:string[]; paths?:Record<string,string> }
export interface StudioState {
  engineering?: EngineeringProject
  inputLibrary?: boolean
  attachInputs?: boolean
  directEnabled?: boolean
  projects: Project[]
  providers: {id: Planner; name: string; model: string; local: boolean}[]
  revision: number
}

export type Evidence={name:string;stamp:string;format:'image'|'text'|'file';action:'created'|'modified'|'deleted'|'viewed'}
export type AstraPlace=Pick<FieldMark,'point'|'selection'|'view'|'cut'|'source'>&{
  kind:'selection'|'surface'|'cloud'|'camera';label:string;note?:string;image?:string;eye:FieldMark['point'];aspect:number
}
export type AstraFocus={id?:string;selection:string[];view:string;viewId?:string|null;places?:AstraPlace[]}
export type AstraTarget={id:string;name:string;type:string}
export type CloudMethod='raw'|'crop'|'voxel'|'stride'|'other'|'unknown'
export type CloudViewRequest={
  project:string;draft?:string;action:'show'|'hide'|'only'|'focus'|'place'|'reset'
  items:ScanSource[];matrix?:number[]
}
export type CloudUsage={
  source:string; total?:number
  report?:{stage:string; input:string; method:CloudMethod; region:string; sampling:string; readPoints:number|null; usedPoints:number|null}
}
export type AstraFailure='invalid_arguments'|'service_rejected'|'native_rejected'|'editor_connection'|'editor_timeout'|'transaction_conflict'|'unknown'
export const batchReasons={
  invalid_structure:'结构无效',unknown_command:'命令未知',nested_batch:'禁止嵌套批处理',
  command_rejected:'命令被拒绝',exception:'发生异常',cancelled:'已取消',unknown:'原因未知'
}
export type AstraBatchFailure=
  |{stage:'arguments'|'begin'|'unknown'}
  |{stage:'preflight';reason:'invalid_structure'|'nested_batch'|'service_rejected';step?:number}
  |{stage:'batch';reason:keyof typeof batchReasons}
  |{stage:'step';reason:keyof typeof batchReasons;step:number;command?:string}

export function batchFailureText(detail:AstraBatchFailure,kind:AstraFailure){
  const cause=kind==='editor_connection'?'编辑器已断开':kind==='editor_timeout'?'编辑器响应超时':
    kind==='transaction_conflict'?'编辑会话冲突':kind==='native_rejected'?'原生操作被拒绝':'原因未知'
  switch(detail.stage){
    case 'arguments':return '批处理参数解析失败。'
    case 'preflight':{
      const where=detail.step?'第 '+detail.step+' 步':''
      const why=detail.reason==='service_rejected'?'mep.createSystem 的 service 不在当前目录中，区分大小写':batchReasons[detail.reason]
      return `批处理${where}发送前检查失败，${why}。本批次未发送。`
    }
    case 'begin':return `批处理事务开始失败，${cause}。`
    case 'unknown':return `批处理失败，位置未知，${cause}。`
    case 'batch':return `批处理整体失败，${batchReasons[detail.reason]}。`
    case 'step':return `批处理第 ${detail.step} 步${detail.command?'（'+detail.command+'）':''}失败，${batchReasons[detail.reason]}。`
  }
}
export type AstraStep={index:number;at:number}&(
  |{kind:'message'|'notice';text:string}
  |{kind:'instruction';text:string;targets?:AstraTarget[];places?:AstraPlace[];view?:string;viewId?:string|null}
  |{kind:'cloud';usage:CloudUsage}
  |{kind:'file';file:Evidence}
  |{kind:'command';command:string;output:string;exit?:number;duration?:number;status:'running'|'done'|'failed'|'interrupted'}
  |{kind:'tool';label:string;target?:string;name?:string;edit:boolean;status:'running'|'done'|'failed'|'interrupted';failureKind?:AstraFailure;batchFailure?:AstraBatchFailure}
)
export type AstraMessage={places?:AstraPlace[];question:string;answer:string;time:number;edits?:number;trace?:{
  id:string;draft?:string;start:number;status:'done'|'stopped'|'failed';steps:AstraStep[]
}}
