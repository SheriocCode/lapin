import type { Run, Change } from '../../ui/src/modules/scan/production/types.ts'
import { codeModel, consult } from './opencode.ts'
import { runCodex } from './codex.ts'
import { astraSettings } from './astraSettings.ts'
import { consultationTools } from './consultationTools.mjs'
import { insist, record, string, validateChanges } from './policy.ts'

// Only scalar QA facts and short lists of identifiers belong in a consultation.
// The worker's outlines, profile grids and point samples stay on this computer.
const facts:Record<string,string>={
  clipFaces:'贴近范围边界',outlineEdges:'轮廓边数',shortestEdge:'最短板边',slabThickness:'模型板厚',
  observedSide:'可见面',weakOpening:'洞口证据不足',detectP95:'识别偏差 P95',singleFaceHost:'宿主墙仅见单面',
  hostThickness:'宿主墙厚',frameDepth:'框深',frameOffset:'框偏移',frameExtension:'框外伸',
  ceilingZ:'邻近顶面标高',ceilingGap:'顶面高差',floorGap:'距地坪距离',wallGap:'距邻墙距离',
  overlapPeer:'重叠构件',overlapPeers:'重叠构件',overlapSeverity:'重叠程度',overlapHeight:'重叠高度',
  overlapArea:'重叠面积',overlapRatio:'重叠比例',overlapSectionZ:'重叠断面标高',axisDistance:'轴线间距',
  overlapLength:'重叠长度',overlapDepth:'重叠深度',measuredThickness:'厚度测量值',assumedThickness:'假定厚度',thicknessSource:'厚度来源',
}
const labels:Record<string,string>={
  ...facts,modelThicknessM:'模型厚度',baseM:'底标高（米）',topM:'顶标高（米）',widthM:'宽度（米）',lengthM:'长度（米）',
  heightM:'高度（米）',baseMm:'底标高（毫米）',topMm:'顶标高（毫米）',thicknessMm:'厚度（毫米）',
  wall:'墙体',slab:'楼板',door:'门',window:'窗',opening:'洞口',column:'柱',beam:'梁',hostKey:'宿主编号',
  p95M:'P95 偏差（米）',coverage:'覆盖率',minCoverage:'最低覆盖率',confidence:'置信度',measuredPointCount:'复测点数',
  within:'达标率',tolerance:'容差',assumed:'假定值',changes:'修改建议',canPropose:'可提修改建议',canRegularize:'可规整板边',
  regularize:'规整板边',top:'上表面',bottom:'下表面',true:'是',false:'否',null:'无数据',
  issues:'待核项',verifiedAtStart:'初始复测',localSurvey:'局部取证',evidence:'复测依据',handoff:'交接记录',
  key:'构件编号',kind:'构件类型',measured:'复测点数',omit:'排除',comment:'批注',mean:'平均偏差',p95:'P95',
}
function reply(value:unknown,limit:number) {
  const text=string(value,limit,'答复').replace(/\\+r\\+n|\\+[nr]|\r\n?/g,'\n').replace(/\n{3,}/g,'\n\n')
    .replace(/\x60?\b([A-Za-z][A-Za-z0-9_]*)\b\x60?/g,(s,key)=>Object.hasOwn(labels,key)?labels[key]:s)
    .replace(/([\u4e00-\u9fff]) +(?=[\u4e00-\u9fff])/g,'$1')
  return string(text,limit,'答复')
}
const fields=new Set(['key','omit','thicknessMm','baseMm','topMm','kind','regularize','comment'])
// A role receives a fresh tool scope, even when other roles are consulting on the same draft.
async function reviewCodex(key:string,context:Record<string,unknown>,run:typeof runCodex) {
  let proposal:{comment:string;changes:unknown[]}|undefined
  const trace:string[]=[]
  const {list,respond}=consultationTools({type:'review',context},()=>!!proposal,value=>{proposal=value})
  const {threadId}=await run({
    key,ephemeral:true,
    instructions:'你在 Lapin 中对草稿进行会审。仅使用提供的 lapin 工具，遵守角色权限。仅提建议，不能批准或写入工程。'+
      '先读取 lapin_brief，再通过 lapin_evidence 取证，最后用 lapin_submit_revision 提交中文答复。没有修改也须用工具提交答复。',
    prompt:'请按本次授权范围核查草稿，问题见 lapin_brief。',
    tools:list.map(t=>({...t,name:'lapin_'+t.name,type:'function',deferLoading:false})),
    call:async(name,args)=>{
      const tool=list.find(t=>'lapin_'+t.name===name)
      insist(tool,'当前会审不提供该工具。')
      trace.push(tool.name)
      const result=respond('tools/call',{name:tool.name,arguments:args})
      const text=result.content[0].text
      if(result.isError)insist(false,JSON.parse(text))
      return text
    },
  })
  insist(proposal,'Codex 未提交会审答复，请仅重试该角色。',502)
  return {...proposal,trace,session:threadId}
}

