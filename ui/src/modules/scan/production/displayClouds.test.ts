import { afterEach, expect, it, vi } from 'vitest'
import { useCamera } from '@lapin/viewport/camera'
import { notifyProblem } from '@lapin/app/store'
import { applyCloudView, displayPlacements, shown, withResults } from './displayClouds'
import { filterStations, restoreStations, useCloudOverlay } from './cloudOverlay'
import type { Project, ScanSource } from './types'

vi.mock('../workCopy',()=>({currentDirectCopy:()=>({id:'model'}),checkDirectPath:vi.fn()}))
vi.mock('./runtime',()=>({api:vi.fn()}))
vi.mock('@lapin/app/store',()=>({notifyProblem:vi.fn(),useUi:{getState:()=>({view:'3d'})}}))
vi.mock('@lapin/viewport/camera',()=>{
  const fitBox=vi.fn()
  return {useCamera:{getState:()=>({api:{fitBox}})}}
})

const scan={samples:3,core:[0,0,0,1,1,1]}
const base={id:'p',file:'a.xyz',available:true,scan} as Project
const output={id:'o',file:'a.xyz',available:true,scan,previewId:'v1',output:'Workspace/a.xyz'} as ScanSource
const context={project:'p',draft:'model'}
const visible=()=>[...shown(withResults(base),'model')]
afterEach(()=>{
  vi.clearAllMocks()
  useCloudOverlay.setState(useCloudOverlay.getInitialState(),true)
})

it('shares the overlay with Astra without registering the result or writing a placement',()=>{
  const historic={...base,direct:[{id:'model',status:'ready',survey:{stations:[{source:'p',transform:[1,0,0,7,0,1,0,8,0,0,1,9]}]}}]} as unknown as Project
  expect(displayPlacements(historic,'model')).toBeUndefined()
  applyCloudView(base,{...context,action:'only',items:[output]})
  expect(visible()).toEqual(['o'])
  expect(base.references).toBeUndefined()
  applyCloudView(base,{...context,action:'show',items:[base]})
  expect(visible()).toEqual(['p','o'])
  const matrix=[1,0,0,7,0,1,0,8,0,0,1,9]
  applyCloudView(base,{...context,action:'place',items:[output],matrix})
  expect(displayPlacements(withResults(base),'model')?.get('o')).toEqual(matrix)
  expect(displayPlacements(withResults(base),'other')).toBeUndefined()
  applyCloudView(base,{...context,action:'focus',items:[output]})
  expect(useCamera.getState().api?.fitBox).toHaveBeenCalledWith({min:{x:7,y:8,z:9},max:{x:8,y:9,z:10}},true)
  applyCloudView(base,{...context,action:'show',items:[{...output,previewId:'v2'}]})
  expect(displayPlacements(withResults(base),'model')).toBeUndefined()
  applyCloudView(base,{...context,action:'reset',items:[output]})
  expect(useCloudOverlay.getState().temporary).toBeUndefined()
  applyCloudView(base,{...context,action:'hide',items:[base]})
  expect(visible()).toEqual(['o'])
  applyCloudView(base,{...context,draft:'stale',action:'show',items:[base]})
  expect(notifyProblem).toHaveBeenCalledOnce()
  expect(visible()).toEqual(['o'])
})

it('restores the exact combination from before loading the isolated result',()=>{
  useCloudOverlay.setState({visibility:{project:'p',on:true},results:{project:'p',items:[output]}})
  filterStations(withResults(base),'model',[output],base)
  expect(visible()).toEqual(['o'])
  restoreStations('p','model')
  expect(visible()).toEqual(['p'])
})
