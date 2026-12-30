import { DistanceBinner } from './distanceRules'
import { SurfaceDistance, type DistanceRequest, type DistanceReply } from './surfaceDistance'

let surface:SurfaceDistance | undefined
let binner:DistanceBinner
const reply=(value:DistanceReply,transfer:Transferable[]=[])=>self.postMessage(value,{transfer})
self.onmessage=({data}:MessageEvent<DistanceRequest>)=>{
  try {
    if (data==='finish') reply({summary:binner.summary()})
    else if ('rules' in data) {
      binner=new DistanceBinner(data.rules,data.total,data.stats)
      surface=data.parts ? new SurfaceDistance(data.parts) : undefined
      reply({ready:true})
    } else if ('xyz' in data) {
      const distances=surface!.measure(data.xyz,data.stride)
      const bands=binner.add(distances)
      reply({bands,distances},[bands.buffer,distances.buffer])
    } else {
      const bands=binner.add(data.distances)
      reply({bands},[bands.buffer])
    }
  } catch(e) {
    reply({error:e instanceof Error?e.message:'距离计算失败。'})
  }
}
