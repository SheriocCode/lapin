import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { directArgs, directContext, directCopy, DirectEvents, directPrompt, DirectService, revisionInput, snapshotRevision } from '../server/direct.ts'
import { directConfig, sha256 } from '../server/directWorkspace.ts'
import { digestFile, Store } from '../server/store.ts'
import { createStudio } from '../server/main.ts'
import type { DirectDraft } from '../../ui/src/modules/scan/production/types.ts'

function fixture(t:TestContext){
  const home=mkdtempSync(join(tmpdir(),'lapin-direct-test-'))
  t.after(()=>rmSync(home,{recursive:true,force:true,maxRetries:5}))
  const source=join(home,'scan.laz')
  writeFileSync(source,'synthetic')
  const store=new Store(home)
  const p=store.addSource(source)
  const draft:DirectDraft={id:'test-1',started:1,status:'modeling',commands:0,goal:'测试委托'}
  p.direct=[draft]
  const dir=join(store.projectDir(p),'direct',draft.id)
  mkdirSync(dir,{recursive:true})
  const file=join(dir,'draft.lapin')
  return {store,p,draft,dir,file,source}
}

function saved(t:TestContext){
  const f=fixture(t)
  const {draft,p,store,file,source}=f
  writeFileSync(file,'delivered')
  const digest=digestFile(source)
  Object.assign(draft,{status:'ready',hash:digestFile(file),sourceHash:digest,ended:2})
  const working=directCopy(store,p,draft.id)!
  const ctx=directContext(store,p,draft.id)
  assert.deepEqual(ctx,{hash:draft.hash,changed:false})
  writeFileSync(working,'manual changes')
  const request={id:draft.id,hash:digestFile(working),selection:['0Storey$A','2Wall_1'],view:'drawing',viewId:'section-1'}
  return {...f,digest,working,request}
}

test('direct mode uses the CLI loop in a fresh restricted session with no project overrides',()=>{
  const args=directArgs()
  for(const key of ['--ignore-user-config','--ignore-rules','--ephemeral','workspace-write','approval_policy="never"',
    'sandbox_workspace_write.network_access=false','project_doc_max_bytes=0','web_search="disabled"','features.memories=false'])
    assert.ok(args.includes(key),key)
  assert.equal(args.at(-1),'-')
  assert.ok(!args.some(a=>a.includes('danger-full-access')||a.includes('bypass-approvals')))
})

test('aggregate survey instructions disclose no raw input names or paths',()=>{
  const draft={goal:'多层建模',inputSnapshot:{items:[{file:'private.laz'},{file:'private2.laz'}]}} as DirectDraft
  const args=directArgs(true).join(' ')
  const text=directPrompt(draft)
  assert.match(args,/禁止寻找原始扫描/)
  assert.match(text,/manifest.json/)
  assert.match(text,/0.1 米/)
  assert.doesNotMatch(text+args,/\.laz|private|input\/scans/)
})

test('direct mode defaults to closed, including when a request supplies its own settings',t=>{
  const prev=process.env.LAPIN_TRUSTED_SCAN_SHA256
  delete process.env.LAPIN_TRUSTED_SCAN_SHA256
  t.after(()=>{if(prev!==undefined)process.env.LAPIN_TRUSTED_SCAN_SHA256=prev})
  const {store,p}=fixture(t)
  assert.equal(directConfig(),undefined)
  assert.throws(()=>new DirectService().start(store,p,{confirm:true,digest:'a'.repeat(64),goal:'建模'}),/授权/)
  assert.equal(p.direct?.length,1)
})

test('a completed process is insufficient, a nonzero tool exit can be recovered, no command output in state',t=>{
  const {draft}=fixture(t)
  const events=new DirectEvents(draft)
  assert.equal(events.accept('invalid'),false)
  assert.equal(events.accept(JSON.stringify({type:'item.completed',item:{type:'command_execution',
    exit_code:1,command:'private',aggregated_output:'secret'}})),true)
  assert.equal(events.succeeded(0),false)
  events.accept(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'已重试'}}))
  events.accept(JSON.stringify({type:'turn.completed',usage:{input_tokens:55,cached_input_tokens:12,output_tokens:6}}))
  assert.deepEqual(draft.usage,{input:55,cached:12,output:6})
  assert.equal(draft.commands,1)
  assert.equal(draft.failedCommands,1)
  assert.equal(draft.message,'已重试')
  assert.doesNotMatch(JSON.stringify(draft),/private|secret/)
  assert.equal(events.succeeded(0),true)
  assert.equal(events.succeeded(1),false)
  events.accept('{"type":"turn.failed"}')
  assert.equal(events.succeeded(0),false)
})

