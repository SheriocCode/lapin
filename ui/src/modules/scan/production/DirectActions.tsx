import { useEffect, useRef, useState } from 'react'
import { ArrowRight, Check, FileCheck2, GitBranch, LoaderCircle, RotateCcw } from 'lucide-react'
import { notify } from '@lapin/app/store'
import { useSession } from '@lapin/engine/session'
import { verifyDirectCopy } from '../workCopy'
import { useCheckpoint } from './FieldReview'
import { Modal } from './common'
import { api, dateTime } from './runtime'
import type { DirectDraft, Project } from './types'
import './directActions.css'

type Props={p:Project;draft:DirectDraft;refresh:()=>Promise<void>}
const reason=(e:unknown)=>e instanceof Error?e.message:'请刷新后重试。'

export function Recovery({p,draft,refresh,show}:Props&{show:(id:string)=>void}){
  const [pending,setPending]=useState(false)
  const [error,setError]=useState('')
  const [confirm,setConfirm]=useState(false)
  const active=useRef(false)
  if(draft.status!=='failed')return null
  const existing=p.direct?.find(d=>d.recoveredFrom===draft.id&&d.status==='ready')
  if(existing)return <button className="ls-btn full" onClick={()=>show(existing.id)}>查看恢复稿<ArrowRight/></button>
  const c=draft.completion
  const eligible=draft.ended&&draft.sourceHash&&(c?c.completed&&!c.failed&&c.exitCode!==null&&draft.candidateHash:(draft.usage?.output??0)>0)
  if(!eligible)return <small>没有可核验的完整交付记录，未接纳中间文件。</small>
  async function recover(){
    if(active.current)return
    active.current=true;setPending(true);setError('')
    try {
      const {id}=await api<{id:string}>('direct/recover',{project:p.id,id:draft.id,confirm:true})
      await refresh()
      show(id)
    }catch(e){setError(reason(e))}
    finally{active.current=false;setPending(false);setConfirm(false)}
  }
  return <div className="ls-stack">
    <button className="ls-btn full" disabled={pending} onClick={()=>setConfirm(true)}>
      {pending?<LoaderCircle className="ls-spin"/>:<RotateCcw/>}核验并恢复草稿</button>
    {error&&<p role="alert">{error}</p>}
    {confirm&&<div className="ls-dialog-host"><Modal title="恢复本次交付" close={()=>{if(!pending)setConfirm(false)}}>
      <div className="ls-stack direct-decision">
        <b>{p.name} · {dateTime(draft.started)}</b>
        <p>仅在本机核对点云、修订基线和候选文件，使用 Lapin 重新打开。核验成功后创建独立待审稿，保留原失败记录和人工编辑。</p>
        {!c&&<p className="ls-warning">这条旧记录没有执行结束时的工程摘要。可核对原始输入和现存文件，无法证明临时文件从未被修改。</p>}
        <small>不会再次请求模型或合入正式版本。</small>
        <div className="ls-line">
          <button className="ls-btn ls-push" disabled={pending} onClick={()=>setConfirm(false)}>取消</button>
          <button className="ls-btn primary" disabled={pending} onClick={()=>void recover()}>{pending?'核验中…':'在本机恢复'}</button>
        </div>
      </div>
    </Modal></div>}
  </div>
}

type ReviewState={base:number;blocked?:string;ancestorId?:string}
type Mode='accept'|'reject'|'checkpoint'
type ActionProps=Props&{
  hash?:string; canCompare:boolean
  open:(id:string)=>void
  continueFrom:(id:string)=>void
}
const titles={accept:'确认合入正式版本',reject:'退回本稿',checkpoint:'将人工编辑另存为待审稿'}
const state=(project:string,id:string,signal?:AbortSignal)=>api<ReviewState>('direct/review-state',{project,id},signal)

