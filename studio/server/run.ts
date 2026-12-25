import { randomUUID } from 'node:crypto'
import { mkdirSync, statSync, copyFileSync, constants, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Box, Candidate, Change, FlowNode, Graph, Kind, LogEntry, Run, Scan, Step } from '../../ui/src/modules/scan/production/types.ts'
import { kinds, makeGraph } from '../../ui/src/modules/scan/production/flow/defaults.ts'
import { Native } from './native.ts'
import { createAudit, investigate, publishAudit } from './autonomy.ts'
import { evaluate, verifyIdentity, type Built } from './quality.ts'
import { validateOutline } from './slabs.ts'
import { alternative } from './explore.ts'
import { isPilot, pilotNames, type AutonomyMode } from '../../ui/src/modules/scan/production/autonomy.ts'
import { digestFile, Store, writeJson } from './store.ts'
import { insist, schedule, string, validateBox, validateChanges } from './policy.ts'

export interface Job {
  allowEvidence?:boolean
  project: string; box: Box; prompt: string; title?: string; graph: Graph; parent?: string
  changes?: Record<string,Change>; note?: string; planner?: string; trace?: string[]; session?: string
}
interface Detection {
  candidates: Candidate[]
  planes: number
  points: number
  levels: { z: number; kind: string }[]
}
export { evaluate } from './quality.ts'
interface Result {elements: Built[]; skipped?: Run['skipped']; notes?: string[]}

// Lapin assigns different engine IDs on every detection. Bind an edit to
// the measured shape AND its host, before applying any previous overrides.
export function sameObservation(before:Candidate[],after:Candidate[],key:string) {
  const signature=(rows:Candidate[])=>{
    const candidate=rows.find(c=>c.key===key)
    if(!candidate)return
    const shape=(c:Candidate)=>{
      const fields=['key','hostKey','kind','start','end','at','outline','along','length','width',
        'height','depth','diameter','rotation','shape','sill','bottom','head','base','top','thickness']
      return fields.map(k=>(c as unknown as Record<string,unknown>)[k])
    }
    const host=candidate.hostKey?rows.find(c=>c.key===candidate.hostKey):undefined
    if(candidate.hostKey&&!host)return
    return JSON.stringify([shape(candidate),host&&shape(host)])
  }
  const old=signature(before)
  return !!old && old===signature(after)
}

function summary(list: { kind: Kind }[]) {
  const by = new Map<string, number>()
  for (const e of list) by.set(e.kind,(by.get(e.kind) || 0) + 1)
  return [...by].map(([kind,count]) => kinds[kind as Kind]+' × '+count).join('  ·  ')
}

export function filterCandidates(candidates: Candidate[], p: FlowNode['params']) {
  return candidates.filter(c => (p.kinds as Kind[]).includes(c.kind) && c.confidence >= Number(p.minConfidence)
    && !(c.weakOpening && p.skipWeakOpenings!==false)
    && (c.kind!=='wall' || (c.length??0) >= Number(p.minLength)))
}

type Control = { cancel: AbortController; pilotStop: AbortController; resume?: () => void }
type Refine = {parent:Run;scope?:string[];edits?:Record<string,Change>;opening?:NonNullable<Run['inherited']>['opening']}

export class Runner {
  store: Store
  control = new Map<string, Control>()
  constructor(store: Store) { this.store=store }

  recheck(parent:Run,file:string) {
    const p = this.store.project(parent.project)
    const base = p.versions.find(v=>v.runId===parent.id)?.number??parent.base
    insist((p.versions.at(-1)?.number||0)===base,'该副本的正式模型基底已过时，请在最新版本上编辑。',409)
    return this.submit({project:p.id,graph:parent.graph,box:parent.box,parent:parent.id,
      title:'复测 · '+parent.title.slice(0,59),prompt:'复核在 Lapin 建模视图中保存的工作副本',
      note:'保留手动编辑的几何，跳过自动识别和建模。对照原始点云复测后，将修订副本提交审查。',
      planner:'Lapin · 工作副本'},file)
  }

