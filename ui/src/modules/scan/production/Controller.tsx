import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AlertCircle, ArrowLeft, CloudUpload, FolderOpen, ScanLine } from 'lucide-react'
import { useCodexDock, useAstraDock, AgentContext, showAstra, showHistory, showScan, useAgentCommand, type AgentCommand } from '../agentState'
import { watchSelectionTools } from '../agentSelection'
import { useUi, notify, notifyProblem } from '@lapin/app/store'
import { usePanels } from '@lapin/app/panels'
import { useSession } from '@lapin/engine/session'
import type { Project, StudioState } from './types'
import { Modal } from './common'
import { api, useStudio } from './runtime'
import { CodexPanel } from './CodexPanel'
import { Projects } from './Workspace'
import { RevisionGraph } from './RevisionGraph'
import { AttachInputs } from './CommissionInputs'
import { Direct, draftNumber } from './Direct'
import { AstraPanel, ModelBar } from './AstraWorkspace'
import { summaryOf, sourcesOf } from './scanSources'
import { FieldReview } from './FieldReview'
import { inspectFloor, watchFloors } from './reviewFloors'
import { mountedProject, useProjectSession, type Visit } from './projectSession'
import { ScanExplorer } from './StationReview'
import { CloudTree } from './CloudTree'
import { SurveyCloud } from './DirectCloud'
import { endPair, usePair } from './revisionView'
import './studio.css'
import './taskHistory.css'

export default function Controller({children}:{children:ReactNode}) {
  // Subscribe after module initialization. The ribbon also loads through the scan store.
  useEffect(watchSelectionTools,[])
  useEffect(watchFloors,[])
  const {state,offline,refresh}=useStudio()
  const [importInto,setImport]=useState<{id:string;manage?:boolean}>()
  const openProjects=(id?:string,manage=false)=>setImport(id===undefined?undefined:{id,manage})
  const {project:p,target,visit,open,pending}=useProjectSession(state)
  if(!state) return offline?<><div className="notice" role="alert">点云服务未连接 <button className="btn" onClick={refresh}>重新连接</button></div>{children}</>:<div className="notice" role="status">正在载入本机项目…</div>
  return <><Desk visit={visit} switching={!!pending} key={p?.id||'start'} openProjects={openProjects} p={p} state={state} offline={offline} refresh={refresh} initial={target}>
    {children}
  </Desk>
    {pending&&<div role="status" className="notice">正在打开 {pending}…</div>}
    {importInto!==undefined&&<div data-no-i18n className="ls-dialog-host">
      <Projects state={state} initial={importInto.id} manage={importInto.manage?importInto.id:undefined} refresh={refresh} close={()=>openProjects(undefined)} select={(id,imported)=>{
        openProjects(undefined)
        open(id,imported)
      }}/>
    </div>}
  </>
}

