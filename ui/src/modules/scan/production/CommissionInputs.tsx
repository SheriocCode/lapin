import { useEffect, useRef, useState } from 'react'
import { Files, Folder, LockKeyhole } from 'lucide-react'
import { Modal } from './common'
import { api, count, dateTime } from './runtime'
import { groupedSources, sourcesOf, sourceState } from './scanSources'
import type { DirectDraft, InputSet, Project, ScanIdentity, ScanSource } from './types'

type Catalog={sets:InputSet[];trusted?:boolean;canCheck?:boolean}

function change(p:Project,item:ScanIdentity){
  const now=sourcesOf(p).find(s=>s.id===item.id)
  if(!now)return '已解除关联'
  if(!now.available||now.error||!now.scan)return sourceState(now)
  if(item.file!==now.file)return '已重新关联'
  if(item.label!==now.label||item.group!==now.group)return '名称或分组已变'
  return item.revision!==(now.revision??0)?'资料已更新':''
}

export function DraftInput({p,draft,inline=false}:{p:Project;draft:DirectDraft;inline?:boolean}){
  const item=draft.scanInput
  if(!item&&!draft.sourceHash)return null
  const title=(item?'委托时的主点云':'历史点云摘要')+(item&&change(p,item)?' · '+change(p,item):'')
  const body=<>
    {item&&<>
      {item.setName&&<p>清单 · {item.setName}</p>}
      <p>{[item.group,item.label,item.file].filter(Boolean).join(' / ')}</p>
      <small>资料编号 {item.id} · 仅主点云</small>
    </>}
    {draft.sourceHash?<small>SHA-256　{draft.sourceHash}</small>:<small>未完成文件核验</small>}
  </>
  return inline?<div className="ls-input-record"><b>{title}</b>{body}</div>:
    <details className="ls-taskDetail ls-input-record"><summary>{title}</summary>{body}</details>
}

// Key the owning task panel by project and task. Never inherit a previous
// project's consent, selection or delayed response.
export function useCommissionInputs(p:Project,creating:boolean,supported:boolean) {
  const [catalog,setCatalog]=useState<Catalog>()
  const [error,setError]=useState('')
  const [selected,select]=useState<string>()
  const [attempt,retry]=useState(0)
  useEffect(()=>{
    if(!creating||!supported)return
    const controller=new AbortController()
    setError('')
    api<Catalog>('direct/inputs',{project:p.id},controller.signal).then(data=>{
      if(!controller.signal.aborted)setCatalog(data)
    }).catch(e=>{if(!controller.signal.aborted)setError((e as Error).message)})
    return ()=>controller.abort()
  },[creating,p.id,attempt,supported])
  const sets=catalog?.sets??[]
  const current=selected===undefined?sets[0]:sets.find(s=>s.id===selected)
  const multi=current&&(current.items.length!==1||current.items[0].id!==p.id)
  const stale=current?.items.filter(item=>change(p,item)).length??0
  const blocked=supported&&!catalog?'正在读取委托资料…':
    multi?'当前清单仅保存在本机。直建只支持单份主点云，所选资料不会发送给 Astra。':
    stale?'主点云资料已变化，请重新核对清单。':
    !/\.laz$/i.test(p.file)?'本机可保存此清单。委托 Astra 建模需要 LAZ 主点云。':
    catalog?.trusted===false?'此工程的主点云未获本机直建授权。保存清单不会授予访问权限。':''
  function choose(set?:InputSet){
    select(set?.id??'')
    if(set&&!sets.some(s=>s.id===set.id))setCatalog({...catalog,sets:[set,...sets]})
  }
  return {supported,canCheck:!!catalog?.canCheck,current,sets,choose,blocked,stale,error,retry:()=>retry(n=>n+1),loaded:!!catalog}
}

