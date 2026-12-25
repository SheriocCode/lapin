import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, ArrowRight, Box, Check, CheckCheck, ChevronLeft, ChevronRight, Crosshair, EyeOff, FileDown, FilePenLine, Filter, GitMerge, ListFilter, MessageSquare, MinusCircle, RotateCcw, Search, X } from 'lucide-react'
import { FrameGroup, FrameRow } from '@lapin/shell/DialogFrame'
import { DecimalInput } from '@lapin/shell/DecimalInput'
import { lengthText, plainAreaText } from '@lapin/engine/unitsStore'
import { kinds } from './flow/defaults'
import { Modal } from './common'
import { Cases, ItemEvidence, Outcome } from './Handoff'
import { Alternatives, type OptionControls } from './Alternatives'
import { ColumnChoice } from './ColumnChoice'
import { count, percent, dateTime } from './runtime'
import type { Change, Kind, Project, ReviewItem, Run } from './types'

type Revisions=Record<string,Change>
const observed:Record<string,string>={top:'上表面',bottom:'下表面',xMin:'X 最小',xMax:'X 最大',yMin:'Y 最小',yMax:'Y 最大',zMin:'Z 最小',zMax:'Z 最大'}
const evidenceLabels:Record<string,string>={
  overlapSectionZ:'核查截面标高',overlapPeer:'主要重叠构件',overlapArea:'截面重叠面积',axisDistance:'墙轴间距',overlapLength:'重叠长度',overlapDepth:'重叠厚度',overlapHeight:'重叠高度',overlapRatio:'较小截面重合比例',
  clipFaces:'裁切边界',floorGap:'至地坪间隙',wallGap:'至相邻墙间隙',ceilingZ:'邻近板底标高',ceilingGap:'柱墙顶高差',
  observedSide:'实测一侧',slabThickness:'模型板厚',assumedThickness:'采用类型板厚',outlineEdges:'轮廓边数',shortestEdge:'最短边',
  hostThickness:'宿主墙厚',singleFaceHost:'单面宿主',frameDepth:'框深',frameOffset:'框偏移',frameExtension:'框体外伸',weakOpening:'缺少洞深证据',
}
function Evidence({item}:{item:ReviewItem}) {
  if(!item.evidence)return null
  return <>{Object.entries(item.evidence).filter(([k,v])=>evidenceLabels[k]&&v!=null).map(([k,v])=>
    <FrameRow key={k} label={evidenceLabels[k]}>{typeof v==='number'?k==='outlineEdges'?v:k==='overlapArea'?plainAreaText(v,'m2'):k==='overlapRatio'?percent(v):mm(v):
      Array.isArray(v)?v.map(s=>observed[s]||s).join('、'):typeof v==='boolean'?v?'是':'否':observed[v]||v}</FrameRow>)}</>
}
function Metric({value,label,danger}:{value:string;label:string;danger?:boolean}) {
  return <div><small>{label}</small><strong className={danger?'ls-warning':''}>{value}</strong></div>
}
const mm=(m?:number)=>m==null?'—':Math.round(m*10000)/10+' mm'
const length=(m?:number)=>m==null?'—':lengthText(m,'mm')
export function ReviewList({run,changes,selected,select,downloads}:{run:Run;changes:Revisions;selected?:string;select:(key?:string)=>void;downloads:()=>void}) {
  const [search,setSearch]=useState('')
  const [kind,setKind]=useState('')
  const [filter,setFilter]=useState<'all'|'issues'|'changed'>('all')
  const active=useRef<HTMLButtonElement>(null)
  const [desc,setDesc]=useState(false)
  useEffect(()=>{active.current?.scrollIntoView({block:'nearest'})},[selected])
  const issues=run.elements.filter(e=>e.issues.length&&!run.inspections?.[e.key])
  const view=filter==='issues'?issues:filter==='changed'?run.elements.filter(e=>changes[e.key]):run.elements
  const visible=view.filter(e=>(!kind||e.kind===kind)&&[e.key,kinds[e.kind],e.modelId,...e.issues].join(' ').toLowerCase().includes(search.trim().toLowerCase()))
  if(desc) visible.sort((a,b)=>(b.p95??Infinity)-(a.p95??Infinity))
  return <section className="ls-panel ls-list">
    <header className="ls-panelHead"><ListFilter/>构件审查<span className="ls-push"/><button className="ls-icon" onClick={downloads} title="导出模型与报告"><FileDown/></button></header>
    <div className="ls-listFilters">
      <label className="ls-search"><Search size={14}/><input value={search} placeholder="搜索编号、类型或问题" onChange={e=>setSearch(e.target.value)}/>{search&&<button className="ls-icon" onClick={()=>setSearch('')} title="清除搜索"><X/></button>}</label>
      <div className="ls-line"><button className={'ls-chip '+(filter==='all'?'on':'')} onClick={()=>setFilter('all')}>全部 {run.elements.length}</button>
        <button className={'ls-chip '+(filter==='issues'?'on':'')} onClick={()=>setFilter('issues')}>待核 {issues.length}</button>
        <button className={'ls-chip '+(filter==='changed'?'on':'')} onClick={()=>setFilter('changed')}>改动 {Object.keys(changes).length}</button>
        <label title="按类别过滤" className={'ls-provider ls-push '+(kind?'accent':'')}><Filter size={14}/>
          <select aria-label="构件类别" value={kind} onChange={e=>setKind(e.target.value)}><option value="">全部类别</option>
            {[...new Set(run.elements.map(e=>e.kind))].map(k=><option key={k} value={k}>{kinds[k]}</option>)}</select></label>
      </div>
    </div>
    <div className="ls-listHead"><span>编号 · 类别</span><button type="button" className={'ls-sort '+(desc?'ls-accent':'')} onClick={()=>setDesc(!desc)} title="按 P95 偏差降序排列">P95 {desc?'↓':'↕'}</button></div>
    <div className="ls-scroll">
      {visible.map(e=><button key={e.key} ref={e.key===selected?active:undefined} className={'ls-row '+(e.key===selected?'chosen':'')} onClick={()=>select(e.key)} title={e.issues.join('，')||'未触发检查规则'}>
        {changes[e.key]?.omit?<EyeOff className="ls-errorText"/>:changes[e.key]?<FilePenLine className="ls-accent"/>:run.inspections?.[e.key]?<CheckCheck className="ls-ok"/>:e.issues.length?<AlertTriangle className="ls-warning"/>:<Check className="ls-accent"/>}
        <code>{e.key}</code><span>{kinds[e.kind]}</span><small className="ls-push">{mm(e.p95)}</small>
      </button>)}
      {!visible.length&&<p className="ls-textInfo">没有符合条件的构件</p>}
      {!!run.skipped.length&&<details className="ls-details"><summary>未写入 · {run.skipped.length}</summary>{run.skipped.map(e=><p key={e.key}><b>{e.key}</b> {e.reason}</p>)}</details>}
    </div>
  </section>
}
function Properties({item:e,r,change,set,edit,pick,readonly}:{item:ReviewItem;r:Run;change?:Change;set:(v?:Change)=>void;edit:()=>void;pick:(k:string)=>void;readonly:boolean}) {
  const rules=r.graph.nodes.find(n=>n.type==='check')!.params
  const kind=change?.kind||e.kind
  const wall=kind==='wall'
  const canResize=!!(r.inherited||r.audit)
  const slab=kind==='slab' && canResize
  const column=kind==='column' && canResize
  const assumed=Number(r.graph.nodes.find(n=>n.type==='build')!.params.thickness)
  const setChange=(u:Change)=>set({...change,...u})
  const peers=Array.isArray(e.evidence?.overlapPeers)?e.evidence.overlapPeers:e.overlapKeys
  return <>
    {!r.audit&&<><div className="ls-fieldHeading"><span className="ls-tag"><Box size={15}/></span><h3>{kinds[kind]} <code>{e.key}</code></h3>
      <button className="ls-icon ls-push" title="定位构件" onClick={()=>pick(e.key)}><Crosshair/></button></div>
    <div className="ls-two ls-metrics">
      <Metric label="偏差 P95" value={mm(e.p95)} danger={(e.p95??Infinity)>Number(rules.tolerance)}/>
      <Metric label="表面覆盖率" value={percent(e.coverage)} danger={(e.coverage??-1)<Number(rules.minCoverage)}/>
    </div></>}
    {!!e.issues.length&&<div className="ls-issues">{e.issues.map(text=><div key={text}><AlertTriangle size={13}/>{text}</div>)}</div>}
    {peers?.map(peer=>r.elements.some(other=>other.key===peer)?
      <button key={peer} type="button" className="ls-btn full" onClick={()=>pick(peer)}><Crosshair/>定位重叠构件 {peer}<ArrowRight/></button>:
      <span key={peer} className="ls-warning">基底构件 {peer.replace(/^previous:/,'')}</span>)}
    <div className="ls-native">
      <FrameGroup id="props" title="模型属性">
        {(wall||slab)&&<FrameRow label={wall?'墙厚':'板厚'}>{length(e.thickness??(wall?assumed:undefined))} {e.assumed||e.evidence?.assumedThickness?'（假设）':''}</FrameRow>}
        {e.length!=null&&<FrameRow label="长度">{length(e.length)}</FrameRow>}
        {e.width!=null&&<FrameRow label="宽度">{length(e.width)}</FrameRow>}
        {e.height!=null&&<FrameRow label="高度">{length(e.height)}</FrameRow>}
        {e.area!=null&&<FrameRow label="面积">{plainAreaText(e.area,'m2')}</FrameRow>}
        {e.base!=null&&<FrameRow label="底部标高">{length(e.base)}</FrameRow>}
        {e.top!=null&&<FrameRow label="顶部标高">{length(e.top)}</FrameRow>}
        {e.hostKey&&<FrameRow label="宿主墙"><button className="ls-inline" onClick={()=>pick(e.hostKey!)}>{e.hostKey}<ArrowRight size={13}/></button></FrameRow>}
        <FrameRow label="GlobalId"><small title={e.modelId} className="ls-guid">{e.modelId}</small></FrameRow>
      </FrameGroup>
      <FrameGroup id="trace" title="点云依据" defaultCollapsed summary={[e.measured?count(e.measured)+' 点':'缺少证据']}>
        <FrameRow label="复测点数">{count(e.measured||0)}</FrameRow>
        <FrameRow label="允许偏差">{mm(Number(rules.tolerance))}</FrameRow>
        <FrameRow label="最低覆盖率">{percent(Number(rules.minCoverage))}</FrameRow>
        {!r.manual&&<FrameRow label="识别置信度">{percent(e.confidence)}</FrameRow>}
        {e.deviation?.p95!=null&&<FrameRow label="识别时 P95">{mm(e.deviation.p95)}</FrameRow>}
        <Evidence item={e}/>
        {!!e.notes?.length&&<details className="ls-details"><summary>检测引擎原始说明</summary>{e.notes?.map(t=><p className="ls-subtle" key={t}>{t}</p>)}</details>}
      </FrameGroup>
    </div>
    {!readonly&&!r.manual&&<div className="ls-changeForm">
      <div className="ls-line"><b>审查意见</b>{change&&<button className="ls-inline ls-push" onClick={()=>set()}><RotateCcw size={12}/>撤销改动</button>}</div>
      {change?.regularize&&<p className="ls-request">按试算轮廓规整板边，保留板顶及厚度。</p>}
      {!change?.regularize&&(wall||slab&&e.thickness!=null)&&<label className="ls-line">修订厚度 · mm<span className="ls-push"/>
        <DecimalInput aria-label={slab?'修订板厚':'修订墙厚'} value={Math.round(1000*(change?.thickness??e.thickness??assumed))} min={30} max={1500} disabled={change?.omit}
          onValue={v=>setChange({thickness:v/1000})}/></label>}
      {!change?.regularize&&(wall||column||slab)&&e.top!=null&&(slab||e.base!=null)&&<details className="ls-details"><summary>{slab?'调整顶部标高':'调整底部与顶部标高'}</summary>
        {(slab?['top'] as const:['base','top'] as const).map(axis=><label className="ls-line" key={axis}>{axis==='base'?'底部':'顶部'}标高 · mm<span className="ls-push"/>
          <DecimalInput aria-label={axis==='base'?'修订底部标高':'修订顶部标高'} value={Number((1000*(change?.[axis]??e[axis]!)).toFixed(1))} disabled={change?.omit}
            onValue={v=>setChange({[axis]:v/1000})}/></label>)}
      </details>}
      {['window','door','opening'].includes(e.kind)&&<label className="ls-line">构件类别
        <select className="ls-field ls-push" disabled={change?.omit} value={kind} onChange={ev=>setChange({kind:ev.target.value as Kind})}>
          {(['door','opening','window'] as const).map(k=><option key={k} value={k}>{kinds[k]}</option>)}</select></label>}
      <textarea rows={2} placeholder="批注将随修订记录保存" value={change?.comment||''} maxLength={500} onChange={ev=>setChange({comment:ev.target.value})}/>
      <button className={'ls-inline '+(change?.omit?'':'danger')} onClick={()=>setChange({omit:!change?.omit,regularize:undefined})}><MinusCircle size={14}/>{change?.omit?'恢复构件':'从修订中排除'}{wall&&!change?.omit?'（含附属洞口）':''}</button>
    </div>}
    {r.changes[e.key]?.comment&&<div className="ls-request">{r.changes[e.key].comment}</div>}
    <button onClick={edit} className="ls-btn full"><FilePenLine/>在三维视图中编辑</button>
  </>
}

