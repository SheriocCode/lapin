import {describe,expect,it} from 'vitest'
import {bounds,sliceEvidence,type Source} from './sectionEvidence'

const cut={plane:'XY' as const,positionPct:50,thicknessMm:100}
const source:Source={kind:'工程近面点',stride:3,origin:[50,40,-5],box:[50,40,-5,52,42,-3],parts:[],
  xyz:new Float32Array([0,0,.95, 1,1,1.05, 2,2,1.051, 1.5,0,1, -1,0,1, 1,2,1]),
  distances:new Float32Array([-.015,.012,.31,.045,.2,-.07]),tolerance:.02,total:6}

describe('Point-cloud section evidence',()=>{
  it('restores the local origin and bins the entire depth independently from the slice',()=>{
    const {summary:s,density}=sliceEvidence(source,cut)
    expect(s.samples).toBe(4)
    expect(s.centerM).toBe(-4)
    expect(s.deviation).toEqual({within:2,aboveOutside:1,belowInside:1,toleranceMm:20,absP95Mm:70})
    expect(s.normalBinsLowToHigh.reduce((a,b)=>a+b)).toBe(5)
    expect(s.pointGridTopToBottom[0][5]).toBe(1)
    expect(s.pointGridTopToBottom[5][0]).toBe(1)
    expect(density.reduce((a,b)=>a+b)).toBe(4)
  })
  it('clips all axes of a task and ignores packed colour bytes',()=>{
    const task:Source={...source,distances:undefined,stride:4,clip:[51,41,-5,52,42,-3],
      xyz:new Float32Array([0,0,1,NaN, 1,1,1,NaN, 1,1,3,NaN])}
    for(const plane of ['XY','XZ','YZ'] as const){
      const s=sliceEvidence(task,{...cut,plane}).summary
      expect(s.samples).toBe(1)
      expect(s.deviation).toBeUndefined()
    }
  })
  it('cuts real triangles without filling the gap between two parts',()=>{
    const parts=[0,2].map(i=>({positions:[i,0,0,i+1,0,0,i+1,0,2,i,0,2],indices:[0,1,2,0,2,3]}))
    expect(bounds(parts)).toEqual([0,0,0,3,0,2])
    const {lines}=sliceEvidence({...source,box:bounds(parts),parts},cut)
    expect(lines.length).toBe(16)
    for(let i=0;i<lines.length;i+=4)expect(Math.max(lines[i],lines[i+2])<=1||Math.min(lines[i],lines[i+2])>=2).toBe(true)
  })
  it('uses the wall plane for rotated geometry, retains clip bounds in world space',()=>{
    const angle=Math.PI/3,cos=Math.cos(angle),sin=Math.sin(angle)
    const world=(a:number,n:number,z:number)=>[a*cos-n*sin+10,a*sin+n*cos+13,z]
    const parts=[-.1,.1].map(n=>({positions:[...world(-3,n,0),...world(3,n,0),...world(3,n,3),...world(-3,n,3)],indices:[0,1,2,0,2,3]}))
    const s:Source={...source,wall:true,parts,box:bounds(parts),origin:[0,0,0],distances:undefined,
      xyz:new Float32Array([...world(2,.1,1),...world(-2,.1,2),...world(0,.1,1.5),...world(0,.4,1)])}
    const q={...cut,plane:'WALL' as const,thicknessMm:300}
    const along=sliceEvidence(s,q)
    expect(along.summary.frame?.alongL).toEqual([.5,.866])
    expect(along.summary.samples).toBe(3)
    expect(sliceEvidence({...s,clip:[0,0,0,10.5,20,3]},q).summary.samples).toBe(2)
    expect(sliceEvidence(s,{...cut,plane:'CROSS'}).summary.samples).toBe(1)
    expect(()=>sliceEvidence({...s,wall:false},q)).toThrow()
  })
  it('counts both sides independently and ignores the doorway and floor',()=>{
    const parts=[0,.2].flatMap(n=>[[-3,3,2,3],[-3,-1,0,2],[1,3,0,2]].map(([x,y,z,t])=>({
      positions:[x,n,z,y,n,z,y,n,t,x,n,t],indices:[0,1,2,0,2,3],
    })))
    const xyz=new Float32Array(Array(4).fill([0,0,2.6, 0,.2,1, 0,.2,2.22, 0,0,2.21, 0,0,.1]).flat())
    const s:Source={...source,xyz,wall:true,parts,box:bounds(parts),origin:[0,0,0],distances:undefined}
    const support=sliceEvidence(s,{...cut,plane:'CROSS'}).summary.wallSupport
    expect(support?.faces.map(f=>f.supportedBands)).toEqual([2,1])
    expect(support?.faces[1].points.reduce((a,b)=>a+b)).toBe(4)
    expect(support?.pairedBands).toBe(1)
    expect(support?.radiusMm).toBe(20)
    expect(sliceEvidence(s,cut).summary.wallSupport).toBeUndefined()
  })
  it('cannot infer a deviation from an empty slice and rejects bad settings',()=>{
    const s=sliceEvidence(source,{...cut,positionPct:1}).summary
    expect(s.samples).toBe(0)
    expect(s.deviation).toBeUndefined()
    for(const query of [{positionPct:101},{positionPct:NaN},{thicknessMm:0},{thicknessMm:1001}])
      expect(()=>sliceEvidence(source,{...cut,...query})).toThrow()
  })
})
