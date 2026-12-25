import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Candidate, ReviewItem, Run } from '../../ui/src/modules/scan/production/types.ts'
import type { Adjustments, Audit, AutonomyMode, Finding, Observation, Proposal, Trial } from '../../ui/src/modules/scan/production/autonomy.ts'
import { categoryNames, describeEdits, isPilot, outcomeNames, pilotNames } from '../../ui/src/modules/scan/production/autonomy.ts'
import { Native } from './native.ts'
import { exploreWalls } from './explore.ts'
import { trySlab } from './slabs.ts'
import { exploreColumns } from './columns.ts'
import { compareMeshes, readMeshes } from './paired.ts'
import { runPilot } from './pilot.ts'
import { insist } from './policy.ts'
import { assess, evaluate, score, verifyIdentity } from './quality.ts'
import type { Built } from './quality.ts'
import { digestFile, writeJson } from './store.ts'

const artifacts=['draft.lapin','draft.ifc','mesh.json','deviation.json','build.json']
function copyArtifacts(from:string,to:string) {
  mkdirSync(to,{recursive:true})
  for(const name of artifacts)if(existsSync(join(from,name)))copyFileSync(join(from,name),join(to,name))
}
type Context = {
  prior?:Run
  run:Run
  dir:string
  base?:string
  source:string
  native:Native
  signal:AbortSignal
  pilotStop:AbortController
  log:(agent:string,text:string,detail?:string,tone?:'warn'|'error')=>void
  checkpoint:()=>Promise<void>
  persist:()=>void
}

export function createAudit(mode:AutonomyMode,limit:number,parentHash?:string,scope?:string[]):Audit {
  return {mode,limit,parentHash,scope,phase:'waiting',message:'建模后将自动复测与试修',locked:[],
    observations:[],trials:[],retained:0,findings:[]}
}

export function protect(run:Run) {
  // A hosted opening and its wall cannot be edited independently of a manual lock.
  const fixed=new Set([...Object.keys(run.inspections??{}), ...Object.keys(run.changes)])
  for(const e of run.elements)if(e.hostKey && fixed.has(e.key))fixed.add(e.hostKey)
  for(const e of run.elements)if(e.hostKey && fixed.has(e.hostKey))fixed.add(e.key)
  return fixed
}

// Retest on a changed observation, tolerance, pose, measurement or a targeted
// human request. Do not repeatedly replay the same veto on unchanged evidence.
export function priorVeto(prior:Run|undefined,r:Run,o:Observation,p:Proposal) {
  if(!prior?.audit || r.audit?.scope || prior.project!==r.project || r.base!==prior.base ||
    JSON.stringify(r.box)!==JSON.stringify(prior.box) || Object.keys(p.edits).length!==1 || !p.edits[o.key])return
  const rule=(run:Run)=>{
    const s=run.graph.nodes.find(n=>n.type==='check')?.params
    return [s?.tolerance,s?.minCoverage]
  }
  if(JSON.stringify(rule(prior))!==JSON.stringify(rule(r)))return
  const old=prior.elements.find(v=>v.key===o.key), current=r.elements.find(v=>v.key===o.key)
  if(!old || !current || old.modelId!==current.modelId || old.hostKey!==current.hostKey ||
    JSON.stringify(score(old))!==JSON.stringify(score(current)) || JSON.stringify(old.evidence)!==JSON.stringify(current.evidence))return
  const comparison=prior.audit.followup?.find(v=>v.key===o.key)??prior.audit.observations.find(v=>v.key===o.key)
  if(!comparison||JSON.stringify([o.box,o.metrics,o.profile])!==JSON.stringify([comparison.box,comparison.metrics,comparison.profile]))return
  const same=(other:Proposal)=>JSON.stringify(other.edits)===JSON.stringify(p.edits)&&other.label===p.label
  if(!comparison.options.some(same))return
  const veto=prior.audit.trials.find(t=>t.status==='reverted'&&t.proposals.length===1&&same(t.proposals[0]))
  if(veto)return {run:prior.id,trial:veto.number,key:o.key,label:p.label,reasons:veto.reasons}
  return prior.audit.remembered?.find(v=>v.key===o.key&&v.label===p.label)
}

