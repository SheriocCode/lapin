import { applyCloudView } from './displayClouds'
import { useRef, useState, useEffect, type ReactNode } from 'react'
import { useUi } from '@lapin/app/store'
import { useSession } from '@lapin/engine/session'
import { Box, Crosshair, X, Paperclip, ArrowUp, LoaderCircle, Square, WandSparkles } from 'lucide-react'
import { currentDirectCopy } from '../workCopy'
import { taskFailure, type Tasks } from './connectionState'
import { sendAstra, type Update } from './astraStream'
import { useAstraPlaces,PlaceList,placeRequest } from './AstraPlaces'
import { AstraProcess,TurnFooter,safeMessage } from './AstraProcess'
import { Markdown } from '@lapin/assistant/Markdown'
import { reconstructionInputs } from './CommissionInputs'
import { sourcesOf } from './scanSources'
import { Recovery } from './DirectActions'
import { api, dateTime } from './runtime'
import type { AstraFocus, AstraStep, DirectDraft, Project } from './types'

export const directLabels: Record<DirectDraft['status'],string>={
  preparing:'正在核对资料',modeling:'正在建模',checking:'正在验证模型',
  ready:'已生成工作模型',failed:'未交付',cancelled:'已取消'
}

type Input={p:Project;goal:string;setGoal:(value:string)=>void;refresh:()=>Promise<void>}

export function BuildAction({tasks,p,goal,setGoal,refresh,enabled,files,clear}:Input&{tasks:Tasks;files:string[];clear:()=>void;enabled:boolean}){
  const [pending,setPending]=useState(false)
  const [error,setError]=useState('')
  const request=useRef<AbortController|undefined>(undefined)
  const currentGoal=useRef(goal)
  currentGoal.current=goal
  useEffect(()=>()=>request.current?.abort(),[])
  async function submit(){
    if(request.current||!goal.trim()||!enabled)return
    const controller=request.current=new AbortController()
    setPending(true);setError('')
    try{
      const inputSet=await reconstructionInputs(p,files,controller.signal)
      controller.signal.throwIfAborted()
      const {id}=await api<{id:string}>('direct/start',{project:p.id,goal:goal.trim(),confirm:true,inputSet},controller.signal)
      tasks.track({project:p.id,id})
      if(currentGoal.current===goal)setGoal('')
      clear()
      await refresh()
    }catch(e){
      if(!controller.signal.aborted){
        const reason=taskFailure(e)
        setError(reason)
        tasks.finish('failed',reason)
      }
    }finally{request.current=undefined;setPending(false)}
  }
  return <>
    <small>Astra 在本机副本运行脚本。要求、分析图、统计及脚本反馈会发给 Codex，使用当前账号额度。</small>
    {error&&<p role="alert">{error}</p>}
    <button className="ls-btn primary ls-push" data-rebuild disabled={!goal.trim()||pending||!enabled}
      onClick={()=>void submit()}><WandSparkles/>{pending?'正在准备文件…':'重建模型'}</button>
  </>
}

function Elapsed({start}:{start:number}){
  const [,tick]=useState(0)
  useEffect(()=>{
    const timer=setInterval(()=>tick(n=>n+1),1000)
    return ()=>clearInterval(timer)
  },[])
  const seconds=Math.max(0,Math.floor((Date.now()-start)/1000))
  return <small>{Math.floor(seconds/60)}:{String(seconds%60).padStart(2,'0')}</small>
}

const emptyProgress={text:'',activity:'',start:0,actions:0,steps:[] as AstraStep[],traceId:'',ready:false}

