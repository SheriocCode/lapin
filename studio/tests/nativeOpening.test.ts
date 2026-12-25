import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import test, { type TestContext } from 'node:test'

const root = resolve(import.meta.dirname, '../..')
const worker = resolve(process.env.LAPIN_STUDIO_WORKER || join(root, 'studio/worker/bin/Release/net10.0/Studio.Worker.dll'))
const sdk = join(root, '../tools/dotnet')
const dotnet = join(sdk, process.platform === 'win32' ? 'dotnet.exe' : 'dotnet')
const check = { op:'check', tolerance:.03 }
const save = { op:'save' }
type Element = { key:string; id:string; kind:string; hostKey?:string; along?:number; width?:number; bottom?:number; head?:number
  proposal?:boolean; confidence:number; edges?:number[]; deviation?:{ points:number; p95?:number } }
const ids = (rows:Element[]) => Object.fromEntries(rows.map(row => [row.id,row.key]))
function run(t: TestContext) {
  const parent = join(root, '.artifacts/repair-dev')
  mkdirSync(parent, {recursive:true})
  const work = mkdtempSync(join(parent, 'openings-'))
  t.after(() => rmSync(work, {recursive:true,force:true,maxRetries:3}))
  const cloud = join(work,'room.xyz')
  {
    let seed = 1313
    const unit = () => (seed = (Math.imul(seed,1664525) + 1013904223) >>> 0) / 4294967296
    const rows:string[] = []
    for(let i = 0; i < 24000; ++i) {
      const x = (4*unit()).toFixed(5), y = (5*unit()).toFixed(5), z = (3*unit()).toFixed(5)
      for(const point of [[0,y,z],[4,y,z],[x,0,z],[x,5,z],[x,y,0],[x,y,3]]) rows.push(point.join(' '))
    }
    writeFileSync(cloud,rows.join('\n')+'\n')
  }
  const env = { ...process.env, ...(existsSync(dotnet) ? {DOTNET_ROOT:sdk} : {}),
    LAPIN_POINTCLOUD_CACHE: join(work,'index') }
  for (const key of Object.keys(env)) if (/token|credential|api.?key|secret|password/i.test(key)) Reflect.deleteProperty(env,key)
  function commands(name:string, open:Record<string,unknown>, ops:Record<string,unknown>[], failures:number[] = []) {
    const dir = join(work,name)
    mkdirSync(dir)
    const input = [{ op:'open', source:cloud, dir, sample:false, ...open }, ...ops]
    const child = spawnSync(existsSync(dotnet) ? dotnet : 'dotnet', [worker], {
      env, encoding:'utf8', cwd:dir, windowsHide:true, timeout:180000, maxBuffer:16*1024*1024,
      input:input.map(o=>JSON.stringify(o)).join('\n')+'\n',
    })
    assert.equal(child.status,0,child.stderr || child.error?.message)
    const replies = child.stdout.trim().split(/\r?\n/).map(s=>JSON.parse(s)).filter(r=>'ok' in r)
    assert.equal(replies.length,input.length)
    for (const [i,r] of replies.entries()) assert.equal(r.ok,!failures.includes(i),'step '+i+' '+(r.error||child.stderr))
    return replies.map(r=>r.result ?? r.error)
  }
  const hostKey = 'W001'
  const box = [-.1,-.1,-.1,4.1,5.1,3.1]
  const keys = [hostKey]
  const kinds = ['wall']
  const hole = { op:'proposeOpening', hostKey, key:'P001', along:1.4, width:1, bottom:.1, head:2.16 }
  const [, , built, , , saved] = commands('initial',{}, [
    { op:'detect',box,density:.035,kinds }, { op:'build',keys,thickness:.2 }, hole, check, save,
  ],[3])
  assert.equal(saved.elements,keys.length)
  const editable = join(work,'initial/draft.lapin')
  const snapshot = readFileSync(editable)
  const priorKeys = ids(built.elements)
  const refine = { editable,priorKeys,refine:true }
  const collision = { ...hole, width:0 }
  const [initial, , , , , , proposal, , , , measured, written] = commands('trial',refine,[
    { ...hole, hostKey:'W999' }, { ...hole, key:hostKey }, { ...hole, head:40 }, { ...hole, along:'1.5' }, collision,
    hole, save, hole, { ...hole, key:'P002' }, check, save,
  ],[1,2,3,4,5,7,8,9])
  assert.equal(proposal.elements.length,keys.length+1)
  assert.equal(written.verified,true)
  assert.equal(written.schema,'IFC4')
  assert.equal(written.elements,keys.length+1)
  assert.deepEqual(proposal.candidates.filter((c:Element)=>c.key!==hole.key), initial.candidates)
  const added = proposal.candidates.find((e:Element)=>e.key===hole.key)
  assert.equal(added.kind,'opening')
  assert.equal(added.proposal,true)
  assert.equal(added.hostKey,hostKey)
  assert.equal(added.confidence,0)
  for(const field of ['along','width','bottom','head'] as const)
    assert.ok(Math.abs(added[field]-hole[field]) < 1e-6)
  assert.deepEqual(ids(measured.elements),ids(proposal.elements))
  const mesh = JSON.parse(readFileSync(join(work,'trial/mesh.json'),'utf8')).elements
  assert.ok(mesh.find((e:Element)=>e.id===added.id)?.edges.length)
  assert.ok(readFileSync(join(work,'trial/draft.ifc'),'utf8').includes(added.id))
  const next = { ...refine, editable:join(work,'trial/draft.lapin'), priorKeys:ids(proposal.elements) }
  const [resumed, , converted] = commands('follow',next,[
    { ...hole,key:'P003' }, { op:'revise',changes:{ P001:{ kind:'door' } } },
  ],[1])
  assert.equal(resumed.candidates.find((c:Element)=>c.id===added.id).proposal,true)
  assert.equal(converted.elements.find((c:Element)=>c.key===hole.key).kind,'door')
  commands('base',{ ...refine,base:editable },[hole],[1])
  assert.deepEqual(readFileSync(editable),snapshot)
}

test('native opening proposals require a scoped draft and keep every other entity intact', t=>run(t))
