import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'

const root = resolve(import.meta.dirname,'../..')
const worker = resolve(process.env.LAPIN_TEST_PROBE_DLL || join(root,'studio/worker/bin/Release/net10.0/Studio.Worker.dll'))
const sdk = resolve(root,'../tools/dotnet')
const executable = join(sdk,process.platform === 'win32' ? 'dotnet.exe' : 'dotnet')
type Section = {
  size:number; step:number; radius:number; low:number; high:number; samples:number; density:string
  floorSamples?:number; floorDensity?:string; arms?:[number,number,number,number][]
}
type Observation = {key:string; points:number; options:unknown[]; metrics:Record<string,number|boolean|Section> & {section:Section}}

function probe(dir:string, steps:Record<string,unknown>[], cache = join(dir,'cache')):Observation[] {
  const env:NodeJS.ProcessEnv = {LAPIN_POINTCLOUD_CACHE:cache,...(existsSync(executable) ? {DOTNET_ROOT:sdk} : {})}
  for (const key of ['PATH','HOME','USERPROFILE','APPDATA','LOCALAPPDATA','SystemRoot','TEMP','TMP'])
    if (process.env[key]) env[key] = process.env[key]
  const child = spawnSync(existsSync(executable) ? executable : 'dotnet',[worker],{
    env,cwd:dir,windowsHide:true,timeout:120000,maxBuffer:8*1024*1024,encoding:'utf8',
    input:steps.map(step => JSON.stringify(step)).join('\n') + '\n',
  })
  assert.equal(child.status,0,child.stderr || child.error?.message)
  const rows = child.stdout.trim().split('\n').map(line => JSON.parse(line)).filter(row => 'ok' in row)
  assert.equal(rows.length,steps.length)
  for (const row of rows) assert.ok(row.ok,row.error)
  const observations = rows.at(-1).result.observations as Observation[]
  for (const row of rows) if (row.result.observations)
    assert.deepEqual(row.result.observations.map((o:Observation) => o.metrics.section),observations.map(o => o.metrics.section))
  return observations
}

function validateGrid(text:string, samples:number) {
  assert.match(text,/^[0-9]{2304}$/)
  let lower = 0, upper = 0
  for (const digit of text) {
    const n = Number(digit)
    lower += n ? 2**(n-1) : 0
    upper += n === 9 ? Infinity : 2**n-1
  }
  assert.ok(lower <= samples && samples <= upper)
}

function validateSection({points,metrics:m}:Observation) {
  const s = m.section
  assert.deepEqual(Object.keys(s).sort(),['size','step','radius','low','high','samples','density',
    ...(s.arms ? ['arms'] : []),...(s.floorSamples ? ['floorSamples','floorDensity'] : [])].sort())
  assert.equal(s.size,48)
  assert.ok(s.radius > 0 && s.radius < s.step*s.size/2)
  assert.ok(s.low > 0 && Math.abs(s.high - 19*s.low) < 1e-6)
  assert.ok(s.samples > 0 && s.samples <= points)
  validateGrid(s.density,s.samples)
  if (s.floorDensity) validateGrid(s.floorDensity,s.floorSamples!)
  if (!s.arms) return
  assert.equal(m.cornerRisk,true)
  assert.ok(Number(m.minFoldPlaneGain) > 0)
  assert.equal(s.arms.length,2)
  const [a,b] = s.arms
  assert.deepEqual(a.slice(0,2),b.slice(0,2))
  assert.ok(Math.abs((a[2]-a[0])*(b[2]-b[0])+(a[3]-a[1])*(b[3]-b[1])) < 1e-8)
  for (const [x,y,endX,endY] of s.arms) {
    assert.ok([x,y,endX,endY].every(n => Number.isFinite(n) && Math.abs(n) < s.size*s.step/2))
    assert.ok(Math.hypot(endX-x,endY-y) >= .045)
    // The two lines must be registered to real returns, including the Y orientation.
    let hits = 0
    for (let i = 1; i <= 12; i++) {
      const u = Math.floor((x + (endX-x)*i/12)/s.step+s.size/2)
      const v = Math.floor((y + (endY-y)*i/12)/s.step+s.size/2)
      if ([-1,0,1].some(dx => [-1,0,1].some(dy => Number(s.density[(v+dy)*s.size+u+dx]) > 0))) hits++
    }
    assert.ok(hits >= 8)
  }
}

function occupied(s:Section, grid:string, keep:(x:number,y:number) => boolean) {
  let n = 0
  for (let i = 0; i < grid.length; i++) {
    const x = (i%s.size+.5-s.size/2)*s.step, y = (Math.floor(i/s.size)+.5-s.size/2)*s.step
    if (grid[i] !== '0' && keep(x,y)) n++
  }
  return n
}

