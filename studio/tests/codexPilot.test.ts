import assert from 'node:assert/strict'
import { test } from 'node:test'
import { makeGraph } from '../../ui/src/modules/scan/production/flow/defaults.ts'
import { builtin, schedule } from '../server/policy.ts'
import { withCodexPilot } from '../server/pilot.ts'
import { Runner } from '../server/run.ts'
import type { Store } from '../server/store.ts'

type Request=Parameters<typeof withCodexPilot>[0]
const brief={maxTrials:1,targets:[{key:'W001',canEdit:true},{key:'W002',canEdit:false}]}
const summary='W001 试修后偏差降低，W002 保留人工意见。'
const signal=AbortSignal.timeout(30000)

test('Codex QA requires separate permission even when planning is already enabled',()=>{
  const store={data:{agents:builtin},project:()=>({scan:{},versions:[]}),source:()=>{}} as unknown as Store
  const graph=makeGraph(builtin)
  const params=graph.nodes.find(n=>n.type==='check')!.params
  params.autonomy='codex'
  schedule(graph,builtin)
  assert.throws(()=>new Runner(store).submit({project:'test',graph,box:[0,0,0,1,1,1],prompt:'试修'}),/允许向 Codex/)
  params.autonomy='other'
  assert.throws(()=>schedule(graph,builtin),/自动复核方式无效/)
})

test('Codex pilot serializes calls and enforces evidence, human locks, comparison and handoff',async()=>{
  const actions:string[]=[]
  const call:Request['call']=async(name,args)=>{
    actions.push(name)
    if(name==='probe')return args.keys!.map(key=>({key,options:[{id:key+'-1',targets:[key]}]}))
    if(name==='trial')assert.deepEqual(args.optionIds,['W001-1'])
    return {accepted:true}
  }
  const result=await withCodexPilot({brief,signal,call},async o=>{
    assert.equal(o.ephemeral,true)
    assert.deepEqual(o.tools.map(t=>t.name),['lapin_brief','lapin_probe','lapin_trial','lapin_compare','lapin_finish'])
    const use=(name:string,args:unknown={})=>o.call('lapin_'+name,args)
    const trial=(id:string)=>use('trial',{optionIds:[id],reason:'墙顶偏高。'})
    await assert.rejects(use('probe',{keys:['W001']}),/brief/)
    await Promise.all([use('brief'),use('probe',{keys:['W001','W002']})])
    await assert.rejects(trial('W002-1'),/Read-only/)
    await assert.rejects(trial('W003-1'),/probe/)
    await trial('W001-1')
    await assert.rejects(use('finish',{summary}),/compare/)
    assert.deepEqual(JSON.parse(await use('compare')),{accepted:true})
    await assert.rejects(trial('W001-1'),/budget/)
    await assert.rejects(use('finish',{summary:'已合入正式版。'}),/approval/)
    await use('finish',{summary})
    return {threadId:'fake',answer:'ignored'}
  })
  assert.deepEqual(actions,['probe','trial','compare'])
  assert.deepEqual(result,{summary,session:'fake',trace:['brief',...actions,'finish']})
})

test('Codex free text cannot substitute for a handoff or expose a raw engine exception',async()=>{
  const request={brief,signal,call:async()=>{throw Error('private project path')}}
  await assert.rejects(withCodexPilot(request,async()=>({threadId:'fake',answer:summary})),/Codex 未提交/)
  await assert.rejects(withCodexPilot(request,async o=>{
    await o.call('lapin_brief',{})
    await o.call('lapin_probe',{keys:['W001']})
    return {threadId:'fake',answer:''}
  }),/本地复核工具未完成/)
  await assert.rejects(withCodexPilot({...request,signal:AbortSignal.abort()},async()=>{throw Error()}),/已取消/)
})
