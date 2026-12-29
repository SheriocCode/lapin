import { emptyDisplay, loadResult, setShown, shown, useDisplayProject, withResults } from './displayClouds'
import { inspectCloud } from './CloudProperties'
import { filterStations, restoreStations, useCloudOverlay } from './cloudOverlay'
import { useUi } from '@lapin/app/store'
import { useState, useEffect } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Eye, EyeOff, Focus, Box, CloudUpload, Folder, FolderOpen, FileCode2, FolderOutput, Save, RefreshCw } from 'lucide-react'
import { saveProject } from '@lapin/engine/files'
import { useSession } from '@lapin/engine/session'
import { isGuest } from '@lapin/engine/share'
import { desktop, managedModel, workingModel } from '../../../app/studioRecent'
import { studioFetch } from '../../../engine/studio'
import { api } from './runtime'
import { showAstra } from '../agentState'
import { Modal } from './common'
import { CloudTree } from './CloudTree'
import { openModel, showModel } from './projectSession'
import type { DirectDraft, EngineeringProject, Project } from './types'
import './projectModels.css'

interface Props {
  project?:EngineeringProject
  current?:Project
  active?:Project
  model?:DirectDraft
  visit:(group:Project,draft:string)=>void
  refresh:()=>Promise<void>
  importScans:(group:string,manage?:boolean)=>void
  processing?:boolean
  disabled:boolean
}

