import assert from 'node:assert/strict'
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import type { DirectDraft } from '../../ui/src/modules/scan/production/types.ts'
import { directContext, directCopy } from '../server/direct.ts'
import { checkpointDirect, reviewBusy, reviewDirect, reviewState } from '../server/directReview.ts'
import { digestFile, Store } from '../server/store.ts'

// The native opener is exercised by the browser suite. Use distinct tiny byte
// streams to make the exact history, CAS and rollback behavior observable.
function setup(t:TestContext) {
  const dir=mkdtempSync(join(tmpdir(),'lapin-version-'))
  t.after(()=>rmSync(dir,{force:true,recursive:true,maxRetries:4}))
  const scan=join(dir,'source.laz')
  writeFileSync(scan,'scan')
  const store=new Store(dir), p=store.addSource(scan)
  const folder=(id:string)=>join(store.projectDir(p),'direct',id)
  function add(id:string,content=id,parent?:string) {
    const root=folder(id)
    mkdirSync(root,{recursive:true})
    const original=join(root,'draft.lapin')
    writeFileSync(original,content)
    const draft:DirectDraft={id,goal:'测试',commands:1,started:1,ended:2,status:'ready',elements:3,
      sourceHash:digestFile(scan),hash:digestFile(original)}
    if(parent){
      const base=join(root,'base.lapin')
      copyFileSync(join(folder(parent),'working.lapin'),base)
      draft.revision={id:parent,hash:digestFile(base),selection:[],view:'3d'}
    }
    ;(p.direct??=[]).unshift(draft)
    const working=directCopy(store,p,id)!
    store.persist()
    return {draft,original,working}
  }
  function request(id:string) {
    return {id,confirm:true,base:p.versions.length,decision:'accept',note:'人工核对完成',hash:digestFile(join(folder(id),'working.lapin'))}
  }
  const verify=async(file:string)=>{assert.ok(file.endsWith('working.lapin'))}
  const checks={verify,checkNative:async()=>5}
  return {store,p,add,folder,scan,request,checks,verify}
}

test('decisions require explicit confirmation, a matching active document and a bound draft',async t=>{
  const {store,p,add,request,verify}=setup(t)
  const {draft,working}=add('a')
  const input=request('a')
  for(const invalid of [{confirm:false},{note:' '},{decision:'publish'},{hash:'stale'},{base:1}])
    await assert.rejects(reviewDirect(store,p,{...input,...invalid},verify))
  await assert.rejects(reviewDirect(store,p,input),/打开/)
  await assert.rejects(reviewDirect(store,p,input,async()=>{writeFileSync(working,'later edit')}),/已变化/)
  assert.equal(draft.review,undefined)
  assert.equal(p.versions.length,0)
  assert.equal(reviewBusy(store),false)
  assert.equal(existsSync(store.versionFile(p,1)),false)
})

test('review appends once and reopens a verified formal version independent of later local saves',async t=>{
  const {store,p,add,request,verify}=setup(t)
  const a=add('a')
  const b=add('b','revised','a')
  const data=request('b')
  assert.deepEqual(reviewState(store,p,'b'),{base:0})
  const approved=await reviewDirect(store,p,data,verify)
  assert.equal(approved.version,1)
  assert.equal(approved.decision,'accepted')
  await assert.rejects(reviewDirect(store,p,data,verify))
  writeFileSync(b.working,'uncommitted')
  const restarted=new Store(store.dir), project=restarted.project(p.id)
  assert.equal(project.versions.length,1)
  assert.equal(project.versions[0].directId,'b')
  assert.deepEqual(project.direct![0].review,approved)
  assert.equal(readFileSync(restarted.publishedFile(project,1),'utf8'),'revised')
  assert.throws(()=>restarted.publishedFile(project,2),/未发布/)
  assert.equal(digestFile(a.working),a.draft.hash)
  assert.equal(digestFile(b.original),b.draft.hash)
  writeFileSync(store.versionFile(p,1),'tampered')
  assert.throws(()=>store.publishedFile(p,1),/不一致/)
})

