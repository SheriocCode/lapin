import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,writeFileSync,linkSync,mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {Store} from '../server/store.ts'
import {chat,keepWork,outputs} from '../server/astraChat.ts'

test('Astra keeps chat in the project, sends three turns without files or tool access',async t=>{
  const home=mkdtempSync(join(tmpdir(),'lapin-chat-'))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  const store=new Store(home)
  store.index=async()=>{}
  const file=join(home,'private.xyz')
  writeFileSync(file,'0 0 0')
  const p=store.addSource(file)
  const signal=new AbortController().signal
  p.dialogue=['old','b','c','d'].map((question,time)=>({time,question,answer:'answer'}))
  await assert.rejects(chat(store,p,{text:'q'},signal),/确认/)
  await chat(store,p,{text:'q',confirm:true},signal,async opts=>{
    assert.deepEqual(opts.tools,[])
    assert.equal(opts.ephemeral,true)
    assert.deepEqual(JSON.parse(opts.prompt),{question:'q',context:[['b','answer'],['c','answer'],['d','answer']]})
    return {threadId:'mock',answer:'ok'}
  })
  assert.equal(new Store(home).project(p.id).dialogue?.at(-1)?.answer,'ok')
  const dest=join(store.projectDir(p),'direct','job')
  mkdirSync(dest,{recursive:true})
  const work=join(home,'work')
  mkdirSync(join(work,'calibration'),{recursive:true})
  writeFileSync(join(work,'calibration','transform.json'),'[]')
  linkSync(file,join(work,'alias'))
  writeFileSync(join(dest,'working.lapin'),'private')
  keepWork(work,dest)
  writeFileSync(join(dest,'draft.lapin'),'snapshot')
  p.direct=[{id:'job',goal:'test',commands:0,started:1,ended:2,status:'ready'}]
  const items=outputs(store,p)
  assert.deepEqual(items.map(f=>f.name),['calibration/transform.json'])
  assert.equal(readFileSync(items[0].file,'utf8'),'[]')
})
