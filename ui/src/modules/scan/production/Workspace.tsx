import { useRef, useState } from 'react'
import { CloudUpload } from 'lucide-react'
import { ScanLibrary } from './ScanLibrary'
import { summaryOf } from './scanSources'
import { Modal } from './common'
import { api } from './runtime'
import type { StudioState } from './types'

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
    <ScanLibrary p={managed} refresh={refresh} lock={lock} back={close}
      append={()=>{setTarget(managed.id);setLibrary(undefined);setFiles([]);setError('')}}/>
  </Modal>
  return <Modal title={target?"追加点云":"新建点云项目"} close={()=>{if(!busy)close()}} wide>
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
    </div>
  </Modal>
}
