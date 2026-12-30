import { surveyBatches } from './scanStream'
import { studioFetch } from '../../../engine/studio'
import type { Preview } from './cloudOverlay'
import type { FaceSet } from './surfaceDistance'
import type { ScanSource } from './types'

export type FitScope = { id:string; model:string }
type Target = string[] | null
type Entry = { token:string; input:string; points:number; target:Target; settings:unknown }
type Layout = [string,number][]
export type FitKey = FitScope & { target:Target; input:string; layout:Layout; points:number; geometry:string; order:Map<string,string> }
export type FitRef = FitScope & Pick<Entry,'token'|'input'>
const block=262144
const invalid='贴合度缓存与当前数据不符。'

async function sha(bytes:Uint8Array<ArrayBuffer>){
  const result=await crypto.subtle.digest('SHA-256',bytes)
  return Array.from(new Uint8Array(result),b=>b.toString(16).padStart(2,'0')).join('')
}
const jsonHash=(value:unknown)=>sha(new TextEncoder().encode(JSON.stringify(value)))

// Hash exact typed-array views, including nonzero offsets. Group small meshes
// into bounded buffers to avoid a WebCrypto round trip per triangle set.
export async function fitGeometry(parts:FaceSet[],signal:AbortSignal){
  const buffer=new Uint8Array(1024*1024)
  const hashes:string[]=[]
  let used=0
  for(const {positions,indices} of parts){
    for(const array of [new Uint32Array([positions.length,indices.length]),positions,indices]){
      const bytes=new Uint8Array(array.buffer,array.byteOffset,array.byteLength)
      for(let i=0;i<bytes.length;){
        const size=Math.min(buffer.length-used,bytes.length-i)
        buffer.set(bytes.subarray(i,i+size),used)
        used+=size
        i+=size
        if(used===buffer.length){
          signal.throwIfAborted()
          hashes.push(await sha(buffer))
          used=0
        }
      }
    }
  }
  if(used)hashes.push(await sha(buffer.subarray(0,used)))
  return hashes
}

// id = engineering project UUID, model = stable working document identity.
// Pass world-space targetFaces().parts and null for whole model. Preview
// sources must follow readLayers order and include active registration.
export async function cloudFitKey(scope:FitScope,target:Target,parts:FaceSet[],cloud:Preview['cloud'],
  sources:readonly {source:ScanSource;placement?:number[]}[],signal:AbortSignal,order=new Map<string,string>()):Promise<FitKey>{
  signal.throwIfAborted()
  const ids=target&&[...new Set(target)].sort()
  const faces=await fitGeometry(parts,signal)
  const layout:Layout=[], coordinates:string[]=[]
  const stations=('resources' in cloud?[...cloud.resources.values()]:sources).map(({source:s,placement})=>{
    if(placement&&!placement.every(Number.isFinite))throw Error(invalid)
    return [s.id,s.previewId,s.revision,s.bytes,s.output,placement]
  })
  if(!stations.length||!faces.length||ids?.length===0)throw Error(invalid)
  if('resources' in cloud){
    // Measurement captures these hashes from exactly the batches sent to the worker.
    // On reopen collect them afresh. A remounted renderer checks every tile again.
    if(!order.size){
      for await(const {ranges} of surveyBatches(cloud,signal,order))if(!ranges.length)throw Error(invalid)
    }
    for(const {source,tiles,missing} of cloud.resources.values()){
      if(!tiles||missing)throw Error(invalid)
      for(const [name,n] of tiles.index.nodes){
        const key=source.id+'/'+name, digest=order.get(key)
        if(!digest)throw Error(invalid)
        layout.push([key,n])
        coordinates.push(digest)
      }
    }
    if(order.size!==layout.length)throw Error(invalid)
  }else{
    layout.push(['preview',cloud.count])
    coordinates.push(await jsonHash(cloud.sources??null))
    for(let i=0;i<cloud.count;i+=block){
      signal.throwIfAborted()
      const bytes=cloud.xyz.slice(i*4,Math.min(i+block,cloud.count)*4)
      coordinates.push(await sha(new Uint8Array(bytes.buffer)))
    }
  }
  const points=layout.reduce((total,[,n])=>total+n,0)
  if(!points||new Set(layout.map(([key])=>key)).size!==layout.length)throw Error(invalid)
  const input=await jsonHash([scope.id,scope.model,ids,faces,stations,layout,coordinates])
  signal.throwIfAborted()
  return {...scope,target:ids,input,layout,points,geometry:faces.join(),order}
}

