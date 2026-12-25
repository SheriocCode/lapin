import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import test, { type TestContext } from 'node:test'

const root = resolve(import.meta.dirname,'../..')
const sdk = join(root,'../tools/dotnet')
const dotnet = join(sdk,process.platform === 'win32' ? 'dotnet.exe' : 'dotnet')
const worker = resolve(process.env.LAPIN_TEST_PROBE_DLL || process.env.LAPIN_STUDIO_WORKER ||
  join(root,'studio/worker/bin/Release/net10.0/Studio.Worker.dll'))
type Observation = { key:string; summary:string; metrics:Record<string,number|boolean>
  options:{ edits:Record<string,Record<string,number>> }[] }
function work(t:TestContext) {
  const parent = join(root,'.artifacts/worker-test')
  mkdirSync(parent,{recursive:true})
  const dir = mkdtempSync(join(parent,'returns-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:3}))
  return dir
}
function probe(dir:string, cloud:string, keys:string[], box:number[], shared=false) {
  const env = { ...process.env, ...(existsSync(dotnet)?{DOTNET_ROOT:sdk}:{}),
    LAPIN_POINTCLOUD_CACHE:shared ? resolve(process.env.LAPIN_POINTCLOUD_CACHE || join(root,'.artifacts/worker-test/cache')) : join(dir,'index') }
  for(const key of Object.keys(env))if(/token|credential|api.?key|secret|password/i.test(key))Reflect.deleteProperty(env,key)
  const commands = [
    { op:'open',source:cloud,dir,sample:false },
    { op:'detect',box,density:.035,kinds:shared?['wall','door','opening','window','slab','column']:['wall','door','opening'] },
    { op:'build',keys,thickness:.2 },
    { op:'probe',keys,tolerance:.03 },
  ]
  const child = spawnSync(existsSync(dotnet)?dotnet:'dotnet',[worker],{
    cwd:dir,env,encoding:'utf8',timeout:180000,maxBuffer:16*1024*1024,windowsHide:true,
    input:commands.map(c=>JSON.stringify(c)).join('\n')+'\n',
  })
  assert.equal(child.status,0,child.stderr || child.error?.message)
  const replies = child.stdout.trim().split(/\r?\n/).map(line=>JSON.parse(line)).filter(row=>'ok' in row)
  assert.equal(replies.length,commands.length)
  for(const r of replies)assert.ok(r.ok,r.error || child.stderr)
  const observations = replies[3].result.observations as Observation[]
  return (key:string)=>observations.find(o=>o.key===key)!
}

test('A 180 mm door recess does not determine a 270 mm wall. Both flanks need their own rear observations.',t=>{
  for(const both of [true,false]){
    // The detection box ends 210 mm behind the front wall. Probe can see the
    // remaining 60 mm in the raw survey, including the control's one-sided gap.
    const dir=work(t), room=join(dir,'room.xyz')
    let seed=153
    const unit=()=>((seed=(Math.imul(1664525,seed)+1013904223)>>>0)/4294967296)
    const rows:number[][]=[]
    for(let i=0;i<28000;i++){
      const x=4*unit(), y=5*unit(), z=3*unit()
      if(y<=1.8||y>=2.8||z>=2.1)rows.push([0,y,z])
      rows.push([4,y,z],[x,0,z],[x,5,z],[x,y,0],[x,y,3])
      if(i<5500){
        rows.push([-.18,1.8+unit(),2.1*unit()])
        rows.push([-.15*unit(),1.8,2.1*unit()],[-.15*unit(),2.8,2.1*unit()],[-.15*unit(),1.8+unit(),2.1])
        if(y<1.6||(both && y>3.0))rows.push([-.27,y,z])
      }
    }
    writeFileSync(room,rows.map(row=>row.map(x=>x.toFixed(5)).join(' ')).join('\n')+'\n')
    const observations=probe(dir,room,['W001','D001'],[-.21,-.1,-.1,4.1,5.1,3.1])
    const door=observations('D001'), wall=observations('W001')
    assert.ok(Math.abs(Number(door.metrics.measuredRecess)-.18)<.001)
    assert.ok(Number(door.metrics.rightReturnReach) < .16)
    assert.equal(door.metrics.rearConfirmed,both)
    assert.deepEqual(door.options,[])
    assert.equal(wall.metrics.pairedFaces,both)
    if(both){
      assert.equal(door.metrics.leftRearDepth,.27)
      assert.equal(door.metrics.rightRearDepth,.27)
      assert.equal(wall.metrics.measuredThickness,.27)
    } else {
      assert.equal(door.metrics.leftRearDepth,undefined)
      assert.equal(wall.metrics.measuredThickness,undefined)
      assert.ok(!wall.options.some(o=>'thickness' in o.edits.W001))
    }
  }
})