test('a recovered stream is distinct from a failed turn, a late error and an abnormal exit',t=>{
  const {draft}=fixture(t)
  const events=new DirectEvents(draft)
  events.accept('{"type":"error","message":"private stream details"}')
  assert.equal(events.succeeded(0),false)
  events.accept('{"type":"turn.completed"}')
  assert.equal(events.succeeded(0),true)
  assert.match(events.failure(1)!,/退出码为 1/)
  assert.equal(events.succeeded(null),false)
  events.accept('{"type":"error"}')
  assert.equal(events.succeeded(0),false)
  const failed=new DirectEvents(draft)
  failed.accept('{"type":"turn.failed"}')
  failed.accept('{"type":"turn.completed"}')
  assert.equal(failed.succeeded(0),false)
  assert.doesNotMatch(JSON.stringify(draft),/private stream details/)
})

test('interrupted sessions cannot grant access to a partial project after restart',t=>{
  const {store,p,file}=fixture(t)
  writeFileSync(file,'partial')
  store.persist()
  const reopened=new Store(store.dir)
  const project=reopened.project(p.id)
  assert.equal(project.direct![0].status,'failed')
  assert.throws(()=>directCopy(reopened,project,'test-1'),/重开/)
  assert.deepEqual(project.versions,[])
})

test('a direct draft opens as a separate persistent document and can never replace an existing edit',async t=>{
  const {store,p,draft,file,source}=fixture(t)
  writeFileSync(file,'delivered')
  draft.status='ready'
  draft.hash=await sha256(file,new AbortController().signal)
  const working=directCopy(store,p,draft.id)!
  assert.notEqual(file,working)
  writeFileSync(working,'changed')
  assert.equal(readFileSync(directCopy(store,p,draft.id)!,'utf8'),'changed')
  assert.equal(readFileSync(file,'utf8'),'delivered')
  assert.equal(readFileSync(source,'utf8'),'synthetic')
  assert.deepEqual(p.versions,[])
  assert.throws(()=>directCopy(store,p,'../test-1'))
  writeFileSync(file,'replaced')
  assert.throws(()=>directCopy(store,p,draft.id),/不一致/)
})

test('reject linked files even when the contents match the approved digest',t=>{
  const {store,p,draft,file,source}=fixture(t)
  linkSync(source,file)
  draft.status='ready'
  draft.hash=digestFile(file)
  assert.throws(()=>directCopy(store,p,draft.id),/独立/)
})

test('revision captures the last manual save and keeps its baseline even after further edits',async t=>{
  const {store,p,draft,dir,file,request,digest,working}=saved(t)
  assert.deepEqual(directContext(store,p,draft.id),{hash:request.hash,changed:true})
  const input=revisionInput(store,p,{...request,path:'do-not-use',selection:[...request.selection,'2Wall_1']},digest)
  assert.equal(input.file,working)
  assert.deepEqual(input.revision,request)
  const child={...draft,id:'test-2',goal:'核对通行关系',revision:input.revision}
  const prompt=directPrompt(child)
  for(const text of [child.goal,'base.lapin','draft.lapin',...request.selection,request.viewId]) assert.ok(prompt.includes(text))
  for(const text of [store.dir,'do-not-use',request.hash,digest,draft.goal])assert.ok(!prompt.includes(text))
  assert.ok(!directPrompt(draft).includes('base.lapin'))
  const childDir=join(dir,'..',child.id)
  mkdirSync(childDir)
  const base=join(childDir,'base.lapin')
  const signal=new AbortController().signal
  await snapshotRevision(input.file,base,request.hash,signal)
  const childFile=join(childDir,'draft.lapin')
  writeFileSync(childFile,'revised')
  child.hash=digestFile(childFile)
  p.direct!.unshift(child)
  directCopy(store,p,child.id)
  assert.deepEqual(directContext(store,p,child.id),{hash:child.hash,changed:false,parentChanged:false})
  writeFileSync(working,'newer manual changes')
  store.persist()
  const reopened=new Store(store.dir)
  assert.deepEqual(directContext(reopened,reopened.project(p.id),child.id),{hash:child.hash,changed:false,parentChanged:true})
  assert.equal(readFileSync(file,'utf8'),'delivered')
  assert.equal(readFileSync(base,'utf8'),'manual changes')
  assert.equal(readFileSync(working,'utf8'),'newer manual changes')
  assert.deepEqual(p.versions,[])
  await assert.rejects(snapshotRevision(working,base,request.hash,signal),{code:'EEXIST'})
  await assert.rejects(snapshotRevision(working,join(childDir,'stale.lapin'),request.hash,signal),/变化/)
  await assert.rejects(snapshotRevision(working,join(childDir,'aborted.lapin'),request.hash,AbortSignal.abort()),{name:'AbortError'})
})

