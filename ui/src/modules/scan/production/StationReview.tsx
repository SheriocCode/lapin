import { useEffect, useRef, useState, type ReactNode } from 'react'
import { CheckCircle2, Circle, CircleAlert, ChevronDown, Crosshair, FolderCog, FolderOpen, Layers, Plus, ScanLine, Pencil, RefreshCw, Check, X } from 'lucide-react'
import { useUi } from '@lapin/app/store'
import { usePanels } from '@lapin/app/panels'
import { useAstraDock } from '../agentState'
import { useCloudOverlay } from './cloudOverlay'
import { displayStation, placedStations, useStation, type Address } from './fieldView'
import { overlapsFloor, useFloor } from './reviewFloors'
import { FloorNavigator } from './FloorNavigator'
import { visitMark } from './FieldReview'
import { api } from './runtime'
import { projectSummary } from './fieldLineage'
import { draftNumber } from './taskHistory'
import { sourcesOf } from './scanSources'
import { usePair } from './revisionView'
import type { DirectDraft, Project } from './types'
import './fieldReview.css'

type Explorer={browsing:boolean;browse:(open:boolean)=>void;native:ReactNode;refresh:()=>Promise<void>;p:Project;projects:Project[];draft?:DirectDraft;clouds:ReactNode;sources:()=>void;manage:()=>void;append:()=>void
  visit:(project:Project,draft?:string)=>void;busy:boolean}
function Directory({p,projects,sources,visit,busy,refresh}:Explorer){
  const [edit,rename]=useState('')
  const [name,setName]=useState('')
  const [error,fail]=useState('')
  const [saving,lock]=useState(false)
  async function update(){
    lock(true);fail('')
    try{
      if(edit)await api('project',{id:edit,name:name.trim()})
      else await api('refresh',{})
      await refresh()
      rename('')
    }catch(e){fail(e instanceof Error?e.message:'更新失败')}
    finally{lock(false)}
  }
  const [query,search]=useState('')
  const needle=query.trim().toLowerCase()
  const rows=projects.map(project=>({project,scans:sourcesOf(project),...projectSummary(project)}))
    .filter(({project,scans})=>[project.name,...scans.flatMap(s=>[s.label,s.file,s.group])].join(' ').toLowerCase().includes(needle))
    .sort((a,b)=>Number(b.project.id===p.id)-Number(a.project.id===p.id)||(b.latest?.started??0)-(a.latest?.started??0))
  return <>
    <div className="field-filter">
      <div><b>本机项目 · {projects.length}</b><button title="刷新目录" aria-label="刷新目录" disabled={!!edit||saving} onClick={()=>void update()}><RefreshCw size={13}/></button><button disabled={saving} onClick={sources}><Plus size={14}/>新建项目</button></div>
      <input autoFocus type="search" className="ls-field" aria-label="搜索项目" placeholder="搜索项目、文件或分组" value={query} onChange={e=>search(e.target.value)}/>
    </div>
    {error&&<p role="alert">{error}</p>}
    <div className="field-directory ls-scroll">
      {rows.map(({project,scans,pending,issues,latest})=><div key={project.id} aria-current={project.id===p.id}>
        {project.id===edit?<form className="ls-line ls-flex" onSubmit={e=>{e.preventDefault();void update()}}>
          <input autoFocus aria-label="项目名称" className="ls-field ls-flex" value={name} maxLength={60} onChange={e=>setName(e.target.value)}/>
          <button title="保存名称" aria-label="保存名称" disabled={!name.trim()||saving}><Check size={15}/></button>
          <button title="取消" aria-label="取消" type="button" disabled={saving} onClick={()=>rename('')}><X size={15}/></button>
        </form>:<>
          <button disabled={busy||saving} title={project.name} onClick={()=>visit(project)}>
            <b className="ls-ell">{project.name}</b>
            <small>{scans.length} 份点云 · {latest?draftNumber(project,latest.id):project.scan?'仅点云':project.error?'索引失败':'待索引'}
              {pending?' · '+pending+' 待审':''}{issues?' · '+issues+' 条意见':''}</small>
          </button>
          <button disabled={saving} title="重命名项目" aria-label="重命名项目" onClick={()=>{rename(project.id);setName(project.name)}}><Pencil size={13}/></button>
        </>}
      </div>)}
      {!rows.length&&<small>未找到项目</small>}
    </div>
  </>
}

