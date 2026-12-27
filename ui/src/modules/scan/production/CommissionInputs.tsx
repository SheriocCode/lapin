import { useEffect, useRef, useState } from 'react'
import { Files, Folder, LockKeyhole } from 'lucide-react'
import { useUi } from '@lapin/app/store'
import { useCloudOverlay, visibleSources } from './cloudOverlay'
import { Modal } from './common'
import { api, count, dateTime } from './runtime'
import { draftPlacements } from './surveyPlacement'
import { groupedSources, sourcesOf, sourceState } from './scanSources'
import type { DirectDraft, InputSet, Project, ScanIdentity, ScanSource } from './types'

type Catalog={multi?:{set:string;allowed:string[]}[];sets:InputSet[];trusted?:boolean;canCheck?:boolean}

function change(p:Project,item:ScanIdentity){
  const now=sourcesOf(p).find(s=>s.id===item.id)
  if(!now)return '已解除关联'
  if(!now.available||now.error||!now.scan)return sourceState(now)
  if(item.file!==now.file)return '已重新关联'
  if(item.label!==now.label||item.group!==now.group)return '名称或分组已变'
  return item.revision!==(now.revision??0)?'资料已更新':''
}

function SnapshotRows({p,set,links,survey}:{p:Project;set:InputSet;links?:DirectDraft['localDelivery'];survey?:DirectDraft['survey']}){
  return <>{set.items.map(s=><details className="ls-input-record" key={s.id}>
    <summary><b>{s.label||s.file}</b> · {s.group||'未分组'} · {s.role==='primary'?'主点云':'参照'}
      {change(p,s)&&<span className="ls-warning"> · {change(p,s)}</span>}</summary>
    <small>{s.file} · {count(s.points??0)} 点 · {count(s.bytes)} 字节</small>
    {survey&&<small>{survey.stations.find(row=>row.source===s.id)?.note||'本稿未报告该站用途'}</small>}
    {!survey&&links&&<small>脚本报告关联 {links.find(row=>row.source===s.id)?.elements.length??0} 个构件</small>}
    <small>资料编号 {s.id} · 修订 {s.revision}</small><small>SHA-256　{s.digest}</small>
  </details>)}</>
}

export function AttachInputs({p,supported,busy,attach,disabled}:{
  p:Project;supported:boolean;busy:boolean;attach:(set?:string)=>void;disabled:boolean
}){
  const {sets,error,loaded,retry}=useCommissionInputs(p,true,supported)
  const [id,select]=useState('')
  const [confirmed,confirm]=useState(false)
  const current=sets.find(s=>s.id===id)
  const single=/\.laz$/i.test(p.file)
  const blocked=id?(!current?'请重新选择清单。':!current.items.some(i=>i.id===p.id)?'请选用含主点云的清单。':
    current.items.some(i=>change(p,i))?'资料已变化，请在新建任务中重新保存清单。':''):
    !single?'请在新建任务中保存含主点云的清单，再选择该清单。':''
  return <>
    {supported&&(!loaded?error?<button className="ls-btn" onClick={retry}>{error} · 重试</button>:<small>正在读取资料清单…</small>:
      <label>关联资料
        <select className="ls-field full" aria-label="关联资料" disabled={busy} value={id}
          onChange={e=>{confirm(false);select(e.target.value)}}>
          <option value="">{single?'仅主点云 · '+p.file:'选择已保存的清单'}</option>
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

function SnapshotRecord({p,id,set,inline,links,survey}:{p:Project;id:string;set:InputSet;inline:boolean;links?:DirectDraft['localDelivery'];survey?:DirectDraft['survey']}){
  const changed=set.items.filter(i=>change(p,i)).length
  const ids=new Set(set.items.map(i=>i.id))
  const placements=draftPlacements(p,id)
  const ready=visibleSources(p,undefined,placements).filter(s=>ids.has(s.id))
  const view=useUi(s=>s.view)
  function overlay(){
    const hidden=sourcesOf(p).filter(s=>!ids.has(s.id)).map(s=>s.id)
    useCloudOverlay.setState({rawDraft:undefined,layers:{project:p.id,hidden},visibility:{project:p.id,on:true}})
  }
  return <details className="ls-taskDetail ls-input-record ls-draft-sources" open={!!changed}>
    <summary>本稿资料 · {set.items.length} 份{changed>0&&<span className="ls-warning"> · {changed} 份有变化</span>}</summary>
    <div className="ls-stack">
      <b>{set.name}</b>
      <small>原始资料清单 · {dateTime(set.created)}</small>
      {survey&&<small>Astra 使用 {survey.cellM*100} 厘米分层密度统计。{ready.length} 份资料有可用定位，变换待核对。可在点云显示设置中切回原始坐标。</small>}
      {inline&&view==='3d'&&<button className="ls-btn full" disabled={!ready.length} onClick={overlay}>
        仅叠加本稿资料 · {ready.length}/{ids.size} 份可用</button>}
      <div className="ls-library-list ls-scroll"><SnapshotRows p={p} set={set} links={links} survey={survey}/></div>
      <small>保留首次交付时的资料记录。叠加使用当前关联文件，合入时逐份核对内容。</small>
    </div>
  </details>
}

export function DraftInput({p,draft,inline=false}:{p:Project;draft:DirectDraft;inline?:boolean}){
  if(draft.inputSnapshot)return <SnapshotRecord p={p} id={draft.id} set={draft.inputSnapshot} inline={inline} links={draft.localDelivery} survey={draft.survey}/>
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
  const local=multi&&current.items.length>1&&current.items.some(i=>i.id===p.id)&&!stale
    ?catalog?.multi?.find(row=>row.set===current.id):undefined
  const blocked=supported&&!catalog?'正在读取委托资料…':
    local?local.allowed.length===current!.items.length?'本机多源交付已可用。请填写目标并逐份确认本次资料。':
      '本机仅允许使用其中 '+local.allowed.length+' 份资料，无法启动整张清单。':
    multi?stale?'资料已变化，请重新核对清单。':'当前清单可在本机核验或关联已有工程。多源 Astra 委托未开启，不会自动改用主点云。':
    stale?'主点云资料已变化，请重新核对清单。':
    !/\.laz$/i.test(p.file)?'本机可保存此清单。委托 Astra 建模需要 LAZ 主点云。':
    catalog?.trusted===false?'此工程的主点云未获本机直建授权。保存清单不会授予访问权限。':''
  function choose(set?:InputSet){
    select(set?.id??'')
    if(set&&!sets.some(s=>s.id===set.id))setCatalog({...catalog,sets:[set,...sets]})
  }
  return {supported,local,canCheck:!!catalog?.canCheck,current,sets,choose,blocked,stale,error,retry:()=>retry(n=>n+1),loaded:!!catalog}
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
          <SnapshotRows p={p} set={snapshot}/>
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
