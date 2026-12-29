import { Frustum, Matrix4, type Camera, type Box3 } from 'three'
import type { ClipPlane } from '@lapin/viewport/section3d'

export const densityLabels={auto:'跟随视图',fast:'流畅',balanced:'均衡',precise:'高精度',full:'原始密度',custom:'自定义'}
export type Density=keyof typeof densityLabels
export type DetailState={budget:number; wanted:number; limited:boolean; moving:boolean; full:boolean}
export function customLimit(value:number) {
  return Number.isFinite(value)?Math.max(50,Math.min(1200,Math.round(value))):300
}
export function densityPolicy(mode:Density,limit:number,native:number,moving:boolean) {
  const budget={auto:native,fast:1_500_000,balanced:3_000_000,precise:6_000_000,full:12_000_000,custom:customLimit(limit)*10_000}[mode]
  const full=mode==='full'||mode==='custom'
  return {budget:moving?Math.min(budget,1_500_000):budget,full,
    spacing:moving||mode==='fast'?undefined:full?0:mode==='precise' ? 0.35 : 0.75}
}

// Cull only cubes wholly outside a cut. Plane normals point into the kept half-space.
export function insideCut(box:Box3,planes:ClipPlane[]) {
  return planes.every(({normal:[x,y,z],constant})=>
    constant+x*(x<0?box.min.x:box.max.x)+y*(y<0?box.min.y:box.max.y)+z*(z<0?box.min.z:box.max.z)>=0)
}
export function densityStatus(s:DetailState,drawn:number) {
  if(s.moving)return '移动中 · 停稳后细化'
  if(drawn<s.wanted)return '正在加载分块'
  if(!s.wanted)return '视野内无分块'
  if(s.limited)return '已达预算 · 可放大或缩小剖切范围'
  return s.full?'可见分块已全部加载':'按需加载完成'
}

// Rectangle in viewport fractions, independent of display scaling and lens shift.
export type DetailRect={left:number;top:number;width:number;height:number}
export function detailFrustum(camera:Camera,r:DetailRect) {
  const crop=new Matrix4().set(
    1/r.width,0,0,(1-2*r.left-r.width)/r.width,
    0,1/r.height,0,(2*r.top+r.height-1)/r.height,
    0,0,1,0,0,0,0,1)
  camera.updateMatrixWorld()
  return new Frustum().setFromProjectionMatrix(crop.multiply(camera.projectionMatrix).multiply(camera.matrixWorldInverse))
}
