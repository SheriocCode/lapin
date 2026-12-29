import { writeScan } from '../server/scanWrite.ts'
import { upgradeLayout } from '../server/upgradeLayout.ts'
import { tree, copyProjectFile } from '../server/projectFiles.ts'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { createProjectDirectory, ProjectDirectory } from '../server/projectDirectory.ts'
import { digestFile, Store } from '../server/store.ts'

function setup(t: TestContext) {
  const parent=realpathSync.native(mkdtempSync(join(tmpdir(),'lapin-project-')))
  const root=join(parent,'独立工程')
  const entry=createProjectDirectory(root)
  const opened = new Set<Store>()
  function open(path=entry) {
    const store=new Store(new ProjectDirectory(path))
    opened.add(store)
    return store
  }
  t.after(()=>{
    for(const store of opened) store.close()
    rmSync(parent,{recursive:true,force:true})
  })
  return {root,parent,entry,open}
}

function scan(store:Store,name='hall.xyz') {
  const file=store.makeImport(name)
  writeFileSync(file,'1 2 3\n')
  const p=store.addSource(file,'大厅',digestFile(file))
  store.persist()
  return p
}

test('upgrading a project never repopulates the shared workspace from legacy runs',t=>{
  const {open,root}=setup(t)
  const store=open()
  store.index=async()=>{}
  const p=scan(store)
  const id=randomUUID()
  const old=join(store.projectDir(p),'runs',id)
  const artifacts=join(store.projectDir(p),'direct',id,'artifacts')
  mkdirSync(old,{recursive:true})
  mkdirSync(artifacts,{recursive:true})
  writeFileSync(join(old,'build.json'),'{}')
  writeFileSync(join(artifacts,'script.py'),'# old')
  p.direct=[{id,status:'failed',goal:'old',commands:0,started:1,ended:2,sourceHash:digestFile(store.source(p))}]
  const file=join(root,'Workspace','script.py')
  writeFileSync(file,'# current')
  assert.ok(store.storage instanceof ProjectDirectory)
  upgradeLayout(store.storage,store.data)
  assert.deepEqual(tree(root).filter(name=>name.startsWith('Workspace/')),['Workspace/script.py'])
  assert.equal(readFileSync(file,'utf8'),'# current')
})

test('an empty engineering project owns models before any scans, with one writer',t=>{
  const {open,root,entry}=setup(t)
  const store=open(root)
  assert.throws(()=>createProjectDirectory(root))
  assert.throws(()=>open(),/其他进程/)
  store.discover()
  assert.equal(store.data.projects.length,0)
  const files=store.storage.project!
  assert.deepEqual(files.models(),[])
  for(const name of ['../escape.lapin','a/b.lapin','a\\b.lapin','x.lapin:stream','CON.lapin','x.json','x.lapin.'])
    assert.throws(()=>files.model(name,true))
  const model=files.model('建筑.lapin',true)
  writeFileSync(model,'sample')
  assert.throws(()=>files.model('建筑.lapin',true),/同名/)
  assert.equal(files.model('建筑.lapin',false),model)
  assert.ok(!existsSync(join(root,'.lapin','workspace.json')))
  store.close()
  const again=open(entry)
  assert.deepEqual(again.publicState().engineering,{id:files.id,name:'独立工程',models:['建筑.lapin']})
  assert.equal(again.data.revision,1)
})

test('moving the folder preserves source identity, history, drafts and published files',t=>{
  const {open,root,parent}=setup(t)
  const store=open(), p=scan(store), id=randomUUID()
  const draft=join(store.projectDir(p),'direct',id)
  mkdirSync(draft,{recursive:true})
  const model=join(draft,'draft.lapin')
  writeFileSync(model,'fixture')
  const hash=digestFile(model)
  const n=store.stageVersion(p,0,model,hash)
  p.versions.push({number:n,time:Date.now(),runId:id,digest:hash,count:1})
  p.direct=[{id,started:1,ended:2,goal:'check wall',status:'ready',commands:0,hash,elements:1,sourceHash:digestFile(store.source(p))}]
  store.persist()
  store.close()
  const moved=join(parent,'另一个目录')
  renameSync(root,moved)
  const again=open(moved)
  again.discover()
  const restored=again.project(p.id)
  assert.equal(restored.direct?.[0].goal,'check wall')
  assert.equal(digestFile(again.publishedFile(restored,1)),hash)
  assert.equal(again.source(restored).startsWith(moved),true)
  assert.ok(!readFileSync(again.path).includes(Buffer.from(parent)))
})