export function ProjectModels(props:Props) {
  const {project,current,active,model:mounted,visit,refresh,importScans,disabled}=props
  const [naming,rename] = useState(false)
  const [name,setName] = useState('')
  const [busy,lock] = useState(false)
  const [error,report] = useState('')
  const connected = useSession(s=>s.connected)
  const model = managedModel(useSession(s=>s.doc?.path),project?.models??[])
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
  const cloud=active??current
  const base=cloud??emptyDisplay
  const display=useDisplayProject(base)
  const draft=mounted?.id
  const in3d=useUi(s=>s.view==='3d')
  const saved=useCloudOverlay(s=>s.returnView)
  useCloudOverlay(s=>s.layers)
  useCloudOverlay(s=>s.visibility)
  const results=useCloudOverlay(s=>s.results)
  const visible=shown(display,draft)
  const output=(name:string)=>results?.project===base.id?results.items.find(s=>s.output===name):undefined
  const latest=workingModel(cloud)
  const [files,list]=useState<string[]>([])
  const [generation,reload]=useState(0)
  const running=props.processing||cloud?.direct?.some(d=>['preparing','modeling','checking'].includes(d.status))
  const runs=cloud?.direct?.map(d=>d.id+':'+d.status).join(',')
  useEffect(()=>{
    if(!project)return
    const controller=new AbortController()
    const signal=controller.signal
    const read=()=>api<string[]>('engineering/files',{id:project.id},signal)
      .then(result=>{if(!signal.aborted)list(result)})
      .catch(e=>{if(!signal.aborted)report(e.message)})
    void read()
    const timer=running||results?.items.length?setInterval(read,5000):undefined
    return ()=>{clearInterval(timer);controller.abort()}
  },[project?.id,runs,generation,running,cloud?.dialogue?.length,results?.items.length])
  function reveal(name:string){
    void run(async()=>{await api('engineering/reveal',{id:project?.id,name})})
  }
  function copy(name:string,target:'delivery'){
    void run(async()=>{
      await api('engineering/copy',{id:project?.id,name,target})
      await refresh()
      reload(i=>i+1)
    })
  }
  function resultControls(names:string[],folder=false){
    if(!project||!names.length)return null
    const id=project.id
    const seen=names.every(n=>visible.has(output(n)?.id??''))
    const name=names[0]
    function show(solo:boolean){
      void run(async()=>{
        const ids=shown(withResults(base),draft)
        const scans=[]
        for(const file of names){
          const source=output(file)??await loadResult(id,base,file)
          if(seen&&!solo)ids.delete(source.id);else ids.add(source.id)
          scans.push(source)
        }
        const p=withResults(base)
        if(solo)filterStations(p,draft,scans,display)
        else setShown(p,ids)
      })
    }
    return <>
      {!folder&&<button title="仅显示此结果" aria-label={'仅显示 '+name} disabled={blocked||!in3d} onClick={()=>show(true)}><Focus/></button>}
      <button title={!in3d?'请切到三维视图':seen?'隐藏':'按文件坐标显示，不复制原件'} disabled={blocked||!in3d} aria-pressed={seen}
        aria-label={folder?'切换工作区目录 '+name:'显示 '+name} onClick={e=>{e.preventDefault();show(false)}}>{seen?<Eye/>:<EyeOff/>}</button>
      {!folder&&output(name)&&<button title="查看点云属性" aria-label={'属性 '+name} onClick={()=>inspectCloud(base.id,output(name)!.id)}><FolderOpen/></button>}
    </>
  }
  function deliver(name?:string){
    if(!name||!project)return null
    return <button className="file-copy" disabled={blocked} title="复制已保存的模型到交付文件" aria-label={'交付 '+name}
      onClick={()=>copy('Models/'+name,'delivery')}><FolderOutput/></button>
  }
  function heading(label:string,path:string,count?:number){
    return <summary title={path}>{label}{count!==undefined&&<small>{count}</small>}
      {desktop&&project&&<button className="folder-location" aria-label={'打开 '+path} title={'在文件夹中打开 '+path}
        onClick={e=>{e.preventDefault();reveal(path)}}><FolderOpen/></button>}
    </summary>
  }
  const managed=new Set([...Object.values(project?.paths??{}),...project?.images?.map(file=>'Sources/Images/'+file)??[],
    ...project?.models.map(file=>'Models/'+file)??[]])
  const extras=files.filter(file=>!managed.has(file)&&!/^Models\/[^/]+\.lapin\.bak$/i.test(file))
  function folder(path:string){return extras.filter(file=>file.startsWith(path+'/'))}
  const work=folder('Workspace'),delivery=folder('Deliverables')

  return <div className="project-workspace" data-no-i18n><section className="engineering-models" data-no-i18n aria-label="工程目录">
    <div className="engineering-heading">
      <Folder size={16}/><b title={project?.name}>{project?.name??'本机项目'}</b>
      <button aria-label="刷新目录" title="刷新目录" disabled={busy} onClick={()=>void run(async()=>{await api('refresh',{});await refresh();reload(i=>i+1)})}><RefreshCw/></button>
      {desktop&&<button title="在新窗口打开工程中心" aria-label="在新窗口打开工程中心" disabled={busy}
        onClick={()=>void run(()=>invoke<void>('studio_home'))}><FolderOpen/></button>}
    </div>
    {error&&<p role="alert">{error}</p>}
    <div className="engineering-files project-content">
      <details open>{heading('原始数据','Sources')}
        <Images key={project?.id} project={project} report={report}/>
        <Directory path="Sources" files={folder('Sources')} reveal={reveal}/>
        {cloud?<CloudTree project={cloud} paths={project?.paths} reveal={reveal} disabled={blocked}
          manage={()=>importScans(cloud.id,true)} append={()=>importScans(cloud.id)} visit={()=>visit(cloud,'')}/>:
          <button disabled={blocked} onClick={()=>importScans('')}><CloudUpload/>导入点云</button>}
      </details>
      {project&&<details open>{heading('Codex 工作区','Workspace',work.length)}
        {!cloud&&saved?.project===base.id&&<button onClick={()=>restoreStations(base.id)}>恢复组合</button>}
        <Directory path="Workspace" controls={resultControls} files={work} reveal={reveal} copy={blocked?undefined:copy}/>
      </details>}
      <details open>{heading('模型','Models')}
        {!latest&&!project?.models.length&&<p>暂无模型</p>}
        {latest&&cloud&&<div className="project-item"><button className="model-file" aria-current={mounted?.id===latest.id} disabled={blocked}
          onClick={()=>mounted?.id===latest.id?showAstra():visit(cloud,latest.id)}><Box/><b title={latest.modelFile}>{latest.modelFile??"工作模型"}</b>
          <small>{mounted?.id===latest.id?'工作模型 · 当前':'工作模型'}</small></button>{deliver(latest.modelFile)}</div>}
        {project?.models.filter(file=>file!==latest?.modelFile).map(file=><div className="project-item" key={file}><button className="model-file" title={file} disabled={blocked} aria-current={file===model}
          onClick={()=>void run(()=>openModel(project,file))}><Box/><b>{file}</b></button>{deliver(file)}</div>)}
        <Directory path="Models" files={folder('Models')} reveal={reveal}/>
      </details>
      {project&&<details open>{heading('交付文件','Deliverables',delivery.length)}
        <Directory path="Deliverables" files={delivery} reveal={reveal}/>
      </details>}
    </div>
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

const cloudPath=(name:string)=>/\.(las|laz|ply|xyz|pts|e57)$/i.test(name)
function Directory({path,files,reveal,copy,controls}:{controls?:(names:string[],folder?:boolean)=>React.ReactNode;path:string;files:string[];reveal:(name:string)=>void;copy?:(name:string,target:'delivery')=>void}){
  const folders=new Map<string,string[]>(),leaves:string[]=[]
  for(const file of files){
    const rest=file.slice(path.length+1)
    if(!rest.includes('/')){leaves.push(file);continue}
    const dir=rest.split('/')[0]
    if(!folders.has(dir))folders.set(dir,[])
    folders.get(dir)!.push(file)
  }
  return <>
    {Array.from(folders,([dir,children])=><details key={dir} open={files.length<12}>
      <summary>{dir}<small>{children.length}</small>{controls?.(children.filter(cloudPath),true)}</summary>
      <Directory path={path+'/'+dir} files={children} reveal={reveal} copy={copy} controls={controls}/>
    </details>)}
    {leaves.map(file=>{
      const scan=/\.(las|laz|ply|xyz|pts|e57)$/i.test(file)
      const label='复制到交付文件'
      return <div className="project-item" key={file}><button className="model-file" title={'在文件夹中定位 '+file} onClick={()=>reveal(file)}>
      <FileCode2/><span>{file.slice(path.length+1)}</span>
    </button>
    {scan&&controls?controls([file]):copy&&<button className="file-copy" title={label} aria-label={label+' '+file} onClick={()=>copy(file,'delivery')}>
      {scan?<CloudUpload/>:<FolderOutput/>}
    </button>}</div>})}
  </>
}

function Images({project,report}:{project?:EngineeringProject;report:(message:string)=>void}){
  const [preview,setPreview]=useState<{name:string;url:string}>()
  useEffect(()=>()=>{if(preview)URL.revokeObjectURL(preview.url)},[preview])
  if(!project?.images?.length)return null
  return <>
    <details><summary>图片 · {project.images.length}</summary>
      {project.images.map(file=><button key={file} className="model-file" onClick={async()=>{
        try{
          const res=await studioFetch('/api/engineering/image',{method:'POST',headers:{'X-Lapin-Studio':'1','Content-Type':'application/json'},
            body:JSON.stringify({id:project.id,file})})
          if(!res.ok)throw Error('无法读取图片，请刷新目录。')
          setPreview({name:file,url:URL.createObjectURL(await res.blob())})
        }catch(e){report((e as Error).message)}
      }}><span className="ls-ell">{file}</span></button>)}
    </details>
    {preview&&<Modal title={preview.name} close={()=>setPreview(undefined)} wide>
      <img src={preview.url} alt={preview.name} style={{maxWidth:'100%',maxHeight:'70vh',objectFit:'contain'}}/>
    </Modal>}
  </>
}
