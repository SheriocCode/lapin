import assert from 'node:assert/strict'
import test from 'node:test'
import { feedback } from '../server/labAgent.ts'
import { statistics,ring } from '../server/slabLab.ts'
import { labFile } from '../server/labService.ts'
import type { Store } from '../server/store.ts'

test('Experiment feedback limits numeric distributions, drops arbitrary output and host diagnostics',()=>{
  const x=statistics({samples:700000,heights:[-.12345678,.02]})
  assert.deepEqual(x,{samples:700000,heights:[-.123457,.02]})
  for(const data of [{name:'survey.laz'},{samples:[[1,2,3]]},{n:Infinity},{n:null},{a:Array(257).fill(0)},
    {'internal path':1},JSON.parse('{"__proto__":5}'),Object.fromEntries(Array.from({length:33},(_,i)=>['a'+i,1]))])
    assert.throws(()=>statistics(data))
  const msg=feedback({step:1,title:'survey.laz',code:'return {}',outline:[[0,0],[1,0],[1,1],[0,1]],status:'rejected',reason:'server/private/input.lapin'})
  assert.equal(msg.edges,4)
  assert.doesNotMatch(JSON.stringify(msg),/survey|private|lapin|outline|return/)
  assert.equal(feedback({step:2,title:'',status:'rejected',reason:'脚本 ReferenceError，第 12 行。'}).why,'脚本 ReferenceError，第 12 行。')
})
test('Reject non-finite or remote outlines before calling the native model, retain non-orthogonal proposals',()=>{
  const box=[0,0,-1,10,10,1]
  const polygon=[[0,0],[1,0],[1.2,2],[.1,2]]
  assert.deepEqual(ring(polygon,box),polygon)
  for(const bad of [[],[...polygon,[NaN,2]],[...polygon,[1,'1']],[...polygon,[22,2]],Array(257).fill([1,0])])
    assert.throws(()=>ring(bad,box))
})
test('Review routes do not expose experiment state or accept directory components',()=>{
  const store={dir:'unused'} as Store
  for(const [id,file] of [['../any','review.html'],['11111111-1111-1111-1111-111111111111','source.json'],
    ['11111111-1111-1111-1111-111111111111','../review.html']])
    assert.throws(()=>labFile(store,id,file),/实验文件不存在/)
})
