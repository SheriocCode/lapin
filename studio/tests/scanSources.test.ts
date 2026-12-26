import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Store, digestFile, fingerprint } from '../server/store.ts'

test('legacy project IDs, paths, versions and review identity survive a reference import', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'lapin-source-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const first=join(dir,'base.xyz'), other=join(dir,'extra.xyz')
  writeFileSync(first,'1 2 3')
  writeFileSync(other,'4 5 6')
  const id=fingerprint(first)
  const original={id,name:'Legacy',file:'base.xyz',bytes:5,available:true,
    direct:[{id:'d1',sourceHash:digestFile(first),status:'ready'}],versions:[{number:1,directId:'d1'}]}
  writeFileSync(join(dir,'workspace.json'),JSON.stringify({projects:[original],files:{[id]:first},runs:[],revision:0,agents:[],templates:[]}))
  const store=new Store(dir), p=store.project(id)
  store.index=async()=>{}
  assert.equal(store.addSource(first),p)
  await assert.rejects(store.importScan(first,digestFile(first),p),/内容相同/)
  const entry=await store.importScan(other,digestFile(other),p)
  assert.equal(entry.id,id)
  assert.notEqual(entry.source,id)
  const reopened=new Store(dir)
  const {references,...legacy}=reopened.project(id)
  assert.deepEqual(legacy,original)
  assert.equal(reopened.source(legacy),first)
  assert.equal(reopened.source(references![0]),realpathSync.native(other))
  assert.equal(reopened.data.projects.length,1)
  writeFileSync(other,'changed')
  assert.throws(()=>reopened.source(references![0]),/变化/)
  assert.equal(reopened.source(legacy),first)
  assert.throws(()=>reopened.scanSource(legacy,entry.source),/找不到/)
  assert.ok(!JSON.stringify(reopened.publicState()).includes('fingerprints'))
})

test('new project and reference identities are distinct from file stamps and import rolls back on a failed save', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'lapin-source-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const store=new Store(dir), file=join(dir,'main.xyz'), extra=join(dir,'extra.xyz')
  writeFileSync(file,'0 0 0')
  writeFileSync(extra,'0 0 1')
  const p=store.addSource(file)
  assert.notEqual(p.id,fingerprint(file))
  assert.equal(store.addSource(file),p)
  store.persist=()=>{throw Error('test failure')}
  await assert.rejects(store.importScan(extra,digestFile(extra),p),/test failure/)
  assert.deepEqual(Object.keys(store.data.files),[p.id])
  assert.equal(p.references?.length??0,0)
  assert.equal(store.indexing.size,0)
})

test('reference labels, grouping, recovery, content matching and stale edits survive restart',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'lapin-restore-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const main=join(dir,'main.xyz'), ref=join(dir,'ref.xyz'), moved=join(dir,'new.xyz')
  writeFileSync(main,'0 0 0')
  writeFileSync(ref,'4 5 6')
  const store=new Store(dir)
  store.index=async()=>{}
  const p=store.addSource(main)
  const hash=digestFile(ref)
  await store.importScan(ref,hash,p)
  const s=p.references![0], source=s.id
  store.editScan(p,{action:'edit',source,revision:0,label:'北梯',group:'二层'})
  assert.throws(()=>store.editScan(p,{action:'detach',source,revision:0}),/资料已更新/)
  assert.throws(()=>store.editScan(p,{action:'detach',source:p.id,revision:0}),/主点云/)
  store.editScan(p,{action:'detach',source,revision:1})
  assert.throws(()=>store.scanSource(p,source),/找不到/)
  assert.equal(digestFile(ref),hash)
  const next=new Store(dir), project=next.project(p.id)
  next.index=async()=>{}
  next.editScan(project,{action:'restore',source,revision:2})
  const restored=next.scanSource(project,source)
  assert.equal(restored.label,'北梯')
  assert.equal(restored.group,'二层')
  writeFileSync(ref,'other contents')
  writeFileSync(moved,'4 5 6')
  assert.throws(()=>next.relink(project,source,3,main,digestFile(main)),/文件内容/)
  assert.throws(()=>next.source(restored),/变化/)
  next.relink(project,source,3,moved,digestFile(moved))
  assert.equal(next.source(restored),realpathSync.native(moved))
  assert.equal(digestFile(main),digestFile(next.source(project)))
  assert.equal(new Store(dir).project(p.id).references?.[0].revision,4)
})

test('a failed detach cannot leave a half-edited workspace',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'lapin-transaction-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const store=new Store(dir), file=join(dir,'main.xyz'), extra=join(dir,'ref.xyz')
  writeFileSync(file,'0 0 0')
  writeFileSync(extra,'1 2 3')
  store.index=async()=>{}
  const p=store.addSource(file)
  await store.importScan(extra,digestFile(extra),p)
  const original=JSON.stringify(p)
  store.persist=()=>{throw Error('failed')}
  assert.throws(()=>store.editScan(p,{action:'detach',source:p.references![0].id,revision:0}),/failed/)
  assert.equal(JSON.stringify(p),original)
})
