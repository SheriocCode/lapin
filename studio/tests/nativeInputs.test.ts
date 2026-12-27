import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { command } from './nativeCommand.ts'
import type { Scan } from '../../ui/src/modules/scan/production/types.ts'

const run=promisify(execFile)
// A deterministic stand-in for a modeller, exclusively for these two synthetic
// segments. It gets no absolute scan path, source IDs or expected lengths.
const script=String.raw`
const {readFileSync}=require('node:fs')
const {createHash}=require('node:crypto')
const input='../input/'
const {scans}=JSON.parse(readFileSync(input+'manifest.json'))
const used=scans.map(({file})=>{
  const bytes=readFileSync(input+file)
  const [x1,y1,z1,x2,y2,z2]=bytes.toString().trim().split(/\s+/).map(Number)
  return {file,digest:createHash('sha256').update(bytes).digest('hex'),
    step:{method:'doc.execute',params:{command:'architecture.addWall',
      args:{x1,y1,x2,y2,height:3,reference:'exteriorFace',rememberReference:true,join:false}}}}
})
process.stdout.write(JSON.stringify(used))
`

test('two synthetic scans produce distinct native walls that survive reopen and independent editing',async t=>{
  const root=mkdtempSync(join(tmpdir(),'lapin-delivery-'))
  const priorHome=process.env.LAPIN_STUDIO_HOME
  process.env.LAPIN_STUDIO_HOME=root
  t.after(()=>{
    if(priorHome===undefined)delete process.env.LAPIN_STUDIO_HOME
    else process.env.LAPIN_STUDIO_HOME=priorHome
    rmSync(root,{recursive:true,force:true,maxRetries:5})
  })
  const { Store, digestFile }=await import('../server/store.ts')
  const { localEngine }=await import('../server/directWorkspace.ts')
  const { DirectService, directCopy, revisionInput }=await import('../server/direct.ts')
  const { checkpointDirect, reviewDirect, reviewState }=await import('../server/directReview.ts')
  const { closeEditors, engineAddress }=await import('../editor/bridge.ts')
  const { saveInputs }=await import('../server/scanInputs.ts')
  const { withLocalInputs }=await import('../server/scanPreparation.ts')
  const config=localEngine()
  if(!config)return t.skip('Lapin.Host not built')
  const w=new Store(root)
  w.index=async()=>{}
  const a=join(root,'first.xyz'), b=join(root,'second.xyz')
  writeFileSync(a,'1 0 0\n4 0 0\n')
  writeFileSync(b,'0 2 0\n0 7 0\n')
  const p=w.addSource(a,'segments',digestFile(a))
  await w.importScan(b,digestFile(b),p)
  const sources=[p,p.references![0]]
  for(const s of sources)s.scan={points:2} as Scan
  const set=await saveInputs(w,p,{name:'segments',selection:sources.map(s=>({id:s.id,revision:0}))})
  const request={project:p.id,scope:'local-check',inputSet:set.id,selection:set.items}
  const stop=new AbortController()

  const job=async (cwd:string,steps:object[],open?:string,saveAs?:string)=>{
    const file=join(cwd,'job.json'),out=join(cwd,'answer.json')
    writeFileSync(file,JSON.stringify({plain:true,open,steps,saveAs}),{flag:'wx'})
    const {host,product,modules}=config.engine
    await run(config.dotnet,[host,'--product',product,'--modules-dir',modules,'--run',file,'--out',out],
      {cwd,windowsHide:true,timeout:120000,signal:stop.signal,env:{...config.env,TEMP:cwd,TMP:cwd,TMPDIR:cwd}})
    const reply=JSON.parse(readFileSync(out,'utf8'))
    assert.ok(reply.ok&&!reply.open?.absent?.length&&!reply.engine?.absent?.length)
    assert.equal(reply.steps.length,steps.length)
    return reply.steps.map((step:{error?:string;result:unknown})=>{
      assert.equal(step.error,undefined)
      return step.result
    })
  }

  const service=new DirectService()
  const planned={...request,scope:'local-draft'}
  const goal='两段不同长度的合成墙'
  const unavailable=async()=>{throw Error('no consumer expected')}
  await assert.rejects(service.deliverLocal(w,p,request,goal,stop.signal,unavailable),/单独确认/)
  await assert.rejects(service.deliverLocal(w,p,planned,goal,stop.signal,async()=>[{digest:set.items[0].digest}]),/回执/)
  const cancel=new AbortController()
  await assert.rejects(service.deliverLocal(w,p,planned,goal,cancel.signal,async()=>{
    cancel.abort()
    return set.items.map(i=>({digest:i.digest}))
  }),/取消/)
  assert.equal(p.direct?.length??0,0)
  assert.equal(readdirSync(join(w.projectDir(p),'direct')).length,0)
  const id=await service.deliverLocal(w,p,planned,goal,stop.signal,async(work,signal)=>{
    const {stdout}=await run(process.execPath,['-e',script],{cwd:work,signal,windowsHide:true})
    const used:{file:string;digest:string;step:object}[]=JSON.parse(stdout)
    const walls=await job(work,used.map(item=>item.step),undefined,join(work,'draft.lapin'))
    return used.map((item,i)=>({digest:item.digest,elements:[walls[i].id]}))
  })
  const dir=join(w.projectDir(p),'direct',id),draft=join(dir,'draft.lapin')
  const hash=digestFile(draft)
  const links=new Store(root).project(p.id).direct![0].localDelivery!
  assert.deepEqual(links.map(i=>i.source),set.items.map(i=>i.id))
  const items=set.items.map((item,i)=>({...item,element:links[i].elements[0]}))
  assert.ok(items.every(item=>item.element)&&new Set(items.map(i=>i.element)).size===2)
  const measurements=items.map(({element})=>({method:'doc.query',params:{name:'architecture.wallReferenceLength',args:{id:element}}}))
  const scratch=mkdtempSync(join(root,'measure-')),edited=join(scratch,'edited.lapin')
  const lengths=(values:{length:number}[])=>values.map(row=>row.length)
  const before=await job(scratch,[...measurements,{method:'doc.execute',
    params:{command:'architecture.setWallReferenceLength',args:{id:items[0].element,length:4}}}],draft,edited)
  assert.deepEqual(lengths(before.slice(0,2)),[3,5])
  const after=await job(mkdtempSync(join(root,'verify-')),measurements,edited)
  assert.deepEqual(lengths(after),[4,5])
  // Rehydrate the recorded draft before editing the independent working file.
  const prior=process.env.LAPIN_USER_DIR
  process.env.LAPIN_USER_DIR=join(root,'user')
  const {url}=await engineAddress()
  try{
    const store=new Store(root), project=store.project(p.id)
    const saved=project.direct![0]
    assert.equal(saved.id,id)
    assert.deepEqual(saved.localDelivery,links)
    assert.equal(saved.goal,goal)
    assert.deepEqual(saved.inputSnapshot,JSON.parse(JSON.stringify(set)))
    assert.equal(saved.hash,hash)
    assert.throws(()=>revisionInput(store,project,{id,hash,view:'3d',selection:[]},saved.sourceHash!),/请先打开/)
    const work=directCopy(store,project,id)!
    assert.throws(()=>revisionInput(store,project,{id,hash,view:'3d',selection:[]},saved.sourceHash!),/多源/)
    assert.equal(digestFile(work),hash)
    await command(url,'project.open',{path:work})
    await command(url,'doc.execute',{command:'architecture.setWallReferenceLength',args:{id:items[0].element,length:4}})
    await command(url,'project.save',{path:work})
    const next=await checkpointDirect(store,project,{id,hash:digestFile(work),confirm:true,note:'修改第一面墙'})
    const copy=directCopy(store,project,next)!
    assert.deepEqual(project.direct![0].inputSnapshot,saved.inputSnapshot)
    assert.equal(digestFile(join(store.projectDir(project),'direct',id,'draft.lapin')),hash)
    assert.deepEqual(lengths(await job(mkdtempSync(join(root,'checkpoint-')),measurements,copy)),[4,5])
    assert.equal(project.versions.length,0)
    await command(url,'project.open',{path:copy})
    const data={id:next,hash:digestFile(copy),base:0,note:'确认这两份来源',decision:'accept'}
    await assert.rejects(reviewDirect(store,project,data),/确认/)
    assert.deepEqual(reviewState(store,project,next),{base:0})
    await reviewDirect(store,project,{...data,confirm:true})
    assert.equal(digestFile(store.publishedFile(project,1)),data.hash)
    assert.equal(new Store(root).project(p.id).versions[0].directId,next)
  }finally{
    await closeEditors()
    if(prior===undefined)delete process.env.LAPIN_USER_DIR
    else process.env.LAPIN_USER_DIR=prior
  }
  const original=digestFile(w.path)
  const unexpected=async()=>{throw Error('unexpected consumer')}
  await assert.rejects(withLocalInputs(w,p,{...request,selection:set.items.slice(1)},stop.signal,unexpected),/范围/)
  writeFileSync(b,'0 2 0\n0 9 0\n')
  await assert.rejects(withLocalInputs(w,p,request,stop.signal,unexpected),/变化|不一致|不可用/)
  stop.abort()
  await assert.rejects(withLocalInputs(w,p,request,stop.signal,unexpected),/取消/)
  assert.equal(digestFile(draft),hash)
  assert.equal(digestFile(w.path),original)
  assert.equal(readdirSync(root).some(name=>name.startsWith('input-check-')),false)
})
