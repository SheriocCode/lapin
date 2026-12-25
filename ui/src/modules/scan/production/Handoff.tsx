import { useState } from 'react'
import { ColumnSection } from './ColumnSection'
import { ArrowRight, Check, CheckCircle2, ChevronLeft, ChevronRight, Crosshair, Download, History, ListChecks, LoaderCircle, RotateCcw, ScanSearch, ShieldCheck, SquareStack } from 'lucide-react'
import type { Audit, AutonomyMode, Finding, Observation, Trial } from './autonomy'
import { categoryNames, describeEdits, isPilot, outcomeNames, pilotNames, stages } from './autonomy'
import { kinds } from './flow/defaults'
import { count, percent, seconds } from './runtime'
import type { ReviewItem, Run, StudioState } from './types'

type PickItem=(key?:string)=>void
export type Refine=(mode:AutonomyMode, limit:number, keys?:string[])=>void
const mm=(v?:number)=>v==null?'—':Number((v*1000).toFixed(1))+' mm'
const pending=(r:Run)=>r.elements.filter(e=>e.issues.length&&!r.inspections?.[e.key])

export function Refinement({r,refine,focus,busy,providers}:{r:Run;refine:Refine;focus?:string;busy:string;providers:StudioState['providers']}) {
  const [mode,setMode]=useState<AutonomyMode>('local')
  const [limit,setLimit]=useState(8)
  const [scoped,setScoped]=useState(false)
  const [open,setOpen]=useState(!r.audit)
  const locked=focus && (r.inspections?.[focus]||r.changes[focus])
  const selected=!!focus&&scoped
  return <div className="ls-refine">
    <button className="ls-foldtitle" onClick={()=>setOpen(!open)} aria-expanded={open}>
      <ScanSearch size={15}/>{r.audit?'继续自查':'让 Agent 先自查'}<ChevronRight className={'ls-push '+(open?'ls-down':'')} size={14}/>
    </button>
    {open&&<div className="ls-refineBody">
      <p className="ls-subtle">在副本中复测、试修，保留原始容差和人工批注。通过验收后仍需你审查。</p>
      <div className="ls-line">
        <select aria-label="自查方式" value={mode} onChange={e=>setMode(e.target.value as AutonomyMode)}>
          <option value="local">本机几何自查</option>
          {Object.entries(pilotNames).map(([id,name])=><option key={id} value={id} disabled={!providers.some(p=>p.id===id)}>{name} 协作</option>)}
        </select>
        <select aria-label="试修次数" value={limit} onChange={e=>setLimit(Number(e.target.value))}>
          {[1,3,5,8,12,16].map(n=><option key={n} value={n}>最多 {n} 次</option>)}
        </select>
      </div>
      {focus&&<label className="ls-line"><input type="checkbox" checked={selected} onChange={e=>setScoped(e.target.checked)}/>仅检查 {focus}{locked?' · 已人工保留':''}</label>}
      {isPilot(mode)&&<p className="ls-subtle">向 {pilotNames[mode]} 发送构件代号、复测摘要与试修选项，最多协作试修 {Math.min(limit,3)} 次。余项或服务中断时由本机继续。原始点云、工程与文件名留在本机。</p>}
      <button className="ls-btn full" disabled={!!busy||isPilot(mode)&&!providers.some(p=>p.id===mode)} onClick={()=>refine(mode,limit,selected?[focus]:undefined)}>
        {busy==='refine'?<LoaderCircle className="ls-spin"/>:<ScanSearch/>}{isPilot(mode)?'允许发送摘要并自查':'自查并试修'}<ArrowRight/>
      </button>
    </div>}
  </div>
}