export function finding(item:ReviewItem,audit:Audit):Finding {
  const key=item.key, issues=item.issues.join(' ')
  const touched=audit.trials.some(t=>t.status==='kept' && t.reasons.some(reason=>reason.startsWith(key+' ')))
  const state:Finding['state']=audit.locked.includes(key)?'locked':
    item.issues.length?(touched?'improved':'deferred'):(audit.original?.elements.find(e=>e.key===key)?.issues.length?'resolved':'verified')
  const result=(category:Finding['category'],action:string)=>({key,category,state,action})
  const metrics=audit.observations.find(o=>o.key===key)?.metrics
  if(state==='locked')return result('protected','保留人工批注与关联构件，复核时请对照原意见。')
  if(audit.columnTrial?.status==='verified'&&audit.columnTrial.keys.includes(key)){
    const c=audit.columns!.find(c=>c.key===key)!
    return result('column','建议按 '+c.opening+' 门垛处理。'+c.samples+' 个近柱样点中，'+c.assembly+' 个也贴合门、墙或端部楼板。已在独立副本试算。')
  }
  if(audit.columnTrial?.tests?.some(t=>t.status==='blocked'&&t.keys.includes(key)))
    return result('column','此处可能是门垛，去重试算未通过检查。保留原柱，核对墙端与洞边的连接。')
  if(metrics?.jambRisk && metrics.relatedOpening)return result(metrics.columnContradiction?'column':'conflict','此柱与 '+metrics.relatedOpening+' 的门垛位置及高度吻合。请核对折角、门头与柱身是否为同一构造。')
  if(metrics?.columnContradiction)return result('column',metrics.solidRisk?'柱芯或柱脚有穿透回波，请核实是否真有独立实体。':'局部截面更贴合折线，请对照墙角、门垛或其他构造。')
  if(metrics?.possibleFalsePositive && item.kind==='column')return result('uncertain','截面缺少稳定的柱面支撑。检查地面能否穿过柱心，确认是否属于墙角或门框。')
  if(!item.issues.length)return result('ok',state==='resolved'?'原问题已通过复测，建议抽查修订效果。':'当前规则未发现异常，可抽查。')
  if(/重叠|相交|框体|孤立/.test(issues))return result('conflict',item.hostKey?
    '将 '+item.hostKey+' 和框体一起隔离，检查框肩与墙背面的实测位置。':'对照相邻墙、楼板和洞口，确认构件边界与归属。')
  if(/顶高|顶低|标高待核/.test(issues))return result('geometry',item.kind==='column'?
    '查看柱身上下连续性，排除门垛、家具后再确定柱顶。':'在剖面检查墙顶与顶板交接，确认是否贯穿吊顶。')
  if(/范围|框选/.test(issues))return result('boundary','沿标记边界向外查看点云，确认构件是否延伸到任务范围以外。')
  if(/单面|仅见|板厚/.test(issues))return result('missing',item.kind==='slab'?
    '补充另一侧扫描或核对板厚图纸，单侧表面无法确定厚度。':'核对墙背面、洞口侧壁或图纸后再确定厚度。')
  if(/P95/.test(issues))return result('geometry','查看偏差着色与截面，分辨相邻物体、遮挡和实际几何偏移。')
  return result('uncertain','检查遮挡和测点分布，确认候选类型，必要时补扫。')
}

