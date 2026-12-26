import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AlertCircle, ArrowLeft, ArrowRight, CheckCircle2, CircleDot, CloudUpload, Copy, Download, FolderOpen, GitBranch, Layers, ListChecks, Play, ScanLine, Workflow } from 'lucide-react'
import { refreshRibbon } from '@lapin/platform/ribbonTick'
import { workflowView, useAstraDock, AgentContext, pages, scanPage, showAstra, showCodex, showScan, useAgentCommand, type AgentCommand, type ScanPage as Page } from '../agentState'
import { liveScanEnv } from '../assistantEnv'
import { watchSelectionTools } from '../agentSelection'
import { currentDirectCopy, currentWorkCopy, openWorkCopy, saveWorkCopy } from '../workCopy'
import { useUi, notify, notifyProblem } from '@lapin/app/store'
import { useSession } from '@lapin/engine/session'
import type { Box, Change, Graph, Planner, Project, StudioState } from './types'
import { Modal, Status } from './common'
import { api, count, useStudio } from './runtime'
import { CodexPanel } from './CodexPanel'
import { Sidebar, Templates, Projects, Versions } from './Workspace'
import { Direct, draftKind, draftNumber } from './Direct'
import { AstraPanel, ModelBar } from './AstraWorkspace'
import { summaryOf, sourcesOf } from './scanSources'
import { CloudTree } from './CloudTree'
import { SurveyCloud } from './DirectCloud'
import { endPair } from './revisionView'
import { Downloads, Pending, RunPanel } from './Production'
import type { Proposal } from './Production'
import type { Refine } from './Handoff'
import { isPilot, pilotNames, type PilotMode } from './autonomy'
import type { OptionControls } from './Alternatives'
import { ReviewList, ReviewPanel } from './Review'
import Viewer from './viewer/Viewer'
import Flow from './flow/Flow'
import Team from './team/Team'
import { makeGraph } from './flow/defaults'
import { withSlabHistory } from './slabHistory'
import './studio.css'
import './handoff.css'

const emptyBox:Box=[0,0,0,1,1,1]
export default function Controller({children}:{children:ReactNode}) {
  // Subscribe after module initialization. The ribbon also loads through the scan store.
  useEffect(watchSelectionTools,[])
  const {state,offline,refresh}=useStudio()
  const [importInto,setImport]=useState<{id:string;manage?:boolean}>()
  const openProjects=(id?:string,manage=false)=>setImport(id===undefined?undefined:{id,manage})
  const [project,setProject]=useState(()=>new URLSearchParams(location.search).get('project')||localStorage.getItem('lapin.studio.project')||'')
  const [target,setTarget]=useState(()=>new URLSearchParams(location.search).get('run')||'')
  if(!state) return offline?<><div className="notice" role="alert">点云服务未连接 <button className="btn" onClick={refresh}>重新连接</button></div>{children}</>:<div className="notice" role="status">正在载入本机项目…</div>
  const source=state.runs.find(r=>r.id===target)?.project||project
  const p=state.projects.find(p=>p.id===source)??state.projects.find(p=>p.available)??state.projects[0]
  function choose(id:string,run='') {setProject(id);setTarget(run);localStorage.setItem('lapin.studio.project',id)}
  return <><Desk key={p?.id||'start'} openProjects={openProjects} p={p} state={state} offline={offline} refresh={refresh} initial={target}
    choose={choose}>
    {children}
  </Desk>
    {importInto!==undefined&&<div data-no-i18n className="ls-dialog-host">
      <Projects state={state} initial={importInto.id} manage={importInto.manage?importInto.id:undefined} refresh={refresh} close={()=>openProjects(undefined)} select={(id,imported)=>{
        openProjects(undefined)
        if(id!==p?.id) choose(id)
        const sameCopy=currentDirectCopy(useSession.getState().doc?.path??'')?.project===id
        if(!imported||id!==p?.id||(!useAstraDock.getState().directTask&&!sameCopy)) showScan('task')
        if(imported) useAstraDock.setState({history:false})
      }}/>
    </div>}
  </>
}

type Revisions=Record<string,Change>
type LocalDraft={prompt:string;box?:Box;graph:Graph;proposal?:Proposal;working:boolean}
const storage=(key:string)=>'lapin.studio.'+key
function read<T>(key:string,fallback:T):T {
  try { return JSON.parse(sessionStorage.getItem(storage(key))??'null')??fallback } catch { return fallback }
}
function save(key:string,item:unknown) {
  try {sessionStorage.setItem(storage(key),JSON.stringify(item))} catch { /* private browsing */ }
}
function combine(base:Revisions,edits:Revisions) {
  const next={...base}
  for(const [key,change] of Object.entries(edits)) next[key]={...next[key],...change}
  return next
}