export function Activity({r,operate}:{r:Run;operate:(op:string)=>void}) {
  const a=r.audit!
  const last=a.trials.at(-1)
  const probing=a.phase!=='waiting'
  const parts=[['建模','waiting'],['取证','measuring','probing'],['试修','planning','repairing','comparing'],['验收','verifying','exploring','complete']]
  const step=parts.findIndex(v=>v.includes(a.phase))
  const node=r.graph.nodes.find(n=>r.steps[n.id].state==='running')
  const canStop=!a.stopRequested&&r.status!=='queued'&&step<3
  return <div className="ls-activity" aria-live="polite">
    <div className="ls-line"><LoaderCircle className={'ls-accent '+(r.status==='running'?'ls-spin':'')} size={16}/>
      <b>{r.status==='paused'?'已暂停':probing?stages[a.phase]:node?.label??'等待开始'}</b>
      <small className="ls-push">{isPilot(a.mode)?pilotNames[a.mode]+' 协作':'本机自查'}</small></div>
    <div className="ls-milestones">{parts.map(([label],i)=><span key={label} className={i===step?'now':i<step?'past':''}>{label}</span>)}</div>
    <p>{a.stopRequested?'结束试修后将验证保留稿。':probing?a.message:node&&r.steps[node.id].message||a.message}</p>
    {a.original&&<div className="ls-line"><small>探查 {a.observations.length} 项</small><small>试修 {a.trials.length} / {a.limit}</small>
      <small>保留 {a.trials.filter(t=>t.status==='kept').length} 次</small></div>}
    {last&&<div className="ls-recent"><div>{last.proposals.map(p=>describeEdits(p.edits)).join(' · ')}</div>
      <small>{last.status==='running'?last.intent:(last.status==='kept'?'保留 · ':'撤回 · ')+last.reasons.join('。')}</small></div>}
    {canStop&&probing&&<button className="ls-inline" onClick={()=>operate('handoff')}><ArrowRight size={14}/>完成当前验收后直接交审</button>}
  </div>
}

export function Outcome({r,pick}:{r:Run;pick:PickItem}) {
  const a=r.audit
  const all=r.elements.length, risk=r.elements.filter(e=>e.issues.length).length
  const todo=pending(r).length, ok=all-risk, checked=risk-todo
  const kept=a?.trials.filter(t=>t.status==='kept')??[]
  const changed=a?.findings.filter(f=>f.state==='resolved'||f.state==='improved')??[]
  const initial=a?.original?.elements.filter(e=>e.issues.length).length
  const best=(a?.original?.elements??[]).map(e=>({key:e.key,from:e.p95,to:r.elements.find(v=>v.key===e.key)?.p95}))
    .filter(e=>e.from!=null&&e.to!=null&&e.from-e.to>=.001).sort((x,y)=>(y.from!-y.to!)-(x.from!-x.to!))[0]
  return <div className="ls-result ls-outcome">
    <div className="ls-line"><ShieldCheck size={16} className="ls-ok"/><b>{a?.verified?'保留稿已重开复测':'草稿已复测'}</b>
      <small className="ls-push">{r.status==='merged'?'已合入':r.status==='review'?'等待人工决定':'历史记录'}</small></div>
    <div className="ls-summaryNums">
      <div><strong>{all}</strong>构件</div>
      <div><strong>{ok}</strong>通过复测</div>
      <div><strong>{checked}</strong>已核对</div>
      <div><strong className={todo?'ls-warning':''}>{todo}</strong>待判断</div>
    </div>
    <div className="ls-distribution" aria-label={'复测通过 '+ok+'，人工核对 '+checked+'，待判断 '+todo}>
      {[ok,checked,todo].map((v,i)=><i key={i} style={{flex:v}}/>)}
    </div>
    {a&&<div className="ls-subtle">
      {a.observations.length} 项取证 · {a.trials.length} 次试修 · 保留 {kept.length} 次<br/>
      初检 {initial} 项需复核，{changed.length} 项有改善，{a.findings.filter(f=>f.state==='resolved').length} 项已消除全部提示。
    </div>}
    {r.slabRevision?.map(t=><button key={t.key} className="ls-notable" onClick={()=>pick(t.key)}>
      <Crosshair size={14}/><b>{t.key}</b><span>已规整板边</span><code>{t.before.length} → {t.after.length} 边</code><ChevronRight className="ls-push" size={13}/>
    </button>)}
    {best&&<button className="ls-notable" onClick={()=>pick(best.key)} title="定位改善最明显的构件">
      <Crosshair size={14}/><b>{best.key}</b><span>P95</span><code>{mm(best.from)} → {mm(best.to)}</code><ChevronRight className="ls-push" size={13}/>
    </button>}
    {!!a?.remembered?.length&&<small>{a.remembered.length} 个方案的证据没有变化，未重复试修。</small>}
    {a?.pilot?.fallback&&<small className="ls-warning">{a.pilot.fallback}</small>}
    {!!a?.skipped&&<small className="ls-warning">另有 {a.skipped} 个构件超出本次局部探查范围。</small>}
    {a?.stopped&&/提前|上限/.test(a.stopped)&&<small>{a.stopped}</small>}
  </div>
}

