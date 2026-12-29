import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { migrate, preflight } from '../server/projectMigration.ts'
import { ProjectDirectory } from '../server/projectDirectory.ts'
import { emptyData } from '../server/storage.ts'

const id='abcde12345abcde12345'
const sha=(s:string)=>createHash('sha256').update(s).digest('hex')
function fixture(t:TestContext){
  const root=realpathSync.native(mkdtempSync(join(tmpdir(),'lapin-migration-')))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const home=join(root,'old'),target=join(root,'教学楼')
  const base=join(home,'projects',id)
  const dir=join(base,'direct','old')
  mkdirSync(dir,{recursive:true})
  mkdirSync(join(base,'versions'))
  const source=join(home,'hall.xyz'),manifest=join(home,'workspace.json')
  const content='0 1 2\n',sourceHash=sha(content),hash=sha('delivery')
  writeFileSync(source,content)
  writeFileSync(join(dir,'draft.lapin'),'delivery')
  writeFileSync(join(dir,'working.lapin'),'edit')
  writeFileSync(join(dir,'session.log'),'private')
  writeFileSync(join(base,'versions','v2.lapin'),'delivery')
  const list={items:[{id,role:'primary',digest:sourceHash,bytes:content.length}]}
  const p={id,file:'hall.xyz',name:'大厅',bytes:content.length,available:false,
    versions:[{number:2,digest:hash,runId:'direct:old',directId:'old'}],
    direct:[{id:'old',hash,sourceHash,status:'ready',review:{version:2,hash},inputSnapshot:list}]}
  const r={id:randomUUID(),project:id,status:'review',session:'private',discussion:[{thread_id:'private',text:'检查洞口'}]}
  const data={...emptyData(),files:{[id]:source},hashes:{[id]:sourceHash},projects:[p],runs:[r],
    inputSets:{[id]:[list]},agents:[{apiKey:'private'}]}
  const save=()=>writeFileSync(manifest,JSON.stringify(data))
  save()
  return {root,home,target,manifest,source,base,dir,data,save}
}

test('offline inventory is read-only and publication preserves edits, lineage, sparse releases and portable history',async t=>{
  const {home,target,manifest,source,data,dir,base}=fixture(t)
  const child=join(base,'direct','child')
  mkdirSync(child)
  writeFileSync(join(child,'base.lapin'),'edit')
  writeFileSync(join(child,'draft.lapin'),'delivery')
  const p=data.projects[0]
  const revision={...p.direct[0],id:'child',review:undefined,
    revision:{id:'old',hash:sha('edit')},marks:[{origin:{draft:'old'}}]}
  writeFileSync(manifest,JSON.stringify({...data,projects:[{...p,direct:[...p.direct,revision]}]}))
  const before=readFileSync(manifest)
  const files=readdirSync(home,{recursive:true})
  const report=await preflight(home)
  assert.equal(report.ready,true)
  assert.equal(report.groups[0].modifiedCopies,1)
  assert.equal(report.groups[0].excluded,1)
  assert.deepEqual(report.groups[0].versions,[2])
  assert.ok(!JSON.stringify(report).includes('private'))
  assert.deepEqual(readdirSync(home,{recursive:true}),files)
  assert.ok(!existsSync(target))
  await migrate(home,target,[{id,name:'一层'}])
  const db=new ProjectDirectory(target)
  try {
    const copy=db.load(),p=copy.projects[0], [draft,revision]=p.direct!
    assert.equal(p.name,'一层')
    assert.ok(p.available)
    assert.notEqual(draft.id,'old')
    assert.equal(revision.revision?.id,draft.id)
    assert.equal(revision.marks?.[0].origin?.draft,draft.id)
    assert.equal(p.versions[0].runId,'direct:'+draft.id)
    assert.equal(p.versions[0].directId,draft.id)
    assert.deepEqual(copy.inputSets,data.inputSets)
    assert.ok(!JSON.stringify(copy).includes('private'))
    assert.ok(JSON.stringify(copy.runs).includes('检查洞口'))
    assert.deepEqual(readFileSync(copy.files[id]),readFileSync(source))
    const newDir=join(target,'.lapin','projects',id,'direct',draft.id)
    assert.equal(readFileSync(join(target,'Models',draft.modelFile!),'utf8'),'edit')
    assert.equal(readFileSync(join(target,'.lapin','versions','v2.lapin'),'utf8'),'delivery')
    assert.equal(copy.files[id],join(target,'Sources','PointClouds','hall.xyz'))
    assert.ok(!existsSync(join(newDir,'working.lapin')))
    assert.ok(!existsSync(join(newDir,'session.log')))
  }finally{db.close()}
  assert.deepEqual(readFileSync(manifest),before)
  assert.equal(readFileSync(join(dir,'working.lapin'),'utf8'),'edit')
  await assert.rejects(migrate(home,target,[{id}]),/不存在的新工程/)
})

test('unknown selections, broken references, active tasks and corrupted files prevent publication',async t=>{
  const {home,target,data,save,source,dir,base}=fixture(t)
  await assert.rejects(migrate(home,target,[]),/必须选择/)
  await assert.rejects(preflight(home,[{id:'a'.repeat(20)}]),/不存在/)
  await assert.rejects(preflight(home,[{id},{id}]),/重复/)
  data.runs[0].status='running'
  data.projects[0].versions[0].directId='absent'
  save()
  writeFileSync(source,'0 2 1\n')
  writeFileSync(join(dir,'draft.lapin'),'changed')
  rmSync(join(base,'versions','v2.lapin'))
  const report=await preflight(home)
  assert.equal(report.ready,false)
  const issues=report.groups[0].issues.join(' ')
  for(const issue of ['尚未结束','引用不存在','原摘要不符','draft.lapin 内容与记录不符','v2.lapin 缺失'])
    assert.ok(issues.includes(issue),issues)
  await assert.rejects(migrate(home,target,[{id}]),/预检/)
  assert.ok(!existsSync(target))
})

test('hard linked scans cannot be imported',async t=>{
  const {home,root,source}=fixture(t)
  linkSync(source,join(root,'linked.xyz'))
  assert.equal((await preflight(home)).ready,false)
})

test('identical scans stay independent and only selected groups enter the new directory',async t=>{
  const {home,target,data,source,manifest}=fixture(t)
  const second='b'.repeat(20)
  const p={...data.projects[0],id:second,versions:[],direct:[]}
  writeFileSync(manifest,JSON.stringify({...data,projects:[data.projects[0],p],
    hashes:{...data.hashes,[second]:sha('0 1 2\n')},files:{...data.files,[second]:source}}))
  const report=await preflight(home)
  assert.ok(report.ready)
  assert.match(report.groups[1].warnings.join(' '),/内容相同/)
  await migrate(home,target,[{id:second}])
  const db=new ProjectDirectory(target)
  try{
    const copy=db.load()
    assert.deepEqual(copy.projects.map(g=>g.id),[second])
    assert.equal(copy.runs.length,0)
    assert.deepEqual(Object.keys(copy.files),[second])
  }finally{db.close()}
})
