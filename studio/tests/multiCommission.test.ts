import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { DirectService } from '../server/direct.ts'
import { MultiCommission, type MultiProducer } from '../server/multiCommission.ts'
import { Store, digestFile, fingerprint } from '../server/store.ts'
import { saveInputs } from '../server/scanInputs.ts'
import { withLocalInputs } from '../server/scanPreparation.ts'
import type { Scan } from '../../ui/src/modules/scan/production/types.ts'

async function setup(t:TestContext) {
  const root=mkdtempSync(join(tmpdir(),'lapin-permit-'))
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:4}))
  const store=new Store(root)
  store.index=async()=>{}
  const a=join(root,'first.xyz'),b=join(root,'second.xyz')
  writeFileSync(a,'first')
  writeFileSync(b,'other')
  const p=store.addSource(a,'room',digestFile(a))
  await store.importScan(b,digestFile(b),p)
  const ref=p.references![0]
  for(const s of [p,ref])s.scan={points:1} as Scan
  const set=await saveInputs(store,p,{name:'two',selection:[p,ref].map(s=>({id:s.id,revision:0}))})
  const selection=set.items.map(({id,revision,digest,role})=>({id,revision,digest,role}))
  const request={project:p.id,inputSet:set.id,scope:'multi-draft',goal:'两段墙',selection,confirm:true}
  const approvals=selection.map(()=>new AbortController())
  const grants=selection.map((row,i)=>({...row,project:p.id,set:set.id,signal:approvals[i].signal}))
  const calls:string[]=[]
  const producer:MultiProducer={grants,run:async(_work,_signal,goal)=>{calls.push(goal);return []}}
  const direct=new DirectService()
  const draftId=randomUUID()
  let atBoundary=()=>{}
  // Use the real input verifier and staging. The native suite covers the
  // separate editor and file commit after the producer has started.
  direct.deliverLocal=async(w,q,data,_goal,signal,run)=>withLocalInputs(w,q,data,signal,async(work,stop)=>{
    atBoundary()
    await run(work,stop)
    return draftId
  },'local-draft')
  const gate=new MultiCommission(store,direct,producer)
  const before=digestFile(store.path)
  const issue=()=>({project:p.id,token:gate.authorize(p,request).token})
  const launch=(data:ReturnType<typeof issue>,signal=new AbortController().signal)=>gate.launch(p,data,signal)
  const intact=()=>{
    assert.deepEqual(calls,[])
    assert.equal(digestFile(store.path),before)
    assert.equal(readdirSync(root).some(n=>n.startsWith('input-check-')),false)
  }
  return {gate,store,direct,p,set,draftId,request,approvals,grants,issue,launch,calls,intact,ref,b,
    boundary:(fn:()=>void)=>{atBoundary=fn}}
}

test('a saved list, local check, partial grants and an unconfigured server cannot start a producer',async t=>{
  const {gate,store,direct,p,request,grants,intact}=await setup(t)
  const [a,b]=request.selection
  assert.throws(()=>new MultiCommission(store,direct).authorize(p,request),/未获准/)
  for(const patch of [{selection:[a]},{selection:[a,a]},{selection:[b,a]},{selection:[a,{...b,role:a.role}]},
    {selection:[a,{...b,revision:1}]},{selection:[a,{...b,digest:a.digest}]},{scope:'local-check'},
    {scope:'local-draft'},{project:'other'},{inputSet:'other'},{confirm:false},{goal:' '},{command:'other'}])
    assert.throws(()=>gate.authorize(p,{...request,...patch}))
  grants.pop()
  assert.deepEqual(gate.status(p)?.[0].allowed,[a.id])
  assert.throws(()=>gate.authorize(p,request),/第 2 份/)
  intact()
})

test('authorization is scoped, one-use and neither restart nor repeat submission replays it',async t=>{
  const {gate,store,direct,p,draftId,request,issue,launch,calls}=await setup(t)
  const first=issue(),second=issue()
  assert.ok(!JSON.stringify(store.publicState()).includes(second.token))
  await assert.rejects(launch(first),/失效/)
  await assert.rejects(new MultiCommission(store,direct).launch(p,second,new AbortController().signal),/失效/)
  await assert.rejects(launch({...second,project:'other'}),/失效/)
  await assert.rejects(gate.launch(p,{...second,goal:'another'},new AbortController().signal),/重新核对/)
  request.goal='another'
  const started=launch(second)
  await assert.rejects(launch(second),/已启动/)
  assert.equal(await started,draftId)
  await assert.rejects(launch(second),/失效/)
  assert.deepEqual(calls,['两段墙'])
})

test('user revoke, host withdrawal, cancellation, expiry and request disconnect block startup',async t=>{
  const {gate,p,issue,launch,approvals,boundary,intact}=await setup(t)
  const pending=issue()
  gate.revoke(p,pending)
  await assert.rejects(launch(pending),/失效/)
  await assert.rejects(launch(issue(),AbortSignal.abort()),/取消/)
  const expired=issue(),now=Date.now()
  const clock=t.mock.method(Date,'now',()=>now+301000)
  await assert.rejects(launch(expired),/过期/)
  clock.mock.restore()
  const disconnect=new AbortController()
  boundary(()=>disconnect.abort())
  await assert.rejects(launch(issue(),disconnect.signal),/取消/)
  const revoked=issue()
  boundary(()=>gate.revoke(p,revoked))
  await assert.rejects(launch(revoked),/取消/)
  const withdrawn=issue()
  boundary(()=>approvals[1].abort())
  await assert.rejects(launch(withdrawn),/取消/)
  await assert.rejects(launch(withdrawn),/失效/)
  assert.throws(issue,/第 2 份/)
  intact()
})

test('same-size replacement cannot pass by updating the path fingerprint',async t=>{
  const {store,issue,launch,ref,b,intact}=await setup(t)
  writeFileSync(b,'wrong')
  store.data.fingerprints![ref.id]=fingerprint(store.data.files[ref.id])
  const pending=issue()
  await assert.rejects(launch(pending),/内容与清单不一致/)
  await assert.rejects(launch(pending),/失效/)
  intact()
})

test('a reference changed while staging invalidates the entire commission',async t=>{
  const {issue,launch,ref,boundary,intact}=await setup(t)
  boundary(()=>ref.revision=1)
  await assert.rejects(launch(issue()),/变化/)
  intact()
})