const sequence:Finding['category'][]=['column','conflict','geometry','boundary','missing','uncertain','protected','ok']
export function Cases({r,pick,batch}:{r:Run;pick:PickItem;batch?:()=>void}) {
  const [opened,setOpened]=useState('')
  const todo=pending(r)
  const a=r.audit
  if(!a || !todo.length)return null
  const groups=sequence.map(category=>({category,elements:todo.filter(e=>a.findings.find(f=>f.key===e.key)?.category===category)}))
    .filter(g=>g.elements.length)
  return <div className="ls-cases">
    <div className="ls-line"><ListChecks size={15}/><b>需要你判断</b><small className="ls-push">{groups.length} 组 · {todo.length} 件</small></div>
    {groups.map(({category,elements})=>{
      const expanded=opened===category
      return <div className="ls-case" key={category}>
        <button className="ls-foldtitle" onClick={()=>setOpened(expanded?'':category)} aria-expanded={expanded}>
          <ChevronRight size={13} className={expanded?'ls-down':''}/>{categoryNames[category]}
          <small className="ls-ell">{elements.slice(0,2).map(e=>e.key).join(' · ')}{elements.length>2?' …':''}</small>
          <code className="ls-push">{elements.length}</code></button>
        {expanded&&<div className="ls-caseItems">
          {category==='column'&&batch&&<button className="ls-inline ls-columnBatch" onClick={batch}><ListChecks size={14}/>集中核对疑似误检柱<ArrowRight size={13}/></button>}
          {elements.map(e=>{
            const f=a.findings.find(x=>x.key===e.key)!
            const other=a.observations.find(o=>o.key===e.key)?.metrics.relatedOpening
            return <button key={e.key} onClick={()=>pick(e.key)} title={f.action}>
              <span className="ls-line"><b>{e.key}</b>{kinds[e.kind]}{other?' · '+other:''}<small className="ls-push">{mm(e.p95)}</small><Crosshair size={13}/></span>
              <small>{f.action}</small></button>
          })}
        </div>}
      </div>
    })}
  </div>
}

const axes={lateral:'横向分布',height:'标高分布',radius:'径向分布',frame:'框深分布'}
function Profile({o}:{o:Observation}){
  const p=o.profile
  if(!p?.counts.length)return null
  const peak=Math.max(1,...p.counts)
  const x=(i:number)=>p.start+p.step*i
  const tick=(v:number)=>p.axis==='height'?v.toFixed(2)+' m':Math.round(v*1000)+' mm'
  const width=p.counts.length*4
  return <div className="ls-profile">
    <div className="ls-line"><b>{axes[p.axis]}</b><small className="ls-push">局部 {count(o.points)} 点</small></div>
    <svg viewBox={'0 0 '+width+' 46'} preserveAspectRatio="none" role="img" aria-label={axes[p.axis]+'，峰值 '+peak+' 点'}>
      {p.counts.map((n,i)=>{
        const h=44*n/peak
        return <rect x={4*i} y={45-h} width={3} height={h} key={i} opacity={n===peak?1:.65}>
          <title>{tick(x(i))} 至 {tick(x(i+1))} · {count(n)} 点</title></rect>
      })}
    </svg>
    <div className="ls-line"><small>{tick(x(0))}</small><small className="ls-push">{tick(x(p.counts.length))}</small></div>
  </div>
}

function TrialRecord({t,pick,focus}:{t:Trial;pick:PickItem;focus?:string}){
  const kept=t.status==='kept'
  const keys=[...new Set(t.proposals.flatMap(p=>Object.keys(p.edits)))]
  const measures=t.comparisons.filter(c=>!focus||focus===c.key)
  return <details className="ls-round">
    <summary>
      {kept?<Check className="ls-ok" size={14}/>:t.status==='running'?<LoaderCircle className="ls-spin" size={14}/>:<RotateCcw size={13}/>}
      <code>{t.number}</code><span className="ls-ell">{keys.join(' · ')}</span>
      <small className="ls-push">{kept?'保留':t.status==='error'?'未完成':t.status==='running'?'试修中':'撤回'}</small><ChevronRight size={13}/>
    </summary>
    <div className="ls-roundBody">
      {t.proposals.map(p=><div key={p.id}><b>{describeEdits(p.edits)}</b><p>{p.reason}</p></div>)}
      {t.reasons.map(reason=><p key={reason} className={kept?'ls-ok':'ls-warning'}>{reason}</p>)}
      {measures.map(({key,before,after,paired})=><div className="ls-roundMetric" key={key}>
        <button className="ls-inline" onClick={()=>pick(key)}><Crosshair size={13}/>{key}</button>
        <div className="ls-line"><small>P95</small><code className="ls-push">{mm(before.p95)} → {mm(after.p95)}</code></div>
        <div className="ls-line"><small>覆盖率</small><code className="ls-push">{percent(before.coverage)} → {percent(after.coverage)}</code></div>
        {paired&&<><div className="ls-line"><small>同点 P95</small><code className="ls-push">{mm(paired.before.p95)} → {mm(paired.after.p95)}</code></div>
          <small>{count(paired.count)} 个固定采样点 · 独立对照</small></>}
      </div>)}
      <small>依据{t.parent?'第 '+t.parent+' 轮':'初检稿'} · {isPilot(t.source)?pilotNames[t.source]:'本地规则'}{t.ended?' · '+seconds(t.ended-t.started):''}</small>
    </div>
  </details>
}

