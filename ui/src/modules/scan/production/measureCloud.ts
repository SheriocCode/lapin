import { surveyBatches } from './scanStream'
import type { Preview } from './cloudOverlay'
import { defaultDistanceRules, type DistanceRules, type DistanceStats } from './distanceRules'
import type { DistanceReply, DistanceRequest, FaceSet } from './surfaceDistance'

export type FitColors = { cloud:Preview['cloud']; bands:Map<string,Uint8Array> }
export type Distances = Map<string,Float32Array>
type Send = (request:DistanceRequest)=>Promise<DistanceReply>
const batchSize=125000

// One transfer in flight. Only send disposable copies, never detach a viewport or saved buffer.
async function run(init:Extract<DistanceRequest,{rules:DistanceRules}>, signal:AbortSignal,
  process:(send:Send)=>Promise<void>) {
  signal.throwIfAborted()
  const worker=new Worker(new URL('./surfaceDistance.worker.ts',import.meta.url),{type:'module'})
  const send:Send=async message=>{
    signal.throwIfAborted()
    let abort:()=>void
    try {
      return await new Promise<DistanceReply>((resolve,reject)=>{
        abort=()=>reject(signal.reason)
        signal.addEventListener('abort',abort,{once:true})
        worker.onerror=worker.onmessageerror=()=>reject(Error('无法运行本地距离计算。'))
        worker.onmessage=({data}:MessageEvent<DistanceReply>)=>{
          if ('error' in data) reject(Error(data.error))
          else resolve(data)
        }
        const input=message==='finish' ? undefined : 'xyz' in message ? message.xyz :
          'distances' in message ? message.distances : undefined
        worker.postMessage(message,input?[input.buffer]:[])
      })
    } finally {
      signal.removeEventListener('abort',abort!)
    }
  }
  try {
    if (!('ready' in await send(init))) throw Error('距离计算未启动。')
    await process(send)
    const reply=await send('finish')
    signal.throwIfAborted()
    if (!('summary' in reply) || reply.summary.count!==init.total) throw Error('索引点数与文件不符，请刷新或重建索引。')
    return reply.summary
  } finally {
    worker.terminate()
  }
}

export async function measureCloud(cloud:Preview['cloud'], parts:FaceSet[], total:number, settings:DistanceRules|number,
  signal:AbortSignal, progress:(done:number)=>void) {
  // Remove numeric settings and colors wrapper when CloudFit adopts independent rules.
  const rules=typeof settings==='number' ? {...defaultDistanceRules(),threshold:settings,
    stops:[settings/2,settings,2*settings,5*settings]} : settings
  const bands=new Map<string,Uint8Array>()
  const distances:Distances=new Map()
  const summary=await run({parts,total,rules},signal,async send=>{
    let done=0
    const batch=async(xyz:Float32Array,stride:3|4)=>{
      const n=xyz.length/stride
      const reply=await send({xyz,stride})
      if (!('bands' in reply) || reply.bands.length!==n || reply.distances?.length!==n)
        throw Error('距离计算未完成。')
      progress(done+=n)
      signal.throwIfAborted()
      return {bands:reply.bands,distances:reply.distances}
    }
    if ('resources' in cloud) {
      const snapshot=cloud.resources
      for await (const {xyz,ranges} of surveyBatches(cloud,signal)) {
        const result=await batch(xyz,3)
        let offset=0
        for (const {key,start,end} of ranges) {
          if (distances.has(key) || start!==offset || end<start) throw Error('点云分块无效。')
          distances.set(key,result.distances.subarray(start,end))
          bands.set(key,result.bands.subarray(start,end))
          offset=end
        }
        if (offset!==result.distances.length || snapshot!==cloud.resources) throw Error('点云已更新，请重新计算。')
      }
    } else {
      if (cloud.xyz.length!==cloud.count*4 || cloud.count!==total) throw Error('点云记录不完整。')
      const mm=new Float32Array(total), indices=new Uint8Array(total)
      for (let i=0;i<total;i+=batchSize) {
        const result=await batch(cloud.xyz.slice(i*4,(i+batchSize)*4),4)
        mm.set(result.distances,i)
        indices.set(result.bands,i)
      }
      distances.set('preview',mm)
      bands.set('preview',indices)
    }
  })
  return {summary,distances,bands,colors:{cloud,bands}}
}

// Pass the previous summary for edits, omit it to derive fresh statistics on reload.
// Colour and visibility edits can reuse the existing bands without calling this.
export async function rebinDistances(distances:ReadonlyMap<string,Float32Array>, rules:DistanceRules,
  signal:AbortSignal, stats?:DistanceStats, progress?:(done:number)=>void) {
  let total=0, done=0
  for (const values of distances.values()) total+=values.length
  const bands=new Map<string,Uint8Array>()
  const summary=await run({rules,total,stats},signal,async send=>{
    for (const [key,values] of distances) {
      const indices=new Uint8Array(values.length)
      for (let i=0;i<values.length;i+=batchSize) {
        const chunk=values.slice(i,i+batchSize)
        const n=chunk.length
        const reply=await send({distances:chunk})
        if (!('bands' in reply) || reply.bands.length!==n) throw Error('距离分档未完成。')
        indices.set(reply.bands,i)
        done+=n
        progress?.(done)
        signal.throwIfAborted()
      }
      bands.set(key,indices)
    }
  })
  return {summary,bands}
}