export function CommissionInputs({p,inputs,reset}:{p:Project;inputs:ReturnType<typeof useCommissionInputs>;reset:()=>void}){
  const [open,setOpen]=useState(false)
  const {current,sets,error,stale,choose}=inputs
  const n=current?.items.length??1
  const points=current?.items.reduce((sum,item)=>sum+(item.points??0),0)??p.scan!.points
  return <div className="ls-summary ls-input-summary">
    <div className="ls-line"><Files size={15}/><b>委托资料</b><small className="ls-push">{n} 份 · {count(points)} 点</small></div>
    <span className="ls-ell" title={current?.name??p.file}>{current?.name??p.file}</span>
    {!!stale&&<small className="ls-warning">{stale} 份资料有变化，原清单已保留</small>}
    {!inputs.supported?<small>当前服务仅支持主点云。重启 pnpm dev 后可选择多份资料，未保存的改动会丢失。</small>:error?<div role="alert">{error}<button className="ls-btn" onClick={inputs.retry}>重试</button></div>:
      <div className="ls-line">
        <button className="ls-btn" disabled={!inputs.loaded} onClick={()=>setOpen(true)}>选择资料{sets.length?' · '+sets.length+' 份清单':''}</button>
        {current&&<button className="ls-btn flat" onClick={()=>{reset();choose()}}>仅用主点云</button>}
      </div>}
    {open&&<InputDialog canCheck={inputs.canCheck} p={p} sets={sets} initial={current} close={()=>setOpen(false)}
      apply={set=>{reset();choose(set);setOpen(false)}}/>}
  </div>
}

function LocalCheck({p,set,lock}:{p:Project;set:InputSet;lock:(busy:boolean)=>void}){
  const request=useRef<AbortController|null>(null)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [result,setResult]=useState('')
  const stale=set.items.some(item=>change(p,item))
  const size=set.items.reduce((sum,item)=>sum+item.bytes,0)
  useEffect(()=>()=>request.current?.abort(),[])
  async function run(){
    if(request.current||stale)return
    const controller=request.current=new AbortController()
    lock(true);setBusy(true);setResult('');setError('')
    try {
      const selection=set.items.map(({id,digest,revision})=>({id,digest,revision}))
      const result=await api<{files:number;points:number}>('direct/inputs/check',
        {project:p.id,inputSet:set.id,scope:'local-check',selection},controller.signal)
      setResult(result.files+' 份回读通过 · '+count(result.points)+' 点 · 已清理临时副本')
    } catch(e) {
      if(controller.signal.aborted)setResult('已请求取消核验，原清单保留。')
      else setError((e as Error).message)
    } finally {
      request.current=null
      lock(false);setBusy(false)
    }
  }
  return <div className="ls-input-check">
    <div className="ls-line">
      <small className="ls-flex">{stale?'资料已变化，请复制为新清单并重新核对。':
        '仅在本机临时复制 '+(size/1048576).toFixed(1)+' MiB，核验后清理。不调用 Astra。'}</small>
      {busy?<button className="ls-btn" onClick={()=>request.current?.abort()}>取消核验</button>:
        <button className="ls-btn" disabled={stale} onClick={()=>void run()}>本机核验</button>}
    </div>
    {busy?<small role="status">正在核对 {set.items.length} 份文件并回读副本…</small>:
      !stale&&result?<small role="status">{result}</small>:null}
    {error&&<p role="alert">{error}</p>}
  </div>
}

