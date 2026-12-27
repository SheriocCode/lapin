import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { useUi } from '@lapin/app/store'
import { useSession } from '@lapin/engine/session'
import type { NodeDto, RenderItem } from '@lapin/engine/protocol'
import { useSectionBox } from '@lapin/viewport/sectionBox'
import { useCamera, type CameraApi } from '@lapin/viewport/camera'
import { currentFloor, floorRange, inspectFloor, leaveFloor, useFloor, watchFloors } from './reviewFloors'

const list=[{id:'a',name:'A',z:-3},{id:'b',name:'B',z:-3},{id:'c',name:'C',z:1}]
afterAll(watchFloors())
afterEach(()=>{
  useSession.setState(useSession.getInitialState())
  useCamera.setState(useCamera.getInitialState())
  useSectionBox.setState(useSectionBox.getInitialState())
  useUi.setState(useUi.getInitialState())
  useFloor.setState({slice:undefined})
})

function setup(){
  const api={orbitTo:vi.fn(),setOrtho:vi.fn(),fitBox:vi.fn()} as unknown as CameraApi
  useCamera.setState({api,target:{x:2,y:3,z:4}})
  useUi.setState({view:'3d',view3dId:null,storeyId:'b',selected:['wall']})
  useSession.setState({
    doc:{path:'a',dirty:false} as NonNullable<ReturnType<typeof useSession.getState>['doc']>,
    nodes:new Map(list.map(l=>[l.id,{...l,type:'IfcBuildingStorey',props:{elevation:l.z}} as unknown as NodeDto])),
    render:new Map([['wall',{positions:[0,0,-3,4,2,5]} as unknown as RenderItem]])
  })
  return api
}

it('uses distinct elevations and a finite top extent, including negative floors',()=>{
  const bounds={min:[-1,-1,-5],max:[1,1,6]} as const
  const model={min:[...bounds.min],max:[...bounds.max]} as Parameters<typeof floorRange>[2]
  expect(floorRange(list,'a',model)?.max[2]).toBe(.96)
  expect(floorRange(list,'b',model)?.min[2]).toBe(-3.04)
  expect(floorRange(list,'c',model)?.max[2]).toBe(6)
  expect(floorRange(list,'other',model)).toBeUndefined()
})

it('stepping floors restores the exact previous cut, camera and level without a model edit',()=>{
  const api=setup()
  useSectionBox.setState({box:{min:[1,2,3],max:[4,5,6],rot:.6},hidden:false})
  const previous=useSectionBox.getState()
  inspectFloor('a',true)
  expect(currentFloor()?.id).toBe('a')
  inspectFloor('a',false,true)
  expect(currentFloor()?.box.max[2]).toBeCloseTo(-1.8)
  expect(useUi.getState().selected).toEqual([])
  inspectFloor('c')
  expect(useUi.getState().storeyId).toBe('c')
  expect(api.fitBox).toHaveBeenCalledTimes(1)
  leaveFloor()
  expect(useUi.getState().storeyId).toBe('b')
  expect(useSectionBox.getState()).toEqual(previous)
  expect(api.orbitTo).toHaveBeenLastCalledWith(expect.objectContaining({target:{x:2,y:3,z:4}}),false)
  expect(useSession.getState().doc?.dirty).toBe(false)
})

it('respects a later native section and never reuses its own cut on a different document',()=>{
  setup()
  inspectFloor('a')
  useSectionBox.setState({box:{min:[2,2,2],max:[3,3,3]}})
  leaveFloor()
  expect(useSectionBox.getState().box?.min).toEqual([2,2,2])
  inspectFloor('c')
  useSession.setState({doc:null})
  expect(currentFloor()).toBeUndefined()
  expect(useSectionBox.getState().box).toBeNull()
})
