import type { RenderItem } from '@lapin/engine/protocol'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CloudFitCache } from '../../../../../studio/server/cloudFitCache'
import { CloudFitSession, fitFaces, fitScope, type FitContext } from './cloudFitSession'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { MeshBVH } from 'three-mesh-bvh'
import { defaultDistanceRules } from './distanceRules'
import { measureCloud, rebinDistances } from './measureCloud'
import { readDisplay } from './scanStream'
import { SurfaceDistance, type DistanceReply, type DistanceRequest } from './surfaceDistance'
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
  const first=await measureCloud(cloud,parts,3,defaultDistanceRules(),signal,vi.fn())
  expect(first.distances.get('preview')).toEqual(Float32Array.of(15,30,31))
  expect(first.bands.get('preview')).toEqual(Uint8Array.of(0,1,2))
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
    const data=new ArrayBuffer(offset%13?18:12*18)
    for (let i=0;i<data.byteLength;i+=18) new DataView(data).setInt32(i+8,offset++%13+1,true)
    return new Response(data)
  })
  const cloud=await readDisplay('p',undefined,[source],signal,vi.fn())
  const progress=vi.fn()
  const session=new CloudFitSession({id:'p',model:'a'},false)
  const ctx={cloud,total:13,sources:[],faces:()=>({parts,label:'a'})}
  const unsubscribe=session.store.subscribe(({done},prev)=>{if(done&&prev.done!==done)progress(done)})
  await session.calculate(ctx,null)
  unsubscribe()
  const result=session.store.getState().result!
  expect(session.store.getState().error).toBeUndefined()
  expect(offset).toBe(13)
  const same={...ctx,faces:()=>({parts:structuredClone(parts),label:'renamed'})}
  await session.refreshGeometry(same)
  expect(session.store.getState().result?.label).toBe('renamed')
  expect(session.store.getState().result?.distances).toBe(result.distances)
  expect(offset).toBe(13)
  if(!('resources' in cloud))throw Error('expected stream')
  cloud.resources=new Map(cloud.resources)
  await session.refreshGeometry(ctx)
  expect(offset).toBe(26)
  const station=cloud.resources.get('aa')!
  station.placement=[1,0,0,0.2,0,1,0,0,0,0,1,0]
  await session.refreshGeometry(same)
  expect(offset).toBe(39)
  expect(session.store.getState().result).toBeUndefined()
  station.placement=undefined
  await session.attach(ctx)
  expect(offset).toBe(52)
  const edited=structuredClone(parts)
  edited[0].positions[0]=.01
  await session.refreshGeometry({...ctx,faces:()=>({parts:edited,label:'edited'})})
  expect(offset).toBe(65)
  expect(session.store.getState().result).toBeUndefined()
  session.detach()
  const reloaded=await readDisplay('p',undefined,[source],signal,vi.fn())
  await session.attach({...ctx,cloud:reloaded})
  expect(session.store.getState().result?.distances).toBe(result.distances)
  expect(offset).toBe(78)
  expect(progress.mock.calls).toEqual([[12],[13]])
  expect([...result.distances.keys()]).toEqual(nodes.map(([name])=>'aa/'+name))
  expect([...result.distances.values()].map(d=>d[0])).toEqual(nodes.map((_,i)=>(i+1)*125))
  expect((await rebinDistances(result.distances,defaultDistanceRules(),signal)).bands).toEqual(result.bands)
})

