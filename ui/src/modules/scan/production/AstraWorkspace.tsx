import { markText } from './fieldView'
import { useEffect, useRef, useState } from 'react'
import { ArrowLeftRight, ArrowRight, ArrowUp, Box, ChevronRight, CircleAlert, Crosshair, FileCheck2, FileSearch, GitBranch, GitCompare, LoaderCircle, Save, Square, X, MessageCircle, FileText, PencilLine } from 'lucide-react'
import { useUi, notify } from '@lapin/app/store'
import { useSession } from '@lapin/engine/session'
import { saveProject } from '@lapin/engine/files'
import { Markdown } from '@lapin/assistant/Markdown'
import { commandScan, showCodex, showHistory } from '../agentState'
import { setLooks } from '@lapin/platform/looks'
import { checkDirectPath, verifyDirectCopy } from '../workCopy'
import { api, count } from './runtime'
import { Modal } from './common'
import { revisit } from './fieldView'
import { compareWith, baseline, delivery, forgetDelivery, endPair, frameChanges, options, updatePair, useComparisonLooks, usePair, type Diff, type Pair } from './revisionView'
import { draftLabel, draftKind, draftNumber } from './Direct'
import { Recovery, ReviewActions } from './DirectActions'
import { DraftInput } from './CommissionInputs'
import { MarkList } from './FieldReview'
import { StationReview } from './StationReview'
import { DirectCloud } from './DirectCloud'
import type { DirectDraft, Project } from './types'
import './astra.css'

type Address = { p:Project; draft:DirectDraft }
type Open = (id:string,modelId?:string)=>void
type FileState = { hash:string; changed:boolean; parentChanged?:boolean }
type Revision = NonNullable<DirectDraft['revision']>
const errorText=(e:unknown)=>e instanceof Error?e.message:'无法完成此操作。'
const numberOf=(p:Project,d:DirectDraft)=>draftNumber(p,d.id)
const childrenOf=({p,draft}:Address)=>p.direct?.filter(x=>x.revision?.id===draft.id)??[]
const parentOf=({p,draft}:Address)=>p.direct?.find(x=>x.id===draft.revision?.id)
const fileState=(project:string,id:string,signal?:AbortSignal)=>api<FileState>('direct/context',{project,id},signal)

function CompareBar({p,draft,pair}:Address&{pair:Pair}){
  const target=p.direct?.find(d=>d.id===pair.after)??draft
  const {drafts,frozen}=options(p,target)
  const {diff,mode,before,after}=pair
  const mesh=!!diff?.preview
  const choose=(left:string,right:string)=>void compareWith(p,draft,left,right)
  const row=(d:DirectDraft)=><option key={d.id} value={d.id}>{numberOf(p,d)} · {draftKind(d)}</option>
  return <>
    <select aria-label="比较基准" title="改前" value={before} onChange={e=>choose(e.target.value,after)}>
      {frozen&&<option value={baseline}>委托基线</option>}
      {drafts.map(row)}
    </select>
    <button aria-label="交换前后稿" title="交换前后稿" disabled={before===baseline}
      onClick={()=>choose(after,before)}><ArrowLeftRight size={14}/></button>
    <select aria-label="比较目标" title="改后" value={after} onChange={e=>{
      const next=e.target.value
      choose(before===next||before===baseline?after:before,next)
    }}>
      {[target,...drafts].sort((a,b)=>a.started-b.started).map(row)}
    </select>
    <div className="astra-switch" role="group" aria-label="同视角比较">
      {(['before','delta','after'] as const).map((side,i)=>
        <button key={side} aria-pressed={mode===side} disabled={!diff||side==='before'&&!mesh}
          onClick={()=>updatePair({mode:side})}>{['改前','叠看','改后'][i]}</button>)}
    </div>
    <span/>
    <button aria-label="退出对比" onClick={endPair}><X size={15}/>退出</button>
  </>
}