// A turn belongs to the open document. Switching to Properties must not
// terminate it or lose the Stop action when the chat is mounted again.
export function useAstraTurn(tasks:Tasks,project?:string,path?:string|null,base?:Project){
  const request=useRef<AbortController|undefined>(undefined)
  const places=useAstraPlaces(project,path)
  const [sentPlaces,setSentPlaces]=useState<AstraFocus['places']>()
  const [extra,setExtra]=useState('')
  const [steering,setSteering]=useState(false)
  const opening=useRef<string|undefined>(undefined)
  const [sending,setSending]=useState('')
  const [progress,setProgress]=useState(emptyProgress)
  const [error,setError]=useState('')
  useEffect(()=>()=>{request.current?.abort();request.current=undefined},[project])
  useEffect(()=>{
    if(opening.current&&currentDirectCopy()?.id===opening.current)return
    request.current?.abort()
    request.current=undefined
    setExtra('');setError('');setSending('');setProgress(emptyProgress)
  },[project,path])
  async function send(text:string,fn:(signal:AbortSignal,update:(frame:Update)=>void)=>Promise<void>){
    if(request.current)return
    const controller=request.current=new AbortController()
    opening.current=undefined
    setExtra('')
    setSentPlaces(places.items);places.clear()
    setSending(text);setError('')
    setProgress({...emptyProgress,start:Date.now(),activity:'正在发送'})
    try{
      await fn(controller.signal,frame=>{
        if(request.current!==controller||controller.signal.aborted)return
        if('cloudView' in frame){
          if(base&&useSession.getState().doc?.path===path)applyCloudView(base,frame.cloudView)
          return
        }
        setProgress(prev=>{
          if('traceId' in frame)return {...prev,traceId:frame.traceId,ready:frame.ready}
          if('step' in frame){
            const steps=prev.steps.slice()
            steps[frame.step.index]=frame.step
            return {...prev,steps,activity:frame.step.kind==='message'?'正在回复':prev.activity}
          }
          if('activity' in frame)return {...prev,activity:frame.activity,actions:frame.actions}
          return {...prev,text:'delta' in frame?prev.text+frame.delta:frame.text,activity:'正在回复'}
        })
      })
      if(request.current===controller){
        tasks.finish(controller.signal.aborted?'stopped':'success')
        setProgress(emptyProgress)
      }
    }catch(e){
      if(request.current===controller){
        const stopped=controller.signal.aborted
        if(places.items.length)places.restore(places.items)
        setProgress(prev=>({...prev,activity:stopped?'已停止':'未完成'}))
        const reason=stopped?undefined:taskFailure(e)
        tasks.finish(stopped?'stopped':'failed',reason)
        setError(reason??'本轮已停止。')
      }
    }
    finally{if(request.current===controller){request.current=undefined;setSending('');setSentPlaces(undefined)}}
  }
  async function steer(focus:AstraFocus){
    const controller=request.current,text=placeRequest(extra,focus.places)
    if(!controller||!text||steering||!progress.ready)return
    setSteering(true);setError('')
    try{
      await api('direct/steer',{project,ticket:progress.traceId,text,...focus},controller.signal)
      if(request.current===controller){setExtra('');places.clear()}
    }catch(e){
      if(request.current===controller&&!controller.signal.aborted)setError(taskFailure(e))
    }finally{setSteering(false)}
  }
  return {places,sentPlaces,sending,error,setError,progress,send,opening,steer,steering,extra,setExtra,stop:()=>request.current?.abort()}
}

