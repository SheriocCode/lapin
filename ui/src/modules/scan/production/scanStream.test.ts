import { describe, expect, it } from 'vitest'
import { hierarchy, unpack } from './scanStream'
import type { ScanSource } from './types'

const index={min:[10,20,-5],step:[.5,.25,.125],size:64,intensityRange:[0,500] as [number,number],
  nodes:[['r',1],['r5',1]] as [string,number][]}

describe('PointStore v1 on the native review overlay',()=>{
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
