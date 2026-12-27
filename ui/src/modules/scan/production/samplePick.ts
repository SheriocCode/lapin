import { createContext } from 'react'
import { Frustum, Matrix4, Points, Vector3, type Camera, type Object3D } from 'three'
import type { CameraApi } from '@lapin/viewport/camera'
import type { ClipPlane } from '@lapin/viewport/section3d'
import type { FieldMark } from './types'
import type { Cloud } from './viewer/cloud'

type Sample={source:string; point:FieldMark['point']}
export const SamplePicker=createContext<((x:number,y:number)=>Sample|undefined)|undefined>(undefined)
type Screen=Pick<DOMRect,'left'|'top'|'width'|'height'>

// On demand for marking and navigation. Walk the active LOD or the packed preview, never the original file.
// Project in the actual camera (including its shifted lens) and CSS viewport.
export function pickSample(root:Object3D,camera:Camera,rect:Screen,x:number,y:number,
  planes:ClipPlane[],probe:CameraApi['probe'],through:boolean,radius=4):Sample|undefined {
  if(!rect.width||!rect.height||(!through&&!probe))return
  const eye=new Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse)
  const screen=new Matrix4(),v=new Vector3()
  const px=x-rect.left,py=y-rect.top
  // Narrow the camera frustum to the pick square before walking streamed tiles.
  const crop=new Matrix4().makeScale(rect.width/(2*radius),rect.height/(2*radius),1)
  crop.setPosition((rect.width/2-px)/radius,(py-rect.height/2)/radius,0)
  const cone=new Frustum().setFromProjectionMatrix(crop.multiply(eye))
  type Candidate=Sample&{sx:number;sy:number;distance:number;depth:number}
  // One nearest sample per pixel limits the number of native surface queries.
  const cells=new Map<number,Candidate>()
  root.traverseVisible(obj=>{
    if(!(obj instanceof Points)||!obj.material.visible||!obj.layers.test(camera.layers))return
    const g=obj.geometry,attr=g.getAttribute('position')
    if(g.boundingSphere&&!cone.intersectsObject(obj))return
    const ranges:Cloud['sources']=obj.userData.scanSources
    if(!attr||(!ranges&&!obj.userData.pointCloud))return
    screen.multiplyMatrices(eye,obj.matrixWorld)
    const end=Math.min(g.index?.count??attr.count,g.drawRange.start+g.drawRange.count)
    for(let i=g.drawRange.start;i<end;i++){
      const k=g.index?g.index.getX(i):i
      v.fromBufferAttribute(attr,k).applyMatrix4(screen)
      if(!(Math.abs(v.z)<=1&&Math.abs(v.x)<=1&&Math.abs(v.y)<=1))continue
      const sx=(v.x+1)*rect.width/2,sy=(1-v.y)*rect.height/2
      const distance=(sx-px)**2+(sy-py)**2
      if(distance>radius*radius)continue
      const key=Math.floor(sy)*Math.ceil(rect.width)+Math.floor(sx)
      const previous=cells.get(key),depth=v.z
      if(previous&&previous.depth<=depth)continue
      const source=ranges?ranges.find(r=>k<r.end)?.id:obj.userData.pointCloud
      if(!source)continue
      v.fromBufferAttribute(attr,k).applyMatrix4(obj.matrixWorld)
      if(planes.some(({normal:n,constant:c})=>n[0]*v.x+n[1]*v.y+n[2]*v.z+c<0))continue
      cells.set(key,{source,point:[v.x,v.y,v.z],sx,sy,distance,depth})
    }
  })
  for(const c of [...cells.values()].sort((a,b)=>a.distance-b.distance||a.depth-b.depth)){
    if(!through){
      const hit=probe!(rect.left+c.sx,rect.top+c.sy,{skipAnnotations:true}).hit
      if(hit&&v.fromArray(hit.point).applyMatrix4(eye).z<c.depth)continue
    }
    return {source:c.source,point:c.point}
  }
}
