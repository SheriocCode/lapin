import { useEffect, useRef, useState } from 'react'
import { t } from '../i18n'
import { invoke } from '@tauri-apps/api/core'
import { ArrowLeft, ArrowRight, Folder, FolderPlus, LoaderCircle, RefreshCw, Search, Star } from 'lucide-react'
import type { Library, OpenRequest } from '../app/studioRecent'
import type { ProjectTemplate } from './templates'
import { activeInLibrary, recent, remember, setLibrary as updateLibrary } from '../app/studioRecent'
import { startFinished } from '../app/safeMode'
import { flushUserSettings } from '../app/userSettings'
import { StudioUpdates } from './StudioUpdates'
import { HomeAstra } from '../modules/scan/production/AstraConnection'
import '../app/projectWindow.css'

interface Props {
  hasWorkspace:boolean
  onResume:()=>void
  initial:Library
  connected:boolean
  choices:ProjectTemplate[]
}
export function StudioLibrary({initial,connected,choices,hasWorkspace,onResume}:Props){
  const [library,setLibrary]=useState(initial)
  const [query,search]=useState('')
  const [name,setName]=useState('')
  const [template,select]=useState('')
  const [busy,setBusy]=useState('')
  const [error,setError]=useState(initial.error||'')
  const progress=useRef<HTMLDialogElement>(null)
  const opened=activeInLibrary(library)
  async function changeFolder(reset=false){
    setBusy('切换目录')
    try{
      if(await invoke<boolean>('studio_change_folder',{reset})){
        setError('')
        search('')
        setName('')
        await refresh()
      }
    }catch(e){setError(String(e))}
    finally{setBusy('')}
  }
  useEffect(()=>{
    if(hasWorkspace)void refresh()
  },[hasWorkspace])
  async function refresh(){
    try{
      const next=await invoke<Library>('studio_library')
      updateLibrary(next)
      setLibrary(next)
      if(next.error)setError(next.error)
    }
    catch(e){setError(String(e))}
  }
  async function open(n:string,create=false){
    if(!n||busy||!connected||!library.folder)return
    if(!create && n===opened){
      onResume()
      return
    }
    if(create && library.names.some(name=>name.toLowerCase()===n.toLowerCase())){
      setError('工程已存在，请换一个名称。')
      return
    }
    if(hasWorkspace){
      const request:OpenRequest={name:n,create,template:create?template:undefined,folder:library.folder}
      setBusy(n)
      setError('')
      try{
        await flushUserSettings()
        await invoke('studio_home',{request})
      }catch(e){setError(String(e))}
      finally{setBusy('')}
      return
    }
    progress.current?.showModal()
    setError('')
    setBusy(n)
    try{
      await invoke('studio_open',{name:n,create,expectedFolder:library.folder})
    }catch(e){
      progress.current?.close()
      setBusy('')
      setError(String(e))
      await refresh()
      return
    }
    sessionStorage.setItem('studio.opening',n)
    if(create&&template)sessionStorage.setItem('studio.newTemplate',template)
    else sessionStorage.removeItem('studio.newTemplate')
    startFinished()
    await flushUserSettings()
    location.reload()
  }
  const rows=library.names.filter(n=>n.toLowerCase().includes(query.trim().toLowerCase()))
    .map(n=>({n,...recent(library.folder,n)}))
    .sort((a,b)=>Number(!!b.pinned)-Number(!!a.pinned)||(b.time||0)-(a.time||0)||a.n.localeCompare(b.n,'zh'))
  return <section id="studio-library" className="lp-project-start lp-library" data-no-i18n>
        <header><h2>我的工程 <small>{library.names.length}{hasWorkspace && ' · 其他工程在新窗口打开'}</small></h2>
          <label><Search size={15}/><input type="search" aria-label="搜索工程" placeholder="搜索工程" value={query}
            onChange={e=>search(e.target.value)} onKeyDown={e=>{
              if(e.key==='Escape')search('')
              if(e.key==='Enter'&&rows.length===1)void open(rows[0].n)
            }}/></label>
          <button className="icon" aria-label="刷新工程列表" title="刷新工程列表" disabled={!!busy} onClick={()=>{setError('');void refresh()}}><RefreshCw size={16}/></button>
        </header>
        <form onSubmit={e=>{e.preventDefault();void open(name.trim(),true)}}>
          <input required maxLength={120} aria-label="新工程名称" placeholder="输入新工程名称" value={name}
            onChange={e=>setName(e.target.value)} disabled={!!busy}/>
          <select aria-label="新工程模板" value={template} onChange={e=>select(e.target.value)} disabled={!!busy}>
            <option value="">空白工程</option>
            {choices.map(c=><option key={c.id} value={c.id}>{t(c.label)}</option>)}
          </select>
          <button className="btn lp-create" disabled={!connected||!!busy||!name.trim()||!library.folder}><FolderPlus size={16}/>新建工程</button>
        </form>
        <dialog ref={progress} onCancel={e=>e.preventDefault()}><LoaderCircle size={16}/> 正在打开 {busy}…</dialog>
        {error&&<p role="alert">{error}</p>}
        <div className="lp-project-rows">
          {rows.map(({n,pinned,label,time})=><article key={n}>
            <button className="icon" disabled={!!busy} aria-label={(pinned?'取消置顶 ':'置顶 ')+n} aria-pressed={!!pinned}
              onClick={()=>{remember(library.folder,n,{pinned:!pinned});setLibrary({...library})}}>
              <Star size={16} fill={pinned?'currentColor':'none'}/>
            </button>
            <button aria-current={opened===n || undefined} disabled={!connected||!!busy} onClick={()=>void open(n)} title={n}>
              <Folder size={18}/><strong>{n}</strong>
              <small>{opened===n?'返回当前工程':time?(label||'最近打开')+' · '+new Date(time).toLocaleDateString('zh-CN'):'打开工程'}</small>
              {opened===n?<ArrowLeft size={16}/>:<ArrowRight size={16}/>}
            </button>
          </article>)}
          {!rows.length&&<p className="muted">{library.names.length?'未找到匹配的工程':'还没有工程，输入名称即可新建。'}</p>}
        </div>
        <div className="lp-directory"><Folder size={14}/>{library.folder||'工程目录不可用'}</div>
        <div className="lp-studio-updates">
          <HomeAstra/>
          {library.folderLocked ? <span>目录由 LAPIN_PROJECTS_ROOT 指定</span> : <>
            <button className="btn" disabled={!!busy} onClick={()=>void changeFolder()}>更改目录</button>
            <button className="btn" disabled={!!busy} onClick={()=>void changeFolder(true)}>恢复默认目录</button>
            <span>仅切换工程列表，已有文件保留在原处。</span>
          </>}
        </div>
        {library.edition==='release' && <StudioUpdates/>}
  </section>
}
