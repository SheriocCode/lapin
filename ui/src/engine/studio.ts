// The session address is provided only to the embedded Tauri app over IPC.
let base = ''
export function bindStudio(address: string) {
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/[0-9a-f-]{36}$/.test(address)) throw Error('工程服务地址无效')
  base = address
}
export function studioUrl(path:string) {
  if (!path.startsWith('/api/')) throw Error('工程请求地址无效')
  return base + path
}
export function studioFetch(path:string, init?:RequestInit) {
  if (!base) return fetch(path,init)
  return fetch(studioUrl(path),{...init,mode:'cors',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'})
}
export async function checkStudioClose() {
  if (!base) return
  const res=await studioFetch('/api/desktop/can-close',{method:'POST',headers:{
    'X-Lapin-Studio':'1','Content-Type':'application/json'},body:'{}',signal:AbortSignal.timeout(10000)}).catch(async()=>{
    const {confirm}=await import('@tauri-apps/plugin-dialog')
    if (await confirm('无法连接工程服务，正在运行的任务可能中断。仍要关闭窗口吗？',
      {title:'Lapin',kind:'warning',okLabel:'关闭窗口',cancelLabel:'取消'})) return null
    throw Error('已取消关闭。')
  })
  if (!res) return
  if (!res.ok) throw Error((await res.json()).error || '工程暂时无法关闭。')
}
export async function downloadVersion(event:{preventDefault():void},path:string) {
  if (!base) return
  event.preventDefault()
  try {
    const res=await studioFetch(path)
    if (!res.ok) throw Error('正式版本不可用。')
    const a=document.createElement('a')
    a.href=URL.createObjectURL(await res.blob())
    a.download=path.split('/').pop()!
    a.click()
    setTimeout(()=>URL.revokeObjectURL(a.href),60000)
  } catch (e) { window.alert(String(e)) }
}