  reviewExisting(project:string,snapshot:{file:string;path:string;digest:string}) {
    const p=this.store.project(project)
    insist(p.scan && p.available,'请先选择已建立索引的点云。')
    insist(!p.versions.length,'本项目已有正式版本。请从最新版创建工作副本。',409)
    const title=snapshot.file.slice(0,60)
    return this.submit({project,graph:makeGraph(this.store.data.agents),box:p.scan.bounds,
      title:'工程复测 · '+title,prompt:'对当前已保存工程的独立副本做全量复测',
      note:'读取 '+title+' 的本地副本。保留已有构件，跳过自动识别与建模，仅与原始点云复测。原工程保持不变。',
      planner:'Lapin · 已有工程'},snapshot.path,{file:snapshot.file,digest:snapshot.digest})
  }

  refine(parent:Run, hash:string, mode:AutonomyMode, allowEvidence:boolean, scope?:string[], limit?:number) {
    const p=this.store.project(parent.project)
    insist(parent.status==='review' && parent.draftHash && hash===parent.draftHash,'只能对当前待审草稿自查，请刷新后重试。',409)
    insist(!parent.manual,'人工工作副本保留手动几何，请直接复测或提交审查。')
    insist((p.versions.at(-1)?.number||0)===parent.base,'基底已有变化，请基于最新版本重新建模。',409)
    insist(!this.store.data.runs.some(r=>r.parent===parent.id && ['running','queued','paused'].includes(r.status)),
      '同一草稿已有修订在执行，请先查看该任务。',409)
    insist(mode==='local'||isPilot(mode),'请选择有效的自查方式。')
    if(scope!==undefined)insist(Array.isArray(scope) && scope.length && scope.length<=96 &&
      new Set(scope).size===scope.length && scope.every(k=>parent.elements.some(e=>e.key===k)),'选择的自查目标无效。')
    const file=join(this.store.runDir(parent),'draft.lapin')
    insist(digestFile(file)===hash,'原稿文件与审查记录不一致。',409)
    const graph=structuredClone(parent.graph)
    const check=graph.nodes.find(n=>n.type==='check')!
    check.params.autonomy=mode
    check.params.maxTrials=limit??check.params.maxTrials??8
    return this.submit({project:p.id,graph,box:parent.box,parent:parent.id,allowEvidence,
      title:'自查 · '+parent.title.replace(/^(自查 · )+/,'').slice(0,70),prompt:parent.prompt,changes:parent.changes,
      note:'保留原稿构件和标识。按原容差查找问题、在副本试修、逐轮复测并移交人工审查。',
      planner:isPilot(mode)?pilotNames[mode]+' · 自主复核':'Lapin · 本机自查'}, file,undefined,{parent,scope})
  }

  adoptOpening(parent:Run,hash:string,key:string,proposalHash:string,acceptConflict=false) {
    const p=this.store.project(parent.project)
    const d=parent.audit?.discoveries?.find(v=>v.key===key)
    insist(parent.status==='review' && parent.draftHash && hash===parent.draftHash && parent.audit?.exploredOn===hash &&
      !parent.manual && (d?.status==='ready'||(d?.status==='conflict'&&acceptConflict)) && d.hash && d.hash===proposalHash && d.modelId,'请重新确认洞口方案与保留稿。',409)
    insist((p.versions.at(-1)?.number||0)===parent.base && !parent.inspections?.[d.hostKey] &&
      !d.relatedKeys.some(k=>parent.inspections?.[k]),'基底或相关人工核对记录已变化，请重新自查。',409)
    insist(!this.store.data.runs.some(r=>r.parent===parent.id && ['running','queued','paused'].includes(r.status)),
      '当前草稿正在修订。',409)
    const folder=this.store.runDir(parent)
    const file=join(alternative(folder,key),'draft.lapin')
    insist(digestFile(join(folder,'draft.lapin'))===hash && digestFile(file)===proposalHash,'草稿或洞口方案文件已被修改。',409)
    const graph=structuredClone(parent.graph)
    graph.nodes.find(n=>n.type==='check')!.params.autonomy='local'
    return this.submit({project:p.id,graph,box:parent.box,parent:parent.id,
      title:'洞口修订 · '+d.hostKey+' · '+parent.title.slice(0,50),prompt:parent.prompt,
      changes:{...parent.changes,[key]:{comment:(d.status==='conflict'?'人工知悉墙面与整体对照存在分歧。':'')+'人工选择试建洞口，保留净口，待核实用途。'}},
      note:'在保留稿的副本中加入 '+d.hostKey+' 上的 '+key+'，不推测门窗类型。复测后仍需人工审查。',
      planner:'Lapin · 人工采纳洞口'},file,undefined,{parent,opening:{key,modelId:d.modelId,hash:proposalHash}})
  }

