import { useCloudProperties } from './CloudProperties'
import { emptyDisplay, useResultRefresh } from './displayClouds'
import { VersionControl } from './VersionControl'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AlertCircle, CloudUpload, FolderOpen, ScanLine } from 'lucide-react'
import { useNavigation, AgentContext, showAstra, showTree, useAttachment } from '../agentState'
import { watchSelectionTools } from '../agentSelection'
import { useUi, notify, notifyProblem } from '@lapin/app/store'
import { useSession } from '@lapin/engine/session'
import type { Project, StudioState } from './types'
import { Modal } from './common'
import { api, useStudio } from './runtime'
import { managedModel } from '../../../app/studioRecent'
import { ProjectModels } from './ProjectModels'
import { Projects } from './Workspace'
import { AttachInputs } from './CommissionInputs'
import { ConnectionPanel } from './ConnectionPanel'
import { useTaskHistory, type Tasks } from './connectionState'
import { AstraChat, BuildAction, useAstraTurn } from './Direct'
import { AstraChanges, ModelBar } from './AstraWorkspace'
import { summaryOf, sourcesOf } from './scanSources'
import { PlaceOverlay } from './AstraPlaces'
import { FieldReview } from './FieldReview'
import { inspectFloor, watchFloors } from './reviewFloors'
import { mountedProject, useProjectSession, type Visit } from './projectSession'
import { SurveyCloud } from './DirectCloud'
import { usePair } from './revisionView'
import { useWorkspaceDrafts } from './workspaceDrafts'
import './studio.css'
import './taskHistory.css'

