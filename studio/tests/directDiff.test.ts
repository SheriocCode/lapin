import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { deployment } from '../editor/bridge.ts'
import { directCompare, directDiff } from '../server/directDiff.ts'
import { root } from '../server/native.ts'
import { Store, digestFile } from '../server/store.ts'
import type { DirectDraft } from '../../ui/src/modules/scan/production/types.ts'

function fixture(t:TestContext) {
  const home=mkdtempSync(join(tmpdir(),'lapin-diff-'))
  t.after(()=>rmSync(home,{recursive:true,force:true,maxRetries:4}))
  const source=join(home,'synthetic.laz')
  writeFileSync(source,'fixture')
  const store=new Store(home), p=store.addSource(source)
  const draft:DirectDraft={id:'candidate',started:1,ended:2,status:'ready',commands:1,goal:'测试修订'}
  p.direct=[draft]
  const dir=join(store.projectDir(p),'direct',draft.id)
  mkdirSync(dir,{recursive:true})
  const before=join(dir,'base.lapin'), after=join(dir,'draft.lapin')
  function bind() {
    draft.hash=digestFile(after)
    draft.revision={id:'parent',view:'3d',selection:[],hash:digestFile(before)}
  }
  return {before,after,draft,dir,bind,store,p,compare:()=>directDiff(store,p,draft.id)}
}

test('comparison refuses unbound, stale, altered and linked snapshots before opening the engine',async t=>{
  const {before,after,draft,dir,bind,compare}=fixture(t)
  writeFileSync(before,'baseline')
  writeFileSync(after,'candidate')
  await assert.rejects(compare,/没有可比对/)
  bind()
  draft.status='checking'
  await assert.rejects(compare,/没有可比对/)
  draft.status='ready'
  writeFileSync(before,'altered')
  await assert.rejects(compare,/已变化/)
  bind()
  writeFileSync(after,'altered')
  await assert.rejects(compare,/已变化/)
  bind()
  linkSync(after,join(dir,'working.lapin'))
  await assert.rejects(compare,/已变化/)
})

test('draft comparisons require two distinct ready deliveries bound to the same project even if the scan selection differs',async t=>{
  const {store,p,draft,dir,after}=fixture(t)
  writeFileSync(after,'delivery')
  draft.hash=digestFile(after)
  draft.sourceHash=digestFile(store.source(p))
  const other={...draft,id:'other'}
  const compare=()=>directCompare(store,p,draft.id,other.id)
  await assert.rejects(directCompare(store,p,draft.id,draft.id),/不同的稿件/)
  await assert.rejects(directCompare(store,p,after,draft.id),/本项目/)
  await assert.rejects(compare,/本项目/)
  p.direct!.push(other)
  other.status='failed'
  await assert.rejects(compare,/本项目/)
  other.status='ready'
  other.sourceHash=undefined
  await assert.rejects(compare,/本项目/)
  other.sourceHash=draft.hash
  const second=join(dir,'..',other.id)
  mkdirSync(second)
  writeFileSync(join(second,'draft.lapin'),'changed')
  await assert.rejects(compare,/已变化/)
  linkSync(after,join(dir,'working.lapin'))
  await assert.rejects(compare,/已变化/)
  assert.equal(existsSync(join(second,'working.lapin')),false)
})

