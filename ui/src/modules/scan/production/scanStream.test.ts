import { describe, expect, it, vi } from 'vitest'
import { hierarchy, unpack, readDisplay } from './scanStream'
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

it('identifies the unavailable source and retries streaming on a fresh read',async()=>{
  const scan={points:10,samples:2,bounds:[0,0,0,1,1,1]}
  const sources=['one','two'].map(id=>({id,scan} as ScanSource))
  const fallback=vi.fn()
  const load=()=>readDisplay('p',undefined,sources,new AbortController().signal,vi.fn(),fallback,false)
  let fail=true
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>new Response(JSON.stringify(index),{status:fail&&url.includes('/two/')?409:200})))
  try{
    expect(await load()).toBeUndefined()
    expect(fallback).toHaveBeenCalledWith('two')
    fail=false
    const result=await load()
    expect(result&&'resources' in result&&result.resources.size).toBe(2)
  }finally{vi.unstubAllGlobals()}
})
