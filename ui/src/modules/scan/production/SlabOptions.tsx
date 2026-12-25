import { useState } from 'react'
import { ArrowRight, ChevronRight, Eye, EyeOff, LoaderCircle, SquareDashed } from 'lucide-react'
import type { OutlineTrial,Run } from './types'
import type { OptionControls } from './Alternatives'
import { count } from './runtime'

const percent=(v?:number)=>v==null?'—':(100*v).toFixed(2)+'%'
const mm=(v?:number)=>v==null?'—':Number((v*1000).toFixed(1))+' mm'

export function OutlineCard({trial:t}:{trial:OutlineTrial}){
  const [mode,setMode]=useState('叠加')
  if(!t.after.length||!t.before.length)return <p className="ls-warning">{t.reason}</p>
  const both=[...t.before,...t.after]
  const x=both.map(c=>c[0]),y=both.map(c=>c[1])
  const width=Math.max(...x)-Math.min(...x),height=Math.max(...y)-Math.min(...y)
  const scale=Math.max(width,height,1)*.045
  const view=[Math.min(...x)-scale,-Math.max(...y)-scale,width+2*scale,height+2*scale].join(' ')
  const outline=(p:number[][])=>p.map(([a,b])=>a+','+-b).join(' ')
  return <div className="ls-outlineCompare">
    <div className="ls-line"><b>板边对照</b><div className="ls-diffToggle ls-push" role="group" aria-label="轮廓显示">
      {['原始','叠加','规整'].map(m=><button key={m} aria-pressed={mode===m} onClick={()=>setMode(m)}>{m}</button>)}
    </div></div>
    <svg role="img" aria-label={t.key+' 板边俯视对照 · '+mode} viewBox={view}>
      {mode!=='原始'&&<polygon points={outline(t.after)} vectorEffect="non-scaling-stroke" fill="var(--accent)" fillOpacity=".1" stroke="var(--accent)" strokeWidth="1.7"/>}
      {mode!=='规整'&&<polygon points={outline(t.before)} vectorEffect="non-scaling-stroke" stroke="currentColor" fill="none" strokeWidth="1.2" strokeDasharray={mode==='叠加'?'3 2':undefined}/>}
    </svg>
    <div className="ls-compareTable">
      <div><small>俯视</small><b>原始</b><b className="ls-accent">规整</b></div>
      <div><small>轮廓边数</small><code>{t.before.length}</code><code>{t.after.length}</code></div>
      <div><small>面积 m²</small><code>{t.areaBefore.toFixed(2)}</code><code>{t.areaAfter.toFixed(2)}</code></div>
      <div><small>原生 P95</small><code>{mm(t.p95Before)}</code><code>{mm(t.p95After)}</code></div>
      <div><small>覆盖率</small><code>{percent(t.coverageBefore)}</code><code>{percent(t.coverageAfter)}</code></div>
      {t.paired&&<div><small>同点 P95</small><code>{mm(t.paired.before.p95)}</code><code>{mm(t.paired.after.p95)}</code></div>}
    </div>
    <small>面积变化 {t.areaAfter>=t.areaBefore?'+':''}{(t.areaAfter-t.areaBefore).toFixed(2)} m² · {((t.areaAfter/t.areaBefore-1)*100).toFixed(2)}%</small>
    {t.paired&&<small>{count(t.paired.count)} 个固定点，均差 {mm(t.paired.before.mean)} → {mm(t.paired.after.mean)}</small>}
    <small className={t.status==='blocked'?'ls-warning':''}>{t.reason}</small>
  </div>
}

export function SlabOptions({r,controls,focus}:{r:Run;controls:OptionControls;focus?:string}){
  const [open,setOpen]=useState('')
  const active=controls.active
  if(active&&!active.startsWith('slab-'))return null
  const trials=(r.slabTrials??[]).filter(t=>active?active==='slab-'+t.key:focus?focus===t.key:t.status==='ready')
  const revision=r.slabRevision?.find(t=>t.key===focus)
  const canStart=focus&&r.elements.some(e=>e.key===focus&&e.kind==='slab')&&!r.inspections?.[focus]&&
    !r.changes[focus]?.regularize&&!trials.length&&!active&&controls.previewSlab
  return <>
    {revision&&<div className="ls-option"><div className="ls-line"><b>已规整 {revision.key} 的板边</b><button className="ls-inline ls-push" onClick={()=>controls.pick()}>返回概览</button></div><OutlineCard trial={revision}/></div>}
    {canStart&&<button className="ls-btn full" disabled={!!controls.busy} onClick={()=>controls.previewSlab?.(focus)}>
      {controls.busy==='slab'?<LoaderCircle className="ls-spin"/>:<SquareDashed/>}
      {controls.busy==='slab'?'正在规整板边并复测':'试算方正板边'}<ArrowRight/></button>}
    {trials.map(t=>{
      const comparing=active==='slab-'+t.key
      const expanded=comparing||open===t.key||focus===t.key
      return <section className="ls-slabOption" key={t.key}>
        <button type="button" className="ls-foldtitle" aria-expanded={expanded}
          onClick={()=>comparing?controls.show():focus===t.key?controls.pick():setOpen(expanded?'':t.key)}>
          <ChevronRight size={13} className={expanded?'ls-down':''}/><b>{t.key}</b>规整板边
          <small className="ls-push">{t.after.length?t.before.length+' → '+t.after.length+' 边':'未生成'}</small>
        </button>
        {expanded&&<div className="ls-option">
          <OutlineCard trial={t}/>
          {t.hash&&<button className="ls-btn full" aria-pressed={comparing} onClick={()=>comparing?controls.show():controls.previewSlab?.(t.key)}>
            {comparing?<><EyeOff/>返回保留稿</>:<><Eye/>三维对照规整板边</>}</button>}
          {(!comparing||!!focus)&&t.status==='ready'&&controls.stageSlab&&!r.inspections?.[t.key]&&!controls.pending.includes(t.key)&&
            <button className="ls-btn full" disabled={!!controls.busy} onClick={()=>controls.stageSlab?.(t.key)}>将板边规整加入审查清单<ArrowRight/></button>}
        </div>}
      </section>
    })}
  </>
}