export function TrialList({a,pick,focus}:{a:Audit;pick:PickItem;focus?:string}){
  const rows=a.trials.filter(t=>!focus||t.proposals.some(p=>p.edits[focus])||t.comparisons.some(c=>c.key===focus&&c.paired))
  return <div className="ls-trials">
    {!!rows.length&&<><div className="ls-line"><History size={14}/><b>试修记录</b>
      <small className="ls-push">{rows.filter(t=>t.status==='kept').length} / {rows.length} 次保留</small></div>
      {rows.map(t=><TrialRecord key={t.number} t={t} pick={pick} focus={focus}/>)}</>}
    {a.remembered?.filter(v=>!focus||v.key===focus).map(v=><details key={v.key+v.trial} className="ls-details">
      <summary>{v.key} · 证据不变，沿用上次撤回结论</summary>
      <p>{v.label} · {v.reasons.join('。')}</p><small>来源 {v.run.slice(0,8)} · 第 {v.trial} 轮</small>
    </details>)}
    {!focus&&a.pilot&&isPilot(a.mode)&&<details className="ls-details ls-tooltrace"><summary>{pilotNames[a.mode]} · {a.pilot.trace.length} 次工具调用</summary>
      {a.pilot.summary&&<p>{a.pilot.summary}</p>}
      {a.pilot.trace.map((name,i)=><div key={i}><code>{i+1} · lapin_{name}</code></div>)}
      {a.pilot.session&&<code>{a.pilot.session}</code>}
    </details>}
  </div>
}

function RecheckColumn({r,o,pick}:{r:Run;o:Observation;pick:PickItem}) {
  const a=r.audit
  const c=a?.columns?.find(c=>c.key===o.key)
  if(!c?.samples)return null
  const independent=c.samples-c.shared
  const veto=a?.columnTrial?.tests.find(t=>t.status==='blocked'&&t.keys.length===1&&t.keys[0]===c.key)
  return <div className="ls-scanEvidence">
    <div className="ls-line"><b>近柱样点归属</b><small className="ls-push">{mm(c.band)} 内 · {count(c.samples)} 点</small></div>
    <div className="ls-share" aria-hidden="true"><i style={{flex:c.shared}}/><i style={{flex:independent}}/></div>
    <div className="ls-line"><small>与其他表面重合 {count(c.shared)}</small>
      <small className="ls-push">仅圆柱 {count(independent)}</small></div>
    {!!c.sharedWith.length&&<div className="ls-relations">
      {c.sharedWith.slice(0,5).map(s=>s.key.startsWith('previous:')?<small key={s.key}>既有构件 · {count(s.count)}</small>:
        <button className="ls-chip" key={s.key} onClick={()=>pick(s.key)}>{s.key} · {count(s.count)}<ArrowRight size={12}/></button>)}
    </div>}
    {c.opening&&<details className="ls-details"><summary>沿柱高核对 {c.opening} 和 {c.wall}</summary>
      <p>由低至高分 8 段。仅统计与门和宿主墙重合的近柱样点。</p>
      <div className="ls-jambSeries">
        {c.levels.map((l,i)=><div key={i} className="ls-line"><small>{i+1} 段</small>
          <code className="ls-push">{l.shared} / {l.samples}</code>
          <small>{l.samples?percent(l.shared/l.samples):'无样点'}</small></div>)}
      </div>
    </details>}
    {veto&&<small className="ls-warning">单独试算未通过。{veto.reason}</small>}
  </div>
}

function DoorReturns({o}:{o:Observation}) {
  const m=o.metrics
  if(typeof m.rearConfirmed!=='boolean')return null
  const value=(key:string)=>typeof m[key]==='number'?mm(m[key]):'未测得'
  const left=Number(m.leftRearPoints??0),right=Number(m.rightRearPoints??0)
  return <div className="ls-scanEvidence">
    <div className="ls-line"><b>连续回波进深</b><small className="ls-push">从实测近面起</small></div>
    <div className="ls-returns">
      {['left','right','head'].map((side,i)=><div key={side}><small>{['左洞壁','右洞壁','洞顶'][i]}</small>
        <code>{value(side+'ReturnReach')}</code></div>)}
    </div>
    <div className="ls-line"><small>两侧墙背搜索区</small><code className="ls-push">{count(left)} / {count(right)} 点</code></div>
    <div className="ls-line"><small>模型框外伸</small><code className="ls-push">{value('modelFrameExtension')}</code></div>
    <small className={m.rearConfirmed?'ls-ok':'ls-warning'}>{m.rearConfirmed?'墙背两侧均有连续观测。':'墙背未获得两侧连续支撑，请从背面补测框墙交接。'}</small>
  </div>
}