function PairPanel({p,draft,pair,open}:Address&{pair:Pair;open:Open}){
  const {diff,mode,only,error}=pair
  const issue=draft.marks?.find(m=>m.id===pair.mark)
  const related=(group:'changed'|'removed')=>diff?.[group].filter(item=>issue?.selection.includes(item.id)).length??0
  const target=p.direct?.find(d=>d.id===pair.after)??draft
  const from=pair.before===baseline?'委托基线':draftNumber(p,pair.before)
  const changed=!!diff&&(diff.added.length+diff.changed.length+diff.removed.length)>0
  return <section className="ls-panel astra-panel">
    <header className="ls-panelHead"><GitCompare size={15}/><b>版本对比</b><span className="ls-push"/>{from}<ArrowRight size={13}/>{numberOf(p,target)}</header>
    <div className="ls-scroll astra-body">
      {issue&&<div className="field-context">
        <b>现场意见</b><button onClick={()=>revisit({p,draft},issue)}><Crosshair size={14}/>回到现场</button>
        <p style={{width:'100%'}}>{issue.note}</p>
        {diff&&<small>{related('changed')+related('removed')?'标记构件 · 修改 '+related('changed')+' · 移除 '+related('removed'):'标记构件未检出直接变化，请核对周边'}</small>}
      </div>}
      {error?<><p role="alert">{error}</p><button className="ls-btn" onClick={()=>void compareWith(p,draft,pair.before,pair.after,pair.mark)}>重新对比</button></>:!diff?<div className="ls-line" role="status"><LoaderCircle size={15} className="ls-spin"/>正在核对两份工程…</div>:<>
        {changed&&<div className="astra-pairTools">
          <button aria-pressed={only} onClick={()=>updatePair({only:!only})}>仅看变化</button>
          <button onClick={()=>frameChanges(diff)} title="缩放到所有变化的范围"><Crosshair size={13}/>定位变化</button>
        </div>}
        {changed&&<small>{mode==='before'?from+' · 原几何参考，不能直接选取':mode==='after'?numberOf(p,target)+' · 改后模型':diff.preview?'红色轮廓为改前几何，青色为新增，橙色为修改。':'当前仅显示本稿高亮。旧稿几何不可用。'}</small>}
        <Changes key={pair.before+'/'+pair.after} {...{p,draft:target,open,pair}}/>
        {changed&&mode!=='after'&&<small>对比仅用于查看。退出后可编辑或做出审查决定。</small>}
      </>}
    </div>
    <div className="astra-end"><button className="ls-btn full" onClick={endPair}>返回{numberOf(p,draft)}审查</button></div>
  </section>
}

export function ModelBar({p,draft}:Address) {
  const dirty=useSession(s=>s.doc?.dirty)
  const is3d=useUi(s=>s.view==='3d')
  const pair=usePair(s=>s.pair?.mounted===draft.id?s.pair:undefined)
  const {suggested}=options(p,draft)
  useEffect(()=>()=>{endPair();forgetDelivery()},[p.id,draft.id])
  useEffect(()=>{if(dirty||!is3d)endPair()},[dirty,is3d])
  useComparisonLooks(is3d&&!dirty?pair:undefined)
  return <div className="astra-bar" data-no-i18n>
    {pair?<CompareBar {...{p,draft,pair}}/>:<>
    <button title="版本图" onClick={showHistory}><GitBranch size={15}/>{numberOf(p,draft)}<ChevronRight size={13}/></button>
    <span className="ls-ell" title={p.file}>{p.name}</span>
    <small title="编辑保存在独立副本中，原稿保持不变">{dirty?'编辑未保存':'正在查看'}</small>
    {is3d&&suggested&&<button className="astra-compare" disabled={!!dirty}
      title={dirty?'请先保存当前编辑':'同一视角对照两稿的三维变化'} onClick={()=>void compareWith(p,draft,suggested)}>
      <GitCompare size={15}/>版本对比</button>}
    </>}
    {is3d&&<DirectCloud project={p}/>}
  </div>
}