export function ScanExplorer(props:Explorer){
  const {p,draft,clouds,manage,append,native}=props
  const scans=useAstraDock(s=>!!s.clouds)
  const stationList=draft?.survey&&draft.inputSnapshot
  const {browsing,browse}=props
  const [layers,showLayers]=useState(false)
  const comparing=usePair(s=>!!s.pair)
  return <aside className="side-tabbed field-browser" data-agent-dock="browser" onKeyDown={e=>{
    if(browsing&&e.key==='Escape'){e.stopPropagation();browse(false)}
  }}>
    <div className="field-project">
      <button aria-expanded={browsing} disabled={comparing} onClick={()=>browse(!browsing)} title={comparing?'请先退出对比':'切换点云项目'}><FolderOpen size={16}/><b className="ls-ell">{p.name}</b><ChevronDown size={13}/></button>
      {!browsing&&<>
        <button onClick={manage} title="管理点云资料" aria-label="管理点云资料"><FolderCog size={15}/></button>
        <button onClick={append} title="追加点云" aria-label="追加点云"><Plus size={16}/></button>
      </>}
    </div>
    {browsing&&<Directory {...props} visit={(project,id)=>{browse(false);props.visit(project,id)}}/>}
    {!browsing&&<div className="side-tabs" role="tablist">
      <button role="tab" className={'browser-tab'+(scans?' on':'')} aria-selected={scans} onClick={()=>useAstraDock.setState({clouds:true})}>楼层与点云</button>
      <button role="tab" className={'browser-tab'+(!scans?' on':'')} aria-selected={!scans} onClick={()=>useAstraDock.setState({clouds:false})}>项目浏览器</button>
    </div>}
    {!browsing&&!scans&&<div className="field-native">{native}</div>}
    <div className="field-content ls-host" data-no-i18n hidden={browsing||!scans}>
      {draft&&<FloorNavigator/>}
      {stationList&&<div className="field-layers" role="group" aria-label="点云浏览方式">
        <button aria-pressed={!layers} onClick={()=>showLayers(false)}>逐站核对</button>
        <button aria-pressed={layers} onClick={()=>showLayers(true)}>点云图层</button>
      </div>}
      {stationList&&!layers?<StationList key={draft.id} p={p} draft={draft}/>:<div className="ls-scroll">{clouds}</div>}
    </div>
  </aside>
}

