import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { plan } from '../server/planner.ts'
import { builtin, schedule, validateChanges } from '../server/policy.ts'
import { permissionConfig } from '../server/opencode.ts'
import { reviewProposal } from '../server/review.ts'
import { evaluate } from '../server/run.ts'
import { makeGraph } from '../../ui/src/modules/scan/production/flow/defaults.ts'
import type { Run, Candidate } from '../../ui/src/modules/scan/production/types.ts'

const local=(prompt:string)=>plan(builtin,{provider:'local',prompt})
test('分开筛选建筑与结构时保留参数、权限、单位及原图',async()=>{
  const graph=makeGraph(builtin)
  const original=structuredClone(graph)
  const proposal=await plan(builtin,{provider:'local',graph,prompt:
    '墙、门窗、洞口、楼板、梁柱分别筛选，单面墙厚度 24 厘米，偏差阈值 0.035 米，最短墙长 550 mm，覆盖率至少 30%，置信度 0.6，体素 25mm，正交。'})
  const {queue}=schedule(proposal.graph,builtin)
  assert.equal(queue.length,9)
  assert.deepEqual(graph,original)
  const filters=queue.filter(n=>n.type==='filter')
  assert.deepEqual(filters.map(n=>n.agent),['architect','structure'])
  assert.deepEqual(filters[0].params.kinds,['wall','slab','door','window','opening'])
  assert.deepEqual(filters[1].params.kinds,['column','beam'])
  assert.ok(filters.every(n=>n.params.minConfidence===.6&&n.params.minLength===.55))
  const params=(key:string)=>queue.find(n=>n.type===key)!.params
  assert.equal(params('detect').density,.025)
  assert.equal(params('detect').manhattan,true)
  assert.equal(params('build').thickness,.24)
  assert.equal(params('check').tolerance,.035)
  assert.equal(params('check').minCoverage,.3)
  assert.equal(queue.at(-1)?.type,'save')
})
test('范围限制、排除项和宿主墙处理不会被其它尺寸文字覆盖',async()=>{
  const types=async(text:string)=>(await local(text)).graph.nodes.find(n=>n.type==='detect')!.params.kinds
  assert.deepEqual(await types('只识别梁、柱，墙厚 180 mm'),['column','beam'])
  assert.deepEqual(await types('墙和门不要窗'),['wall','door'])
  assert.deepEqual(await types('只建模门窗'),['wall','door','window'])
  assert.deepEqual(await types('walls and slabs except windows'),['wall','slab'])
  assert.deepEqual(await types('只做柱，排除梁和墙'),['column'])
  await assert.rejects(local('只建门窗，不做墙'),/宿主/)
  await assert.rejects(local('仅识别风管'),/尚未接入/)
  await assert.rejects(local('墙体偏差 500mm'),/容差/)
  await assert.rejects(local('单面墙厚 2.5cm'),/墙厚/)
  await assert.rejects(plan(builtin,{provider:'opencode',prompt:'仅提取梁柱'}),/发送任务文字|未配置/)
})
test('复测证据传入审查，与原生构件、警告和重叠关联保持一致',()=>{
  const c={key:'S001',id:'c1',kind:'slab',confidence:.85,area:120} as Candidate
  const item=evaluate(c,{id:'g1',kind:'slab',key:'S001',deviation:{coverage:.92,p95:.015,points:850},
    overlapKeys:['S002'],warnings:['楼板实体重叠'],evidence:{assumedThickness:true,overlapArea:90,overlapRatio:.75}},
    {tolerance:.03,minCoverage:.25})
  assert.deepEqual(item.overlapKeys,['S002'])
  assert.equal(item.evidence?.overlapArea,90)
  assert.equal(item.modelId,'g1')
  assert.ok(item.issues.includes('楼板实体重叠'))
  assert.throws(()=>validateChanges({S001:{thickness:1.6}}),/墙厚/)
})
test('无效范围和遗失角色在调用模型前被拒绝',async()=>{
  const r={graph:makeGraph(builtin),agents:builtin,elements:[{key:'W001',kind:'wall'}]} as Run
  await assert.rejects(reviewProposal(r,{prompt:'复测',selected:['S002']}),/选中构件已变化/)
  await assert.rejects(reviewProposal(r,{prompt:'复测',selected:['W001'],agent:'missing'}),/找不到该角色/)
  await assert.rejects(reviewProposal({...r,elements:Array(101).fill(r.elements[0])},{prompt:'复测'}),/100/)
})
test('OpenCode 使用限定工具且没有文件、命令或合入权限',()=>{
  const cfg=permissionConfig('test')
  assert.equal(cfg.share,'disabled')
  assert.deepEqual(cfg.permissions[0],{action:'*',resource:'*',effect:'deny'})
  assert.deepEqual(cfg.permissions.filter(p=>p.effect==='allow').map(p=>p.action),
    ['lapin_brief','lapin_evidence','lapin_submit_plan','lapin_submit_revision'])
  assert.deepEqual(cfg.agents['lapin-studio'].permissions,cfg.permissions)
  assert.deepEqual(Object.keys(cfg.mcp.servers),['lapin'])
})

