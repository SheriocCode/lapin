import { displayPlacements, emptyDisplay, loadResult, setShown, shown, useDisplayProject, withResults } from './displayClouds'
import { inspectCloud } from './CloudProperties'
import { filterStations, restoreStations, useCloudOverlay } from './cloudOverlay'
import { useUi } from '@lapin/app/store'
import { useState, useEffect, useRef, type MouseEvent } from 'react'
import { useCamera } from '@lapin/viewport/camera'
import { setLooks } from '@lapin/platform/looks'
import { placedBox } from './surveyPlacement'
import { indexing, indexSummary, sourcesOf, sourceState } from './scanSources'
import { ScanLibrary } from './ScanLibrary'
import { Eye, EyeOff, Focus, Box, Cloud, Folder, FolderOpen, File, Settings, Plus, Save, RefreshCw } from 'lucide-react'
import { saveProject } from '@lapin/engine/files'
import { useSession } from '@lapin/engine/session'
import { isGuest } from '@lapin/engine/share'
import { desktop, managedModel, workingModel } from '../../../app/studioRecent'
import { studioFetch } from '../../../engine/studio'
import { api } from './runtime'
import { showAstra } from '../agentState'
import { Modal } from './common'
import { FileBranch, FileMenu, useCatalog, type Action, type Popup } from './CloudTree'
import { openModel, showModel } from './projectSession'
import type { DirectDraft, EngineeringProject, Project, ScanSource } from './types'
import './projectModels.css'

interface Props {
  project?:EngineeringProject
  current?:Project
  active?:Project
  model?:DirectDraft
  visit:(group:Project,draft:string)=>void
  refresh:()=>Promise<void>
  importScans:(group:string,manage?:boolean)=>void
  reference?:(name:string,id?:string)=>void
  disabled:boolean
}

