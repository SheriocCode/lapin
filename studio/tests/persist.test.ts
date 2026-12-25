import test from 'node:test'
import assert from 'node:assert/strict'
import { replaceFile } from '../server/store.ts'

test('a transient Windows sharing failure retries only the same atomic replacement',()=>{
  let calls=0,commits=0
  replaceFile(()=>{
    calls++
    if(calls===1)throw Object.assign(new Error('busy'),{code:'EPERM'})
    commits++
  },true)
  assert.equal(calls,2)
  assert.equal(commits,1)
})

test('bounded retries propagate persistent contention and ordinary failures',()=>{
  for(const [code,windows,limit] of [['EPERM',true,6],['EACCES',false,1],['ENOSPC',true,1]] as const){
    let attempts=0
    const failure=Object.assign(new Error('failed'),{code})
    assert.throws(()=>replaceFile(()=>{attempts++;throw failure},windows),e=>e===failure)
    assert.equal(attempts,limit)
  }
})
