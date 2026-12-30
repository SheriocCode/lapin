import { expect,it } from 'vitest'
import { DistanceBinner, defaultDistanceRules, paintBands } from './distanceRules'

it('includes exact upper bounds and counts independently of display and threshold',()=>{
  const rules={...defaultDistanceRules(),threshold:23,onlyAbove:true,visible:[false,true,false,true,true]}
  const bins=new DistanceBinner(rules,9)
  expect([...bins.add(Float32Array.of(0,15,15.00001,23,30))]).toEqual([0,0,1,1,1])
  expect([...bins.add(Float32Array.of(30.00001,60,150,1e30))]).toEqual([2,2,3,4])
  expect(bins.summary()).toEqual({bins:[2,3,2,1,1],count:9,within:4,median:30,
    p95:Math.fround(1e30),mean:Math.fround(1e30)/9})
})

it('uses stored precision for nearest ranks and preserves actual measurements on rebins',()=>{
  const distances=Float32Array.of(2.031,1.012,1.013,3)
  const first=new DistanceBinner(defaultDistanceRules(),4)
  first.add(distances)
  const stats=first.summary()
  expect(stats.median).toBe(distances[2])
  expect(stats.p95).toBe(3)
  const rules={threshold:2,stops:[1.5],colors:['#ABff22','#1188EF'],visible:[true,false],onlyAbove:false}
  const second=new DistanceBinner(rules,4,stats)
  const bands=second.add(distances)
  expect(second.summary()).toEqual({...stats,bins:[2,2],within:2})
  expect([...paintBands(bands,3,rules.colors).slice(0,6)]).toEqual([17,136,239,171,255,34])
  expect([...paintBands(bands,4,['#000000','#FFFFFF']).slice(0,8)]).toEqual([255,255,255,0,0,0,0,0])
})

it('rejects malformed rules, incomplete counts and invalid distances',()=>{
  const rules=defaultDistanceRules()
  for (const change of [{threshold:NaN},{threshold:0},{stops:[0,2,2,4]},{stops:[1,2,3,Infinity]},
    {stops:[1,3,2,4]},{visible:[]},{colors:rules.colors.map(()=> '#abc')}])
    expect(()=>new DistanceBinner({...rules,...change},1)).toThrow()
  expect(()=>new DistanceBinner(rules,0)).toThrow()
  expect(()=>new DistanceBinner(rules,2).summary()).toThrow()
  for (const value of [NaN,Infinity,-1])
    expect(()=>new DistanceBinner(rules,1).add(Float32Array.of(value))).toThrow()
})
