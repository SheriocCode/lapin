import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { availableParallelism } from 'node:os'
import type { Agent, Graph, Kind, Planner, StudioState } from '../../ui/src/modules/scan/production/types.ts'
import { makeGraph, kinds, newNode } from '../../ui/src/modules/scan/production/flow/defaults.ts'
import { arrange } from '../../ui/src/modules/scan/production/flow/graph.ts'
import { insist, kindsParam, record, schedule, string } from './policy.ts'
import { root } from './native.ts'
import { codexPlan } from './codex.ts'
import { astraSettings } from './astraSettings.ts'
import { codexAvailable } from './codexClient.ts'
import { codeModel, findOpenCode, consult } from './opencode.ts'

const inference = process.env.STUDIO_INFERENCE_DIR || join(root,'.artifacts/studio/inference')
const weights = join(inference,'Qwen3-4B-Q4_K_M.gguf')
const runtime = join(inference,'node_modules/node-llama-cpp/dist/index.js')
const openai = process.env.STUDIO_OPENAI_URL
const ollama = process.env.STUDIO_OLLAMA_MODEL
const codex = { available:codexAvailable, plan:codexPlan }
export function providers(client=codex) {
  const choices: StudioState['providers']=[]
  if (client.available()) choices.push({id:'codex',name:'Codex',model:astraSettings().model,local:false})
  // An unconfigured installation must never send a new task to another remote model by default.
  choices.push({id:'local',name:'规则解析',model:'无需模型',local:true})
  if (findOpenCode()) choices.push({id:'opencode', name:'OpenCode',model:codeModel,local:false})
  if (existsSync(weights) && existsSync(runtime)) choices.push({id:'qwen', name:'本机推理',model:'Qwen3 · 4B',local:true})
  if (ollama) choices.push({id:'ollama', name:'Ollama',model:ollama,local:true})
  if (openai && process.env.STUDIO_OPENAI_MODEL) {
    const host = new URL(openai)
    choices.push({id:'openai',name:'OpenAI 兼容接口',model:process.env.STUDIO_OPENAI_MODEL,local:['127.0.0.1','localhost','[::1]'].includes(host.hostname)})
  }
  return choices
}

