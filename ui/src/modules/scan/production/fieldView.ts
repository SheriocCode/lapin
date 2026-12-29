import { notify, useUi } from '@lapin/app/store'
import { useSession } from '@lapin/engine/session'
import { useCamera, type Vec3 } from '@lapin/viewport/camera'
import { useSectionBox } from '@lapin/viewport/sectionBox'
import { restoreCamera } from '@lapin/viewport/viewState3d'
import { useCloudOverlay, visibleSources } from './cloudOverlay'
import { displayPlacements } from './displayClouds'
import { placedBox, sampleFrame, sameSampleFrame } from './surveyPlacement'
import { currentFloor } from './reviewFloors'
import { sourcesOf } from './scanSources'
import type { DirectDraft, FieldMark, Project } from './types'

export type Address={p:Project;draft:DirectDraft}
export function placedStations({p,draft}:Address){
  const placements=displayPlacements(p,draft.id)
  const all=sourcesOf(p)
  return draft.inputSnapshot?.items.map((item,i)=>{
    const source=all.find(s=>s.id===item.id)
    const matrix=placements?.get(item.id)
    const bounds=source?.available&&!source.error&&source.scan?.samples&&
      (draft.matchingSources?.includes(item.id)??(source.revision??0)===item.revision)?placedBox(source.scan.core,matrix):undefined
    const record=draft.stationReview?.find(s=>s.source===item.id)
    return {item,number:i+1,bounds,record}
  })??[]
}

// The rendered layer set is the authority, including changes from the native display menu.
export function useStation({p,draft}:Address){
  const layers=useCloudOverlay(s=>s.layers)
  const visible=useCloudOverlay(s=>s.visibility?.project===p.id&&s.visibility.on)
  useCloudOverlay(s=>s.temporary)
  if(!draft.survey||!visible)return
  const list=visibleSources(p,layers)
  if(list.length===1)return placedStations({p,draft}).find(s=>s.item.id===list[0].id)
}
export function displayStation(a:Address,source?:string,fit=false){
  const stations=placedStations(a)
  const station=stations.find(s=>s.item.id===source)
  if(source&&!station?.bounds){notify('本站资料或定位已变化，请先核对资料。');return false}
  const project=a.p.id
  const ids=new Set(stations.map(s=>s.item.id))
  useCloudOverlay.setState({visibility:{project,on:true},
    layers:{project,hidden:sourcesOf(a.p).filter(s=>!ids.has(s.id)).map(s=>s.id),solo:source}})
  if(fit){
    const boxes=stations.flatMap(s=>s.bounds&&(!source||s===station)?[s.bounds]:[])
    if(boxes.length){
      const edge=(i:number)=>Math[i<3?'min':'max'](...boxes.map(b=>b[i]))
      const floor=currentFloor()?.box
      useCamera.getState().api?.fitBox?.({min:{x:edge(0),y:edge(1),z:floor?.min[2]??edge(2)},max:{x:edge(3),y:edge(4),z:floor?.max[2]??edge(5)}},false)
    }
  }
  return true
}

export const xyz=({x,y,z}:Vec3):FieldMark['point']=>[x,y,z]
export const vec=([x,y,z]:number[])=>({x,y,z})
export function snapshot(point:FieldMark['point'],selection:string[],source?:string){
  const {azimuth,pitch,distance,target,ortho,twoPoint,zoom,fov}=useCamera.getState()
  const {box,hidden}=useSectionBox.getState()
  return {point,selection,source,view:{azimuth,pitch,distance,target:xyz(target),ortho,twoPoint:!!twoPoint,zoom,fov},
    cut:box?{min:box.min,max:box.max,rot:box.rot??0,hidden}:undefined}
}
export function sampleAvailable({p,draft}:Address,m:Pick<FieldMark,'source'|'sample'>){
  return !m.sample||!!m.source&&!displayPlacements(p,draft.id)?.has(m.source)&&sameSampleFrame(sampleFrame(p,draft,m.source),m.sample)
}

export function markText(m:FieldMark){
  return m.sample?'点云标记（工程坐标，米）('+m.point.map(n=>n.toFixed(3)).join(', ')+')\n'+m.note:m.note
}

export function revisit(a:Address,m:FieldMark){
  const {view,view3dId}=useUi.getState()
  const {api}=useCamera.getState()
  if(view!=='3d'||!api||view3dId&&view3dId!=='3d'){notify('请先打开默认三维视图。');return false}
  if(!sampleAvailable(a,m)){
    notify('原扫描或坐标已变化，请回到来源稿核对。')
    return false
  }
  if(m.sample){
    const project=a.p.id
    useCloudOverlay.setState({visibility:{project,on:true},layers:{project,hidden:[],solo:m.source}})
  }else if(m.source&&(!a.draft.survey||!displayStation(a,m.source))){
    useCloudOverlay.setState({visibility:{project:a.p.id,on:false}})
  }
  const {cut,view:v}=m
  useSectionBox.setState({box:cut?{min:cut.min,max:cut.max,rot:cut.rot}:null,hidden:!!cut?.hidden})
  restoreCamera(api,{...v,pose:{...v,target:vec(v.target)}})
  const selected=m.selection.filter(id=>useSession.getState().nodes.has(id))
  useUi.setState({selected,selection:selected.at(-1)??null})
  if(selected.length<m.selection.length)notify('部分构件在当前副本中已不存在。')
  return true
}