it('validates every streamed block before restoring even with identical metadata and coloring off',async()=>{
  const source={id:'aa',previewId:'unchanged',scan:{points:7,samples:1,bounds:[0,0,0,1,1,1]}} as ScanSource
  const index={min:[0,0,0],step:[1,1,.001],size:1,nodes:[['r',7]],intensityRange:[0,500]}
  const original=[151,30,15,60,150,31,0]
  let values=original, fail=false
  const query=vi.spyOn(MeshBVH.prototype,'closestPointToPoint')
  vi.stubGlobal('fetch',async(url:string)=>{
    if(url.endsWith('/tiles'))return Response.json(index)
    if(fail)return new Response(null,{status:503})
    const data=new ArrayBuffer(18*7)
    values.forEach((mm,i)=>new DataView(data).setInt32(i*12+8,mm,true))
    return new Response(data)
  })
  const load=async()=>({cloud:await readDisplay('p',undefined,[source],signal,vi.fn()),
    total:7,sources:[],faces:()=>({parts,label:'wall'})})
  const session=new CloudFitSession({id:'p',model:'a'},false)
  const state=session.store.getState
  await session.change({rules:{...defaultDistanceRules(),threshold:60}})
  await session.calculate(await load(),null)
  expect(state().result?.summary.within).toBe(5)
  await session.change({coloring:false})
  session.detach()
  for(const replacement of [original.map(()=>0),[...original].reverse()]){
    values=replacement
    const checking=session.attach(await load())
    expect(state().checking).toBe(true)
    expect(state().result).toBeUndefined()
    await checking
    expect(state().result).toBeUndefined()
    expect(state().error).toContain('过期')
  }
  values=original
  fail=true
  await session.attach(await load())
  expect(state().error).toBeTruthy()
  expect(state().result).toBeUndefined()
  fail=false
  const cancelled=session.attach(await load())
  session.detach()
  await cancelled
  expect(state().result).toBeUndefined()
  await session.attach(await load())
  expect(state().result?.summary.within).toBe(5)
  expect(state().coloring).toBe(false)
  values=original.map(()=>0)
  await session.change({coloring:true})
  expect(state().result).toBeUndefined()
  expect(state().error).toContain('过期')
  expect(query).toHaveBeenCalledTimes(7)
})

it('cancels between preview batches and terminates on worker or count errors',async()=>{
  const controller=new AbortController()
  const cloud=decodeCloud(new Float32Array(125001*4).buffer)
  const progress=vi.fn(()=>controller.abort())
  await expect(measureCloud(cloud,parts,cloud.count,defaultDistanceRules(),controller.signal,progress)).rejects.toMatchObject({name:'AbortError'})
  expect(progress.mock.calls).toEqual([[125000]])
  await expect(measureCloud(cloud,parts,1,defaultDistanceRules(),signal,vi.fn())).rejects.toThrow('记录')
  await expect(rebinDistances(new Map(),defaultDistanceRules(),signal)).rejects.toThrow('测点')
  await expect(rebinDistances(new Map([['a',Float32Array.of(Infinity)]]),defaultDistanceRules(),signal)).rejects.toThrow('数值')
  expect(terminate).toHaveBeenCalledTimes(4)
})

const project='scan-group'
const scopeId=fitScope({engineeringId:'project-a',project,path:'root/Models/demo.lapin'})
const source={id:'aa',file:'a.xyz',available:true,previewId:'first',bytes:48}
function previewContext(){
  return {
    cloud:decodeCloud(Float32Array.of(0,0,.015,0,0,0,.03,0,0,0,.031,0).buffer),
    total:3,sources:[{source}],
    faces:vi.fn((_target:string[]|null)=>({parts,label:'wall'}))
  } satisfies FitContext
}