function SourceChanges({p,draft,open}:Address&{open:Open}) {
  const [expanded,setExpanded]=useState(false)
  return <div>
    <button className="astra-link" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
      {expanded?'收起来源变化':'查看来源的新变化'}</button>
    {expanded&&<Changes {...{p,draft,open}} source/>}
  </div>
}

function Changes({p,draft,open,edited,onCompared,source=false,pair}:Address&{open:Open;pair?:Pair;edited?:boolean;onCompared?:(ready:boolean)=>void;source?:boolean}) {
  const [diff,setDiff]=useState<Diff|undefined>(pair?.diff)
  const [error,setError]=useState('')
  const [group,setGroup]=useState<'added'|'changed'|'removed'>(pair?.diff&&!pair.diff.changed.length?pair.diff.added.length?'added':'removed':'changed')
  const [limit,setLimit]=useState(pair?18:5)
  const [marked,setMarked]=useState(false)
  const [allViews,setAllViews]=useState(false)
  const viewId=useUi(s=>s.view==='drawing'?s.drawingViewId:s.view==='3d'?s.view3dId:s.view==='plan'?s.planViewId:null)
  const selected=useUi(s=>s.selected)
  useEffect(()=>{
    if(!marked||!diff)return
    const colors:Record<string,{color:string}>={}
    for(const e of diff.added)colors[e.id]={color:'#28bca2'}
    for(const e of diff.changed)colors[e.id]={color:'#ed8b42'}
    setLooks('astra-review',colors)
    return ()=>setLooks('astra-review',{})
  },[marked,diff])
  const parent=parentOf({p,draft})
  useEffect(()=>{
    if(pair)return
    const abort=new AbortController()
    const result=source?api<Diff>('direct/source-diff',{project:p.id,id:draft.id},abort.signal):delivery(p,draft)
    void result.then(d=>{
      if(abort.signal.aborted)return
      setDiff(d)
      onCompared?.(true)
      setGroup(d.changed.length?'changed':d.added.length?'added':'removed')
    }).catch(e=>{if(!abort.signal.aborted)setError(errorText(e))})
    return ()=>abort.abort()
  },[p.id,draft.id,onCompared,source,pair])
  if(error)return <p role="alert">{error}</p>
  if(!diff)return <p role="status">{source?'正在核对来源副本…':'正在比对交付稿与委托时的工程…'}</p>
  if(source&&!parent)return <p role="alert">无法找到来源稿。</p>
  const target=source?parent!.id:draft.id
  const previous=source?undefined:pair&&pair.before!==baseline?p.direct?.find(d=>d.id===pair.before):parent
  const views=diff.views??[]
  const geometry=diff.added.length+diff.changed.length+diff.removed.length
  return <section className="astra-diff">
    <b><GitCompare size={14}/>{pair?'几何与图纸':source?'来源副本后续保存的变化':'交付时的变化'}
      {!pair&&!source&&(diff.added.length>0||diff.changed.length>0)&&<button className="astra-mark" aria-pressed={marked} onClick={()=>setMarked(!marked)}>{marked?'关闭高亮':'高亮变化'}</button>}
    </b>
    {marked&&<small>青色为新增，橙色为修改。移除项请看来源副本。</small>}
    <small>关系变化　+{diff.relations.added}　修改 {diff.relations.changed}　移除 {diff.relations.removed}</small>
    {edited&&<p className="ls-warning">当前副本有后续编辑，下列记录只对应交付时的版本。</p>}
    {views.length>0&&<div className="astra-views" role="region" aria-label="视图变化">
      {views.slice(0,allViews?undefined:4).map(v=>{
        const removed=v.change==='removed'
        const label=v.previousName?v.previousName+' → '+v.name:v.name
        return <button key={v.id} className="astra-part" aria-current={!source&&!removed&&viewId===v.id}
          title={(removed?'打开来源副本中的视图':'打开视图')+' · '+label}
          disabled={removed&&!previous} onClick={()=>open(removed?previous!.id:target,v.id)}>
          <FileSearch size={14}/><span className="ls-ell">{label}</span>
          <small>{removed?'已移除':v.change==='added'?'新增视图':'修改视图'}</small>
        </button>
      })}
      {views.length>4&&<button className="ls-btn flat" onClick={()=>setAllViews(!allViews)}>
        {allViews?'收起视图':'查看全部 '+views.length+' 个视图'}</button>}
    </div>}
    {geometry===0?<small>没有检测到三维构件变化</small>:<div role="group" aria-label="构件变化">
      {(['added','changed','removed'] as const).map((k,i)=>
        <button key={k} data-change={k} disabled={!diff[k].length} aria-pressed={k===group} onClick={()=>{setGroup(k);setLimit(12)}}>
          {['新增','修改','移除'][i]} {count(diff[k].length)}</button>)}
    </div>}
    {!pair&&!source&&group==='removed'&&!!diff.removed.length&&<small>已移除的构件可在来源副本中查找。</small>}
    {diff[group].slice(0,limit).map(part=>
      <button key={part.id} aria-current={!source&&group!=='removed'&&selected.includes(part.id)} className="astra-part" disabled={group==='removed'&&!previous&&!pair?.diff?.preview}
        title={(group==='removed'?'打开来源副本并定位':'在三维中定位')+' · '+part.id}
        onClick={()=>{
          if(pair&&(diff.replacement||group==='removed'&&diff.preview)){
            if(group!=='removed'&&pair.mode==='before')updatePair({mode:'delta'})
            if(group==='removed'&&pair.mode==='after')updatePair({mode:'delta'})
            frameChanges(diff,part.id)
            return
          }
          if(pair?.mode==='before')updatePair({mode:'delta'})
          open(group==='removed'?previous!.id:target,part.id)
        }}>
        <Crosshair size={13}/><span className="ls-ell">{part.name||part.type||part.id}</span>
        {part.geometryOnly&&<small title="属性未变，重新计算后的实体发生了变化">几何联动</small>}
      </button>)}
    {diff[group].length>limit&&<button className="ls-btn flat" onClick={()=>setLimit(limit+24)}>再看 {count(Math.min(24,diff[group].length-limit))} 项</button>}
  </section>
}

