import { defaultDistanceRules } from './distanceRules'
import { describe, expect, it, vi } from 'vitest'
import { PerspectiveCamera, Scene, type Points } from 'three'
import { useCloudOverlay } from './cloudOverlay'
import { hierarchy, unpack, readDisplay, mountStream, surveyBatches } from './scanStream'
import type { ScanSource } from './types'

const index={min:[10,20,-5],step:[.5,.25,.125],size:64,intensityRange:[0,500] as [number,number],
  nodes:[['r',1],['r5',1]] as [string,number][]}

describe('PointStore v1 on the native review overlay',()=>{
  it('places streamed XYZ and all culling bounds in the draft frame',()=>{
    const source={id:'aa',scan:{points:2,bounds:[10,20,-5,74,84,59],core:[11,21,-4,73,83,58]}} as ScanSource
    const transform=[0,-1,0,100,1,0,0,-10,0,0,1,5]
    const tree=hierarchy(index,source,transform)
    expect(tree.box).toEqual([16,0,0,80,64,64])
    expect(tree.core).toEqual([17,1,1,79,63,63])
    expect(tree.nodes[1]).toEqual(['r5',1,48,32,32,80,64,64,.25])
    const [a]=unpack(source.id,['r'],new ArrayBuffer(18),index,new Map(index.nodes),transform)
    expect([...a.positions]).toEqual([80,0,0])
    expect(source.scan!.bounds).toEqual([10,20,-5,74,84,59])
  })

  it('uses the index cube and preserves measured offsets, colour, class and intensity across boundaries',()=>{
    const source={id:'aa',scan:{points:2,bounds:[10,20,-5,74,84,59]}} as ScanSource
    expect(hierarchy(index,source).nodes[1]).toEqual(['r5',1,42,20,27,74,52,59,.25])
    const data=new ArrayBuffer(36), view=new DataView(data)
    view.setInt32(18,7,true)
    view.setInt32(22,28,true)
    view.setInt32(26,8,true)
    view.setUint8(30,255)
    view.setUint8(31,23)
    view.setUint8(32,42)
    view.setUint16(33,380,true)
    view.setUint8(35,6)
    const [a,b]=unpack(source.id,['r','r5'],data,index,new Map(index.nodes))
    expect([...a.positions]).toEqual([10,20,-5])
    expect([...b.positions]).toEqual([13.5,27,-4])
    expect(b.colors[0]).toBe(0xff172a)
    expect(b.values[0]).toBe((6<<16)+380)
    expect(()=>unpack(source.id,['r','r5'],data.slice(0,35),index,new Map(index.nodes))).toThrow()
    expect(()=>unpack(source.id,['r'],data,index,new Map(index.nodes))).toThrow()
  })
})