export function AstraChat({p,goal,setGoal,refresh,action,open,notice,files,choose,draft,live,disabled,turn,openInitial,engineering}:Input&{
  turn:ReturnType<typeof useAstraTurn>
  engineering?:string
  openInitial?:(id:string)=>Promise<void>
  draft?:DirectDraft;live:boolean;disabled:boolean
  files:string[];choose:(ids:string[])=>void;
  action?:ReactNode;open:(id:string)=>void;notice?:string
}){
  const selected=useUi(s=>s.selected)
  const view=useUi(s=>s.view)
  const viewId=useUi(s=>s.view==='3d'?s.view3dId:s.view==='plan'?s.planViewId??s.storeyId:s.drawingViewId)
  const nodes=useSession(s=>s.nodes)
  const version=useSession(s=>s.version)
  const selection=selected.map(id=>nodes.get(id)?.name||nodes.get(id)?.type||id)
  // Snapshot the same context for a new turn and for each follow-up, including deselection.
  const focus:AstraFocus={places:live&&turn.places.items.length?turn.places.items:undefined,id:live?draft?.id:undefined,selection:live?selected:[],view,viewId:live?viewId:undefined}
  const viewName=viewId&&nodes.get(viewId)?.name||({plan:'平面',drawing:'剖面 / 立面','3d':'三维'} as Record<string,string>)[view]
  const {sending,error,setError,progress}=turn
  useEffect(()=>{
    if(!sending&&!turn.steering&&turn.extra&&!goal){
      setGoal(turn.extra)
      turn.setExtra('')
    }
  },[sending,turn.steering,turn.extra,goal,setGoal,turn.setExtra])
  const follow=useRef(true)
  const [away,setAway]=useState(false)
  const [limit,setLimit]=useState(10)
  const [consent,setConsent]=useState(false)
  const log=useRef<HTMLDivElement>(null)
  const [picking,pick]=useState(false)
  const sources=sourcesOf(p)
  const usable=sources.filter(s=>s.available&&s.scan&&!s.error).map(s=>s.id)
  const references=sources.filter(s=>files.includes(s.id))
  useEffect(()=>setConsent(false),[files,goal,version,selected,view,viewId,live,disabled,turn.places.items])
  const active=p.direct?.find(d=>!d.ended)
  const initial=!!openInitial&&!live&&files.length>0
  const message=placeRequest(goal,focus.places)
  const canSend=!disabled&&!active&&!!message
  const history=[
    ...(p.direct??[]).filter(d=>!d.checkpoint&&(!d.imported||d.localDelivery)).map(d=>({
      id:d.id,time:d.started,question:d.goal,answer:d.status==='failed'?taskFailure(new Error(d.message)):d.message||directLabels[d.status],task:d,places:undefined,edits:undefined,trace:undefined
    })),
    ...(p.dialogue??[]).map((m,i)=>({...m,id:'chat-'+i,task:undefined}))
  ].sort((a,b)=>a.time-b.time)
  useEffect(()=>{
    if(log.current&&follow.current)log.current.scrollTop=log.current.scrollHeight
  },[history.length,sending,progress,active?.id,active?.message,active?.status,active?.commands])
  const archived=!!progress.traceId&&history.some(m=>m.trace?.id===progress.traceId)
  function bottom(){
    follow.current=true;setAway(false)
    if(log.current)log.current.scrollTop=log.current.scrollHeight
  }
  function send(){
    if(!canSend)return
    const text=message
    setConsent(false)
    bottom()
    void turn.send(text,async (signal,update)=>{
      let context={...focus,version,files}
      if(initial&&openInitial){
        update({activity:'正在打开工作模型',actions:0})
        const inputSet=await reconstructionInputs(p,files,signal)
        const {id}=await api<{id:string}>('direct/initialize',{project:p.id,inputSet,confirm:true},signal)
        signal.throwIfAborted()
        turn.opening.current=id
        await openInitial(id)
        signal.throwIfAborted()
        const copy=currentDirectCopy()
        if(copy?.id!==id||copy.project!==p.id)throw Error('当前工作模型已变化，请重新发送。')
        context={id,version:useSession.getState().version,selection:[],view:useUi.getState().view,viewId:undefined,files}
      }
      await sendAstra(!!openInitial||live,{project:p.id,text,confirm:true,...(openInitial||live?context:{})},signal,update)
      signal.throwIfAborted()
      if(openInitial||live)choose([])
      setGoal('')
      void refresh()
    })
  }
  return <section className="ls-panel astra-chat">
    <div ref={log} onScroll={e=>{
      const el=e.currentTarget
      follow.current=el.scrollHeight-el.scrollTop-el.clientHeight<40
      setAway(!follow.current)
    }} className="ls-scroll astra-log" role="log" aria-label="Astra 对话">
      {!history.length&&!sending&&<p>可以先和 Astra 讨论需求，或写下建模目标。</p>}
      {history.length>limit&&<button className="ls-btn flat" onClick={()=>{
        const el=log.current!,height=el.scrollHeight
        follow.current=false
        setLimit(n=>n+10)
        requestAnimationFrame(()=>{el.scrollTop+=el.scrollHeight-height})
      }}>更早的对话</button>}
      {history.slice(-limit).map(({id,time,question,answer,task,edits,trace,places})=><article key={id}>
        <div className="astra-user"><PlaceList items={places} active={live&&draft?.id===trace?.draft}/>{question}</div>
        <div className="ls-line"><WandSparkles size={14}/><b>Astra</b><small>{dateTime(time)}</small></div>
        {trace&&engineering&&<AstraProcess steps={trace.steps} project={engineering} survey={p.id}
          draft={live&&draft?.id===trace.draft?draft?.id:undefined} rolledBack={trace.status!=='done'}/>}
        {(!engineering||!trace?.steps.some(row=>row.kind==='message'))&&answer&&<Markdown text={safeMessage(answer)}/>}
        {trace&&trace.status!=='done'&&<small className="ap-incomplete">{trace.status==='stopped'?'已停止':'未完成'} · 以上为部分输出，工作区文件保留</small>}
        {trace&&<TurnFooter duration={time-trace.start} edits={edits??0} active={live&&trace.draft===draft?.id}/>}
        {trace&&trace.status!=='done'&&!sending&&<button className="ls-btn flat" onClick={()=>{
          if(places&&live&&draft?.id===trace.draft)turn.places.restore(places)
          const notes=trace.steps.flatMap(s=>s.kind==='instruction'?[s.targets?.length?'['+s.targets.map(t=>t.name||t.type).join('、')+'] '+s.text:s.text]:[])
          setGoal(['继续未完成的工作，先核对现有文件与模型。',question,...notes].join('\n').slice(0,1500))
          bottom()
        }}>继续此轮</button>}
        {task&&!task.ended&&<div className="astra-activity" role="status">
          <LoaderCircle size={13} className="ls-spin"/>{task.message&&directLabels[task.status]}
          {task.commands>0&&<span>已执行 {task.commands} 条命令</span>}<Elapsed start={task.started}/>
        </div>}
        {!trace&&!!edits&&<small>本轮执行了 {edits} 条编辑命令 · 可整轮撤销</small>}
        {task&&!task.ended&&<button className="ls-btn" onClick={()=>void api('direct/cancel',{project:p.id,id}).catch(e=>setError(taskFailure(e)))}><Square/>停止建模</button>}
        {task?.status==='failed'&&<Recovery p={p} draft={task} refresh={refresh} show={open}/>}
      </article>)}
      {!archived&&(sending||error&&(progress.text||progress.steps.length>0))&&<article className="astra-live">
        <div className="astra-user"><PlaceList items={turn.sentPlaces} active={live}/>{sending||goal}</div>
        <div className="ls-line"><WandSparkles size={14}/><b>Astra</b>{sending&&<Elapsed start={progress.start}/>}</div>
        {engineering&&progress.steps.length>0&&<AstraProcess steps={progress.steps} project={engineering} survey={p.id}
          draft={live?draft?.id:undefined} rolledBack={!sending}/>}
        {progress.text&&<Markdown text={safeMessage(progress.text)}/>}
        <div className="astra-activity" role="status">
          {sending&&<LoaderCircle size={13} className="ls-spin"/>}
          <span>{progress.activity}</span>
          {sending&&progress.actions>0&&<small>已完成 {progress.actions} 次操作</small>}
          {!sending&&<small>以上为部分输出</small>}
        </div>
      </article>}
    </div>
    {away&&<button className="ls-btn flat ap-bottom" onClick={bottom}>↓ 回到最新</button>}
    {!sending&&picking&&<section className="astra-files" aria-label="选择点云" onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();pick(false)}}}>
      <header>
        <label><input type="checkbox" aria-label="引用全部可用点云" disabled={!usable.length}
          checked={!!usable.length&&usable.every(id=>files.includes(id))}
          ref={el=>{if(el)el.indeterminate=files.length>0&&!el.checked}}
          onChange={e=>choose(e.target.checked?usable:[])}/>全部点云 · {usable.length}</label>
        <button type="button" className="ls-btn flat" onClick={()=>pick(false)}>完成</button>
      </header>
      <div>{sources.map(s=><label key={s.id} title={s.file}>
        <input type="checkbox" aria-label={'引用 '+s.file} checked={files.includes(s.id)} disabled={!usable.includes(s.id)}
          onChange={e=>choose(e.target.checked?[...files,s.id]:files.filter(id=>id!==s.id))}/>
        <span>{s.file}</span>
      </label>)}</div>
    </section>}
    <div className="astra-compose">
      <div className="astra-attachments">
      <button type="button" className="ls-btn flat" aria-expanded={picking} aria-label="引用点云" disabled={!!sending}
        onClick={()=>pick(!picking)}><Paperclip size={14}/>引用点云</button>
      {files.length>0&&<div className="astra-refs">
        <span title={references.map(s=>s.file).join('\n')}>{files.length===1?references[0]?.file:files.length+' 份点云'}</span>
        <button disabled={!!sending} aria-label="清除引用" onClick={()=>choose([])}>×</button>
      </div>}
      </div>
      {live&&<PlaceList items={turn.places.items} active edit={!turn.steering&&turn.places.available?turn.places.edit:undefined} remove={turn.steering?undefined:turn.places.remove}/>}
      {notice&&<small>{notice}</small>}
      {sending&&engineering?<textarea aria-label="追加要求" placeholder="补充要求，直接发送给本轮 Astra…" rows={2}
        maxLength={1500} disabled={turn.steering} value={turn.extra} onChange={e=>turn.setExtra(e.target.value)}
        onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();void turn.steer(focus)}}}/>:
      <textarea aria-label="发消息给 Astra" placeholder={files.length&&!live?"描述重建范围和要求…":"讨论方案，或描述要修改的地方…"} rows={3} maxLength={1500}
        onFocus={()=>pick(false)} disabled={!!sending} value={sending?'':goal} onChange={e=>{setError('');setConsent(false);setGoal(e.target.value)}}
        onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();if(canSend){if(openInitial||live||!files.length)setConsent(true);else e.currentTarget.parentElement?.querySelector<HTMLButtonElement>('button[data-rebuild]')?.click()}}}}/>}
      {error&&<p role="alert">{error}</p>}
      {live&&<div className="astra-focus" title={selection.join('、')}>
        {selection.length?<Crosshair size={14}/>:<Box size={14}/>}
        <b className="ls-ell">{selection.length?selection[0]+(selection.length>1?' 等 '+selection.length+' 项':''):draft?.modelFile}</b>
        <small className="ls-ell">{viewName}</small>
        {!!selection.length&&<button aria-label="取消选择" onClick={()=>useUi.setState({selection:null,selected:[]})}><X size={14}/></button>}
      </div>}
      {focus.places?.some(item=>item.image)&&<small>视口图含画面中可见的点云，将随本条消息发送给 Codex。工程对话只保留视角和备注。</small>}
      {consent&&<small>{openInitial?
        (initial?'将创建或打开工程工作模型。':'')+'Astra 可读取工程资料、在共享工作区运行脚本'+(live||initial?'并编辑当前模型。模型改动可整轮撤销，不自动保存或提交。':'。当前未关联模型。')+'工作区文件会保留。相关内容和最近三轮对话会发给 Codex，使用账号额度。':
        '仅把本条文字和最近三轮文字对话发送给已登录的 Codex。对话保存在本工程，不读取或修改模型。'}</small>}
      <div className="ls-line">
        {sending?<><button className="ls-btn" onClick={turn.stop}>停止</button>
          {engineering&&<button className="ls-btn primary ls-push" disabled={!progress.ready||turn.steering||!placeRequest(turn.extra,focus.places)}
            onClick={()=>void turn.steer(focus)}>{turn.steering?'发送中…':'追加要求'}</button>}</>:consent?
          <><button className="ls-btn flat" onClick={()=>setConsent(false)}>取消</button>
            <button className="ls-btn primary ls-push" disabled={!canSend} onClick={send}>确认发送</button></>:
          <>{!active&&action}{(openInitial||live||!files.length)&&<button className="ls-btn primary ls-push" disabled={!canSend} onClick={()=>setConsent(true)}><ArrowUp/>{initial?'重建模型':'发送'}</button>}</>}
      </div>
    </div>
  </section>
}
