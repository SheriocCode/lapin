import { RelationChanges } from './RelationList'
import { changeDetails, fieldNames } from './changeDetails'
import { editTime, useWorkingChanges } from './workingChanges'
import { markText } from './fieldView'
import { useEffect, useState } from 'react'
import { ArrowRight, ChevronRight, Crosshair, FileSearch, GitCompare, LoaderCircle, Undo2, X } from 'lucide-react'
import { useUi } from '@lapin/app/store'
import { useSession } from '@lapin/engine/session'
import { showAstra, showTree } from '../agentState'
import { setLooks } from '@lapin/platform/looks'
import { locateInWorkingModel } from '../workCopy'
import { api, count } from './runtime'
import { compareWith, baseline, endPair, frameChanges, renderDiff, updatePair, useComparisonLooks, usePair, type Diff, type Pair } from './revisionView'
import { ReviewActions } from './DirectActions'
import { MarkList } from './FieldReview'
import { DirectCloud } from './DirectCloud'
import type { DirectDraft, Project } from './types'
import './astra.css'

type Address = { p:Project; draft:DirectDraft }
type Open = (id:string,modelId?:string)=>void
type FileState = { hash:string; changed:boolean; parentChanged?:boolean }
const errorText=(e:unknown)=>e instanceof Error?e.message:'无法完成此操作。'
const parentOf=({p,draft}:Address)=>p.direct?.find(x=>x.id===draft.revision?.id)
const fileState=(project:string,id:string,signal?:AbortSignal)=>api<FileState>('direct/context',{project,id},signal)

function CompareBar({pair}:{pair:Pair}){
  const {diff,mode}=pair
  const mesh=!!diff?.preview
  const visible=renderDiff(pair)
  return <>
    <b>{pair.history?'版本对比':'更改对照'}</b>
    <div className="astra-switch" role="group" aria-label="同视角比较">
      {(['before','delta','after'] as const).map((side,i)=>
        <button key={side} aria-pressed={mode===side} disabled={!diff||side==='before'&&!mesh}
          onClick={()=>updatePair({mode:side})}>{['改前','叠看','改后'][i]}</button>)}
    </div>
    {visible&&!!(visible.added.length+visible.changed.length+visible.removed.length)&&<>
      <button aria-pressed={pair.only} onClick={()=>updatePair({only:!pair.only})}>仅看变化</button>
      <button onClick={()=>frameChanges(visible)} title="缩放到所有变化的范围"><Crosshair size={13}/>定位变化</button>
    </>}
    <span/>
    <button aria-label="退出对比" onClick={endPair}><X size={15}/>退出</button>
  </>
}

function PairPanel({p,draft,pair,open}:Address&{pair:Pair;open:Open}){
  const {diff,mode,error}=pair
  const from=pair.before===baseline?'修改前':'v'+p.versions.find(v=>v.directId===pair.before)?.number
  const to=pair.history?'v'+p.versions.find(v=>v.directId===pair.after)?.number:'当前模型'
  const changed=!!diff&&(diff.added.length+diff.changed.length+diff.removed.length)>0
  return <section className="ls-panel astra-panel">
    <header className="ls-panelHead"><GitCompare size={15}/><b>对照更改</b><span className="ls-push"/>{from}<ArrowRight size={13}/>{to}</header>
    <div className="ls-scroll astra-body">
      {error?<><p role="alert">{error}</p><button className="ls-btn" onClick={()=>void compareWith(p,draft,pair.history?pair:undefined)}>重新对比</button></>:!diff?<div className="ls-line" role="status"><LoaderCircle size={15} className="ls-spin"/>正在核对两份工程…</div>:<>
        {changed&&<small>{mode==='before'?from+' · 原几何参考，不能直接选取':mode==='after'?to+' · 改后模型':diff.preview?'红色轮廓为改前几何，青色为新增，橙色为修改。':'当前仅显示本稿高亮。旧稿几何不可用。'}</small>}
        <Changes key={pair.before+'/'+pair.after} {...{p,draft,open,pair}} commit/>
      </>}
    </div>
  </section>
}

