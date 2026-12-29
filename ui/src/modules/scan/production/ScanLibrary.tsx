import { studioFetch } from '../../../engine/studio'
import { useRef, useState } from 'react'
import { ArchiveRestore, Cloud, Folder, Plus, RefreshCw } from 'lucide-react'
import type { Project, ScanSource } from './types'
import { api } from './runtime'
import { useCloudOverlay } from './cloudOverlay'
import { indexSummary, sourcesOf, sourceState, groupedSources, summaryOf } from './scanSources'

export function ScanLibrary({p,back,append,refresh,lock}:{p:Project;back:()=>void;append:()=>void;refresh:()=>Promise<void>;lock:(busy:boolean)=>void}) {
  const [selected,pick]=useState(p.id)
  const [query,search]=useState('')
  const [checked,check]=useState<string[]>([])
  const [destination,move]=useState('')
  const [busy,setBusy]=useState(false)
  const [message,setMessage]=useState('')
  const [error,setError]=useState('')
  const all=sourcesOf(p)
  const filtered=all.filter(s=>[s.file,s.label,s.group].some(t=>t?.toLowerCase().includes(query.trim().toLowerCase())))
  const batch=all.filter(s=>checked.includes(s.id))
  const issues=useCloudOverlay(s=>s.preview?.project===p.id?s.issues:undefined)
  const {repair,waiting,active}=indexSummary(all,issues)
  const {eligible}=indexSummary(batch)
  const [onlyIssues,filterIssues]=useState(false)
  const shown=onlyIssues?filtered.filter(s=>repair.includes(s)||waiting.includes(s)):filtered
  const current=all.find(s=>s.id===selected)??p
  async function act(fn:()=>Promise<unknown>,success:string) {
    if (busy) return
    setError('');setMessage('');setBusy(true);lock(true)
    try { await fn();await refresh();setMessage(success) }
    catch(e) {setError((e as Error).message);await refresh()}
    finally {setBusy(false);lock(false)}
  }
  const edit=(s:ScanSource,action:string,fields={})=>api('scans/edit',{project:p.id,source:s.id,revision:s.revision??0,action,...fields})
  async function classify() {
    const failed:string[]=[]
    for(const s of batch) {
      try { await edit(s,'edit',{label:s.label??'',group:destination}) }
      catch {failed.push(s.id)}
    }
    check(failed)
    if(failed.length) throw Error(failed.length+' 份资料保存失败，已保留勾选。请刷新后重试。')
  }
  function queue(items:ScanSource[]){
    void act(async()=>{
      await api('index',{project:p.id,sources:items.map(s=>s.id)})
      check([])
    },'已提交 '+items.length+' 份索引任务，可关闭此窗口继续查看。')
  }
  function select(id:string) {pick(id);setMessage('');setError('')}
  return <div className="ls-modalBody ls-library">
    <div className="ls-line">
      <button className="ls-btn" disabled={busy} onClick={back}>完成</button>
      <b className="ls-ell">{p.name}</b>
      <button className="ls-icon ls-push" disabled={busy} title="检查文件状态" aria-label="检查文件状态" onClick={()=>void act(()=>api('refresh',{}),'已检查本机文件。')}><RefreshCw/></button>
      <button className="ls-btn" disabled={busy} onClick={append}><Plus size={13}/>追加点云</button>
    </div>
    <small>{summaryOf(p)}　{p.direct?.length??0} 份稿件　{p.versions.length} 个正式版本</small>
    {(repair.length>0||waiting.length>0||onlyIssues)&&<div className="ls-line ls-index-summary">
      <label><input type="checkbox" checked={onlyIssues} onChange={e=>filterIssues(e.target.checked)}/>只看异常和处理中</label>
      {waiting.length>0&&<small role="status" className="ls-ell" title={active?.file}>{active?'索引中 '+Math.round(active.progress!*100)+'% · ':''}剩余 {waiting.length} 份</small>}
      {repair.length>0&&<button className="ls-btn ls-push" disabled={busy} onClick={()=>queue(repair)}>修复全部异常 · {repair.length}</button>}
    </div>}
    <div className="ls-line">
      <input className="ls-field ls-flex" type="search" aria-label="查找点云" placeholder="搜索名称、文件或分组" value={query} onChange={e=>search(e.target.value)}/>
      <button className="ls-btn" disabled={busy||!shown.length} onClick={()=>check(shown.map(s=>s.id))}>全选结果</button>
      {!!batch.length&&<button className="ls-btn" disabled={busy} onClick={()=>check([])}>清空勾选</button>}
    </div>
    {!!batch.length&&<div className="ls-line">
      <b>已选 {batch.length} 份</b>
      <button className="ls-btn" disabled={busy||!eligible.length} title="按顺序重建所选可用点云，跳过缺失及正在索引的资料"
        onClick={()=>queue(eligible)}>重建所选 · {eligible.length}</button>
      <input className="ls-field ls-flex" list="source-groups" aria-label="批量分组" placeholder="输入或选择目标组，留空移回未分组" maxLength={48} disabled={busy} value={destination} onChange={e=>move(e.target.value)}/>
      <button className="ls-btn" disabled={busy||batch.every(s=>(s.group??'')===destination.trim())} onClick={()=>void act(classify,'分组已更新。')}>{destination.trim()?'移动到分组':'移回未分组'}</button>
    </div>}
    <div className="ls-library-grid">
      <div className="ls-library-list ls-scroll">
        {!shown.length&&<p>{onlyIssues?'当前筛选范围没有异常或正在处理的点云。':'没有匹配的扫描。'}</p>}
        {groupedSources(shown).map(([group,list])=><section key={group}>
          <b><Folder size={13}/>{group||'未分组'} <small>{list.length}</small></b>
          {list.map(s=><div className="ls-library-row" key={s.id}>
            <input type="checkbox" checked={checked.includes(s.id)} aria-label={'勾选 '+s.file} disabled={busy}
              onChange={e=>check(e.target.checked?[...checked,s.id]:checked.filter(id=>id!==s.id))}/>
            <button aria-current={current.id===s.id} title={s.file} disabled={busy} onClick={()=>select(s.id)}>
            <Cloud size={14}/><span className="ls-ell">{s.label||s.file}<small>{repair.includes(s)&&issues?.has(s.id)?issues.get(s.id)==='missing'?'预览不可用':'分块异常 · 固定预览':sourceState(s)}</small></span>
            </button></div>)}
        </section>)}
        {!!p.detached?.length&&<section><b>已解除关联</b>
          {p.detached.map(s=><button key={s.id} title={'恢复 '+s.file} disabled={busy} onClick={()=>void act(async()=>{
            await edit(s,'restore');pick(s.id)
          },'已恢复关联。')}><ArchiveRestore size={14}/><span className="ls-ell">{s.label||s.file}<small>恢复关联</small></span></button>)}
        </section>}
      </div>
      <SourceDetails key={JSON.stringify([current.id,current.label,current.group])} p={p} s={current} busy={busy} multiple={batch.length>1}
        save={(label,group)=>void act(()=>edit(current,'edit',{label,group}),'资料已保存。')}
        detach={()=>void act(async()=>{await edit(current,'detach');check(checked.filter(id=>id!==current.id));pick(p.id)},'已解除关联，原件保留。可在左侧恢复。')}
        rebuild={()=>void act(()=>api('index',{project:p.id,source:current.id,rebuild:true}),'已提交索引任务。')}
        relink={file=>void act(async()=>{
          const query=new URLSearchParams({project:p.id,relink:current.id,revision:String(current.revision??0),name:file.name})
          const res=await studioFetch('/api/scans?'+query,{method:'POST',headers:{'X-Lapin-Studio':'1'},body:file})
          if (!res.ok) throw Error((await res.json()).error||'无法重连点云。')
        },'已核对文件内容，正在重建索引。')}/>
    </div>
    {busy&&<small role="status">正在处理本机资料…</small>}
    {message&&<small role="status">{message}</small>}
    {error&&<p className="ls-error" role="alert">{error}</p>}
  </div>
}

