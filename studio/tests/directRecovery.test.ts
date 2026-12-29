import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { directContext, directCopy, DirectEvents, DirectService } from '../server/direct.ts'
import { localEngine } from '../server/directWorkspace.ts'
import { recoverDirect, recoveryBusy } from '../server/directRecovery.ts'
import { digestFile, Store } from '../server/store.ts'
import { Problem } from '../server/policy.ts'
import type { DirectDraft } from '../../ui/src/modules/scan/production/types.ts'

function temporary(t:TestContext,prefix:string) {
  const dir=mkdtempSync(join(tmpdir(),prefix))
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:5}))
  return dir
}

function legacy(t:TestContext) {
  const home=temporary(t,'recovery-test-'),base=temporary(t,'lapin-')
  const source=join(home,'scan.laz')
  writeFileSync(source,'synthetic')
  const store=new Store(home),p=store.addSource(source)
  const sourceHash=digestFile(source)
  const root=join(store.projectDir(p),'direct')
  const dir=join(root,'failed'),work=join(base,'work')
  for(const path of [work,join(base,'input'),dir,join(root,'parent')])mkdirSync(path,{recursive:true})
  const original=join(root,'parent','draft.lapin'),manual=join(root,'parent','working.lapin')
  writeFileSync(original,'project at submission')
  writeFileSync(manual,'later manual changes')
  const revision={id:'parent',selection:['door'],hash:digestFile(original),view:'3d' as const}
  const failed:DirectDraft={id:'failed',status:'failed',started:1,ended:2,revision,sourceHash,
    commands:5,usage:{input:1,output:1,cached:0},goal:'测试续改',context:'保留洞口',message:'failed'}
  const parent:DirectDraft={id:'parent',status:'ready',started:0,ended:1,sourceHash,hash:revision.hash,
    commands:0,imported:true,goal:'初稿'}
  p.direct=[failed,parent]
  const pointer=join(dir,'workspace.txt'),candidate=join(work,'draft.lapin')
  const baseline=join(dir,'base.lapin'),input=join(work,'base.lapin'),scan=join(base,'input','scan.laz')
  copyFileSync(source,scan)
  copyFileSync(original,baseline)
  copyFileSync(original,input)
  writeFileSync(pointer,base)
  store.persist()
  const request={id:failed.id,confirm:true}
  const run=()=>recoverDirect(store,p,request)
  return {store,p,failed,request,source,scan,root,dir,work,pointer,baseline,input,candidate,manual,run}
}

// Use a real native project. The fake scan only exercises digest checks.
function build(file:string) {
  const cfg=localEngine()
  assert.ok(cfg,'Build Studio before running native tests')
  const {engine:{host,modules,product},dotnet,env}=cfg
  const dir=dirname(file),job=join(dir,'create.json')
  const params={command:'architecture.addWall',args:{x1:0,y1:0,x2:4,y2:0,height:3}}
  writeFileSync(job,JSON.stringify({saveAs:file,steps:[{method:'doc.execute',params}]}))
  const out=execFileSync(dotnet,[host,'--product',product,'--modules-dir',modules,'--run',job],
    {timeout:60000,windowsHide:true,cwd:dir,encoding:'utf8',env:{...env,TEMP:dir,TMP:dir}})
  assert.ok(JSON.parse(out).ok)
}

test('legacy recovery reopens a separate native project and is idempotent across concurrent clicks and restart',async t=>{
  const {store,p,failed,request,manual,candidate,root,run}=legacy(t)
  build(candidate)
  const snapshot=structuredClone(failed),before=digestFile(manual)
  const first=run()
  assert.equal(recoveryBusy(store),true)
  const [id,again]=await Promise.all([first,run()])
  assert.equal(recoveryBusy(store),false)
  assert.equal(again,id)
  const d=p.direct![0]
  assert.equal(d.recoveredFrom,failed.id)
  assert.equal(d.status,'ready')
  assert.equal(d.context,failed.context)
  assert.equal(d.commands,0)
  assert.deepEqual(d.revision,failed.revision)
  assert.deepEqual(failed,snapshot)
  assert.equal(digestFile(join(root,id,'base.lapin')),d.revision?.hash)
  assert.equal(digestFile(directCopy(store,p,id)!),digestFile(candidate))
  assert.equal(directContext(store,p,id).parentChanged,true)
  assert.equal(digestFile(manual),before)
  assert.throws(()=>directCopy(store,p,failed.id))
  const reopened=new Store(store.dir),project=reopened.project(p.id)
  assert.equal(await recoverDirect(reopened,project,request),id)
  assert.equal(project.direct?.length,3)
  assert.deepEqual(project.versions,[])
  assert.ok(!JSON.stringify(reopened.publicState()).includes(store.dir))
})