test('a changed grandparent blocks acceptance, but a rejection keeps the work and its rationale',async t=>{
  const {store,p,add,request,verify}=setup(t)
  const a=add('a')
  add('b','second','a')
  const c=add('c','third','b')
  writeFileSync(a.working,'manual')
  assert.equal(reviewState(store,p,'c').ancestorId,'a')
  await assert.rejects(reviewDirect(store,p,request('c'),verify),/来源/)
  const result=await reviewDirect(store,p,{...request('c'),decision:'reject',note:'保留手动调整'},verify)
  assert.equal(result.decision,'rejected')
  assert.equal(new Store(store.dir).project(p.id).direct![0].review?.note,'保留手动调整')
  assert.equal(readFileSync(a.working,'utf8'),'manual')
  assert.equal(digestFile(c.working),c.draft.hash)
  assert.equal(p.versions.length,0)
  await assert.rejects(reviewDirect(store,p,request('c'),verify))
})

test('a stale sibling cannot replace the current head, an export of that head can be continued',async t=>{
  const {store,p,add,request,verify}=setup(t)
  add('root')
  add('left','accepted','root')
  add('right','old','root')
  const stale=request('right')
  await reviewDirect(store,p,request('left'),verify)
  await assert.rejects(reviewDirect(store,p,stale,verify),/已更新/)
  await assert.rejects(reviewDirect(store,p,request('right'),verify),/最新版/)
  assert.equal(reviewState(store,p,'right').ancestorId,'left')
  add('reimport','accepted')
  add('next','new','reimport')
  await reviewDirect(store,p,request('next'),verify)
  assert.equal(readFileSync(store.publishedFile(p,1),'utf8'),'accepted')
  assert.equal(readFileSync(store.publishedFile(p,2),'utf8'),'new')
})

test('an accepted parent can be edited and checkpointed with separate delivery and comparison snapshots',async t=>{
  const {store,p,add,request,folder,checks,verify}=setup(t)
  const a=add('parent')
  a.draft.context='保留门洞'
  await reviewDirect(store,p,request('parent'),verify)
  await assert.rejects(checkpointDirect(store,p,request('parent'),checks),/没有/)
  writeFileSync(a.working,'new edits')
  const input=request('parent')
  const id=await checkpointDirect(store,p,input,checks)
  const child=p.direct![0]
  assert.equal(child.id,id)
  assert.equal(child.checkpoint,true)
  assert.equal(child.context,a.draft.context)
  assert.equal(child.elements,5)
  assert.equal(child.hash,input.hash)
  assert.equal(child.revision?.hash,a.draft.hash)
  assert.equal(digestFile(join(folder(id),'base.lapin')),a.draft.hash)
  directCopy(store,p,id)
  assert.equal(directContext(store,p,id).parentChanged,false)
  assert.deepEqual(reviewState(store,p,id),{base:1})
  writeFileSync(a.working,'other edits')
  assert.equal(reviewState(store,p,id).ancestorId,'parent')
  await assert.rejects(reviewDirect(store,p,request(id),verify),/来源/)
  writeFileSync(a.working,'new edits')
  await reviewDirect(store,p,request(id),verify)
  assert.equal(readFileSync(store.publishedFile(p,2),'utf8'),'new edits')
  assert.equal(digestFile(a.original),a.draft.hash)
})

test('an invalid or superseded checkpoint never produces a new review record',async t=>{
  const {store,p,add,request,checks}=setup(t)
  const a=add('parent')
  writeFileSync(a.working,'new edits')
  const input=request('parent')
  await assert.rejects(checkpointDirect(store,p,input,{...checks,checkNative:async()=>{throw Error('invalid')}}))
  const action=checkpointDirect(store,p,input,{...checks,checkNative:async()=>{
    writeFileSync(a.working,'edited during reopen')
    return 1
  }})
  assert.ok(reviewBusy(store))
  await assert.rejects(checkpointDirect(store,p,input,checks),/正在核验/)
  await assert.rejects(action,/变化/)
  assert.equal(reviewBusy(store),false)
  assert.equal(p.direct?.length,1)
  assert.equal(readFileSync(a.working,'utf8'),'edited during reopen')
})

