import { useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { getVersion } from '@tauri-apps/api/app'
import { CheckCircle2, Download, RefreshCw } from 'lucide-react'

type Release = {version:string; size:number}
type Phase = 'idle'|'checking'|'available'|'current'|'saving'|'saved'|'error'

export function StudioUpdates(){
  const [phase,setPhase]=useState<Phase>('idle')
  const [version,setVersion]=useState('')
  const [release,setRelease]=useState<Release>()
  const [message,setMessage]=useState('')
  const busy=phase==='checking'||phase==='saving'
  async function check(){
    setPhase('checking')
    setMessage('')
    try{
      setVersion(await getVersion())
      const next=await invoke<Release|null>('studio_check_update')
      setRelease(next??undefined)
      setPhase(next?'available':'current')
    }catch(e){setMessage(String(e));setPhase('error')}
  }
  async function download(portable:boolean){
    if(!release||busy)return
    setPhase('saving')
    try{
      const path=await invoke<string>('studio_download_update',{version:release.version,portable})
      setMessage('已校验 SHA-256，文件保存在 '+path+'。请先保存工程并关闭所有 Studio 窗口，再'+(portable?'完整解压至新目录。':'运行安装程序。'))
      setPhase('saved')
    }catch(e){setMessage(String(e));setPhase('error')}
  }
  return <div className="lp-studio-updates" aria-label="软件更新">
    <span>Lapin Studio{version&&' '+version}</span>
    <button type="button" className="btn" disabled={busy} onClick={()=>void check()} title="从 GitHub Releases 检查 Windows x64 正式版">
      <RefreshCw size={14}/>{phase==='checking'?'正在检查…':'检查更新'}
    </button>
    {phase==='available'&&release&&<>
      <strong>发现新版本 {release.version}</strong>
      <button type="button" className="btn" onClick={()=>void download(false)}><Download size={14}/>下载安装包 · {Math.ceil(release.size/1048576)} MB</button>
      <button type="button" className="btn" onClick={()=>void download(true)}>下载便携版</button>
    </>}
    <span role={phase==='error'?'alert':'status'}>
      {phase==='current'&&<><CheckCircle2 size={14}/>已是最新版本</>}
      {phase==='saving'&&'正在从 GitHub 下载并校验，请保持此窗口打开…'}
      {(phase==='saved'||phase==='error')&&message}
    </span>
  </div>
}