  submit(input: Job, editable?:string, existing?:{file:string;digest:string}, refinement?:Refine) {
    const store=this.store
    const p=store.project(input.project)
    insist(!p.versions.at(-1)?.directId,'最新正式版是原生工程，请在正式版本中查看审查记录，从工程副本继续修订。',409)
    insist(p.scan && !p.error,'点云尚未就绪')
    store.source(p)
    const graph=structuredClone(input.graph)
    const agents=structuredClone(store.data.agents)
    const {queue}=schedule(graph,agents)
    const settings=queue.find(n=>n.type==='check')!.params
    const mode=(settings.autonomy??'local') as AutonomyMode|'off'
    const auto=(!editable || !!refinement) && mode!=='off'
    if (auto && isPilot(mode))insist(input.allowEvidence===true,'请确认允许向 '+pilotNames[mode]+' 发送匿名构件摘要。')
    const prompt=string(input.prompt,2000,'任务描述')
    const changes=validateChanges(input.changes??{})
    if (input.parent) {
      const old=store.run(input.parent)
      insist(old.project===p.id,'不同项目之间不能继承构件审批')
      if (!editable) {
        insist(!old.manual,'工作副本包含手动编辑，请在 Lapin 中修改后重新复测。')
        insist(old.status==='review' && old.draftHash,'只能修订当前待审草稿。',409)
        insist(Object.keys(changes).length,'请先添加审查意见或构件修改。')
        insist(old.base===(p.versions.at(-1)?.number||0),'基底已有变化，请新建任务并重新检测。',409)
        insist(JSON.stringify(old.box)===JSON.stringify(input.box) &&
          JSON.stringify(old.graph.nodes.find(n=>n.type==='detect')?.params)===
          JSON.stringify(graph.nodes.find(n=>n.type==='detect')?.params),'改变空间范围或检测参数后，请重新选择构件。')
        for (const [key,v] of Object.entries(changes)) {
          const item=old.elements.find(x=>x.key===key)
          const earlier=old.changes[key]
          if(!item && earlier && JSON.stringify(earlier)===JSON.stringify(v))continue
          insist(item || earlier?.omit,'找不到批注对应的构件 '+key)
          if (!item && earlier?.omit && v.omit) continue
          if(v.regularize&& !earlier?.regularize) {
            insist((old.audit?.verified||old.inherited)&&item?.kind==='slab'&&!v.omit,'只能规整待审稿中保留的楼板。')
            insist(!old.inspections?.[key],'请先撤销此板的人工核对记录。')
            const trial=old.slabTrials?.find(t=>t.key===key&&t.baseHash===old.draftHash)
            insist(trial?.status==='ready'&&trial.hash,'请先试算该楼板的规整轮廓并确认通过复测。',409)
            insist(v.top===undefined&&v.thickness===undefined&&v.base===undefined,'规整板边时请单独提交其他尺寸修改。')
          }
          if (v.kind) insist(item && ['opening','door','window'].includes(item.kind),'该构件不属于洞口')
          if (v.thickness || v.base!==undefined || v.top!==undefined) {
            const native=!!(old.audit?.verified || old.inherited)
            insist(item && (item.kind==='wall'||native&&(item.kind==='column'&&v.thickness===undefined||
              item.kind==='slab'&&v.base===undefined)),'此类构件不支持所选的尺寸调整')
            const base=v.base??item.base,top=v.top??item.top
            if (base!==undefined&&top!==undefined) insist(top>base,key+' 墙顶必须高于墙底。')
          }
        }
        if(old.audit?.verified||old.inherited) {
          // Rebuilding from detection loses the retained wall offsets and frame
          // positions. Apply only human deltas to a clone of the reviewed file.
          const edits:Record<string,Change>={}
          for(const [key,change] of Object.entries(changes)){
            if(!old.elements.some(e=>e.key===key)) {
              insist(old.changes[key]?.omit===change.omit,'不能在当前草稿内恢复已被排除的构件。')
              continue
            }
            const delta=Object.fromEntries(Object.entries(change).filter(([field,value])=>old.changes[key]?.[field as keyof Change]!==value))
            if(Object.keys(delta).length)edits[key]=delta
          }
          insist(Object.keys(edits).length,'未找到新的审查修改。')
          for(const [key,value] of Object.entries(old.changes))changes[key]={...value,...changes[key]}
          editable=join(store.runDir(old),'draft.lapin')
          insist(digestFile(editable)===old.draftHash,'原稿文件与审查记录不一致。',409)
          refinement={parent:old,edits}
        }
      }
    } else insist(Object.keys(changes).length===0,'修改必须引用已审查的任务')
    const steps: Record<string,Step>={}
    for (const node of queue) steps[node.id]={state:'pending'}
    const run: Run={
      id:randomUUID(), project:p.id, title:string(input.title||prompt.slice(0,36),80),
      prompt, graph, box:validateBox(input.box,p.scan.bounds), agents,
      status:'queued', created:Date.now(), base:p.versions.at(-1)?.number||0,
      session:input.session && /^ses_[a-zA-Z0-9_-]+$/.test(input.session)?input.session:undefined,
      trace:Array.isArray(input.trace)?input.trace.filter(x=>['brief','submit_plan','submit_revision'].includes(x)).slice(0,10):undefined,
      steps,log:[],planner:string(input.planner||'工作流',100), changes, parent:input.parent,
      note:input.note ? string(input.note,1200,'说明'):undefined,elements:[],skipped:[]
    }
    if(auto)run.audit=createAudit(mode,Number(settings.maxTrials??8),refinement?.edits?undefined:refinement?.opening?.hash??refinement?.parent.draftHash,refinement?.scope)
    if (editable) {
      if(!refinement)run.manual=true
      const folder=store.runDir(run)
      mkdirSync(folder,{recursive:true})
      copyFileSync(editable,join(folder,'input.lapin'),constants.COPYFILE_EXCL)
      if(refinement){
        const prev=refinement.parent
        insist(digestFile(join(folder,'input.lapin'))===(refinement.opening?.hash??prev.draftHash),'复制期间草稿已更改。',409)
        copyFileSync(join(store.runDir(prev),'detection.json'),join(folder,'detection.json'),constants.COPYFILE_EXCL)
        run.inherited={hash:prev.draftHash!,inspections:structuredClone(prev.inspections),edits:refinement.edits,opening:refinement.opening}
        run.inspections=structuredClone(prev.inspections)
        if(refinement.edits&&run.inspections) {
          for(const key of Object.keys(run.inspections)) {
            const item=prev.elements.find(e=>e.key===key)
            if(refinement.edits[key] || (item?.hostKey&&refinement.edits[item.hostKey]) ||
              prev.elements.some(e=>e.hostKey===key&&refinement!.edits![e.key]))delete run.inspections[key]
          }
        }
        run.skipped=structuredClone(prev.skipped)
        run.candidates=prev.candidates
        run.planes=prev.planes
      }
      if(existing) {
        insist(digestFile(join(folder,'input.lapin'))===existing.digest,'复制期间工程已发生变化，未提交任务。请保存后重试。',409)
        run.existing=existing
      }
      for (const n of queue) if (['filter','detect','union','build'].includes(n.type) && !(n.type==='build'&&refinement?.edits))
        run.steps[n.id]={state:'skipped',message:refinement?'沿用原稿构件':'保留人工建模结果'}
    }
    store.data.runs.unshift(run)
    store.persist()
    this.pump()
    return run
  }