test('tampered bases, linked copies and conflicting version files fail closed',async t=>{
  const {store,p,add,request,folder,verify}=setup(t)
  const a=add('a')
  const b=add('b','child','a')
  const data=request('b'), base=join(folder('b'),'base.lapin')
  writeFileSync(base,'stale')
  await assert.rejects(reviewDirect(store,p,data,verify),/基线/)
  copyFileSync(a.original,base)
  const output=store.versionFile(p,1)
  mkdirSync(join(store.projectDir(p),'versions'))
  writeFileSync(output,'keep this')
  await assert.rejects(reviewDirect(store,p,data,verify))
  assert.equal(readFileSync(output,'utf8'),'keep this')
  rmSync(output)
  linkSync(b.original,output)
  await assert.rejects(reviewDirect(store,p,data,verify))
  assert.equal(p.versions.length,0)
  assert.equal(b.draft.review,undefined)
})

test('manifest failures roll back the decision, leaving only a byte-identical retry possible',async t=>{
  const {store,p,add,request,verify}=setup(t)
  const a=add('a')
  const input=request('a')
  store.persist=()=>{throw Error('failed write')}
  await assert.rejects(reviewDirect(store,p,input,verify),/failed write/)
  assert.equal(a.draft.review,undefined)
  assert.equal(p.versions.length,0)
  assert.throws(()=>store.publishedFile(p,1))
  const reopened=new Store(store.dir)
  await reviewDirect(reopened,reopened.project(p.id),input,verify)
  assert.equal(digestFile(reopened.publishedFile(reopened.project(p.id),1)),input.hash)
})

test('a rejected delivery cannot be passed through unchanged as its own revision',async t=>{
  const {store,p,add,request,verify}=setup(t)
  add('before','draft')
  await reviewDirect(store,p,{...request('before'),decision:'reject'},verify)
  add('unchanged','draft','before')
  await assert.rejects(reviewDirect(store,p,request('unchanged'),verify),/退回/)
  add('corrected','updated','before')
  await reviewDirect(store,p,request('corrected'),verify)
  assert.equal(readFileSync(store.publishedFile(p,1),'utf8'),'updated')
})

test('an original workflow version remains downloadable after a native revision',async t=>{
  const {store,p,add,request,verify}=setup(t)
  const v1=store.versionFile(p,1)
  mkdirSync(join(store.projectDir(p),'versions'),{recursive:true})
  writeFileSync(v1,'legacy')
  const legacy={number:1,runId:'workflow',digest:digestFile(v1),time:1,count:4}
  p.versions.push(legacy)
  add('source','legacy')
  add('child','native','source')
  await reviewDirect(store,p,request('child'),verify)
  const restarted=new Store(store.dir), project=restarted.project(p.id)
  assert.deepEqual(project.versions[0],legacy)
  assert.equal(readFileSync(restarted.publishedFile(project,1),'utf8'),'legacy')
  assert.equal(readFileSync(restarted.publishedFile(project,2),'utf8'),'native')
  assert.equal(project.versions[1].directId,'child')
})

test('a changed scan and a cyclic ancestry cannot be promoted',async t=>{
  const {store,p,add,request,verify,scan}=setup(t)
  const a=add('a')
  const b=add('b','new','a')
  b.draft.revision!.id=b.draft.id
  await assert.rejects(reviewDirect(store,p,request('b'),verify),/循环/)
  b.draft.revision!.id=a.draft.id
  writeFileSync(scan,'different scan')
  await assert.rejects(reviewDirect(store,p,request('b'),verify),/源文件/)
  assert.equal(p.versions.length,0)
})