for (const [start,turn] of [[30241,0],[17023,.61]]) test('真圆柱、210° 遮挡和近邻墙，旋转角 '+turn,t => {
  const dir = mkdtempSync(join(tmpdir(),'lapin-column-'))
  t.after(() => rmSync(dir,{recursive:true,force:true,maxRetries:4}))
  const source = join(dir,'columns.xyz')
  let seed = start
  const c = Math.cos(turn), s = Math.sin(turn)
  const random = () => (seed = (Math.imul(seed,1664525)+1013904223) >>> 0)/4294967296
  const jitter = () => .004*(random()+random()+random()-1.5)
  const lines:string[] = []
  const point = (x:number,y:number,z:number) => lines.push([c*x-s*y,s*x+c*y,z].map(v => (v+jitter()).toFixed(5)).join(' '))
  for (let i = 0; i < 42000; i++) {
    const x = 7*random(), y = 4*random()
    if (Math.hypot(x-2,y-2) < .15 || Math.hypot(x-5,y-2) < .20) continue
    point(x,y,0)
    point(x,y,3)
  }
  for (let i = 0; i < 9000; i++) {
    const a = 2*Math.PI*random(), z = 3*random()
    point(2+.15*Math.cos(a),2+.15*Math.sin(a),z)
    // A 210 degree arc at an arbitrary angle. The missing side alone is no contradiction.
    // Keep a connected cylinder for the detector, but vary density across heights.
    if (a < 7*Math.PI/6 && (!turn || z < 1.1 || z > 1.55 || i%4 === 0))
      point(5+.20*Math.cos(a+.76),2+.20*Math.sin(a+.76),z)
  }
  // A wall 35 mm beyond the second column's skin occupies the same search radius.
  for (let i = 0; i < 13500; i++) point(5.235,.2+3.6*random(),3*random())
  writeFileSync(source,lines.join('\n')+'\n')
  const keys = ['C001','C002']
  const found = probe(dir,[
    {op:'open',dir,source,sample:false},
    {op:'detect',box:[-3,-.1,-.1,7.1,8,3.1],kinds:['column'],density:.025},
    {op:'build',keys,thickness:.2},
    {op:'probe',keys,tolerance:.009},
    {op:'probe',keys,tolerance:.03},
  ])
  assert.equal(found.length,keys.length)
  for (const observation of found) {
    validateSection(observation)
    const {metrics:m} = observation
    assert.equal(m.section.arms,undefined)
    assert.equal(occupied(m.section,m.section.density,(x,y) => Math.hypot(x,y) < m.section.radius*.7),0)
    assert.equal(occupied(m.section,m.section.floorDensity!,(x,y) => Math.hypot(x,y) < m.section.radius*.7),0)
    assert.equal(m.columnContradiction,false,JSON.stringify(m))
    assert.equal(m.cornerRisk,false)
    assert.equal(m.solidRisk,false)
    assert.ok(Number(m.roundSupport) > .65,JSON.stringify(m))
    assert.ok(Number(m.planeSupport) < Number(m.roundSupport))
    assert.equal(m.coreBands,0)
  }
  const adjacent = found[1].metrics.section
  assert.ok(occupied(adjacent,adjacent.density,(x,y) => Math.abs(c*x+s*y-.235)<.018) >= 22)
  assert.ok(Number(found[0].metrics.roundSupport) > .90)
  assert.ok(Number(found[1].metrics.stableSectors) < Number(found[0].metrics.stableSectors))
  assert.ok(!existsSync(join(dir,'region.bin')) && !existsSync(join(dir,'cloud.bin')))
})

const fixture = process.env.LAPIN_COLUMN_FIXTURE
const source = process.env.LAPIN_COLUMN_SCAN
test('可选现场复核只读原稿，比较圆弧与折角并检查柱脚内点', {skip:!fixture || !source},t => {
  const dir = mkdtempSync(join(tmpdir(),'lapin-column-local-'))
  t.after(() => rmSync(dir,{recursive:true,force:true,maxRetries:4}))
  const draft = resolve(fixture!,'draft.lapin')
  const editable = join(dir,'input.lapin')
  copyFileSync(draft,editable)
  const original = readFileSync(draft)
  const rows = JSON.parse(readFileSync(resolve(fixture!,'deviation.json'),'utf8')).elements as {key:string; id:string; kind:string}[]
  const priorKeys = Object.fromEntries(rows.map(e => [e.id,e.key]))
  const keys = rows.filter(e => e.kind === 'column').map(e => e.key)
  const found = probe(dir,[{op:'open',dir,source:resolve(source!),sample:false,editable,priorKeys},
    {op:'probe',keys,tolerance:.03},{op:'probe',keys,tolerance:.08}],process.env.LAPIN_POINTCLOUD_CACHE)
  assert.equal(found.length,keys.length)
  for (const observation of found) validateSection(observation)
  const warnings = found.filter(o => o.metrics.columnContradiction)
  assert.ok(warnings.some(o => o.metrics.cornerRisk))
  assert.ok(warnings.some(o => o.metrics.solidRisk))
  assert.ok(warnings.some(o => o.metrics.jambRisk && o.metrics.section.arms))
  assert.ok(warnings.some(o => o.metrics.solidRisk && !o.metrics.section.arms))
  for (const o of warnings) {
    assert.equal(o.options.length,0)
    assert.equal(o.metrics.possibleFalsePositive,true)
    if (o.metrics.cornerRisk) assert.ok(Number(o.metrics.planeSupport) > Number(o.metrics.roundSupport))
    if (o.metrics.solidRisk) {
      assert.ok(Number(o.metrics.coreBands) >= 5)
      const s = o.metrics.section
      assert.ok(occupied(s,s.density,(x,y) => Math.hypot(x,y) < s.radius*.78) > 0)
      assert.ok(occupied(s,s.floorDensity!,(x,y) => Math.hypot(x,y) < s.radius*.78) > 0)
    }
  }
  assert.deepEqual(readFileSync(editable),original)
  assert.deepEqual(readFileSync(draft),original)
})
