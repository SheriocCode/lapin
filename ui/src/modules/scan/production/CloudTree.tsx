import { useState } from 'react'
import { ChevronDown, ChevronRight, Cloud, Crosshair, Eye, EyeOff, Focus, RefreshCw } from 'lucide-react'
import { notifyProblem, useUi } from '@lapin/app/store'
import { useSession } from '@lapin/engine/session'
import { useCamera } from '@lapin/viewport/camera'
import { draftPlacements, placedBox } from './surveyPlacement'
import { currentDirectCopy } from '../workCopy'
import { emptySurveyView, useCloudOverlay, visibleSources, type Layers } from './cloudOverlay'
import { groupedSources, sourcesOf, sourceState } from './scanSources'
import { api } from './runtime'
import type { Project, ScanSource } from './types'

export function CloudTree({project}:{project:Project}) {
  const [folded,fold]=useState(false)
  const path=useSession(s=>s.doc?.path)
  const empty=useSession(emptySurveyView)
  const view=useUi(s=>s.view)
  const id=project.id
  const all=sourcesOf(project)
  const current=useCloudOverlay(s=>s.layers)
  const layers:Layers=current?.project===id?current:{project:id,hidden:[]}
  const on=useCloudOverlay(s=>s.visibility?.project===id?s.visibility.on:!path)
  const copy=path?currentDirectCopy(path):undefined
  const connected=view==='3d'&&(empty||(copy?.project===id&&project.direct?.some(d=>d.id===copy.id&&d.status==='ready')))
  const raw=useCloudOverlay(s=>s.rawDraft)
  const draft=copy?.project===id?project.direct?.find(d=>d.id===copy.id):undefined
  const placements=draftPlacements(project,draft?.id,raw)
  const located=(s:ScanSource)=>!placements||placements.has(s.id)
  const visible=connected&&on?visibleSources(project,layers,placements):[]
  const readyCount=visibleSources(project,undefined,placements).length
  const allVisible=visible.length===readyCount
  function show(next:Layers,enabled=true) {
    useCloudOverlay.setState({layers:next,visibility:{project:id,on:enabled&&!!visibleSources(project,next,placements).length}})
  }
  function toggle(s:ScanSource) {
    const shown=new Set(visible.map(t=>t.id))
    if (shown.has(s.id)) shown.delete(s.id)
    else shown.add(s.id)
    const hidden=all.filter(t=>!shown.has(t.id)).map(t=>t.id)
    show({project:id,hidden})
  }
  function focus(items:ScanSource[]) {
    const boxes=items.flatMap(s=>s.available&&s.scan&&located(s)?[placedBox(s.scan.core,placements?.get(s.id))]:[])
    if (!boxes.length) return
    if (items.length>1) show({project:id,hidden:[]})
    else if (!visible.includes(items[0])) toggle(items[0])
    const edge=(k:number)=>k<3?Math.min(...boxes.map(b=>b[k])):Math.max(...boxes.map(b=>b[k]))
    useCamera.getState().api?.fitBox?.({min:{x:edge(0),y:edge(1),z:edge(2)},max:{x:edge(3),y:edge(4),z:edge(5)}},true)
  }
  return <section className="astra-sources" data-no-i18n aria-label="项目点云">
    <div>
      <button onClick={()=>fold(!folded)} aria-expanded={!folded} title={project.name}>
        {folded?<ChevronRight/>:<ChevronDown/>}<Cloud/>点云 <small>{visible.length} / {all.length}</small>
      </button>
      {all.length>1&&<><button disabled={!connected||!readyCount} onClick={()=>show({project:id,hidden:[]},!allVisible)}
        title={allVisible?'隐藏全部点云':'显示全部点云'} aria-label={allVisible?'隐藏全部点云':'显示全部点云'}>{visible.length?<Eye/>:<EyeOff/>}</button>
      <button disabled={!connected||!readyCount} title="定位全部点云" aria-label="定位全部点云" onClick={()=>focus(all)}><Crosshair/></button></>}
    </div>
    {!folded&&<>
      {groupedSources(all).flatMap(([group,items])=>{
        const ready=items.filter(s=>s.available&&s.scan&&located(s))
        const shown=ready.every(s=>visible.includes(s))
        const groupRow=group?<div key={'group-'+group} className="astra-group"><button disabled={!connected||!ready.length}
          aria-pressed={shown&&!!ready.length} title={'整组显隐 '+group} onClick={()=>{
            const hidden=all.filter(s=>items.includes(s)?shown:!visible.includes(s)).map(s=>s.id)
            show({project:id,hidden})
          }}>{shown?<Eye/>:<EyeOff/>}<span>{group}</span><small>{items.length}</small></button></div>:null
        return [groupRow,...items.map(s=>{
        const ready=!!(connected&&s.available&&s.scan&&located(s))
        const seen=visible.includes(s)
        return <div key={s.id}>
          <button disabled={!ready} aria-pressed={seen} aria-label={'显示 '+s.file} title={seen?'隐藏':'显示'} onClick={()=>toggle(s)}>{seen?<Eye/>:<EyeOff/>}</button>
          <button className="astra-source-label" title={s.error||s.file+' · '+(s.bytes/1048576).toFixed(1)+' MiB'} disabled={!ready} onClick={()=>focus([s])}>
            <span>{s.label||s.file}</span>
            <small>{s.id===id?'主点云':'本机参照'} · {located(s)?sourceState(s):'本稿无可用定位'}</small>
          </button>
          {s.error&&s.available?<button title="重新索引" aria-label="重新索引" onClick={()=>void api('index',{project:id,source:s.id}).catch(e=>notifyProblem(e.message))}><RefreshCw/></button>:
            all.length>1&&<button disabled={!ready} title={layers.solo===s.id?'退出单独显示':'单独显示'} aria-label={'单独显示 '+s.file}
              aria-pressed={on&&layers.solo===s.id} onClick={()=>show({...layers,solo:layers.solo===s.id?undefined:s.id})}><Focus/></button>}
          <button disabled={!ready} title={'定位 '+s.file} aria-label={'定位 '+s.file} onClick={()=>focus([s])}><Crosshair/></button>
        </div>
        })]
      })}
      {!connected?<small>请切换到空白工程或此项目副本的三维视图。</small>:all.length>1&&<small>{placements?'只显示本稿有定位记录的资料，坐标变换待审查。':'按各站原坐标显示，未应用稿件变换。'}</small>}
    </>}
  </section>
}