function FollowUp({p,draft,child,open,refresh}:Address&{child:DirectDraft;open:Open;refresh:()=>Promise<void>}) {
  const [pending,setPending]=useState(false)
  const [error,setError]=useState('')
  const dirty=useSession(s=>s.doc?.dirty)
  const [stale,setStale]=useState(false)
  useEffect(()=>{
    const abort=new AbortController()
    if(child.status==='ready')void fileState(p.id,draft.id,abort.signal)
      .then(s=>setStale(s.hash!==(child.checkpoint?child.hash:child.revision?.hash))).catch(()=>setStale(true))
    return ()=>abort.abort()
  },[p.id,draft.id,child.status,child.revision?.hash,child.checkpoint,child.hash,dirty])
  async function cancel(){
    setPending(true)
    try {await api('direct/cancel',{project:p.id,id:child.id});await refresh()}
    catch(e){setError(errorText(e))}
    finally{setPending(false)}
  }
  return <section className="astra-next">
    <div className="ls-line" role="status">{!child.ended?<LoaderCircle className="ls-spin" size={14}/>:<GitBranch size={14}/>}
      <b>{numberOf(p,child)}</b><small>{draftLabel(child)}</small>
      {!child.ended&&<button className="ls-push ls-btn flat" disabled={pending} onClick={()=>void cancel()}><Square/>取消</button>}
    </div>

    {child.status==='ready'?<>
      {(dirty||stale)&&<p className="ls-warning">当前副本的后续编辑可能未包含在{numberOf(p,child)}中。</p>}
      <div className="ls-line">
        <button className="ls-btn" onClick={()=>open(child.id)}>查看修订<ArrowRight/></button>
        {childrenOf({p,draft}).length>1&&<button className="ls-btn flat" onClick={showHistory}>查看其他分支</button>}
      </div>
    </>:<>
      <small>{child.commands} 次执行 · {child.ended?'当前工程未被替换':'可以继续编辑当前工程'}</small>
      <Recovery p={p} draft={child} refresh={refresh} show={open}/>
      {child.message&&<details><summary>执行记录</summary><div className="ls-qa-text"><Markdown text={child.message.replace(/!?\[([^\]\n]{1,250})\]\([^)\n]*\)/g,'$1')}/></div></details>}
    </>}
    {error&&<p role="alert">{error}</p>}
  </section>
}