// Exercise the actual stdio tool server. No installation, provider or API credential is used.
type Call=[string,Record<string,unknown>?]
function mcp(type:'plan'|'review',calls:Call[],canPropose=true) {
  const dir=mkdtempSync(join(tmpdir(),'lapin-mcp-test-'))
  try {
    const context={assignment:'合成房间',canPropose,elements:[{key:'W001',kind:'wall',baseM:0,topM:3,
      measuredPointCount:144,modelThicknessM:.2,thicknessSource:'模型假设，未实测',issues:['单面观测']}]}
    writeFileSync(join(dir,'request.json'),JSON.stringify({type,context}))
    const request=[
      {method:'initialize',params:{protocolVersion:'2025-03-26'}},
      {method:'tools/list',params:{}},
      ...calls.map(([name,args])=>({method:'tools/call',params:{name,arguments:args??{}}})),
    ].map((m,id)=>JSON.stringify({jsonrpc:'2.0',id,...m})).join('\n')+'\n'
    const out=spawnSync(process.execPath,[join(import.meta.dirname,'../opencode-tools.mjs'),dir],
      {input:request,encoding:'utf8',windowsHide:true,timeout:12000})
    assert.equal(out.status,0,out.stderr)
    const response=out.stdout.trim().split('\n').map(s=>JSON.parse(s))
    assert.equal(response.length,calls.length+2)
    assert.equal(response[0].result.serverInfo.name,'lapin')
    const file=join(dir,'proposal.json')
    return {names:response[1].result.tools.map((t:{name:string})=>t.name),
      answers:response.slice(2).map(t=>t.result),proposal:existsSync(file)?JSON.parse(readFileSync(file,'utf8')):null}
  } finally {rmSync(dir,{recursive:true,force:true,maxRetries:5})}
}
test('规划 MCP 只接受读过任务、范围内的单次提案，拒绝越界值和发布请求',()=>{
  const valid={title:'提取墙体',kinds:['wall'],thicknessMm:200}
  const {names,answers,proposal}=mcp('plan',[
    ['submit_plan',valid],['brief'],['publish'],['submit_plan',{...valid,approve:true}],
    ['submit_plan',{...valid,thicknessMm:2}],['submit_plan',{...valid,split:'true'}],['submit_plan',valid],
    ['submit_plan',{...valid,thicknessMm:400}],
  ])
  assert.deepEqual(names,['brief','submit_plan'])
  assert.equal(answers[0].isError,true)
  assert.ok(answers.slice(2,6).every(a=>a.isError))
  assert.equal(answers[6].isError,false)
  assert.deepEqual(proposal,valid)
})
test('会审必须先读取选中构件的点云依据，模型不得代替人审批或超出角色权限',()=>{
  const valid={comment:'建议按已确认的厚度修改。',changes:[{key:'W001',thicknessMm:250}]}
  const prefix:Call[]=[['brief'],['submit_revision',valid],['evidence',{keys:['W999']}],['evidence',{keys:['W001']}]]
  const {names,answers,proposal}=mcp('review',[...prefix,
    ['submit_revision',{...valid,comment:'实测厚度为 200mm。'}],
    ['submit_revision',{...valid,changes:[{key:'W001',topMm:-1}]}],
    ['submit_revision',{...valid,changes:[{key:'W001',kind:'door'}]}],
    ['submit_revision',{...valid,changes:[{key:'W001',approve:true}]}],
    ['submit_revision',{...valid,changes:[{key:'W002',omit:true}]}],
    ['submit_revision',valid]])
  assert.deepEqual(names,['brief','evidence','submit_revision'])
  assert.equal(JSON.parse(answers[0].content[0].text).elements[0].measuredPointCount,undefined)
  assert.equal(JSON.parse(answers[3].content[0].text)[0].measuredPointCount,144)
  assert.ok([1,2,4,5,6,7,8].every(i=>answers[i].isError))
  assert.equal(answers.at(-1).isError,false)
  assert.deepEqual(proposal,valid)
  const limited=mcp('review',[...prefix,['submit_revision',valid],['submit_revision',{comment:'建议补测。',changes:[]}]],false)
  assert.ok(limited.answers[4].isError)
  assert.deepEqual(limited.proposal.changes,[])
})