export async function reviewProposal(r: Run, input: Record<string,unknown>, client?:Parameters<typeof consult>[2],run=runCodex) {
  // Legacy clients requested OpenCode with no provider key. Never switch their destination implicitly.
  const provider=input.provider===undefined?'opencode':input.provider
  insist(provider==='codex'||provider==='opencode','请选择 Codex 或 OpenCode 会审。')
  const model=provider==='codex'?astraSettings().model:codeModel
  insist(input.model===undefined||input.model===model,'会审模型已变化，请确认后重新发送。',409)
  const question=string(input.prompt,1600,'审查意见')
  const requested=input.selected??[]
  insist(Array.isArray(requested)&&requested.every(k=>typeof k==='string'),'请选择有效的构件。')
  const selected=r.elements.filter(e=>requested.includes(e.key))
  insist(selected.length===new Set(requested).size,'选中构件已变化，未发送复测数据。')
  const keys=selected.map(e=>e.key)
  const scope=selected.length ? selected : r.elements
  insist(scope.length,'当前草稿没有可供会审的构件。')
  insist(scope.length<=100,'请先选择一小组构件，每次最多 100 个')
  const quality=r.graph.nodes.find(n=>n.type==='check')!
  const agent=r.agents.find(a=>a.id===(input.agent??quality.agent))
  insist(agent,'当前任务中找不到该角色。')
  const hash=r.draftHash
  const canEdit=()=>agent.tools.some(t=>t==='build'||t==='check')&&r.status==='review'&&!r.manual
  const canPropose=canEdit()
  const trial=(key:string)=>r.slabTrials?.find(t=>t.baseHash===hash&&t.key===key)
  const canRegularize=(key:string)=>canEdit()&&!!(r.audit?.verified||r.inherited)&&
    !r.inspections?.[key]&&!r.changes?.[key]?.regularize&&trial(key)?.status!=='blocked'
  const previous=r.discussion?.filter(d=>(d.provider??'opencode')===provider&&(!d.model||d.model===model)&&
    (d.agent||quality.agent)===agent.id&&JSON.stringify(d.selected||[])===JSON.stringify(keys)).slice(-3)
    .map(d=>({question:d.question.slice(0,500),answer:reply(d.answer,2500).slice(0,900)}))
  const elements=scope.map(e=>({key:e.key,kind:e.kind,issues:e.issues,
    canRegularize:e.kind==='slab'&&canRegularize(e.key),
    ...(e.kind==='slab'&&trial(e.key)?{regularization:trial(e.key)?.status==='ready'?'本地试算已通过，待人工核对':'本地试算未通过'}:{}),
    verifiedAtStart:r.audit?.original?.elements.find(i=>i.key===e.key),
    localSurvey:(r.audit?.followup?.find(o=>o.key===e.key)??r.audit?.observations.find(o=>o.key===e.key))?.summary,
    handoff:r.audit?.findings.find(f=>f.key===e.key),
    tested:r.audit?.trials.filter(t=>t.proposals.some(p=>p.edits[e.key])).map(t=>({kept:t.status==='kept',reason:t.reasons.slice(0,3)})),
    independentOpenings:r.audit?.discoveries?.filter(d=>d.hostKey===e.key||d.relatedKeys.includes(e.key))
      .map(d=>({host:d.hostKey,summary:d.summary,disposition:d.status,reason:d.reason,partOfDraft:false})),
    evidence:e.evidence&&Object.fromEntries(Object.entries(e.evidence).filter(([name,value])=>Object.hasOwn(facts,name)&&
      (typeof value==='number'||typeof value==='boolean'||typeof value==='string'||
        (name==='clipFaces'||name==='overlapPeers')&&Array.isArray(value)&&value.every(v=>typeof v==='string')))),
    baseM:e.base,topM:e.top,widthM:e.width,lengthM:e.length,measuredPointCount:e.measured,
    heightM:e.height,modelThicknessM:e.thickness,p95M:e.p95,coverage:e.coverage,confidence:r.manual?undefined:e.confidence,
    hostKey:e.hostKey,thicknessSource:e.assumed||e.assumedThickness||e.evidence?.assumedThickness?'模型假设，未实测':'模型参数'}))
  const instructions={role:agent.name,responsibility:agent.role,custom:agent.instructions}
  const context={
    assignment:question,selected:keys,elements,instructions,previous,canPropose,
    thresholds:quality.params,
    guidance:'每个角色都必须通过提交工具答复。只依据本次证据，在职责内用简洁中文回答。先给结论，再给关键数值和待核建议，最多三条、约 200 字。只使用构件编号和专业术语，不写英文变量、代码或转义换行。'+
      'modelThicknessM 是模型参数，禁止称为实测厚度。wallGap 是与其他墙段的最短平面距离。coverage 为覆盖率。measuredPointCount 为点数。几何证据以米和平方米计。'+
      (canPropose?'仅在用户要求修订时提供建议。墙体修改尺寸和标高使用毫米。严禁宣称已经修改、批准或发布。':'只读角色，必须提交文字答复，省略 changes 或用空数组。')+
      (elements.some(e=>e.canRegularize)?'仅对 canRegularize 为真的楼板可建议本地试算板边规整。只传构件编号 key 与 regularize:true，可附批注。禁止生成轮廓坐标。':'')
  }
  const {changes,comment,trace,session}=provider==='codex'
    ?await reviewCodex('review:'+r.id+':'+agent.id,context,run)
    :await consult('review',context,client)
  insist(r.draftHash===hash,'会审期间草稿已变化，请重新会审。',409)
  insist(Array.isArray(changes),'未收到有效的修改建议列表。')
  insist(!changes.length||canPropose&&canEdit(),'该角色只有咨询权限。')
  const proposed: Record<string,Change>={}
  for (const c of changes) {
    insist(record(c)&&Object.keys(c).every(k=>fields.has(k)),'不支持的修改参数。')
    const item=scope.find(e=>e.key===c.key)
    insist(item,'提案涉及未选构件')
    if (c.regularize!==undefined) {
      insist(c.regularize===true&&item.kind==='slab'&&canRegularize(item.key),'只能对允许规整的楼板提出板边规整建议。')
      insist(Object.keys(c).every(k=>['key','regularize','comment'].includes(k)),'板边规整不能与其他修改同时提交。')
    }
    for(const k of ['thicknessMm','baseMm','topMm'])insist(c[k]===undefined||typeof c[k]==='number','修改尺寸必须为数值。')
    if (c.thicknessMm!==undefined||c.baseMm!==undefined||c.topMm!==undefined) insist(item.kind==='wall','只能修改墙体尺寸')
    insist(!proposed[item.key],'同一构件只可提出一组修改')
    if (c.kind!==undefined) insist(['door','window','opening'].includes(item.kind)&&
      (c.kind==='door'||c.kind==='window'||c.kind==='opening'),'只可更改洞口类型')
    insist(c.omit===undefined||typeof c.omit==='boolean','排除操作无效。')
    proposed[item.key]={
      regularize:c.regularize,omit:c.omit,kind:c.kind,comment:c.comment===undefined?undefined:reply(c.comment,500),
      base:typeof c.baseMm==='number'?c.baseMm/1000:undefined,
      top:typeof c.topMm==='number'?c.topMm/1000:undefined,
      thickness:typeof c.thicknessMm==='number'?c.thicknessMm/1000:undefined,
    }
  }
  return {question,provider,model,agent:agent.id,selected:keys,answer:reply(comment,2500),time:Date.now(),changes:validateChanges(proposed),trace,session} as const
}
