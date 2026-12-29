import { SurfaceDistance, type DistanceRequest, type DistanceReply } from './surfaceDistance'

let task: SurfaceDistance
const reply=(value:DistanceReply,transfer:Transferable[]=[])=>self.postMessage(value,{transfer})
self.onmessage=({data}:MessageEvent<DistanceRequest>)=>{
  try {
    if (data==='finish') reply({summary:task.summary()})
    else if ('parts' in data) {
      task=new SurfaceDistance(data.parts,data.limit)
      reply({ready:true})
    } else {
      const bands=task.measure(data.xyz,data.stride)
      reply({bands},[bands.buffer])
    }
  } catch(e) {
    reply({error:e instanceof Error?e.message:'距离计算失败。'})
  }
}