function StationList(a:Address){
  const {draft}=a
  const current=useStation(a)
  const rows=placedStations(a)
  const floor=useFloor(s=>s.slice?.box)
  const overlaps=(bounds?:readonly number[])=>overlapsFloor(bounds,floor)
  const [within,limit]=useState(true)
  const view=useUi(s=>s.view)
  const comparing=usePair(s=>!!s.pair)
  const [lock,keep]=useState(false)
  const [filter,filterBy]=useState('')
  const [flagged,onlyFlagged]=useState(false)
  const counts=new Map<string,number>()
  for(const m of draft.marks??[])if(!m.resolved&&m.source)counts.set(m.source,(counts.get(m.source)??0)+1)
  const hasIssue=(r:typeof rows[number])=>r.record?.state==='issue'||counts.has(r.item.id)
  const problems=rows.filter(hasIssue).length
  const shown=rows.filter(r=>(!floor||!within||overlaps(r.bounds))&&(!flagged||!problems||hasIssue(r))&&[r.number,r.item.label,r.item.group,r.item.file,r.record?.note,
    ...draft.marks?.filter(m=>m.source===r.item.id&&!m.resolved).map(m=>m.note)??[]].join(' ').toLowerCase().includes(filter.trim().toLowerCase()))
  const on=useCloudOverlay(s=>s.visibility?.project===a.p.id&&s.visibility.on)
  const raw=useCloudOverlay(s=>s.rawDraft===draft.id)
  const solo=current?.item.id
  const selected=useRef<HTMLButtonElement>(null)
  useEffect(()=>{selected.current?.scrollIntoView({block:'nearest'})},[solo,filter])
  const names=rows.map(s=>s.item.label||s.item.file)
  const common=names.length>1?names.reduce((prefix,name)=>{
    let i=0
    while(i<prefix.length&&prefix[i]===name[i])i++
    return prefix.slice(0,i)
  }).replace(/[^_ .-]*$/,''):''
  const shortName=(label:string)=>common.length>=8&&label.length>common.length
    ? common.split(/[_ .-]/).filter(Boolean).at(-1)+'_'+label.slice(common.length):label
  return <>
    <div className="field-filter">
      <div><b>扫描站 · {rows.length}</b>{!!problems&&<button aria-pressed={flagged} onClick={()=>onlyFlagged(!flagged)}><CircleAlert size={13}/>{problems} 站有问题</button>}<small>{rows.filter(s=>s.record?.state==='checked').length} 已核对</small></div>
      {floor&&<label><input type="checkbox" checked={within} onChange={e=>limit(e.target.checked)}/>高度与本层重叠 · {rows.filter(r=>overlaps(r.bounds)).length} 站</label>}
      <input className="ls-field" type="search" aria-label="搜索站点" placeholder="搜索站号、文件、分组或意见" value={filter} onChange={e=>filterBy(e.target.value)}/>
      {view==='3d'&&
      <div><button disabled={comparing} onClick={()=>displayStation(a,undefined,!lock)}><Layers size={14}/>显示本稿各站</button>
        <label><input type="checkbox" checked={lock} onChange={e=>keep(e.target.checked)}/>保持视角</label></div>}
    </div>
    <div className="field-rows ls-scroll" aria-label="站点列表">
      {shown.map(({number,item,record,bounds})=>{
        const issues=counts.get(item.id)
        const problem=issues||record?.state==='issue'
        const Icon=problem?CircleAlert:record?.state==='checked'?CheckCircle2:Circle
        return <div key={item.id}><button ref={solo===item.id?selected:null} disabled={!bounds||view!=='3d'||comparing}
          aria-label={'查看第 '+number+' 站'} title={item.file} aria-pressed={solo===item.id}
          onClick={()=>displayStation(a,item.id,!lock)}>
          <span className="field-index">{String(number).padStart(2,'0')}</span>
          <span><b className="ls-ell" title={item.file}>{shortName(item.label||item.file)}</b>
            <small>{!bounds?'资料已变化':(item.group?item.group+' · ':'')+bounds[2].toFixed(1)+' ～ '+bounds[5].toFixed(1)+' m'}</small></span>
          <Icon size={14} className={problem?'flagged':record?.state==='checked'?'verified':''}/>
        </button>
          {!!issues&&draft.marks?.map((m,i)=>m.source===item.id&&!m.resolved&&<button key={m.id} className="field-issue"
            disabled={view!=='3d'||comparing} title={m.note} onClick={()=>visitMark(a,m)}>
            <span>#{i+1}</span><span className="ls-ell">{m.note}</span><Crosshair size={13}/>
          </button>)}
        </div>
      })}
      {!shown.length&&<small>{floor&&within?'本层无匹配站点，可取消高度筛选':'没有匹配的站点'}</small>}
    </div>
    <div className="field-state"><ScanLine size={14}/>{!on?'点云已隐藏':raw?'原始坐标':solo?'第 '+current.number+' 站 · 稿件坐标':'稿件坐标'}<small>高度范围</small></div>
  </>
}

export function StationReview(a:Address){
  const station=useStation(a)
  const info=a.draft.survey?.stations.find(s=>s.source===station?.item.id)
  if(!station)return null
  return <div className="field-context">
    <button onClick={()=>{usePanels.setState({browserOpen:true,overlay:null});useAstraDock.setState({clouds:true})}}><Crosshair size={14}/>
      {station?'第 '+station.number+' 站':'查看扫描站'}</button>
    {station?.record?.note&&<p className="station-note">{station.record.note}</p>}
    {info?.note&&<details key={station?.item.id}><summary>定位依据</summary><p>{info.note}</p></details>}
  </div>
}
