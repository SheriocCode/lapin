import { useEffect, useRef, type ReactNode, type CSSProperties } from 'react'
import { Check, Sparkles, X } from 'lucide-react'
import type { Agent, RunStatus } from './types'
import { states } from './runtime'

export function Status({status,mini=false}:{status:RunStatus;mini?:boolean}) {
  const [text,Icon,color]=states[status]
  return <span title={text} className={'ls-status '+color+(mini?' mini':'')}><Icon className={status==='running'?'ls-spin':''} size={mini?14:13}/>{!mini&&text}</span>
}
export function Modal({title,close,children,wide=false}:{title:string;close:()=>void;children:ReactNode;wide?:boolean}) {
  const ref=useRef<HTMLDialogElement>(null)
  useEffect(()=>{
    const d=ref.current!
    d.showModal()
    return ()=>d.close()
  },[])
  return <dialog ref={ref} className={'ls-modal'+(wide?' wide':'')} onCancel={e=>{e.preventDefault();close()}} onClick={e=>{if(e.target===ref.current) close()}}>
    <div><header><strong>{title}</strong><button title="关闭" className="ls-icon" onClick={close}><X/></button></header>{children}</div>
  </dialog>
}
export function RoleMark({agent,size=26}:{agent?:Agent;size?:number}) {
  const c=agent?.color||'#66e4ca'
  return <span className="ls-rolemark" style={{'--agent':c,width:size,height:size} as CSSProperties}>
    <svg viewBox="0 0 24 24" width={size*.66} height={size*.66} stroke={c} fill="none" strokeWidth={1.65} strokeLinejoin="round" strokeLinecap="round">
      {agent?.id==='survey'?<path d="M3 9V4h5M16 4h5v5M3 15v5h5m8 0h5v-5M5 12h14M12 8v8"/>:
        agent?.id==='architect'?<path d="m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5M12 12v10"/>:
        agent?.id==='structure'?<path d="M4 4h16v3H4zM6 7v13h3V7m6 0v13h3V7M4 20h16"/>:
        agent?.id==='quality'?<path d="M12 2 3 6v6q1 6 9 10 8-4 9-10V6zM8 12l3 3 5-6"/>:
        agent?.id==='lead'?<path d="m12 2 9 5-9 5-9-5zM3 12l9 5 9-5M3 17l9 5 9-5"/>:
        <Sparkles/>}
    </svg></span>
}
export function Toggle({value,set,label}:{value:boolean;set:(v:boolean)=>void;label:string}) {
  return <button type="button" role="checkbox" aria-label={label} aria-checked={value} className={'ls-toggle'+(value?' on':'')} onClick={()=>set(!value)}>{value&&<Check size={12}/>}</button>
}
