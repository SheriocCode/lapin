import { surveyBatches } from './scanStream'
import type { Preview } from './cloudOverlay'
import type { DistanceReply, DistanceRequest, FaceSet } from './surfaceDistance'

export type FitColors = { cloud:Preview['cloud']; bands:Map<string,Uint8Array> }

export async function measureCloud(cloud: Preview['cloud'], parts: FaceSet[], total: number, limit: number,
  signal: AbortSignal, progress: (done:number)=>void) {
  signal.throwIfAborted()
  const worker=new Worker(new URL('./surfaceDistance.worker.ts',import.meta.url),{type:'module'})
  // Back pressure: one batch in flight, one byte per point retained for recolouring.
  const send=(message:DistanceRequest)=>new Promise<DistanceReply>((resolve,reject)=>{
    signal.throwIfAborted()
    const abort=()=>reject(signal.reason)
    signal.addEventListener('abort',abort,{once:true})
    worker.onerror=()=>{ signal.removeEventListener('abort',abort); reject(Error('无法运行本地距离计算。')) }
    worker.onmessage=({data}:MessageEvent<DistanceReply>)=>{
      signal.removeEventListener('abort',abort)
      if ('error' in data) reject(Error(data.error))
      else resolve(data)
    }
    worker.postMessage(message,typeof message==='object'&&'xyz' in message?[message.xyz.buffer]:[])
  })
  try {
    const bands=new Map<string,Uint8Array>()
    let done=0
    const batch=async(xyz:Float32Array,stride:3|4)=>{
      const n=xyz.length/stride
      const reply=await send({xyz,stride})
      if(!('bands' in reply)||reply.bands.length!==n)throw Error('距离计算未完成。')
      progress(done+=n)
      return reply.bands
    }
    await send({parts,limit})
    if('resources' in cloud){
      for await (const {xyz,ranges} of surveyBatches(cloud,signal)){
        const colors=await batch(xyz,3)
        for(const {key,start,end} of ranges)bands.set(key,colors.subarray(start,end))
      }
    }else{
      const colors=new Uint8Array(cloud.count)
      for(let i=0;i<cloud.count;i+=125000)
        colors.set(await batch(cloud.xyz.slice(i*4,(i+125000)*4),4),i)
      bands.set('preview',colors)
    }
    const reply=await send('finish')
    if(!('summary' in reply)||reply.summary.count!==total)throw Error('索引点数与文件不符，请刷新或重建索引。')
    return {summary:reply.summary,colors:{cloud,bands}}
  } finally {
    worker.terminate()
  }
}
