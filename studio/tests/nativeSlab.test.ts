import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import test, {type TestContext} from 'node:test'

const root = resolve(import.meta.dirname,'../..')
const worker = resolve(process.env.LAPIN_STUDIO_WORKER || join(root,'studio/worker/bin/Release/net10.0/Studio.Worker.dll'))
const sdk = join(root,'../tools/dotnet')
const dotnet = join(sdk,process.platform === 'win32' ? 'dotnet.exe' : 'dotnet')
type Row = { id:string; key:string; kind:string; outline:[number,number][]; area:number; top:number;
  thickness:number; confidence:number; evidence:{outlineEdges:number}; deviation:{p95:number}; existingId?:string }
const ids = (rows:Row[]) => Object.fromEntries(rows.map(row => [row.id,row.key]))
const slab = (rows:Row[]) => rows.find(row => row.key === 'S001')!

const check = {op:'check',tolerance:.03}
const save = {op:'save'}
const revise = {op:'revise',changes:{S001:{regularize:true}}}

function workerSession(t:TestContext) {
  const parent = join(root,'.artifacts/slab-dev')
  mkdirSync(parent,{recursive:true})
  const temp = mkdtempSync(join(parent,'regression-'))
  t.after(()=>rmSync(temp,{recursive:true,force:true,maxRetries:3}))
  const cloud = join(temp,'synthetic.xyz')
  const env = { ...process.env, ...(existsSync(dotnet) ? {DOTNET_ROOT:sdk} : {}), LAPIN_POINTCLOUD_CACHE:join(temp,'index') }
  for(const key of Object.keys(env)) if (/token|credential|api.?key|secret|password/i.test(key)) Reflect.deleteProperty(env,key)
  function commands(name:string, open:Record<string,unknown>, ops:Record<string,unknown>[], failures:number[] = []) {
    const dir = join(temp,name)
    mkdirSync(dir)
    const input = [{ op:'open',source:cloud,dir,sample:false,...open }, ...ops]
    const child = spawnSync(existsSync(dotnet) ? dotnet : 'dotnet',[worker],{
      env,encoding:'utf8',cwd:dir,windowsHide:true,timeout:180000,maxBuffer:16*1024*1024,
      input:input.map(o=>JSON.stringify(o)).join('\n')+'\n',
    })
    assert.equal(child.status,0,child.stderr || child.error?.message)
    const replies = child.stdout.trim().split(/\r?\n/).map(s=>JSON.parse(s)).filter(r=>'ok' in r)
    assert.equal(replies.length,input.length)
    for(const [i,r] of replies.entries()) assert.equal(r.ok,!failures.includes(i),name+' step '+i+' '+(r.error||child.stderr))
    return replies.map(r=>r.result ?? r.error)
  }
  return {cloud,temp,commands}
}

test('L 形合成板保留凹角，标高变动后不再按旧观测去重', t=>{
  const {cloud,temp,commands} = workerSession(t)
  const samples = []
  for(let x=0; x<400; ++x) for(let y=0; y<300; ++y) {
    if(x>=240 && y>=170 || y>=290 && Math.floor(x/16)%2) continue
    samples.push([x/50,y/50,0].join(' '))
  }
  writeFileSync(cloud,samples.join('\n')+'\n')
  const detect = {op:'detect',kinds:['slab'],box:[-.1,-.1,-.1,8.1,6.1,.1],density:.035,manhattan:false}
  const [,,built] = commands('initial',{},[detect,{op:'build',keys:['S001'],thickness:.2},check,save])
  const refine = {refine:true,priorKeys:ids(built.elements)}
  const [start,trial] = commands('trial',{...refine,editable:join(temp,'initial/draft.lapin')},[revise,check,save])
  const before = slab(start.candidates), after = slab(trial.candidates)
  assert.ok(before.outline.length>20)
  assert.equal(after.outline.length,6)
  assert.ok(Math.abs(after.area-before.area)<.2)
  const editable = join(temp,'trial/draft.lapin')
  const [,same] = commands('same',{base:editable},[detect])
  assert.equal(slab(same.candidates).existingId,before.id)
  const [,shifted] = commands('shifted',{...refine,editable},[
    {op:'revise',changes:{S001:{top:after.top+.05}}},check,save,
  ])
  assert.deepEqual(slab(shifted.candidates).outline,after.outline)
  assert.equal(slab(shifted.candidates).top,after.top+.05)
  const [,moved] = commands('moved',{base:join(temp,'shifted/draft.lapin')},[detect])
  assert.equal(slab(moved.candidates).existingId,undefined)
})