function viewScope() {
  const {view,selected,planViewId,drawingViewId,view3dId,storeyId}=useUi.getState()
  if(view!=='3d'&&view!=='plan'&&view!=='drawing')return
  const viewId=(view==='3d'?view3dId:view==='plan'?planViewId??storeyId:drawingViewId)??undefined
  const nodes=useSession.getState().nodes
  return {view:view as Revision['view'],selection:[...selected],viewId:viewId&&nodes.has(viewId)?viewId:undefined} satisfies Pick<Revision,'view'|'selection'|'viewId'>
}

function sameScope(a:Revision,b:ReturnType<typeof viewScope>){
  return a.view===b?.view&&a.viewId===b.viewId&&a.selection.length===b.selection.length&&a.selection.every((id,i)=>id===b.selection[i])
}

const append=(current:string,text:string)=>[current.trim(),text].filter(Boolean).join('\n')
const cannotAppend=(current:string,text:string)=>current.includes(text)||append(current,text).length>2000

type Props=Address&{continueFrom:(id:string)=>void;enabled:boolean;open:Open;refresh:()=>Promise<void>;goal:string;setGoal:(value:string)=>void}
export function AstraPanel({p,draft,enabled,open,refresh,goal,setGoal,continueFrom}:Props){
  const selected=useUi(s=>s.selected)
  const view=useUi(s=>s.view)
  const dirty=useSession(s=>s.doc?.dirty)
  const version=useSession(s=>s.version)
  const nodes=useSession(s=>s.nodes)
  const [stage,setStage]=useState<{revision:Revision;goal:string;path:string}>()
  const [info,setInfo]=useState<FileState>()
  const [compared,setCompared]=useState(false)
  const [context,setContext]=useState('')
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const active=useRef(false)
  const next=childrenOf({p,draft})[0]
  const running=p.direct?.find(x=>!x.ended)
  const scope=viewScope()
  const requested=draft.revision?.selection??[]
  const selection=selected.map(id=>nodes.get(id)?.name||nodes.get(id)?.type||id)
  const viewName=scope?.viewId&&nodes.get(scope.viewId)?.name||({plan:'平面',drawing:'剖面 / 立面','3d':'三维'} as Record<string,string>)[view]
  const multi=(draft.inputSnapshot?.items.length??0)>1
  const live=!!next&&!next.ended
  const canRevise=enabled&&!multi
  const [writing,write]=useState(!!goal)
  const revising=writing&&canRevise&&!live
  const parent=parentOf({p,draft})
  const focus=<div className="astra-focus" title={selection.join('、')}>
        {selected.length?<Crosshair size={14}/>:<Box size={14}/>}
        <b className="ls-ell">{selected.length?selection[0]+(selected.length>1?' 等 '+selected.length+' 项':''):'整份工程'}</b>
        <small className="ls-ell">{viewName}</small>
        {!!selected.length&&<button aria-label="取消选择" onClick={()=>useUi.setState({selection:null,selected:[]})}><X size={14}/></button>}
      </div>
  const decision=<ReviewActions {...{p,draft,refresh,open,continueFrom}} hash={info?.hash} canCompare={!draft.revision||compared}/>
  const save=<button className="ls-btn full" disabled={busy} onClick={()=>void action(async()=>{
    await checkDirectPath(p.id,draft.id)
    if(!await saveProject())throw Error('保存未完成。')
  })}><Save/>保存当前副本</button>
  useEffect(()=>{
    const abort=new AbortController()
    if(!dirty)void fileState(p.id,draft.id,abort.signal).then(s=>{if(!abort.signal.aborted)setInfo(s)})
      .catch(e=>{if(!abort.signal.aborted)setError(errorText(e))})
    return ()=>abort.abort()
  },[p.id,draft.id,dirty])
  useEffect(()=>{setStage(undefined)},[version,selected,view,dirty])
  async function action(task:()=>Promise<void>){
    if(active.current)return
    active.current=true;setBusy(true);setError('')
    try {await task()}catch(e){setError(errorText(e))}
    finally {active.current=false;setBusy(false)}
  }
  async function preview(){
    const path=useSession.getState().doc?.path
    if(!scope||!path)return
    await verifyDirectCopy(p.id,draft.id)
    const snapshot=await fileState(p.id,draft.id)
    if(!sameScope({...scope,id:draft.id,hash:snapshot.hash},viewScope())||useSession.getState().doc?.dirty)
      throw Error('工程或选区发生变化，请重新确认。')
    setContext(draft.context??'')
    setStage({revision:{...scope,id:draft.id,hash:snapshot.hash},goal:goal.trim(),path})
  }
  async function submit(){
    if(!stage)return
    await verifyDirectCopy(p.id,draft.id)
    if(useSession.getState().doc?.path!==stage.path||!sameScope(stage.revision,viewScope()))
      throw Error('视图或选择已变化，请重新核对。')
    await api('direct/start',{project:p.id,goal:stage.goal,revision:stage.revision,context:context.trim()||undefined,confirm:true})
    setGoal('');write(false);setStage(undefined)
    await refresh()
    notify('已从当前副本发起修订。可继续编辑，新稿会单独保留。')
  }
  const pair=usePair(s=>s.pair?.mounted===draft.id?s.pair:undefined)
  if(pair)return <PairPanel {...{p,draft,pair,open}}/>
  return <section className="ls-panel astra-panel">
    <header className="ls-panelHead">
      <FileCheck2 size={15}/><b>{numberOf(p,draft)} · 审查</b>
      {!draft.review&&<small>{next?.status==='ready'?'已有修订':draftLabel(draft)}</small>}
      <button className="ls-inline ls-push" onClick={()=>commandScan('task')}><FileText size={13}/>委托与交付</button>
    </header>
    <div className="ls-scroll astra-body" tabIndex={-1}>
      <div className="astra-review-meta">
        <b>{draftKind(draft)}{parent&&' · 来自 '+numberOf(p,parent)}</b>
        <small>{count(draft.elements??0)} 个对象{dirty?' · 未保存':info?.changed?' · 副本已修改':''}</small>
      </div>
      {next&&<FollowUp key={next.id} {...{p,draft,child:next,open,refresh}}/>}
      {draft.survey&&<StationReview p={p} draft={draft}/>}
      <MarkList a={{p,draft}} refresh={refresh} editable={!!info&&!dirty&&!draft.review&&!info.changed} propose={canRevise&&!live?m=>{setGoal(append(goal,markText(m)));write(true)}:undefined}/>
      {requested.length>0&&<details className="astra-intent">
        <summary>委托选区 · {requested.length} 项</summary>
        <div className="astra-targets" role="group" aria-label="委托时的选择">
          <small>按委托时的编号在当前副本中定位</small>
          {requested.map(id=>{
            const node=nodes.get(id)
            return <button key={id} className="astra-part" disabled={!node} title={id}
              onClick={()=>open(draft.id,id)}>
              <Crosshair size={13}/><span className="ls-ell">{node?node.name||node.type||id:'已不在当前副本 · '+id}</span>
            </button>
          })}
        </div>
      </details>}

      {draft.inputSnapshot&&<DraftInput p={p} draft={draft} inline/>}
      {info?.parentChanged&&<>
        <p className="ls-warning">来源副本已变化或无法核对。交付比对仍以冻结稿为准。</p>
        <SourceChanges {...{p,draft,open}}/>
      </>}
      {draft.revision&&<Changes {...{p,draft,open}} onCompared={setCompared} edited={!!dirty||!!info?.changed}/>}
      {!dirty&&decision}
    </div>
    {!revising&&<div className="astra-review-end">
      {focus}
      {error&&<p role="alert">{error}</p>}
      {dirty&&save}
      <div className="astra-actions">
        <button className="ls-btn" onClick={showCodex}><MessageCircle/>提问</button>
        {canRevise&&!live&&<button className="ls-btn primary" onClick={()=>write(true)}><PencilLine/>{goal?'继续修订':'发起修订'}</button>}
      </div>
    </div>}
    {revising&&<div className="astra-compose">
      <div className="ls-line"><b>修订{numberOf(p,draft)}</b>
        <button title="收起修订，保留输入" aria-label="收起修订，保留输入" className="ls-icon ls-push" onClick={()=>write(false)}><X size={14}/></button></div>
      {focus}
      <textarea autoFocus aria-label="修订要求" placeholder={selected.length?'希望这里怎么改？哪些部分要保留？':'描述要修改的地方，或先在视图里选择构件…'}
        rows={2} maxLength={1500} value={goal} onChange={e=>setGoal(e.target.value)}/>
      {error&&!stage&&<p role="alert">{error}</p>}
      {!scope?<small>切换到三维、平面或剖面后再委托。</small>:
        selected.length>100?<small>请减少选择，或取消选择并描述整体意图。</small>:
        running?<small>另有一项建模委托正在进行。</small>:null}
      {dirty?save:
      <button className="ls-btn primary full" disabled={multi||!enabled||!!running||!scope||!p.available||selected.length>100||busy||!goal.trim()}
        onClick={()=>void action(preview)}>委托 Astra 修订<ArrowUp/></button>}
    </div>}
    {stage&&<div className="ls-dialog-host"><Modal title="确认本次修订" close={()=>{if(!busy){setStage(undefined);setError('')}}}>
      <div className="ls-stack ls-scroll">
        <b>{numberOf(p,draft)} · 已保存副本 · {viewName}</b>
        <p>{selection.length?'关注 '+selection.join('、'):'整份工程'}</p><p>{stage.goal}</p>
        <div className="direct-decision ls-stack">
          <label>本轮沿用的工程约束
            <textarea aria-label="本轮沿用的工程约束" rows={3} value={context} maxLength={2000}
              onChange={e=>setContext(e.target.value)} placeholder="需要持续保留的洞口、空间关系或已确认的人工改动…"/></label>
          <div className="ls-line">
            {!draft.imported&&<button className="ls-btn" disabled={cannotAppend(context,draft.goal)}
              onClick={()=>setContext(append(context,draft.goal))}>带入上轮要求</button>}
            {draft.review&&<button className="ls-btn" disabled={cannotAppend(context,draft.review.note)}
              onClick={()=>setContext(append(context,draft.review!.note))}>带入审查意见</button>}
            {context&&<button className="ls-btn ls-push" onClick={()=>setContext('')}>清空</button>}
          </div>
          <small>以上约束会与本轮要求一起发送。可修改或清空，其他历史内容留在本机。</small>
        </div>
        <p>在独立副本上结合主点云「{p.file}」修订。{!!p.references?.length&&'另有本机参照，不参与修订。'}选择用于指明位置，Astra 可以检查和调整相关构件。新稿不会覆盖当前工程。</p>
        <p>允许已登录的 Codex 使用本次要求、视图和构件编号、局部坐标、尺寸、统计、投影与剖面图、脚本及反馈。原始点云与工程留在本机。仅限可信开发机，无法保证脚本读不到其他目录。使用当前账号额度。</p>
        {error&&<p role="alert"><CircleAlert size={14}/> {error}</p>}
        <div className="ls-line"><button className="ls-btn ls-push" disabled={busy} onClick={()=>{setStage(undefined);setError('')}}>返回</button>
          <button className="ls-btn primary" disabled={busy} onClick={()=>void action(submit)}>授权并开始修订<ArrowRight/></button></div>
      </div>
    </Modal></div>}
  </section>
}