test('context never creates working files and rejects linked or replaced source drafts',t=>{
  const {store,p,draft,file,source,dir}=fixture(t)
  writeFileSync(file,'delivery')
  Object.assign(draft,{status:'ready',hash:digestFile(file),sourceHash:digestFile(source)})
  const working=join(dir,'working.lapin')
  assert.throws(()=>directContext(store,p,draft.id),/工作副本/)
  assert.equal(existsSync(working),false)
  linkSync(source,working)
  assert.throws(()=>directContext(store,p,draft.id),/独立/)
  writeFileSync(file,'unexpected')
  assert.throws(()=>directContext(store,p,draft.id),/原稿/)
})

test('revision requires matching scan, project, selection, view and saved hash',t=>{
  const {store,p,request,digest,working}=saved(t)
  const parse=(input:unknown)=>revisionInput(store,p,input,digest)
  assert.throws(()=>revisionInput(store,p,request,'0'.repeat(64)),/授权的点云/)
  assert.throws(()=>revisionInput(store,{...p,direct:[]},request,digest),/重开/)
  for(const input of [null,{}, {...request,id:'../test-1'},{...request,hash:'stale'},
    {...request,view:'../outside'},{...request,viewId:'file://bad'},{...request,selection:'id'},
    {...request,selection:['a\ncommand']},{...request,selection:['sk-not-a-real-key']},
    {...request,selection:Array(101).fill('object')}])assert.throws(()=>parse(input))
  const empty=parse({id:request.id,hash:request.hash,selection:[],view:'3d'})
  assert.deepEqual(empty.revision.selection,[])
  assert.equal(empty.revision.viewId,undefined)
  writeFileSync(working,'later edit')
  assert.throws(()=>parse(request),/变化/)
  assert.equal(p.direct?.length,1)
})

for(const corrupt of [false,true])test(corrupt?'a modified model input invalidates the delivery':
  'the revision service forks the saved working copy, tolerates later saves and reopens the delivery',
  {timeout:10000},async t=>{
  const {store,p,draft,request,digest,working}=saved(t)
  const steps:string[]=[]
  const service=new DirectService({
    directConfig:()=>({digest,python:'',cli:'',dotnet:'',engine:{product:'',host:'',modules:''},env:{}}),
    async prepare(_,base,source) {
      assert.equal(dirname(base),tmpdir())
      assert.ok(basename(base).startsWith('lapin-'))
      t.after(()=>rmSync(base,{recursive:true,force:true,maxRetries:5}))
      const work=join(base,'work'), scan=join(base,'scan.laz')
      mkdirSync(work)
      writeFileSync(scan,readFileSync(source))
      steps.push('prepare')
      writeFileSync(working,'saved during modelling')
      return {scan,work,cliVersion:'test'}
    },
    async model(_,work,d){
      const input=join(work,'base.lapin')
      assert.equal(readFileSync(input,'utf8'),'manual changes')
      assert.equal(d.status,'modeling')
      assert.deepEqual(d.revision,request)
      assert.equal(d.context,'保留已核对的入口')
      assert.match(directPrompt(d),/保留已核对的入口/)
      assert.ok(!directPrompt(d).includes('未授权发送的意见'))
      steps.push('model')
      if(corrupt)writeFileSync(input,'replaced')
      writeFileSync(join(work,'draft.lapin'),'model result')
    },
    async reopen(_,dir){
      assert.equal(readFileSync(join(dir,'draft.lapin'),'utf8'),'model result')
      steps.push('reopen')
      return 12
    },
  })
  draft.review={decision:'rejected',note:'未授权发送的意见',hash:draft.hash!,time:1}
  const data={goal:'修订',confirm:true,revision:request,context:'保留已核对的入口'}
  assert.throws(()=>service.start(store,p,{...data,inputSet:'missing'}),/没有这份清单/)
  assert.throws(()=>service.start(store,p,{...data,selection:[]}),/直接提交/)
  for(const context of ['https://example.com','C:/project/file','a'.repeat(2001),true])
    assert.throws(()=>service.start(store,p,{...data,context}),/沿用约束/)
  assert.throws(()=>service.start(store,p,{...data,confirm:false}),/授权/)
  assert.throws(()=>service.start(store,p,{...data,revision:{...request,hash:'old'}}),/变化/)
  assert.equal(p.direct!.length,1)
  const id=service.start(store,p,data)
  const child=p.direct![0]
  assert.equal(child.id,id)
  assert.equal(child.scanInput?.id,p.id)
  assert.equal(child.scanInput?.scope,'primary')
  assert.equal(child.scanInput?.file,p.file)
  while(!child.ended)await once(store,'changed')
  assert.equal(service.active,undefined)
  assert.equal(child.status,corrupt?'failed':'ready',child.message)
  assert.deepEqual(steps,corrupt?['prepare','model']:['prepare','model','reopen'])
  assert.equal(readFileSync(join(store.projectDir(p),'direct',id,'base.lapin'),'utf8'),'manual changes')
  assert.equal(readFileSync(directCopy(store,p,draft.id)!,'utf8'),'saved during modelling')
  assert.deepEqual(p.versions,[])
  if(corrupt)assert.throws(()=>directCopy(store,p,id),/重开/)
  else {
    assert.equal(child.elements,12)
    assert.equal(readFileSync(directCopy(store,p,id)!,'utf8'),'model result')
    assert.deepEqual(directContext(store,p,id),{hash:child.hash,changed:false,parentChanged:true})
  }
})