test('an engineering directory rejects a second cloud root before writing',t=>{
  const {open}=setup(t)
  const store=open(),p=scan(store)
  assert.throws(()=>scan(store,'second.xyz'),/追加/)
  assert.throws(()=>store.storage.commit({...store.data,projects:[p,p]}),/一组点云/)
  assert.equal(store.data.projects.length,1)
})

test('missing and modified assets stay unavailable, including after a second restart',async t=>{
  const {open}=setup(t)
  const store=open(), a=scan(store)
  const path=store.source(a), other=store.makeImport('west.xyz')
  writeFileSync(other,'4 5 6\n')
  store.index=async()=>{}
  await store.importScan(other,digestFile(other),a)
  store.close()
  renameSync(path,path+'.gone')
  writeFileSync(other,'different')
  for(let i=0;i<2;i++){
    const again=open()
    again.discover()
    for(const p of again.data.projects) {
      assert.equal(p.available,false)
      assert.throws(()=>again.source(p))
      assert.ok(again.expectedHash(p,p))
      assert.equal(p.references?.[0].available,false)
    }
    again.close()
  }
})

test('a rejected transaction leaves the database, revision and event stream untouched',t=>{
  const {open}=setup(t)
  const store=open(), p=scan(store)
  const revision=store.data.revision
  let events=0
  store.on('changed',()=>events++)
  store.data.files[p.id]='../hall.xyz'
  assert.throws(()=>store.persist(),/受管文件/)
  assert.equal(events,0)
  assert.equal(store.data.revision,revision)
  store.close()
  const again=open()
  assert.equal(again.data.revision,revision)
  assert.ok(again.source(again.project(p.id)))
})

test('no fallback to another database, format or external resource',t=>{
  const {open,root,entry,parent}=setup(t)
  const header=JSON.parse(readFileSync(entry,'utf8'))
  writeFileSync(entry,JSON.stringify({...header,version:100}))
  assert.throws(()=>open(),/版本/)
  writeFileSync(entry,JSON.stringify({...header,id:randomUUID()}))
  assert.throws(()=>open(),/不匹配/)
  writeFileSync(entry,JSON.stringify(header))
  const store=open(), external=join(parent,'other.xyz')
  writeFileSync(external,'data')
  assert.throws(()=>store.addSource(external))
  const linked=store.makeImport('linked.xyz')
  linkSync(external,linked)
  assert.throws(()=>store.addSource(linked))
  scan(store)
  store.close()
  const db=new DatabaseSync(join(root,'.lapin','project.db'))
  db.exec("UPDATE sources SET location='../../other.xyz'")
  db.close()
  assert.throws(()=>open(),/受管文件|越界/)
})

test('keep local review history in order without retaining provider sessions',t=>{
  const {open}=setup(t)
  const store=open(), p=scan(store)
  for (const title of ['first','second']) {
    store.data.runs.unshift({
      id:randomUUID(),project:p.id,title,prompt:title,graph:{nodes:[],edges:[]},
      box:[0,0,0,1,1,1],agents:[],status:'review',created:1,base:0,steps:{},
      log:[],planner:'local',changes:{},elements:[],skipped:[],session:'private-thread',
      discussion:[{question:'door?',answer:'check height',time:1,trace:[],changes:{},session:'private-thread'}]
    })
    store.persist()
  }
  store.data.runs[0].decision='retain wall'
  store.persist()
  store.close()
  const again=open()
  assert.deepEqual(again.data.runs.map(r=>r.title),['second','first'])
  assert.equal(again.data.runs[0].decision,'retain wall')
  assert.equal(again.data.runs[0].discussion?.[0].answer,'check height')
  assert.equal(again.data.runs[0].discussion?.[0].session,undefined)
  assert.equal(again.data.runs[0].session,undefined)
})

test('an imported scan can be detached and reattached after a move',async t=>{
  const {open,parent,root}=setup(t)
  const store=open(), p=scan(store)
  const file=store.makeImport('second.xyz')
  writeFileSync(file,'3 4 5\n')
  // Keep this persistence test independent of native workers.
  t.mock.method(store,'index',async()=>{})
  const {source}=await store.importScan(file,digestFile(file),p)
  store.editScan(p,{source,action:'detach',revision:0})
  store.close()
  const moved=join(parent,'moved')
  renameSync(root,moved)
  const again=open(moved), restored=again.project(p.id)
  assert.equal(restored.detached?.[0].id,source)
  again.editScan(restored,{source,action:'restore',revision:1})
  assert.equal(readFileSync(again.source(again.scanSource(restored,source)),'utf8'),'3 4 5\n')
})