export function ProjectModels(props:Props) {
  const {project,current:primary,active,model:mounted,visit,refresh,importScans,disabled}=props
  const [naming,rename] = useState(false)
  const [name,setName] = useState('')
  const [busy,lock] = useState(false)
  const [error,report] = useState('')
  const connected = useSession(s=>s.connected)
  const doc=useSession(s=>s.doc?.path)
  const model = managedModel(doc,project?.models??[])
  const blocked = busy || disabled || !connected || isGuest()
  async function run(action:()=>Promise<void>) {
    if (busy) return
    lock(true)
    report('')
    try { await action() }
    catch (e) { report(e instanceof Error ? e.message : String(e)) }
    finally { lock(false) }
  }
  async function save(){
    if(blocked||!project)return
    const current=useSession.getState().doc?.path
    const file=name.trim().replace(/\.lapin$/i,'')+'.lapin'
    const {path}=await api<{path:string}>('engineering/model',{id:project.id,file,action:'create'})
    if(current!==useSession.getState().doc?.path)throw Error('当前模型已切换，请重试。')
    if(!await saveProject(true,false,path))return
    rename(false)
    setName('')
    showModel()
    await refresh()
  }
  const cloud=active??primary
  const base=cloud??emptyDisplay
  const display=useDisplayProject(base)
  const draft=mounted?.id
  const in3d=useUi(s=>s.view==='3d')
  const saved=useCloudOverlay(s=>s.returnView)
  useCloudOverlay(s=>s.layers)
  useCloudOverlay(s=>s.visibility)
  const viewKey=draft??doc??undefined
  const visible=shown(display,viewKey)
  const latest=workingModel(cloud)
  const {catalog,update,refresh:reload}=useCatalog(project?.id,report)
  const [menu,popup]=useState<Popup>()
  const [settings,configure]=useState(false)
  const [selection,select]=useState<string[]>([])
  const [image,preview]=useState<{name:string;url:string}>()
  const [hidden,hide]=useState<string>()
  const render=useSession(s=>s.render)
  const issues=useCloudOverlay(s=>s.issues)
  const intent=useRef(0)
  const current=mounted?.modelFile??model
  useEffect(()=>{hide(undefined);intent.current++},[doc,base.id])
  useEffect(()=>{
    if(!hidden||hidden!==current||!in3d)return
    setLooks('project-model',Object.fromEntries(Array.from(render.keys(),key=>[key,{hidden:true}])))
    return ()=>setLooks('project-model',{})
  },[hidden,current,in3d,render])
  useEffect(()=>()=>{if(image)URL.revokeObjectURL(image.url)},[image])
  const paths:Record<string,string>={...project?.paths}
  const scans=new Map<string,ScanSource>()
  const queued=new Set(catalog.queued)
  for(const s of [...cloud?sourcesOf(cloud):[],...catalog.items]){
    const path=s.output??paths[s.id]??'Sources/'+s.file
    paths[s.id]=path
    scans.set(path,queued.has(s.id)?{...s,progress:0,message:'等待索引'}:s)
  }
  const all=Array.from(scans.values())
  const {repair:broken}=indexSummary(all,issues)
  const repair=broken.filter(s=>s.scan||s.error)
  const files=Array.from(new Set([...catalog.files,...scans.keys(),...(project?.models??[]).map(n=>'Models/'+n),
    ...latest?.modelFile?['Models/'+latest.modelFile]:[]])).filter(n=>!/^Models\/[^/]+\.lapin\.bak$/i.test(n))
  const label=(s:ScanSource)=>s.output??paths[s.id].slice('Sources/'.length)
  function reveal(name:string){void run(async()=>{await api('engineering/reveal',{id:project?.id,name})})}
  function copy(name:string){
    void run(async()=>{
      await api('engineering/copy',{id:project?.id,name,target:'delivery'})
      await refresh()
      reload()
    })
  }
  async function rebuild(names:string[]){
    const inputs=names.map(n=>scans.get(n)!).filter(s=>!s.output)
    const products=names.filter(n=>scans.get(n)?.output)
    if(inputs.length)await api('index',{project:base.id,sources:inputs.map(s=>s.id)})
    if(products.length)await update({rebuild:products})
    reload()
  }
  function problem(e:unknown){report(e instanceof Error?e.message:String(e))}
  async function inspect(s:ScanSource){
    if(!s.output){inspectCloud(base.id,s.id);return s}
    const result=await loadResult(project!.id,base,s.output)
    inspectCloud(base.id,result.id)
    return result
  }
  async function show(stations:ScanSource[],action:'focus'|'toggle'|'only'){
    const ticket=++intent.current
    const path=useSession.getState().doc?.path
    const before=withResults(base)
    const seen=shown(before,viewKey)
    const hide=action==='toggle'&&stations.every(s=>seen.has(s.id))
    report('')
    if(hide){
      for(const s of stations)seen.delete(s.id)
      setShown(before,seen)
      return
    }
    if(!in3d){
      if(cloud)visit(cloud,'')
      return
    }
    const selected:ScanSource[]=[]
    for(const s of stations){
      if(ticket!==intent.current)return
      try{
        let ready=s
        if(s.output)ready=await loadResult(project!.id,base,s.output)
        else if(!s.scan||s.error){
          if(!project){await api('index',{project:base.id,source:s.id});continue}
          ready=await api<ScanSource>('engineering/cloud',{id:project.id,project:base.id,source:s.id})
          await refresh()
        }
        if(ticket!==intent.current||useSession.getState().doc?.path!==path||useUi.getState().view!=='3d')return
        selected.push(ready)
        const p=withResults(base)
        if(action==='only')continue
        seen.add(ready.id)
        setShown(p,seen)
        if(action==='focus'&&ready.scan){
          inspectCloud(base.id,ready.id)
          const b=placedBox(ready.scan.core,displayPlacements(p,draft)?.get(ready.id))
          useCamera.getState().api?.fitBox?.({min:{x:b[0],y:b[1],z:b[2]},max:{x:b[3],y:b[4],z:b[5]}},true)
        }
      }catch(e){problem(e)}
    }
    if(action==='only'&&ticket===intent.current)filterStations(withResults(base),viewKey,selected,before)
  }
  function controls(names:string[],folder?:string){
    const list=names.flatMap(n=>{const s=scans.get(n);return s?.available?[s]:[]})
    if(!list.length)return null
    const count=list.filter(s=>visible.has(s.id)).length
    const seen=count===list.length
    const name=folder??label(list[0])
    const title=!in3d?'请切到三维视图':folder?(seen?'隐藏目录内点云':'显示目录内点云')+' · '+count+'/'+list.length:seen?'隐藏点云':'显示点云'
    return <>
      {!folder&&<button disabled={blocked||!in3d} aria-label={'仅显示 '+name} title="仅显示这份点云" onClick={()=>void show(list,'only')}><Focus/></button>}
      <button title={title} aria-label={(folder?'切换目录 ':'显示 ')+name} disabled={blocked||!in3d}
        aria-pressed={seen?true:count?'mixed':false} onClick={e=>{e.preventDefault();void show(list,'toggle')}}>{count?<Eye/>:<EyeOff/>}</button>
    </>
  }
  function context(e:MouseEvent,name:string,folder=false){
    e.preventDefault()
    e.stopPropagation()
    const s=scans.get(name)
    const actions:Action[]=[]
    if(s){
      actions.push({label:'聚焦',disabled:blocked||!s.available,run:()=>void show([s],'focus')},
        {label:visible.has(s.id)?'隐藏点云':'显示点云',disabled:blocked||!in3d||!s.available,run:()=>void show([s],'toggle')},
        {label:'仅显示此点云',disabled:blocked||!in3d||!s.available,run:()=>void show([s],'only')},
        {label:'查看属性',run:()=>void inspect(s).catch(problem)},
        {label:'重建索引',disabled:blocked||!s.available||indexing(s),run:()=>void rebuild([name]).catch(problem)})
    }
    if(props.reference&&!folder)actions.push({label:'引用到 Astra',run:()=>props.reference!(name,s&&!s.output&&s.available&&s.scan?s.id:undefined)})
    if(!folder&&/^(Workspace|Models)\//.test(name))actions.push({label:/\.lapin$/i.test(name)?'复制已保存的模型到交付文件':'复制到交付文件',disabled:blocked,run:()=>copy(name)})
    if(project)actions.push({label:'在资源管理器中打开',run:()=>reveal(name)})
    if(actions.length)popup({x:e.clientX,y:e.clientY,actions})
  }
  function row(name:string){
    const s=scans.get(name)
    const file=name.split('/').at(-1)!
    const modelFile=name==='Models/'+file&&project?.models.includes(file)
    const work=name==='Models/'+latest?.modelFile
    const active=(modelFile||work)&&current===file
    const pending=s&&indexing(s)
    const status=s&&(s.error||s.tilesMissing||!s.available||issues?.has(s.id))?'索引异常':s&&!pending&&!s.scan?'待索引':''
    const title=s?[name,sourceState(s),'单击聚焦，Ctrl 点击多选'].join(' · '):name
    const Icon=s?Cloud:modelFile||work?Box:File
    function open(e:MouseEvent){
      if(s&&(e.ctrlKey||e.metaKey)){select(ids=>ids.includes(name)?ids.filter(id=>id!==name):[...ids,name]);return}
      select(s?[]:[name])
      if(s){
        if(!s.available)inspectCloud(base.id,s.id)
        else void show([s],'focus')
      }else if(work&&latest&&cloud)mounted?.id===latest.id?showAstra():visit(cloud,latest.id)
      else if(modelFile&&project)void run(()=>openModel(project,file))
      else if(project&&/^Sources\/.+\.(png|jpe?g|webp)$/i.test(name))void run(async()=>{
        const res=await studioFetch('/api/engineering/image',{method:'POST',headers:{'X-Lapin-Studio':'1','Content-Type':'application/json'},
          body:JSON.stringify({id:project.id,file:name.slice(8)})})
        if(!res.ok)throw Error('无法读取图片，请刷新目录。')
        preview({name:file,url:URL.createObjectURL(await res.blob())})
      })
    }
    return <div className={'project-item'+(s&&!s.output?' project-source':'')} key={name} data-selected={selection.includes(name)}
      onContextMenu={e=>context(e,name)}>
      <button className="model-file" title={title} onClick={open} aria-current={!!active} disabled={blocked}>
        <Icon/>{s&&file.length>27?<b className="cloud-name"><span>{file.slice(0,-16)}</span><span>{file.slice(-16)}</span></b>:<b>{file}</b>}
        {work&&<small>{active?'工作模型 · 当前':'工作模型'}</small>}
        {status&&<small>{status}</small>}
        {pending&&<progress aria-label={'索引 '+name} max={1} value={s.progress||undefined}/>}
      </button>
      {s&&controls([name])}
      {active&&<button title={hidden===file?'显示当前模型':'隐藏当前模型'} aria-label={'显示模型 '+file} aria-pressed={hidden!==file}
        disabled={!in3d} onClick={()=>hide(hidden===file?undefined:file)}>{hidden===file?<EyeOff/>:<Eye/>}</button>}
    </div>
  }
  const picked=selection.flatMap(n=>scans.has(n)?[scans.get(n)!]:[])
  const manage=()=>project?configure(true):cloud&&importScans(cloud.id,true)
  const tools=<>
    {!project&&cloud&&<button title="管理点云资料" aria-label="管理点云资料" onClick={e=>{e.preventDefault();manage()}}><Settings/></button>}
    <button disabled={blocked} title={cloud?'追加点云':'导入点云'} aria-label={cloud?'追加点云':'导入点云'}
      onClick={e=>{e.preventDefault();importScans(cloud?.id??'')}}><Plus/></button>
  </>
  return <div className="project-workspace" data-no-i18n><section className="engineering-models" data-no-i18n aria-label="工程目录">
    <div className="engineering-heading">
      <Folder size={16}/><b title={project?.name}>{project?.name??'本机项目'}</b>
      <button aria-label="刷新目录" title="刷新目录" disabled={busy} onClick={()=>void run(async()=>{await api('refresh',{});await refresh();reload()})}><RefreshCw/></button>
      {project&&<button title="工程设置" aria-label="工程设置" onClick={()=>configure(true)}><Settings/></button>}
      {desktop&&project&&<button title="打开工程所在文件夹" aria-label="打开工程所在文件夹" onClick={()=>reveal('')}><FolderOpen/></button>}
    </div>
    {error&&<p role="alert">{error}</p>}
    <div className="cloud-actions">
      {!!picked.length&&<><button onClick={()=>void show(picked,'only')}>仅看选中 {picked.length}</button><button onClick={()=>select([])}>清除选择</button></>}
      {saved?.project===base.id&&saved.draft===viewKey&&<button onClick={()=>{intent.current++;restoreStations(base.id,viewKey)}}>恢复组合</button>}
      {!!repair.length&&<button onClick={()=>void rebuild(repair.map(s=>paths[s.id])).catch(problem)}>修复异常索引 · {repair.length}</button>}
    </div>
    <div className="engineering-files project-content">
      {Object.entries({Sources:'原始数据',Workspace:'Codex 工作区',Models:'模型',Deliverables:'交付文件'}).map(([path,label])=>
        <FileBranch key={path} path={path} label={label} files={files} folders={catalog.folders} row={row} controls={controls}
          context={(e,dir)=>context(e,dir,true)} tools={path==='Sources'?tools:undefined}/>)}
    </div>
    {menu&&<FileMenu menu={menu} close={()=>popup(undefined)}/>}
    {image&&<Modal title={image.name} close={()=>preview(undefined)} wide>
      <img src={image.url} alt={image.name} style={{maxWidth:'100%',maxHeight:'70vh',objectFit:'contain'}}/>
    </Modal>}
    {settings&&<Modal title="工程设置 · 点云索引" close={()=>configure(false)} wide>
      <ScanLibrary p={base} paths={paths} items={all} rebuild={rebuild} settings={<div className="ls-line">
        <label><input type="checkbox" checked={catalog.settings.automatic} onChange={e=>void update({settings:{...catalog.settings,automatic:e.target.checked}}).catch(problem)}/>自动建立点云索引</label>
        <label>最大并行任务数 <select className="ls-field" value={catalog.settings.parallel}
          onChange={e=>void update({settings:{...catalog.settings,parallel:Number(e.target.value)}}).catch(problem)}>
          {[1,2,3,4].map(n=><option key={n}>{n}</option>)}</select></label>
        <small>关闭后仅在打开点云或手动重建时索引，已开始的任务会完成。</small>
      </div>} back={()=>configure(false)} append={()=>{configure(false);importScans(cloud?.id??'')}}
        refresh={async()=>{await refresh();reload()}} lock={lock}/>
    </Modal>}
    <div className="tree-actions">
      {project&&(naming?<form onSubmit={e=>{e.preventDefault();void run(save)}}>
        <input aria-label="模型名称" placeholder="模型名称" maxLength={150} autoFocus required value={name}
          onChange={e=>setName(e.target.value)} disabled={busy}/>
        <button disabled={blocked||!name.trim()}>保存</button>
        <button type="button" disabled={busy} onClick={()=>{rename(false);report('')}}>取消</button>
      </form>:<button disabled={blocked} title="另存当前模型到工程" aria-label="另存当前模型到工程" onClick={()=>{report('');rename(true)}}><Save/>另存模型</button>)}
    </div>
  </section>
  </div>
}
