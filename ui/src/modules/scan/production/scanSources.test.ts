import {expect,it} from 'vitest'
import {indexSummary,sourceState} from './scanSources'
import type {ScanSource} from './types'

it('repairs failed sources across floors while leaving healthy, offline and queued sources alone',()=>{
  const sources=Array.from({length:21},(_,i)=>({id:String(i),scan:{points:2_000_000,samples:1_000_000},available:true} as ScanSource))
  sources[1].available=false
  sources[2].tilesMissing=true
  Object.assign(sources[7],{progress:0,message:'等待索引',tilesMissing:true})
  Object.assign(sources[8],{progress:.2,message:'正在构建空间索引'})
  const {eligible,repair,waiting,active}=indexSummary(sources,new Map([['12','missing'],['17','sample']]))
  expect(eligible).toHaveLength(18)
  expect(repair.map(s=>s.id)).toEqual(['2','12','17'])
  expect(waiting).toHaveLength(2)
  expect(active?.id).toBe('8')
  expect(sourceState(sources[7])).toBe('等待索引')
  expect(sourceState(sources[8])).toBe('索引中 20%')
})
