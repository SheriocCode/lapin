import { useEffect, useMemo, useRef, useState } from 'react'
import { FileText, GitCompare, ArrowUpRight, ChevronDown, CircleCheck, CloudUpload, Download, Folder, FolderOpen, History, Pencil, RefreshCw, Save, Search, SquarePen, Trash2, UsersRound, Workflow, X } from 'lucide-react'
import { useUi } from '@lapin/app/store'
import { useSession } from '@lapin/engine/session'
import { compareWith, options, usePair } from './revisionView'
import { draftNumber, searchTasks, taskHistory, type TaskRow } from './taskHistory'
import './taskHistory.css'
import { ScanLibrary } from './ScanLibrary'
import { summaryOf } from './scanSources'
import { Modal, Status } from './common'
import { api, dateTime } from './runtime'
import type { DirectDraft, Project, Run, StudioState } from './types'
import type { ScanPage as Page } from '../agentState'

interface SidebarProps {
  workflow:boolean; page:Page; state:StudioState; project?:Project; run?:Run
  directId?:string; showDirect:(id:string)=>void; model?:DirectDraft; edit?:(id:string)=>void
  open:(id?:string,tab?:Page)=>void; move:(page:Page)=>void; sources:()=>void
}
export function Sidebar(props:SidebarProps) {
  return <ProjectTasks key={props.project?.id} {...props}/>
}
function ProjectTasks({state,workflow,project,run,page,open,move,sources,directId,showDirect,model,edit}:SidebarProps) {
  const is3d=useUi(s=>s.view==='3d')
  const dirty=useSession(s=>s.doc?.dirty)
  const before=usePair(s=>s.pair?.before)
  const after=usePair(s=>s.pair?.after)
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
        <small>{project?summaryOf(project):'本地工作空间'}</small></span><ChevronDown size={15} className="ls-push"/>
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
            onClick={()=>void compareWith(project,model,row.id)}><GitCompare size={12}/>{before===row.id?'基准':after===row.id?'目标':'对比'}</button>}
        </div>}
        </div>
      })}
      {!rows.length&&<p className="ls-sideText">{!history.length?'新建任务后，建模记录会保存在这里。':search?'未找到匹配任务':'暂无待审查任务'}</p>}
    </div>
    <div className="ls-links">
      <button onClick={()=>move('versions')} className={page==='versions'?'active':''}><History/>正式版本<small className="ls-push">{project?.versions.length||0}</small></button>
      {workflow&&<button onClick={()=>move('team')} className={page==='team'?'active':''}><UsersRound/>团队与工具<small className="ls-push">{state.agents.length}</small></button>}
    </div>
  </aside>
}
export function Projects({state,initial,manage,select,close,refresh}:{state:StudioState;manage?:string;initial:string;select:(id:string,imported?:boolean)=>void;close:()=>void;refresh:()=>Promise<void>}) {
  const [target,setTarget]=useState(initial)
  const [library,setLibrary]=useState(manage)
  const [locked,lock]=useState(false)
  const managed=state.projects.find(p=>p.id===library)
  const [title,setTitle]=useState('')
  const [titleEdited,markTitle]=useState(false)
  const [files,setFiles]=useState<File[]>([])
  const [primary,setPrimary]=useState(0)
  const [upload,setUpload]=useState<string>()
  const [error,setError]=useState('')
  const [edit,setEdit]=useState('')
  const [name,setName]=useState('')
  const ref=useRef<HTMLInputElement>(null)
  const xhr=useRef<XMLHttpRequest>()
  const [drag,setDrag]=useState(false)
  const busy=upload!==undefined
  const into=state.projects.find(p=>p.id===target)
  function stage(list:FileList|null) {
    if (!list?.length||busy) return
    const chosen=Array.from(list)
    const index=Math.max(0,chosen.findIndex(file=>/\.laz$/i.test(file.name)))
    setPrimary(index)
    setFiles(chosen)
    if (!titleEdited) setTitle(chosen[index].name.replace(/\.[^.]+$/,'').slice(0,60))
    setError('')
  }
  function send(file:File,id:string,label:string) {
    return new Promise<string>((resolve,reject)=>{
      const req=xhr.current=new XMLHttpRequest()
      const params=new URLSearchParams({name:file.name,...(id?{project:id}:{title:title.trim()})})
      req.open('POST','/api/scans?'+params)
      req.setRequestHeader('X-Lapin-Studio','1')
      req.upload.onprogress=e=>setUpload(label+' · '+Math.round(e.loaded/file.size*100)+'%')
      req.onload=()=>{
        if (req.status===200&&req.response?.id) resolve(req.response.id)
        else if (req.response?.error?.includes('JSON')) reject(Error('当前端口的服务尚未更新。重启 pnpm dev 后重新导入。未保存的改动会丢失。'))
        else reject(Error(req.status===404?'服务未更新或项目不存在，请检查 pnpm dev。':req.response?.error||'导入失败'))
      }
      req.responseType='json'
      req.onerror=()=>reject(Error('请检查服务和文件大小'))
      req.onabort=()=>reject(new DOMException('已取消后续导入','AbortError'))
      req.send(file)
    })
  }
  async function submit() {
    if (!files.length||busy) return
    setError('')
    setUpload('正在检查本机点云服务')
    try {
      const health=await api<{scanLibrary?:number}>('health')
      if (!health.scanLibrary) {
        // Older hosts parse every unknown POST as JSON. Probe without
        // sending any file, and never fall back to one project per upload.
        const probe=await fetch('/api/scans',{method:'POST',headers:{'X-Lapin-Studio':'1'}})
        const body=await probe.json()
        if (probe.status!==400||!body.error?.includes('名称')) throw Error('服务未更新')
      }
    } catch {
      setUpload(undefined);setError('当前端口的服务未就绪或版本过旧，请重启 pnpm dev。未保存的改动会丢失。尚未上传文件。');return
    }
    const queue=target?files:[files[primary],...files.filter((_,i)=>i!==primary)]
    const errors:string[]=[]
    let id=target
    for (const [i,file] of queue.entries()) {
      const label=(i+1)+' / '+queue.length+' · '+file.name
      setUpload(label)
      try { id=await send(file,id,label) }
      catch(e) {
        errors.push(file.name+' · '+(e as Error).message)
        // Never silently promote a different file to modeling input.
        if (!id||(e as Error).name==='AbortError') break
      }
    }
    await refresh()
    setUpload(undefined)
    if (!errors.length) { select(id,true); return }
    if (id) {setTarget(id);setFiles([])}
    setError(errors.join(' · ')+'。已完成的导入会保留。')
  }
  if(managed) return <Modal title="点云资料" close={()=>{if(!locked)close()}} wide>
    <ScanLibrary p={managed} refresh={refresh} lock={lock} back={()=>setLibrary(undefined)}
      append={()=>{setTarget(managed.id);setLibrary(undefined);setFiles([]);setError('')}}/>
  </Modal>
  return <Modal title="点云项目" close={()=>{if(!busy)close()}} wide>
    <div className="ls-modalBody">
      <div className="ls-line">
        <select aria-label="导入到" className="ls-field ls-flex" disabled={busy} value={target} onChange={e=>{setTarget(e.target.value);setError('')}}>
          <option value="">新建项目</option>
          {state.projects.map(p=><option key={p.id} value={p.id}>追加到 · {p.name} · {summaryOf(p)}</option>)}
        </select>
        {!target&&<input aria-label="项目名称" className="ls-field ls-flex" placeholder="项目名称" maxLength={60} disabled={busy} value={title} onChange={e=>{markTitle(true);setTitle(e.target.value)}}/>}
      </div>
      <input hidden type="file" multiple ref={ref} accept=".las,.laz,.e57,.ply,.xyz,.pts" onChange={e=>{stage(e.target.files);e.target.value=''}}/>
      <button className={'ls-drop '+(drag?'hot':'')} onDragOver={e=>{e.preventDefault();setDrag(true)}} onDragLeave={()=>setDrag(false)}
        onDrop={e=>{e.preventDefault();setDrag(false);stage(e.dataTransfer.files)}} onClick={()=>busy?xhr.current?.abort():ref.current?.click()}>
        <CloudUpload size={23}/><b>{busy?upload+' · 点击取消':'选择或拖放点云文件，可多选'}</b>
        <small>LAZ、LAS、E57、PLY、PTS、XYZ · 保存到本机工作区</small>
      </button>
      {files.length>0&&<>
        <small>{into?'主点云为 '+into.file+'。追加文件仅供本机叠看。':'选择主点云。Astra 直建仅使用主点云，需 LAZ 格式。'}点云按原始坐标显示，导入时保留各自的位置。</small>
        <div className="ls-import-list">{files.map((file,i)=><label className="ls-line" key={i}>
          {!target&&<input type="radio" name="primary" disabled={busy} checked={primary===i} onChange={()=>{setPrimary(i);if(!titleEdited)setTitle(file.name.replace(/\.[^.]+$/,'').slice(0,60))}}/>}
          <span className="ls-ell">{file.name}</span>
          <small className="ls-push">{!target&&primary===i?'主点云':'参照'} · {(file.size/1048576).toFixed(1)} MiB</small>
        </label>)}</div>
        <button className="ls-btn primary" disabled={busy||(!target&&!title.trim())} onClick={()=>void submit()}>{target?'追加':'创建并导入'} {files.length} 份点云</button>
      </>}
      {error&&<p className="ls-error" role="alert">{error}</p>}
      <div className="ls-line"><b>本地项目</b><button className="ls-inline ls-push" disabled={busy} onClick={()=>void api('refresh',{}).then(refresh).catch(e=>setError(e.message))}><RefreshCw size={13}/>刷新目录</button></div>
      {state.projects.map(p=><div className="ls-line" key={p.id}>{p.id===edit?<form className="ls-line ls-flex" onSubmit={e=>{
        e.preventDefault();void api('project',{id:edit,name}).then(refresh).then(()=>setEdit('')).catch(err=>setError(err.message))
      }}><input autoFocus className="ls-field ls-flex" value={name} maxLength={60} onChange={e=>setName(e.target.value)}/>
        <button className="ls-btn" type="submit">保存</button><button type="button" title="取消" className="ls-icon" onClick={()=>setEdit('')}><X/></button></form>:
        <><button className="ls-file ls-flex" disabled={upload!==undefined} onClick={()=>select(p.id)}><FolderOpen/><span className="ls-ell">{p.name}<small>{p.file} · {summaryOf(p)}</small><small>{p.direct?.length??0} 份稿件 · {p.versions.length} 个正式版本</small></span>
          </button>
          <button className="ls-btn" disabled={busy} title={'管理资料 '+p.name} onClick={()=>setLibrary(p.id)}>资料</button>
          <button className="ls-btn" disabled={busy} onClick={()=>{setTarget(p.id);ref.current?.click()}}>追加</button>
          <button className="ls-icon" disabled={busy} title="重命名项目" onClick={()=>{setName(p.name);setEdit(p.id)}}><Pencil/></button></>}</div>)}
    </div>
  </Modal>
}
export function Versions({p,state,open,showDirect}:{showDirect:(id:string)=>void;p?:Project;state:StudioState;open:(id:string)=>void}) {
  return <div className="ls-versions ls-scroll"><h2>正式版本</h2><p>{p?.name} · 经人工审查并批准的模型</p>
    {!p?.versions.length&&<div className="ls-empty"><History/><b>暂无正式版本</b><p>确认合入草稿后，首个正式版本会出现在这里。</p></div>}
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