function Desk({p,state,offline,refresh,children,initial,openProjects,visit,switching}:{
  visit:Visit;switching:boolean
  openProjects:(project:string,manage?:boolean)=>void
  p?:Project;state:StudioState;offline:boolean;refresh:()=>Promise<void>
  children:ReactNode;initial:string
}) {
  const path=useSession(s=>s.doc?.path)
  const mounted=mountedProject(state,path)
  const source=mounted?.project
  const model=mounted?.draft
  const [directId,setDirectId]=useState(()=>initial==='new'?'':p?.direct?.find(d=>d.id===initial)?.id??
    p?.direct?.find(d=>d.status==='ready')?.id??p?.direct?.[0]?.id??'')
  const tasks=useAstraDock(s=>s.tasks)
  const directView=useUi(s=>s.view==='3d')&&!!tasks
  const comparing=usePair(s=>!!s.pair)
  const review3d=useUi(s=>s.tab==='scanAgent'&&s.view==='3d'&&(!s.view3dId||s.view3dId==='3d'))
  const dirty=useSession(s=>s.doc?.dirty)
  const filename=useSession(s=>s.doc?.path?.split(/[\\/]/).at(-1))
  const [snapshotName,setSnapshotName]=useState('')
  const [snapshotPath,setSnapshotPath]=useState('')
  const [attachError,setAttachError]=useState('')
  const [commission,setCommission]=useState('')
  const [notes,setNotes]=useState<Record<string,string>>({})
  const [modal,setModal]=useState('')
  const [busy,setBusy]=useState('')
  const lock=useRef(false)
  const [browsing,browse]=useState(false)
  const sources=()=>{
    if(!p){openProjects('');return}
    if(!directView&&!model)showScan()
    usePanels.setState({browserOpen:true,overlay:null})
    browse(true)
  }
  const received=useAgentCommand(s=>s.n)
  const status=!p?'请导入点云项目':!p.available?'源文件不可用':p.scan?'点云已索引':p.error?'索引失败':'正在读取点云'
  function tell(text:string,warning=false){if(warning)notifyProblem(text);else notify(text)}
  useEffect(()=>{
    if(switching||(!directView&&!model))return
    const search=new URLSearchParams(location.search)
    search.delete('element')
    search.delete('workflow')
    search.set('view','task')
    const project=directView?p:source
    if(project)search.set('project',project.id)
    else search.delete('project')
    search.set('run',directView?directId||'new':model!.id)
    history.replaceState(null,'',location.pathname+'?'+search+location.hash)
  },[switching,directView,directId,p?.id,source?.id,model?.id])
  useEffect(()=>{
    if (!p) return
    for (const s of sourcesOf(p)) if(s.available&&!s.scan&&!s.error&&s.progress==null)
      void api('index',{project:p.id,source:s.id}).catch(e=>tell(e.message,true))
  },[p])
  async function act(name:string,fn:()=>Promise<void>) {
    if(lock.current){tell('当前操作尚在进行中。');return}
    lock.current=true;setBusy(name);notify(null)
    try {await fn()} catch(e) {tell(e instanceof Error?e.message:String(e),true)}
    finally {lock.current=false;setBusy('')}
  }

  function showDirect(key:string){
    if(lock.current)return
    setDirectId(key)
    endPair()
    showScan()
  }
  function prepareExisting() {
    if(!p?.scan||!p.available){tell('请先在点云项目中选择与当前工程关联的点云。');sources();return}
    if(!filename||dirty){tell('请先打开并保存关联同一份点云的 .lapin 工程。');return}
    if(mounted){tell('当前文件已经是工作副本。在模型视图中打开 Astra 即可继续修订。');return}
    setAttachError('');setSnapshotPath(path??'')
    setSnapshotName(filename)
    setModal('existing')
  }
  const openEditor=(draft:string,modelId?:string,project=p)=>void act('edit',()=>loadEditor(draft,modelId,project))
  async function loadEditor(draft:string,modelId?:string,project=p){
    if(!project)return
    const target=project.direct?.some(d=>d.id===draft&&d.status==='ready')?project:
      (await api<StudioState>('state')).projects.find(x=>x.id===project.id)
    if(!target)throw Error('未找到稿件所属项目。')
    await visit(target,draft,modelId)
    setDirectId(draft)
  }
  function attach(inputSet?:string){
    if(!p||!snapshotName||dirty||path!==snapshotPath)return
    void act('attach',async()=>{
      setAttachError('')
      try {
        const result=await api<{id:string}>('direct/attach',{project:p.id,file:snapshotName,confirm:true,inputSet})
        await refresh()
        setDirectId(result.id);setModal('')
        const doc=useSession.getState().doc
        if(doc?.path!==snapshotPath||doc.dirty){tell('副本已建立，当前文档有变化，请从版本图打开。');return}
        await loadEditor(result.id,undefined,p)
      } catch(e){
        const reason=e instanceof Error?e.message:'无法接入已有工程。'
        setAttachError(reason);tell(reason,true)
      }
    })
  }
  function respond(command:AgentCommand){
    switch(command){
      case 'task':showDirect(model?.id??directId);break
      case 'versions':if(!model&&!directView)showScan()
        showHistory();break
      case 'sources':sources();break
      case 'existing':prepareExisting();break
      case 'commission':
      case 'new':if(p)showDirect('');else sources()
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
  const right=unavailable??(p&&<Direct key={p.id+'/'+directId} hasInputs={!!state.inputLibrary} p={p}
    current={source?.id===p.id?model?.id:undefined} refresh={refresh} goal={commission} setGoal={setCommission}
    selected={directId} select={setDirectId} enabled={!!state.directEnabled&&!offline} busy={!!busy} open={openEditor}/>)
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
  const clouds=displayed&&<CloudTree key={displayed.id} project={displayed}/>
  const [queries,setQueries]=useState<Record<string,string>>({})
  const topic=path||p?.id||'empty'
  const workspace=directView||sameModel?{
    bar:sameModel?<ModelBar key={path} p={source} draft={model}/>:taskBar,
    history:displayed?<RevisionGraph project={displayed} current={directView?directId:model?.id}
      model={sameModel?model:undefined} open={openEditor} details={showDirect} busy={!!busy||switching}/>:unavailable,
    panel:directView?<div className="ls-panel astra-tasks" data-native-tasks="">
      {sameModel&&<button className="astra-resume" onClick={showAstra}><ArrowLeft size={14}/>返回{draftNumber(source,model.id)} 审查</button>}
      {right}
    </div>:sameModel?<AstraPanel key={path} p={source} draft={model} open={showCopy} refresh={refresh} continueFrom={continueFrom}
      enabled={!!state.directEnabled&&!offline} goal={notes[path]??''}
      setGoal={value=>setNotes(s=>({...s,[path]:value}))}/>:right,
  }:undefined
  return <AgentContext.Provider value={{direct:workspace,
    inspectFloor:sameModel&&review3d?id=>inspectFloor(id,true):undefined,
    explorer:native=>displayed?<ScanExplorer browsing={browsing} browse={browse} native={native} refresh={refresh} key={displayed.id} p={displayed} draft={sameModel?model:undefined} sources={()=>{browse(false);openProjects('')}} projects={state.projects} busy={!!busy||switching}
      visit={(project,key)=>void act('edit',()=>visit(project,key))}
      manage={()=>openProjects(displayed.id,true)} append={()=>openProjects(displayed.id)} clouds={clouds}/>:native,
    field:sameModel&&!directView&&<FieldReview key={path} p={source} draft={model} refresh={refresh}/>,
    codex:<CodexPanel prompt={queries[topic]??''} changePrompt={text=>setQueries(q=>({...q,[topic]:typeof text==='string'?text:text(q[topic]??'')}))}
      back={workspace?()=>useCodexDock.setState({open:false}):undefined}
      revise={sameModel&&!!state.directEnabled&&!offline&&(model.inputSnapshot?.items.length??0)<=1&&!source.direct?.some(x=>!x.ended)
        ?text=>{setNotes(s=>({...s,[path]:[s[path],text].filter(Boolean).join('\n')}));showAstra()}:undefined}
      remaining={1500-(notes[topic]?.length??0)-(notes[topic]?1:0)}
      comparing={comparing} model={state.providers.find(x=>x.id==='codex')?.model}/>}}>
    {children}
    <div data-no-i18n className="ls-dialog-host">
      {modal==='existing'&&p&&<Modal title="接入当前工程" close={()=>{if(!busy)setModal('')}}>
        <div className="ls-stack">
          <div className="ls-summary"><b>{snapshotName}</b><p>{p.name} · {p.file}</p></div>
          <AttachInputs p={p} supported={!!state.attachInputs} busy={!!busy} attach={attach} disabled={!!dirty||path!==snapshotPath}/>
          {(dirty||snapshotPath!==path)&&<p className="ls-warning">工程已改变，请保存后重新接入。</p>}
          {attachError&&<p role="alert">{attachError}</p>}
          <div className="ls-line">
            <button className="ls-btn ls-push" disabled={!!busy} onClick={()=>setModal('')}>取消</button></div>
        </div>
      </Modal>}
    </div>
  </AgentContext.Provider>
}