const schema={
  type:'object',properties:{
    kinds:{type:'array',items:{enum:Object.keys(kinds)},maxItems:7},
    densityMm:{type:'number'},thicknessMm:{type:'number'},toleranceMm:{type:'number'},
    confidencePct:{type:'number'},coveragePct:{type:'number'},minLengthM:{type:'number'},
    split:{type:'boolean'},orthogonal:{type:'boolean'},title:{type:'string'},
  },
}
const system='你是 BIM 生产统筹。只将中文或英文建模任务翻译成 JSON。用户没有指定的数值全部填 -1，不猜测，不擅自设置阈值。kinds 为明确提到的构件类别（wall墙、door门、window窗、opening净洞、slab楼板、column柱、beam梁），只要求识别某些构件时严格限制类别，无指定则 []。densityMm=采样体素毫米，thicknessMm=单面墙厚毫米，toleranceMm=P95允许偏差毫米，confidencePct=最低置信度百分数，coveragePct=最低覆盖率百分数，minLengthM=最短墙长米。split=用户要求建筑与结构分开处理；orthogonal=要求正交；title=简洁中文任务标题，仅描述任务目标，最多16字。不要猜测数量或结果，不可批准、合入或执行任何命令。'
let queue=Promise.resolve()
let loaded:Promise<any> | undefined
async function inferLocal(prompt: string) {
  // Keep one read-only model, use a fresh context for every request. Idle release avoids
  // holding the model in memory throughout a long modelling or review session.
  const {getLlama, LlamaChatSession, QwenChatWrapper} = await import(pathToFileURL(runtime).href)
  loaded ??= (async()=>{
    const llama = await getLlama({gpu:false,build:'never',logLevel:'error'})
    const model = await llama.loadModel({modelPath:weights, gpuLayers:0})
    return {model,grammar:await llama.createGrammarForJsonSchema(schema)}
  })()
  const {model,grammar}=await loaded
  const context=await model.createContext({contextSize:4096,threads:Math.max(1,Math.min(8,Math.floor(availableParallelism()/2)))})
  try {
    const chat=new LlamaChatSession({contextSequence:context.getSequence(),systemPrompt:system,
      chatWrapper:new QwenChatWrapper({thoughts:'discourage'})})
    const answer=await chat.prompt(prompt+' /no_think',{ grammar,temperature:0,maxTokens:360,signal:AbortSignal.timeout(150000) })
    return grammar.parse(answer)
  } finally {
    await context.dispose()
  }
}
let release: ReturnType<typeof setTimeout> | undefined
function serialized(prompt: string) {
  const result=queue.then(async()=>{
    clearTimeout(release)
    try { return await inferLocal(prompt) } finally {
      release=setTimeout(()=>{
        const ref=loaded
        loaded=undefined
        void ref?.then(({model})=>model.dispose()).catch(()=>{})
      },180000)
      release.unref()
    }
  })
  queue=result.then(()=>{},()=>{})
  return result
}
async function interpret(provider:Planner, prompt:string, client:typeof codex, signal?:AbortSignal) {
  if (provider==='local') return {}
  if (provider==='codex') {
    const fields=Object.keys(schema.properties)
    const proposal=await client.plan(system+'\n请通过规划工具提交所有字段。未要求分组或正交时相应布尔值填 false。\n'+prompt,{
      type:'object',additionalProperties:false,required:fields,
      properties:{...schema.properties,kinds:{...schema.properties.kinds,items:{type:'string',enum:Object.keys(kinds)}}},
    },signal)
    // Reject malformed tool results before keyword parsing could turn them into an apparent success.
    insist(record(proposal) && Object.keys(proposal).length===fields.length &&
      Object.entries(schema.properties).every(([key,field])=>{
        const value=proposal[key]
        if (field.type==='array') return Array.isArray(value) && (!value.length || kindsParam(value).length===value.length)
        if (field.type==='number') return typeof value==='number' && Number.isFinite(value) && (value===-1 || value>=0)
        return typeof value===field.type
      }) && typeof proposal.title==='string' && proposal.title.trim(),
      'Codex 提交的规划参数无效，请重新规划。',502)
    return proposal
  }
  if (provider==='opencode') return await consult('plan',{assignment:prompt,
    guidance:'Explicitly include slab for 楼板, column for 柱 and beam for 梁. Only change requested options. Leave other numbers unset.'})
  if (provider==='qwen') return await serialized(prompt)
  const native=provider==='ollama'
  const url=native?'http://127.0.0.1:11434/api/chat':openai!.replace(/\/$/,'')+'/chat/completions'
  const headers:Record<string,string>={'Content-Type':'application/json'}
  if (!native && process.env.STUDIO_API_KEY) headers.Authorization='Bearer '+process.env.STUDIO_API_KEY
  const messages=[{role:'system',content:system+' 输出字段必须符合 '+JSON.stringify(schema)},{role:'user',content:prompt}]
  const body=native ? {model:ollama,messages,stream:false,format:schema,think:false}
    : {model:process.env.STUDIO_OPENAI_MODEL,messages,temperature:0,response_format:{type:'json_object'}}
  const res=await fetch(url,{method:'POST',headers,redirect:'error',body:JSON.stringify(body),signal:AbortSignal.timeout(120000)})
  insist(res.ok,'模型接口响应 '+res.status+'，请检查本机服务或提供商设置',502)
  const response=await res.json() as any
  return JSON.parse(native ? response.message.content : response.choices[0].message.content)
}
const selectors:Record<Kind,RegExp>={
  wall:/墙|\bwalls?\b/i, slab:/楼板|地板|地坪|[、和，]板|\bslabs?\b/i,
  door:/门|\bdoors?\b/i, window:/窗|\bwindows?\b/i, opening:/洞口|开口|\bopenings?\b/i,
  column:/柱|\bcolumns?\b/i, beam:/梁|\bbeams?\b/i,
}
function distance(text: string, pattern: string, mm=true) {
  const match=text.match(new RegExp('(?:'+pattern+')\\s*(?:为|设为|改为|不超过|<=|≤|:|：|=)?\\s*(\\d+(?:\\.\\d+)?)\\s*(毫米|厘米|米|mm|cm|m)?','i'))
  if (!match) return undefined
  const unit=match[2]?.toLowerCase()
  return Number(match[1]) * (unit==='m'||unit==='米' ? 1000 : unit==='cm'||unit==='厘米' ? 10 : unit ? 1 : mm ? 1 : 1000)
}
function percent(text: string, pattern: string) {
  const match=text.match(new RegExp('(?:'+pattern+')\\s*(?:为|设为|改为|至少|不低于|>=|≥|:|：|=)?\\s*(\\d+(?:\\.\\d+)?)\\s*(%|％)?','i'))
  if (!match) return undefined
  return Number(match[1]) * (!match[2] && Number(match[1])<=1 ? 100 : 1)
}