export function renderHandoff(r:Run) {
  const a=r.audit!, check=r.graph.nodes.find(n=>n.type==='check')!.params
  const count=(rows:{issues:string[]}[])=>rows.filter(e=>e.issues.length).length
  const mm=(v?:number)=>v==null?'—':(v*1000).toFixed(1)
  const clean=(v:string)=>v.replace(/[|\r\n<>]/g,' ')
  const lines=['# Scan2BIM 自查与审查交接','',
    '任务 '+r.id+' · 基底 v'+r.base+' · 待人工决定。此报告记录生成草稿时的状态。','',
    '## 验收结果','',
    '共 '+r.elements.length+' 个构件。初检 '+count(a.original!.elements)+' 个需复核，当前 '+count(r.elements)+' 个需复核。'+
    '共探查 '+a.observations.length+' 个构件，执行 '+a.trials.length+' 次试修，保留 '+a.trials.filter(t=>t.status==='kept').length+' 次。','',
    'P95 容差 '+mm(Number(check.tolerance))+' mm，最低覆盖率 '+(Number(check.minCoverage)*100).toFixed(1)+'%。原始点云复测与固定预览样本对照分开计算。','',
    '执行方式 '+(isPilot(a.mode)?pilotNames[a.mode]+' 与本地工具':'本地几何规则')+'。'+(a.stopped??'')+' '+(a.pilot?.fallback??''),'',
    '初检模型 SHA-256 `'+a.original!.hash+'`  ','提交模型 SHA-256 `'+r.draftHash+'`','',
    '## 构件与处理建议','',
    '| 编号 | 处理 | 类型 | 初检 → 最终 P95 (mm) | 覆盖率 | 剩余问题 | 建议 |',
    '|---|---|---|---:|---:|---|---|']
  for(const e of r.elements) {
    const f=a.findings.find(f=>f.key===e.key)!
    const initial=a.original!.elements.find(i=>i.key===e.key)
    lines.push('| '+[e.key,outcomeNames[f.state],categoryNames[f.category],mm(initial?.p95)+' → '+mm(e.p95),
      e.coverage==null?'—':(100*e.coverage).toFixed(1)+'%',clean(e.issues.join('、')||'无'),clean(f.action)].join(' | ')+' |')
  }
  lines.push('','## 每轮试修与对照','')
  for(const t of a.trials){
    lines.push('### 第 '+t.number+' 轮 · '+(t.status==='kept'?'保留':t.status==='error'?'未完成':'撤回')+' · '+t.source,'',
      '从第 '+t.parent+' 轮出发（0 为初检）。'+t.proposals.map(p=>describeEdits(p.edits)).join('，')+'。','',
      ...t.proposals.map(p=>'- '+clean(p.reason)),...t.reasons.map(x=>'- '+clean(x)))
    for(const {key,before,after,paired:p} of t.comparisons)lines.push('- '+key+' 原始点云 P95 '+mm(before.p95)+' → '+mm(after.p95)+' mm'+
      (p?'，相同 '+p.count+' 点的 P95 '+mm(p.before.p95)+' → '+mm(p.after.p95)+' mm':''))
    lines.push('')
  }
  if(!a.trials.length)lines.push('没有执行试修。','')
  for(const past of a.remembered??[])lines.push('- '+past.key+' 本次取证未变化，未重复执行 '+past.run+' 第 '+past.trial+' 轮已撤回的方案。'+past.reasons.join('。'))
  lines.push('## 局部点云记录','')
  for(const o of a.observations)lines.push('- '+o.key+' · '+o.points+' 点 · '+clean(o.summary))
  if(a.followup?.length) {
    lines.push('','## 保留稿再次取证','')
    for(const o of a.followup)lines.push('- '+o.key+' · '+o.points+' 点 · '+clean(o.summary))
  }
  if(r.slabRevision?.length||r.slabTrials?.length) {
    lines.push('','## 楼板边界规整','')
    for(const t of [...r.slabRevision??[],...r.slabTrials??[]]) {
      lines.push('- '+t.key+' · '+(r.slabRevision?.includes(t)?'已在修订稿中应用':t.status==='ready'?'试算通过，未采纳':'试算未通过')+
        '。'+t.before.length+' → '+(t.after.length||'—')+' 边，P95 '+mm(t.p95Before)+' → '+mm(t.p95After)+' mm。'+clean(t.reason))
    }
  }
  if(a.columns?.length) {
    lines.push('','## 圆柱与其他构件的重合证据','',
      '在保留稿的固定样本中，统计到圆柱实体距离不超过 '+mm(a.columns[0].band)+' mm 的点。每点只计一次。门洞组合仅计关联门、宿主墙和紧邻柱顶底的楼板，其他圆柱不参与解释。','',
      '| 编号 | 近柱点 | 任何非柱表面可解释 | 独有样点 | 门与墙 | 含上下端楼板 | 最近的其他表面 |',
      '|---|---:|---:|---:|---:|---:|---|')
    for(const c of a.columns)lines.push('| '+[c.key,c.samples,c.shared,c.samples-c.shared,c.opening?c.jamb:'—',
      c.opening?c.assembly:'—',c.sharedWith.map(h=>h.key+' '+h.count).join('、')||'—'].join(' | ')+' |')
    if(a.columnTrial)lines.push('','试算 '+a.columnTrial.keys.join('、')+' 暂不作为独立圆柱。'+clean(a.columnTrial.reason)+
      ' 试算副本不会自行替换草稿或改变正式版本。')
    for(const t of a.columnTrial?.tests??[]){
      lines.push('', '- 试算 '+t.number+' · '+t.keys.join('、')+' · '+(t.status==='verified'?'通过':'未通过')+'。'+clean(t.reason))
      for(const c of t.comparisons??[])if(c.paired)lines.push('  - '+c.key+' 原生 P95 '+mm(c.before.p95)+' → '+mm(c.after.p95)+
        ' mm，同点 '+c.paired.count+' 个的 P95 '+mm(c.paired.before.p95)+' → '+mm(c.paired.after.p95)+' mm。')
      for(const c of t.recheck??[])lines.push('  - '+c.key+' 排除后仍有 '+c.assembly+' / '+c.samples+' 点由门、墙或端部楼板解释。')
    }
    if(a.columnTrial?.hash)lines.push('', '试算副本 SHA-256 `'+a.columnTrial.hash+'`')
  }
  if(a.wallsExplored){
    lines.push('','## 漏项探索','', '已核对 '+a.wallsExplored+' 面墙的连续性。试建洞口位于单独副本，未写入本报告对应的保留稿。','')
    for(const d of a.discoveries??[])lines.push('### '+d.key+' · '+d.hostKey+' 墙上的疑似洞口','',
      '净宽 '+mm(d.width)+' mm，净高 '+mm(d.head-d.bottom)+' mm。'+clean(d.summary),
      '',clean(d.reason??'尚未试建。'),
      d.crossCheck?'同点对照中，墙面距离增加至少 10 mm 的 '+d.crossCheck.changed+' 点里，'+d.crossCheck.supported+
        ' 点仍落在未改变的邻接构件容差内。'+d.crossCheck.support.map(v=>v.key+' '+v.count+' 点').join('、')+'。整体 P95 '+
        mm(d.crossCheck.assembly.before.p95)+' → '+mm(d.crossCheck.assembly.after.p95)+' mm。保留墙面单项未通过的判断。':'','')
  }
  return lines.join('\n')+'\n'
}