test('real file tree, additive publication, refresh, relink and processed cloud registration',async t=>{
  const {root,open}=setup(t)
  const store=open()
  store.index=async()=>{}
  const p=scan(store)
  const imported=store.makeImport('hall.xyz')
  assert.equal(imported,join(root,'Sources','hall (2).xyz'))
  writeFileSync(imported,'new')
  const sub=join(store.storage.imports,'floor')
  mkdirSync(sub)
  const nested=join(sub,'hall.xyz')
  writeFileSync(nested,'other')
  await store.discoverFiles()
  await store.discoverFiles()
  assert.equal(p.references?.length,2)
  const original=store.data.files[p.id]
  const moved=join(sub,'moved.xyz')
  renameSync(original,moved)
  store.discover()
  await store.discoverFiles()
  assert.equal(store.data.files[p.id],moved)
  assert.equal(p.references?.length,2)
  mkdirSync(join(root,'Workspace','run'))
  writeFileSync(join(root,'Workspace','run','hall.xyz'),'aligned')
  await copyProjectFile(store,'Workspace/run/hall.xyz','scan')
  assert.equal(p.references?.length,3)
  writeFileSync(join(root,'Models','test.lapin'),'v1')
  await copyProjectFile(store,'Models/test.lapin','delivery')
  writeFileSync(join(root,'Models','test.lapin'),'v2')
  await copyProjectFile(store,'Models/test.lapin','delivery')
  assert.equal(readFileSync(join(root,'Deliverables','test.lapin'),'utf8'),'v1')
  assert.equal(readFileSync(join(root,'Deliverables','test (2).lapin'),'utf8'),'v2')
  assert.ok(tree(root).includes('Workspace/run/hall.xyz'))
  assert.ok(!tree(root).some(name=>name.startsWith('.lapin/')))
  await assert.rejects(copyProjectFile(store,'Models/../.lapin/project.db','delivery'))
  store.close()
  assert.equal(open().data.projects[0].references?.length,3)
})

test('workspace clouds stream in place, change independently and never enter survey inputs',async t=>{
  const {open,root}=setup(t), store=open(),p=scan(store)
  const dir=join(root,'Workspace','对齐')
  mkdirSync(dir,{recursive:true})
  const file=join(dir,'hall.xyz'),name='Workspace/对齐/hall.xyz'
  const raw=store.source(p),hash=digestFile(raw)
  writeFileSync(file,'1 2 3\n1 2 4\n1 3 4\n')
  const a=await store.viewOutput(p,name)
  assert.equal(a.scan?.points,3)
  assert.equal(store.source(a),file)
  assert.equal(store.displaySource(p,a.id),a)
  assert.throws(()=>store.scanSource(p,a.id))
  assert.deepEqual(store.changedOutputs(p,[a.id]),[])
  writeFileSync(file,'5 2 3\n1 2 4\n1 3 4\n3 3 4\n')
  assert.deepEqual(store.changedOutputs(p,[a.id]),[a.id])
  assert.throws(()=>store.source(a))
  const b=await store.viewOutput(p,name)
  assert.equal(b.scan?.points,4)
  assert.notEqual(a.previewId,b.previewId)
  assert.equal(digestFile(raw),hash)
  assert.deepEqual(Object.keys(store.data.files),[p.id])
  assert.equal(p.references?.length??0,0)
  await assert.rejects(store.viewOutput(p,'Workspace/../Sources/hall.xyz'))
  renameSync(file,join(dir,'other.xyz'))
  assert.deepEqual(store.changedOutputs(p,[b.id]),[b.id])
  assert.throws(()=>store.source(b))
})

