import { expect, it, vi } from 'vitest'
import { MeshBVH } from 'three-mesh-bvh'
import { CloudFitSession } from './cloudFitSession'
import { readDisplay } from './scanStream'
import type { DistanceReply, DistanceRequest } from './surfaceDistance'
import type { ScanSource } from './types'

// LAPIN_C2M_BENCH=1 pnpm --dir ui exec vitest run c2mRemount.test.ts
// Deliver the real worker messages locally. No disk cache, network, renderer or GPU.
const port={
  onmessage:(_event:{data:DistanceRequest})=>{},
  postMessage:(_reply:DistanceReply,_options:StructuredSerializeOptions)=>{}
}
class LocalWorker {
  onmessage!:(event:{data:DistanceReply})=>void
  postMessage(message:DistanceRequest,transfer:Transferable[]){
    port.postMessage=(reply,options)=>this.onmessage({data:structuredClone(reply,options)})
    port.onmessage({data:structuredClone(message,{transfer})})
  }
  terminate(){}
}

it.skipIf(!process.env.LAPIN_C2M_BENCH).each([1_000_000,15_000_000])('counts C2M verification reads for %i points',async total=>{
  const size=125000
  const nodes=Array.from({length:total/size},(_,i)=>['r'+i.toString(8).padStart(3,'0'),size])
  const source={id:'synthetic',scan:{points:total,samples:1,bounds:[0,0,0,1,1,1]}} as ScanSource
  const index={min:[0,0,0],step:[1,1,1/64],size:1,nodes,intensityRange:[0,255]}
  const tile=new Uint8Array(18*size)
  const view=new DataView(tile.buffer)
  for(let i=0;i<size;i++)view.setInt32(i*12+8,i%8,true)
  let read=0, queries=0, requests=0
  vi.stubGlobal('fetch',async(url:string)=>{
    if(url.endsWith('/tiles'))return Response.json(index)
    const names=new URL(url,'http://localhost').searchParams.get('nodes')!.split(',')
    const bytes=new Uint8Array(names.length*tile.length)
    names.forEach((_,i)=>bytes.set(tile,i*tile.length))
    requests++
    read+=size*names.length
    return new Response(bytes)
  })
  // A spy retaining 15 million argument lists would dominate the measurement.
  const closest=MeshBVH.prototype.closestPointToPoint
  MeshBVH.prototype.closestPointToPoint=function(...args){
    queries++
    return closest.apply(this,args)
  }
  try{
    vi.stubGlobal('self',port)
    vi.stubGlobal('Worker',LocalWorker)
    await import('./surfaceDistance.worker')
    const parts=[{positions:Float32Array.of(0,0,0,1,0,0,0,1,0),indices:Int32Array.of(0,1,2)}]
    const load=async()=>({
      cloud:await readDisplay('synthetic',undefined,[source],new AbortController().signal,()=>{}),
      total,sources:[],faces:()=>({parts,label:'triangle'})
    })
    const session=new CloudFitSession({id:'synthetic',model:'test.lapin'},false)
    const state=session.store.getState
    const phase=async(name:string,operation:()=>Promise<void>,points=0,bvh=0)=>{
      read=queries=requests=0
      const start=performance.now()
      await operation()
      console.log({total,name,ms:performance.now()-start,requests,read,bytes:18*read,queries,rss:process.memoryUsage().rss})
      expect(state().error).toBeUndefined()
      expect(state().result?.summary.count).toBe(total)
      expect(read).toBe(points)
      expect(queries).toBe(bvh)
    }
    await phase('calculate',async()=>session.calculate(await load(),null),total,total)
    const distances=state().result!.distances
    expect(distances.size).toBe(nodes.length)
    session.detach()
    await phase('remount',async()=>session.attach(await load()),total)
    expect(state().result!.distances).toBe(distances)
    await phase('off',()=>session.change({coloring:false}))
    expect(state().coloring).toBe(false)
    await phase('on',()=>session.change({coloring:true}),total)
    expect(state().coloring).toBe(true)
    await phase('stops',()=>session.change({rules:{...state().rules,stops:[20,40,60,80]}}))
    expect(state().result!.summary.bins).toEqual([2,1,1,2,2].map(n=>n*total/8))
    const bands=state().result!.bands
    await phase('color',()=>session.change({rules:{...state().rules,colors:Array(5).fill('#123456')}}))
    expect(state().rules.colors[0]).toBe('#123456')
    expect(state().result!.bands).toBe(bands)
    expect(state().result!.distances).toBe(distances)
  }finally{
    MeshBVH.prototype.closestPointToPoint=closest
    vi.unstubAllGlobals()
  }
},180000)
