import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { ChevronRight, Folder } from 'lucide-react'
import { createPortal } from 'react-dom'
import { api } from './runtime'
import { indexing } from './scanSources'
import type { ScanSource } from './types'

type Settings={automatic:boolean;parallel:number}
type Catalog={files:string[];folders:string[];items:ScanSource[];settings:Settings;queued:string[]}
const empty:Catalog={files:[],folders:[],items:[],settings:{automatic:true,parallel:2},queued:[]}

export function useCatalog(id:string|undefined,report:(error:string)=>void){
  const [catalog,set]=useState(empty)
  const [generation,reload]=useState(0)
  const revision=useRef(0)
  const refresh=()=>reload(n=>n+1)
  async function update(args:{settings?:Settings;rebuild?:string[]}){
    const ticket=++revision.current
    const data=await api<Catalog>('engineering/catalog',{id,...args})
    if(ticket===revision.current)set(data)
    refresh()
  }
  useEffect(()=>{
    if(!id)return
    const controller=new AbortController()
    let timer:ReturnType<typeof setTimeout>
    async function read(){
      const ticket=revision.current
      let delay=4000
      try{
        const data=await api<Catalog>('engineering/catalog',{id},controller.signal)
        if(!controller.signal.aborted&&ticket===revision.current)set(data)
        if(data.queued.length||data.items.some(indexing))delay=650
      }catch(e){if(!controller.signal.aborted)report((e as Error).message)}
      if(!controller.signal.aborted)timer=setTimeout(read,delay)
    }
    void read()
    return ()=>{controller.abort();clearTimeout(timer)}
  },[id,generation])
  return {catalog,refresh,update}
}

export type Action={label:string;run:()=>void;disabled?:boolean}
export type Popup={x:number;y:number;actions:Action[]}
export function FileMenu({menu,close}:{menu:Popup;close:()=>void}){
  const ref=useRef<HTMLDivElement>(null)
  useLayoutEffect(()=>{
    const el=ref.current!
    const rect=el.getBoundingClientRect()
    el.style.left=Math.max(4,Math.min(menu.x,innerWidth-rect.width-4))+'px'
    el.style.top=Math.max(4,Math.min(menu.y,innerHeight-rect.height-4))+'px'
    el.querySelector<HTMLButtonElement>('button:enabled')?.focus()
    function outside(e:Event){if(!el.contains(e.target as Node))close()}
    function key(e:KeyboardEvent){
      if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close()}
      if(e.key==='ArrowDown'||e.key==='ArrowUp'){
        e.preventDefault()
        const buttons=Array.from(el.querySelectorAll<HTMLButtonElement>('button:enabled'))
        buttons.at((buttons.indexOf(document.activeElement as HTMLButtonElement)+(e.key==='ArrowUp'?-1:1))%buttons.length)?.focus()
      }
    }
    document.addEventListener('pointerdown',outside,true)
    document.addEventListener('focusin',outside,true)
    document.addEventListener('keydown',key,true)
    window.addEventListener('blur',close)
    return ()=>{
      document.removeEventListener('pointerdown',outside,true)
      document.removeEventListener('focusin',outside,true)
      document.removeEventListener('keydown',key,true)
      window.removeEventListener('blur',close)
    }
  },[menu])
  return createPortal(<div className="engineering-menu" role="menu" ref={ref} data-no-i18n>
    {menu.actions.map(a=><button key={a.label} role="menuitem" disabled={a.disabled} onClick={()=>{close();a.run()}}>{a.label}</button>)}
  </div>,document.body)
}

const order=new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'})
export function FileBranch({path,label,files,folders,tools,row,controls,context}:{
  path:string;label:string;files:string[];folders:string[];tools?:ReactNode
  row:(name:string)=>ReactNode
  controls:(names:string[],folder:string)=>ReactNode
  context:(event:MouseEvent,path:string)=>void
}){
  const [query,search]=useState('')
  const term=query.trim().toLowerCase()
  const under=(name:string)=>name.startsWith(path+'/')
  const matches=(name:string)=>under(name)&&name.slice(path.length+1).toLowerCase().includes(term)
  const all=files.filter(under)
  const visible=all.filter(matches).sort(order.compare)
  const dirs=folders.filter(matches)
  function branch(prefix:string,title:string,items:string[],depth:number):ReactNode{
    const start=prefix.length+1
    const children=new Set<string>(),leaves:string[]=[]
    for(const file of items){
      const slash=file.indexOf('/',start)
      if(slash<0)leaves.push(file)
      else children.add(file.slice(0,slash))
    }
    for(const dir of dirs)if(dir.startsWith(prefix+'/')&&!dir.slice(start).includes('/'))children.add(dir)
    return <details key={prefix+(depth&&term?'?':'')} open={!depth||!!term||items.length<=10}>
      <summary title={prefix} onContextMenu={e=>context(e,prefix)}>
        <ChevronRight className="branch-arrow"/>{!!depth&&<Folder/>}<b>{title}</b>
        <small>{!depth&&term?items.length+'/'+all.length:items.length}</small>
        <span className="branch-tools">{!depth&&tools}{controls(items,prefix)}</span>
      </summary>
      {!depth&&<input type="search" className="scan-search" placeholder={'搜索'+label} aria-label={'搜索'+label}
        value={query} onChange={e=>search(e.target.value)}/>}
      {!depth&&term&&!items.length&&!children.size&&<p>没有匹配的文件或目录</p>}
      {Array.from(children).sort(order.compare).map(dir=>branch(dir,dir.slice(start),items.filter(n=>n.startsWith(dir+'/')),depth+1))}
      {leaves.map(row)}
    </details>
  }
  return branch(path,label,visible,0)
}
