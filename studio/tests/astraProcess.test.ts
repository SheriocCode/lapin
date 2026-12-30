import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { linkSync,mkdtempSync,realpathSync,rmSync,writeFileSync,unlinkSync } from 'node:fs'
import { preview,displayText } from '../server/astraEvidence.ts'
import { capture,type ProcessFrame } from '../server/astraProcess.ts'
import { createProjectDirectory,ProjectDirectory } from '../server/projectDirectory.ts'
import { Store,digestFile } from '../server/store.ts'
import { projectTurn,steerAstra } from '../server/astraTurn.ts'

test('only completed edits locate returned objects or actual single targets',t=>{
  const root=mkdtempSync(join(tmpdir(),'lapin-target-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const log=capture(root,undefined,()=>{})
  const edit=(command:string,id:string)=>log.tool('lapin_execute',{command,args:JSON.stringify({id})})
  const probe='SyntheticProbeTOKEN993'
  const fail=edit('mep.createSystem',probe)
  const running=JSON.stringify(log.steps)
  fail('failed',new Error(probe))
  edit('mep.createSystem',probe)('done',{id:'system1'})
  edit('mep.createSystem',probe)('done',null)
  edit('element.rename','wall1')('done',null)
  edit('storey.update','level1')('done',{})
  edit('element.rename',probe)
  const {steps}=log.finish('failed')
  assert.ok(!running.includes(probe))
  assert.ok(!JSON.stringify(steps).includes(probe))
  assert.deepEqual(steps.map(s=>s.kind==='tool'&&s.target),[undefined,'system1',undefined,'wall1','level1',undefined])
})

test('failed tools never use thrown values as targets or diagnostic text',t=>{
  const root=mkdtempSync(join(tmpdir(),'lapin-failure-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const log=capture(root,undefined,()=>{})
  log.tool('lapin_execute',{command:'mep.createSystem',args:'{}'})('failed',{id:'fake_secret',failureKind:'fake_secret'})
  log.tool('lapin_execute',{command:'mep.createSystem',args:'{}'})('done','system')
  const {steps}=log.finish('failed')
  assert.ok(!JSON.stringify(steps).includes('fake_secret'))
  assert.ok(steps[0].kind==='tool'&&steps[0].failureKind==='unknown')
  assert.ok(steps[1].kind==='tool'&&steps[1].target==='system'&&!('failureKind' in steps[1]))
})

test('Python outputs, image views and corrections stay ordered, bounded and local across reopen',async t=>{
  const home=realpathSync.native(mkdtempSync(join(tmpdir(),'lapin-process-')))
  const root=join(home,'Sample'),work=join(root,'Workspace')
  const entry=createProjectDirectory(root)
  const store=new Store(new ProjectDirectory(entry))
  t.after(()=>{store.close();rmSync(home,{recursive:true,force:true,maxRetries:5})})
  store.index=async()=>{}
  const input=store.makeImport('hall.xyz')
  writeFileSync(input,'0 0 0\n1 1 1\n')
  const p=store.addSource(input,'sample',digestFile(input))
  const frames:ProcessFrame[]=[]
  const instruction='请核对点数'
  const signal=new AbortController().signal
  const data={view:'3d',selection:[],files:[],version:0,confirm:true,text:'核对'}
  await projectTurn(store,p,data,signal,async o=>{
    o.message!('a','先读')
    o.message!('a','先读取点云')
    o.control!(async text=>{assert.deepEqual(JSON.parse(text),{question:instruction,selection:[],view:'3d',targets:[]})})
    const ready=frames.at(-1)!
    assert.ok('traceId' in ready&&ready.ready)
    await assert.rejects(steerAstra(store,p,{ticket:'wrong',text:instruction}),/已结束/)
    await steerAstra(store,p,{ticket:ready.traceId,text:instruction,view:'3d',selection:[]})
    const item={id:'cmd',type:'commandExecution',command:'python inspect_cloud.py'}
    o.event!('item/started',{item})
    writeFileSync(join(work,'inspect_cloud.py'),[
      "import pathlib, struct, zlib",
      "points = pathlib.Path('../Sources/hall.xyz').read_text().splitlines()",
      "print('count =',len(points))",
      "def chunk(tag,data): return struct.pack('>I',len(data))+tag+data+struct.pack('>I',zlib.crc32(tag+data))",
      "png = bytes.fromhex('89504e470d0a1a0a')+chunk(b'IHDR',struct.pack('>IIBBBBB',2,2,8,0,0,0,0))",
      "png += chunk(b'IDAT',zlib.compress(bytes([0,255,0,0,0,255])))+chunk(b'IEND',b'')",
      "pathlib.Path('xy.png').write_bytes(png)"
    ].join('\n'))
    const output=execFileSync(process.env.PYTHON||'python',['inspect_cloud.py'],{cwd:work,windowsHide:true,encoding:'utf8'})
    o.event!('item/commandExecution/outputDelta',{itemId:'cmd',delta:output+'api_key=private\n'})
    await new Promise(r=>setTimeout(r,120))
    assert.ok(frames.some(f=>'step' in f&&f.step.kind==='command'&&f.step.output.includes('count = 2')))
    o.event!('item/completed',{item:{...item,exitCode:0,aggregatedOutput:output+'api_key=private\n'+home}})
    o.event!('item/completed',{item:{type:'imageView',id:'image',path:join(work,'xy.png')}})
    o.message!('b','已检查')
    return {threadId:'fake',answer:'先读取点云\n\n已检查'}
  },f=>frames.push(f))
  await assert.rejects(steerAstra(store,p,{ticket:'wrong',text:instruction}),/已结束/)
  store.close()
  const db=new ProjectDirectory(entry)
  const trace=db.load().projects[0].dialogue![0].trace!
  db.close()
  const steps=trace.steps
  assert.deepEqual(steps.map(s=>s.kind),['message','instruction','command','file','file','file','message'])
  assert.deepEqual(steps.map(s=>s.index),[0,1,2,3,4,5,6])
  assert.ok(!JSON.stringify([steps,frames]).includes('private'))
  assert.ok(!JSON.stringify(steps).includes(JSON.stringify(home).slice(1,-1)))
  const files=steps.flatMap(s=>s.kind==='file'?[s.file]:[])
  const script=files.find(f=>f.format==='text')!
  assert.match(preview(root,script.name,script.stamp).body.toString(),/import pathlib/)
  const image=files.find(f=>f.action==='viewed')!
  assert.equal(preview(root,image.name,image.stamp).mime,'image/png')
  assert.throws(()=>preview(root,'Workspace/../.lapin/state.json',script.stamp))
  assert.throws(()=>preview(root,'Sources/hall.xyz',script.stamp))
  linkSync(join(root,script.name),join(root,'Workspace','link.py'))
  assert.throws(()=>preview(root,script.name,script.stamp))
  writeFileSync(join(root,image.name),'new')
  assert.throws(()=>preview(root,image.name,image.stamp),/更新/)
  unlinkSync(join(root,image.name))
  assert.throws(()=>preview(root,image.name,image.stamp),/移除/)
})
test('failed commands are distinct from unfinished ones and private values stay out of previews',t=>{
  const root=realpathSync.native(mkdtempSync(join(tmpdir(),'lapin-events-')))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const log=capture(root,undefined,()=>{})
  log.event('item/completed',{item:{type:'commandExecution',id:'1',command:'bad',exitCode:2}})
  log.event('item/started',{item:{type:'commandExecution',id:'2',command:'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -NoProfile -Command python section.py'}})
  const saved=log.finish('stopped')
  assert.ok(saved.steps[1].kind==='command'&&saved.steps[1].command==='python section.py')
  log.instruction('too late',{view:'3d'},[])
  assert.deepEqual(saved.steps.map(s=>'status' in s?s.status:''),['failed','interrupted'])
  assert.doesNotMatch(displayText('token=value\nC:\\Users\\Name\\test.py\n1.0 2.0 3.0'),/value|Users|2\.0/)
})