it('isolates failed indexes across 21 stations and reuses healthy hierarchies',async()=>{
  const scan={points:10,samples:2,bounds:[0,0,0,1,1,1]}
  const sources=Array.from({length:21},(_,i)=>({id:String(i),scan} as ScanSource))
  const load=(previous?:import('./scanStream').Stream)=>readDisplay('p',undefined,sources,new AbortController().signal,vi.fn(),undefined,previous)
  let fail=true
  const fetch=vi.fn(async(url:string)=>new Response(JSON.stringify(index),{status:fail&&/scans\/(2|17)\//.test(url)?409:200}))
  vi.stubGlobal('fetch',fetch)
  try{
    const first=await load()
    if(!('resources' in first))throw Error('expected stream')
    expect(first.resources.size).toBe(21)
    expect([...first.resources.values()].filter(r=>!r.tiles).map(r=>r.source.id)).toEqual(['2','17'])
    expect(first.resources.get('2')?.tree.points).toBe(2)
    expect(first.resources.get('20')?.tree.points).toBe(10)
    fail=false
    fetch.mockClear()
    const second=await load(first)
    if(!('resources' in second))throw Error('expected stream')
    expect(fetch).toHaveBeenCalledTimes(2)
    expect([...second.resources.values()].every(r=>r.tiles)).toBe(true)
    expect(second.resources.get('20')?.tree).toBe(first.resources.get('20')?.tree)
  }finally{vi.unstubAllGlobals()}
})

it('keeps other stations drawn when a tile fails and replaces only the failed leaf after repair',async()=>{
  const scan={points:2,samples:1,bounds:[0,0,0,1,1,1]}
  const sources=['aa','bb','cc'].map(id=>({id,scan} as ScanSource))
  const scene=new Scene(),camera=new PerspectiveCamera(65,1,.01,100)
  camera.position.set(.5,.5,3)
  const step=()=>scene.userData.lapinSurveyUpdate(camera,{kind:'perspective',eye:[.5,.5,3],fovDeg:65,heightPx:800},'normal',1)
  let fail=true
  const fetch=vi.fn(async(url:string)=>{
    if(url.endsWith('/tiles'))return Response.json({...index,size:1,min:[0,0,0],nodes:[['r',2]]})
    if(url.endsWith('cloud.bin'))return url.includes('/cc/')?new Response(null,{status:404}):new Response(new Float32Array([.1,.2,.3,0]))
    if(fail&&!url.includes('/aa/'))return new Response(null,{status:409})
    return new Response(new ArrayBuffer(36))
  })
  vi.stubGlobal('fetch',fetch)
  let dispose:(()=>void)|undefined
  try{
    const load=()=>readDisplay('ff',undefined,sources,new AbortController().signal,vi.fn())
    const layer=await load()
    if(!('resources' in layer))throw Error('expected stream')
    dispose=mountStream(scene,null,layer,true,vi.fn())
    await vi.waitFor(()=>{
      step()
      expect(useCloudOverlay.getState().drawn).toBe(3)
      expect(useCloudOverlay.getState().issues?.get('bb')).toBe('sample')
      expect(useCloudOverlay.getState().issues?.get('cc')).toBe('missing')
    })
    const original=scene.getObjectByName('point-cloud:aa')!.children[0]
    expect(original).toBeDefined()
    const geometry=(original as Points).geometry
    const sourceRGB=geometry.getAttribute('rgb')
    const incomplete=surveyBatches(layer,new AbortController().signal)
    await incomplete.next()
    await expect(incomplete.next()).rejects.toThrow('索引')
    fail=false
    const repaired=await load()
    if(!('resources' in repaired))throw Error('expected stream')
    layer.resources=repaired.resources
    layer.sync!()
    await vi.waitFor(()=>{step();expect(useCloudOverlay.getState().drawn).toBe(6)})
    expect(scene.getObjectByName('point-cloud:aa')!.children[0]).toBe(original)
    expect(useCloudOverlay.getState().issues?.size).toBe(0)
    const batches=[],order=new Map<string,string>()
    for await(const batch of surveyBatches(layer,new AbortController().signal,order))batches.push(batch)
    expect(batches.flatMap(b=>b.ranges.map(r=>r.key))).toEqual(['aa/r','bb/r','cc/r'])
    useCloudOverlay.setState({fit:{cloud:layer,rules:defaultDistanceRules(),order,mismatch:vi.fn(),distances:new Map(batches.map(b=>[b.ranges[0].key,Float32Array.of(5,200)])),bands:new Map(batches.map(b=>[b.ranges[0].key,new Uint8Array([0,4])]))}})
    expect([...geometry.getAttribute('rgb').array]).toEqual([38,185,165,240,66,85])
    const fit=useCloudOverlay.getState().fit!
    const rules={...fit.rules,onlyAbove:true,threshold:5,colors:fit.rules.colors.map(()=>'#123456')}
    useCloudOverlay.setState({fit:{...fit,rules}})
    expect([...geometry.index!.array]).toEqual([1])
    expect([...geometry.getAttribute('rgb').array]).toEqual([18,52,86,18,52,86])
    useCloudOverlay.setState({fit:undefined})
    expect(geometry.getAttribute('rgb')).toBe(sourceRGB)
    useCloudOverlay.setState({fit:{...fit,rules}})
    dispose()
    useCloudOverlay.setState({drawn:undefined})
    dispose=mountStream(scene,null,layer,true,vi.fn())
    await vi.waitFor(()=>{step();expect(scene.getObjectByName('point-cloud:aa')?.children[0]).toBeDefined()})
    const late=(scene.getObjectByName('point-cloud:aa')!.children[0] as Points).geometry
    expect([...late.index!.array]).toEqual([1])
    useCloudOverlay.setState({fit:{...fit,rules:{...rules,visible:[true,true,true,true,false]}}})
    expect(late.index?.count).toBe(0)
    useCloudOverlay.setState({fit:{...fit,order:new Map()}})
    await Promise.resolve()
    expect(fit.mismatch).toHaveBeenCalled()
    expect(late.index).toBeNull()
    useCloudOverlay.setState({fit:undefined})
    expect([...late.getAttribute('rgb').array]).toEqual([0,0,0,0,0,0])
  }finally{
    dispose?.()
    useCloudOverlay.setState({fit:undefined,issues:undefined,detail:undefined,drawn:undefined})
    vi.unstubAllGlobals()
  }
})
