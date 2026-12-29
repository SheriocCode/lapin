import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { checkInputs, withLocalInputs } from '../server/scanPreparation.ts'
import { Store, digestFile, fingerprint } from '../server/store.ts'
import { draftInputs, saveInputs } from '../server/scanInputs.ts'
import { copySelection } from '../server/directWorkspace.ts'
import { once } from 'node:events'
import { DirectService, directPrompt } from '../server/direct.ts'
import type { ScanSource } from '../../ui/src/modules/scan/production/types.ts'

async function fixture(t:TestContext) {
  const home=mkdtempSync(join(tmpdir(),'lapin-inputs-'))
  const store=new Store(home)
  t.after(()=>{store.close();rmSync(home,{recursive:true,force:true,maxRetries:4})})
  store.index=async()=>{}
  const file=store.makeImport('primary.laz'), extra=store.makeImport('ref.laz')
  writeFileSync(file,'main')
  writeFileSync(extra,'second')
  const digest=digestFile(file)
  const p=store.addSource(file,'study',digest)
  await store.importScan(extra,digestFile(extra),p)
  const ref=p.references![0]
  for(const s of [p,ref])s.scan={points:5} as NonNullable<ScanSource['scan']>
  ref.label='楼梯';ref.group='一层'
  const primary={id:p.id,revision:0},reference={id:ref.id,revision:0}
  const request={name:'一层扫描',selection:[primary,reference]}
  return {home,store,p,ref,extra,primary,reference,digest,request}
}

test('a local plan survives renaming, detachment and restart without exposing inputs in shared state',async t=>{
  const {store,home,p,ref,request}=await fixture(t)
  const set=await saveInputs(store,p,request)
  assert.equal(set.items[1].role,'reference')
  assert.equal(set.items[1].digest,digestFile(store.source(ref)))
  const before=JSON.stringify(set)
  store.editScan(p,{action:'edit',source:ref.id,revision:0,label:'楼梯补扫',group:'二层'})
  await assert.rejects(saveInputs(store,p,request),/更新/)
  store.editScan(p,{action:'detach',source:ref.id,revision:1})
  const next=new Store(home)
  assert.equal(JSON.stringify(next.data.inputSets![p.id][0]),before)
  assert.equal(JSON.stringify(next.publicState()).includes(set.items[1].digest),false)
  assert.equal(p.direct,undefined)
})

test('a plan cannot select other projects, missing or duplicate sources, or leave a partial save',async t=>{
  const {store,p,primary,ref,request,extra}=await fixture(t)
  for(const selection of [[],[primary,primary],[{id:'elsewhere',revision:0}]])
    await assert.rejects(saveInputs(store,p,{...request,selection}))
  store.persist=()=>{throw Error('test failure')}
  await assert.rejects(saveInputs(store,p,request),/test failure/)
  assert.equal(store.data.inputSets?.[p.id],undefined)
  ref.available=false
  await assert.rejects(saveInputs(store,p,request),/尚未就绪/)
  ref.available=true
  writeFileSync(extra,'other content')
  await assert.rejects(saveInputs(store,p,request),/变化/)
})

test('recheck the entire selection after asynchronous verification',async t=>{
  const {store,p,ref,request}=await fixture(t)
  const pending=saveInputs(store,p,request)
  store.editScan(p,{action:'edit',source:ref.id,revision:0,label:'changed',group:''})
  await assert.rejects(pending,/更新/)
  assert.equal(store.data.inputSets?.[p.id],undefined)
})

test('standalone reconstruction with the second file or both files',async t=>{
  const {store,p,request,reference}=await fixture(t)
  for(const selection of [[reference],request.selection]){
    const set=await saveInputs(store,p,{...request,selection})
    const service=new DirectService({
      astraRuntime:()=>({python:'',cli:'',dotnet:'',engine:{product:'',host:'',modules:''},env:{}}),
      async prepare(_,base,files,signal){
        t.after(()=>rmSync(base,{recursive:true,force:true}))
        await copySelection(base,files,signal)
        const {mkdirSync}=await import('node:fs')
        const work=join(base,'work')
        mkdirSync(work)
        return {work,cliVersion:'test'}
      },
      async model(_,work,d,_signal,_publish,selected){
        const dir=join(work,'..','input')
        const manifest=JSON.parse(readFileSync(join(dir,'manifest.json'),'utf8'))
        const content=manifest.files.map((row:{file:string})=>readFileSync(join(dir,row.file),'utf8'))
        assert.deepEqual(content,selection.length===1?['second']:['main','second'])
        assert.equal(selected,true)
        assert.match(directPrompt(d,selected),/自行判断/)
        writeFileSync(join(work,'draft.lapin'),'editable')
        writeFileSync(join(work,'align.py'),'# script')
      },
      async reopen(){return 10}
    })
    const id=service.start(store,p,{goal:'根据这些文件重建',confirm:true,inputSet:set.id})
    const d=p.direct![0]
    while(!d.ended)await once(store,'changed')
    assert.equal(d.status,'ready',d.message)
    assert.deepEqual(d.inputSnapshot,draftInputs(store,p,set.id).inputSnapshot)
    assert.equal(readFileSync(join(store.projectDir(p),'direct',id,'artifacts','align.py'),'utf8'),'# script')
  }
})