function InputDialog({p,sets,initial,close,apply,canCheck}:{p:Project;canCheck:boolean;sets:InputSet[];initial?:InputSet;close:()=>void;apply:(set:InputSet)=>void}){
  const [history,show]=useState(initial?.id??'')
  const [name,rename]=useState('')
  const [checked,check]=useState([p.id])
  const [query,search]=useState('')
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const snapshot=sets.find(s=>s.id===history)
  const all=sourcesOf(p)
  const selected=all.filter(s=>checked.includes(s.id))
  const ready=(s:ScanSource)=>!!s.scan&&!s.error&&s.available
  const invalid=checked.length-selected.filter(ready).length
  const filter=all.filter(s=>[s.label,s.file,s.group].some(v=>v?.toLowerCase().includes(query.trim().toLowerCase())))
  const items=snapshot?.items
  const points=items?items.reduce((n,s)=>n+(s.points??0),0):selected.reduce((n,s)=>n+(s.scan?.points??0),0)
  function toggle(list:ScanSource[],include:boolean){
    const ids=new Set(list.filter(ready).map(s=>s.id))
    check(old=>include?[...new Set([...old,...ids])]:old.filter(id=>!ids.has(id)))
  }
  async function save(){
    if(busy)return
    setBusy(true);setError('')
    try {
      const selection=selected.map(s=>({id:s.id,revision:s.revision??0}))
      apply(await api<InputSet>('direct/inputs/save',{project:p.id,name,selection}))
    } catch(e){setError((e as Error).message)}
    finally{setBusy(false)}
  }
  return <Modal title="委托资料" wide close={()=>{if(!busy)close()}}>
    <div className="ls-modalBody ls-inputs">
      <div className="ls-line">
        <b className="ls-ell ls-flex">{p.name}</b>
        <select className="ls-field" aria-label="查看清单" value={history} disabled={busy} onChange={e=>{show(e.target.value);setError('')}}>
          <option value="">新建清单</option>
          {sets.map(s=><option key={s.id} value={s.id}>{s.name} · {s.items.length} 份 · {dateTime(s.created)}</option>)}
        </select>
      </div>
      {snapshot?<><div className="ls-line"><LockKeyhole size={14}/>已保存 · {dateTime(snapshot.created)}<small className="ls-push">展开查看编号与内容摘要</small></div>
        <div className="ls-library-list ls-scroll">
          {snapshot.items.map(s=><details className="ls-input-record" key={s.id}>
            <summary><b>{s.label||s.file}</b> · {s.group||'未分组'} · {s.role==='primary'?'主点云':'参照'}
              {change(p,s)&&<span className="ls-warning"> · {change(p,s)}</span>}</summary>
            <small>{s.file} · {count(s.points??0)} 点 · {count(s.bytes)} 字节</small>
            <small>资料编号 {s.id} · 修订 {s.revision}</small><small>SHA-256　{s.digest}</small>
          </details>)}
        </div>
        {canCheck&&<LocalCheck key={snapshot.id} p={p} set={snapshot} lock={setBusy}/>}
      </>:<>
        <div className="ls-line">
          <input className="ls-field ls-flex" type="search" placeholder="搜索名称、文件或分组" aria-label="筛选委托资料" disabled={busy} value={query} onChange={e=>search(e.target.value)}/>
          <button className="ls-btn" disabled={busy} onClick={()=>toggle(filter,true)}>全选可用{query?'结果':'资料'}</button>
          <button className="ls-btn" disabled={busy} onClick={()=>check([])}>清空</button>
        </div>
        <div className="ls-library-list ls-scroll">
          {!filter.length&&<p>没有匹配的资料。</p>}
          {groupedSources(filter).map(([group,list])=>{
            const usable=list.filter(ready)
            const num=usable.filter(s=>checked.includes(s.id)).length
            return <section key={group}>
              <b><label className="ls-line"><input type="checkbox" aria-label={'选择分组 '+(group||'未分组')}
                ref={node=>{if(node)node.indeterminate=num>0&&num<usable.length}}
                disabled={!usable.length||busy} checked={!!num&&num===usable.length} onChange={e=>toggle(list,e.target.checked)}/>
                <Folder size={14}/>{group||'未分组'}<small>{num} / {list.length}</small></label></b>
              {list.map(s=><label key={s.id} className="ls-line ls-input-file">
                <input type="checkbox" aria-label={'选择文件 '+s.file} disabled={busy||!ready(s)} checked={checked.includes(s.id)} onChange={e=>toggle([s],e.target.checked)}/>
                <span className="ls-flex ls-ell" title={s.file}>{s.label||s.file}</span>
                <small>{s===p?'主点云':'参照'} · {sourceState(s)}</small>
              </label>)}
            </section>
          })}
        </div>
        {invalid>0&&<small role="alert">{invalid} 份所选资料已不可用。请先恢复关联，或清空后重新选择。</small>}
        <input className="ls-field" aria-label="清单名称" placeholder="清单名称，例如 一层大厅与楼梯" maxLength={60} value={name} disabled={busy} onChange={e=>rename(e.target.value)}/>
      </>}
      <div className="ls-line"><b>已选 {items?.length??checked.length} 份 · {count(points)} 点</b>
        {snapshot?<><button disabled={busy} className="ls-btn ls-push" onClick={()=>{
          check(snapshot.items.map(s=>s.id));rename((snapshot.name+' 副本').slice(0,60));search('');show('')
        }}>复制为新清单</button><button className="ls-btn primary" disabled={busy} onClick={()=>apply(snapshot)}>选用清单</button></>:
        <button className="ls-btn primary ls-push" disabled={busy||!name.trim()||!!invalid||!checked.length} onClick={()=>void save()}>{busy?'正在核对文件…':'保存并选用'}</button>}
      </div>
      {(!snapshot||!canCheck)&&<small>清单保存在本机，记录选中时的文件和分组。不会改变三维显隐、授权或启动建模。</small>}
      {error&&<p role="alert">{error}</p>}
    </div>
  </Modal>
}