export default function Controller({children}:{children:ReactNode}) {
  // Subscribe after module initialization. The ribbon also loads through the scan store.
  useEffect(watchSelectionTools,[])
  useEffect(watchFloors,[])
  const {state,offline,refresh}=useStudio()
  const tasks=useTaskHistory(state)
  const [importInto,setImport]=useState<{id:string;manage?:boolean}>()
  const openProjects=(id?:string,manage=false)=>setImport(id===undefined?undefined:{id,manage})
  const {project:p,target,visit,open,pending}=useProjectSession(state)
  if(!state) return offline?<><div className="notice" role="alert">点云服务未连接 <button className="btn" onClick={refresh}>重新连接</button></div>{children}</>:<div className="notice" role="status">正在载入本机项目…</div>
  return <><Desk tasks={tasks} visit={visit} switching={!!pending} key={p?.id||'start'} openProjects={openProjects} p={p} state={state} offline={offline} refresh={refresh} initial={target}>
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

function Desk({tasks,p,state,offline,refresh,children,initial,openProjects,visit,switching}:{
  tasks:Tasks;visit:Visit;switching:boolean
  openProjects:(project:string,manage?:boolean)=>void
  p?:Project;state:StudioState;offline:boolean;refresh:()=>Promise<void>
  children:ReactNode;initial:string
}) {
  const path=useSession(s=>s.doc?.path)
  const mounted=mountedProject(state,path)
  const source=mounted?.project
  const model=mounted?.draft
  const [files,setFiles]=useState<string[]>([])
  const directId=p?.direct?.some(d=>d.id===initial)?initial:''
  const survey=useNavigation(s=>s.survey)
  const directView=survey&&!mounted&&!path
  const comparing=usePair(s=>!!s.pair)
  const review3d=useUi(s=>s.tab==='scanAgent'&&s.view==='3d'&&(!s.view3dId||s.view3dId==='3d'))
  const dirty=useSession(s=>s.doc?.dirty)
  const filename=useSession(s=>s.doc?.path?.split(/[\\/]/).at(-1))
  const [snapshotName,setSnapshotName]=useState('')
  const [snapshotPath,setSnapshotPath]=useState('')
  const [attachError,setAttachError]=useState('')
  const {notes,setNotes,commissions,setCommissions}=useWorkspaceDrafts()
  const [modal,setModal]=useState('')
  const [busy,setBusy]=useState('')
  const lock=useRef(false)
  const sources=()=>p?showTree():openProjects('')
  const received=useAttachment(s=>s.requested)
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
    if (!p||state.engineering) return
    for (const s of sourcesOf(p)) if(s.available&&!s.scan&&!s.error&&s.progress==null)
      void api('index',{project:p.id,source:s.id}).catch(e=>tell(e.message,true))
  },[p])
  async function act(name:string,fn:()=>Promise<void>) {
    if(lock.current){tell('当前操作尚在进行中。');return}
    lock.current=true;setBusy(name);notify(null)
    try {await fn()} catch(e) {tell(e instanceof Error?e.message:String(e),true)}
    finally {lock.current=false;setBusy('')}
  }

  useEffect(()=>{if(mounted)showAstra()},[])
  function prepareExisting() {
    if(!p){tell('请先在点云项目中选择与当前工程关联的点云。');sources();return}
    if(!filename||dirty){tell('请先打开并保存关联同一份点云的 .lapin 工程。');return}
    if(mounted){tell('当前文件已经是工作副本，可在 Astra 中继续修改。');return}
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
  }
  function attach(inputSet?:string){
    if(!p?.available||!p.scan||!snapshotName||dirty||path!==snapshotPath)return
    void act('attach',async()=>{
      setAttachError('')
      try {
        const result=await api<{id:string}>('direct/attach',{project:p.id,file:snapshotName,confirm:true,inputSet})
        await refresh()
        setModal('')
        const doc=useSession.getState().doc
        if(doc?.path!==snapshotPath||doc.dirty){tell('副本已建立，当前文档有变化，请从工程树打开。');return}
        await loadEditor(result.id,undefined,p)
      } catch(e){
        const reason=e instanceof Error?e.message:'无法接入已有工程。'
        setAttachError(reason);tell(reason,true)
      }
    })
  }
  useEffect(()=>{
    if(!received)return
    useAttachment.setState({requested:false})
    prepareExisting()
  },[received])

  const sourceLabel=state.engineering?'工程点云':'点云项目'
  const unavailable=(p?:Project)=>!p||!p.available||!p.scan||p.error?<div className="ls-empty">
            {!p?<><CloudUpload/><h2>导入点云，开始建模</h2><p>选择一份或多份本机点云，也可直接拖入项目窗口。</p>
              <button className="ls-btn primary" onClick={sources}><FolderOpen/>{sourceLabel}</button></>:
            !p.available||p.error?<><AlertCircle/><h3>{p.name}</h3><p>{p.error||'项目源文件已移动。'}</p>
              <div className="ls-line"><button className="ls-btn" onClick={sources}>{sourceLabel}</button>{p.available&&<button className="ls-btn" onClick={()=>void act('index',()=>api('index',{project:p.id}))}>重新索引</button>}</div></>:
            <><ScanLine className="ls-accent"/><h3>{p.name}</h3><p>{p.message||'准备创建空间索引…'}</p>
              <progress value={p.progress||0} max={1}/><code>{Math.round((p.progress||0)*100)} %</code></>}
          </div>:null
  const showCopy=(target:string,modelId?:string)=>openEditor(target,modelId,source)
  const continueFrom=(target:string)=>void act('edit',async()=>{
    if(!source||!model)return
    await loadEditor(target,undefined,source)
    const file=useSession.getState().doc?.path
    const actual=mountedProject(state,file)
    if(!file||actual?.project.id!==source.id||actual.draft.id!==target)return
    setNotes(prev=>({...prev,[file]:prev[file]||model.goal}))
    showAstra()
    notify('已切回来源副本。请重新选择相关对象，核对要求后再委托。')
  })
  const sameModel=source&&model&&path
  const displayed=sameModel?source:directView?p:undefined
  useResultRefresh(state.engineering?.id,displayed??p??emptyDisplay)
  const modelBar=state.engineering&&filename?<div className="model-file-bar" data-no-i18n>
    <button title="在工程树中定位" onClick={showTree}>{state.engineering.name} / {filename}</button>
    {dirty&&<small>未保存</small>}
    {path&&managedModel(path,state.engineering.models)&&<SurveyCloud engineeringId={state.engineering?.id} project={p??emptyDisplay} modelPath={path}/>}
  </div>:null
  const taskBar=<div className="astra-bar" data-no-i18n>
    <button className="ls-survey-project" onClick={sources} title={state.engineering?"查看工程点云":"切换点云项目"}><FolderOpen size={15}/><span className="ls-ell">{p?.name??'选择点云'}</span></button>
    <span>{p?summaryOf(p):status}</span>
    <SurveyCloud engineeringId={state.engineering?.id} project={p??emptyDisplay}/>
  </div>
  const canRevise=sameModel&&!offline&&!source.direct?.some(x=>!x.ended)
  const draftProps=sameModel?{p:source,draft:model,open:showCopy,refresh,goal:notes[path]??'',
    setGoal:(value:string)=>setNotes(s=>({...s,[path]:value}))}:undefined
  const projectChat=p?{p,refresh,goal:commissions[p.id]??'',
    setGoal:(text:string)=>setCommissions(s=>({...s,[p.id]:text}))}:undefined
  const chat=state.engineering&&projectChat?{...projectChat,draft:draftProps?.draft}:draftProps??projectChat
  const cloudProperties=useCloudProperties(state.engineering,displayed??p??emptyDisplay,model?.id,refresh)
  const turn=useAstraTurn(tasks,chat?.p.id,path,chat?.p)
  const live=!!draftProps?.draft.modelFile&&!!state.engineering
  const selected=files.length>0
  const mode=!chat?'unknown':live?'edit':selected||chat.p.direct?.some(d=>!d.ended)?'rebuild':state.engineering?'analysis':'text'
  return <AgentContext.Provider value={{
    cloudProperties,
    bar:sameModel?<ModelBar key={path} p={source} draft={model} engineeringId={state.engineering?.id} engineering={state.engineering?.name}/>:directView?taskBar:modelBar??<SurveyCloud engineeringId={state.engineering?.id} project={p??emptyDisplay}/>,
    tree:<ProjectModels project={state.engineering} current={p} active={displayed} model={model}
      refresh={refresh} reference={chat&&!comparing?(name,id)=>{
        if(id)setFiles(before=>[...new Set([...before,id])])
        else if(turn.sending)turn.setExtra([turn.extra,name].filter(Boolean).join('\n'))
        else chat.setGoal([chat.goal,name].filter(Boolean).join('\n'))
        showAstra()
      }:undefined}
      visit={(group,id)=>void act('edit',()=>visit(group,id))}
      importScans={openProjects} disabled={!!busy||switching||comparing||offline}/>,
    changes:<VersionControl draft={draftProps?.draft} project={draftProps?.p??displayed??p} open={openEditor}>
      {draftProps&&<AstraChanges key={path} {...draftProps} canRevise={!!canRevise} continueFrom={canRevise?continueFrom:undefined}/>}
    </VersionControl>,
    inspectFloor:sameModel&&review3d?id=>inspectFloor(id,true):undefined,
    field:live?(!comparing&&<PlaceOverlay places={turn.places} disabled={turn.steering}/>):sameModel&&<FieldReview key={path} p={source} draft={model} refresh={refresh} propose={canRevise&&draftProps?text=>{draftProps.setGoal([draftProps.goal,text].filter(Boolean).join('\n'));showAstra()}:undefined}/>,
    astra:<ConnectionPanel mode={mode} busy={!!turn.sending||!!chat?.p.direct?.some(d=>!d.ended)} history={tasks.history}>
      {blocked=>chat?<AstraChat key={JSON.stringify([chat.p.id,path])} {...chat} engineering={state.engineering?.id} live={live} turn={turn}
      disabled={blocked||offline||switching||comparing} open={id=>openEditor(id)}
      openInitial={state.engineering?async id=>{
        await refresh()
        await loadEditor(id,undefined,chat.p)
      }:undefined}
      files={files} choose={setFiles}
      notice={comparing?'退出对照后可继续对话。':blocked?'请查看上方连接详情，修复后重新检查。':undefined}
      action={selected&&!state.engineering?<BuildAction tasks={tasks} key={JSON.stringify([files,path])} {...chat} files={files} clear={()=>setFiles([])}
        enabled={!blocked&&!offline&&!switching&&!comparing}/>:null}/>:unavailable()}
    </ConnectionPanel>,
  }}>
    {children}
    <div data-no-i18n className="ls-dialog-host">
      {modal==='existing'&&p&&<Modal title="接入当前工程" close={()=>{if(!busy)setModal('')}}>
        <div className="ls-stack">
          <div className="ls-summary"><b>{snapshotName}</b><p>{p.name} · {p.file}</p></div>
          {!p.available||!p.scan?<p role="alert">请先选择已索引的可用点云。</p>:<AttachInputs key={p.id} p={p} supported={!!state.attachInputs} busy={!!busy} attach={attach} disabled={!!dirty||path!==snapshotPath}/>}
          {(dirty||snapshotPath!==path)&&<p className="ls-warning">工程已改变，请保存后重新接入。</p>}
          {attachError&&<p role="alert">{attachError}</p>}
          <div className="ls-line">
            <button className="ls-btn ls-push" disabled={!!busy} onClick={()=>setModal('')}>取消</button></div>
        </div>
      </Modal>}
    </div>
  </AgentContext.Provider>
}
