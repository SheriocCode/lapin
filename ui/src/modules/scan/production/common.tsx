import { useEffect, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'

export function Modal({title,close,children,wide=false}:{title:string;close:()=>void;children:ReactNode;wide?:boolean}) {
  const ref=useRef<HTMLDialogElement>(null)
  useEffect(()=>{
    const d=ref.current!
    d.showModal()
    return ()=>d.close()
  },[])
  return <dialog ref={ref} className={'ls-modal'+(wide?' wide':'')} onCancel={e=>{e.preventDefault();close()}} onClick={e=>{if(e.target===ref.current) close()}}>
    <div><header><strong>{title}</strong><button title="关闭" aria-label="关闭" className="ls-icon" onClick={close}><X/></button></header>{children}</div>
  </dialog>
}