function SourceDetails({p,s,busy,save,detach,relink,rebuild,multiple}:{p:Project;s:ScanSource;busy:boolean;multiple:boolean;save:(label:string,group:string)=>void;detach:()=>void;relink:(file:File)=>void;rebuild:()=>void}) {
  const [label,setLabel]=useState(s.label??'')
  const [group,setGroup]=useState(s.group??'')
  const [confirm,setConfirm]=useState(false)
  const ref=useRef<HTMLInputElement>(null)
  const scan=s.scan
  const indexing=!s.error&&s.progress!=null&&s.progress<1
  const xyz=(start:number)=>scan?.bounds.slice(start,start+3).map(v=>v.toFixed(3)).join(' / ')
  return <div className="ls-library-detail">
    <b>{s.file}</b>
    <small>{(s.bytes/1048576).toFixed(1)} MiB　{sourceState(s)}</small>
    <label>显示名称<input className="ls-field" value={label} maxLength={80} placeholder={s.file} disabled={busy} onChange={e=>setLabel(e.target.value)}/></label>
    <label>分组<input className="ls-field" list="source-groups" placeholder="楼层、区域或采集批次" value={group} maxLength={48} disabled={busy} onChange={e=>setGroup(e.target.value)}/></label>
    <datalist id="source-groups">{groupedSources(sourcesOf(p)).map(([g])=>g&&<option key={g}>{g}</option>)}</datalist>
    <button className="ls-btn primary" disabled={busy||indexing||(label===(s.label??'')&&group===(s.group??''))} onClick={()=>save(label,group)}>保存资料</button>
    {scan&&<dl>
      <dt>原始单位</dt><dd>{scan.sourceUnits||'未声明'}</dd>
      <dt>坐标系</dt><dd>{scan.crs||'未声明'}</dd>
      <dt>最小 XYZ</dt><dd>{xyz(0)}</dd><dt>最大 XYZ</dt><dd>{xyz(3)}</dd>
      <dt>原件点数</dt><dd>{scan.points.toLocaleString('zh-CN')} 点</dd>
      <dt>预览文件</dt><dd>{scan.samples.toLocaleString('zh-CN')} 点</dd>
    </dl>}
    {s.error&&<small>{s.error}</small>}
    {!s.available&&<small>请选择原文件。内容和格式一致才会重连，保留原稿件与资料编号。</small>}
    <div className="ls-line">
      <input hidden ref={ref} type="file" accept={'.'+s.file.split('.').pop()} onChange={e=>{const f=e.target.files?.[0];if(f)relink(f);e.target.value=''}}/>
      {s.available?<button disabled={busy||indexing} className="ls-btn" onClick={rebuild}>{indexing?'正在索引':multiple?'仅重建此份':'重建索引'}</button>:
        <button disabled={busy} className="ls-btn" onClick={()=>ref.current?.click()}>重新关联文件</button>}
      {s!==p&&!confirm&&<button disabled={busy||indexing} className="ls-btn" onClick={()=>setConfirm(true)}>解除关联</button>}
    </div>
    {confirm&&<><small>将从当前项目隐藏此参照。文件与索引均保留，可恢复。</small>
      <div className="ls-line"><button disabled={busy} className="ls-btn" onClick={()=>setConfirm(false)}>取消</button>
      <button disabled={busy||indexing} className="ls-btn" onClick={detach}>确认解除</button></div></>}
  </div>
}
