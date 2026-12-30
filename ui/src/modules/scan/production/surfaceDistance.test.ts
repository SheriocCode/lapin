import { describe, expect, it } from 'vitest'
import { Scene, type Points } from 'three'
import type { RenderItem, SharedMesh } from '@lapin/engine/protocol'
import { mountPreview, useCloudOverlay } from './cloudOverlay'
import { decodeCloud } from './viewer/cloud'
import { targetFaces, SurfaceDistance } from './surfaceDistance'

import { defaultDistanceRules, paintBands } from './distanceRules'

const face={positions:new Float32Array([0,0,0,1,0,0,0,1,0]),indices:new Int32Array([0,1,2])}
describe('point to actual model surface',()=>{
  it('measures the interior, both sides, nearest edge and vertex in mm across batches',()=>{
    const task=new SurfaceDistance([face])
    const a=new Float32Array([.25,.25,0,NaN, .25,.25,-.125,0, .25,.25,.25,0])
    expect([...task.measure(a,4)]).toEqual([0,125,250])
    expect([...task.measure(new Float32Array([.5,-.5,0, -3,-4,0]),3)]).toEqual([500,5000])
    expect([...face.indices]).toEqual([0,1,2])
  })

  it('uses the nearest actual instance and restricts the target when requested',()=>{
    const render=new Map<string,RenderItem>([
      ['one',{type:'IfcWall', ...face} as RenderItem],
      ['void',{type:'IfcOpeningElement', ...face} as RenderItem],
      ['two',{type:'IfcSlab',instance:{mesh:'m',matrix:new Float32Array([1,0,0,0,1,0,0,0,1,0,0,3])}} as RenderItem]
    ])
    const meshes=new Map([['m',{parts:[{...face,normals:new Float32Array(),edges:new Float32Array()}]} as SharedMesh]])
    const measure=(ids?:string[])=>{
      const {parts,count}=targetFaces(render,meshes,ids)
      const calc=new SurfaceDistance(parts)
      return [count,calc.measure(new Float32Array([.1,.1,3]),3)[0]]
    }
    expect(measure()).toEqual([2,0])
    expect(measure(['one'])).toEqual([1,3000])
    expect(measure(['one','two'])).toEqual([2,0])
    expect(()=>measure(['void'])).toThrow()
    expect(()=>measure([])).toThrow()
    expect(()=>targetFaces(render,new Map())).toThrow()
    expect(()=>new SurfaceDistance([])).toThrow()
    expect(()=>new SurfaceDistance([face]).measure(new Float32Array([1e37,0,0]),3)).toThrow()
    expect(()=>new SurfaceDistance([face]).measure(new Float32Array([1,0]),3)).toThrow()
    expect(()=>new SurfaceDistance([face]).measure(new Float32Array([NaN,0,0]),3)).toThrow()
  })

  it('restores raw preview colours and attributes without rewriting the point buffer',()=>{
    const cloud=decodeCloud(new Float32Array([0,0,1,1]).buffer)
    const scene=new Scene(), dispose=mountPreview(scene,cloud,1,()=>{})
    const obj=scene.children[0] as Points
    const original=obj.geometry.getAttribute('scanColor')
    const bands=new Uint8Array([3])
    try {
      useCloudOverlay.setState({fit:{cloud,bands:new Map([['preview',bands]]),rules:defaultDistanceRules(),order:new Map(),mismatch:()=>{},distances:new Map([['preview',Float32Array.of(100)]])}})
      expect(obj.geometry.getAttribute('scanColor').array).toEqual(paintBands(bands,4))
      const fit=useCloudOverlay.getState().fit!
      useCloudOverlay.setState({fit:{...fit,rules:{...fit.rules,colors:fit.rules.colors.map(()=>'#123456'),onlyAbove:true,threshold:100}}})
      expect(obj.geometry.index?.count).toBe(0)
      expect([...obj.geometry.getAttribute('scanColor').array]).toEqual([18,52,86,0])
      useCloudOverlay.setState({fit:{...fit,rules:{...fit.rules,visible:[true,true,true,false,true]}}})
      expect(obj.geometry.index?.count).toBe(0)
      useCloudOverlay.setState({fit:undefined})
      expect(obj.geometry.index).toBeNull()
      expect(obj.geometry.getAttribute('scanColor')).toBe(original)
      expect([...cloud.xyz]).toEqual([0,0,1,1])
    } finally {
      useCloudOverlay.setState({fit:undefined})
      dispose()
    }
  })
})
