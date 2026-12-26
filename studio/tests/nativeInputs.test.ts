import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { Store, digestFile } from '../server/store.ts'
import { localEngine, reopen } from '../server/directWorkspace.ts'
import { saveInputs } from '../server/scanInputs.ts'
import { withLocalInputs } from '../server/scanPreparation.ts'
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
  const config=localEngine()
  if(!config)return t.skip('Lapin.Host not built')
  const root=mkdtempSync(join(tmpdir(),'lapin-delivery-'))
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:5}))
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
  const original=digestFile(w.path)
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

  const delivery=await withLocalInputs(w,p,request,stop.signal,async(work,signal)=>{
    const {stdout}=await run(process.execPath,['-e',script],{cwd:work,signal,windowsHide:true})
    const used:{file:string;digest:string;step:object}[]=JSON.parse(stdout)
    assert.deepEqual(used.map(item=>item.digest),set.items.map(item=>item.digest))
    const draft=join(work,'draft.lapin')
    const walls=await job(work,used.map(item=>item.step),undefined,draft)
    return {bytes:readFileSync(draft),sources:set.items.map((item,i)=>({...item,element:walls[i].id}))}
  })
  // Only keep the validated result outside the disposable input tree.
  const dir=mkdtempSync(join(root,'result-')),draft=join(dir,'draft.lapin')
  writeFileSync(draft,delivery.bytes,{flag:'wx'})
  const hash=digestFile(draft)
  const receipt=join(dir,'sources.json')
  writeFileSync(receipt,JSON.stringify({hash,set:set.id,items:delivery.sources}),{flag:'wx'})
  const items:typeof delivery.sources=JSON.parse(readFileSync(receipt,'utf8')).items
  assert.deepEqual(items.map(({element,...item})=>item),JSON.parse(JSON.stringify(set.items)))
  assert.ok(items.every(item=>item.element)&&new Set(items.map(i=>i.element)).size===2)
  assert.ok(await reopen(config,dir,stop.signal)>=2)
  const measurements=items.map(({element})=>({method:'doc.query',params:{name:'architecture.wallReferenceLength',args:{id:element}}}))
  const edited=join(dir,'edited.lapin')
  const lengths=(values:{length:number}[])=>values.map(row=>row.length)
  const before=await job(dir,[...measurements,{method:'doc.execute',
    params:{command:'architecture.setWallReferenceLength',args:{id:items[0].element,length:4}}}],draft,edited)
  assert.deepEqual(lengths(before.slice(0,2)),[3,5])
  const after=await job(mkdtempSync(join(root,'verify-')),measurements,edited)
  assert.deepEqual(lengths(after),[4,5])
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