export function publishAudit(run:Run,dir:string) {
  if(!run.audit)return
  writeJson(join(dir,'audit.json'),run.audit)
  writeFileSync(join(dir,'handoff.md'),renderHandoff(run))
}

// Every attempt starts with a fresh worker and the last accepted file. The writer
// cannot mutate the source draft. A rejected attempt is never used as a parent.
export async function investigate(ctx:Context) {
  const {run:r,dir,base,source,native,signal,pilotStop,log,checkpoint,persist}=ctx
  const a=r.audit!
  const step=r.graph.nodes.find(n=>n.type==='check')!, build=r.graph.nodes.find(n=>n.type==='build')!
  const tolerance=Number(step.params.tolerance)
  const root=join(dir,'audit'), initial=join(root,'initial')
  const model=(d:string)=>join(d,'draft.lapin')
  const fixed=protect(r)
  a.locked=r.elements.filter(e=>fixed.has(e.key)).map(e=>e.key)
  function update(phase:Audit['phase'],message:string) {
    signal.throwIfAborted()
    a.phase=phase
    a.message=message
    r.steps[step.id].message=message
    persist()
  }
  update('measuring','保存初检模型与复测基准')
  const saved=await native.call<{verified:boolean}>({op:'save'})
  insist(saved.verified,'初检模型未通过重开校验')
  copyArtifacts(dir,initial)
  if(a.parentHash){
    // Preserve the byte-exact input when this pass yields no accepted repairs.
    insist(digestFile(join(dir,'input.lapin'))===a.parentHash,'初检前的父稿文件已发生变化')
    copyFileSync(join(dir,'input.lapin'),model(initial))
  }
  a.original={hash:digestFile(model(initial)),elements:r.elements.map(score)}
  const originalElements=r.elements
  const raw=readFileSync(join(dir,'region.bin'))
  insist(raw.length===Number(r.samples)*16,'局部复测点集不完整')
  const points=new Float32Array(raw.buffer,raw.byteOffset,raw.byteLength/4)
  const candidates=r.elements.filter(e=>!a.scope || a.scope.includes(e.key))
  const risk=(item:ReviewItem)=>Number(!fixed.has(item.key))*100+(item.issues.length?20:0)+
    Number(!!item.evidence?.frameExtension)*4+Math.min(item.issues.length,5)+Math.min(5,(item.p95??0)/tolerance)
  const priority=candidates.sort((x,y)=>risk(y)-risk(x)).slice(0,96)
  a.skipped=candidates.length-priority.length
  const eligible=new Set(priority.map(e=>e.key))
  const priorKeys=Object.fromEntries(r.elements.map(e=>[e.modelId,e.key]))
  const accepted=new Set<string>()
  const available=new Map<string,Proposal>()
  const tried=new Set<string>()
  function related(keys:string[]) {
    const links=new Set(keys)
    for(const e of r.elements)if(e.hostKey && links.has(e.key))links.add(e.hostKey)
    for(const e of r.elements)if(e.hostKey && links.has(e.hostKey))links.add(e.key)
    return links
  }
  function safe(option:Proposal) {
    const keys=Object.keys(option.edits)
    return Number.isFinite(option.strength) && option.strength>=.5 && keys.length>0 && keys.length<=4 &&
      keys.every(k=>eligible.has(k) && r.elements.some(e=>e.key===k && e.issues.length) &&
        !a.observations.some(o=>o.key===k&&(o.metrics.possibleFalsePositive || o.metrics.jambRisk || o.metrics.columnContradiction)) &&
        Object.entries(option.edits[k]).length>0 && Object.entries(option.edits[k]).every(([field,value])=>
          ['thickness','base','top','shift','frameDepth','frameOffset'].includes(field) && Number.isFinite(value))) &&
      ![...related(keys)].some(k=>fixed.has(k)||accepted.has(k)||!!a.scope&&!eligible.has(k))
  }
  let best=initial
  const currentHash=()=>a.trials.find(t=>t.number===a.retained)?.hash ?? a.original!.hash
  async function openTrial(worker:Native,folder:string) {
    mkdirSync(folder,{recursive:true})
    insist(digestFile(model(best))===currentHash(),'试修所依据的草稿已更改')
    return worker.call<{candidates:Candidate[]}>({op:'open',source,base,dir:folder,sample:false,
      editable:model(best),priorKeys,refine:true})
  }
  async function probe(keys:string[]) {
    await checkpoint()
    const missing=keys.filter(k=>!a.observations.some(o=>o.key===k))
    if(missing.length && !a.stopRequested) {
      update('probing','检查局部点云 · '+missing.join('、'))
      const data=await native.call<{observations:Observation[]}>({op:'probe',keys:missing,tolerance})
      insist(data.observations.length===missing.length && new Set(data.observations.map(o=>o.key)).size===missing.length,
        '探查结果与目标数量不符')
      for(const o of data.observations) {
        insist(missing.includes(o.key) && r.elements.some(e=>e.key===o.key && e.kind===o.kind),'探查目标不匹配')
        o.options=o.options.map((option,i)=>({...option,id:o.key+'-'+(i+1)}))
        for(const option of o.options)if(safe(option)){
          const past=priorVeto(ctx.prior,r,o,option)
          if(past)(a.remembered??=[]).push(past)
          else available.set(option.id,option)
        }
        a.observations.push(o)
      }
      update('planning','已查 '+a.observations.length+' / '+priority.length+' 个构件 · '+available.size+' 个候选方案')
    }
    return keys.flatMap(key=>a.observations.filter(o=>o.key===key))
  }
  function measure(candidates:Candidate[],data:{elements:Built[]}) {
    return data.elements.map(e=>{
      const c=candidates.find(c=>c.key===e.key)
      const old=r.elements.find(x=>x.key===e.key)
      insist(c && old && c.id===e.id,'模型重开后构件标识不一致')
      return evaluate({...c,confidence:old.confidence,single:old.single || c.single,notes:old.notes},e,step.params,r.changes[e.key])
    })
  }
  async function attempt(proposals:Proposal[],intent:string,origin:AutonomyMode) {
    if(isPilot(origin))await checkpoint()
    insist(!a.stopRequested && proposals.length && proposals.every(p=>safe(p) && available.get(p.id)===p) && a.trials.length<a.limit,
      '试修方案已过期或超过本次预算')
    const edits:Adjustments={}
    for(const p of proposals)for(const [key,patch] of Object.entries(p.edits)){
      insist(!edits[key],'试修方案对同一构件存在重复修改')
      edits[key]=patch
    }
    const signature=proposals.map(p=>p.id).sort().join('/')
    insist(!tried.has(signature),'此方案已经完成验证')
    tried.add(signature)
    const targets=new Set(Object.keys(edits)),allowed=related([...targets])
    const trial:Trial={number:a.trials.length+1,parent:a.retained,started:Date.now(),proposals,intent,
      source:origin,status:'running',reasons:[],comparisons:[]}
    a.trials.push(trial)
    const folder=join(root,'trial-'+trial.number)
    update('repairing','第 '+trial.number+' 次试修 · '+[...targets].join('、'))
    const worker=new Native(signal)
    try {
      await openTrial(worker,folder)
      const repaired=await worker.call<{candidates:Candidate[];elements:Built[]}>({op:'repair',edits})
      writeJson(join(folder,'build.json'),repaired)
      const data=await worker.call<{elements:Built[]}>({op:'check',tolerance})
      writeJson(join(folder,'deviation.json'),data)
      const revised=measure(repaired.candidates,data)
      verifyIdentity(r.elements,revised)
      const result=await worker.call<{verified:boolean}>({op:'save'})
      insist(result.verified,'试修模型重开校验失败')
      trial.hash=digestFile(model(folder))
      update('comparing','第 '+trial.number+' 次对照 · 原始点云与相同采样点')
      const pairs=compareMeshes(points,readMeshes(best),readMeshes(folder),targets,allowed,tolerance)
      if(a.scope)insist([...pairs.keys()].every(k=>eligible.has(k)),'试修影响了所选范围之外的构件')
      const decision=assess(r.elements,revised,targets,pairs,fixed)
      if(decision.accepted&&proposals.some(p=>!Object.keys(p.edits).some(key=>decision.reasons.some(reason=>reason.startsWith(key+' '))))) {
        decision.accepted=false
        decision.reasons=['方案中有独立修改未证明收益，分开复查。']
      }
      if(decision.accepted && accepted.size){
        const all=new Set([...accepted,...targets])
        const cumulative=compareMeshes(points,readMeshes(initial),readMeshes(folder),all,related([...all]),tolerance)
        const overall=assess(originalElements,revised,all,cumulative,fixed)
        if(overall.regressions.length){
          decision.accepted=false
          decision.reasons=overall.regressions.map(reason=>'对照初检稿 · '+reason)
        }
      }
      trial.comparisons=decision.comparisons
      trial.reasons=decision.reasons
      trial.status=decision.accepted?'kept':'reverted'
      if(decision.accepted) {
        best=folder
        a.retained=trial.number
        r.elements=revised
        for(const key of targets)accepted.add(key)
      }
    } catch(error) {
      trial.status='error'
      trial.reasons=[signal.aborted?'任务已取消':(error as Error).message.slice(0,400)]
      signal.throwIfAborted()
    } finally {
      trial.ended=Date.now()
      worker.close()
    }
    log(trial.status==='kept'?build.agent:step.agent,'第 '+trial.number+' 轮 · '+
      (trial.status==='kept'?'保留':'撤回')+' · '+describeEdits(edits),trial.reasons.join('。'),trial.status==='error'?'warn':undefined)
    update('planning',trial.status==='kept'?'已保留改善，检查剩余问题':'未通过验收，已保留上一版')
    return {accepted:trial.status==='kept',reason:trial.status==='error'?'几何操作或模型校验未通过':trial.reasons.slice(0,6).join('。'),
      metrics:trial.comparisons.slice(0,12).map(c=>({key:c.key,beforeP95Mm:mm(c.before.p95),afterP95Mm:mm(c.after.p95),
        coverage:c.after.coverage,pairedPoints:c.paired?.count,issues:c.after.issues.length}))}
  }
  function mm(n?:number){return n==null?undefined:Math.round(n*10000)/10}
  const pilotTargets=priority.filter(e=>e.issues.length).slice(0,24)
  if(isPilot(a.mode) && pilotTargets.length && !a.stopRequested) {
    const mode=a.mode, label=pilotNames[mode]
    const selected=new Set(pilotTargets.map(e=>e.key))
    const brief={toleranceMm:mm(tolerance),minCoverage:step.params.minCoverage,maxTrials:Math.min(3,a.limit),
      targets:pilotTargets.map(e=>({key:e.key,kind:e.kind,issues:e.issues,p95Mm:mm(e.p95),coverage:e.coverage,canEdit:!fixed.has(e.key)}))}
    let comparison:Awaited<ReturnType<typeof attempt>>|undefined
    let inFlight:Promise<unknown>=Promise.resolve()
    a.pilot={trace:[]}
    update('planning',label+' 正在检查复测摘要')
    try {
      const pilot=await runPilot({brief,signal:AbortSignal.any([signal,pilotStop.signal]),
        call:(name,input)=>{
          const task=async()=>{
            signal.throwIfAborted()
            pilotStop.signal.throwIfAborted()
            a.pilot!.trace.push(name)
            if(name==='probe'){
              const observations=await probe(input.keys!)
              return observations.map(o=>({key:o.key,points:o.points,summary:o.summary,
                options:o.options.filter(p=>available.has(p.id)&&safe(p)&&Object.keys(p.edits).every(k=>selected.has(k)))
                  .map(p=>({id:p.id,label:p.label,reason:p.reason,strength:p.strength,targets:Object.keys(p.edits)}))}))
            }
            if(name==='trial'){
              const selection=input.optionIds!.map(id=>available.get(id))
              insist(selection.every((p):p is Proposal=>!!p),'方案不在当前候选范围')
              comparison=await attempt(selection,input.reason!,mode)
              return {measured:true,number:a.trials.length}
            }
            insist(comparison,'尚未执行试修')
            return comparison
          }
          inFlight=task()
          return inFlight
        }},mode)
      a.pilot=pilot
      log(step.agent,label+' 完成工具会话',pilot.trace.map(t=>'lapin_'+t).join(' → '))
    } catch(error) {
      // Never let the local fallback race an in-flight native tool after a timeout.
      await inFlight.catch(()=>{})
      signal.throwIfAborted()
      if(!a.stopRequested) {
        a.pilot.fallback=(error as Error).message.slice(0,140)+' 已改由本机继续。'
        log(step.agent,label+' 未完成工具会话',a.pilot.fallback,'warn')
      }
    }
  }
  // Complete local coverage independently. A failed model recommendation is split
  // into single alternatives to avoid accepting a bad edit with a good one.
  for(let i=0;i<priority.length&&!a.stopRequested;i+=8)await probe(priority.slice(i,i+8).map(e=>e.key))
  if(a.remembered?.length)log(step.agent,'沿用 '+a.remembered.length+' 条撤回记录','取证和复测结果相同，不重复试修。')
  log(step.agent,'已探查 '+a.observations.length+' 个构件的局部点云',
    '可用方案 '+available.size+' 个 · 保护 '+a.locked.length+' 个 · 超出探查上限 '+a.skipped+' 个')
  function remaining(){
    return [...available.values()].filter(p=>safe(p) && !tried.has(p.id))
      .sort((p,q)=>q.strength-p.strength || p.id.localeCompare(q.id))
  }
  while(!a.stopRequested && a.trials.length<a.limit) {
    const option=remaining()[0]
    if(!option)break
    await checkpoint()
    if(a.stopRequested)break
    await attempt([option],option.reason,'local')
  }
  a.stopped=a.stopRequested?'按人工要求提前交审，未尝试剩余方案。':remaining().length?
    '已达到试修次数上限，仍有 '+remaining().length+' 个方案未试。':'当前证据支持的可用方案已检查完毕。'
  await checkpoint()
  update('verifying','重新打开保留稿，复核构件与测量结果')
  const verify=new Native(signal)
  try {
    const opened=await openTrial(verify,join(root,'verify'))
    const check=await verify.call<{elements:Built[]}>({op:'check',tolerance})
    const final=measure(opened.candidates,check)
    verifyIdentity(r.elements,final)
    for(const e of final) {
      const old=r.elements.find(x=>x.key===e.key)!
      insist(['p95','mean','coverage','within','measured'].every(k=>old[k as keyof ReviewItem]===e[k as keyof ReviewItem]) &&
        JSON.stringify(old.issues.slice().sort())===JSON.stringify(e.issues.slice().sort()),e.key+' 重开后复测数据或风险提示不一致')
    }
    writeJson(join(root,'verify','deviation.json'),check)
    insist(digestFile(model(best))===currentHash(),'保留稿在复测期间发生变化')
    copyArtifacts(best,dir)
    r.elements=final
    if(accepted.size&&!a.stopRequested) {
      const keys=[...new Set(a.trials.filter(t=>t.status==='kept').flatMap(t=>t.comparisons.filter(c=>c.paired).map(c=>c.key)))]
      a.followup=[]
      for(let i=0;i<keys.length;i+=8) {
        update('verifying','再次探查修订构件和受影响的邻接面')
        const selected=keys.slice(i,i+8)
        const result=await verify.call<{observations:Observation[]}>({op:'probe',keys:selected,tolerance})
        insist(result.observations.length===selected.length && selected.every(k=>result.observations.some(o=>o.key===k)),'修订后局部探查不完整')
        for(const o of result.observations){
          o.options=o.options.map((option,i)=>({...option,id:o.key+'-after-'+(i+1)}))
          a.followup.push(o)
        }
      }
      log(step.agent,'保留稿再次取证 · '+a.followup.length+' 项','重新检测修订处与邻接面。尚有 '+a.followup.filter(o=>o.options.length).length+' 处可探查线索。')
    }
    if(!a.stopRequested){
      await exploreColumns({run:r,dir,source,base,signal,points,tolerance,checkpoint,measure,update:msg=>update('exploring',msg)})
      if(a.columnTrial)log(step.agent,'门垛与圆柱重复建模试算 · '+a.columnTrial.keys.join('、'),a.columnTrial.reason,
        a.columnTrial.status==='verified'?undefined:'warn')
    }
    for(const e of final) {
      const obs=a.observations.find(o=>o.key===e.key)
      const metrics=obs?.metrics
      if(metrics?.jambRisk && metrics.relatedOpening)e.issues.push('与 '+metrics.relatedOpening+' 洞边及洞顶接近，疑似门垛')
      if(metrics?.columnContradiction)e.issues.push('局部点云与圆柱假设矛盾')
      else if(metrics?.possibleFalsePositive && e.kind==='column')e.issues.push('连续柱面支撑不足')
    }
    const duplicate=a.columnTrial
    if(duplicate?.status==='verified')duplicate.warnings=final.filter(e=>!duplicate.keys.includes(e.key)&&e.issues.length).length
    a.findings=final.map(e=>finding(e,a))
    const wallKeys=priority.filter(e=>e.kind==='wall').map(e=>e.key)
    if(wallKeys.length&&!a.stopRequested) {
      await exploreWalls({worker:verify,run:r,wallKeys,source,base,dir,points,signal,tolerance,checkpoint,measure,
        update:msg=>update('exploring',msg)})
      log(step.agent,'已检查 '+a.wallsExplored+' 面墙的连续性',
        '发现 '+(a.discoveries?.length??0)+' 处可能的遗漏。试建只在独立副本进行。')
    }
    const irregular=priority.filter(e=>e.kind==='slab'&&!fixed.has(e.key)&&Number(e.evidence?.outlineEdges)>24)
      .sort((a,b)=>Number(b.evidence?.outlineEdges)-Number(a.evidence?.outlineEdges)).slice(0,2)
    for(const slab of irregular) {
      if(a.stopRequested)break
      await checkpoint()
      if(a.stopRequested)break
      update('exploring','在副本规整板边并核对原始点云 · '+slab.key)
      const trial=await trySlab({run:r,key:slab.key,signal,dir,source,base})
      ;(r.slabTrials??=[]).push(trial)
      log(build.agent,slab.key+' 板边试算 · '+(trial.status==='ready'?'可对照':'不采纳'),trial.reason)
    }
    if(a.stopRequested)a.stopped='按人工要求提前交审，已完成保留稿复测，后续探索停止。'
    a.verified=true
    update('complete',a.stopped)
  } finally {
    verify.close()
  }
}
