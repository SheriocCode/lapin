import { BufferAttribute, BufferGeometry, Vector3 } from 'three'
import { MeshBVH } from 'three-mesh-bvh'
import { inWorld } from '@lapin/engine/instances'
import type { RenderItem, SharedMesh } from '@lapin/engine/protocol'

export type FaceSet = Pick<RenderItem, 'positions' | 'indices'>
// Same non-physical volumes excluded by the viewport surface probe.
const skip = new Set(['IfcSpace', 'IfcOpeningElement', 'IfcAnnotation', 'IfcGrid', 'IfcEarthworksCut'])

export function targetFaces(render: ReadonlyMap<string,RenderItem>, meshes: ReadonlyMap<string,SharedMesh>, ids?: string[]) {
  const parts: FaceSet[] = []
  const targets = ids && new Set(ids)
  if (targets && !targets.size) throw Error('请先在三维中选择构件。')
  let count = 0
  for (const [id, item] of render) {
    if ((targets && !targets.has(id)) || skip.has(item.type)) continue
    const placed = inWorld(item, meshes)
    const before = parts.length
    for (const {positions, indices} of placed.parts?.length ? placed.parts : [placed]) {
      if (indices.length) parts.push({positions, indices})
    }
    if (parts.length > before) count++
  }
  if (!count) throw Error('目标没有可计算的三维表面。')
  return {parts, count}
}

export const palette = [0x26b9a5, 0x93d451, 0xffd048, 0xff8838, 0xf04255]
export function paintBands(bands: Uint8Array, stride: 3 | 4) {
  const rgb = new Uint8Array(bands.length * stride)
  for (let i=0; i<bands.length; i++) {
    const c = palette[bands[i]]
    rgb[stride*i] = c >> 16
    rgb[stride*i+1] = c >> 8
    rgb[stride*i+2] = c
  }
  return rgb
}

// BVH construction can reorder indices. Only the worker's private copy may change.
function surface(parts: FaceSet[]) {
  let size=0, length=0
  for (const part of parts) {
    size += part.positions.length
    length += part.indices.length
  }
  if (!length) throw Error('模型没有三角面。')
  const positions = new Float32Array(size), indices = new Uint32Array(length)
  let p=0, k=0
  for (const part of parts) {
    if (part.indices.length%3 || part.positions.length%3 || !part.positions.every(Number.isFinite))
      throw Error('模型网格无效。')
    positions.set(part.positions,p)
    for (const j of part.indices) {
      if (j<0 || j*3>=part.positions.length) throw Error('模型三角面索引无效。')
      indices[k++]=p/3+j
    }
    p+=part.positions.length
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(positions,3))
  geometry.setIndex(new BufferAttribute(indices,1))
  return new MeshBVH(geometry)
}

export class SurfaceDistance {
  private readonly tree: MeshBVH
  private readonly bins = [0,0,0,0,0]
  // Nearest-rank percentiles to 0.1 mm. Keep a histogram, never the full scan.
  private readonly histogram = new Map<number,number>()
  private sum=0
  private count=0

  constructor(parts: FaceSet[], private readonly limit: number) {
    if (!Number.isFinite(limit) || limit<=0) throw Error('请输入大于零的距离阈值。')
    this.tree=surface(parts)
  }

  measure(xyz: Float32Array, stride: 3 | 4) {
    if (xyz.length%stride) throw Error('点云记录不完整。')
    const out=new Uint8Array(xyz.length/stride)
    const point=new Vector3(), hit={point:new Vector3(), distance:0, faceIndex:0}
    const t=this.limit
    for (let i=0; i<out.length; i++) {
      point.fromArray(xyz,i*stride)
      if (!Number.isFinite(point.x+point.y+point.z) || !this.tree.closestPointToPoint(point,hit) || !Number.isFinite(hit.distance))
        throw Error('无法计算点到表面的距离。')
      const d=hit.distance*1000
      const band=d<=t/2?0:d<=t?1:d<=2*t?2:d<=5*t?3:4
      out[i]=band
      this.bins[band]++
      this.sum+=d
      const key=Math.round(d*10)
      this.histogram.set(key,(this.histogram.get(key)??0)+1)
    }
    this.count+=out.length
    return out
  }

  summary() {
    if (!this.count) throw Error('没有可计算的测点。')
    const keys=Array.from(this.histogram.keys()).sort((a,b)=>a-b)
    const percentile=(q:number)=>{
      let rank=Math.ceil(this.count*q)
      for (const k of keys) if ((rank-=this.histogram.get(k)!)<=0) return k/10
      throw Error('距离统计不完整。')
    }
    return {count:this.count,bins:this.bins,mean:this.sum/this.count,median:percentile(.5),p95:percentile(.95)}
  }
}

export type DistanceSummary = ReturnType<SurfaceDistance['summary']>
export type DistanceRequest = {parts:FaceSet[]; limit:number} | {xyz:Float32Array; stride:3|4} | 'finish'
export type DistanceReply = {error:string} | {ready:true} | {bands:Uint8Array} | {summary:DistanceSummary}
