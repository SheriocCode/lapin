import test from 'node:test'
import assert from 'node:assert/strict'
import { shapeStats,validateOutline,slabFolder } from '../server/slabs.ts'
import { validateChanges } from '../server/policy.ts'
import type { Candidate } from '../../ui/src/modules/scan/production/types.ts'

const raw:Candidate={id:'model',kind:'slab',key:'S001',top:1.5,thickness:.22,confidence:.75,assumedThickness:true,
  outline:[[0,0],[2,.02],[4,0],[4,2],[0,2]]}
const next:Candidate={...raw,outline:[[0,0],[4,0],[4,2],[0,2]]}
test('a slab request only carries a boolean instruction, never client-supplied polygon geometry',()=>{
  assert.deepEqual(validateChanges({S001:{regularize:true,outline:[0,1]}}),{S001:{regularize:true}})
  for(const regularize of [1,0,'true',null,{}])assert.throws(()=>validateChanges({S001:{regularize}}))
  for(const key of ['../S001','a/b','x\\y','S002.json',''])assert.throws(()=>slabFolder('local',key))
})
test('regularization preserves identity, elevation and measured/assumed thickness provenance',()=>{
  validateOutline(raw,next)
  assert.equal(shapeStats(next.outline!).area,8)
  for(const patch of [{kind:'wall' as const},{top:1.49},{thickness:.21},{assumedThickness:false},{id:'changed'},
    {outline:[[0,0],[4,0],[4,2.4],[0,2.4]] as [number,number][]},{outline:raw.outline}]){
    assert.throws(()=>validateOutline(raw,{...next,...patch}))
  }
  for(const points of [[[0,0],[0,0],[1,1],[0,1]],[[0,0],[1,0],[1,NaN],[0,1]]])assert.throws(()=>shapeStats(points))
})
