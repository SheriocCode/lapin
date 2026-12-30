import { defaultDistanceRules, type DistanceRules, type DistanceSummary, type DistanceStats } from './distanceRules'
import { BufferAttribute, BufferGeometry, Vector3 } from 'three'
import { MeshBVH } from 'three-mesh-bvh'
import { placedPoints } from '@lapin/engine/instances'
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
    const instance=item.instance
    const mesh=instance && meshes.get(instance.mesh)
    if (instance && !mesh) throw Error('目标实例缺少网格。')
    const before = parts.length
    for (const {positions,indices} of mesh?.parts ?? (item.parts?.length ? item.parts : [item])) {
      if (indices.length) parts.push({positions:instance ? placedPoints(positions,instance.matrix) : positions, indices})
    }
    if (parts.length > before) count++
  }
  if (!count) throw Error('目标没有可计算的三维表面。')
  return {parts, count}
}

// Temporary exports for CloudFit and the viewport until they consume rules directly.
export { paintBands, type DistanceSummary } from './distanceRules'
export const palette=defaultDistanceRules().colors.map(hex=>parseInt(hex.slice(1),16))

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
  constructor(parts: FaceSet[]) {
    this.tree=surface(parts)
  }

  measure(xyz: Float32Array, stride: 3 | 4) {
    if (xyz.length%stride) throw Error('点云记录不完整。')
    const out=new Float32Array(xyz.length/stride)
    const point=new Vector3(), hit={point:new Vector3(), distance:0, faceIndex:0}
    for (let i=0; i<out.length; i++) {
      point.fromArray(xyz,i*stride)
      if (!Number.isFinite(point.x+point.y+point.z) || !this.tree.closestPointToPoint(point,hit) || !Number.isFinite(hit.distance))
        throw Error('无法计算点到表面的距离。')
      out[i]=hit.distance*1000
      if (!Number.isFinite(out[i])) throw Error('距离超出可存储范围。')
    }
    return out
  }
}

export type DistanceRequest =
  | {rules:DistanceRules; total:number; parts?:FaceSet[]; stats?:DistanceStats}
  | {xyz:Float32Array; stride:3|4}
  | {distances:Float32Array}
  | 'finish'
export type DistanceReply = {error:string} | {ready:true} | {bands:Uint8Array; distances?:Float32Array} | {summary:DistanceSummary}
