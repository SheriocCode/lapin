import assert from 'node:assert/strict'
import { test } from 'node:test'
import { makeGraph } from '../../ui/src/modules/scan/production/flow/defaults.ts'
import { plan, providers } from '../server/planner.ts'
import { builtin, schedule } from '../server/policy.ts'

const task={provider:'codex' as const,prompt:'识别承重构件与隔断，精度 25 毫米。',allowRemote:true}
const proposal={
  kinds:['wall','column'],densityMm:-1,thicknessMm:-1,toleranceMm:25,
  confidencePct:-1,coveragePct:-1,minLengthM:-1,split:true,orthogonal:false,title:'隔断与柱分组建模',
}

test('Codex only receives the task and lead instructions after consent. Graph decisions remain local.',async()=>{
  const graph=makeGraph(builtin)
  graph.nodes[0].label='PRIVATE_GRAPH_LABEL'
  const before=structuredClone(graph)
  let calls=0
  const client={available:()=>true,plan:async(prompt:string,schema:Record<string,unknown>)=>{
    calls++
    assert.ok(prompt.includes(task.prompt))
    assert.ok(prompt.includes(builtin.find(agent=>agent.id==='lead')!.instructions!))
    assert.ok(!prompt.includes('PRIVATE_GRAPH_LABEL'))
    assert.equal(schema.additionalProperties,false)
    assert.deepEqual(new Set(schema.required as string[]),new Set(Object.keys(proposal)))
    return proposal
  }}
  assert.equal(providers(client)[0].id,'codex')
  await assert.rejects(plan(builtin,{...task,allowRemote:false},client),/发送任务文字/)
  await plan(builtin,{provider:'local',prompt:'只检测墙'},client)
  assert.equal(calls,0)
  const result=await plan(builtin,{...task,graph},client)
  assert.equal(calls,1)
  assert.match(result.planner,/^Codex · /)
  assert.equal(result.title,proposal.title)
  const {queue}=schedule(result.graph,builtin)
  assert.deepEqual(queue.filter(n=>n.type==='filter').map(n=>n.params.kinds),[['wall'],['column']])
  assert.equal(queue.find(n=>n.type==='check')?.params.tolerance,.025)
  assert.equal(queue.at(-1)?.type,'save')
  assert.deepEqual(graph,before)
})

test('Missing CLI, transport errors or malformed plans cannot silently run through a different provider',async()=>{
  const client={available:()=>false,plan:async()=>{throw Error('synthetic failure')}}
  assert.equal(providers(client)[0].id,'local')
  await assert.rejects(plan(builtin,task,client),/未配置/)
  client.available=()=>true
  await assert.rejects(plan(builtin,task,client),/synthetic failure/)
  for (const invalid of [{},{...proposal,approve:true},{...proposal,orthogonal:'false'},{...proposal,kinds:['stairs']},
    {...proposal,toleranceMm:NaN},{...proposal,toleranceMm:500}]) {
    await assert.rejects(plan(builtin,task,{...client,plan:async()=>invalid}),/参数无效|构件类别|容差/)
  }
})

test('Stopping planning prevents both a late proposal and a new turn on an already-cancelled request',async()=>{
  const stop=new AbortController()
  let calls=0
  const client={available:()=>true,plan:async(_prompt:string,_schema:Record<string,unknown>,signal?:AbortSignal)=>{
    calls++
    assert.equal(signal,stop.signal)
    stop.abort()
    return proposal
  }}
  for(let i=0;i<2;i++)
    await assert.rejects(plan(builtin,{...task,signal:stop.signal},client),{name:'AbortError'})
  assert.equal(calls,1)
})
