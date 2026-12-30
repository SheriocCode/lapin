import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { MeshBVH } from 'three-mesh-bvh'
import { defaultDistanceRules } from './distanceRules'
import { measureCloud, rebinDistances } from './measureCloud'
import { readDisplay } from './scanStream'
import type { DistanceReply, DistanceRequest } from './surfaceDistance'
import type { ScanSource } from './types'
import { decodeCloud } from './viewer/cloud'

const parts=[{positions:Float32Array.of(0,0,0,1,0,0,0,1,0),indices:Int32Array.of(0,1,2)}]
const signal=new AbortController().signal
const terminate=vi.fn()

// Execute the actual worker handler with structured clones and transferable buffers.
const scope={
  onmessage:(_event:{data:DistanceRequest})=>{},
  postMessage:(_data:DistanceReply,_options:StructuredSerializeOptions)=>{}
}
class LocalWorker {
  terminate=terminate
  onmessage!:(event:{data:DistanceReply})=>void
  postMessage(message:DistanceRequest,transfer:Transferable[]) {
    const data=structuredClone(message,{transfer})
    scope.postMessage=(reply,options)=>this.onmessage({data:structuredClone(reply,options)})
    scope.onmessage({data})
  }
}
beforeAll(async()=>{
  vi.stubGlobal('self',scope)
  await import('./surfaceDistance.worker')
})
beforeEach(()=>{
  vi.stubGlobal('self',scope)
  vi.stubGlobal('Worker',LocalWorker)
  terminate.mockClear()
})
afterEach(()=>{
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('measures preview once and reuses millimetres on rule edits and reload',async()=>{
  const query=vi.spyOn(MeshBVH.prototype,'closestPointToPoint')
  const cloud=decodeCloud(Float32Array.of(0,0,.015,0,0,0,-.03,NaN,0,0,.031,0).buffer)
  const first=await measureCloud(cloud,parts,3,30,signal,vi.fn())
  expect(first.distances.get('preview')).toEqual(Float32Array.of(15,30,31))
  expect(first.colors.bands.get('preview')).toEqual(Uint8Array.of(0,1,2))
  expect(first.summary.within).toBe(2)
  expect(query).toHaveBeenCalledTimes(3)
  const rules={...defaultDistanceRules(),threshold:29,stops:[10,20,31,50]}
  const edited=await rebinDistances(first.distances,rules,signal,first.summary)
  expect(edited.summary).toEqual({...first.summary,bins:[0,1,2,0,0],within:1})
  expect(await rebinDistances(first.distances,rules,signal)).toEqual(edited)
  expect(query).toHaveBeenCalledTimes(3)
  expect(cloud.xyz.length).toBe(12)
  expect(first.distances.get('preview')!.length).toBe(3)
  expect(terminate).toHaveBeenCalledTimes(3)
})

it('preserves tile keys, offsets, and order across survey batches',async()=>{
  const source={id:'aa',scan:{points:13,samples:2,bounds:[0,0,0,1,1,1]}} as ScanSource
  const nodes=Array.from({length:13},(_,i)=>['r'+i.toString(8),1])
  const index={min:[0,0,0],step:[1,1,.125],size:1,nodes,intensityRange:[0,500]}
  let offset=0
  vi.stubGlobal('fetch',async(url:string)=>{
    if (url.endsWith('/tiles')) return Response.json(index)
    const data=new ArrayBuffer(offset?18:12*18)
    for (let i=0;i<data.byteLength;i+=18) new DataView(data).setInt32(i+8,++offset,true)
    return new Response(data)
  })
  const cloud=await readDisplay('p',undefined,[source],signal,vi.fn())
  const progress=vi.fn()
  const result=await measureCloud(cloud,parts,13,defaultDistanceRules(),signal,progress)
  expect(progress.mock.calls).toEqual([[12],[13]])
  expect([...result.distances.keys()]).toEqual(nodes.map(([name])=>'aa/'+name))
  expect([...result.distances.values()].map(d=>d[0])).toEqual(nodes.map((_,i)=>(i+1)*125))
  expect((await rebinDistances(result.distances,defaultDistanceRules(),signal)).bands).toEqual(result.bands)
})

it('cancels between preview batches and terminates on worker or count errors',async()=>{
  const controller=new AbortController()
  const cloud=decodeCloud(new Float32Array(125001*4).buffer)
  const progress=vi.fn(()=>controller.abort())
  await expect(measureCloud(cloud,parts,cloud.count,30,controller.signal,progress)).rejects.toMatchObject({name:'AbortError'})
  expect(progress.mock.calls).toEqual([[125000]])
  await expect(measureCloud(cloud,parts,1,30,signal,vi.fn())).rejects.toThrow('记录')
  await expect(rebinDistances(new Map(),defaultDistanceRules(),signal)).rejects.toThrow('测点')
  await expect(rebinDistances(new Map([['a',Float32Array.of(Infinity)]]),defaultDistanceRules(),signal)).rejects.toThrow('数值')
  expect(terminate).toHaveBeenCalledTimes(4)
})