export async function plan(agents:Agent[],input:{prompt:string;graph?:Graph;provider:Planner;allowRemote?:boolean;signal?:AbortSignal},client=codex) {
  input.signal?.throwIfAborted()
  const prompt=string(input.prompt,2000,'任务描述')
  const engine=providers(client).find(p=>p.id===input.provider)
  insist(engine,'所选推理服务未配置')
  insist(engine.local || input.allowRemote===true,'使用远程接口前请确认允许发送任务文字。')
  const graph=input.graph ? structuredClone(input.graph) : makeGraph(agents)
  schedule(graph,agents)
  const lead=agents.find(a=>a.id==='lead')
  const model=await interpret(engine.id, (lead?.instructions?'统筹指令：'+lead.instructions+'\n':'')+'用户任务：'+prompt,client,input.signal)
  input.signal?.throwIfAborted()
  insist(record(model),'模型返回内容不符合工作流格式，请切换本地规则重试')
  const numeric=(v:unknown)=>typeof v==='number' && v>=0 ? v : undefined
  const types=Object.keys(selectors) as Kind[]
  // A parameter such as "墙厚 200 mm" must not expand "只识别梁柱".
  // Split out exclusions before matching so "墙和门，不建窗" and "墙和门不要窗" agree.
  const positive:Kind[]=[], negative:Kind[]=[]
  for(const clause of prompt.split(/[，,；;。\n]/)) {
    const words=clause.replace(/(?:单面)?墙(?:体)?(?:厚(?:度)?|长(?:度)?)|\bwall (?:length|thickness)\b/gi,' ')
    const stop=words.search(/不含|不建|排除|不要|忽略|不做|跳过|不识别|不提取|不包括|except\b|exclude\b|without\b/i)
    for(const k of types) {
      if(selectors[k].test(stop<0?words:words.slice(0,stop)))positive.push(k)
      if(stop>=0&&selectors[k].test(words.slice(stop)))negative.push(k)
    }
  }
  const picked=[...new Set(positive)]
  const ignored=[...new Set(negative)]
  const detect=graph.nodes.find(n=>n.type==='detect')!.params
  const inferred=Array.isArray(model.kinds)&&model.kinds.length?kindsParam(model.kinds):undefined
  const strict=/只(?:要|做|建|提取|识别|保留|检测)|仅(?:需|做|提取|建|识别|保留|检测)|\bonly\b/i.test(prompt)
  if(!picked.length&&strict&&/楼梯|风管|管线|家具|扶手|栏杆|管道|stairs?|pipes?|ducts?|furniture/i.test(prompt))
    insist(false,'该识别类别尚未接入，请指定墙、板、门窗、洞口或梁柱。')
  let choice=picked.length?(strict?picked:[...new Set([...picked,...inferred??[]])]):inferred??kindsParam(detect.kinds)
  if (/全部构件|所有构件|全类别|all elements/i.test(prompt)) choice=types
  if (ignored.length && !picked.length && choice.every(k=>ignored.includes(k))) choice=kindsParam(detect.kinds)
  choice=choice.filter(k=>!ignored.includes(k))
  if (choice.some(k=>['door','window','opening'].includes(k)) && !choice.includes('wall')) {
    insist(!ignored.includes('wall'),'门窗和洞口需要宿主墙，请保留墙体检测。')
    choice.unshift('wall')
  }
  detect.kinds=kindsParam(choice)
  const option=(v:unknown,topic:RegExp)=>/[0-9]/.test(prompt)&&topic.test(prompt) ? numeric(v) : undefined
  const density=distance(prompt,'体素(?:边长)?|采样(?:密度|间距)?|density')??option(model.densityMm,/密度|体素|采样|分辨率|voxel|density|sample/i)
  const thickness=distance(prompt,'墙厚(?:度)?|厚度|thickness')??option(model.thicknessMm,/厚|thick/i)
  const tolerance=distance(prompt,'容差|允许偏差|偏差(?:阈值)?|误差|tolerance')??option(model.toleranceMm,/偏差|容差|误差|精度|tolerance|deviation/i)
  const confidence=percent(prompt,'置信度|confidence')??option(model.confidencePct,/置信|可信|confidence/i)
  const coverage=percent(prompt,'覆盖率|coverage')??option(model.coveragePct,/覆盖|coverage/i)
  const length=distance(prompt,'最短墙长|墙长|最小长度|length',false)
  const minLength=length===undefined ? option(model.minLengthM,/长|短|length|short/i) : length/1000
  if (density!==undefined) detect.density=density/1000
  if (/正交|manhattan/i.test(prompt) || model.orthogonal) detect.manhattan=!/取消正交|不正交|不做正交|不要正交|非正交|no manhattan/i.test(prompt)
  for (const n of graph.nodes) {
    if (n.type==='filter') {
      if (confidence!==undefined) n.params.minConfidence=confidence/100
      if (minLength!==undefined) n.params.minLength=minLength
    }
    if (n.type==='build' && thickness!==undefined) n.params.thickness=thickness/1000
    if (n.type==='check') {
      if (tolerance!==undefined) n.params.tolerance=tolerance/1000
      if (coverage!==undefined) n.params.minCoverage=coverage/100
    }
  }
  const groups=[choice.filter(k=>!['column','beam'].includes(k)),choice.filter(k=>['column','beam'].includes(k))]
  const fork=groups.every(g=>g.length) && !/不分开|不用分支|不要分支|不并行|合在一起/.test(prompt) && (model.split===true || /分开|分支|分别筛选|并行|split/i.test(prompt))
  const target=graph.nodes.filter(n=>n.type==='filter')
  let output=graph
  if (fork && target.length===1 && !graph.nodes.some(n=>n.type==='union')) {
    const first=target[0], second=newNode('filter',agents,'filter-structure'), merge=newNode('union',agents)
    first.label='建筑候选'
    second.label='结构候选'
    if (first.agent==='quality' && agents.some(a=>a.id==='architect' && a.tools.includes('filter'))) first.agent='architect'
    if (agents.some(a=>a.id==='structure' && a.tools.includes('filter'))) second.agent='structure'
    first.params.kinds=groups[0]
    second.params={...first.params,kinds:groups[1]}
    const from=graph.nodes.find(n=>n.type==='detect')!.id
    const to=graph.nodes.find(n=>n.type==='build')!.id
    graph.nodes.push(second,merge)
    graph.edges=graph.edges.filter(e=>e.from!==first.id).concat([
      {from,to:second.id},{from:first.id,to:merge.id},{from:second.id,to:merge.id},{from:merge.id,to},
    ])
    output=arrange(graph)
  }
  const {queue}=schedule(output,agents)
  const note='检测'+choice.map(k=>kinds[k]).join('、')+'，按 '+Math.round(Number(detect.density)*1000)+' mm 体素采样。'+
    (output.nodes.some(n=>n.type==='union')?'分支筛选结果将在建模前合并。':'')+
    '建模后对照点云复测，P95 容差 '+Math.round(Number(queue.find(n=>n.type==='check')!.params.tolerance)*1000)+' mm。'
  const title=typeof model.title==='string' && model.title.trim() ? model.title.trim().slice(0,36) : prompt.split(/[。\n，,]/)[0].slice(0,32)||'局部建模'
  const session=engine.id==='opencode'?model.session:undefined
  const trace=engine.id==='opencode'?model.trace:undefined
  const comment=engine.id==='opencode' && typeof model.comment==='string' ? model.comment.slice(0,250) : undefined
  const planner=engine.id==='codex'||engine.id==='opencode'?engine.name+' · '+engine.model:engine.id==='local'?engine.name:engine.model
  return {title,graph:output,note,comment,trace,session,planner}
}