export function ItemEvidence({r,e,pick,standalone=false}:{r:Run;e:ReviewItem;pick:PickItem;standalone?:boolean}){
  const a=r.audit
  const initial=a?.observations.find(o=>o.key===e.key)
  const followup=a?.followup?.find(o=>o.key===e.key)
  const o=followup??initial
  const f=a?.findings.find(f=>f.key===e.key)
  const original=a?.original?.elements.find(i=>i.key===e.key)
  const related=[...new Set([e.hostKey,o?.metrics.relatedOpening,...a?.observations.filter(v=>v.metrics.relatedOpening===e.key).map(v=>v.key)??[]])]
    .filter((key):key is string=>typeof key==='string' && r.elements.some(v=>v.key===key))
  const row=(label:string,past:string,now:string)=><div><small>{label}</small><code>{past}</code><code>{now}</code></div>
  return <div className="ls-evidence">
    {standalone&&<button className="ls-inline" onClick={()=>pick()}><ChevronLeft size={14}/>全部构件</button>}
    <div className="ls-fieldHeading"><button type="button" className="ls-icon" title="定位构件" onClick={()=>pick(e.key)}><Crosshair size={15} className="ls-accent"/></button><h3>{kinds[e.kind]} <code>{e.key}</code></h3>
      {f&&<small className={'ls-push '+(f.state==='resolved'?'ls-ok':'')}>{outcomeNames[f.state]}</small>}</div>
    {f&&<p>{f.action}</p>}
    {standalone&&e.issues.length>0&&<div className="ls-warning">{e.issues.join('。')}</div>}
    {original&&<div className="ls-compareTable">
      <div><small>实测指标</small><small>初检</small><small>保留稿</small></div>
      {row('P95',mm(original.p95),mm(e.p95))}
      {row('平均偏差',mm(original.mean),mm(e.mean))}
      {row('点云覆盖',percent(original.coverage),percent(e.coverage))}
      {row('支持点',count(original.measured??0),count(e.measured??0))}
    </div>}
    {o&&<>
      {followup&&<div className="ls-line"><ScanSearch size={14}/><b>保留稿再次取证</b></div>}
      {o.metrics.section?<><ColumnSection o={o}/><RecheckColumn r={r} o={o} pick={pick}/><details className="ls-details"><summary>径向分布与判据</summary><Profile o={o}/><p>{o.summary}</p></details></>:
        typeof o.metrics.rearConfirmed==='boolean'?<><DoorReturns o={o}/><details className="ls-details"><summary>框深分布与墙背核查</summary><Profile o={o}/><p>{o.summary}</p></details></>:
        <><Profile o={o}/><p className="ls-subtle">{o.summary}</p></>}
      {followup&&initial&&<details className="ls-details"><summary>初检时的截面与观察</summary><Profile o={initial}/><p>{initial.summary}</p></details>}
      {!!related.length&&<div className="ls-relations"><small>关联</small>{related.map(k=>
        <button key={k} className="ls-chip" onClick={()=>pick(k)}>{k}<ArrowRight size={12}/></button>)}</div>}
      {o.metrics.jambRisk===true&&<small>距洞边 {mm(Number(o.metrics.jambGap))} · 与洞顶高差 {mm(Number(o.metrics.headGap))}</small>}
      {!o.options.length&&e.issues.length>0&&<small>{followup?'再次探查没有新的可靠方案，保留剩余提示。':'取证未找到足以支持尺寸修改的方案，保留当前几何。'}</small>}
    </>}
    {!o&&a&&<small>本次未对这个构件做单独的局部探查。</small>}
    {a&&<TrialList a={a} pick={pick} focus={e.key}/>}
  </div>
}

export function AuditFiles({r,downloads}:{r:Run;downloads:()=>void}) {
  return <div className="ls-auditfiles">
    {r.audit&&<a className="ls-inline" href={'/api/runs/'+r.id+'/handoff.md'} download><Download size={13}/>交接报告</a>}
    <button className="ls-inline" onClick={downloads}><SquareStack size={14}/>导出模型与报告</button>
    {r.audit?.verified&&<CheckCircle2 size={13} className="ls-ok ls-push"/>}
  </div>
}