  action(r: Run, op: string) {
    const ctrl=this.control.get(r.id)
    if (op==='cancel') {
      insist(['running','queued','paused'].includes(r.status),'该任务已结束')
      r.status='cancelled'
      r.ended=Date.now()
      r.pauseRequested=false
      r.log.push({time:Date.now(),agent:'human',text:'已取消任务，未更改正式模型'})
      ctrl?.cancel.abort()
      ctrl?.resume?.()
    } else if(op==='handoff'){
      insist(ctrl && r.audit && !r.audit.stopRequested && ['running','paused'].includes(r.status)
        && !['complete','verifying'].includes(r.audit.phase),'当前不能提前交审')
      r.audit.stopRequested=true
      r.pauseRequested=false
      ctrl.pilotStop.abort()
      ctrl.resume?.()
      r.log.push({time:Date.now(),agent:'human',text:'请求结束试修，完成当前验收后交审'})
    } else if (op==='pause') {
      insist(r.status==='running' && !r.pauseRequested,'当前任务无法暂停')
      r.pauseRequested=true
    } else {
      insist(op==='resume' && !!ctrl && ((r.status==='running' && r.pauseRequested) || r.status==='paused'),'当前任务没有暂停')
      r.pauseRequested=false
      ctrl?.resume?.()
    }
    this.store.persist()
  }

