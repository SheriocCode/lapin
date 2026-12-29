import { useEffect, useState } from 'react'
import { api, count, dateTime } from './runtime'
import { sourcesOf, sourceState } from './scanSources'
import type { InputSet, Project, ScanIdentity } from './types'

type Catalog={sets:InputSet[]}

function change(p:Project,item:ScanIdentity){
  const now=sourcesOf(p).find(s=>s.id===item.id)
  if(!now)return '已解除关联'
  if(!now.available||now.error||!now.scan)return sourceState(now)
  if(item.file!==now.file)return '已重新关联'
  if(item.label!==now.label||item.group!==now.group)return '名称或分组已变'
  return item.revision!==(now.revision??0)?'资料已更新':''
}

function SnapshotRows({p,set}:{p:Project;set:InputSet}){
  return <>{set.items.map(s=><details className="ls-input-record" key={s.id}>
    <summary><b>{s.label||s.file}</b> · {s.group||'未分组'}
      {change(p,s)&&<span className="ls-warning"> · {change(p,s)}</span>}</summary>
    <small>{s.file} · {count(s.points??0)} 点 · {count(s.bytes)} 字节</small>
    <small>资料编号 {s.id} · 修订 {s.revision}</small><small>SHA-256　{s.digest}</small>
  </details>)}</>
}

export function AttachInputs({p,supported,busy,attach,disabled}:{
  p:Project;supported:boolean;busy:boolean;attach:(set?:string)=>void;disabled:boolean
}){
  const {sets,error,loaded,retry}=useInputs(p,supported)
  const [id,select]=useState('')
  const [confirmed,confirm]=useState(false)
  const current=sets.find(s=>s.id===id)
  const blocked=id?(!current?'请重新选择文件。':current.items.some(i=>change(p,i))?'文件已变化，请重新选择。':''):''
  return <>
    {supported&&(!loaded?error?<button className="ls-btn" onClick={retry}>{error} · 重试</button>:<small>正在读取资料清单…</small>:
      <label>关联资料
        <select className="ls-field full" aria-label="关联资料" disabled={busy} value={id}
          onChange={e=>{confirm(false);select(e.target.value)}}>
          <option value="">{p.file}</option>
          {sets.map(s=><option key={s.id} value={s.id}>{s.name} · {s.items.length} 份 · {dateTime(s.created)}</option>)}
        </select>
      </label>)}
    {current&&<div className="ls-inputs"><div className="ls-library-list ls-scroll"><SnapshotRows p={p} set={current}/></div></div>}
    <p>接入只在本机创建独立副本。记录你确认的资料关联，原工程保持不变。</p>
    {blocked?<p className="ls-warning">{blocked}</p>:<>
      <label className="ls-line"><input type="checkbox" disabled={busy} checked={confirmed} onChange={e=>confirm(e.target.checked)}/>确认工程与所选点云使用相同原点、朝向与米制坐标</label>
      <button className="ls-btn primary full" disabled={busy||!confirmed||disabled} onClick={()=>attach(current?.id)}>
        {busy?'正在核对资料并重开工程…':'关联点云并打开副本'}</button>
    </>}
  </>
}


function useInputs(p:Project,supported:boolean) {
  const [catalog,setCatalog]=useState<Catalog>()
  const [error,setError]=useState('')
  const [attempt,retry]=useState(0)
  useEffect(()=>{
    if(!supported)return
    const controller=new AbortController()
    setError('')
    api<Catalog>('direct/inputs',{project:p.id},controller.signal).then(data=>{
      if(!controller.signal.aborted)setCatalog(data)
    }).catch(e=>{if(!controller.signal.aborted)setError((e as Error).message)})
    return ()=>controller.abort()
  },[p.id,attempt,supported])
  return {sets:catalog?.sets??[],error,loaded:!!catalog,retry:()=>retry(n=>n+1)}
}

// Only consider an exact match, never the most recent unrelated selection.
export async function reconstructionInputs(p:Project,files:string[],signal:AbortSignal){
  const rows=sourcesOf(p).filter(s=>files.includes(s.id))
  if(!files.length||rows.length!==files.length||rows.some(s=>!s.scan||s.error||!s.available))
    throw Error('部分点云不可用，请检查左侧选中的文件。')
  const catalog=await api<Catalog>('direct/inputs',{project:p.id},signal)
  const current=catalog.sets.find(s=>s.items.length===files.length&&s.items.every(i=>files.includes(i.id)&&!change(p,i)))
  if(current)return current.id
  const saved=await api<InputSet>('direct/inputs/save',{project:p.id,name:'重建 · '+files.length+' 份点云',
    selection:rows.map(s=>({id:s.id,revision:s.revision??0}))},signal)
  return saved.id
}
