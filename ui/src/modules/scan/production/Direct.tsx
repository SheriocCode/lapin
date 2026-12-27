import { useEffect, useState } from 'react'
import { ArrowRight, Box, CircleAlert, GitBranch, LoaderCircle, Square, WandSparkles } from 'lucide-react'
import { Markdown } from '@lapin/assistant/Markdown'
import { draftNumber, draftKind } from './taskHistory'
export { draftNumber, draftKind } from './taskHistory'
import { useCommissionInputs, CommissionInputs, DraftInput } from './CommissionInputs'
import { MultiConsent } from './MultiConsent'
import { Recovery } from './DirectActions'
import { api, count, dateTime } from './runtime'
import type { DirectDraft, Project } from './types'

export const directLabels: Record<DirectDraft['status'],string>={
  preparing:'核对输入和建模环境',modeling:'Astra 正在建模',checking:'Lapin 正在重开核验',
  ready:'草稿待审查',failed:'未交付',cancelled:'已取消'
}

export function draftLabel(d:DirectDraft){
  if(d.review)return d.review.decision==='accepted'?'已合入 v'+d.review.version:'已退回'
  return directLabels[d.status]
}

function Elapsed({start}:{start:number}){
  const [now,setNow]=useState(Date.now)
  useEffect(()=>{const t=setInterval(()=>setNow(Date.now()),1000);return ()=>clearInterval(t)},[])
  const secs=Math.max(0,Math.floor((now-start)/1000))
  return <small>{Math.floor(secs/60)} 分 {secs%60} 秒</small>
}

