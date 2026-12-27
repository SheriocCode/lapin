import { arcOf } from '@lapin/viewport/arc'
import { inWorld } from '@lapin/engine/instances'
import { query, useSession } from '@lapin/engine/session'
import { decodeFloat32, hasCloud, selectedElements, type DeviationPointsDto } from '../scan'
import { bounds, drawSection, type Slice, type Source } from './sectionEvidence'

async function nativeSource():Promise<Source>{
  const ids=selectedElements()
  if(ids.length!==1||!hasCloud())throw Error('请关联点云并选择一个实体构件。')
  const id=ids[0]
  const {render,meshes,doc,version,nodes}=useSession.getState()
  const item=render.get(id)
  if(!item)throw Error('未找到该构件的三维几何。')
  const placed=inWorld(item,meshes)
  const parts=(placed.parts?.length?placed.parts:[placed]).filter(p=>p.indices.length>=3)
  const box=bounds(parts)
  const sample=await query<DeviationPointsDto>('scan.deviationPoints',{id,max:120000})
  const now=useSession.getState()
  if(now.doc!==doc||now.version!==version||selectedElements().length!==1||selectedElements()[0]!==id)
    throw Error('工程或选择已变化，请重新取样。')
  if(!sample||sample.id!==id||!sample.count)throw Error('构件附近没有可用测点，请核对点云和工程坐标。')
  const xyz=decodeFloat32(sample.positions),distances=decodeFloat32(sample.distances)
  if(xyz.length!==sample.count*3||distances.length!==sample.count)throw Error('点云测点不完整。')
  const node=nodes.get(id)
  return {kind:'工程近面点',wall:node?.type==='IfcWall'&&arcOf(node.props)?.rise===0,xyz,distances,origin:sample.origin,stride:3,box,parts,
    radius:sample.radius,tolerance:sample.tolerance,total:sample.total}
}

// The same frozen sample supports successive slices. A new turn or selection gets a new reader.
export function sectionReader(signal:AbortSignal){
  let source:Promise<Source>|undefined
  return async(slice:Slice)=>{
    signal.throwIfAborted()
    const data=await (source??=nativeSource())
    signal.throwIfAborted()
    return drawSection(data,slice)
  }
}
