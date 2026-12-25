import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

type Draft = { candidates: Array<{id:string; key:string; outline:number[][]; top:number; thickness:number; assumedThickness:boolean}> }

test('Scripted slab trials preserve identity, require a separate copy and retest before save', async t=>{
  const temp=mkdtempSync(join(tmpdir(),'lapin-script-slab-'))
  const source=join(temp,'slab.xyz'), dir=join(temp,'input'), trial=join(temp,'trial')
  mkdirSync(dir)
  mkdirSync(trial)
  const samples=[]
  for(let x=0;x<400;++x)for(let y=0;y<300;++y){
    if(x>=240&&y>=170||y>=290&&Math.floor(x/16)%2)continue
    samples.push([x/50,y/50,0].join(' '))
  }
  writeFileSync(source,samples.join('\n')+'\n')
  const previous=process.env.LAPIN_POINTCLOUD_CACHE
  process.env.LAPIN_POINTCLOUD_CACHE=join(temp,'cache')
  const {Native}=await import('../server/native.ts')
  const controller=new AbortController()
  t.after(()=>{
    controller.abort()
    if(previous===undefined)delete process.env.LAPIN_POINTCLOUD_CACHE
    else process.env.LAPIN_POINTCLOUD_CACHE=previous
    rmSync(temp,{recursive:true,force:true,maxRetries:5})
  })
  const initial=new Native(controller.signal)
  const open={op:'open',dir,source,sample:false}
  const check={op:'check',tolerance:.03}, save={op:'save'}
  const key='S001'
  const outline=[[0,0],[8,0],[8,3.4],[4.8,3.4],[4.8,5.94],[0,5.91]]
  const request={op:'outline',key,outline}
  await initial.call(open)
  await initial.call({op:'detect',kinds:['slab'],box:[-.1,-.1,-.1,8.1,6.1,.1],density:.035,manhattan:false})
  const built=await initial.call<{elements:Draft['candidates']}>({op:'build',keys:[key],thickness:.2})
  await assert.rejects(initial.call(request),/refine/)
  await initial.call(check)
  await initial.call(save)
  initial.close()

  const editable=join(dir,'draft.lapin')
  const bytes=readFileSync(editable)
  const priorKeys=Object.fromEntries(built.elements.map(row=>[row.id,row.key]))
  const refine={...open,editable,refine:true,priorKeys}
  const worker=new Native(controller.signal)
  await assert.rejects(worker.call(refine),/覆盖/)
  const {candidates:[before]}=await worker.call<Draft>({...refine,dir:trial})
  await assert.rejects(worker.call({...request,key:'S999'}))
  await assert.rejects(worker.call({...request,top:0}))
  for(const invalid of [
    [[0,0],[1,0]], [[0,0],[1,null],[1,1]], [['0',0],...outline.slice(1)], [...outline,outline[0]],
    [...outline.slice(0,5),[2.36,5.90],[2.35,5.8],[2.38,5.8],[2.34,5.90],outline[5]],
    outline.map(([x,y])=>[x+10,y]),
  ])await assert.rejects(worker.call({...request,outline:invalid}))
  const {candidates:[after]}=await worker.call<Draft>({...request,outline:[...outline].reverse()})
  assert.deepEqual(after.outline,outline)
  assert.notDeepEqual(before.outline,after.outline)
  for(const field of ['key','id','top','thickness','assumedThickness'] as const)assert.equal(after[field],before[field])
  await assert.rejects(worker.call(save),/复测/)
  await worker.call(check)
  assert.equal((await worker.call<{verified:boolean}>(save)).verified,true)
  worker.close()
  const reopened=new Native(controller.signal)
  const result=await reopened.call<Draft>({...refine,dir:temp,editable:join(trial,'draft.lapin')})
  assert.deepEqual(result.candidates[0].outline,outline)
  assert.deepEqual(readFileSync(editable),bytes)
  reopened.close()
})