function Desk({p,state,offline,refresh,choose,children,initial,openProjects}:{
  openProjects:(project:string,manage?:boolean)=>void
  p?:Project;state:StudioState;offline:boolean;refresh:()=>Promise<void>;choose:(id:string,run?:string)=>void
  children:ReactNode;initial:string
}) {
  const latest=p?.direct?.[0]
  const linked=p?.direct?.find(d=>d.id===initial)
  // Only a link to a specific historical job can restore its workflow.
  const first=initial&&initial!=='new'&&!linked?state.runs.find(r=>r.project===p?.id&&r.id===initial):undefined
  const [directId,setDirectId]=useState(initial==='new'?'':linked?.id??latest?.id??'')
  const [id,setId]=useState(first?.id||'')
  const r=useMemo(()=>withSlabHistory(state.runs.find(r=>r.project===p?.id&&r.id===id),state.runs),[state.runs,p?.id,id])
  const view=useUi(s=>s.view)
  const native=useUi(s=>s.selection)
  const dirty=useSession(s=>s.doc?.dirty)
  const filename=useSession(s=>s.doc?.path?.split(/[\\/]/).at(-1))
  const [snapshotName,setSnapshotName]=useState('')
  const [snapshotPath,setSnapshotPath]=useState('')
  const [aligned,setAligned]=useState(false)
  const [attachError,setAttachError]=useState('')
  const work=useSession(s=>s.doc?.path?currentWorkCopy():undefined)
  const current=state.runs.find(run=>run.id===work)
  const page=scanPage(view)
  const path=useSession(s=>s.doc?.path)
  const attached=path&&!page?currentDirectCopy(path):undefined
  const source=attached&&state.projects.find(x=>x.id===attached.project)
  const model=source?.direct?.find(x=>x.id===attached?.id&&x.status==='ready')
  const [commission,setCommission]=useState('')
  const [notes,setNotes]=useState<Record<string,string>>({})
  const tasks=useAstraDock(s=>s.tasks)
  const directView=!!tasks&&view==='3d'&&!r
  const workflow=workflowView(view)||(!page&&!!current&&!directView)
  // Legacy links also name workflow jobs. Only those jobs need their ROI
  // editor, progress meshes and workflow-specific preview controls.
  useEffect(()=>{
    if(tasks&&view==='3d'&&r)showScan('task',true)
  },[tasks,view,r])
  useEffect(()=>{
    useAstraDock.setState({directTask:directView})
    refreshRibbon()
    return ()=>{useAstraDock.setState({directTask:false});refreshRibbon()}
  },[directView,workflow])
  const draft=directView?p?.direct?.find(d=>d.id===directId):undefined
  const [modal,setModal]=useState('')
  const [busy,setBusy]=useState('')
  const [planning,setPlanning]=useState<AbortController>()
  useEffect(()=>()=>planning?.abort(),[planning])
  const lock=useRef(false)
  const [selected,setSelected]=useState<string|undefined>(()=>first?.elements.find(e=>e.key===new URLSearchParams(location.search).get('element'))?.key)
  const [compareRun,setCompareRun]=useState('')
  const [follow,setFollow]=useState(false)
  const baseline=!!r?.audit?.original && compareRun===id
  const alternative=r?.audit?.discoveries?.find(d=>compareRun===id+'/'+d.key&&!!d.hash)
  const slab=r?.slabTrials?.find(t=>t.hash&&compareRun===id+'/slab-'+t.key)
  const columns=!!r?.audit?.columnTrial?.hash&&compareRun===id+'/columns'
  const [focus,setFocus]=useState<{key:string;seq:number}|undefined>(()=>selected?{key:selected,seq:1}:undefined)
  const pendingKey='planning.'+p?.id
  useEffect(()=>{
    // The native command handler lives on window. Canvas undo, Delete and
    // single-letter tools must never fall through to an inactive document.
    const stop=(event:KeyboardEvent)=>{
      const target=event.target as HTMLElement|null
      const field=target?.closest('input,textarea,[contenteditable],select')
      const own=target?.closest('.ls-host,.ls-dialog-host,[data-scan-view]')
      if(!own&&(!page||field||target?.closest('[role=dialog],.dialog,.menu,.panel')))return
      if(!field && (event.ctrlKey||event.metaKey) && ['s','o','n','k','b'].includes(event.key.toLowerCase()))return
      if(event.key!=='F1')event.stopPropagation()
    }
    document.addEventListener('keydown',stop)
    return ()=>document.removeEventListener('keydown',stop)
  },[page])
  const blank=():LocalDraft=>({prompt:'',graph:makeGraph(state.agents),working:false})
  const [plan,setPlan]=useState<LocalDraft>(()=>read(pendingKey,blank()))
  const [chosen,setChosen]=useState<Planner|null>(()=>localStorage.getItem(storage('planner')) as Planner|null)
  const provider=chosen??state.providers[0].id
  const [revisions,setRevisions]=useState<Record<string,Revisions>>(()=>read('edits.'+p?.id,{}))
  const changes=useMemo(()=>revisions[id]||{},[id,revisions])
  const setChanges=(c:Revisions)=>setRevisions(prev=>({...prev,[id]:c}))
  const box=r?.box??plan.box??p?.scan?.box??emptyBox
  const graph=r?.graph??plan.graph
  const ready=!!r?.draftHash
  const live=!!r?.audit?.original&&!ready&&(r.status==='running'||r.status==='paused')
  const liveTrial=live?r?.audit?.trials.at(-1):undefined
  const liveKey=liveTrial?.status==='running'?Object.keys(liveTrial.proposals[0]?.edits??{})[0]:undefined
  const tracking=live&&follow&&liveKey&&liveTrial?{key:liveKey,seq:liveTrial.number}:undefined
  const issues=useMemo(()=>r?.elements.filter(e=>e.issues.length&&!r.inspections?.[e.key]).map(e=>e.key)??[],[r?.elements,r?.inspections])
  const excluded=useMemo(()=>r?.elements.filter(e=>changes[e.key]?.omit||e.hostKey&&changes[e.hostKey]?.omit).map(e=>e.key)??[],[r?.elements,changes])
  const active=r?.graph.nodes.find(n=>r.steps[n.id].state==='running')
  const base=p?.versions.at(-1)?.number||0
  const canRevise=r?.status==='review'&&!r.manual&&r.base===base

  function tell(text:string,warning=false) {if(warning)notifyProblem(text);else notify(text)}
  useEffect(()=>{save(pendingKey,plan)},[plan,pendingKey])
  useEffect(()=>{save('edits.'+p?.id,revisions)},[revisions,p?.id])
  useEffect(()=>{
    const search=new URLSearchParams(location.search)
    if(p?.id) search.set('project',p.id)
    if(directView){
      search.set('run',directId||'new')
    }else if(attached&&model){
      search.set('project',attached.project)
      search.set('run',model.id)
    }else if(id||page) search.set('run',id||'new');else search.delete('run')
    if(page||model||directView) search.set('view',page??'task');else search.delete('view')
    if(page==='task'&&!id)search.set('workflow','1');else search.delete('workflow')
    if(selected&&page)search.set('element',selected);else search.delete('element')
    history.replaceState(null,'',location.pathname+(search.size?'?'+search:'')+location.hash)
  },[id,page,p?.id,selected,directView,directId,attached?.project,model?.id])
  useEffect(()=>{
    if (!p) return
    for (const s of sourcesOf(p)) if(s.available&&!s.scan&&!s.error&&s.progress==null)
      void api('index',{project:p.id,source:s.id}).catch(e=>tell(e.message,true))
  },[p])
  useEffect(()=>{
    if(page||!native||!current||current.id!==id)return
    const key=current.elements.find(e=>e.modelId===native)?.key
    if(key&&selected!==key)pick(key)
  },[native,page,id,current,selected])
  async function act(name:string,fn:()=>Promise<void>) {
    if(lock.current){tell('当前操作尚在进行中。');return}
    lock.current=true;setBusy(name);notify(null)
    try {await fn()} catch(e) {tell(e instanceof Error?e.message:String(e),true)}
    finally {lock.current=false;setBusy('')}
  }

  function move(tab:Page) {
    if(tab==='task')endPair()
    showScan(tab,tab==='task'&&(workflow||!!r))
  }
  function showDirect(key:string){
    if(lock.current)return
    setDirectId(key);setId('');setSelected(undefined);setFocus(undefined)
    setCompareRun('');setFollow(false);endPair()
    showScan('task')
  }
  function pick(key?:string) {
    setSelected(key)
    if(key)setFocus(prev=>({key,seq:(prev?.seq||0)+1}))
    else setFocus(undefined)
  }
  function switchTo(target:string,tab:Page) {
    setSelected(undefined);setFocus(undefined);setCompareRun('');setFollow(false);setId(target)
    showScan(tab,tab==='task'&&!!target)
  }
  function open(target='',tab:Page='task',copy?:LocalDraft) {
    if(lock.current){tell('请等待当前操作完成。');return}
    if(copy)setPlan(copy)
    if(!target&&tab==='task'&&!copy)showDirect('')
    else if(!target&&tab==='task'){setId('');showScan('task',true)}
    else if(id!==target) switchTo(target,tab)
    else move(tab)
    setModal('')
  }
  function duplicate(tab:Page) {
    if(!r)return
    open('',tab,{graph:structuredClone(r.graph),box:r.box,prompt:r.prompt,working:true})
  }
  async function created(result:Promise<{id:string}>) {
    const res=await result
    await refresh()
    switchTo(res.id,'task')
  }
  const pilotMode=(plan.proposal?.graph??graph).nodes.find(n=>n.type==='check')?.params.autonomy
  async function run(proposal?:Proposal,consent?:PilotMode) {
    if(!p?.scan)return
    const mode=(proposal?.graph??graph).nodes.find(n=>n.type==='check')?.params.autonomy
    const allowEvidence=isPilot(mode)&&mode===consent
    if(isPilot(mode)&&!allowEvidence){
      setModal('pilot')
      return
    }
    const custom=proposal?plan.prompt.trim():'按当前工作流的参数执行，完成后提交独立草稿。'
    await created(api('run',{project:p.id,graph,box,prompt:custom,allowEvidence,
      title:p.name+' · 工作流建模',...proposal}))
    setPlan(blank())
  }
  function generate(execute:boolean) {
    void act('plan',async()=>{
      const request=provider==='codex'?new AbortController():undefined
      setPlanning(request)
      let proposal:Proposal
      try {
        proposal=await api<Proposal>('plan',{provider,prompt:plan.prompt,graph,allowRemote:true},request?.signal)
      } catch(error) {
        if(request?.signal.aborted)return
        throw error
      } finally {setPlanning(undefined)}
      if(request?.signal.aborted)return
      const check=proposal.graph.nodes.find(n=>n.type==='check')!
      const settings=graph.nodes.find(n=>n.type==='check')!.params
      check.params.autonomy=settings.autonomy??'local'
      check.params.maxTrials=settings.maxTrials??8
      setPlan({...plan,proposal,graph:proposal.graph,working:true})
      if(execute) await run(proposal)
      else {move('flow');tell('计划已生成。可调整节点和参数，再运行工作流。')}
    })
  }
  const controls:OptionControls={busy,pick,active:slab?'slab-'+slab.key:columns?'columns':alternative?.key,pending:Object.keys(changes),
    previewSlab:canRevise||r?.slabTrials?.length?key=>{
      if(!r)return
      const existing=r.slabTrials?.find(t=>t.key===key)
      if(existing?.hash){setCompareRun(id+'/slab-'+key);pick(key);return}
      if(!canRevise||r.inspections?.[key]){tell('请先选择可修订的楼板。');return}
      void act('slab',async()=>{
        const trial=await api<import('./types').OutlineTrial>('slab-trial',{id,hash:r.draftHash,key})
        await refresh()
        if(trial.hash)setCompareRun(id+'/slab-'+key)
        pick(key)
        if(trial.status==='blocked'&&!trial.after.length)tell('本次板边试算未通过，请查看检查结果。')
      })
    }:undefined,
    stageSlab:canRevise?key=>{
      const trial=r?.slabTrials?.find(t=>t.key===key&&t.baseHash===r.draftHash)
      if(!trial||trial.status!=='ready'||changes[key]||r?.inspections?.[key])return
      setCompareRun('')
      stage({[key]:{regularize:true,comment:'按主方向规整板边，保留凹口。轮廓 '+trial.before.length+' → '+trial.after.length+' 边。'}})
    }:undefined,
    showColumns:()=>{
      const key=r?.audit?.columns?.find(c=>r.audit?.columnTrial?.keys.includes(c.key))?.opening
      setCompareRun(id+'/columns')
      pick(key)
    },
    stageColumns:canRevise?()=>{
      const trial=r?.audit?.columnTrial
      if(!r||trial?.status!=='verified'||trial.baseHash!==r.draftHash)return
      const edit:Revisions={}
      for(const k of trial.keys){
        const c=r.audit?.columns?.find(v=>v.key===k)
        if(!c||[k,c.opening,c.wall].some(key=>key&&(r.inspections?.[key]||changes[key]||r.changes[key]))){
          tell('关联构件已有人工处理。请逐项核对。');return
        }
        edit[k]={omit:true,comment:'核对门垛去重建议。'+c.assembly+' / '+c.samples+' 个近柱样点与 '+c.opening+'、'+c.wall+' 及端部楼板重合。'}
      }
      setCompareRun('')
      stage(edit)
    }:undefined,
    show:d=>{
      setCompareRun(d?id+'/'+d.key:'')
      if(d&&selected!==d.hostKey)pick(d.hostKey)
    },
    adopt:canRevise?d=>{
      if(!r)return
      if(Object.keys(changes).length||current?.id===r.id&&dirty){
        tell('请先提交现有意见，或保存并复测工作副本。')
        return
      }
      void act('adopt',()=>created(api('adopt-opening',{id,hash:r.draftHash,proposalHash:d.hash,key:d.key,
        confirm:true,acceptConflict:d.status==='conflict'})))
    }:undefined}
  const refine:Refine=(mode,limit,keys)=>{
    if(!r)return
    if(Object.keys(changes).length){tell('当前有尚未提交的审查意见。请先提交修订，或清除这些意见。');return}
    if(current?.id===r.id&&dirty){tell('当前工作副本有未保存修改。请先保存并复测。');return}
    void act('refine',()=>created(api('refine',{id,hash:r.draftHash,mode,limit,keys,allowEvidence:isPilot(mode)})))
  }
  function decide(op:string,note='',ack=false) {
    if(!r)return
    if((op==='approve'||op==='revise')&&(baseline||alternative||columns||slab)){tell('请先切回保留稿再审查。');return}
    void act(op,async()=>{
      if(op==='revise'){
        const revision=structuredClone(graph)
        const settings=revision.nodes.find(n=>n.type==='check')!.params
        if(isPilot(settings.autonomy))settings.autonomy='local'
        await created(api('run',{project:r.project,box,graph:revision,parent:r.id,
          prompt:note||'按构件审查意见修订后重新复测',title:'修订 · '+r.title.slice(0,60),
          planner:'审查修订',note:note||'继承原任务的建模参数，应用逐项修订并重新校验。',
          changes:combine(r.changes,changes)}))
        setChanges({})
      } else {
        await api('action',{id,op,note,hash:r.draftHash,acceptWarnings:ack})
        await refresh()
        if(op==='approve') {tell('已合入正式模型 v'+(r.base+1));move('versions')}
        if(op==='reject') {tell('已退回草稿，保留审查记录。');move('task')}
      }
    })
  }
  function inspect(key:string,confirm:boolean,note:string) {
    if(!r)return
    void act('inspect',async()=>{
      await api('inspect',{id,hash:r.draftHash,key,confirm,note})
      await refresh()
      tell(key+(confirm?' 已核对，记录已保存。':' 已撤销核对。'))
    })
  }
  async function ask(prompt:string,roles:string[],target:StudioState['providers'][number]) {
    const failed:import('./discussion').ReviewFailure[]=[]
    if(!r)return failed
    await act('ask',async()=>{
      // Older OpenCode-only installations expect the original request format.
      const destination=target.id==='opencode'&&!state.providers.some(p=>p.id==='codex')
        ?{}:{provider:target.id,model:target.model}
      const results=await Promise.allSettled(roles.map(agent=>api('ask',{id,hash:r.draftHash,prompt,agent,...destination,
        selected:selected?[selected]:[],allowRemote:true})))
      await refresh()
      results.forEach((s,i)=>{
        if(s.status==='rejected')failed.push({agent:roles[i],error:String(s.reason?.message||s.reason),prompt,key:selected})
      })
    })
    return failed
  }
  function stage(edits:Revisions) {
    if(!canRevise)return
    // Uncommitted edits take precedence over model suggestions.
    const keep=Object.keys(edits).filter(k=>changes[k] && Object.keys(edits[k]).some(f=>f in changes[k]))
    const merged=combine(edits,changes)
    setChanges(merged)
    move('review')
    pick(Object.keys(edits)[0])
    tell(keep.length?'已保留 '+keep.join('、')+' 的已有修改。请核对审查清单。':'提案已放入审查清单。核对后可生成修订草稿。')
  }

  function prepareExisting() {
    if(!p?.scan||!p.available){tell('请先在点云项目中选择与当前工程关联的点云。');sources();return}
    if(work){tell('当前工程是任务工作副本。请使用「保存并复测」。');return}
    if(!filename||dirty){tell('请先打开并保存关联同一份点云的 .lapin 工程。');return}
    if(path&&currentDirectCopy(path)){tell('当前文件已经是工作副本。在模型视图中打开 Astra 即可继续修订。');return}
    setAligned(false);setAttachError('');setSnapshotPath(path??'')
    setSnapshotName(filename)
    setModal('existing')
  }
  function reviewSaved() {
    if(!p||!snapshotName||path!==snapshotPath||dirty||p.versions.length)return
    void act('existing',async()=>{
      await created(api('saved-project',{project:p.id,file:snapshotName}))
      setModal('')
    })
  }
  function recheck() {
    if(!current){tell('请先打开一份任务工作副本。');return}
    void act('recheck',async()=>{
      await saveWorkCopy(current.id)
      const res=await api<{id:string}>('recheck',{id:current.id})
      await refresh()
      if(p?.id===current.project) switchTo(res.id,'task')
      else {choose(current.project,res.id);move('task')}
    })
  }
  const sources=()=>openProjects('')
  const downloads=()=>ready?setModal('downloads'):tell('任务完成后可以导出草稿。')
  const toTask=()=>move('task')
  const toFlow=()=>move('flow')
  const goReview=()=>move('review')
  const goEditor=()=>openEditor()
  const openEditor=(draft?:string,modelId?:string,project=p)=>{
    if(!draft&&!r?.draftHash){tell('请先选择一份建模草稿。');return}
    void act('edit',()=>loadEditor(draft,modelId,project))
  }
  async function loadEditor(draft?:string,modelId?:string,project=p){
      if(draft&&project){
        await openWorkCopy(draft,modelId,project.id)
        if(p?.id===project.id){setId('');setDirectId(draft)}
        showAstra()
      }
      else await openWorkCopy(id,r?.elements.find(e=>e.key===selected)?.modelId)
      // The task list stays in the native docks. Only legacy graph jobs
      // have a dedicated mesh preview, workflow and element review tab.
      useUi.setState(s=>({tab:'scanAgent',viewTabs:draft?s.viewTabs.filter(t=>!workflowView(t.view)):[...s.viewTabs,...(['task','flow','review'] as const)
        .filter(t=>!s.viewTabs.some(v=>v.view===pages[t]))
        .map(t=>({view:pages[t],storeyId:null,drawingViewId:null,sheetId:null,scheduleId:null,planViewId:null,view3dId:null}))]}))
      if(!draft)tell('正在编辑工作副本。完成后使用「保存并复测」提交新草稿。')
  }
  function attach(){
    if(!p||!aligned||!snapshotName||dirty||path!==snapshotPath)return
    void act('attach',async()=>{
      setAttachError('')
      try {
        const result=await api<{id:string}>('direct/attach',{project:p.id,file:snapshotName,confirm:true})
        await refresh()
        setDirectId(result.id);setId('');setModal('')
        const doc=useSession.getState().doc
        if(doc?.path!==snapshotPath||doc.dirty){tell('副本已建立，当前文档有变化，请从任务记录打开。');return}
        await loadEditor(result.id,undefined,p)
      } catch(e){
        const reason=e instanceof Error?e.message:'无法接入已有工程。'
        setAttachError(reason);tell(reason,true)
      }
    })
  }
  const direct=()=>{
    if(!p?.available||!p.scan){sources();return}
    void act('run',()=>run(plan.proposal))
  }
  const last=state.runs.find(run=>run.project===p?.id&&run.draftHash)
  const status=!p?'请导入点云项目':!p.available?'源文件不可用':p.scan?'点云已索引':p.error?'索引失败':'正在读取点云'
  const received=useAgentCommand(s=>s.n)
  function fromModel(mode:'selection'|'section') {
    if(!current || !p?.scan || current.project!==p.id) {
      tell('请先在当前点云项目中打开一份工作副本，确保坐标和数据源一致。')
      return
    }
    const live=liveScanEnv(0)
    const bounds=mode==='section'?live.sectionBox():live.selectionBox()
    if(!bounds||bounds.length!==6||!bounds.every(Number.isFinite)){
      tell(mode==='section'?'请先在三维视图中启用剖切框。':'请先在工作副本中选择可见构件。')
      return
    }
    // Preserve the native section box. A selection needs measured context
    // around its faces, especially a planar wall or an unfilled opening.
    const scope=bounds.map((v,i)=>Number((v+(mode==='section'?0:(i<3?-1:1)*(i%3===2 ? .15 : .35))).toFixed(5))) as Box
    open('','task',{...blank(),box:scope,working:true,graph:structuredClone(current.graph)})
    tell(mode==='section'?'已读取三维剖切框的世界坐标范围。':'已使用所选构件范围，水平外扩 350 mm，竖向外扩 150 mm。')
  }
  function respond(command:AgentCommand) {
    if(command==='task'&&!workflow&&!model){showDirect(directId);return}
    if(command==='task'&&model&&source){
      if(source.id!==p?.id)choose(source.id,model.id)
      showDirect(model.id)
      return
    }
    if(command in pages){
      if((command==='versions'||command==='task')&&source&&model&&p?.id!==source.id)choose(source.id,model.id)
      move(command as Page);return
    }
    switch(command) {
      case 'new':open();break
      case 'sources':sources();break
      case 'existing':prepareExisting();break
      case 'commission':
        if(!p?.scan||!p.available||!(/\.laz$/i.test(p.file))){
          tell('请选择一份已索引的 LAZ 点云。');sources();break
        }
        showDirect('');break
      case 'templates':setModal('templates');break
      case 'copy':if(r)duplicate('flow');else tell('请先选择已提交的任务。');break
      case 'run':if(r)tell('已提交的流程保留原始记录。请点击「复制任务」调整后再运行。')
        else if(!workflow)tell('请在右侧 Astra 确认本次委托。')
        else if(p?.scan)direct();else sources()
        break
      case 'selection':case 'section':fromModel(command);break
      case 'edit':if(draft?.status==='ready')openEditor(draft.id);else goEditor();break
      case 'recheck':recheck();break
      case 'export':downloads();break
      case 'inspect': {
        if(page&&selected){goReview();pick(selected);break}
        const key=current?.elements.find(e=>e.modelId===native)?.key
        if(!current||!key){tell('请在工作副本里选择一个已复测的构件。');break}
        if(current.project!==p?.id)choose(current.project,current.id)
        setId(current.id);goReview();pick(key);break
      }
    }
  }
  const commandHandler=useRef(respond)
  commandHandler.current=respond
  useEffect(()=>{
    const command=useAgentCommand.getState().command
    if(!command)return
    useAgentCommand.setState({command:undefined})
    commandHandler.current(command)
  },[received])

  const unavailable=!p||!p.available||!p.scan||p.error?<div className="ls-empty">
            {!p?<><CloudUpload/><h2>导入点云，开始建模</h2><p>选择一份或多份本机点云，也可直接拖入项目窗口。</p>
              <button className="ls-btn primary" onClick={sources}><FolderOpen/>点云项目</button></>:
            !p.available||p.error?<><AlertCircle/><h3>{p.name}</h3><p>{p.error||'项目源文件已移动。'}</p>
              <div className="ls-line"><button className="ls-btn" onClick={sources}>点云项目</button>{p.available&&<button className="ls-btn" onClick={()=>void act('index',()=>api('index',{project:p.id}))}>重新索引</button>}</div></>:
            <><ScanLine className="ls-accent"/><h3>{p.name}</h3><p>{p.message||'准备创建空间索引…'}</p>
              <progress value={p.progress||0} max={1}/><code>{Math.round((p.progress||0)*100)} %</code></>}
          </div>:
null
  function bar(view:Page) {
    return <div className="ls-toolbar">
      {view==='flow'?<Workflow/>:view==='review'?<ListChecks/>:<ScanLine/>}
      <b className="ls-ell" title={r?.title??draft?.goal}>{r?.title||(draft&&p?draftNumber(p,draft.id)+' · '+draftKind(draft):view==='flow'?'编辑工作流':'新建任务')}</b>
      {r?<Status status={r.status}/>:plan.working&&<span className="ls-subtle">{plan.proposal?'已规划':'编辑中'}</span>}
      {r?.parent&&<button title="查看上一份草稿" className="ls-inline ls-parent" onClick={()=>open(r.parent,view)}><GitBranch size={14}/>原稿</button>}
      <span className="ls-push"/>
      {view==='task'&&live&&<button className={'ls-btn '+(follow?'ls-accent':'')} aria-pressed={follow}
        title="试修时定位对应构件，画面只显示已验收的模型" onClick={()=>setFollow(!follow)}>
        <ScanLine/>{follow?'停止跟随':'跟随 Agent'}</button>}
      {view!=='flow'&&ready&&!!r?.audit?.retained&&<div className="ls-diffToggle" role="group" aria-label="试修前后对照">
        <button aria-pressed={baseline} onClick={()=>setCompareRun(id)} title="查看初检模型">初检</button>
        <button aria-pressed={!baseline&&!alternative&&!columns&&!slab} onClick={()=>setCompareRun('')} title="查看通过验收的模型">保留稿</button>
      </div>}
      {view==='flow'?<>
        <button className="ls-btn flat" onClick={()=>setModal('templates')}><Layers/>模板</button>
        {r?<button className="ls-btn" onClick={()=>duplicate('flow')}><Copy/>复制并编辑</button>:
          <button disabled={!!busy||!p?.available} className="ls-btn primary" onClick={direct}><Play/>运行工作流</button>}
      </>:ready?<><button className="ls-btn flat" onClick={downloads}><Download/>导出</button>
        {view==='review'?<button className="ls-btn" disabled={!!busy} onClick={()=>goEditor()}>编辑副本<ArrowRight/></button>:
          <button className="ls-btn" onClick={goReview}>{selected?'审查 '+selected:'检查模型'}<ArrowRight/></button>}</>:
          !r&&<button className="ls-btn" disabled={!!busy||!p?.available} onClick={direct}><Play/>运行{plan.working?'当前':'默认'}流程</button>}
    </div>
  }
  function scene(reviewing:boolean) {
    if(unavailable||!p?.scan)return unavailable
    if(reviewing&&!ready) return <div className="ls-empty"><Layers/><h3>选择一份模型草稿</h3>
      <p>建模任务完成后可在此核对点云证据并审查构件。</p>
      <div className="ls-line"><button className="ls-btn" onClick={toTask}><ArrowLeft/>返回任务</button>
        {last&&<button className="ls-btn primary" onClick={()=>open(last.id,'review')}>最近的草稿<ArrowRight/></button>}</div>
    </div>
    return <>{bar(reviewing?'review':'task')}<div className="ls-stage">
    <Viewer cloudUrl={'/api/projects/'+p.id+'/cloud.bin'}
      regionUrl={r?.samples?'/api/runs/'+id+'/region.bin':undefined}
      meshUrl={ready?'/api/runs/'+id+(baseline?'/baseline':slab?'/alternatives/slab-'+slab.key:columns?'/alternatives/columns':alternative?'/alternatives/'+alternative.key:'')+'/mesh.json':
        live?'/api/runs/'+id+'/progress/'+r!.audit!.retained+'/mesh.json':undefined}
      hasColor={p.scan.hasColor} bounds={p.scan.bounds} box={directView?p.scan.bounds:box}
      onBox={!r&&!directView&&!busy?newBox=>setPlan(prev=>({...prev,box:newBox})):undefined}
      selected={tracking?.key??selected} onSelect={key=>{if(live)setFollow(false);setSelected(alternative&&key===alternative.key?alternative.hostKey:key);setFocus(undefined)}} issues={baseline?r!.audit!.original!.elements.filter(e=>e.issues.length).map(e=>e.key):issues} excluded={baseline?[]:excluded}
      tolerance={Number(graph.nodes.find(n=>n.type==='check')?.params.tolerance??0.03)}
      focus={tracking??focus} initialMode={ready||live?'overlay':'cloud'} resetKey={p.id+'/'+id+'/'+(ready||live)}/>
      {live&&<div className="ls-liveModel" aria-live="polite"><CircleDot size={13}/>
        {r!.audit!.retained?'第 '+r!.audit!.retained+' 轮保留稿':'初检模型'}{liveKey?' · 正在试修 '+liveKey:''}</div>}
      {(baseline||alternative||columns||slab)&&<button className="ls-initialNotice" onClick={()=>setCompareRun('')}>
        {slab?slab.key+' 板边试算 · 未采纳':columns?'门垛去重试算 · 未采纳':alternative?'试建 '+alternative.key+' · 未采纳':'正在对照初检模型'} · 返回保留稿 <ArrowRight size={13}/></button>}

    </div></>
  }
  const reviewing=page==='review'&&ready
  const views={
    task:scene(false),review:scene(true),
    flow:<>{bar('flow')}<div className="ls-stage">
      <Flow key={id||'draft'} graph={graph} readOnly={!!r} steps={r?.steps||{}} agents={r?.agents||state.agents} active={active?.id}
        onChange={graph=>setPlan(prev=>({...prev,graph,working:true,proposal:prev.proposal?{
          ...prev.proposal,graph,note:'已人工调整工作流。按当前节点、连线和参数执行。'
        }:undefined}))}/>
    </div></>,
    team:<Team agents={state.agents} providers={state.providers} runs={state.runs}
          onSave={async agent=>{await api('agent',{agent,id:agent.id});await refresh()}}
          onRemove={async id=>{await api('agent',{id,remove:true});await refresh()}}/>,
    versions:<Versions p={p} state={state} open={id=>open(id,'review')}
      showDirect={showDirect}/>,
  }
  const browser=reviewing&&r?<ReviewList key={id} run={r} changes={changes} selected={selected} select={pick} downloads={downloads}/>:
    <Sidebar workflow={workflow} state={state} page={page??'task'} project={p} run={r} open={open} move={move} sources={sources}
      directId={directView?directId:model?.id} showDirect={showDirect}
      model={source?.id===p?.id?model:undefined} edit={key=>openEditor(key)}/>
  const right=directView&&unavailable?unavailable:!p?.scan?<div className="ls-empty"><CloudUpload/>选择点云开始建模
    <button className="ls-btn" onClick={sources}>点云项目</button></div>:
    reviewing&&r?<ReviewPanel key={id} {...{r,p,selected,changes,setChanges,busy,controls}} comparing={!!alternative||columns||baseline||!!slab} select={pick} edit={goEditor} submit={decide} ask={state.providers.some(x=>x.id==='codex')?showCodex:toTask} inspect={inspect} open={run=>open(run,'review')}/>:
    r&&workflow?<RunPanel key={id} {...{r,busy,ask,downloads,controls}} focus={selected} providers={state.providers}
      pick={pick} refine={canRevise?refine:undefined} stage={canRevise?stage:undefined} viewFlow={toFlow} operate={decide} review={goReview} copy={()=>duplicate('task')}/>:
      directView?<Direct key={p.id+'/'+directId} hasInputs={!!state.inputLibrary} p={p} current={source?.id===p.id?model?.id:undefined} refresh={refresh} goal={commission} setGoal={setCommission}
        selected={directId} select={setDirectId} enabled={!!state.directEnabled&&!offline} busy={!!busy} open={openEditor}/>:
      !workflow?<div className="ls-empty"><button className="ls-btn" onClick={()=>showDirect(directId)}>在三维中查看任务</button></div>:
      <Pending {...{p,box,graph,state,busy,provider}} proposal={plan.proposal} prompt={plan.prompt} working={plan.working}
        setPrompt={prompt=>setPlan(prev=>({...prev,prompt,proposal:undefined}))}
        setBox={box=>setPlan(prev=>({...prev,box}))} run={direct} plan={generate} edit={toFlow}
        cancelPlan={planning?()=>planning.abort():undefined}
        choose={v=>{setChosen(v);localStorage.setItem(storage('planner'),v)}}/>
  const summary=<button type="button" className="status-link ls-native-status" onClick={toTask} title={offline?'点云服务断开':p?.file||status}>
    {offline?<AlertCircle size={12}/>:dirty&&current?<CircleDot size={12}/>:<CheckCircle2 size={12}/>}
    {offline?'点云服务未连接':!page&&current?'工作副本'+(dirty?' · 未保存':''):r?.points?count(r.points)+' 点':status}
    {page&&p&&' · '+p.name}
    {page&&ready&&r&&' · '+r.elements.length+' 个草稿构件'}
    {page&&ready&&issues.length>0&&<span className="ls-warning"> · {issues.length} 个待核</span>}
    {!!Object.keys(changes).length&&' · '+Object.keys(changes).length+' 处审查意见'}
  </button>
  const showCopy=(target:string,modelId?:string)=>openEditor(target,modelId,source)
  const continueFrom=(target:string)=>void act('edit',async()=>{
    if(!source||!model)return
    await loadEditor(target,undefined,source)
    const file=useSession.getState().doc?.path
    if(file)setNotes(prev=>({...prev,[file]:prev[file]||model.goal}))
    notify('已切回来源副本。请重新选择相关对象，核对要求后再委托。')
  })
  const sameModel=source&&model&&path&&(!directView||source.id===p?.id)
  const displayed=sameModel?source:directView?p:undefined
  const taskBar=<div className="astra-bar" data-no-i18n>
    <button className="ls-survey-project" onClick={sources} title="切换点云项目"><FolderOpen size={15}/><span className="ls-ell">{p?.name??'选择点云'}</span></button>
    <span>{p?summaryOf(p):status}</span>
    {p&&<SurveyCloud project={p}/>}
  </div>
  const workspace=directView||sameModel?{
    bar:sameModel?<ModelBar key={path} p={source} draft={model}/>:taskBar,
    history:browser,
    panel:directView?<div className="ls-panel astra-tasks" data-native-tasks="">
      {sameModel&&<button className="astra-resume" onClick={showAstra}><ArrowLeft size={14}/>返回{draftNumber(source,model.id)} 审查</button>}
      {right}
    </div>:sameModel?<AstraPanel key={path} p={source} draft={model} open={showCopy} refresh={refresh} continueFrom={continueFrom}
      enabled={!!state.directEnabled&&!offline} goal={notes[path]??''}
      setGoal={value=>setNotes(s=>({...s,[path]:value}))}/>:right,
  }:undefined
  return <AgentContext.Provider value={{views,browser,right,direct:workspace,
    clouds:displayed&&<CloudTree key={displayed.id} project={displayed} manage={()=>openProjects(displayed.id,true)} append={()=>openProjects(displayed.id)}/>,status:page||current?summary:null,
    codex:<CodexPanel project={directView?p:source??p} page={workflow?page:undefined} run={workflow?r:undefined} selected={workflow?selected:undefined} box={(directView?p:source)?.scan?.bounds??box} comparing={!!compareRun}
      controls={controls} refresh={refresh} edit={goEditor} model={state.providers.find(x=>x.id==='codex')?.model}/>,
    workflow,revision:id+':'+received,canDiscuss:!!current||!!workspace}}>
    {children}
    <div data-no-i18n className="ls-dialog-host">
      {modal==='templates'&&<Templates state={state} close={()=>setModal('')} show={!!r}
        save={async name=>{await api('template',{name,graph});await refresh();tell('工作流已保存。')}}
        remove={async id=>{await api('template',{id,remove:true});await refresh()}}
        choose={key=>{const g=state.templates.find(t=>t.id===key)?.graph??makeGraph(state.agents)
          open('','flow',{graph:structuredClone(g),prompt:'',working:true,box})}}/>}
      {modal==='pilot'&&isPilot(pilotMode)&&<Modal title={'允许 '+pilotNames[pilotMode]+' 协作自查'} close={()=>setModal('')}>
        <div className="ls-stack"><p>将向 {pilotNames[pilotMode]} 发送构件代号、偏差、覆盖率、局部取证摘要和可选操作。原始点云、工程文件和文件名留在本机。</p>
          <p>模型可核对最多 24 个目标，参与最多 3 次试修。剩余检查或服务中断后由本机继续。任何草稿都需要人工审查后才能合入。</p>
          <div className="ls-line"><button className="ls-btn ls-push" onClick={()=>setModal('')}>取消</button>
            <button className="ls-btn primary" disabled={!!busy} onClick={()=>{setModal('');void act('run',()=>run(plan.proposal,pilotMode))}}>允许发送摘要并运行</button></div>
        </div>
      </Modal>}
      {modal==='existing'&&p&&<Modal title="接入当前工程" close={()=>{if(!busy)setModal('')}}>
        <div className="ls-stack">
          <div className="ls-summary"><b>{snapshotName}</b><p>{p.name} · {p.file}</p></div>
          {/\.laz$/i.test(p.file)?<>
            <p>从已保存的工程创建独立副本。在原生三维里叠加点云，选中构件后可委托 Astra 修订。接入只在本机进行，原文件保持不变。</p>
            <label className="ls-line"><input type="checkbox" checked={aligned} onChange={e=>setAligned(e.target.checked)}/>确认工程与点云使用相同原点、朝向与米制坐标</label>
            <button className="ls-btn primary full" disabled={!!busy||!aligned||dirty||path!==snapshotPath} onClick={attach}>
              {busy==='attach'?'正在重开验证…':'关联点云并打开副本'}<ArrowRight/></button>
          </>:<p>Astra 修订需要关联已索引的 LAZ 点云。{(workflow||r)&&'也可以在当前任务中复测已有工程。'}</p>}
          {(dirty||snapshotPath!==path)&&<p className="ls-warning">工程已改变，请保存后重新接入。</p>}
          {attachError&&<p role="alert">{attachError}</p>}
          <div className="ls-line">
            {(workflow||r)&&!p.versions.length&&<button className="ls-btn" disabled={!!busy||dirty||snapshotPath!==path} onClick={reviewSaved}>复制并复测</button>}
            <button className="ls-btn ls-push" disabled={!!busy} onClick={()=>setModal('')}>取消</button></div>
        </div>
      </Modal>}
      {modal==='downloads'&&r&&<Downloads r={r} close={()=>setModal('')}/>}
    </div>
  </AgentContext.Provider>
}
