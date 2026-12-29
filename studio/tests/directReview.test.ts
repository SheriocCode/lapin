import assert from 'node:assert/strict'
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import type { DirectDraft } from '../../ui/src/modules/scan/production/types.ts'
import { directContext, directCopy } from '../server/direct.ts'
import { checkpointDirect, markField, reviewBusy, reviewDirect, reviewState, reviewStation } from '../server/directReview.ts'
import { draftInputs, saveInputs, verifyDraftInputs } from '../server/scanInputs.ts'
import { digestFile, fingerprint, Store } from '../server/store.ts'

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

test('model commits prohibit cyclic ancestry and are independent of scan edits',async t=>{
  const {store,p,add,request,verify,scan}=setup(t)
  const a=add('a')
  const b=add('b','new','a')
  b.draft.revision!.id=b.draft.id
  await assert.rejects(reviewDirect(store,p,request('b'),verify),/循环/)
  b.draft.revision!.id=a.draft.id
  writeFileSync(scan,'different scan')
  await reviewDirect(store,p,request('b'),verify)
  assert.equal(p.versions.length,1)
})

async function multi(t:TestContext) {
  const ctx=setup(t)
  const {p,store,add}=ctx
  store.index=async()=>{}
  const path=join(store.dir,'hall.laz')
  writeFileSync(path,'123456')
  await store.importScan(path,digestFile(path),p)
  const ref=p.references![0]
  for(const s of [p,ref])s.scan={points:2} as NonNullable<typeof s.scan>
  const selection=[p,ref].map(s=>({id:s.id,revision:0}))
  const set=await saveInputs(store,p,{name:'两份扫描',selection})
  const {draft,working}=add('multi')
  Object.assign(draft,draftInputs(store,p,set.id))
  store.persist()
  return {...ctx,ref,path,draft,set,working}
}

test('checkpoints snapshot pending field notes independently and allow a guarded catch-up',async t=>{
  const {store,p,add,request,checks,verify}=setup(t)
  const {draft,working}=add('source')
  const input=(id:string)=>({...request(id),project:p.id,selection:['wall'],point:[1,2,3],
    view:{azimuth:1,pitch:-.3,distance:9,zoom:1,fov:.8,ortho:true,twoPoint:false,target:[0,1,2]}})
  const open=await markField(store,p,input(draft.id),verify)
  const done=await markField(store,p,input(draft.id),verify)
  const closed=await markField(store,p,{...input(draft.id),mark:done.id,revision:done.revision,resolved:true},verify)
  const other=add('sibling','sibling',draft.id)
  const inherit={...input(other.draft.id),inherit:open.revision+'/'+closed.revision}
  await assert.rejects(markField(store,p,{...inherit,inherit:'old'},verify),/已变化/)
  await markField(store,p,inherit,verify)
  await assert.rejects(markField(store,p,inherit,verify),/已变化/)
  writeFileSync(working,'manual')
  await checkpointDirect(store,p,request(draft.id),checks)
  const child=p.direct![0]
  assert.equal(child.marks?.length,1)
  const copy=child.marks![0]
  assert.deepEqual(copy.origin,{draft:draft.id,mark:open.id})
  assert.notEqual(copy.revision,open.revision)
  assert.deepEqual(copy.view,open.view)
  directCopy(store,p,child.id)
  await assert.rejects(reviewDirect(store,p,request(child.id),verify),/意见/)
  await markField(store,p,{...input(child.id),mark:copy.id,revision:copy.revision,resolved:true},verify)
  assert.equal(open.resolved,false)
  assert.equal(other.draft.marks![0].resolved,false)
  assert.equal(new Store(store.dir).project(p.id).direct![0].marks![0].resolved,true)
})

