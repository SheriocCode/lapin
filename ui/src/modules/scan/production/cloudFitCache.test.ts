import { afterEach, expect, it, vi } from 'vitest'
import { cloudFitKey, deleteCloudFit, lastCloudFit, loadCloudFit, saveCloudFit, updateCloudFit } from './cloudFitCache'
import type { Preview } from './cloudOverlay'
import type { Stream } from './scanStream'

const scope={id:'project',model:'Models/A.lapin'}
const source={id:'a',bytes:32,file:'same.xyz',available:true,previewId:'generation'}
const signal=new AbortController().signal
const faces=()=>[{positions:new Float32Array([0,0,0,1,0,0,0,1,0]),indices:new Int32Array([0,1,2])}]
const preview=()=>({count:2,xyz:new Float32Array([1,2,3,0,4,5,6,0])}) as Preview['cloud']
afterEach(()=>{vi.unstubAllGlobals()})

it('uses actual in-memory world faces, indices, target set, point order, placement, project, model and source generation',async()=>{
  const parts=faces(), cloud=preview(), stations=[{source:{...source},placement:[1,2,3]}]
  const key=async(s=scope,ids:string[]|null=['a','b'])=>(await cloudFitKey(s,ids,parts,cloud,stations,signal)).input
  const initial=await key()
  expect((await cloudFitKey(scope,['b','a'],faces(),preview(),stations,signal)).input).toBe(initial)
  expect(await key(scope,null)).not.toBe(initial)
  expect(await key(scope,['b'])).not.toBe(initial)
  expect(await key({...scope,id:'other'})).not.toBe(initial)
  expect(await key({...scope,model:'B'})).not.toBe(initial)
  parts[0].positions[0]=2
  expect(await key()).not.toBe(initial)
  parts[0].positions[0]=0
  parts[0].indices.reverse()
  expect(await key()).not.toBe(initial)
  parts[0].indices.reverse()
  stations[0].placement.reverse()
  expect(await key()).not.toBe(initial)
  stations[0].placement.reverse()
  stations[0].source.previewId='rebuilt'
  expect(await key()).not.toBe(initial)
  stations[0].source.previewId=source.previewId
  if('xyz' in cloud)cloud.xyz.set([4,5,6,0,1,2,3,0])
  expect(await key()).not.toBe(initial)
})

it('fingerprints decoded survey node keys and the actual order inside each node',async()=>{
  const nodes:[string,number][]=[['r',2]]
  const index={min:[0,0,0],step:[1,1,1],nodes}
  const resource={source,tiles:{index,counts:new Map(nodes),url:'/api/test'}}
  const stream={resources:new Map([['a',resource]])} as unknown as Stream
  const bytes=new Uint8Array(36)
  vi.stubGlobal('fetch',async()=>new Response(bytes))
  const key=()=>cloudFitKey(scope,null,faces(),stream,[],signal)
  bytes[0]=1
  const first=await key()
  expect(first.layout).toEqual([['a/r',2]])
  bytes[0]=0
  bytes[12]=1
  expect((await key()).input).not.toBe(first.input)
  bytes[0]=1
  bytes[12]=0
  nodes[0][0]='r0'
  resource.tiles.counts=new Map(nodes)
  expect((await key()).input).not.toBe(first.input)
})

it('packs subarrays across binary request boundaries and cancels an interrupted save',async()=>{
  const key=await cloudFitKey(scope,null,faces(),preview(),[{source}],signal)
  key.points=262146
  key.layout=[['a/r',2],['b/r',262144]]
  const values=new Float32Array(key.points+2)
  values[1]=2
  values[3]=5
  values[key.points]=8
  const distances=new Map([['a/r',values.subarray(1,3)],['b/r',values.subarray(3,-1)]])
  const actions:string[]=[], blocks:Uint8Array<ArrayBuffer>[]=[]
  const abort=new AbortController()
  vi.stubGlobal('fetch',async(url:string,init:RequestInit)=>{
    expect(init.headers).toMatchObject({'X-Lapin-Studio':'1'})
    expect(url).toContain('?id=project')
    if(typeof init.body!=='string'){
      blocks.push(init.body as Uint8Array<ArrayBuffer>)
      if(blocks.length===3)abort.abort()
      return Response.json({})
    }
    const {action,n}=JSON.parse(init.body)
    actions.push(action)
    if(action==='read')return new Response(blocks[n])
    return Response.json({token:'t',input:key.input,points:key.points,target:null,settings:{threshold:30}})
  })
  const ref=await saveCloudFit(key,distances,{threshold:30},signal)
  expect(blocks.map(b=>b.length)).toEqual([1048576,8])
  expect((await lastCloudFit(scope))?.target).toBeNull()
  const loaded=await loadCloudFit(key,signal)
  expect(loaded?.distances.get('a/r')).toEqual(new Float32Array([2,0]))
  expect(loaded?.distances.get('b/r')?.at(-1)).toBe(8)
  expect(loaded?.distances.get('b/r')?.[0]).toBe(5)
  await updateCloudFit(ref,{threshold:15})
  await deleteCloudFit(ref)
  expect(blocks).toHaveLength(2)
  await expect(saveCloudFit(key,distances,{},abort.signal)).rejects.toThrow()
  expect(actions).toEqual(['begin','finish','last','get','read','read','settings','delete','begin','cancel'])
})
