import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'

const root = resolve(import.meta.dirname,'../..')
const worker = resolve(process.env.LAPIN_TEST_PROBE_DLL || join(root,'studio/worker/bin/Release/net10.0/Studio.Worker.dll'))
const sdk = resolve(root,'../tools/dotnet')
const executable = join(sdk,process.platform === 'win32' ? 'dotnet.exe' : 'dotnet')
type Result = {ok:boolean; error?:string; result:{discoveries:Discovery[]; elements:{key:string;id:string}[]}}
type Discovery = {
  hostKey:string; along:number; width:number; bottom:number; head:number; box:number[]
  summary:string; strength:number; relatedKeys:string[]; metrics:Record<string,number|boolean|string>
  profile:{cols:number; rows:number; counts:number[]; start:number; bottom:number; stepX:number; stepZ:number}
}
function run(dir:string, steps:Record<string,unknown>[], cache = join(dir,'cache')):Result[] {
  const env = {...process.env,LAPIN_POINTCLOUD_CACHE:cache,...(existsSync(executable) ? {DOTNET_ROOT:sdk} : {})}
  for (const key of Object.keys(env)) if (/token|credential|api.?key|secret|password/i.test(key)) Reflect.deleteProperty(env,key)
  const child = spawnSync(existsSync(executable) ? executable : 'dotnet',[worker],{
    env,cwd:dir,windowsHide:true,timeout:120000,maxBuffer:8*1024*1024,encoding:'utf8',
    input:steps.map(step => JSON.stringify(step)).join('\n') + '\n',
  })
  assert.equal(child.status,0,child.stderr || child.error?.message)
  const rows = child.stdout.trim().split('\n').map(line => JSON.parse(line)).filter(row => 'ok' in row)
  assert.equal(rows.length,steps.length)
  return rows
}

function found(row:Result) {
  assert.ok(row.ok,row.error)
  const entries = row.result.discoveries
  for (const item of entries) {
    assert.ok(item.hostKey && item.summary && item.strength > 0 && item.strength <= 1)
    assert.ok(item.width > 0 && item.along > item.width/2 && item.head > item.bottom)
    assert.ok(item.box.length === 6 && item.box.every(Number.isFinite))
    assert.ok(item.box.slice(0,3).every((lo,i) => lo < item.box[i+3]))
    const {cols,rows,counts,start,bottom,stepX,stepZ} = item.profile
    assert.ok(cols > 0 && cols <= 48 && rows > 0 && rows <= 32)
    assert.ok(start < item.along-item.width/2 && start+cols*stepX > item.along+item.width/2)
    assert.ok(bottom === item.bottom && bottom + rows*stepZ > item.head)
    assert.ok(counts.length === cols*rows && counts.every(n => Number.isSafeInteger(n) && n >= 0))
    const col = Math.floor((item.along-start)/stepX)
    const at = (z:number) => counts[Math.floor((z-bottom)/stepZ)*cols+col]
    assert.ok(at((bottom+item.head)/2) < at(item.head + .20))
    assert.ok(Number(item.metrics.emptyCells) >= 59 && Number(item.metrics.lintelPoints) > 0)
  }
  return entries
}

