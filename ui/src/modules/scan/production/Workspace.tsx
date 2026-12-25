import { useEffect, useMemo, useRef, useState } from 'react'
import { FileText, GitCompare, ArrowUpRight, ChevronDown, CircleCheck, CloudUpload, Download, Folder, FolderOpen, History, Pencil, RefreshCw, Save, Search, SquarePen, Trash2, UsersRound, Workflow, X } from 'lucide-react'
import { useUi } from '@lapin/app/store'
import { useSession } from '@lapin/engine/session'
import { compareWith, options, usePair } from './revisionView'
import { draftNumber, searchTasks, taskHistory, type TaskRow } from './taskHistory'
import './taskHistory.css'
import { Modal, Status } from './common'
import { api, count, dateTime } from './runtime'
import type { DirectDraft, Project, Run, StudioState } from './types'
import type { ScanPage as Page } from '../agentState'

interface SidebarProps {
  page:Page; state:StudioState; project?:Project; run?:Run
  directId?:string; showDirect:(id:string)=>void; model?:DirectDraft; edit?:(id:string)=>void
  open:(id?:string,tab?:Page)=>void; move:(page:Page)=>void; sources:()=>void
}
export function Sidebar(props:SidebarProps) {
  return <ProjectTasks key={props.project?.id} {...props}/>
}
function ProjectTasks({state,project,run,page,open,move,sources,directId,showDirect,model,edit}:SidebarProps) {
  const is3d=useUi(s=>s.view==='3d')
  const dirty=useSession(s=>s.doc?.dirty)
  const before=usePair(s=>s.pair?.before)
  const comparable=model&&project&&is3d&&!dirty?options(project,model).drafts:[]
  const [search,setSearch]=useState('')
  const [only,setOnly]=useState(false)
  const history=useMemo(()=>taskHistory(project,state.runs),[project,state.runs])
  const pending=history.filter(row=>row.status==='review')
  const rows=searchTasks(only?pending:history,search)
  const current=directId??run?.id
  const selected=useRef<HTMLButtonElement>(null)
  useEffect(()=>{selected.current?.scrollIntoView({block:'nearest'})},[current,only,search,page])
  function show(row:TaskRow,review:boolean) {
    if(row.direct&&model&&edit&&project?.direct?.some(d=>d.id===row.id&&d.status==='ready'))edit(row.id)
    else if(row.direct)showDirect(row.id)
    else open(row.id,review?'review':'task')
  }
  return <aside className="ls-sidebar ls-tasks">
    <button className="ls-project" onClick={sources} title="切换或导入点云项目">
      <span className="ls-projectIcon"><Folder/></span><span className="ls-ell"><strong>{project?.name||'选择项目'}</strong>
        <small>{project?.scan?count(project.scan.points)+' 点':project?.file||'本地工作空间'}</small></span><ChevronDown size={15} className="ls-push"/>
    </button>
    <button className="ls-new" onClick={()=>{setSearch('');setOnly(false);open()}}><SquarePen/>新建任务</button>
    <div className="ls-search"><Search size={14}/><input value={search} onChange={e=>setSearch(e.target.value)}
      aria-label="搜索任务" placeholder="搜索稿号、任务或意见" onKeyDown={e=>{
        if(e.key==='Escape')setSearch('')
        if(e.key==='Enter'&&!e.nativeEvent.isComposing&&rows.length)show(rows[0],only)
      }}/>
      {search&&<button className="ls-icon" onClick={()=>setSearch('')} title="清除搜索"><X/></button>}</div>
    <div className="ls-taskFilters" role="group" aria-label="任务筛选">
      <button aria-pressed={!only} onClick={()=>setOnly(false)}>全部 <span>{history.length}</span></button>
      <button aria-pressed={only} onClick={()=>setOnly(true)}>待审查 <span>{pending.length}</span></button>
    </div>
    <div className="ls-taskList ls-scroll">
      {rows.map(row=>{
        const active=current===row.id&&['task','flow','review','editor'].includes(page)
        const editing=!!model&&row.direct&&model.id===row.id
        const compare=row.direct&&comparable.some(d=>d.id===row.id)
        const delivered=model&&row.direct&&project?.direct?.some(d=>d.id===row.id&&d.status==='ready')
        return <div key={(row.direct?'draft/':'run/')+row.id} className="ls-taskEntry">
          <button ref={active?selected:null} aria-current={active?'true':undefined}
          className={(active?'active ':'')+(delivered?'astra-record':'')} onClick={()=>show(row,only)}
          title={row.title+' · '+row.description}>
          <span className="ls-taskHead"><b className="ls-ell">{row.title}</b>
            <small>{dateTime(row.time)}</small></span>
          <span className="ls-taskExcerpt ls-ell">{row.description}</span>
          <span className="ls-taskState"><Status status={row.status} mini/>{editing?'当前副本':row.label}
            {row.source&&!delivered&&<small className="ls-push">来自 {row.source}</small>}</span>
        </button>
        {delivered&&<div className="ls-rowTools">
          <button aria-label={row.title+' 任务详情'} title="查看委托与执行说明" onClick={()=>showDirect(row.id)}><FileText size={12}/>详情</button>
          {compare&&project&&<button aria-pressed={before===row.id} aria-label={draftNumber(project,row.id)+' 与当前稿对比'}
            onClick={()=>void compareWith(project,model,row.id)}><GitCompare size={12}/>{before===row.id?'基准':'对比'}</button>}
        </div>}
        </div>
      })}
      {!rows.length&&<p className="ls-sideText">{!history.length?'新建任务后，建模记录会保存在这里。':search?'未找到匹配任务':'暂无待审查任务'}</p>}
    </div>
    <div className="ls-links">
      <button onClick={()=>move('versions')} className={page==='versions'?'active':''}><History/>正式版本<small className="ls-push">{project?.versions.length||0}</small></button>
      <button onClick={()=>move('team')} className={page==='team'?'active':''}><UsersRound/>团队与工具<small className="ls-push">{state.agents.length}</small></button>
    </div>
  </aside>
}
export function Projects({state,select,close,refresh}:{state:StudioState;select:(id:string)=>void;close:()=>void;refresh:()=>Promise<void>}) {
  const [upload,setUpload]=useState<number>()
  const [error,setError]=useState('')
  const [edit,setEdit]=useState('')
  const [name,setName]=useState('')
  const ref=useRef<HTMLInputElement>(null)
  const xhr=useRef<XMLHttpRequest>()
  const [drag,setDrag]=useState(false)
  function load(file?:File) {
    if (!file||upload!==undefined) return
    setUpload(0)
    setError('')
    const req=xhr.current=new XMLHttpRequest()
    req.open('POST','/api/upload?name='+encodeURIComponent(file.name))
    req.setRequestHeader('X-Lapin-Studio','1')
    req.upload.onprogress=e=>setUpload(e.loaded/file.size)
    req.onload=()=>{
      setUpload(undefined)
      let result
      try { result=JSON.parse(req.responseText) } catch {setError('无法导入此点云，请检查本地服务');return}
      if(req.status!==200){setError(result.error);return}
      void refresh().then(()=>select(result.id))
    }
    req.onerror=()=>{setUpload(undefined);setError('导入失败，请检查服务和文件大小。')}
    req.onabort=()=>setUpload(undefined)
    req.send(file)
  }
  return <Modal title="点云项目" close={()=>{if(upload===undefined)close()}} wide>
    <div className="ls-modalBody">
      <input hidden type="file" ref={ref} accept=".las,.laz,.e57,.ply,.xyz,.pts" onChange={e=>load(e.target.files?.[0])}/>
      <button className={'ls-drop '+(drag?'hot':'')} onDragOver={e=>{e.preventDefault();setDrag(true)}} onDragLeave={()=>setDrag(false)}
        onDrop={e=>{e.preventDefault();setDrag(false);load(e.dataTransfer.files[0])}} onClick={()=>upload!==undefined?xhr.current?.abort():ref.current?.click()}>
        <CloudUpload size={25}/><b>{upload!==undefined?'正在导入 '+Math.round(upload*100)+'% · 点击取消':'选择或拖放点云文件'}</b>
        <small>LAZ、LAS、E57、PLY、PTS、XYZ · 保存到本机工作区</small>
      </button>
      {error&&<p className="ls-error">{error}</p>}
      <div className="ls-line"><b>本地项目</b><button className="ls-inline ls-push" onClick={()=>void api('refresh',{}).then(refresh).catch(e=>setError(e.message))}><RefreshCw size={13}/>刷新目录</button></div>
      {state.projects.map(p=><div className="ls-line" key={p.id}>{p.id===edit?<form className="ls-line ls-flex" onSubmit={e=>{
        e.preventDefault();void api('project',{id:edit,name}).then(refresh).then(()=>setEdit('')).catch(err=>setError(err.message))
      }}><input autoFocus className="ls-field ls-flex" value={name} maxLength={60} onChange={e=>setName(e.target.value)}/>
        <button className="ls-btn" type="submit">保存</button><button type="button" title="取消" className="ls-icon" onClick={()=>setEdit('')}><X/></button></form>:
        <><button className="ls-file ls-flex" disabled={upload!==undefined} onClick={()=>select(p.id)}><FolderOpen/><span className="ls-ell">{p.name}<small>{p.file} · {(p.bytes/1048576).toFixed(1)} MiB</small></span>
          <small>{!p.available?'源已移动':p.scan?'已索引':p.error?'失败':p.progress!=null?'索引中':'待索引'}</small></button>
          <button className="ls-icon" title="重命名项目" onClick={()=>{setName(p.name);setEdit(p.id)}}><Pencil/></button></>}</div>)}
    </div>
  </Modal>
}
export function Versions({p,state,open,showDirect}:{showDirect:(id:string)=>void;p?:Project;state:StudioState;open:(id:string)=>void}) {
  return <div className="ls-versions ls-scroll"><h2>正式版本</h2><p>{p?.name} · 经人工审查并批准的模型</p>
    {!p?.versions.length&&<div className="ls-empty"><History/><b>暂无正式版本</b><p>在审查视图中批准草稿后，首个版本会出现在这里。</p></div>}
    {p?.versions.slice().reverse().map(v=>{
      const r=state.runs.find(t=>t.id===v.runId)
      const draft=v.directId?p.direct?.find(d=>d.id===v.directId):undefined
      return <article className="ls-version" key={v.number}>
        <div className="ls-line"><h3>v{v.number} · {v.directId?'Lapin 原生工程':r?.title}{draft&&' · '+draftNumber(p,draft.id)}</h3><span className="ls-push"/><CircleCheck size={15} className="ls-accent"/>已合入</div>
        <p>{dateTime(v.time)} · {v.count} 个{v.directId?'模型对象':'复测构件'} · SHA-256 {v.digest.slice(0,14)}</p>
        {draft&&<><p>审查意见 · {draft.review?.note}</p>
          <details className="ls-taskDetail"><summary>查看委托要求</summary><p>{draft.goal}</p></details></>}
        {r?.decision&&<p>{r.decision}</p>}
        <div className="ls-line"><button className="ls-btn" disabled={!!v.directId&&!draft} onClick={()=>v.directId?showDirect(v.directId):open(v.runId)}>审查记录</button>
          <a className="ls-btn" href={'/api/projects/'+p.id+'/v'+v.number+'.lapin'} download><Download/>Lapin</a>
          {!v.directId&&<a className="ls-btn" href={'/api/runs/'+v.runId+'/draft.ifc'} download><Download/>IFC</a>}</div>
      </article>
    })}
  </div>
}
export function Templates({state,close,save,remove,choose,show}:{state:StudioState;close:()=>void;save:(n:string)=>Promise<void>;remove:(id:string)=>Promise<void>;choose:(id:string)=>void;show:boolean}) {
  const [name,setName]=useState('')
  const [error,setError]=useState('')
  return <Modal title="工作流模板" close={close}>
    <div className="ls-modalBody">
      <form className="ls-line" onSubmit={e=>{e.preventDefault();void save(name).then(close).catch(e=>setError(e.message))}}>
        <input className="ls-field ls-flex" maxLength={48} placeholder="将当前流程另存为…" value={name} onChange={e=>setName(e.target.value)}/>
        <button className="ls-btn primary" disabled={!name.trim()} type="submit"><Save/>保存</button>
      </form>
      {error&&<p className="ls-error">{error}</p>}
      {show&&<p className="ls-muted">选择模板会新建任务，保留当前运行记录。</p>}
      <button className="ls-file" onClick={()=>choose('')}><Workflow/><span>默认建模工作流</span><ArrowUpRight/></button>
      {state.templates.map(t=><div key={t.id} className="ls-line">
        <button className="ls-file ls-flex" onClick={()=>choose(t.id)}><Workflow/><span>{t.name}<small>{t.graph.nodes.length} 步</small></span><ArrowUpRight/></button>
        <button className="ls-icon" title="移除模板" onClick={()=>void remove(t.id).catch(e=>setError(e.message))}><Trash2/></button></div>)}
    </div>
  </Modal>
}