test('explicit replacement backs up the exact engineering copy and restores after reopen',async t=>{
  const {open,root}=setup(t),store=open(),p=scan(store)
  await store.index(p)
  const source=store.source(p),raw=digestFile(source)
  const file=join(root,'Workspace','aligned.xyz')
  writeFileSync(file,'4 5 6\n7 8 9\n')
  const result=await store.viewOutput(p,'Workspace/aligned.xyz')
  const args={id:store.storage.project!.id,project:p.id,source:p.id,revision:p.revision,output:result.id,preview:result.previewId}
  await assert.rejects(writeScan(store,args),/确认替换/)
  assert.equal(digestFile(source),raw)
  const written=await writeScan(store,{...args,confirm:true})
  assert.ok(written.indexed)
  assert.equal(digestFile(source),digestFile(file))
  await assert.rejects(writeScan(store,{...args,confirm:true}),/确认替换/)
  const preview=store.previewDir(p,result)
  assert.ok(existsSync(preview))
  store.close()
  assert.ok(existsSync(preview))
  assert.ok(existsSync(file))
  const next=open(),q=next.project(p.id)
  assert.equal(q.scan?.points,2)
  assert.equal(q.backups?.[0].id,written.backup)
  const restore={id:args.id,project:p.id,source:p.id,revision:q.revision,confirm:true,backup:written.backup}
  await assert.rejects(writeScan(next,{...args,...restore}),/单个有效/)
  await assert.rejects(writeScan(next,{...restore,backup:'unknown'}),/单个有效/)
  assert.equal(digestFile(source),digestFile(file))
  await writeScan(next,restore)
  assert.equal(digestFile(source),raw)
  assert.equal(q.scan?.points,1)
})

test('Sources accepts arbitrary nested scans and images without category folders',async t=>{
  const {open,root}=setup(t),store=open()
  assert.ok(!existsSync(join(root,'Sources','PointClouds')))
  assert.ok(!existsSync(join(root,'Sources','Images')))
  store.index=async()=>{}
  const dir=join(root,'Sources','东区','一层')
  mkdirSync(dir,{recursive:true})
  const path=join(dir,'hall.xyz')
  writeFileSync(path,'1 2 3')
  await store.discoverFiles()
  const id=store.data.projects[0].id
  store.close()
  const next=open()
  assert.equal(next.source(next.project(id)),path)
  const floor=join(root,'Sources','一层')
  mkdirSync(floor)
  writeFileSync(join(floor,'hall.xyz'),'2 3 4')
  writeFileSync(join(floor,'photo.png'),'sample')
  next.index=async()=>{}
  await next.discoverFiles()
  assert.deepEqual(next.storage.project!.images(),['一层/photo.png'])
  assert.throws(()=>next.storage.project!.image('../photo.png'))
  next.close()
  const last=open()
  assert.equal(last.source(last.project(id)),path)
  assert.equal(last.source(last.project(id).references![0]),join(floor,'hall.xyz'))
})

test('index catalogue limits concurrency, isolates results and repairs a missing cached sample',async t=>{
  const {open,root}=setup(t),store=open()
  store.setIndexOptions(false,1)
  assert.throws(()=>store.setIndexOptions(true,5))
  const input=store.makeImport('ground.xyz')
  writeFileSync(input,'0 0 0\n1 2 3\n')
  await store.importScan(input,digestFile(input))
  const p=store.data.projects[0]
  const names=['Workspace/a.xyz','Models/a.xyz','Deliverables/a.xyz']
  for(const name of names)writeFileSync(join(root,name),'1 2 3\n4 5 6\n')
  assert.equal(store.catalog().items.length,3)
  assert.equal(store.indexing.size,0)
  assert.throws(()=>store.catalog(['.lapin/a.xyz']))
  store.setIndexOptions(true,2)
  const catalog=store.catalog()
  assert.equal(store.indexing.size,2)
  assert.equal(catalog.queued.length,2)
  const a=await store.viewOutput(p,names[0])
  for(let n=0;n<500&&store.indexing.size;n++)await new Promise(r=>setTimeout(r,40))
  assert.equal(store.indexing.size,0)
  assert.ok(store.catalog().items.every(s=>s.scan?.points===2))
  assert.equal(p.references?.length??0,0)
  store.setIndexOptions(false,1)
  store.close()
  const next=open(),q=next.project(p.id)
  assert.deepEqual(next.indexOptions,{automatic:false,parallel:1})
  const again=await next.viewOutput(q,names[0])
  assert.equal(again.previewId,a.previewId)
  writeFileSync(join(next.previewDir(q,again),'cloud.bin'),'bad')
  next.close()
  const last=open()
  assert.ok(!last.catalog().items.find(s=>s.output===names[0])?.scan)
  const restored=await last.viewOutput(last.project(q.id),names[0])
  assert.notEqual(restored.previewId,a.previewId)
  assert.equal(restored.scan?.points,2)
})