it('round-trips the measured selection and display through a closed SQLite project without more surface queries',async()=>{
  const home=mkdtempSync(join(tmpdir(),'fit-test-'))
  let db=new CloudFitCache(home,scopeId.id)
  let mode='delay'
  const writes:string[]=[]
  const query=vi.spyOn(MeshBVH.prototype,'closestPointToPoint')
  const fetch=vi.fn(async(url:string,init:RequestInit)=>{
    const params=new URL(url,'http://localhost').searchParams
    expect(params.get('id')).toBe(scopeId.id)
    if(typeof init.body!=='string'){
      db.put(params.get('token')!,Number(params.get('n')),init.body as Uint8Array,params.get('hash')!)
      return Response.json({})
    }
    const body=JSON.parse(init.body)
    if(body.action==='delete'&&mode==='reject')throw Error('write rejected')
    const reply=await db.request(body)
    if(body.action==='delete'&&mode==='lost')throw Error('lost response')
    if(body.action==='delete'||body.action==='settings')await new Promise(resolve=>setTimeout(resolve,25))
    writes.push(body.action)
    return reply instanceof Uint8Array?new Response(Uint8Array.from(reply)):Response.json(reply)
  })
  vi.stubGlobal('fetch',fetch)
  try{
    expect(fitScope({engineeringId:'project-a',project:'other',path:'root\\Models\\demo.lapin'})).toEqual(scopeId)
    const ctx=previewContext(), first=new CloudFitSession(scopeId,true)
    await first.attach(ctx)
    await first.calculate(ctx,['wall'])
    expect(first.store.getState().error).toBeUndefined()
    expect(first.store.getState().result?.summary.within).toBe(2)
    await first.change({coloring:false,legendVisible:false})
    first.detach()
    fetch.mockClear()
    const remount=previewContext()
    await first.attach(remount)
    expect(fetch).not.toHaveBeenCalled()
    expect(remount.faces).toHaveBeenCalledWith(['wall'])
    expect(first.store.getState().coloring).toBe(false)
    const rules={threshold:29,stops:[15,31],colors:['#123456','#ABCDEF','#000000'],visible:[false,true,true],onlyAbove:true}
    const pending=first.change({rules,coloring:true})
    expect(first.store.getState().updating).toBe(true)
    await pending
    first.detach()
    db.close()
    db=new CloudFitCache(home,scopeId.id)
    const reopened=new CloudFitSession(scopeId,true)
    await reopened.attach(previewContext())
    expect(reopened.store.getState()).toMatchObject({rules,coloring:true,legendVisible:false,
      result:{target:['wall'],summary:{count:3,within:1,bins:[1,2,0]}}})
    expect(reopened.store.getState()).toMatchObject({mode:'original',original:['wall']})
    const changed={...ctx,faces:()=>({parts:[{...parts[0],positions:Float32Array.of(0,0,1,1,0,0,0,1,0)}],label:'wall'})}
    for(const mismatch of [changed,{...ctx,sources:[{source,placement:[1,2,3]}]},
      {...ctx,sources:[{source:{...source,previewId:'second'}}]}]){
      await reopened.attach(mismatch)
      expect(reopened.store.getState().result).toBeUndefined()
      expect(reopened.store.getState().error).toContain('过期')
      expect(reopened.store.getState()).toMatchObject({mode:'original',original:['wall']})
    }
    await reopened.change({rules:defaultDistanceRules()})
    await reopened.attach(ctx)
    expect(reopened.store.getState().rules).toEqual(rules)
    expect(reopened.store.getState().result?.summary.count).toBe(3)
    expect(query).toHaveBeenCalledTimes(3)
    const separate=fitScope({engineeringId:'project-b',project,path:'root/Models/demo.lapin'})
    expect(separate.id).not.toBe(scopeId.id)
    const other=new CloudFitSession({...scopeId,model:'Models/other.lapin'},true)
    await other.attach(ctx)
    expect(other.store.getState().result).toBeUndefined()
    mode='reject'
    await reopened.remove()
    expect(reopened.store.getState().error).toContain('write rejected')
    expect(reopened.store.getState().result?.summary.within).toBe(1)
    mode='delay'
    const removing=reopened.remove()
    await new Promise(resolve=>setTimeout(resolve,5))
    expect(db.request({action:'last',model:scopeId.model})).toBeNull()
    reopened.detach()
    await Promise.all([removing,reopened.attach(ctx)])
    expect(reopened.store.getState().result).toBeUndefined()
    db.close()
    db=new CloudFitCache(home,scopeId.id)
    const again=new CloudFitSession(scopeId,true)
    await again.attach(ctx)
    expect(again.store.getState().result).toBeUndefined()

    await again.calculate(ctx,null)
    writes.length=0
    const saving=again.change({legendVisible:false})
    const deleting=again.remove()
    again.detach()
    const fresh=new CloudFitSession(scopeId,true)
    await fresh.attach(ctx)
    expect(fresh.store.getState().result).toBeUndefined()
    expect(writes).toEqual(['settings','delete','last'])
    await Promise.all([saving,deleting])
    await again.calculate(ctx,null)
    writes.length=0
    const clear=again.remove()
    const recalculating=again.calculate(ctx,['new'])
    await Promise.all([clear,recalculating])
    expect(writes).toEqual(['delete','begin','finish'])
    expect(again.store.getState()).toMatchObject({checking:false,result:{target:['new']}})
    mode='lost'
    await again.remove()
    expect(again.store.getState().error).toContain('lost response')
    expect(again.store.getState().result).toBeUndefined()
    await again.attach(ctx)
    expect(again.store.getState().result).toBeUndefined()
  }finally{
    db.close()
    rmSync(home,{recursive:true,force:true})
  }
})

