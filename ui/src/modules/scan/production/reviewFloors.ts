import { create } from 'zustand'
import { notify, useUi } from '@lapin/app/store'
import { useSession } from '@lapin/engine/session'
import { num, storeys } from '@lapin/engine/model'
import { useCamera } from '@lapin/viewport/camera'
import { modelBounds, useSectionBox, type SectionBox } from '@lapin/viewport/sectionBox'
import { captureCamera, restoreCamera, type Kept3d } from '@lapin/viewport/viewState3d'

export type Level={id:string;name:string;z:number}
export function levels(){
  return storeys(useSession.getState()).map(n=>({id:n.id,name:n.name,z:num(n,'elevation')})).filter(l=>Number.isFinite(l.z))
}

// Use the next distinct native elevation. A roof without a higher storey
// ends at the model extent. Offset both ends equally to keep the floor
// surface visible. This is a height band, not a guessed slab thickness.
export function floorRange(list:Level[],id:string,bounds:SectionBox){
  const level=list.find(l=>l.id===id)
  if(!level)return
  const next=list.find(l=>l.z>level.z+.05)
  const bottom=level.z-.04
  const top=next?next.z-.04:Math.max(bounds.max[2],level.z+.5)
  return {min:[bounds.min[0],bounds.min[1],bottom],max:[bounds.max[0],bounds.max[1],top]} satisfies SectionBox
}

type Slice={
  path:string;id:string;box:SectionBox;bounds:SectionBox;planCut:boolean
  previous:{box:SectionBox|null;hidden:boolean};camera:Kept3d;storeyId:string|null
}
export const useFloor=create<{slice?:Slice}>(()=>({}))
export function currentFloor(){
  const slice=useFloor.getState().slice
  return slice&&slice.path===useSession.getState().doc?.path&&useSectionBox.getState().box===slice.box?slice:undefined
}

export function leaveFloor(restore=true){
  const active=currentFloor()
  useFloor.setState({slice:undefined})
  if(!active)return
  useSectionBox.setState(active.previous)
  if(restore){
    restoreCamera(useCamera.getState().api,active.camera)
    useUi.setState({storeyId:active.storeyId,selected:[],selection:null})
  }
}

export function overlapsFloor(bounds?:readonly number[],box=currentFloor()?.box){
  return !!bounds&&(!box||bounds[2]<box.max[2]&&bounds[5]>box.min[2])
}

export function frameFloor(){
  const active=currentFloor()
  if(!active)return
  const {min,max}=active.box
  useCamera.getState().api?.fitBox?.({min:{x:min[0],y:min[1],z:min[2]},max:{x:max[0],y:max[1],z:max[2]}},false)
}

export function inspectFloor(id:string,fit=false,planCut=currentFloor()?.planCut??false){
  const {doc,render,meshes}=useSession.getState()
  const {view,view3dId,storeyId}=useUi.getState()
  const camera=useCamera.getState()
  if(!doc?.path||view!=='3d'||view3dId&&view3dId!=='3d'||!camera.api)return
  const old=currentFloor()
  const bounds=old?.bounds??modelBounds(render.values(),1,0,meshes)
  if(!bounds){notify('请等待模型加载完成。');return}
  const box=floorRange(levels(),id,bounds)
  if(!box)return
  if(planCut)box.max[2]=Math.min(box.max[2],box.min[2]+1.24)
  const {box:prior,hidden}=useSectionBox.getState()
  const slice:Slice={path:doc.path,id,box,bounds,planCut,
    previous:old?.previous??{box:prior,hidden},camera:old?.camera??captureCamera(camera),
    storeyId:old?old.storeyId:storeyId}
  useFloor.setState({slice})
  useSectionBox.setState({box,hidden:true})
  useUi.setState({storeyId:id,selected:[],selection:null})
  if(fit)frameFloor()
  else camera.api.orbitTo({target:{...camera.target,z:(box.min[2]+box.max[2])/2}},false)
}

// Never undo a box subsequently edited with native controls. Release before
// file switches so a floor in one building cannot cut another one.
export function watchFloors(){
  const document=useSession.subscribe((s,prev)=>{
    if(s.doc?.path!==prev.doc?.path){
      const slice=useFloor.getState().slice
      if(slice&&useSectionBox.getState().box===slice.box)useSectionBox.setState({box:null,hidden:false})
      useFloor.setState({slice:undefined})
    }
  })
  const section=useSectionBox.subscribe(s=>{
    const slice=useFloor.getState().slice
    if(slice&&slice.box!==s.box)useFloor.setState({slice:undefined})
  })
  return ()=>{document();section()}
}