test('native comparison finds a wall changed by an opening, without reading or creating a working copy',async t=>{
  const {before,after,dir,draft,bind,store,p,compare}=fixture(t)
  const deploymentInfo=deployment()
  assert.ok(deploymentInfo,'Build Studio before running native tests')
  const {host,product,modules}=deploymentInfo
  const sdk=join(root,'../tools/dotnet')
  const exe=join(sdk,process.platform==='win32'?'dotnet.exe':'dotnet')
  function create(saveAs:string,steps:object[],open?:string) {
    // Avoid the Windows console code page for non-ASCII view names.
    const job=join(dir,'job.json')
    writeFileSync(job,JSON.stringify({steps,open,saveAs}))
    const proc=spawnSync(existsSync(exe)?exe:'dotnet',[host,'--product',product,
      '--modules-dir',modules,'--run',job],{
      cwd:dir,encoding:'utf8',windowsHide:true,timeout:60000,
      env:{...process.env,TEMP:dir,TMP:dir,TMPDIR:dir,...(existsSync(exe)?{DOTNET_ROOT:sdk}:{})}
    })
    assert.equal(proc.status,0,proc.stderr)
    const result=JSON.parse(proc.stdout)
    assert.ok(result.ok)
    for (const step of result.steps) assert.equal(step.error,undefined)
    return result.steps.map((step:{result?:{id?:string}})=>step.result?.id)
  }
  const exec=(command:string,args:object)=>({method:'doc.execute',params:{command,args}})
  const wall=(x:number)=>exec('architecture.addWall',{x1:x,y1:0,x2:x,y2:6,height:3,join:false})
  const section=(name:string)=>exec('view.create',{kind:'section',name,start:[0,0],end:[8,0],depth:4})
  // The column crosses one wall. Its removal must expose real wall geometry.
  const [wallId,deleted,edited,oldView,renamed,cutWall,column]=create(before,[
    wall(0),wall(8),wall(12),section('原剖面'),section('剖面 A'),
    wall(16),exec('structure.addColumn',{x:16,y:3,height:3})])
  const [added,newView]=create(after,[wall(4),section('新剖面'),exec('element.delete',{ids:[oldView]}),
    exec('element.rename',{id:renamed,name:'剖面 B'}),exec('architecture.addWallOpening',{wallId,along:2,width:1,height:2}),
    exec('element.delete',{ids:[deleted,column]}),exec('architecture.updateWall',{id:edited,height:3.5})],before)
  bind()
  const result=await compare()
  assert.ok(result.added.some(item=>item.id===added && item.type==='IfcWall'))
  assert.ok(result.changed.some(item=>item.id===wallId && item.geometryOnly))
  assert.ok(result.changed.some(item=>item.id===edited && !item.geometryOnly))
  assert.ok(result.changed.some(item=>item.id===cutWall && item.geometryOnly))
  assert.deepEqual(result.removed.map(item=>item.id).sort(),[deleted,column].sort())
  assert.ok(result.relations.added>0)
  for(const [kind,count] of Object.entries(result.relations)){
    assert.equal(result.relationDetails.filter(row=>row.kind===kind).length,count)
  }
  const membership=result.relationDetails.find(row=>row.before?.type==='IfcRelContainedInSpatialStructure' &&
    row.before.related.some(item=>item.id===column))!
  assert.ok(membership)
  assert.equal(membership.kind,'changed')
  assert.ok(!membership.before!.related.some(item=>item.id===wallId))
  assert.ok(membership.after!.related.some(item=>item.id===added))
  assert.ok(membership.before!.related.some(item=>item.id===column&&item.type==='IfcColumn'))
  assert.ok(result.views.some(v=>v.id===renamed && v.change==='changed' && v.previousName==='剖面 A' && v.name==='剖面 B'))
  assert.ok(result.views.some(v=>v.id===newView && v.change==='added' && v.name==='新剖面'))
  assert.ok(result.views.some(v=>v.id===oldView && v.change==='removed' && v.name==='原剖面'))
  assert.equal(digestFile(before),draft.revision?.hash)
  assert.equal(digestFile(after),draft.hash)
  assert.equal(existsSync(join(dir,'working.lapin')),false)
  // Older workers omit the preview. A current worker must return every
  // affected original for this small fixture, not meshes from the new draft.
  if(result.preview!==undefined){
    assert.ok(result.preview)
    const ids=result.preview.map(mesh=>mesh.id)
    assert.ok(ids.includes(deleted)&&ids.includes(edited)&&ids.includes(wallId))
    assert.ok(ids.includes(cutWall)&&ids.includes(column))
    assert.ok(!ids.includes(added))
    const old=result.preview.find(mesh=>mesh.id===edited)!
    assert.ok(old.indices.length>0&&old.indices.every(i=>i>=0&&i*3<old.positions.length))
    const z=old.positions.filter((_,i)=>i%3===2)
    assert.equal(Math.max(...z)-Math.min(...z),3)
    const x=old.positions.filter((_,i)=>i%3===0)
    assert.ok(Math.min(...x)>11&&Math.max(...x)<13)
  }

  const parent=join(dir,'..','parent')
  mkdirSync(parent)
  copyFileSync(before,join(parent,'draft.lapin'))
  draft.sourceHash=digestFile(store.source(p))
  p.direct!.push({...draft,id:'parent',revision:undefined,hash:draft.revision?.hash})
  const inspect=()=>directDiff(store,p,draft.id,'source')
  await assert.rejects(inspect,/工作副本/)
  const saved=join(parent,'working.lapin')
  copyFileSync(before,saved)
  assert.deepEqual((await inspect()).views,[])
  copyFileSync(after,saved)
  const edits=await inspect()
  assert.deepEqual(edits.views,result.views)
  assert.ok(edits.preview==null)
  draft.checkpoint=true
  assert.deepEqual((await inspect()).views,[])
  assert.deepEqual((await compare()).views,result.views)

  // The saved working copy now matches the newer draft. Pair comparison
  // must still use both frozen deliveries, independent of the revision base.
  writeFileSync(before,'unrelated')
  assert.deepEqual(await directCompare(store,p,'parent',draft.id),result)
  const reverse=await directCompare(store,p,draft.id,'parent')
  assert.ok(reverse.added.some(row=>row.id===deleted))
  assert.ok(reverse.removed.some(row=>row.id===added))
  assert.equal(digestFile(saved),draft.hash)
  assert.equal(existsSync(join(dir,'working.lapin')),false)
})