test('3D comments retain their scene per draft and invalidate a pending promotion',async t=>{
  const {store,p,ref,draft,request,verify,working}=await multi(t)
  draft.survey={input:'density',cellM:.1,stations:[{source:ref.id,note:'test'}]}
  const data={...request(draft.id),project:p.id,source:ref.id,note:'check corner',selection:['w1'],point:[1,2,3],
    cut:{min:[0,0,0],max:[2,3,4],rot:.1,hidden:true},
    view:{azimuth:1,pitch:-.3,distance:9,zoom:1,fov:.8,ortho:true,twoPoint:false,target:[0,1,2]}}
  for(const patch of [{source:'other'},{note:' '},{point:[1,null,3]},{view:{...data.view,distance:-1}},{cut:{...data.cut,max:[-1,0,3]}}])
    await assert.rejects(markField(store,p,{...data,...patch},verify))
  const first=await markField(store,p,data,verify)
  const second=await markField(store,p,{...data,note:'opening'},verify)
  assert.deepEqual(new Store(store.dir).project(p.id).direct![0].marks,[first,second])
  const confirm={...request(draft.id),marks:first.revision+'/'+second.revision}
  const resolve={...data,mark:first.id,revision:first.revision,resolved:true}
  const updated=await markField(store,p,resolve,verify)
  assert.equal(updated.resolved,true)
  await assert.rejects(markField(store,p,resolve,verify),/意见已变化/)
  await assert.rejects(reviewDirect(store,p,confirm,verify),/现场意见已变化/)
  assert.equal(digestFile(working),draft.hash)
  assert.equal(p.versions.length,0)
  await reviewDirect(store,p,{...confirm,marks:updated.revision+'/'+second.revision},verify)
  await assert.rejects(markField(store,p,data,verify),/待审稿/)
})

test('a replacement scan of the same size cannot support a station decision',async t=>{
  const {store,p,ref,path,draft,request,verify}=await multi(t)
  draft.survey={input:'density',cellM:.1,stations:[{source:ref.id,note:'test'}]}
  writeFileSync(path,'654321')
  store.data.fingerprints![ref.id]=fingerprint(store.data.files[ref.id])
  await assert.rejects(reviewStation(store,p,{...request(draft.id),project:p.id,state:'checked',
    source:ref.id,revision:null,note:''},verify),/不一致/)
  assert.equal(draft.stationReview,undefined)
})

test('registration survives reindex and grouping only while the registered content matches',async t=>{
  const {store,p,ref,draft,request,verify}=await multi(t)
  ref.scan!.samples=2
  const transform=[1,0,0,1,0,1,0,0,0,0,1,0]
  draft.survey={input:'density',cellM:.1,stations:[{source:ref.id,note:'upper',transform}]}
  const {draftPlacements,sampleFrame}=await import('../../ui/src/modules/scan/production/surveyPlacement.ts')
  const view=()=>store.publicState().projects.find(s=>s.id===p.id)!
  const snapshot=JSON.stringify(draft.inputSnapshot)
  store.editScan(p,{action:'edit',source:ref.id,revision:0,label:'hall',group:'upper'})
  ref.revision!++
  assert.deepEqual(draftPlacements(view(),draft.id)?.get(ref.id),transform)
  assert.equal(sampleFrame(p,store.surveyView(p,draft),ref.id)?.revision,0)
  assert.equal(JSON.stringify(draft.inputSnapshot),snapshot)
  const data={...request(draft.id),project:p.id,state:'checked',source:ref.id,revision:null,note:''}
  const saved=await reviewStation(store,p,data,verify)
  store.data.hashes![ref.id]='0'.repeat(64)
  assert.equal(draftPlacements(view(),draft.id)?.has(ref.id),false)
  await assert.rejects(reviewStation(store,p,{...data,revision:saved.revision},verify),/来源已变化/)
})