export function ModelBar({p,draft,engineering,engineeringId}:Address&{engineering?:string;engineeringId?:string}) {
  const dirty=useSession(s=>s.doc?.dirty)
  const is3d=useUi(s=>s.view==='3d')
  const pair=usePair(s=>s.pair?.mounted===draft.id?s.pair:undefined)
  const version=useSession(s=>s.version)
  useEffect(()=>()=>endPair(),[p.id,draft.id])
  useEffect(()=>{if(pair&&(!is3d||pair.version!==version))endPair()},[version,is3d,pair])
  useComparisonLooks(is3d&&pair?.version===version?pair:undefined)
  return <div className="astra-bar" data-no-i18n>
    {pair?<CompareBar pair={pair}/>:<>
    <button className="model-location" title="在工程树中定位" onClick={showTree}>
      {engineering&&<><span className="location-project">{engineering}</span><ChevronRight className="location-project" size={13}/></>}
      <b>工作模型</b>
    </button>
    <small className="model-state" title="编辑保存在独立副本中，原稿保持不变">{dirty?'编辑未保存':'正在查看'}</small>
    </>}
    {is3d&&<DirectCloud project={p} engineeringId={engineeringId}/>}
  </div>
}

function SourceChanges({p,draft,open}:Address&{open:Open}) {
  const [expanded,setExpanded]=useState(false)
  return <div>
    <small>交付差异以冻结稿为准。 </small>
    <button className="astra-link" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
      {expanded?'收起来源变化':'查看来源的新变化'}</button>
    {expanded&&<Changes {...{p,draft,open}} source/>}
  </div>
}

function hasChanges(d:Diff){
  return d.added.length+d.changed.length+d.removed.length+(d.views?.length??0)+(d.other?.length??0)>0
    ||Object.values(d.relations).some(Boolean)||Object.values(d.metadata??{}).some(Boolean)
}