it('preserves valid results on failure and rejects late completion after detach in session-only mode',async()=>{
  const session=new CloudFitSession(fitScope({project,path:'demo.lapin'}),false)
  const ctx=previewContext()
  const fetch=vi.fn()
  vi.stubGlobal('fetch',fetch)
  await session.calculate(ctx,null)
  const valid=session.store.getState().result
  expect(valid).toBeDefined()
  await session.calculate({...ctx,faces:()=>{throw Error('invalid')}},['missing'])
  expect(session.store.getState().result).toBe(valid)
  const pending=session.calculate(ctx,['late'])
  session.detach()
  await pending
  expect(session.store.getState().result).toBeUndefined()
  await session.attach(ctx)
  expect(session.store.getState().result?.target).toBeNull()
  expect(fetch).not.toHaveBeenCalled()
})

it('keeps all 144,000 synthetic samples across view changes and rule edits without repeating the surface pass',async()=>{
  const total=144000
  const xyz=new Float32Array(total*4)
  for(let i=0;i<total;i++)xyz[i*4+2]=(i%100)/1000
  const ctx={...previewContext(),cloud:decodeCloud(xyz.buffer),total}
  const measure=vi.spyOn(SurfaceDistance.prototype,'measure')
  const session=new CloudFitSession({id:project,model:'model'},false)
  await session.change({rules:{...defaultDistanceRules(),threshold:25}})
  await session.calculate(ctx,null)
  const initial=session.store.getState().result!
  expect(initial.summary).toMatchObject({count:total,within:37440})
  expect(measure).toHaveBeenCalledTimes(2)
  for(let i=0;i<2;i++){
    session.detach()
    await session.attach({...ctx,cloud:decodeCloud(xyz.slice().buffer)})
    expect(session.store.getState().result?.distances).toBe(initial.distances)
  }
  await session.change({coloring:false})
  await session.change({coloring:true,rules:{threshold:15,stops:[10],colors:['#123456','#ABCDEF'],visible:[false,true],onlyAbove:true}})
  expect(session.store.getState().result?.summary).toMatchObject({count:total,within:23040,bins:[15840,128160]})
  expect(measure).toHaveBeenCalledTimes(2)
})

it('recalculates the original IDs after a view switch or a stale edit unless explicitly retargeted',async()=>{
  const render=new Map<string,RenderItem>()
  const wall=(z:number)=>({type:'IfcWall',indices:parts[0].indices,
    positions:Float32Array.of(0,0,z,1,0,z,0,1,z)} as RenderItem)
  render.set('A',wall(.25))
  render.set('B',wall(0))
  const ctx={...previewContext(),cloud:decodeCloud(Float32Array.of(0,0,0,0).buffer),total:1,
    faces:(ids:string[]|null)=>({...fitFaces(render,new Map(),ids??undefined),label:ids?.join()??'all'})}
  const session=new CloudFitSession(scopeId,false)
  const {getState,setState}=session.store
  await session.attach(ctx)
  setState({mode:'selected'})
  await session.calculateChoice(ctx,['A'])
  session.detach()
  await session.attach(ctx)
  expect(getState()).toMatchObject({mode:'original',original:['A']})
  await session.calculateChoice(ctx,['B'])
  expect(getState().result).toMatchObject({target:['A'],summary:{within:0,mean:250}})
  render.set('A',wall(.5))
  await session.attach(ctx)
  expect(getState().result).toBeUndefined()
  await session.calculateChoice(ctx,[])
  expect(getState().result).toMatchObject({target:['A'],summary:{within:0,mean:500}})
  setState({mode:'all'})
  await session.calculateChoice(ctx,['A'])
  expect(getState().result).toMatchObject({target:null,summary:{within:1}})
  setState({mode:'selected'})
  await session.calculateChoice(ctx,['A','B'])
  render.delete('A')
  await session.attach(ctx)
  await session.calculateChoice(ctx,['B'])
  expect(getState().result).toBeUndefined()
  expect(getState().error).toContain('重新选择')
  expect(getState().original).toEqual(['A','B'])
  setState({mode:'selected'})
  await session.calculateChoice(ctx,['B'])
  expect(getState()).toMatchObject({mode:'original',original:['B'],result:{summary:{within:1}}})
})
