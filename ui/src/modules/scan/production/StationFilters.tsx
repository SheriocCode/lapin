import { useState } from 'react'
import { activeStorey } from '@lapin/engine/session'
import { useUi } from '@lapin/app/store'
import { filterStations, restoreStations, useCloudOverlay, visibleSources } from './cloudOverlay'
import { floorSources } from './stationFloors'
import type { useStationFloors } from './useStationFloors'
import type { Project } from './types'

export function StationFilters({project,data}:{project:Project;data:ReturnType<typeof useStationFloors>}){
  const {draft,floors,assignments,registered}=data
  const current=useUi(s=>s.storeyId)??activeStorey()?.id
  const [choice,choose]=useState<{native:typeof current;id:string}>()
  const raw=useCloudOverlay(s=>s.rawDraft)
  const saved=useCloudOverlay(s=>s.returnView)
  const restore=saved?.project===project.id&&saved.draft===draft?.id
  const available=visibleSources(project,undefined,draft?.id===raw?undefined:registered)
  const selected=choice&&choice.native===current&&floors.some(l=>l.id===choice.id)?choice.id:current??''
  const here=floorSources(available,assignments,floors,selected,false)
  const near=floorSources(available,assignments,floors,selected,true)
  const proposed=available.filter(s=>!s.group&&assignments.has(s.id)).length
  const apply=(items:typeof available)=>filterStations(project,draft?.id,items)
  if(!project.references?.length&&!restore)return null
  return <div className="station-filters" role="group" aria-label="按楼层显示点云">
    {!!assignments.size&&<>
      <select aria-label="点云筛选楼层" value={selected} onChange={e=>choose({native:current,id:e.target.value})}>
        <option value="" disabled>选择楼层</option>
        {floors.map(l=><option key={l.id} value={l.id}>{l.name}{l.id===current?' · 当前':''}</option>)}
      </select>
      <button disabled={!here.length} onClick={()=>apply(here)}>本层 {here.length}</button>
      <button title="本层及上下相邻标高" disabled={!near.length} onClick={()=>apply(near)}>含相邻层 {near.length}</button>
    </>}
    <button disabled={!available.length} onClick={()=>apply(available)}>全部 {available.length}</button>
    {restore&&<button onClick={()=>restoreStations(project.id,draft?.id)}>恢复组合</button>}
    {!!proposed&&<small>含 {proposed} 份楼层建议</small>}
    {!!draft&&!assignments.size&&<small>可在点云资料中按楼层分组</small>}
  </div>
}
