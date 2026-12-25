import { describe, it, expect } from 'vitest'
import { sectionPaths } from './sectionMap'

const section={size:4,step:.01,radius:.016,low:.08,high:2.1,samples:3,density:'1000000000000200',floorDensity:'0200000000000009'}

describe('local XY evidence',()=>{
  it('keeps +Y pointing up and separates floor and body returns',()=>{
    const body=sectionPaths(section,false)
    expect(body[1]).toEqual('M0 3h1v1h-1Z')
    expect(body[2]).toEqual('M1 0h1v1h-1Z')
    const base=sectionPaths(section,true)
    expect(base[1]).toEqual('')
    expect(base[2]).toEqual('M1 3h1v1h-1Z')
    expect(base[9]).toEqual('M3 0h1v1h-1Z')
  })
  it('omits incomplete measurements and malformed grids',()=>{
    for(const patch of [{size:0},{step:0},{radius:-1},{density:'1'},{density:'a'.repeat(16)}])
      expect(sectionPaths({...section,...patch},false)).toEqual([])
    expect(sectionPaths({...section,floorDensity:undefined},true)).toEqual([])
  })
})
