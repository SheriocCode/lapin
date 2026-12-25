import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, ArrowRight, ArrowUp, Box as BoxIcon, CheckCircle2, ChevronDown, ChevronRight, Circle, Copy, Cpu, FileDown, FileJson, FileOutput, GitBranch, Layers3, LoaderCircle, MessageSquare, Move3D, Pause, Play, RotateCcw, Square, SquareDashed, WandSparkles, Workflow } from 'lucide-react'
import { displayReply, groupedDiscussion, isSlabRequest, type ReviewFailure } from './discussion'
import { Markdown } from '@lapin/assistant/Markdown'
import { FrameGroup, FrameRow } from '@lapin/shell/DialogFrame'
import { DecimalInput } from '@lapin/shell/DecimalInput'
import { plainAreaText } from '@lapin/engine/unitsStore'
import { Modal, RoleMark } from './common'
import { clock, count, seconds, states } from './runtime'
import { kinds } from './flow/defaults'
import { Activity, AuditFiles, Cases, ItemEvidence, Outcome, Refinement, TrialList } from './Handoff'
import { isPilot, pilotNames } from './autonomy'
import type { Refine } from './Handoff'
import { Alternatives, type OptionControls } from './Alternatives'
import type { Box, Change, Graph, Kind, Planner, Project, Run, StudioState } from './types'
const example='对选中区域的墙体、门窗、洞口、楼板和梁柱建模。建筑与结构分别筛选，单面墙厚 200 mm，偏差容差 30 mm。'
export type Proposal={planner:string;graph:Graph;note:string;title:string;session?:string;trace?:string[];comment?:string}
const files=[
  ['draft.lapin','Lapin 原生模型','LAPIN'],['draft.ifc','IFC 交换模型','IFC'],
  ['report.json','任务与审查记录','JSON'],['deviation.json','构件偏差明细','JSON'],
  ['detection.json','候选构件与证据','JSON'],
]
export function Downloads({r,close}:{r:Run;close:()=>void}) {
  return <Modal title="导出成果" close={close}>
    <div className="ls-modalBody"><p>{r.title} · {states[r.status][0]}</p>
      {[...files,...r.audit?[
        ['handoff.md','自查与审查交接报告','MD'],['audit.json','逐轮取证与验收记录','JSON'],
        ['baseline/draft.lapin','初检原始模型','LAPIN'],
      ]:[]].map(([path,title,type])=><a key={path} className="ls-file" href={'/api/runs/'+r.id+'/'+path} download>
        {type==='JSON'?<FileJson/>:type==='IFC'?<FileOutput/>:<BoxIcon/>}<span>{title}<small>{path}</small></span><code>{type}</code><FileDown/>
      </a>)}
      <p className="ls-muted">原生模型通过路径关联源点云。文件中保留本机路径，跨设备使用时需要重新关联点云。</p>
    </div>
  </Modal>
}
export function Scope({p,box,onChange}:{p:Project;box:Box;onChange:(b:Box)=>void}) {
  const scan=p.scan!
  const size=(i:number)=>Number((box[i+3]-box[i]).toFixed(2))
  const summary=[size(0)+' × '+size(1)+' m']
  return <div className="ls-scope ls-native">
    <FrameGroup id="scope" title={<><SquareDashed size={15}/> 建模范围</>} summary={summary} defaultCollapsed>
      <div className="ls-coordinates"><span/><small>最小值 · m</small><small>最大值 · m</small>
        {['X','Y','Z'].map((axis,i)=><div key={axis} style={{display:'contents'}}><code>{axis}</code>
          {[i,i+3].map(k=><DecimalInput key={k} aria-label={axis+(k<3?'最小值':'最大值')} value={Number(box[k].toFixed(4))}
            onValue={value=>{const b:Box=[...box];b[k]=value;onChange(b)}}/>)}</div>)}
      </div>
      <FrameRow label="水平投影">{size(0)>0&&size(1)>0?plainAreaText(size(0)*size(1),'m2'):'范围无效'}</FrameRow>
      <button className="ls-inline" onClick={()=>onChange([...scan.box])}><RotateCcw size={13}/>恢复建议范围</button>
    </FrameGroup>
  </div>
}
export function Pending({p,box,setBox,graph,state,proposal,busy,run,plan,cancelPlan,provider,choose,prompt,setPrompt,edit,working}:{
  p:Project;box:Box;setBox:(b:Box)=>void;graph:Graph;state:StudioState;proposal?:Proposal
  cancelPlan?:()=>void
  busy:string;run:()=>void;plan:(execute:boolean)=>void;provider:Planner;choose:(v:Planner)=>void
  prompt:string;setPrompt:(v:string)=>void;edit:()=>void;working:boolean
}) {
  const selected=state.providers.find(pr=>pr.id===provider)
  const codex=state.providers.find(pr=>pr.id==='codex')
  const advanced=state.providers.filter(pr=>pr.id!=='codex'&&pr.id!=='local')
  const detect=graph.nodes.find(n=>n.type==='detect')!
  const check=graph.nodes.find(n=>n.type==='check')!.params
  const area=(box[3]-box[0])*(box[4]-box[1])
  const ready=!!selected&&!!prompt.trim()&&!busy
  return <section className="ls-panel ls-pending">
    <header className="ls-panelHead"><WandSparkles/>任务规划<span className="ls-push"/><small>{state.agents.length} 个角色</small></header>
    <div className="ls-scroll ls-stack">
      <div className="ls-line"><RoleMark agent={state.agents[0]} size={29}/><b>{state.agents[0]?.name}</b></div>
      <p>{proposal?proposal.note:'在左侧点云中确认建模范围，告诉我需要哪些构件和精度要求。我会安排检测、建模和复测，完成后交给你审查。'}</p>
      <div className="ls-summary">
        <span className="ls-line"><Layers3 size={15}/><b>{p.name}</b></span>
        <div className="ls-fileName" title={p.file}>{p.file}</div>
        <div className="ls-scanMetrics"><span><b>{count(p.scan!.points)}</b>原始点数</span><span><b>{area>0?area.toFixed(1):'—'} m²</b>框选面积</span></div>
        <Scope p={p} box={box} onChange={setBox}/>
      </div>
      <button className="ls-summary ls-workflowLink" onClick={edit}>
        <span className="ls-line"><Workflow size={16}/><b>{proposal||working?'当前工作流':'默认工作流'}</b><small>{graph.nodes.length} 步</small><ChevronRight size={15} className="ls-push"/></span>
        <span>{(detect.params.kinds as Kind[]).map(k=>kinds[k]).join(' · ')}</span>
        <small>{check.autonomy==='off'?'仅复测':(isPilot(check.autonomy)?pilotNames[check.autonomy]+' 协作':'本机自查')+' · 最多 '+(check.maxTrials??8)+' 次试修'} · 人工合入</small>
      </button>
      {proposal&&<button className="ls-btn primary full" disabled={!!busy} onClick={run}><Play/>按此计划执行</button>}
      {!working&&!proposal&&<div className="ls-prompts">
        <small>常用任务</small>
        {[['建筑与结构分组建模',example],['仅提取墙体和门窗','只建模墙体和门窗，单面墙厚 200 mm，标出单面观测和偏差超限项。'],['检查梁柱分布','识别所选区域的梁和柱，生成可复核的结构草稿。']].map(([label,q])=>
          <button key={label} onClick={()=>setPrompt(q)}><ArrowRight size={14}/>{label}</button>)}
      </div>}
    </div>
    <div className="ls-composeZone">
      {busy==='plan'&&<div className="ls-wait"><LoaderCircle className="ls-spin"/>
        {selected?.id==='codex'&&!cancelPlan?'正在提交工作流…':'正在规划工作流…'}
        {cancelPlan&&<button type="button" className="ls-inline ls-push" onClick={cancelPlan}>停止规划</button>}
      </div>}
      <div className="ls-composer">
        <textarea placeholder="描述建模任务和验收要求…" aria-label="任务指令" value={prompt} disabled={!!busy} rows={4}
          onChange={e=>setPrompt(e.target.value)} onKeyDown={e=>{if((e.ctrlKey||e.metaKey)&&e.key==='Enter'&&ready){e.preventDefault();plan(false)}}}/>
        <div className="ls-line">
          <label className="ls-provider" title={selected?.model}><Cpu size={14}/><span>{selected?.id==='qwen'?selected.model:selected?.name??'选择规划方式'}</span><ChevronDown size={12}/>
            <select aria-label="规划模型" disabled={!!busy} value={selected?.id??''} onChange={e=>choose(e.target.value as Planner)}>
              {!selected&&<option disabled value="">上次的规划方式不可用</option>}
              <option value="codex" disabled={!codex}>Codex · {codex?.model??'未检测到 CLI'}</option>
              {state.providers.some(pr=>pr.id==='local')&&<option value="local">规则解析 · 无需模型</option>}
              {!!advanced.length&&<optgroup label="高级选项">{advanced.map(pr=><option value={pr.id} key={pr.id}>{pr.name} · {pr.model}</option>)}</optgroup>}
            </select>
          </label>
          <span className="ls-push"/>
          <button title="只生成计划，Ctrl + Enter" className="ls-inline" disabled={!ready} onClick={()=>plan(false)}>规划</button>
          <button title="规划并运行" aria-label="规划并运行" className="ls-send" disabled={!ready} onClick={()=>plan(true)}>{busy==='plan'?<LoaderCircle className="ls-spin"/>:<ArrowUp/>}</button>
        </div>
      </div>
      <small className="ls-textInfo">{!selected?'请选择可用的规划方式。':
        selected.id==='codex'?'规划时向 Codex 发送任务文字和统筹指令。点云与工程文件留在本机。':
        selected.id==='local'?(codex?'按关键词和尺寸解析任务，全程在本机处理。':'未检测到 Codex CLI。当前按本机规则解析任务。'):
        selected.local?'规划与点云处理均在本机完成':'模型仅接收任务文字和统筹指令，点云留在本机'}</small>
    </div>
  </section>
}
export function RunPanel({r,review,operate,copy,downloads,ask,focus,viewFlow,busy,providers,stage,refine,pick,controls}:{
  controls:OptionControls
  refine?:Refine;pick:(key?:string)=>void
  r:Run; review:()=>void;operate:(v:string)=>void;copy:()=>void;downloads:()=>void
  ask:(text:string,roles:string[],target:StudioState['providers'][number])=>Promise<ReviewFailure[]>;focus?:string;viewFlow:()=>void;busy:string;providers:StudioState['providers'];stage?:(changes:Record<string,Change>)=>void
}) {
  const [expanded,setExpanded]=useState<string>()
  const reviewer=r.graph.nodes.find(n=>n.type==='check')?.agent||'quality'
  const [roles,setRoles]=useState([reviewer])
  const [text,setText]=useState('')
  const bottom=useRef<HTMLDivElement>(null)
  const reviewers=providers.filter(p=>p.id==='codex'||p.id==='opencode')
  const [engine,setEngine]=useState(()=>reviewers.find(p=>p.id==='codex')?.id??reviewers[0]?.id)
  const target=reviewers.find(p=>p.id===engine)
  const canConsult=!!target
  const [failures,setFailures]=useState<(ReviewFailure & {destination:string})[]>([])
  const destination=target?target.name+' · '+target.model:''
  const consult=async(prompt:string,ids:string[])=>{
    if(!target)return
    const failed=(await ask(prompt,ids,target)).map(f=>({...f,destination}))
    setFailures(prev=>[...prev.filter(f=>!(ids.includes(f.agent)&&f.key===focus&&f.prompt===prompt&&f.destination===destination)),...failed])
    if(failed.length)setTab('talk')
  }
  const submit=()=>{
    if(!text.trim()||busy)return
    if(local){preview();setText('');return}
    if(!roles.length||!canConsult)return
    setTab('talk')
    void consult(text,roles)
    setText('')
  }
  const active=r.graph.nodes.find(n=>r.steps[n.id]?.state==='running')
  const running=['running','paused','queued'].includes(r.status)
  const done=Object.values(r.steps).filter(n=>n.state==='done'||n.state==='skipped').length

  const agent=(id:string)=>r.agents.find(a=>a.id===id)
  const order=r.log.filter(l=>l.node).map(l=>l.node)
  const sequence=[...r.graph.nodes].sort((a,b)=>(order.includes(a.id)?order.indexOf(a.id):a===active?100:101)-
    (order.includes(b.id)?order.indexOf(b.id):b===active?100:101))
  const lastAnswer=r.discussion?.length
  const [tab,setTab]=useState<'result'|'work'|'talk'>('result')
  const current=r.elements.find(e=>e.key===focus)
  const slabFirst=!!(current?.kind==='slab'&&(r.slabRevision?.some(t=>t.key===focus)||r.slabTrials?.some(t=>t.key===focus)))
  const allowSlab=!!(current?.kind==='slab'&&controls.previewSlab&&stage&&!r.inspections?.[current.key]&&!r.changes[current.key]?.regularize)
  const local=allowSlab&&isSlabRequest(text,focus)
  const preview=()=>{if(focus){setTab('result');controls.previewSlab?.(focus)}}
  const groups=groupedDiscussion(r.discussion)
  const scroll=useRef<HTMLDivElement>(null)
  const prev=useRef(lastAnswer)
  useEffect(()=>{
    if(prev.current!==lastAnswer){prev.current=lastAnswer;setTab('talk')}
  },[lastAnswer])
  useEffect(()=>{
    if(tab==='talk') bottom.current?.scrollIntoView({block:'nearest'})
    else scroll.current?.scrollTo({top:0})
  },[tab,lastAnswer,focus,r.status,controls.active,failures])
  return <section className="ls-panel ls-runPanel">
    <header className="ls-panelHead ls-panelTabs" aria-label="任务面板">
      <button aria-pressed={tab==='result'} onClick={()=>setTab('result')}>{running?'进展':r.draftHash?'交接':'结果'}</button>
      <button aria-pressed={tab==='work'} onClick={()=>setTab('work')}>执行过程</button>
      <button aria-pressed={tab==='talk'} onClick={()=>setTab('talk')}><MessageSquare size={13}/>会审{lastAnswer?' '+lastAnswer:''}</button>
      <button className="ls-icon ls-push" onClick={copy} title="复制为新任务"><Copy/></button>
    </header>
    <div className="ls-scroll ls-stack" ref={scroll}>
      {r.error&&<p className="ls-error">{r.error}</p>}
      <div className="ls-stack ls-panePart" hidden={tab!=='result'}>
        {running&&r.audit?<Activity r={r} operate={operate}/>:running?<p>{active?.label} · {active&&r.steps[active.id].message||'等待建模进程'}</p>:null}
        {running&&<><progress className="ls-progress" value={done} max={sequence.length}/>
          <button className="ls-foldtitle" onClick={()=>setTab('work')}><GitBranch size={14}/>查看执行过程<small className="ls-push">{done} / {sequence.length}</small><ChevronRight size={14}/></button></>}
        {r.draftHash?<>{!controls.active&&slabFirst&&<Alternatives r={r} controls={controls} focus={focus}/>}{controls.active?<Alternatives r={r} controls={controls}/>:current?<ItemEvidence r={r} e={current} pick={pick} standalone/>:
          <Outcome r={r} pick={pick}/>}
          {!controls.active&&!slabFirst&&<Alternatives r={r} controls={controls} focus={focus}/>}
          {!current&&!controls.active&&<Cases r={r} pick={pick}/>}
          {refine&&!controls.active&&<Refinement {...{r,refine,focus,busy,providers}}/>}
          {r.audit?.trials.length&&!current?<button className="ls-foldtitle" onClick={()=>setTab('work')}><RotateCcw size={14}/>查看 {r.audit.trials.length} 次试修<ChevronRight size={14} className="ls-push"/></button>:null}
          <AuditFiles r={r} downloads={downloads}/>
        </>:!running&&<p>{r.log.at(-1)?.text||'任务未生成草稿。'}</p>}
        {r.decision&&<div className="ls-request">{r.decision}</div>}
      </div>
      <div className="ls-stack ls-panePart" hidden={tab!=='work'}>
        {r.audit&&<TrialList a={r.audit} pick={key=>{pick(key);setTab('result')}}/>}
      <div className="ls-request">{r.prompt}</div>
      <div className="ls-line"><RoleMark agent={agent('lead')}/><b>{agent('lead')?.name}</b><small className="ls-push">{clock(r.created)}</small></div>
      <p>{r.note||r.log[0]?.text||'等待可用建模进程。'}</p>
      {r.trace?.length?<details className="ls-details ls-logTools"><summary>{r.planner} · {r.trace.length} 次工具调用</summary>
        {r.trace.map((n,i)=><div className="ls-line" key={i}><code>{i+1}</code><code>lapin_{n}</code></div>)}
        {r.session&&<code>{r.session}</code>}
      </details>:<div className="ls-subtle">{r.planner}</div>}
      <div className="ls-runner">
        <button className="ls-runnerTitle" onClick={viewFlow}><GitBranch size={15}/>执行工作流<span className="ls-push"/><code>{done}/{sequence.length}</code><ChevronRight size={14}/></button>
        {sequence.map(n=>{
          const step=r.steps[n.id]
          const l=r.log.find(x=>x.node===n.id)
          const open=expanded===n.id
          return <div key={n.id} className={'ls-step '+step.state}>
            <button onClick={()=>setExpanded(open?undefined:n.id)} aria-expanded={open}>
              {step.state==='done'||step.state==='skipped'?<CheckCircle2/>:step.state==='failed'?<AlertTriangle/>:step.state==='running'?<LoaderCircle className="ls-spin"/>:<Circle/>}
              <span>{n.label}</span>
              <small className="ls-push">{step.ms!==undefined?seconds(step.ms):step.state==='skipped'?'已跳过':step.state==='running'?(step.progress?Math.round(step.progress*100)+'%':'执行中'):''}</small>
              <ChevronRight className={open?'ls-down':''}/>
            </button>
            {(open||step.state==='running')&&<div className="ls-stepMore">
              <strong style={{color:agent(n.agent)?.color}}>{agent(n.agent)?.name}</strong>
              <span>{step.message||l?.text||'尚未执行'}</span>{l?.detail&&<span>{l.detail}</span>}
            </div>}
          </div>
        })}
      </div>

      {!!r.skipped.length&&<details className="ls-details"><summary>已排除或跳过 · {r.skipped.length}</summary>{r.skipped.map(e=><p key={e.key}><b>{e.key}</b> {e.reason}</p>)}</details>}
      </div>
      <div className="ls-stack ls-panePart" hidden={tab!=='talk'}>
        {!lastAnswer&&<div className="ls-stack"><div className="ls-line"><RoleMark agent={agent(reviewer)}/><b>团队会审</b></div>
          <p>{running?'草稿完成后可以选择团队成员，围绕构件一起复核。':!canConsult?'请选择可用的会审模型，或继续查看本机证据。':'选择构件或直接讨论整份草稿。审查成员能够读取复测依据并提出修订意见。'}</p>
        </div>}
      {groups.map((g,index)=><div key={index} className="ls-messageGroup">
        <div className="ls-request">{g.selected.length?<b>{g.selected.join('、')} · </b>:null}{g.question}</div>
        {g.replies.map(d=><div key={d.time+'-'+d.agent} className="ls-stack">
        <div className="ls-line"><RoleMark agent={agent(d.agent||reviewer)}/><b>{agent(d.agent||reviewer)?.name||'审查员'}</b><small>{clock(d.time)}</small></div>
        <small>{d.provider==='codex'?'Codex':'OpenCode'}{d.model&&' · '+d.model}</small>{d.selected?.length===1&&isSlabRequest(d.question,d.selected[0])&&/不支持|无法提交|只能.*墙体/.test(d.answer)
          ?<details className="ls-details"><summary>历史答复 · 当时尚未接入板边规整</summary><div className="ls-qa-text"><Markdown text={displayReply(d.answer)}/></div></details>
          :<div className="ls-qa-text"><Markdown text={displayReply(d.answer)}/></div>}
        <details className="ls-details ls-logTools"><summary>审查依据 · {d.trace.length} 次工具调用</summary>{d.trace.map((tool,i)=><div className="ls-line" key={i}><code>{i+1}</code><code>lapin_{tool}</code></div>)}</details>
        {Object.keys(d.changes).length>0&&<div className="ls-summary">
          <b>修订提案</b>
          {Object.entries(d.changes).map(([key,c])=><p key={key}><code>{key}</code> {[c.omit?'排除':'',c.regularize?'按主轴规整板边':'',c.kind?kinds[c.kind]:'',c.thickness?'墙厚 '+Math.round(c.thickness*1000)+' mm':'',c.base!=null?'底部 '+c.base*1000+' mm':'',c.top!=null?'顶部 '+c.top*1000+' mm':'',c.comment].filter(Boolean).join(' · ')}</p>)}
          {stage&&Object.keys(d.changes).every(k=>!d.changes[k].regularize||r.slabTrials?.some(t=>t.key===k&&t.status==='ready'))&&<button onClick={()=>stage(d.changes)} className="ls-btn full">加入审查清单<ArrowRight/></button>}
        </div>}
        </div>)}
      </div>)}
      {failures.map((f,i)=><div key={i} className="ls-reviewFailure" role="status">
        <b>{agent(f.agent)?.name} 暂未提交</b>
        <small>{f.destination} · {f.error}</small><small>{f.key||'整份草稿'} · {f.prompt}</small>
        <div className="ls-line">
        {f.key===focus?f.destination===destination?<button disabled={!!busy} className="ls-inline" onClick={()=>void consult(f.prompt,[f.agent])}><RotateCcw size={13}/>仅重试该成员</button>:
          <small>切回原模型后可重试</small>:
          <button className="ls-inline" onClick={()=>pick(f.key)}>恢复原选区</button>}
        <button className="ls-inline ls-push" onClick={()=>setFailures(prev=>prev.filter(x=>x!==f))}>关闭</button></div>
      </div>)}
      {allowSlab&&<div className="ls-localRepair">
        <b>{focus} · 本机建模</b><small>按楼板主方向收直边缘，保留主要凹口。原板与试算副本分别复测。</small>
        <button className="ls-btn full" disabled={!!busy} onClick={preview}><SquareDashed/>{r.slabTrials?.some(t=>t.key===focus)?'对照规整板边':'试算方正板边'}<ArrowRight/></button>
      </div>}
      <div ref={bottom}/>
      </div>
    </div>
    <div className="ls-composeZone">
      {!running&&r.draftHash&&(reviewers.length>0||allowSlab)&&<div className="ls-composer ls-consultBar">
        <div className="ls-consultHead">
        <details className="ls-details ls-reviewers">
          <summary title="选择会审成员">{roles.map(id=>agent(id)?.name).join('、')||'选择会审成员'}</summary>
          <small>最多选择三人，分别读取相关复测数据。</small>
          {r.agents.map(a=><label className="ls-line" key={a.id} title={a.role}>
            <input type="checkbox" checked={roles.includes(a.id)} disabled={!roles.includes(a.id)&&roles.length>=3}
              onChange={e=>setRoles(e.target.checked?[...roles,a.id]:roles.filter(id=>id!==a.id))}/>
            <RoleMark agent={a}/>{a.name}
            <small className="ls-push">{a.tools.some(t=>t==='build'||t==='check')&&stage?'可提案':'只读'}</small>
          </label>)}
        </details>
        <small className="ls-inline"><Move3D size={12}/> {focus||'全部 '+r.elements.length+' 个构件'}</small>
        </div>
        <textarea aria-label="咨询审查员" rows={tab==='talk'?3:1} placeholder={focus?'讨论 '+focus+' 的证据或修法…':'询问复测结果或提出修改意见…'} value={text} onChange={e=>setText(e.target.value)}
          onKeyDown={e=>{if((e.ctrlKey||e.metaKey)&&e.key==='Enter'&&text.trim()&&!busy){e.preventDefault();submit()}}}/>
        {!local&&!!reviewers.length&&<div className="ls-line">
          <label className="ls-provider"><Cpu size={13}/>{target?.name??'选择模型'}<ChevronDown size={12}/>
            <select aria-label="会审模型" disabled={!!busy} value={target?.id??''} onChange={e=>setEngine(e.target.value as Planner)}>
              {!target&&<option value="" disabled>上次的模型不可用</option>}
              {reviewers.map(p=><option key={p.id} value={p.id}>{p.name} · {p.model}</option>)}
            </select>
          </label><small>{target?.model}</small>
        </div>}
        <div className="ls-line"><small>{local?'本机试算 · 规整 '+focus+' 板边':canConsult?'发送会审文字与相关复测摘要':reviewers.length?'请选择会审模型':'本机可试算方正板边'}</small><button title={local?'试算方正板边':'咨询审查员'} className="ls-send ls-push" disabled={!text.trim()||(!local&&(!roles.length||!canConsult))||!!busy} onClick={submit}>
          {busy==='ask'||busy==='slab'?<LoaderCircle className="ls-spin"/>:<ArrowUp/>}</button></div>
      </div>}
      {controls.active?.startsWith('slab-')&&controls.stageSlab&&focus&&
        r.slabTrials?.some(t=>t.key===focus&&t.status==='ready')&&!r.inspections?.[focus]&&!controls.pending.includes(focus)?
        <button className="ls-btn primary full" onClick={()=>controls.stageSlab?.(focus)}>将板边规整加入审查清单<ArrowRight/></button>:
      running ? <div className="ls-line">
        {r.status!=='queued'&&<button className="ls-btn" onClick={()=>operate(r.pauseRequested||r.status==='paused'?'resume':'pause')}>{r.status==='paused'?<Play/>:<Pause/>}{r.status==='paused'?'继续':r.pauseRequested?'撤销暂停':'步骤后暂停'}</button>}
        <button className="ls-btn danger ls-push" onClick={()=>operate('cancel')}><Square/>取消任务</button>
      </div>:r.draftHash?<button className="ls-btn primary full" onClick={review}>{r.status==='review'?'审查草稿':'查看审查记录'}<ArrowRight/></button>:
        <button className="ls-btn full" onClick={copy}><RotateCcw/>调整参数重试</button>}
    </div>
  </section>
}