test('station notes stay with this delivery, reject stale writes and never publish the model',async t=>{
  const {store,p,ref,draft,request,verify,working}=await multi(t)
  draft.survey={input:'density',cellM:.1,stations:[{source:ref.id,note:'test'}]}
  const data={...request(draft.id),project:p.id,state:'issue',source:ref.id,revision:null,note:'check landing'}
  for(const patch of [{source:p.id},{state:'accepted'},{project:'other'},{note:''},{hash:'invalid'}])
    await assert.rejects(reviewStation(store,p,{...data,...patch},verify))
  const saved=await reviewStation(store,p,data,verify)
  assert.equal(saved.state,'issue')
  assert.deepEqual(new Store(store.dir).project(p.id).direct![0].stationReview,[saved])
  assert.equal(p.versions.length,0)
  assert.equal(draft.review,undefined)
  assert.equal(digestFile(working),draft.hash)
  await assert.rejects(reviewStation(store,p,data,verify),/已有新记录/)
  await assert.rejects(reviewDirect(store,p,request(draft.id),verify),/逐站记录/)
  const checked={...data,revision:saved.revision,state:'checked'}
  const persist=store.persist
  store.persist=()=>{throw Error('disk full')}
  await assert.rejects(reviewStation(store,p,checked,verify),/disk full/)
  store.persist=persist
  assert.deepEqual(draft.stationReview,[saved])
  const final=await reviewStation(store,p,checked,verify)
  await reviewDirect(store,p,{...request(draft.id),observations:final.revision},verify)
  await assert.rejects(reviewStation(store,p,{...checked,revision:final.revision},verify),/稿件已变化/)
})

test('the model and its file references survive subsequent scan edits',async t=>{
  const {store,p,ref,path,draft,set,request,verify,working,checks}=await multi(t)
  const frozen=JSON.stringify(draft.inputSnapshot)
  set.name='renamed'
  store.editScan(p,{action:'edit',source:ref.id,revision:0,label:'新名称',group:'二层'})
  await assert.rejects(verifyDraftInputs(store,p,draft,new AbortController().signal,true),/已变化/)
  await verifyDraftInputs(store,p,draft,new AbortController().signal)
  assert.equal(JSON.stringify(draft.inputSnapshot),frozen)
  writeFileSync(path,'654321')
  store.data.fingerprints![ref.id]=fingerprint(store.data.files[ref.id])
  await assert.rejects(verifyDraftInputs(store,p,draft,new AbortController().signal),/不一致/)
  await reviewDirect(store,p,request(draft.id),verify)
  writeFileSync(working,'manual')
  await checkpointDirect(store,p,request(draft.id),checks)
  assert.equal(p.direct!.length,2)
  assert.equal(p.versions.length,1)
  assert.equal(JSON.stringify(new Store(store.dir).project(p.id).direct![0].inputSnapshot),frozen)
})

test('detaching a scan does not invalidate the working model',async t=>{
  const {store,p,ref,draft,request}=await multi(t)
  await reviewDirect(store,p,request(draft.id),async()=>{
    store.editScan(p,{action:'detach',source:ref.id,revision:0})
  })
  assert.equal(p.versions.length,1)
  assert.equal(draft.review?.decision,'accepted')
  assert.equal(draft.inputSnapshot!.items.length,2)
})

test('a reference-only list cannot add an unselected primary to an attachment',async t=>{
  const {store,p,ref}=await multi(t)
  const refOnly=await saveInputs(store,p,{name:'ref',selection:[{id:ref.id,revision:0}]})
  assert.deepEqual(draftInputs(store,p,refOnly.id).inputSnapshot.items.map(i=>i.id),[ref.id])
  assert.throws(()=>draftInputs(store,p,'elsewhere'),/没有这份/)
})