  pump() {
    const next=this.store.data.runs.findLast(r=>r.status==='queued')
    if (!next || this.control.size>=2) return
    const ctrl={cancel:new AbortController(),pilotStop:new AbortController()}
    this.control.set(next.id,ctrl)
    void this.execute(next,ctrl).finally(()=>{
      this.control.delete(next.id)
      this.pump()
    })
  }

  async execute(r: Run, ctrl: Control) {
    const store=this.store
    const dir=store.runDir(r)
    const signal=ctrl.cancel.signal
    let native: Native | undefined
    let current: FlowNode | undefined
    let lastProgress=0
    const log=(agent: string, text: string, detail?: string, tone?:LogEntry['tone'])=>{
      r.log.push({agent,text,detail,tone,time:Date.now(),node:current?.id})
    }
    const progress=(fraction: number, msg: string)=>{
      if (!current || signal.aborted || Date.now()-lastProgress<300) return
      lastProgress=Date.now()
      const step=r.steps[current.id]
      step.progress=Math.max(0,Math.min(1,fraction))
      if (msg) step.message=msg
      store.persist()
    }
    const checkpoint=async()=>{
      signal.throwIfAborted()
      if(!r.pauseRequested)return
      r.status='paused'
      log('human','已暂停，保留当前建模会话')
      store.persist()
      await new Promise<void>(ok=>{ctrl.resume=ok})
      ctrl.resume=undefined
      signal.throwIfAborted()
      r.status='running'
      log('human','已继续执行')
      store.persist()
    }
    const refinement=r.inherited && r.parent ? store.run(r.parent) : undefined
    try {
      const p=store.project(r.project)
      const {queue,inputs}=schedule(r.graph,r.agents)
      r.status='running'
      r.started=Date.now()
      const source=store.source(p)
      mkdirSync(dir,{recursive:true})
      const base = r.base ? store.publishedFile(p,r.base) : undefined
      if (base) insist(p.versions[r.base-1].digest===digestFile(base),'基底文件与发布时不一致')
      native=new Native(signal)
      if (r.trace?.length) log('lead', 'OpenCode 已提交工作流提案',r.trace.map(x=>'lapin_'+x).join(' → '))
      log('lead','已分派 '+queue.filter(n=>r.steps[n.id].state!=='skipped').length+' 个步骤，基于 '+(r.existing?.file||(r.manual?'编辑副本':r.base?'正式模型 v'+r.base:'空白模型'))+' 创建独立草稿', r.note)
      const results = new Map<string,Candidate[]>()
      let detected: Candidate[]=[]
      let built: Built[]=[]
      const checkParams=queue.find(n=>n.type==='check')!.params
      const detectParams=queue.find(n=>n.type==='detect')!.params
      for (const n of queue) {
        if (r.steps[n.id].state==='skipped') continue
        await checkpoint()
        current=n
        const step=r.steps[n.id]
        step.state='running'
        store.persist()
        const start=Date.now()
        const params=n.params
        const predecessors=inputs.get(n.id)!.flatMap(id=>results.get(id)??[])
        let detail: string | undefined
        let warn=false
        signal.throwIfAborted()
        switch (n.type) {
          case 'source': {
            if(refinement?.detectionHash)insist(digestFile(join(dir,'detection.json'))===refinement.detectionHash,
              '返工目标已变化，原始检测记录不一致，请重新审查。',409)
            const manual=r.manual||refinement ? {editable:join(dir,'input.lapin'),refine:!!refinement,
              priorKeys:r.parent?{...Object.fromEntries(store.run(r.parent).elements.map(e=>[e.modelId,e.key])),
                ...r.inherited?.opening?{[r.inherited.opening.modelId]:r.inherited.opening.key}:{}}:undefined} : {}
            const data=await native.call<Scan & {candidates:Candidate[];changes:Run['delta']}>({op:'open',source,dir,base,sample:false,...manual},progress)
            if(refinement) {
              detected=data.candidates
              insist(detected.length===refinement.elements.length+(r.inherited?.opening?1:0),'原稿与待复测的构件数量不一致')
              writeJson(join(dir,'build.json'),{source:'refine',parent:refinement.id,candidates:detected})
            }else if(r.manual) {
              detected=data.candidates
              r.delta=data.changes
              r.candidates=detected.length
              insist(detected.length,'工作副本没有可复测的构件。')
              writeJson(join(dir,'detection.json'),{source:'manual',candidates:detected})
              built=detected.map(c=>({key:c.key,id:c.id,kind:c.kind}))
            }
            step.message='已关联 '+data.points.toLocaleString('en-US')+' 个点'
            detail=p.file+' · '+data.format
            break
          }
          case 'scope': {
            const data=await native.call<{points:number;samples:number}>({op:'sample',box:r.box},progress)
            r.points=data.points; r.samples=data.samples
            insist(data.points>=1000,'指定区域内点数不足 1,000，请扩大范围或调整标高')
            step.message='区域内 '+data.points.toLocaleString('en-US')+' 点'
            detail='XYZ 范围（m）  '+r.box.slice(0,3).join(', ')+' → '+r.box.slice(3).join(', ')
            break
          }
          case 'detect': {
            const requested = new Set(params.kinds as Kind[])
            if (['door','window','opening'].some(k=>requested.has(k as Kind))) requested.add('wall')
            const detect = await native.call<Detection>({op:'detect',box:r.box,density:params.density,
              kinds:[...requested],manhattan:params.manhattan},progress)
            detected=detect.candidates
            r.candidates=detected.length
            r.planes=detect.planes
            writeJson(join(dir,'detection.json'),detect)
            insist(detected.length,'没有找到目标构件。请调整区域、采样密度或检测类别。')
            results.set(n.id,detected)
            step.message='识别到 '+detected.length+' 个候选构件'
            detail=summary(detected)+'。'+detect.planes+' 个平面，检测使用 '+detect.points.toLocaleString('en-US')+' 个点。'
            break
          }
          case 'filter': {
            const selected=filterCandidates(predecessors,params)
            results.set(n.id,selected)
            step.message='保留 '+selected.length+' / '+predecessors.length+' 个候选'
            detail='最低置信度 '+Math.round(Number(params.minConfidence)*100)+'%，最短墙长 '+params.minLength+' m'
            break
          }
          case 'union': {
            const unique=[...new Map(predecessors.map(c=>[c.key,c])).values()]
            results.set(n.id,unique)
            step.message='合并后保留 '+unique.length+' 个候选'
            detail='去除重复 '+(predecessors.length-unique.length)+' 项'
            break
          }
          case 'build': {
            if(refinement && r.inherited?.edits) {
              const revised=await native.call<Result & {candidates:Candidate[]}>({op:'revise',changes:r.inherited.edits},progress)
              for(const [key,change] of Object.entries(r.inherited.edits))if(change.regularize){
                const preview=refinement.slabTrials?.find(t=>t.key===key&&t.baseHash===refinement.draftHash)
                const start=detected.find(c=>c.key===key),end=revised.candidates.find(c=>c.key===key)
                insist(preview?.status==='ready'&&start&&end,'未找到经复测的板边试算。')
                validateOutline(start,end)
                insist(JSON.stringify(end.outline)===JSON.stringify(preview.after),'板边轮廓与预览不一致。')
                ;(r.slabRevision??=[]).push(preview)
              }
              detected=revised.candidates
              built=revised.elements
              insist(built.length>0 && built.length===detected.length,'修订后没有可复核的构件。')
              for(const old of refinement.elements) {
                const now=detected.find(e=>e.key===old.key)
                const edit=r.inherited.edits[old.key]
                if(edit?.omit || old.hostKey&&r.inherited.edits[old.hostKey]?.omit)insist(!now,'未能按审查意见排除 '+old.key)
                else insist(now && now.kind===(edit?.kind??old.kind) && now.hostKey===old.hostKey &&
                  (now.id===old.modelId || now.kind!==old.kind),'人工修订影响了未授权的构件或关系 '+old.key)
              }
              r.skipped.push(...revised.skipped??[])
              writeJson(join(dir,'build.json'),revised)
              step.message='已在保留稿上应用 '+Object.keys(r.inherited.edits).length+' 处人工修订'
              detail='保留原稿中其余构件的标识与尺寸。'
              break
            }
            const desired=new Set(detectParams.kinds as Kind[])
            const keep = new Set(predecessors.filter(c=>desired.has(c.kind) && !r.changes[c.key]?.omit).map(c=>c.key))
            const prior = r.parent ? JSON.parse(readFileSync(join(store.runDir(store.run(r.parent)),'detection.json'),'utf8')) as Detection : null
            const overrides: Record<string,Change>={}
            for (const [key,change] of Object.entries(r.changes)) {
              const {thickness,kind,base,top}=change
              if (!change.omit) overrides[key]={thickness,kind,base,top}
              insist(prior && sameObservation(prior.candidates,detected,key),'返工目标已变化，请重新审查 '+key)
            }
            for (const c of detected) {
              if (!keep.has(c.key)) continue
              if (c.hostKey && !keep.has(c.hostKey)) {
                if (r.changes[c.hostKey]?.omit || !predecessors.some(x=>x.key===c.hostKey)) {
                  keep.delete(c.key)
                  r.skipped.push({key:c.key,reason:'宿主墙 '+c.hostKey+' 已排除'})
                } else keep.add(c.hostKey)
              }
            }
            for (const c of detected) if (!keep.has(c.key) && !r.skipped.some(x=>x.key===c.key)) {
              r.skipped.push({key:c.key,reason:r.changes[c.key]?.omit ? '根据审查意见排除' : c.weakOpening?'未见洞深或边框证据，且拟合偏差过大':'未通过工作流筛选'})
            }
            insist(keep.size,'筛选后没有可建模的候选，请降低阈值或恢复宿主墙。')
            const data=await native.call<Result>({op:'build',keys:[...keep],thickness:params.thickness,overrides},progress)
            writeJson(join(dir,'build.json'),data)
            built=data.elements
            r.skipped.push(...data.skipped??[])
            insist(built.length,'没有新增构件。该区域可能已经建模，请查看跳过记录并调整范围。')
            step.message='已生成 '+built.length+' 个原生构件'
            detail=summary(built)+'。'+r.skipped.length+' 项已排除或跳过。'
            break
          }
          case 'check': {
            const checked=await native.call<Result>({op:'check',tolerance:checkParams.tolerance},progress)
            writeJson(join(dir,'deviation.json'),checked)
            if(r.manual||refinement) built=checked.elements
            r.elements=built.map(e=>{
              const c=detected.find(x=>x.key===e.key)
              const measure=checked.elements.find(x=>x.key===e.key)
              insist(c && measure && measure.id===e.id,'复测构件与模型不一致')
              return evaluate(c,measure,checkParams,r.changes[c.key])
            })
            for(const trial of r.slabRevision??[]){
              const e=r.elements.find(e=>e.key===trial.key)
              insist(e&&e.kind==='slab'&&e.p95===trial.p95After&&e.coverage===trial.coverageAfter,
                '板边复测与预览不一致，请单独提交规整修改。')
            }
            if(refinement && !r.inherited?.edits){
              const added=r.inherited?.opening
              if(added)insist(r.elements.some(e=>e.proposal && e.kind==='opening' && e.key===added.key && e.modelId===added.modelId),
                '未找到人工采纳的原生洞口。')
              verifyIdentity(refinement.elements,r.elements.filter(e=>e.key!==added?.key))
            }
            if(r.audit) {
              log(n.agent,'初检完成 · '+r.elements.filter(e=>e.issues.length).length+' / '+r.elements.length+' 个构件需复核')
              await investigate({run:r,prior:refinement,dir,base,source,native,signal,pilotStop:ctrl.pilotStop,log,checkpoint,persist:()=>store.persist()})
            }
            const count=r.elements.filter(e=>e.issues.length).length
            warn=!!count
            step.message='完成复测，'+count+' 个构件需复核'
            detail='P95 容差 '+Math.round(Number(checkParams.tolerance)*1000)+' mm，最低覆盖率 '+Math.round(Number(checkParams.minCoverage)*100)+'%。单面观测的墙厚单独标记。'
            break
          }
          case 'save': {
            const saved=r.audit?{verified:r.audit.verified}:await native.call<{verified:boolean}>({op:'save'},progress)
            store.source(p)
            insist(saved.verified,'模型重开校验失败，未提交草稿。')
            for (const file of ['draft.lapin','mesh.json','draft.ifc']) insist(statSync(join(dir,file)).size,'建模产物不完整')
            if(refinement)insist(refinement.status==='review' && refinement.draftHash===r.inherited!.hash &&
              (p.versions.at(-1)?.number||0)===r.base && digestFile(join(store.runDir(refinement),'draft.lapin'))===refinement.draftHash &&
              JSON.stringify(refinement.inspections)===JSON.stringify(r.inherited!.inspections),'原稿审查或正式版本已变化，保留原稿。请重新自查。',409)
            r.detectionHash=digestFile(join(dir,'detection.json'))
            r.draftHash=digestFile(join(dir,'draft.lapin'))
            publishAudit(r,dir)
            step.message='草稿通过重开校验，等待人工审查'
            detail='已生成 Lapin 模型、IFC 文件及逐构件复测记录。'
            break
          }
        }
        signal.throwIfAborted()
        step.ms=Date.now()-start
        step.state='done'
        step.progress=1
        log(n.agent,step.message!,detail,warn?'warn':undefined)
        current=undefined
        store.persist()
      }
      r.status='review'
      if (r.parent) {
        const previous=store.run(r.parent)
        if(previous.status==='review') {
          previous.status='superseded'
          previous.replacedBy=r.id
          previous.log.push({time:Date.now(),agent:'lead',text:'已生成新的待审草稿',detail:r.id})
        }
      }
    } catch(e) {
      if (current) r.steps[current.id].state=signal.aborted?'skipped':'failed'
      if (!signal.aborted) {
        r.status='failed'
        r.error=(e as Error).message
        log(current?.agent || 'lead',r.error,undefined,'error')
      }
    } finally {
      native?.close()
      r.ended=Date.now()
      r.pauseRequested=false
      store.persist()
    }
  }
}