async function post(id:string,body:string|Uint8Array<ArrayBuffer>,signal?:AbortSignal,query=''){
  const response=await studioFetch('/api/engineering/cloud-fit?id='+encodeURIComponent(id)+query,{
    method:'POST',signal,body,headers:{'X-Lapin-Studio':'1','Content-Type':typeof body==='string'?'application/json':'application/octet-stream'}
  })
  if(!response.ok)throw Error((await response.json()).error||invalid)
  return response
}
async function request<T>(scope:FitScope,action:string,data:object,signal?:AbortSignal):Promise<T>{
  return (await post(scope.id,JSON.stringify({model:scope.model,action,...data}),signal)).json()
}
export const lastCloudFit=(scope:FitScope,signal?:AbortSignal)=>request<Entry|null>(scope,'last',{},signal)
export const updateCloudFit=(ref:FitRef,settings:object)=>request<void>(ref,'settings',{token:ref.token,input:ref.input,settings})
export const deleteCloudFit=(ref:FitRef)=>request<void>(ref,'delete',{token:ref.token,input:ref.input})

function* pack(layout:Layout,distances:Map<string,Float32Array>){
  if(distances.size!==layout.length)throw Error(invalid)
  let buffer=new Float32Array(block),used=0
  for(const [key,count] of layout){
    const values=distances.get(key)
    if(!values||values.length!==count)throw Error(invalid)
    for(let i=0;i<count;){
      const size=Math.min(block-used,count-i)
      buffer.set(values.subarray(i,i+size),used)
      used+=size
      i+=size
      if(used===block){
        yield new Uint8Array(buffer.buffer)
        buffer=new Float32Array(block)
        used=0
      }
    }
  }
  if(used)yield new Uint8Array(buffer.buffer,0,used*4)
}

export async function saveCloudFit(key:FitKey,distances:Map<string,Float32Array>,settings:object,signal:AbortSignal):Promise<FitRef>{
  const {id,model,input,target,points}=key
  signal.throwIfAborted()
  const {token}=await request<{token:string}>(key,'begin',{input,target,points,settings})
  const ref={id,model,input,token}
  try{
    let n=0
    for(const bytes of pack(key.layout,distances)){
      signal.throwIfAborted()
      await post(id,bytes,signal,'&token='+encodeURIComponent(token)+'&n='+n+++'&hash='+await sha(bytes))
    }
    signal.throwIfAborted()
    await request(key,'finish',{input,token},signal)
    return ref
  }catch(e){
    await request(key,'cancel',{input,token}).catch(()=>{})
    throw e
  }
}

export async function loadCloudFit(key:FitKey,signal:AbortSignal){
  const {id,model,input,points}=key
  const entry=await request<Entry|null>(key,'get',{input},signal)
  if(!entry)return null
  if(points!==entry.points||JSON.stringify(key.target)!==JSON.stringify(entry.target))throw Error(invalid)
  const {token,settings}=entry
  const distances=new Map<string,Float32Array>()
  let buffer=new Float32Array(0),at=0,n=0
  for(const [name,count] of key.layout){
    const values=new Float32Array(count)
    for(let i=0;i<count;){
      if(at===buffer.length){
        const res=await post(id,JSON.stringify({model,input,token,action:'read',n}),signal)
        buffer=new Float32Array(await res.arrayBuffer())
        if(buffer.length!==Math.min(block,points-n*block)||!buffer.length)throw Error(invalid)
        at=0
        n++
      }
      const size=Math.min(count-i,buffer.length-at)
      values.set(buffer.subarray(at,at+size),i)
      i+=size
      at+=size
    }
    distances.set(name,values)
  }
  signal.throwIfAborted()
  return {ref:{id,model,input,token},distances,settings}
}
