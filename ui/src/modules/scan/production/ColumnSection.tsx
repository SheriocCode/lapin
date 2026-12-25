import { useState } from 'react'
import type { ColumnSection as Section, Observation } from './autonomy'
import { count, percent } from './runtime'

import { sectionPaths } from './sectionMap'

export function SectionMap({section:s,floor=false}:{section:Section;floor?:boolean}) {
  const paths=sectionPaths(s,floor)
  const c=s.size/2
  if(!paths.length)return null
  return <svg className="ls-sectionMap" viewBox={'0 0 '+s.size+' '+s.size} role="img"
    aria-label={floor?'柱底 ±20 mm 的回波及圆柱投影':'柱身俯视回波、圆柱轮廓'+(s.arms?'与实测折角':'')}>
    <path d={'M0 '+c+'H'+s.size+'M'+c+' 0V'+s.size} stroke="currentColor" opacity=".18" strokeWidth=".2"/>
    <g fill="currentColor" shapeRendering="crispEdges">
      {paths.map((d,i)=>d&&<path key={i} d={d} opacity={Math.min(1,.16+i*.113)}/>)}
    </g>
    <circle cx={c} cy={c} r={s.radius/s.step} fill="none" stroke="var(--accent)" strokeWidth=".54" strokeDasharray="1.5 .65"/>
    {!floor&&s.arms?.map(([x,y,a,b],i)=>
      <line key={i} x1={c+x/s.step} y1={c-y/s.step} x2={c+a/s.step} y2={c-b/s.step} stroke="var(--ink)" strokeWidth=".55"/>)}
  </svg>
}

export function ColumnSection({o}:{o:Observation}){
  const m=o.metrics,s=m.section
  const [floor,setFloor]=useState(m.solidRisk===true&&!!s?.floorDensity)
  if(!s)return null
  const height=floor?'柱底 ±20 mm':'距柱底 '+Math.round(s.low*1000)+'–'+Math.round(s.high*1000)+' mm'
  const support=typeof m.planeSupport==='number'&&typeof m.roundSupport==='number'
  return <section className="ls-section">
    <div className="ls-line"><b>局部俯视</b>
      {s.floorDensity&&<div className="ls-diffToggle ls-push" role="group" aria-label="柱截面位置">
        <button type="button" aria-pressed={!floor} onClick={()=>setFloor(false)}>柱身</button>
        <button type="button" aria-pressed={floor} onClick={()=>setFloor(true)}>柱脚</button>
      </div>}
    </div>
    <div className="ls-sectionContents">
      <SectionMap section={s} floor={floor}/>
      <div>
        <small>{height}</small>
        <code>{count((floor?s.floorSamples:s.samples)??0)} 点</code>
        <small className="ls-circleKey">模型 Ø {Math.round(s.radius*2000)} mm</small>
        {floor?<><small>柱内地面回波</small><code>{Number(m.footInteriorSectors??0)} / 12 扇区</code></>:
          support?<><small className={s.arms?'ls-lineKey':''}>折面支持率</small><code>{percent(Number(m.planeSupport))}</code>
            <small>圆面支持率</small><code>{percent(Number(m.roundSupport))}</code></>:
            <small>没有可靠折角拟合</small>}
      </div>
    </div>
    <small>每格 {Math.round(s.step*1000)} mm · 青色越明显，回波越密</small>
  </section>
}
