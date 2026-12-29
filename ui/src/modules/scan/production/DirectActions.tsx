import { draftNumber } from './taskHistory'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowRight, FileCheck2, LoaderCircle, RotateCcw } from 'lucide-react'
import { notify } from '@lapin/app/store'
import { useSession } from '@lapin/engine/session'
import { saveProject } from '@lapin/engine/files'
import { checkDirectPath, verifyDirectCopy } from '../workCopy'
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
type Mode='accept'|'reject'
type ActionProps=Props&{
  sourceChanges:ReactNode
  hash?:string; canCompare:boolean
  open:(id:string)=>void
  continueFrom?:(id:string)=>void
}
const state=(project:string,id:string,signal?:AbortSignal)=>api<ReviewState>('direct/review-state',{project,id},signal)

export function ReviewActions({p,draft,hash,canCompare,refresh,open,continueFrom,sourceChanges}:ActionProps){
  const dirty=useSession(s=>s.doc?.dirty)
  const version=useSession(s=>s.version)
  const [check,setCheck]=useState<ReviewState>()
  const [stage,setStage]=useState<{mode:Mode;hash?:string;base:number;version:number;save:boolean}>()
  const [note,setNote]=useState('')
  const [error,setError]=useState('')
  const [pending,setPending]=useState(false)
  const active=useRef(false)
  const edited=!!dirty||!!hash&&hash!==draft.hash
  const head=p.versions.at(-1)?.number??0
  const review=draft.review
  useEffect(()=>{
    const ctrl=new AbortController()
    setCheck(undefined)
    if(!dirty&&hash&&!review&&!edited)void state(p.id,draft.id,ctrl.signal)
      .then(s=>{if(!ctrl.signal.aborted)setCheck(s)})
      .catch(e=>{if(!ctrl.signal.aborted)setError(reason(e))})
    return ()=>ctrl.abort()
  },[p.id,draft.id,hash,head,dirty,edited,review?.time])
  const marks=draft.marks?.map(m=>m.revision).join('/')
  const unresolved=draft.marks?.filter(m=>!m.resolved)??[]
  const observations=draft.stationReview?.map(row=>row.revision).join('/')
  useEffect(()=>{if(!active.current)setStage(undefined)},[version,dirty,hash,head,review?.time,observations,marks])
  async function submit(request=stage,message=note){
    if(!request||active.current||!message.trim())return
    active.current=true;setPending(true);setError('')
    try{
      const {mode,base}=request
      if(request.save){
        await checkDirectPath(p.id,draft.id)
        if(useSession.getState().version!==request.version)throw Error('工作模型已变化，请重新确认。')
        if(!await saveProject())throw Error('保存未完成，未提交。')
      }
      await verifyDirectCopy(p.id,draft.id)
      const hash=request.save?(await api<{hash:string}>('direct/context',{project:p.id,id:draft.id})).hash:request.hash
      const data={project:p.id,id:draft.id,hash,confirm:true,note:message.trim()}
      if(hash!==draft.hash){
        const {id}=await api<{id:string}>('direct/commit',{...data,base,marks,observations})
        await refresh()
        open(id)
        notify('已提交 v'+(base+1))
      }else{
        const decision=await api<NonNullable<DirectDraft['review']>>('direct/review',{...data,base,decision:mode,observations,marks})
        await refresh()
        notify(mode==='accept'?'已提交 v'+decision.version:'已保留退回意见，可继续修订。')
      }
      setStage(undefined);setNote('')
    }catch(e){
      setError(reason(e))
      await refresh()
      if(request.save)setStage(undefined)
      if(!edited)void state(p.id,draft.id).then(setCheck).catch(()=>setCheck(undefined))
    }finally{active.current=false;setPending(false)}
  }
  function ask(mode:Mode){
    if(!dirty&&!hash)return
    setError('');setNote('')
    setStage({mode,hash,base:head,version,save:!!dirty})
  }
  const ancestor=p.direct?.find(d=>d.id===check?.ancestorId)
  const origin=ancestor&&ancestor.id!==draft.id?ancestor:undefined
  const label=stage?.mode==='accept'?'提交说明':'退回原因'
  const issues=draft.stationReview?.filter(r=>r.state==='issue')??[]
  return <section className="direct-review">
    {!review&&!edited&&check?.blocked&&<p className="ls-warning">
      {origin&&<b>来源稿件 · {draftNumber(p,origin.id)}　</b>}{check.blocked}
    </p>}
    {sourceChanges}
    {review?.decision==='rejected'&&!edited&&<p>{review.note}</p>}
    {(dirty||hash)&&(edited||!review)&&<>
      {origin&&check?.blocked&&<button className="ls-btn full" onClick={()=>continueFrom?continueFrom(origin.id):open(origin.id)}>
        {continueFrom?'在最新来源上继续原要求':'打开来源稿件'}<ArrowRight/></button>}
      <div className="ls-line">
        {!edited&&<button className="ls-btn" disabled={pending||!check} onClick={()=>ask('reject')}>退回</button>}
        <button className="ls-btn ls-push" disabled={pending||!canCompare||(!edited&&(!check||!!check.blocked||head!==check.base))}
          onClick={()=>ask('accept')}><FileCheck2/>提交更改</button>
      </div>
    </>}
    {error&&!stage&&<p role="alert">{error}</p>}
    {stage&&<div className="ls-dialog-host"><Modal title={stage.mode==='accept'?'确认提交':'退回更改'} close={()=>{if(!pending)setStage(undefined)}}>
      <div className="direct-decision ls-stack ls-scroll">
        <b>{p.name} · 完整模型</b>
        {unresolved.length>0&&<div className="ls-warning">
          <b>还有 {unresolved.length} 条现场意见待处理</b>
          {unresolved.map(m=><p key={m.id}>{m.note}</p>)}</div>}
        {issues.length>0&&<div className="ls-warning">
          <b>本稿还有 {issues.length} 处问题记录</b>
          {issues.map(r=><p key={r.source}>第 {(draft.inputSnapshot?.items.findIndex(i=>i.id===r.source)??-1)+1} 站 · {r.note}</p>)}
        </div>}
        {stage.mode==='accept'?<p>{stage.save?'保存并提交':'提交'}完整模型为 <b>v{stage.base+1}</b>，保留此前的提交记录。</p>:<p>保留工作副本与记录，退回后仍可继续修改。</p>}
        <label>{label}
          <textarea aria-label={label} rows={3} maxLength={1000} value={note}
            placeholder={stage.mode==='accept'?'简要说明改了什么…':'哪些地方需要保留或继续修改？'}
            onChange={e=>setNote(e.target.value)}/></label>
        <small>说明留在本机项目中。后续委托可选择带入。</small>
        {error&&<p role="alert">{error}</p>}
        <div className="ls-line"><button className="ls-btn ls-push" disabled={pending} onClick={()=>setStage(undefined)}>取消</button>
          <button className="ls-btn primary" disabled={pending||!note.trim()} onClick={()=>void submit()}>
            {pending?'正在核验…':stage.mode==='accept'?'确认提交 v'+(stage.base+1):'确认退回'}</button>
        </div>
      </div>
    </Modal></div>}
  </section>
}