function Changes({p,draft,open,live,restore,source=false,pair,commit}:Address&{commit?:boolean;open:Open;pair?:Pair;live?:Diff;restore?:(id:string)=>void;source?:boolean}) {
  const [origin,setOrigin]=useState<Diff>()
  const diff=live??pair?.diff??origin
  const preview=pair?.diff
  const [error,setError]=useState('')
  const [filter,setGroup]=useState<'added'|'changed'|'removed'>('changed')
  const group=diff?.[filter].length?filter:diff?.changed.length?'changed':diff?.added.length?'added':'removed'
  const [limit,setLimit]=useState(24)
  const [marked,setMarked]=useState(false)
  const [allViews,setAllViews]=useState(false)
  const viewId=useUi(s=>s.view==='drawing'?s.drawingViewId:s.view==='3d'?s.view3dId:s.view==='plan'?s.planViewId:null)
  const selected=useUi(s=>s.selected)
  useEffect(()=>{
    if(!marked||!diff||pair)return
    const colors:Record<string,{color:string}>={}
    for(const e of diff.added)colors[e.focusId??e.id]={color:'#28bca2'}
    for(const e of diff.changed)colors[e.focusId??e.id]={color:'#ed8b42'}
    setLooks('astra-review',colors)
    return ()=>setLooks('astra-review',{})
  },[marked,diff,pair])
  const parent=parentOf({p,draft})
  const head=commit?p.versions.at(-1):undefined
  useEffect(()=>{
    if(!source)return
    const abort=new AbortController()
    void api<Diff>('direct/source-diff',{project:p.id,id:draft.id},abort.signal)
      .then(d=>{if(!abort.signal.aborted)setOrigin(d)})
      .catch(e=>{if(!abort.signal.aborted)setError(errorText(e))})
    return ()=>abort.abort()
  },[p.id,draft.id,source])
  if(error)return <p role="alert">{error}</p>
  if(!diff)return <p role="status">{source?'正在核对来源副本…':'正在比对模型…'}</p>
  if(source&&!parent)return <p role="alert">无法找到来源稿。</p>
  const target=source?parent!.id:draft.id
  const previous=source?undefined:pair&&pair.before!==baseline?p.direct?.find(d=>d.id===pair.before):parent
  const views=diff.views??[]
  const geometry=diff.added.length+diff.changed.length+diff.removed.length
  return <section className="astra-diff">
    <b><GitCompare size={14}/>{pair?.history?'几何与图纸':source?'来源副本后续保存的变化':head?'相对 v'+head.number+' 的更改':commit?'本次修改':'交付时的变化'}
      {!pair&&!source&&(diff.added.length>0||diff.changed.length>0)&&<button className="astra-mark" aria-pressed={marked} onClick={()=>setMarked(!marked)}>{marked?'关闭高亮':'高亮变化'}</button>}
    </b>
    {pair&&!pair.history&&<small>{pair.error?'':!preview?'正在生成三维对照…':!preview.preview?'改前几何不可用，仅显示当前模型。':pair.mode==='delta'?'红色轮廓为改前，青色为新增，橙色为修改。':pair.mode==='before'?'正在查看改前模型':'正在查看当前模型'}</small>}
    {marked&&!pair&&<small>青色为新增，橙色为修改。{commit?'移除项请在「对照更改」中查看。':'移除项请看来源副本。'}</small>}
    <RelationChanges diff={diff}/>
    {!!diff.other?.length&&<details className="change-other">
      <summary>其他数据 · {diff.other.length}</summary>
      {diff.other.map(item=><div key={item.id} title={fieldNames(item.fields)}>
        {item.change==='added'?'新增':item.change==='removed'?'移除':'修改'} · {item.name||item.type}
      </div>)}
    </details>}
    {views.length>0&&<div className="astra-views" role="region" aria-label="视图变化">
      {views.slice(0,allViews?undefined:4).map(v=>{
        const removed=v.change==='removed'
        const label=v.previousName?v.previousName+' → '+v.name:v.name
        return <button key={v.id} className="astra-part" aria-current={!source&&!removed&&viewId===v.id}
          title={(removed?'打开来源副本中的视图':'打开视图')+' · '+label}
          disabled={pair?.history||removed&&(commit||!previous)} onClick={()=>open(removed?previous!.id:target,v.id)}>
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
    {!commit&&!pair&&!source&&group==='removed'&&!!diff.removed.length&&<small>已移除的构件可在来源副本中查找。</small>}
    {diff[group].slice(0,limit).map(part=>{
      const {title,lines,focus}=changeDetails(part)
      return <div className="change-row" key={part.id}>
      <button aria-current={!source&&group!=='removed'&&selected.includes(focus)} className="astra-part" disabled={group==='removed'&&(commit||!previous)&&!pair?.diff?.preview}
        title={[(group==='removed'&&!pair?'已移除':'在三维中定位')+' · '+title,...lines,part.id].join('\n')}
        onClick={()=>{
          if(pair?.history){
            if(group==='removed'&&pair.mode==='after'||group!=='removed'&&pair.mode==='before')updatePair({mode:'delta'})
            frameChanges(diff,part.id)
            return
          }
          if(pair&&group==='removed'&&preview?.preview){
            if(pair.mode==='after')updatePair({mode:'delta'})
            frameChanges(preview,part.id)
            return
          }
          if(pair?.mode==='before')updatePair({mode:'delta'})
          if(live||pair)locateInWorkingModel(p.id,draft.id,focus)
          else open(group==='removed'?previous!.id:target,focus)
        }}>
        <Crosshair size={13}/>
        <span className="change-label">
          <span className="change-title">
            <span className="ls-ell">{title}</span>
            {part.at!=null&&<time dateTime={new Date(part.at).toISOString()} title={'最后修改 · '+new Date(part.at).toLocaleString()}>{editTime(part.at)}</time>}
          </span>
          {lines.map((text,i)=><small key={i}>{text}</small>)}
        </span>
        {part.geometryOnly&&!lines.length&&<small title="构件自身参数未变，生成的形状有差异">关联几何变化</small>}
      </button>
      {restore&&!part.geometryOnly&&<button type="button" className="restore-one" aria-label={'还原构件 '+part.id}
        title={group==='added'?'撤销新增':group==='removed'?'恢复已移除的构件':'还原此构件的属性和位置'}
        onClick={()=>restore(part.id)}><Undo2 size={14}/></button>}
      </div>})}
    {diff[group].length>limit&&<button className="ls-btn flat" onClick={()=>setLimit(limit+24)}>再看 {count(Math.min(24,diff[group].length-limit))} 项</button>}
  </section>
}

const append=(current:string,text:string)=>[current.trim(),text].filter(Boolean).join('\n')

type DraftProps=Address&{refresh:()=>Promise<void>;goal:string;setGoal:(value:string)=>void}
type ReviewProps=DraftProps&{continueFrom?:(id:string)=>void;canRevise:boolean;open:Open}

export function AstraChanges({p,draft,canRevise,open,refresh,goal,setGoal,continueFrom}:ReviewProps){
  const dirty=useSession(s=>!!s.doc?.dirty)
  const [info,setInfo]=useState<FileState>()
  const [error,setError]=useState('')
  const {diff,ready,error:diffError,restore}=useWorkingChanges(p,draft)
  const is3d=useUi(s=>s.view==='3d')
  const head=p.versions.at(-1)
  const base=head?.number??0
  const sourceChanges=info?.parentChanged&&<SourceChanges {...{p,draft,open}}/>
  useEffect(()=>{
    const abort=new AbortController()
    setError('')
    if(!dirty)void fileState(p.id,draft.id,abort.signal).then(s=>{if(!abort.signal.aborted)setInfo(s)})
      .catch(e=>{if(!abort.signal.aborted)setError(errorText(e))})
    return ()=>abort.abort()
  },[p.id,draft.id,dirty,base])
  const pair=usePair(s=>s.pair?.mounted===draft.id?s.pair:undefined)
  if(pair?.history)return <PairPanel {...{p,draft,pair,open}}/>
  const canMark=!draft.review&&!dirty&&!info?.changed&&!!info
  const changed=diff&&hasChanges(diff)
  const initial=!head&&!draft.review
  return <section className="ls-panel astra-panel project-astra">
    <header className="ls-panelHead">
      <b>当前更改</b>{dirty&&<small>未保存</small>}
      {(pair||changed)&&<button className="ls-btn compare-current" aria-pressed={!!pair} disabled={!pair&&(!ready||!is3d)}
        title={pair?'退出对照':is3d?'同一视角对照三维变化':'请先切换至三维视图'} onClick={()=>pair?endPair():void compareWith(p,draft,undefined,diff)}>
        <GitCompare size={14}/>对照更改</button>}
    </header>
    <div className="ls-scroll astra-body">
      {changed?<Changes {...{p,draft,open}} live={diff} pair={pair} commit restore={ready&&!pair?restore:undefined}/>:
        !diff?(!diffError&&<small>正在比对模型…</small>):
        initial?<b>初次提交 · {count(draft.elements??0)} 个对象</b>:
        <small>没有未提交的改动</small>}
      {pair?.error&&<p role="alert">{pair.error}</p>}
      {pair?.relatedRows&&<details className="change-other">
        <summary>关联几何变化 · {pair.relatedRows.length}</summary>
        <small>构件自身参数未变，形状可能受开洞、连接或切割影响。</small>
        <label><input type="checkbox" checked={!!pair.showRelated} onChange={e=>updatePair({showRelated:e.target.checked})}/>高亮关联变化</label>
        {pair.relatedRows.map(part=><button key={part.id} className="astra-part" title={part.id} onClick={()=>{
          updatePair({showRelated:true,mode:'delta'})
          frameChanges(pair.diff!,part.id)
        }}><Crosshair size={13}/>{part.name||part.type}</button>)}
      </details>}
      {!pair&&(changed||initial)&&<ReviewActions key={draft.id} {...{p,draft,refresh,open,continueFrom,sourceChanges}}
        hash={info?.hash} canCompare={ready}/>}
      {(diffError||error)&&<p role="alert">{diffError||error}</p>}
      {!pair&&<MarkList a={{p,draft}} refresh={refresh} editable={canMark} propose={canRevise?m=>{setGoal(append(goal,markText(m)));showAstra()}:undefined}/>}
    </div>
  </section>
}
