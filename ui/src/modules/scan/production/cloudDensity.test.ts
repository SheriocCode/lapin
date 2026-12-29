import { describe,it,expect } from 'vitest'
import { Box3, Vector3, OrthographicCamera } from 'three'
import { detailFrustum, densityPolicy, densityStatus, insideCut } from './cloudDensity'

describe('survey point budgets',()=>{
  it('limits refinement to the screen rectangle and preserves depth clipping',()=>{
    const camera=new OrthographicCamera(-1,1,1,-1,.1,10)
    const region=detailFrustum(camera,{left:.5,top:0,width:.5,height:.5})
    expect(region.containsPoint(new Vector3(.5,.5,-1))).toBe(true)
    expect(region.containsPoint(new Vector3(-.5,.5,-1))).toBe(false)
    expect(region.containsPoint(new Vector3(.5,-.5,-1))).toBe(false)
    expect(region.containsPoint(new Vector3(.5,.5,-11))).toBe(false)
  })
  it('keeps budgets independent of marker size and reduces work during flight',()=>{
    expect(densityPolicy('auto',100,3e6,false).budget).toBe(3e6)
    expect(densityPolicy('full',100,3e6,true)).toMatchObject({budget:1.5e6,spacing:undefined})
    expect(densityPolicy('full',100,3e6,false)).toMatchObject({budget:12e6,spacing:0})
    expect(densityPolicy('custom',5000,3e6,false).budget).toBe(12e6)
    expect(densityPolicy('custom',50,3e6,true).budget).toBe(500000)
  })
  it('keeps straddling tiles and discards tiles outside the section',()=>{
    const box=new Box3(new Vector3(-1,-2,0),new Vector3(3,2,4))
    expect(insideCut(box,[{normal:[-1,0,0],constant:-1}])).toBe(true)
    expect(insideCut(box,[{normal:[1,0,0],constant:-4}])).toBe(false)
  })
  it('does not equate a saturated or pending view with full detail',()=>{
    const state={budget:100,wanted:90,moving:false,full:true,limited:false}
    expect(densityStatus(state,40)).toContain('加载分块')
    expect(densityStatus({...state,limited:true},90)).toContain('预算')
    expect(densityStatus(state,90)).toContain('全部加载')
  })
})
