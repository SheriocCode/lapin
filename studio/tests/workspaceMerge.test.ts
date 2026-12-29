import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { Store, digestFile } from '../server/store.ts'
import { indexKey, readIndex } from '../server/scanTiles.ts'
import { saveInputs, draftInputs } from '../server/scanInputs.ts'
import { mergeWorkspaces } from '../server/workspaceMerge.ts'
import type { Scan, Run } from '../../ui/src/modules/scan/production/types.ts'

async function fixture(t:TestContext) {
  const root=realpathSync.native(mkdtempSync(join(tmpdir(),'lapin-merge-')))
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:4}))
  const [daily,from,lists]=['daily','native','lists'].map(name=>new Store(join(root,name)))
  daily.data.runs=[{id:'historic',status:'failed'} as Run]
  daily.persist()
  async function add(w:Store){
    w.index=async()=>{}
    const a=join(w.dir,'a.xyz'), b=join(w.dir,'b.xyz')
    writeFileSync(a,'1 2 3')
    writeFileSync(b,'4 5 6')
    const p=w.addSource(a,'project',digestFile(a))
    await w.importScan(b,digestFile(b),p)
    for(const s of [p,...p.references!]){
      s.scan={points:1,samples:1} as Scan
      s.revision=w===lists?4:1
      if (s!==p) s.previewId='abcde12345abcde12345'
      const dir=w.previewDir(p,s)
      mkdirSync(dir,{recursive:true})
      writeFileSync(join(dir,'cloud.bin'),Buffer.alloc(16))
      const key=indexKey(w.source(s)), cache=join(w.dir,'cache',key)
      mkdirSync(cache,{recursive:true})
      writeFileSync(join(cache,'points.bin'),Buffer.alloc(18))
      writeFileSync(join(cache,'meta.json'),JSON.stringify({version:1,sourceKey:key,sourceLength:s.bytes,points:1,
        min:[0,0,0],size:1,step:[1,1,1],nodes:[['r',0,1]]}))
    }
    w.persist()
    return p
  }
  const p=await add(from), other=await add(lists)
  const folder=join(from.projectDir(p),'direct','draft')
  mkdirSync(folder,{recursive:true})
  for(const name of ['draft.lapin','working.lapin','query.json'])writeFileSync(join(folder,name),name)
  const hash=digestFile(join(folder,'draft.lapin'))
  p.direct=[{id:'draft',status:'ready',goal:'test',started:1,commands:0,sourceHash:digestFile(from.source(p)),hash}]
  p.versions=[{number:1,directId:'draft',runId:'direct:draft',time:1,count:1,digest:hash}]
  mkdirSync(join(from.projectDir(p),'versions'))
  writeFileSync(from.versionFile(p,1),'draft.lapin')
  from.persist()
  const set=await saveInputs(lists,other,{name:'both',selection:[other,...other.references!].map(s=>({id:s.id,revision:s.revision}))})
  const merge=()=>mergeWorkspaces(daily.dir,from.dir,lists.dir)
  return {daily,from,lists,p,other,set,merge}
}

test('offline import remaps verified inputs, preserves tasks and files, and is repeatable',async t=>{
  const {daily,from,p,set,merge}=await fixture(t)
  const original=readFileSync(daily.path)
  assert.deepEqual(await merge(),{changed:true,projects:1,runs:1,drafts:1,versions:1,lists:1})
  const w=new Store(daily.dir), q=w.project(p.id)
  for(const s of [q,...q.references!])assert.equal(readFileSync(join(w.previewDir(q,s),'cloud.bin')).length,16)
  assert.equal(w.run('historic').status,'failed')
  assert.equal(digestFile(w.publishedFile(q,1)),p.versions[0].digest)
  const folder=join(w.projectDir(q),'direct','draft')
  assert.deepEqual(readdirSync(folder).sort(),['draft.lapin','working.lapin'])
  assert.equal(readFileSync(join(folder,'working.lapin'),'utf8'),'working.lapin')
  const saved=w.data.inputSets![q.id][0]
  assert.deepEqual(saved.items.map(i=>i.id),[p.id,p.references![0].id])
  assert.ok(saved.items.every(i=>i.revision===1))
  assert.equal(draftInputs(w,q,set.id).inputSnapshot.items.length,saved.items.length)
  assert.notEqual(w.source(q),from.source(p))
  assert.equal(readIndex(indexKey(w.source(q)),q.bytes,1,join(w.dir,'cache')).entries.size,1)
  const before=readFileSync(w.path)
  assert.equal((await merge()).changed,false)
  assert.deepEqual(readFileSync(w.path),before)
  const backups=readdirSync(w.dir).filter(n=>n.endsWith('.bak'))
  assert.equal(backups.length,1)
  assert.deepEqual(readFileSync(join(w.dir,backups[0])),original)
})

test('a stale list or conflicting staged working copy cannot replace the daily manifest',async t=>{
  const {daily,lists,p,set,merge}=await fixture(t)
  const before=readFileSync(daily.path)
  set.items[0].revision++
  lists.persist()
  await assert.rejects(merge(),/过期/)
  assert.deepEqual(readFileSync(daily.path),before)
  set.items[0].revision--
  lists.persist()
  const file=join(daily.projectDir(p),'direct','draft','working.lapin')
  writeFileSync(file,'local edit')
  await assert.rejects(merge(),/冲突/)
  assert.deepEqual(readFileSync(daily.path),before)
  assert.equal(readFileSync(file,'utf8'),'local edit')
})

test('a project with the same name and bytes cannot swap the primary and reference',async t=>{
  const {daily,lists,set,merge}=await fixture(t)
  const before=digestFile(daily.path)
  set.items[1].role='primary'
  lists.persist()
  await assert.rejects(merge(),/过期/)
  assert.equal(digestFile(daily.path),before)
})

test('an existing project keeps its local task and project name when receiving native history',async t=>{
  const {daily,from,p,merge}=await fixture(t)
  const project=structuredClone(p)
  delete project.direct
  project.versions=[]
  project.name='kept'
  daily.data.projects.push(project)
  daily.data.files=from.data.files
  daily.data.fingerprints=from.data.fingerprints
  daily.data.runs[0].project=p.id
  daily.persist()
  await merge()
  const w=new Store(daily.dir)
  assert.equal(w.project(p.id).name,'kept')
  assert.equal(w.project(p.id).direct?.length,1)
  assert.equal(w.run('historic').project,p.id)
  assert.equal(w.data.projects.length,1)
})

test('matching project IDs do not override different bytes or a numbered release',async t=>{
  const {daily,from,p,merge}=await fixture(t)
  await merge()
  const w=new Store(daily.dir), q=w.project(p.id)
  const hash=digestFile(w.path)
  writeFileSync(from.versionFile(p,1),'broken')
  await assert.rejects(merge(),/正式文件/)
  writeFileSync(w.source(q),'9 9 9')
  await assert.rejects(merge(),/变化|不一致/)
  assert.equal(digestFile(w.path),hash)
})
