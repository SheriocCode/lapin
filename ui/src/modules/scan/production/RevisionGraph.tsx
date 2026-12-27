import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, Download, FileText, GitBranch, GitCompare, Search, SquarePen, X } from 'lucide-react'
import { useUi } from '@lapin/app/store'
import { useSession } from '@lapin/engine/session'
import { compareWith, options } from './revisionView'
import { count, dateTime } from './runtime'
import { draftNumber, graphLayout, searchTasks, taskHistory } from './taskHistory'
import type { DirectDraft, Project } from './types'
import './revisionGraph.css'

type Props={
  project:Project; model?:DirectDraft; current?:string; busy:boolean
  open:(id:string)=>void; details:(id:string)=>void
}

export function RevisionGraph({project,model,current,busy,open,details}:Props){
  const [query,search]=useState('')
  const [filter,setFilter]=useState('all')
  const dirty=useSession(s=>s.doc?.dirty)
  const is3d=useUi(s=>s.view==='3d')
  const compare=model&&is3d&&!dirty?options(project,model).drafts:[]
  const active=useRef<HTMLDivElement>(null)
  const history=useMemo(()=>taskHistory(project),[project])
  const matches=searchTasks(history,query)
  const filters=[
    {id:'all',label:'全部',rows:matches},
    {id:'pending',label:'待审',rows:matches.filter(r=>r.status==='review')},
    {id:'merged',label:'正式',rows:matches.filter(r=>r.status==='merged')},
    {id:'issues',label:'有意见',rows:matches.filter(r=>r.issues)},
  ]
  const rows=filters.find(f=>f.id===filter)!.rows
  const graph=graphLayout(rows)
  const tracks=graph.reduce((n,g)=>Math.max(g.lane+1,n),1)
  const step=Math.min(14,46/Math.max(1,tracks-1))
  const x=(n:number)=>10+n*step
  const color=(n:number)=>['var(--accent)','var(--rev-blue)','var(--rev-green)'][n%3]
  const drafts=new Map(project.direct?.map(d=>[d.id,d]))
  const find=(id:string)=>drafts.get(id)
  const select=(id:string)=>find(id)?.status==='ready'?open(id):details(id)
  useEffect(()=>{active.current?.scrollIntoView({block:'nearest'})},[current,filter,query])
  return <section className="revision-graph" aria-label="版本图">
    <header><GitBranch size={15}/><b>版本图</b><small>{history.length}</small>
      <button disabled={busy} onClick={()=>details('')}><SquarePen size={13}/>新建任务</button>
    </header>
    <label className="rev-search"><Search size={14}/>
      <input aria-label="搜索任务" placeholder="搜索稿号、要求或意见" value={query} onChange={e=>search(e.target.value)}
        onKeyDown={e=>{
          if(e.key==='Escape')search('')
          if(e.key==='Enter'&&!e.nativeEvent.isComposing&&!busy&&rows.length)select(rows[0].id)
        }}/>
      {query&&<button title="清空搜索" aria-label="清空搜索" onClick={()=>search('')}><X size={13}/></button>}
    </label>
    <nav aria-label="版本筛选">{filters.map(f=><button key={f.id} aria-pressed={filter===f.id}
      onClick={()=>setFilter(f.id)}>{f.label} <small>{f.rows.length}</small></button>)}</nav>
    <div className="rev-list ls-scroll">
      {graph.map(({row,lane,passing,incoming,to})=>{
        const d=find(row.id)!
        const version=project.versions.find(v=>v.directId===row.id)
        const mounted=model?.id===row.id
        const canCompare=model&&compare.some(d=>d.id===row.id)
        const isCurrent=current===row.id
        const stroke=row.status==='merged'?'var(--rev-green)':color(lane)
        const label=draftNumber(project,row.id)
        const previous=row.parent?find(row.parent)?.elements:undefined
        const delta=d.elements!=null&&previous!=null?d.elements-previous:undefined
        const summary=d.elements==null||d.localDelivery||d.survey?row.description:
          [count(d.elements)+' 个对象',delta!=null?(delta===0?'数量未变':'净变化 '+(delta>0?'+':'')+delta):undefined,
           row.source?dateTime(row.time):undefined].filter(Boolean).join(' · ')
        return <div className="rev-row" key={row.id} data-current={isCurrent} data-mounted={mounted}
          ref={isCurrent?active:undefined} data-version={row.id}>
          <svg aria-hidden="true" width={x(tracks-1)+10} height="76" fill="none" strokeWidth="1.75">
            {passing.map(j=><path key={j} stroke={color(j)} d={'M'+x(j)+' 0V76'}/>)}
            {incoming&&<path stroke={color(lane)} d={'M'+x(lane)+' 0V16'}/>}
            {to!==undefined&&<path data-edge={row.parent} stroke={color(lane)} d={'M'+x(lane)+' 16 C'+x(lane)+' 42 '+x(to)+' 36 '+x(to)+' 59 V76'}/>}
            {mounted&&<circle cx={x(lane)} cy="16" r="8" stroke={stroke} opacity=".5"/>}
            <circle cx={x(lane)} cy="16" r="4.5" stroke={stroke} fill={mounted||version?stroke:'var(--panel)'}/>
          </svg>
          <div className="rev-entry">
            <button className="rev-open" disabled={busy} aria-current={isCurrent?'true':undefined}
              title={(d.status==='ready'?'打开审查':'查看详情')+' · '+row.title+' · '+d.goal} onClick={()=>select(row.id)}>
              <span className="rev-head"><b className="ls-ell">{row.title}</b>
                <small data-status={row.status}>{row.label}</small></span>
              <span className="ls-ell rev-summary">{summary||row.title}</span>
            </button>
            <div className="rev-tools">
              {mounted&&<strong>{dirty?'未保存':'已打开'}</strong>}
              {!mounted&&isCurrent&&<strong>详情</strong>}
              {row.source?<span>← {row.source}</span>:row.parent?<span>来源缺失</span>:<time>{dateTime(row.time)}</time>}
              {!!row.issues&&<span>{row.issues} 条意见</span>}
              <i/>
              {version&&<a href={'/api/projects/'+project.id+'/v'+version.number+'.lapin'} download
                title={'下载正式版本 v'+version.number}><Download size={13}/></a>}
              <button title="委托与交付详情" aria-label={row.title+' 任务详情'} onClick={()=>details(row.id)} disabled={busy}><FileText size={13}/></button>
              {canCompare&&<button aria-label={label+' 与当前稿对比'} title={label+' → '+draftNumber(project,model.id)}
                disabled={busy} onClick={()=>void compareWith(project,model,row.id)}><GitCompare size={13}/>对比</button>}
            </div>
          </div>
        </div>
      })}
      {!rows.length&&<div className="rev-empty">{history.length?'没有匹配的版本':'还没有原生稿件'}
        <button onClick={()=>{if(history.length){search('');setFilter('all')}else details('')}}>
          {history.length?'查看全部':'委托 Astra 建模'}<ArrowRight size={14}/></button></div>}
    </div>
    {model&&<footer><span>当前 · {draftNumber(project,model.id)}</span>
      <button disabled={busy} onClick={()=>open(model.id)}>返回审查<ArrowRight size={13}/></button></footer>}
  </section>
}
