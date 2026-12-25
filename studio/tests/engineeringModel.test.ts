import assert from 'node:assert/strict'
import test from 'node:test'
import { engineeringPatch } from '../server/engineeringModel.ts'

test('Engineering actions translate local absolute elevations but preserve lengths and signed offsets',()=>{
  assert.deepEqual(engineeringPatch('wall',[{op:'wall',shift:.045,base:-1.5,top:1.7,thickness:.2}],101.5),
    {shift:.045,base:100,top:103.2,thickness:.2})
  assert.deepEqual(engineeringPatch('column',[{op:'column',base:0,top:3.5}],-1.25),{base:-1.25,top:2.25})
  for(const op of ['door','window'] as const){
    assert.deepEqual(engineeringPatch(op,[{op,frameDepth:.05,frameOffset:-.007}],10),{frameDepth:.05,frameOffset:-.007})
    assert.throws(()=>engineeringPatch(op,[{op,frameDepth:-.05}],0))
    assert.throws(()=>engineeringPatch(op,[{op,shift:.05}],0))
  }
})
test('Scripts cannot target arbitrary elements, change kinds, inject commands or weaken the check',()=>{
  const valid={op:'wall',shift:.045}
  for(const value of [null,{},valid,[],[valid,valid],[null],[{op:'wall'}],[{...valid,id:'other'}],
    [{...valid,key:'W002'}],[{...valid,op:'column'}],[{...valid,tolerance:.5}],[{...valid,command:'save'}],
    [{op:'wall',base:NaN}],[{op:'wall',thickness:.01}],[{op:'wall',shift:1.5001}],[{op:'wall',shift:'0.045'}],
    [JSON.parse('{"op":"wall","__proto__":23}')]]){
    assert.throws(()=>engineeringPatch('wall',value,0))
  }
  assert.throws(()=>engineeringPatch('column',[{op:'column',thickness:.2}],0))
})