export function Direct({p,hasInputs,enabled,busy,open,selected,select,refresh,goal,setGoal,current}:{
  hasInputs:boolean;current?:string
  goal:string;setGoal:(text:string)=>void
  refresh:()=>Promise<void>;p:Project;enabled:boolean;busy:boolean;open:(id:string)=>void;selected:string;select:(id:string)=>void
}){
  const draft=p.direct?.find(d=>d.id===selected)
  const inputs=useCommissionInputs(p,!draft,hasInputs)
  const active=!!draft&&!draft.ended
  const [confirm,setConfirm]=useState(false)
  const [pending,setPending]=useState(false)
  const [error,setError]=useState('')
  useEffect(()=>{setConfirm(false);setError('')},[selected])
  const running=p.direct?.find(d=>!d.ended)
  async function submit(cancel=false){
    setPending(true)
    setError('')
    try {
      const result=await api<{id?:string}>('direct/'+(cancel?'cancel':'start'),cancel?
        {project:p.id,id:draft?.id}:{project:p.id,goal,confirm,inputSet:inputs.current?.id})
      if(result.id){select(result.id);setGoal('')}
      setConfirm(false)
    } catch(e){ setError((e as Error).message) }
    finally {setPending(false)}
  }
  const source=draft?.revision&&draftNumber(p,draft.revision.id)
  return <section className="ls-panel ls-pending ls-taskSheet">
    <header className="ls-panelHead"><WandSparkles/>{draft&&<b>{draftNumber(p,draft.id)}</b>}
      <span className="ls-ell">{draft?draftKind(draft):'Astra 直建'}</span>
      <small className="ls-push">{!draft&&inputs.local?'本机交付':draft?.survey&&!draft.checkpoint?'Codex CLI · High':draft?.checkpoint||draft?.imported||draft?.recoveredFrom?'本机副本':'Codex CLI · High'}</small></header>
    <div key={selected} className="ls-scroll ls-stack">
      {!draft&&<CommissionInputs p={p} inputs={inputs} reset={()=>{setConfirm(false);setError('')}}/>}
      {draft?<><div className="ls-line" role="status">{active&&<LoaderCircle className="ls-spin" size={16}/>}
        <b>{draftLabel(draft)}</b><span className="ls-push"/>{active?<Elapsed start={draft.started}/>:<small>{dateTime(draft.started)}</small>}</div>
        <div className="ls-taskMeta">
          {draft.elements!=null&&<span><Box size={14}/> {count(draft.elements)} 个对象</span>}
          {source&&<button className="ls-taskSource" title="查看来源委托" onClick={()=>select(draft.revision!.id)}>
            <GitBranch size={13}/>来自 {source}<ArrowRight size={13}/></button>}
          <small>{draft.checkpoint?'已保存的人工修改':draft.recoveredFrom?'本机核验，未调用模型':draft.survey?draft.commands+' 次命令执行':draft.localDelivery?'本机交付':draft.imported?'本地接入':draft.commands+' 次命令执行'}</small>
        </div>
        <DraftInput p={p} draft={draft}/>
        {draft.review&&<details className="ls-taskDetail"><summary>审查意见</summary><p>{draft.review.note}</p></details>}
        {(!draft.imported||draft.localDelivery)&&<details className="ls-taskDetail" >
          <summary>{draft.checkpoint?'人工改动说明':'委托要求'}{draft.context?'与沿用约束':''}</summary>
          <p>{draft.goal}</p>
          {draft.context&&<p>沿用约束 · {draft.context}</p>}
        </details>}
        {draft.recoveredFrom&&p.direct?.some(d=>d.id===draft.recoveredFrom)&&
          <button className="ls-btn" onClick={()=>select(draft.recoveredFrom!)}>查看原执行记录<ArrowRight/></button>}
        {draft.status==='failed'&&draft.completion&&<small>
          {draft.completion.completed?'收到完成事件':'未收到完成事件'} · 退出码 {draft.completion.exitCode??'未知'} · 流错误 {draft.completion.streamErrors}
        </small>}
        {draft.message&&<details className="ls-taskDetail ls-qa-text" open={active||draft.status!=='ready'}>
          <summary>{active?'执行进展':draft.status==='failed'?'未交付原因':draft.status==='cancelled'?'执行记录':draft.recoveredFrom?'恢复说明':draft.imported&&!draft.survey?'接入说明':'交付说明'}</summary>
          <Markdown text={draft.message.replace(/!?\[([^\]\n]{1,250})\]\([^)\n]*\)/g,'$1')}/>
        </details>}
      </>:inputs.blocked?<p>{!inputs.error&&inputs.blocked}</p>:<>
        <p>Astra 会探索主点云「{p.file}」、编写并运行脚本，交付可编辑的 Lapin 草稿。建模过程可能持续数十分钟，使用当前 Codex 账号额度。</p>
        {enabled?<><div className="ls-line"><CircleAlert size={16}/><b>仅限受信任的开发机</b></div>
          <p>允许 Codex 看到目标、局部坐标、尺寸、统计、投影与剖面图、脚本和运行反馈。要求原始点云、工程和密钥留在本机。系统无法保证脚本读不到工作目录外的文件。</p>
          <label className="ls-line"><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/>我了解限制并授权本次整份文件建模</label></>:
          <p>本机未启用直建。请按开发文档配置点云摘要、Python、Codex CLI 和本机引擎。</p>}
      </>}
      {!draft&&running&&<button className="ls-btn" onClick={()=>select(running.id)}>查看进行中的委托<ArrowRight/></button>}
    </div>
    <div className="ls-composeZone">
      {draft?.status==='ready'&&draft.id!==current&&<small>在三维中打开独立副本，编辑不会覆盖交付原稿。</small>}
      {draft&&<Recovery key={draft.id} p={p} draft={draft} refresh={refresh} show={select}/>}
      {error&&<p role="alert">{error}</p>}
      {active?<button className="ls-btn full" disabled={pending} onClick={()=>void submit(true)}><Square/>取消委托</button>:
        draft?<div className="ls-line">{draft.status!=='ready'&&<button className="ls-btn flat" onClick={()=>{setGoal(draft.revision||draft.imported?'':draft.goal);setConfirm(false);select('');setError('')}}>从头建模</button>}
          {draft.status==='ready'&&draft.id!==current&&<button className="ls-btn primary full" disabled={busy} onClick={()=>open(draft.id)}>{busy?'正在打开…':'打开稿件审查'}<ArrowRight/></button>}</div>:
        <><div className="ls-composer"><textarea placeholder="描述空间用途、建模目标和需要核实的地方…" aria-label="建模目标" rows={4}
          value={goal} maxLength={1500} onChange={e=>setGoal(e.target.value)}/></div>
        {inputs.current&&inputs.local?<MultiConsent key={JSON.stringify([p.id,inputs.current.id,goal])}
          p={p} set={inputs.current} allowed={inputs.local.allowed} goal={goal} disabled={!!running||busy||!p.available}
          delivered={id=>{setGoal('');select(id);void refresh()}}/>:
        <button className="ls-btn primary full" disabled={!!inputs.blocked||!enabled||!!running||busy||pending||!goal.trim()||!confirm||!p.available} onClick={()=>void submit()}>委托 Astra 建模<ArrowRight/></button>}</>}
    </div>
  </section>
}
