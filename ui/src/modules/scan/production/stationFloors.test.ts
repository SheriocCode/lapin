import { expect, it } from 'vitest'
import type { Project } from './types'
import { assignStations, floorSources, stationStatus } from './stationFloors'
import { sourcesOf } from './scanSources'

const levels=['F1 首层','F2','F3','F10'].map((name,i)=>({id:name,name,z:i*4}))
function survey(){
  const stations=['位于 F10','F2 和 F3','无标高','F1',''].map((note,i)=>({
    source:String(i),note,transform:[1,0,0,0,0,1,0,0,0,0,1,4]
  }))
  const files=stations.map(({source:id})=>({id,file:'F3-'+id+'.laz',bytes:100,available:true,points:20,revision:1,
    scan:{points:20,samples:10,core:[1,1,0,2,2,id==='4'?5:2]}}))
  return {...files[0],references:files.slice(1),direct:[{id:'draft',status:'ready',survey:{stations},
    inputSnapshot:{items:files}}]} as unknown as Project
}
function setup(){
  const p=survey()
  const d=p.direct![0]
  return {p,d,files:sourcesOf(p),groups:()=>assignStations(p,d,levels).assignments}
}
it('uses only independent station evidence and unique names, with manual groups first',()=>{
  const {p,d,files,groups}=setup()
  expect(files.map(f=>groups().get(f.id)?.level.name)).toEqual(['F10',undefined,'F2','F1 首层',undefined])
  expect(groups().get('2')?.basis).toBe('配准后主要范围')
  files[0].group='楼梯间'
  files[1].group='F3'
  expect(groups().has('0')).toBe(false)
  expect(groups().get('1')?.basis).toBe('资料分组')
  expect(assignStations(p,d,[...levels,{name:'F3',z:20,id:'duplicate'}]).assignments.has('1')).toBe(false)
  d.matchingSources=[]
  expect([...groups().keys()]).toEqual(['1'])
})
it('leaves explicitly cross-floor and uncertain stations for manual review',()=>{
  const {d,groups}=setup()
  d.survey!.stations[0].note='F10 跨层楼梯'
  d.survey!.stations[2].note='楼层待定'
  expect(groups().has('0')).toBe(false)
  expect(groups().has('2')).toBe(false)
})
it('keeps storey suggestions scoped to a completed turn and detects conflicting assignments',()=>{
  const {p,d,groups}=setup()
  delete d.survey
  const step=(name:string)=>({kind:'cloud' as const,index:0,at:0,usage:{source:p.file,suggestion:{sourceId:p.id,name,storeyId:name}}})
  const trace={id:'t',draft:'draft',start:0,status:'done' as const,steps:[step('F2')]}
  p.dialogue=[{question:'',answer:'',time:1,trace}]
  expect(groups().get(p.id)?.level.name).toBe('F2')
  trace.draft='other'
  expect(groups().size).toBe(0)
  trace.draft='draft'
  trace.steps.push(step('F3'))
  expect(groups().size).toBe(0)
})
it('includes adjacent native elevations without matching unrelated stations',()=>{
  const {files,groups}=setup()
  expect(floorSources(files,groups(),levels,'F2',false)).toEqual([files[2]])
  expect(floorSources(files,groups(),levels,'F2',true)).toEqual([files[2],files[3]])
  expect(floorSources(files,groups(),levels,'gone',true)).toEqual([])
})
it('does not display a previous check as valid after losing the placement',()=>{
  const {d}=setup()
  expect(stationStatus(d,'0',true)).toBe('待核对')
  d.stationReview=[{source:'0',state:'checked',note:'',time:0,revision:'1'}]
  expect(stationStatus(d,'0',true)).toBe('已人工核对')
  expect(stationStatus(d,'0',false)).toBe('定位不可用')
})