test('scan marks bind a rendered sample to one frozen source and never accept a mixed selection',async t=>{
  const {store,p,ref,path,draft,request,verify}=await multi(t)
  ref.scan!.samples=2
  const transform=[1,0,0,1,0,1,0,0,0,0,1,0]
  draft.survey={input:'density',cellM:.1,stations:[{source:ref.id,note:'source',transform}]}
  const sample={revision:0,digest:digestFile(path),transform}
  const data={...request(draft.id),project:p.id,source:ref.id,sample,note:'missing',selection:[],point:[1,2,3],
    view:{azimuth:1,pitch:-.3,distance:9,zoom:1,fov:.8,ortho:true,twoPoint:false,target:[0,1,2]}}
  for(const patch of [{source:'other'},{selection:['wall']},{sample:{...sample,revision:2}},
    {sample:{...sample,transform:[]}},{sample:{...sample,digest:'bad'}}])
    await assert.rejects(markField(store,p,{...data,...patch},verify),/扫描来源/)
  const mark=await markField(store,p,data,verify)
  assert.deepEqual(new Store(store.dir).project(p.id).direct![0].marks,[mark])
  writeFileSync(path,'654321')
  store.data.fingerprints![ref.id]=fingerprint(store.data.files[ref.id])
  await assert.rejects(markField(store,p,data,verify),/不一致/)
  assert.equal(draft.marks!.length,1)
})

test('primary point remains on its own source after a manual checkpoint and restart',async t=>{
  const {store,p,add,request,verify,checks}=setup(t)
  p.scan={points:1,samples:1} as NonNullable<typeof p.scan>
  const {draft,working}=add('first')
  const sample={revision:p.revision??0,digest:draft.sourceHash}
  const mark=await markField(store,p,{...request(draft.id),project:p.id,source:p.id,sample,note:'missing',
    selection:[],point:[1,2,3],view:{azimuth:1,pitch:-.3,distance:9,zoom:1,fov:.8,ortho:true,twoPoint:false,target:[0,1,2]}},verify)
  writeFileSync(working,'manual')
  await checkpointDirect(store,p,request(draft.id),checks)
  const copy=new Store(store.dir).project(p.id).direct![0].marks![0]
  assert.deepEqual(copy.origin,{draft:draft.id,mark:mark.id})
  assert.deepEqual(copy.selection,[])
  assert.deepEqual(copy.sample,sample)
  assert.deepEqual(copy.point,mark.point)
  assert.equal(copy.source,p.id)
})

test('manual commits publish the full saved changes once, without a pending checkpoint',async t=>{
  const {store,p,add,request,checks,verify}=setup(t)
  const a=add('first')
  await reviewDirect(store,p,request('first'),verify)
  writeFileSync(a.working,'edit one')
  const stale={...request('first'),commit:true}
  writeFileSync(a.working,'edits one and two')
  await assert.rejects(checkpointDirect(store,p,stale,checks),/工作副本已变化/)
  const input={...request('first'),commit:true}
  await assert.rejects(checkpointDirect(store,p,{...input,base:0},checks),/版本/)
  assert.equal(p.direct!.length,1)
  const id=await checkpointDirect(store,p,input,checks)
  assert.equal(p.direct!.length,2)
  assert.equal(p.direct![0].review?.version,2)
  assert.equal(p.versions[1].directId,id)
  assert.equal(readFileSync(store.publishedFile(p,2),'utf8'),'edits one and two')
  assert.equal(readFileSync(store.publishedFile(p,1),'utf8'),'first')
  await assert.rejects(checkpointDirect(store,p,input,checks),/版本/)
  assert.equal(new Store(store.dir).project(p.id).versions.length,2)
})

test('a failed manual commit leaves the saved work and no extra version',async t=>{
  const {store,p,add,request,checks,verify}=setup(t)
  const a=add('original')
  await reviewDirect(store,p,request('original'),verify)
  writeFileSync(a.working,'manual')
  t.mock.method(store,'persist',()=>{throw Error('disk full')})
  await assert.rejects(checkpointDirect(store,p,{...request('original'),commit:true},checks))
  assert.equal(p.direct!.length,1)
  assert.equal(p.versions.length,1)
  assert.equal(existsSync(store.versionFile(p,2)),false)
  assert.equal(readFileSync(a.working,'utf8'),'manual')
})
