import { arcOf } from '@lapin/viewport/arc'
import { inWorld } from '@lapin/engine/instances'
import { query, useSession } from '@lapin/engine/session'
import { decodeFloat32, hasCloud, selectedElements, type DeviationPointsDto } from '../scan'
import type { Context } from './codexSession'
import { bounds, drawSection, type Part, type Slice, type Source } from './sectionEvidence'
import type { MeshElement } from './types'

async function resource(url:string,signal:AbortSignal){
  const res=await fetch(url,{signal,mode:'same-origin',redirect:'error',cache:'no-store'})
  if(!res.ok)throw Error('当前点云样本或构件尚未就绪。')
  return res
}
async function taskSource(ctx:Context,signal:AbortSignal):Promise<Source>{
  const {project,run,selected,box,comparing}=ctx
  if(comparing)throw Error('请先返回保留稿再生成剖面。')
  if(!project?.scan||run&&run.project!==project.id)throw Error('请先选择已索引的点云项目。')
  const parts:Part[]=[]
  let wall=false
  if(selected){
    const target=run?.elements.find(e=>e.key===selected)
    if(!target||!run?.draftHash)throw Error('请先选择已生成的草稿构件。')
    const mesh:{elements:MeshElement[]}=await (await resource('/api/runs/'+run.id+'/mesh.json',signal)).json()
    const item=mesh.elements.find(e=>!e.previous&&e.key===selected&&e.id===target.modelId)
    if(!item)throw Error('模型标识已变化，请重新选择。')
    parts.push(item)
    wall=item.kind==='wall'
  }
  const region=!!run?.samples
  const url=region?'/api/runs/'+run!.id+'/region.bin':'/api/projects/'+project.id+'/cloud.bin'
  const data=await (await resource(url,signal)).arrayBuffer()
  if(!data.byteLength||data.byteLength%16)throw Error('点云预览为空或损坏。')
  return {kind:region?'草稿区域采样':'项目预览采样',xyz:new Float32Array(data),stride:4,origin:[0,0,0],wall,
    box:parts.length?bounds(parts):box,clip:box,parts,total:region?run!.points??data.byteLength/16:project.scan.points}
}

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
export function sectionReader(ctx:Context,signal:AbortSignal){
  let source:Promise<Source>|undefined
  return async(slice:Slice)=>{
    signal.throwIfAborted()
    const data=await (source??=ctx.page?taskSource(ctx,signal):nativeSource())
    signal.throwIfAborted()
    return drawSection(data,slice)
  }
}