async function prepared(t:TestContext){
  const context=await fixture(t)
  const {store,p,request,home}=context
  const set=await saveInputs(store,p,request)
  const selection=set.items.map(({id,digest,revision})=>({id,digest,revision}))
  const job={project:p.id,inputSet:set.id,scope:'local-check',selection}
  const unrelated=join(home,'other.laz')
  writeFileSync(unrelated,'not selected')
  await store.importScan(unrelated,digestFile(unrelated),p)
  const draft=join(home,'previous.lapin')
  writeFileSync(draft,'previous draft')
  const saved=JSON.stringify(set)
  const intact=()=>{
    assert.deepEqual(readdirSync(home).filter(f=>f.startsWith('input-check-')),[])
    assert.equal(readFileSync(draft,'utf8'),'previous draft')
    assert.equal(JSON.stringify(store.data.inputSets![p.id][0]),saved)
    assert.equal(p.direct,undefined)
  }
  return {...context,set,job,intact}
}

test('a local child reads exactly the selected copies using only a relative manifest',async t=>{
  const {store,p,job,intact,set,home,extra}=await prepared(t)
  const signal=new AbortController().signal
  const result=await withLocalInputs(store,p,job,signal,async work=>{
    const {stdout}=await promisify(execFile)(process.execPath,['--input-type=module','-e',`
      import {readFileSync,readdirSync,writeFileSync} from 'node:fs'
      const manifest=JSON.parse(readFileSync('../input/manifest.json','utf8'))
      const files=manifest.scans.map(s=>readFileSync('../input/'+s.file,'utf8'))
      writeFileSync('analysis.txt','temporary')
      console.log(JSON.stringify({manifest,files,names:readdirSync('../input/scans')}))
    `],{cwd:work,windowsHide:true,signal})
    for(const word of [p.file,home,set.name,p.id,'楼梯','一层',set.items[0].digest])assert.ok(!stdout.includes(word))
    return JSON.parse(stdout)
  })
  assert.deepEqual(result.names,['scan_001.laz','scan_002.laz'])
  assert.deepEqual(result.files,['main','second'])
  assert.deepEqual(result.manifest.scans.map((s:{role:string})=>s.role),['primary','reference'])
  assert.equal(readFileSync(extra,'utf8'),'second')
  assert.deepEqual(await checkInputs(store,p,job,signal),{files:2,bytes:10,points:10})
  intact()
})

test('local checks require exact project, snapshot, purpose and every file on each call',async t=>{
  const {store,p,job,intact}=await prepared(t)
  const [a,b]=job.selection
  for(const patch of [{project:'unrelated'},{inputSet:'other'},{scope:'model'},{path:'user-input'},
    {selection:[a]},{selection:[a,a]},{selection:[b,a]},{selection:[a,{...b,digest:a.digest}]}]){
    await assert.rejects(checkInputs(store,p,{...job,...patch},new AbortController().signal))
  }
  intact()
})

test('references alone do not stage the project primary',async t=>{
  const {store,p,reference}=await fixture(t)
  const set=await saveInputs(store,p,{name:'one',selection:[reference]})
  const job={project:p.id,inputSet:set.id,scope:'local-check',selection:set.items}
  const result=await withLocalInputs(store,p,job,new AbortController().signal,async work=>{
    const dir=join(work,'..','input','scans')
    assert.deepEqual(readdirSync(dir),['scan_001.laz'])
    return readFileSync(join(dir,'scan_001.laz'),'utf8')
  })
  assert.equal(result,'second')
})

test('a missing or replaced file stops the entire run before the reader starts',async t=>{
  const {store,p,job,extra,ref,intact}=await prepared(t)
  let starts=0
  const run=()=>withLocalInputs(store,p,job,new AbortController().signal,async()=>++starts)
  rmSync(extra)
  await assert.rejects(run(),/不可用/)
  writeFileSync(extra,'broken')
  // Simulate an undetected same-length replacement. The frozen digest wins.
  store.data.fingerprints![ref.id]=fingerprint(store.data.files[ref.id])
  await assert.rejects(run(),/内容与清单不一致/)
  assert.equal(starts,0)
  intact()
})

test('cancel, consumer failure and revocation clean up with no partial success',async t=>{
  const {store,p,job,ref,intact,home}=await prepared(t)
  const stop=new AbortController()
  await assert.rejects(withLocalInputs(store,p,job,stop.signal,async()=>{stop.abort()}),/取消/)
  intact()
  const signal=new AbortController().signal
  await assert.rejects(withLocalInputs(store,p,job,signal,async()=>{throw Error(home)}),/本机核验失败/)
  intact()
  assert.equal((await checkInputs(store,p,job,signal)).files,2)
  await assert.rejects(withLocalInputs(store,p,job,signal,async()=>{
    store.editScan(p,{action:'detach',source:ref.id,revision:0})
  }),/找不到|变化/)
  intact()
})