test('reject cancellation, partial work, browser paths, missing or changed inputs and linked files',async t=>{
  const {store,p,failed,request,run,dir,source,scan,pointer,candidate,baseline,input,root}=legacy(t)
  await assert.rejects(recoverDirect(store,p,{...request,confirm:false}),/确认/)
  await assert.rejects(recoverDirect(store,p,{...request,path:candidate}),/编号/)
  failed.status='cancelled'
  await assert.rejects(run(),/失败委托/)
  failed.status='failed'
  const usage=failed.usage
  delete failed.usage
  await assert.rejects(run(),/完成记录/)
  failed.usage=usage
  await assert.rejects(run(),/候选工程/)
  linkSync(scan,candidate)
  await assert.rejects(run(),/候选工程/)
  rmSync(candidate)
  writeFileSync(candidate,'partial')
  for(const [file,text] of [[baseline,'冻结基线'],[input,'建模基线'],[scan,'点云副本']]){
    renameSync(file,file+'.old')
    writeFileSync(file,'changed')
    await assert.rejects(run(),new RegExp(text))
    renameSync(file+'.old',file)
  }
  renameSync(source,source+'.old')
  writeFileSync(source,'replacement')
  await assert.rejects(run(),/源文件|点云/)
  renameSync(source+'.old',source)
  writeFileSync(join(dir,'draft.lapin'),'different frozen file')
  await assert.rejects(run(),/留存工程/)
  writeFileSync(pointer,join(store.dir,'lapin-123456'))
  await assert.rejects(run(),/原执行目录/)
  assert.ok(existsSync(source))
  assert.equal(recoveryBusy(store),false)
  assert.deepEqual(readdirSync(root).sort(),['failed','parent'])
  assert.deepEqual(p.versions,[])
})

test('invalid native project fails the trusted reopen without a recovery record',async t=>{
  const {run,candidate,p,root}=legacy(t)
  writeFileSync(candidate,'not a model')
  await assert.rejects(run(),/重开|核验/)
  assert.deepEqual(p.direct?.map(d=>d.id),['failed','parent'])
  assert.deepEqual(readdirSync(root).sort(),['failed','parent'])
})

test('a complete turn with a nonzero exit freezes a recoverable candidate before any engine retry',async t=>{
  const {store,p,source,root}=legacy(t)
  const digest=digestFile(source)
  let calls=0
  const service=new DirectService({
    astraRuntime:()=>({digest,python:'',cli:'',dotnet:'',engine:{product:'',host:'',modules:''},env:{}}),
    async prepare(_,base,files){
      assert.equal(dirname(base),tmpdir())
      assert.match(basename(base),/^lapin-[a-z0-9]{6}$/i)
      t.after(()=>rmSync(base,{recursive:true,force:true,maxRetries:5}))
      const work=join(base,'work'),scan=join(base,'input','scan.laz')
      mkdirSync(work)
      mkdirSync(dirname(scan))
      copyFileSync(files[0].file,scan)
      return {work,scan,cliVersion:'test'}
    },
    async model(_,work,d){
      calls++
      build(join(work,'draft.lapin'))
      const events=new DirectEvents(d)
      events.accept('{"type":"error","message":"private"}')
      events.accept('{"type":"turn.completed","usage":{"input_tokens":15,"cached_input_tokens":0,"output_tokens":10}}')
      store.persist()
      const interrupted=new Store(store.dir)
      const project=interrupted.project(p.id)
      await assert.rejects(recoverDirect(interrupted,project,{id:d.id,confirm:true}),/候选文件/)
      throw new Problem(events.finish(1)!,409)
    },
    async reopen(){throw Error('must not auto-deliver')}
  })
  const {saveInputs}=await import('../server/scanInputs.ts')
  p.scan={points:12} as NonNullable<typeof p.scan>
  const set=await saveInputs(store,p,{name:'文件',selection:[{id:p.id,revision:0}]})
  const id=service.start(store,p,{confirm:true,goal:'建模',inputSet:set.id})
  const d=p.direct![0]
  while(!d.ended)await once(store,'changed')
  assert.equal(d.status,'failed')
  assert.match(d.message??'',/退出码为 1/)
  assert.deepEqual(d.completion,{completed:true,failed:false,streamErrors:1,exitCode:1})
  assert.doesNotMatch(JSON.stringify(d),/private/)
  const frozen=join(root,id,'draft.lapin')
  assert.equal(d.candidateHash,digestFile(frozen))
  rmSync(join(root,id,'workspace.txt'))
  const recover=()=>recoverDirect(store,p,{id,confirm:true})
  d.completion!.failed=true
  await assert.rejects(recover(),/候选文件/)
  d.completion!.failed=false
  renameSync(frozen,frozen+'.old')
  writeFileSync(frozen,'tampered')
  await assert.rejects(recover(),/候选工程/)
  renameSync(frozen+'.old',frozen)
  const restarted=new Store(store.dir),project=restarted.project(p.id)
  const recovered=await recoverDirect(restarted,project,{id,confirm:true})
  assert.equal(digestFile(directCopy(restarted,project,recovered)!),d.candidateHash)
  assert.equal(calls,1)
  assert.equal(d.status,'failed')
  assert.deepEqual(p.versions,[])
})
