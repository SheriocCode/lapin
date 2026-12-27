import { useEffect, useRef, useState } from 'react'
import { ArrowRight } from 'lucide-react'
import { Modal } from './common'
import { api, count } from './runtime'
import type { InputSet, Project } from './types'

type Approval={token:string;deadline:number}
type Props={p:Project;set:InputSet;allowed:string[];goal:string;disabled:boolean;delivered:(id:string)=>void}

// This control only appears with a server-installed local producer. It never
// reuses the single-scan CLI submit path or the local file-check permission.
export function MultiConsent(props:Props){
  const [open,show]=useState(false)
  const {set,allowed,goal,disabled}=props
  return <>
    <button className="ls-btn primary full" disabled={disabled||!goal.trim()||allowed.length!==set.items.length}
      onClick={()=>show(true)}>核对本次委托 · {set.items.length} 份<ArrowRight/></button>
    {open&&<ConsentDialog {...props} close={()=>show(false)}/>}
  </>
}

function ConsentDialog({p,set,allowed,goal,disabled,delivered,close}:Props&{close:()=>void}){
  const [checked,choose]=useState<string[]>([])
  const [approval,save]=useState<Approval>()
  const [busy,wait]=useState(false)
  const [error,report]=useState('')
  const pending=useRef<AbortController|null>(null)
  const current=useRef<Approval|undefined>(undefined)
  const live=useRef(true)
  const project=p.id
  function revoke(item:Approval){
    return api('direct/multi/revoke',{project,token:item.token}).catch(()=>{})
  }
  useEffect(()=>{
    live.current=true
    return ()=>{
      live.current=false
      pending.current?.abort()
      if(current.current)void revoke(current.current)
    }
  },[project])
  useEffect(()=>{
    if(!approval||busy)return
    const timer=setTimeout(()=>{
      current.current=undefined
      save(undefined);choose([]);report('本次确认已过期，请重新勾选。')
    },Math.max(0,approval.deadline-Date.now()))
    return ()=>clearTimeout(timer)
  },[approval,busy])
  async function submit(){
    if(pending.current||disabled)return
    const cancel=pending.current=new AbortController()
    wait(true);report('')
    try{
      if(approval){
        const {id}=await api<{id:string}>('direct/multi/launch',{project,token:approval.token},cancel.signal)
        current.current=undefined
        if(live.current)delivered(id)
      }else{
        const selection=set.items.filter(i=>checked.includes(i.id)).map(({id,role,digest,revision})=>({id,role,digest,revision}))
        const item=await api<Approval>('direct/multi/authorize',{project,inputSet:set.id,goal,scope:'multi-draft',confirm:true,selection})
        if(!live.current){void revoke(item);return}
        current.current=item
        save(item)
      }
    }catch(e){
      if(!live.current)return
      if(current.current)void revoke(current.current)
      current.current=undefined
      save(undefined);choose([]);report((e as Error).message)
    }finally{
      pending.current=null
      if(live.current)wait(false)
    }
  }
  return <Modal title="确认多源委托" close={close}>
    <div className="ls-modalBody ls-inputs">
      <b>{p.name} · {set.name}</b>
      <p>{goal}</p>
      <small>仅限本机程序读取所列点云副本并生成待审稿。不会调用外部模型。修改资料范围请返回清单。</small>
      <div className="ls-library-list ls-scroll">
        {set.items.map(i=><label className="ls-line ls-input-file" key={i.id}>
          <input type="checkbox" aria-label={'允许使用 '+i.file} checked={checked.includes(i.id)}
            disabled={busy||!!approval||!allowed.includes(i.id)}
            onChange={e=>choose(e.target.checked?[...checked,i.id]:checked.filter(id=>id!==i.id))}/>
          <span className="ls-flex ls-ell" title={i.file}>{[i.group,i.label,i.file].filter(Boolean).join(' / ')}</span>
          <small>{i.role==='primary'?'主点云':'参照'} · {count(i.points??0)} 点 · 修订 {i.revision}</small>
        </label>)}
      </div>
      {error&&<p role="alert">{error}</p>}
      <small role="status">{approval?(busy?'正在准备资料并创建本机草稿…':'已确认本次范围，5 分钟内有效，仅可启动一次。'):
        '已勾选 '+checked.length+' / '+set.items.length+' 份，须逐份确认。'}</small>
      <div className="ls-line">
        <button className="ls-btn" onClick={close}>{approval?(busy?'取消委托':'撤销授权'):'取消'}</button>
        <button className="ls-btn primary ls-push" disabled={busy||disabled||checked.length!==set.items.length}
          onClick={()=>void submit()}>{approval?'开始本机建模':'确认本次范围'}</button>
      </div>
    </div>
  </Modal>
}