export function ReviewActions({p,draft,hash,canCompare,refresh,open,continueFrom}:ActionProps){
  const dirty=useSession(s=>s.doc?.dirty)
  const [check,setCheck]=useState<ReviewState>()
  const [stage,setStage]=useState<{mode:Mode;hash:string;base:number}>()
  const [note,setNote]=useState('')
  const [error,setError]=useState('')
  const [pending,setPending]=useState(false)
  const active=useRef(false)
  const edited=!!hash&&hash!==draft.hash
  const head=p.versions.at(-1)?.number??0
  const review=draft.review
  const sources=draft.inputSnapshot&&JSON.stringify([p,...p.references??[]].map(s=>[s.id,s.revision,s.available,!!s.scan,s.error]))
  useEffect(()=>{
    const ctrl=new AbortController()
    setCheck(undefined)
    if(!dirty&&hash&&!review&&!edited)void state(p.id,draft.id,ctrl.signal)
      .then(s=>{if(!ctrl.signal.aborted)setCheck(s)})
      .catch(e=>{if(!ctrl.signal.aborted)setError(reason(e))})
    return ()=>ctrl.abort()
  },[p.id,draft.id,hash,head,dirty,edited,review?.time,sources])
  const marks=draft.marks?.map(m=>m.revision).join('/')
  const unresolved=draft.marks?.filter(m=>!m.resolved)??[]
  const observations=draft.stationReview?.map(row=>row.revision).join('/')
  useEffect(()=>{setStage(undefined)},[dirty,hash,head,review?.time,sources,observations,marks])
  async function submit(){
    if(!stage||active.current||!note.trim())return
    active.current=true;setPending(true);setError('')
    try{
      await verifyDirectCopy(p.id,draft.id)
      const {mode,hash,base}=stage
      const data={project:p.id,id:draft.id,hash,confirm:true,note:note.trim()}
      if(mode==='checkpoint'){
        const {id}=await api<{id:string}>('direct/checkpoint',data)
        await refresh()
        open(id)
      }else{
        const decision=await api<NonNullable<DirectDraft['review']>>('direct/review',{...data,base,decision:mode,observations,marks})
        await refresh()
        notify(mode==='accept'?'已追加正式版本 v'+decision.version:'已保留退回意见，可继续修订。')
      }
      setStage(undefined);setNote('')
    }catch(e){
      setError(reason(e))
      await refresh()
      if(!edited)void state(p.id,draft.id).then(setCheck).catch(()=>setCheck(undefined))
    }finally{active.current=false;setPending(false)}
  }
  function ask(mode:Mode){
    if(!hash)return
    setError('');setNote('')
    setStage({mode,hash,base:check?.base??head})
  }
  const requested=useCheckpoint(s=>s.draft)
  useEffect(()=>{
    if(!requested||requested!==draft.id||!hash)return
    useCheckpoint.setState({draft:undefined})
    if(edited&&!dirty&&!pending)ask('checkpoint')
  },[requested,draft.id,hash,dirty,edited,pending])
  const ancestor=p.direct?.find(d=>d.id===check?.ancestorId)
  const accepted=review?.decision==='accepted'
  const issues=draft.stationReview?.filter(r=>r.state==='issue')??[]
  return <section className="direct-review">
    {review&&<>
      <div className="ls-line"><Check size={14}/><b>{accepted?'已合入 v'+review.version:'已退回'}</b>
        <small className="ls-push">{dateTime(review.time)}</small></div>
      <p>{review.note}</p>
      {accepted&&<a className="astra-link" download href={'/api/projects/'+p.id+'/v'+review.version+'.lapin'}>下载正式版本 v{review.version}</a>}
    </>}
    {!dirty&&hash&&(edited?<button className="ls-btn full" disabled={pending} onClick={()=>ask('checkpoint')}>
      <GitBranch/>将人工编辑另存为待审稿</button>:!review&&<>
      {check?.blocked&&<p className="ls-warning">{check.blocked}</p>}
      {ancestor&&ancestor.id!==draft.id&&<button className="ls-btn full" onClick={()=>continueFrom(ancestor.id)}>
        在最新来源上继续原要求<ArrowRight/></button>}
      <div className="ls-line">
        <button className="ls-btn" disabled={pending||!check} onClick={()=>ask('reject')}>退回</button>
        <button className="ls-btn ls-push" disabled={pending||!check||!!check.blocked||!canCompare||head!==check.base}
          onClick={()=>ask('accept')}><FileCheck2/>审查合入</button>
      </div>
    </>)}
    {error&&!stage&&<p role="alert">{error}</p>}
    {stage&&<div className="ls-dialog-host"><Modal title={titles[stage.mode]} close={()=>{if(!pending)setStage(undefined)}}>
      <div className="direct-decision ls-stack ls-scroll">
        <b>{p.name} · {stage.hash.slice(0,12)}</b>
        <p>{draft.goal}</p>
        {draft.inputSnapshot&&<p>关联清单 · {draft.inputSnapshot.name} · {draft.inputSnapshot.items.length} 份资料</p>}
        {stage.mode==='checkpoint'&&unresolved.length>0&&<p>新稿将带入 {unresolved.length} 条待处理的现场意见。</p>}
        {stage.mode!=='checkpoint'&&unresolved.length>0&&<div className="ls-warning">
          <b>还有 {unresolved.length} 条现场意见待处理</b>
          {unresolved.map(m=><p key={m.id}>{m.note}</p>)}</div>}
        {stage.mode!=='checkpoint'&&issues.length>0&&<div className="ls-warning">
          <b>本稿还有 {issues.length} 处问题记录</b>
          {issues.map(r=><p key={r.source}>第 {(draft.inputSnapshot?.items.findIndex(i=>i.id===r.source)??-1)+1} 站 · {r.note}</p>)}
        </div>}
        {stage.mode==='accept'?<p>将当前已核验的完整工程追加为正式版本 <b>v{stage.base+1}</b>。请确认已在视口检查改动和未决问题。保留原文件和历史版本，不会拼接其他分支。</p>:
          stage.mode==='reject'?<p>保留工作副本与记录，停止本稿的合入。可从本稿继续提出修订。</p>:
          <p>冻结当前已保存副本，与本稿交付时的工程比较。重开通过后进入独立待审稿，不调用模型。</p>}
        <label>{stage.mode==='checkpoint'?'人工改动说明':'审查意见'}
          <textarea aria-label={stage.mode==='checkpoint'?'人工改动说明':'审查意见'} rows={3} maxLength={1000} value={note}
            placeholder={stage.mode==='accept'?'说明已核查的内容和接受依据…':'哪些地方需要保留或继续修改？'}
            onChange={e=>setNote(e.target.value)}/></label>
        <small>说明留在本机项目中。后续委托可选择带入。</small>
        {error&&<p role="alert">{error}</p>}
        <div className="ls-line"><button className="ls-btn ls-push" disabled={pending} onClick={()=>setStage(undefined)}>取消</button>
          <button className="ls-btn primary" disabled={pending||!note.trim()} onClick={()=>void submit()}>
            {pending?'正在核验…':stage.mode==='accept'?'确认合入 v'+(stage.base+1):stage.mode==='reject'?'确认退回':'创建待审稿'}</button>
        </div>
      </div>
    </Modal></div>}
  </section>
}