export function ReviewPanel({r,p,selected,select,changes,setChanges,edit,submit,busy,ask,inspect,open,controls,comparing}:{controls:OptionControls;comparing:boolean;r:Run;p:Project;selected?:string;select:(k?:string)=>void;changes:Revisions;setChanges:(c:Revisions)=>void;edit:()=>void;submit:(op:string,note:string,ack:boolean)=>void;busy:string;ask:()=>void;inspect:(key:string,confirm:boolean,note:string)=>void;open:(id:string)=>void}) {
  const [modal,setModal]=useState('')
  const [note,setNote]=useState('')
  const [ack,setAck]=useState(false)
  const [observation,setObservation]=useState('')
  const scroll=useRef<HTMLDivElement>(null)
  useEffect(()=>{scroll.current?.scrollTo({top:0});setObservation('')},[selected])
  const index=r.elements.findIndex(e=>e.key===selected)
  const item=r.elements[index]
  const change=changes[selected||'']
  const n=Object.keys(changes).length
  const stale=(p.versions.at(-1)?.number||0)!==r.base
  const read=r.status!=='review'||stale
  const issue=r.elements.filter(e=>e.issues.length).length
  const overlapping=r.elements.filter(e=>e.overlapKeys?.length)
  const pending=r.elements.filter(e=>e.issues.length&&!r.inspections?.[e.key])
  const checked=item&&r.inspections?.[item.key]
  const approve=modal==='approve'
  const revise=modal==='revise'
  const go=(d:number)=>select(r.elements[(index+d+r.elements.length)%r.elements.length].key)
  return <section className="ls-panel ls-review">
    <header className="ls-panelHead">
      {item?<><button className="ls-icon" onClick={()=>select()} title="返回概览"><ChevronLeft/></button>构件详情<span className="ls-push"/>
        {!read&&!r.manual&&!comparing&&<button className="ls-icon" title="编辑审查意见" onClick={()=>scroll.current?.querySelector('.ls-changeForm')?.scrollIntoView({block:'center'})}><FilePenLine/></button>}
        <small>{index+1} / {r.elements.length}</small><button className="ls-icon" title="上一项" onClick={()=>go(-1)}><ChevronLeft/></button>
        <button className="ls-icon" title="下一项" onClick={()=>go(1)}><ChevronRight/></button></>:<><CheckCheck/>交付审查</>}
    </header>
    <div className="ls-scroll ls-stack" ref={scroll}>
      {r.replacedBy&&<button className="ls-btn full" onClick={()=>open(r.replacedBy!)}>查看更新的修订草稿<ArrowRight/></button>}
      {item&&<Alternatives r={r} controls={controls} focus={item.key}/>}
      {item&&r.audit&&!controls.active&&<ItemEvidence key={'measure-'+item.key} r={r} e={item} pick={select}/>}
      {controls.active&&item?null:item?<Properties key={item.key} item={item} r={r} edit={edit} pick={select} readonly={read} change={change} set={v=>{
        const c={...changes}; if(v)c[item.key]=v;else delete c[item.key];setChanges(c)
      }}/>:<>
        <h3>{r.title}</h3>
        {r.audit?<><Outcome r={r} pick={select}/><Alternatives r={r} controls={controls}/><Cases r={r} pick={select} batch={!read&&!comparing?()=>setModal('columns'):undefined}/></>:<div className="ls-two ls-metrics"><Metric value={String(r.elements.length)} label="复测构件"/><Metric value={String(issue)} label="需复核" danger={issue>0}/></div>}
        {r.delta&&<p>相较正式基底，新增 {r.delta.added}，修改 {r.delta.modified}，删除 {r.delta.removed}。</p>}
        <div className="ls-native"><FrameGroup id="components" title="构件分布">
          {[...new Set(r.elements.map(e=>e.kind))].map(k=><FrameRow label={kinds[k]} key={k}>{r.elements.filter(e=>e.kind===k).length}</FrameRow>)}
          {r.existing?<FrameRow label="原始工程"><span title={r.existing.digest}>{r.existing.file}</span></FrameRow>:
            <FrameRow label="基底版本">{r.base?'v'+r.base:'空白模型'}</FrameRow>}
        </FrameGroup></div>
        {issue>0&&<div className="ls-checkprogress"><div className="ls-line"><span>已逐项核对</span><span className="ls-push">{issue-pending.length} / {issue}</span></div>
          <progress max={issue} value={issue-pending.length}/>
          {!!pending.length&&<button className="ls-btn full" onClick={()=>select(pending[0].key)}>{pending.length===issue?'从第一处疑问开始':'继续核对'}<ArrowRight/></button>}
        </div>}
        <p className="ls-subtle">选择列表或模型中的构件查看复测依据。偏差合格只代表采样点与表面贴合，构件用途和遮挡仍需人工判断。</p>
        <button className="ls-btn full" onClick={edit}><FilePenLine/>打开三维工作副本</button>
      </>}
      {checked&&<div className="ls-confirmed"><div className="ls-line"><CheckCheck size={15}/>已核对 · {dateTime(checked.time)}</div>{checked.note&&<p>{checked.note}</p>}</div>}
      {r.status==='review'&&!stale&&<button onClick={ask} className="ls-inline"><MessageSquare size={14}/>在任务中讨论此草稿</button>}
      {r.status==='review'&&stale&&<p className="ls-error">基底已更新，请基于最新正式模型重新建模。</p>}
      {r.decision&&<p>{r.decision}</p>}
    </div>
    {comparing&&<footer className="ls-composeZone"><button className="ls-btn full" onClick={()=>controls.show()}>返回保留稿继续审查<ArrowRight/></button></footer>}
    {!read&&!comparing&&<footer className="ls-composeZone">
      {item&&!change&&<div className="ls-line">
        <button className="ls-btn ls-flex" disabled={!!busy} onClick={()=>{if(checked)inspect(item.key,false,'');else setModal('inspect')}}><CheckCheck/>{checked?'撤销核对':'标记已核对'}</button>
        {pending.some(e=>e.key!==item.key)&&<button className="ls-btn ls-flex" onClick={()=>select((pending.find(e=>r.elements.indexOf(e)>index)||pending[0]).key)}>下一处待核<ChevronRight/></button>}
      </div>}
      {n>0?<><p>已记录 {n} 处改动。复测会生成一份新草稿，原稿保留。</p>
        <div className="ls-line"><button className="ls-btn" onClick={()=>setChanges({})}>清空</button>
          <button className="ls-btn primary ls-flex" onClick={()=>setModal('revise')}>生成修订草稿</button></div></>:
        <div className="ls-line"><button className="ls-btn" onClick={()=>setModal('reject')}>退回</button>
          <button className="ls-btn primary ls-flex" onClick={()=>{setAck(false);setNote('');setModal('approve')}}><GitMerge/>批准合入</button></div>}
    </footer>}
    {modal==='inspect'&&item&&<Modal title={'核对 '+item.key+' · '+kinds[item.kind]} close={()=>setModal('')}>
      <div className="ls-modalBody">
        <p>核对记录只针对这份草稿。保留原始复测值、警告及核对时间，构件几何保持不变。</p>
        {item.issues.map(t=><div key={t} className="ls-line ls-warning"><AlertTriangle size={14}/>{t}</div>)}
        <textarea aria-label="核对说明" placeholder="记录核对依据（可选）" maxLength={500} value={observation} onChange={e=>setObservation(e.target.value)}/>
        <div className="ls-actions"><button className="ls-btn" onClick={()=>setModal('')}>取消</button>
          <button className="ls-btn primary" disabled={!!busy} onClick={()=>{inspect(item.key,true,observation.trim());setModal('')}}>确认核对</button></div>
      </div>
    </Modal>}
    {modal==='columns'&&<ColumnChoice r={r} pick={select} changes={changes} stage={setChanges} close={()=>setModal('')}/>}
    {modal&&modal!=='inspect'&&modal!=='columns'&&<Modal title={approve?'批准合入正式模型':revise?'提交修订意见':'退回草稿'} close={()=>setModal('')}>
      <div className="ls-modalBody">
        {approve?<><p>将当前审查的整份草稿发布为 {p.name} v{r.base+1}。未提交的建模工作副本不在本次合入范围内。</p>
          {!!r.audit?.discoveries?.length&&<p className="ls-warning">有 {r.audit.discoveries.length} 处疑似漏建。独立试建的洞口不在本次合入范围内。</p>}
          {!!overlapping.length&&<p className="ls-warning">有 {overlapping.length} 个构件存在显著实体重叠。请确认没有重复建模，合入会保留这些构件。</p>}
          {pending.length>0&&<p className="ls-warning">仍有 {pending.length} 个构件未单独标记核对。请确认已复核其风险。</p>}
          <p className="ls-subtle">草稿校验码 · {r.draftHash?.slice(0,16)}</p>
          <button className="ls-checkline" onClick={()=>setAck(!ack)}><span className={'ls-toggle '+(ack?'on':'')}>{ack&&<Check size={12}/>}</span>我已核对 {issue} 个需复核构件与 {r.skipped.length} 个未写入项，确认发布</button>
        </>:revise?<p>对 {n} 处标记重建草稿并重新复测。批注随任务记录保存，结构化修改会实际应用。</p>:<p>保留原始证据与执行记录，正式模型保持不变。</p>}
        <textarea maxLength={900} value={note} placeholder={approve?'审批说明（可选）':revise?'补充说明（可选）':'请输入退回原因'} onChange={e=>setNote(e.target.value)}/>
        <div className="ls-actions"><button className="ls-btn" onClick={()=>setModal('')}>取消</button>
          <button className="ls-btn primary" disabled={!!busy||(approve?!ack:!revise&&!note.trim())}
            onClick={()=>{submit(modal,note,ack);setModal('')}}>{approve?'确认合入':revise?'重新建模':'确认退回'}</button></div>
      </div>
    </Modal>}
  </section>
}
