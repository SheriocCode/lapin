import { afterEach, expect, it, vi } from 'vitest'
import { useUi } from '@lapin/app/store'
import { useSession } from '@lapin/engine/session'
import type { NodeDto } from '@lapin/engine/protocol'
import { useSectionBox } from '@lapin/viewport/sectionBox'
import { useCamera, type CameraApi } from '@lapin/viewport/camera'
import { sampleFrame } from './surveyPlacement'
import { displayStation, revisit, snapshot, type Address } from './fieldView'
import { useCloudOverlay } from './cloudOverlay'

vi.mock('../workCopy',()=>({checkDirectPath:vi.fn()}))

const fixtures=()=>{
  const api={fitBox:vi.fn(),setOrtho:vi.fn(),setTwoPoint:vi.fn(),orbitTo:vi.fn()}
  useCamera.setState({api:api as unknown as CameraApi,target:{x:2,y:3,z:4},ortho:true,zoom:2})
  useUi.setState({view:'3d',view3dId:null})
  useSession.setState({nodes:new Map([['wall',{id:'wall',type:'IfcWall'} as NodeDto]])})
  const s={id:'a',file:'a.xyz',bytes:90,revision:0,points:2}
  const draft={id:'model',status:'ready',inputSnapshot:{items:[s]},
    survey:{stations:[{source:'a',transform:[1,0,0,3,0,1,0,2,0,0,1,1]}]}}
  const a={draft,p:{...s,available:true,scan:{points:2,samples:2,core:[0,0,0,2,2,2]},direct:[draft]}} as unknown as Address
  return {api,a}
}
afterEach(()=>{
  useCamera.setState(useCamera.getInitialState())
  useUi.setState(useUi.getInitialState())
  useSession.setState(useSession.getInitialState())
  useSectionBox.setState(useSectionBox.getInitialState())
  useCloudOverlay.setState(useCloudOverlay.getInitialState(),true)
})

it('station clicks use the transformed extent while locked switching never moves the camera',()=>{
  const {a,api}=fixtures()
  expect(displayStation(a,'a',true)).toBe(true)
  expect(api.fitBox).toHaveBeenCalledWith({min:{x:3,y:2,z:1},max:{x:5,y:4,z:3}},false)
  displayStation(a,undefined,false)
  displayStation(a,'a',false)
  expect(api.fitBox).toHaveBeenCalledTimes(1)
  expect(useCloudOverlay.getState().layers?.solo).toBe('a')
})

it('revisiting a comment returns to the cut and selection without fitting or writing the model',()=>{
  const {a,api}=fixtures()
  useSectionBox.setState({box:{min:[1,2,3],max:[4,5,6],rot:0.3},hidden:true})
  const saved=useSectionBox.getState()
  const mark={...snapshot([2,3,4],['wall'],'a'),note:'wall',id:'m',time:1,resolved:false,revision:'r'}
  useSectionBox.setState({box:null,hidden:false})
  expect(revisit(a,mark)).toBe(true)
  expect(useSectionBox.getState()).toEqual(saved)
  expect(useUi.getState().selected).toEqual(['wall'])
  expect(api.orbitTo).toHaveBeenCalledWith(expect.objectContaining({target:{x:2,y:3,z:4}}),false)
  expect(api.setOrtho).toHaveBeenCalledWith(true,expect.objectContaining({zoom:2}))
  expect(api.fitBox).not.toHaveBeenCalled()
  a.p.revision=1
  useSession.setState({nodes:new Map()})
  expect(revisit(a,mark)).toBe(true)
  expect(useCloudOverlay.getState().visibility?.on).toBe(false)
  expect(useUi.getState().selected).toEqual([])
  expect(api.orbitTo).toHaveBeenCalledTimes(2)
})

it('replays a point on its source across drafts without borrowing a nearby wall or a changed transform',()=>{
  const {a,api}=fixtures()
  a.draft.inputSnapshot!.items[0].digest='first'
  const sample=sampleFrame(a.p,a.draft,'a')!
  expect(sample.transform).toBeDefined()
  const m={...snapshot([3,2,1],[],'a'),sample,note:'missing',id:'point',revision:'1',resolved:false,time:1}
  const child=structuredClone(a.draft)
  child.id='next'
  a.p.direct!.unshift(child)
  useUi.setState({selected:['wall'],selection:'wall'})
  useCloudOverlay.setState({layers:{project:'a',solo:'other',hidden:[]},rawDraft:'next'})
  expect(revisit({...a,draft:child},m)).toBe(true)
  expect(useCloudOverlay.getState().layers?.solo).toBe('a')
  expect(useCloudOverlay.getState().rawDraft).toBeUndefined()
  expect(useUi.getState().selected).toEqual([])
  child.survey!.stations[0].transform![3]+=1
  expect(revisit({...a,draft:child},m)).toBe(false)
  child.survey!.stations[0].transform![3]-=1
  child.inputSnapshot!.items[0].digest='changed'
  expect(revisit({...a,draft:child},m)).toBe(false)
  expect(api.orbitTo).toHaveBeenCalledTimes(1)
})