// The scan has three holes in both face masks. Only one is a through-opening.
// The second is a shadow, the third contains a continuous recessed panel.
test('沿任意角度的真实墙轴查漏，排除遮挡与门扇，已有洞口不重复提议',t => {
  const dir = mkdtempSync(join(tmpdir(),'lapin-discovery-'))
  t.after(() => rmSync(dir,{recursive:true,force:true,maxRetries:4}))
  const source = join(dir,'room.xyz')
  let seed = 62419
  const random = () => (seed = (Math.imul(seed,1664525)+1013904223) >>> 0)/4294967296
  const c = Math.cos(.41), s = Math.sin(.41), lines:string[] = []
  const point = (u:number,v:number,z:number) =>
    lines.push([c*u-s*v-1.2,s*u+c*v+.65,z].map(x => (x+.006*(random()-.5)).toFixed(5)).join(' '))
  const openings = [1.50,4.25,7.40]
  const base = -.4, head = 1.72, width = 1.25, top = 2.60
  for (let i = 0; i < 51000; i++) {
    const x = 10*random(), y = 3*random()-1.5, z = base+3*random()
    if (Math.abs(y) > .12 || openings.some(start => x > start && x < start+width)) point(x,y,base)
    if (Math.abs(y) > .12) point(x,y,top)
    if (z < head && openings.some(start => x > start && x < start+width)) continue
    point(x,-.12,z)
    point(x,.12,z)
  }
  for (const start of [openings[0],openings[2]]) {
    for (let i = 0; i < 1500; i++) {
      const x = start+width*random(), y = .24*(random()-.5), z = base+(head-base)*random()
      point(start,y,z)
      point(start+width,y,z)
      point(x,y,head)
      if (start === openings[2]) point(x,0,z)
    }
  }
  writeFileSync(source,lines.join('\n')+'\n')
  const open = {op:'open',dir,source,sample:false}
  const discover = {op:'discover',keys:['W001'],tolerance:.03}
  const rows = run(dir,[open,discover,
    {op:'detect',box:[-3,-2,-.7,10,8,3],kinds:['wall'],density:.025},
    {op:'build',keys:['W001'],thickness:.24}, discover, {...discover,keys:['W001','W001']},
    {...discover,keys:['unknown']},{...discover,tolerance:-1},{...discover,path:'invalid'},
    {op:'check',tolerance:.03},{op:'save'},
  ])
  for (const i of [0,2,3,4,5,9,10]) assert.ok(rows[i].ok,rows[i].error)
  for (const i of [1,6,7,8]) assert.equal(rows[i].ok,false)
  const entries = found(rows[4])
  assert.deepEqual(entries,found(rows[5]))
  assert.equal(entries.length,1,JSON.stringify(entries))
  const item = entries[0]
  assert.ok(Math.abs(item.head-head) < .025 && Math.abs(item.bottom-base) < .025)
  assert.ok(Math.abs(item.width-width) < .035)
  const center = openings[0]+width/2
  assert.ok(Math.abs((item.box[0]+item.box[3])/2 - (center*c-1.2)) < .05)
  assert.ok(Math.abs((item.box[1]+item.box[4])/2 - (center*s+.65)) < .05)
  assert.ok(!existsSync(join(dir,'region.bin')) && !existsSync(join(dir,'cloud.bin')))
  const draft = join(dir,'draft.lapin'), bytes = readFileSync(draft)
  const priorKeys = Object.fromEntries(rows[3].result.elements.map(e => [e.id,e.key]))
  const scratch = join(dir,'trial')
  mkdirSync(scratch)
  const {hostKey,along,bottom} = item
  const trial = run(scratch,[{...open,dir:scratch,editable:draft,refine:true,priorKeys},discover,
    {op:'proposeOpening',key:'O-New',hostKey,along,width:item.width,bottom,head:item.head},discover],join(dir,'cache'))
  for (const row of trial) assert.ok(row.ok,row.error)
  assert.deepEqual(found(trial[1]),entries)
  assert.deepEqual(found(trial[3]),[])
  assert.deepEqual(readFileSync(draft),bytes)
})

const fixture = process.env.LAPIN_DISCOVERY_FIXTURE
const source = process.env.LAPIN_DISCOVERY_SCAN
test('可选现场回归按修正后的墙体取证，返回邻近柱并保持原稿不变',{skip:!fixture || !source},t => {
  const dir = mkdtempSync(join(tmpdir(),'lapin-discovery-site-'))
  t.after(() => rmSync(dir,{recursive:true,force:true,maxRetries:4}))
  const editable = resolve(fixture!,'draft.lapin')
  const before = readFileSync(editable)
  const rows = JSON.parse(readFileSync(resolve(fixture!,'deviation.json'),'utf8')).elements as {key:string; id:string; kind:string}[]
  const priorKeys = Object.fromEntries(rows.map(e => [e.id,e.key]))
  const keys = rows.filter(e => e.kind === 'wall').map(e => e.key)
  const columns = new Set(rows.filter(e => e.kind === 'column').map(e => e.key))
  const open = {op:'open',dir,source:resolve(source!),sample:false,editable,refine:true,priorKeys}
  const discover = {op:'discover',keys,tolerance:.03}
  const [ready,scan] = run(dir,[open,discover],process.env.LAPIN_POINTCLOUD_CACHE)
  assert.ok(ready.ok,ready.error)
  const entries = found(scan)
  assert.equal(entries.length,1)
  const {hostKey,along,width,bottom,head,relatedKeys,metrics} = entries[0]
  assert.ok(relatedKeys.some(k => columns.has(k)))
  assert.ok(metrics.pairedFaces && metrics.emptyCells === 64 && metrics.lintelStrips === 8)
  const [reopened,applied,repeat] = run(dir,[open,
    {op:'proposeOpening',key:'O-New',hostKey,along,width,bottom,head},discover],process.env.LAPIN_POINTCLOUD_CACHE)
  assert.ok(reopened.ok,reopened.error)
  assert.ok(applied.ok,applied.error)
  assert.deepEqual(found(repeat),[])
  assert.deepEqual(readFileSync(editable),before)
})