test('reject concurrent tasks, mismatched cancellation and missing browser origin',async t=>{
  const {store,p,draft,request}=saved(t)
  const service=new DirectService()
  const stop=new AbortController()
  service.active={draft,stop}
  assert.throws(()=>service.start(store,p,{}),/正在运行/)
  assert.throws(()=>service.cancel(p,'other'),/未运行/)
  assert.ok(!stop.signal.aborted)
  service.cancel(p,draft.id)
  assert.ok(stop.signal.aborted)
  const {createServer}=await import('node:net')
  const probe=createServer().listen(0,'127.0.0.1')
  await once(probe,'listening')
  const port=(probe.address() as AddressInfo).port
  await new Promise<void>(resolve=>probe.close(()=>resolve()))
  const {server}=createStudio(port,store)
  server.listen(port,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.closeAllConnections();server.close()})
  const origin='http://127.0.0.1:'+port
  const context=(from:string)=>fetch(origin+'/api/direct/context',{method:'POST',headers:{
    'Content-Type':'application/json','X-Lapin-Studio':'1',Origin:from},
    body:JSON.stringify({project:p.id,id:draft.id})})
  assert.equal((await context('http://example.invalid')).status,403)
  assert.deepEqual(await (await context(origin)).json(),{hash:request.hash,changed:true})
  const attachment=await fetch(origin+'/api/direct/attach',{method:'POST',headers:{
    'Content-Type':'application/json','X-Lapin-Studio':'1',Origin:origin},
    body:JSON.stringify({project:p.id,file:'test.lapin',confirm:false})})
  for(const endpoint of ['authorize','launch','revoke']){
    const disabled=await fetch(origin+'/api/direct/multi/'+endpoint,{method:'POST',headers:{
      'Content-Type':'application/json','X-Lapin-Studio':'1',Origin:origin},
      body:JSON.stringify(endpoint==='authorize'?{project:p.id,inputSet:'untrusted',scope:'multi-draft',
        selection:[],goal:'untrusted',confirm:true}:{project:p.id,token:'missing'})})
    assert.equal(disabled.status,endpoint==='authorize'?403:409)
  }
  assert.equal(attachment.status,403)
  assert.match(await attachment.text(),/扫描坐标/)
  for(const from of ['',origin,'http://example.invalid']){
    const response=await fetch(origin+'/api/direct/start',{method:'POST',headers:{
      'Content-Type':'application/json','X-Lapin-Studio':'1',...(from?{Origin:from}:{})},
      body:JSON.stringify({project:p.id,goal:'不应启动',confirm:false})})
    assert.equal(response.status,403)
  }
  assert.equal(p.direct?.length,1)
})
