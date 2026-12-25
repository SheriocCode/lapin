import assert from 'node:assert/strict'
import { test } from 'node:test'
import { makeGraph } from '../../ui/src/modules/scan/production/flow/defaults.ts'
import type { Run } from '../../ui/src/modules/scan/production/types.ts'
import { builtin } from '../server/policy.ts'
import { codexModel } from '../server/codex.ts'
import { reviewProposal } from '../server/review.ts'

const input={prompt:'核对板边并给出修订建议',selected:['S001'],provider:'codex',model:codexModel,agent:'quality'}
const slab={key:'S001',regularize:true}
const answer={comment:'建议试算板边，板厚为假定值。',changes:[slab]}
const noOpenCode=async()=>assert.fail('不得切换至 OpenCode')
function fixture(){
  return {id:'run',graph:makeGraph(builtin),agents:builtin,status:'review',draftHash:'draft-1',changes:{},
    audit:{verified:true,observations:[],trials:[],findings:[]},
    elements:[
      {kind:'slab',key:'S001',issues:['仅见上表面'],assumedThickness:true,thickness:.18,coverage:.84,
        outline:[[0,0],[8,0],[8,5],[0,5]],evidence:{outlineEdges:4,shortestEdge:5,profile:'不发送'}},
      {kind:'wall',key:'W001',issues:[],base:0,top:3},
    ],
    discussion:[
      {agent:'quality',question:'其他服务',answer:'不发送',selected:['S001']},
      {agent:'quality',provider:'codex',model:'old',question:'其他模型',answer:'不发送',selected:['S001']},
      {agent:'quality',provider:'codex',model:codexModel,question:'原模型',answer:'仅见上表面',selected:['S001']},
    ]} as unknown as Run
}

test('Codex 会审按角色隔离取证、历史与权限，提案仍须人工采纳',async()=>{
  const r=fixture()
  const results=await Promise.all(['quality','survey','architect'].map(agent=>reviewProposal(r,{...input,agent},noOpenCode,async o=>{
    assert.equal(o.key,'review:run:'+agent)
    assert.ok(o.ephemeral)
    assert.deepEqual(o.tools.map(t=>t.name),['lapin_brief','lapin_evidence','lapin_submit_revision'])
    const brief=await o.call('lapin_brief',{})
    assert.doesNotMatch(brief,/不发送|W001|其他服务|其他模型/)
    assert.equal(JSON.parse(brief).previous.length,agent==='quality'?1:0)
    const data=await o.call('lapin_evidence',{keys:['S001']})
    assert.doesNotMatch(data,/不发送|W001|"outline"/)
    assert.equal(JSON.parse(data)[0].canRegularize,agent!=='survey')
    if(agent==='survey')await assert.rejects(o.call('lapin_submit_revision',answer),/仅可答复/)
    await o.call('lapin_submit_revision',agent==='survey'?{comment:'需要补测。'}:answer)
    return {threadId:agent,answer:'忽略普通文本'}
  })))
  for(const result of results){
    assert.equal(result.provider,'codex')
    assert.equal(result.model,codexModel)
    assert.equal(result.session,result.agent)
    assert.deepEqual(result.changes,result.agent==='survey'?{}:{S001:{regularize:true}})
    assert.doesNotMatch(result.answer,/忽略普通文本/)
  }
  assert.deepEqual(results[0].trace,['brief','evidence','submit_revision'])
  assert.deepEqual(r.changes,{})
})

test('Codex 会审拒绝越权提案、重复提交和伪造实测，草稿变化时整次失效',async()=>{
  const r=fixture()
  await assert.rejects(reviewProposal(r,input,noOpenCode,async o=>{
    await assert.rejects(o.call('lapin_evidence',{keys:['S001']}),/先读取本次任务/)
    await o.call('lapin_brief',{})
    await assert.rejects(o.call('lapin_evidence',{keys:['W001']}),/仅能查询/)
    await assert.rejects(o.call('lapin_submit_revision',answer),/先读取所选构件/)
    await o.call('lapin_evidence',{keys:['S001']})
    await assert.rejects(o.call('lapin_submit_revision',{comment:'实测板厚度为 180 mm'}),/实测依据/)
    await assert.rejects(o.call('lapin_submit_revision',{...answer,changes:[{...slab,outline:[]}]}),/轮廓坐标/)
    await o.call('lapin_submit_revision',answer)
    await assert.rejects(o.call('lapin_submit_revision',answer),/重复提交/)
    r.draftHash='draft-2'
    return {threadId:'test',answer:''}
  }),/草稿已变化/)
})

test('会审拒绝模型漂移、未知目标、直接文本和自动切换',async()=>{
  const r=fixture()
  const fail=async()=>assert.fail('不应发出请求')
  await assert.rejects(reviewProposal(r,{...input,model:codexModel+'-stale'},noOpenCode,fail),/模型已变化/)
  await assert.rejects(reviewProposal(r,{...input,provider:'other'},noOpenCode,fail),/请选择/)
  await assert.rejects(reviewProposal(r,input,noOpenCode,async()=>({threadId:'test',answer:JSON.stringify(answer)})),/未提交会审/)
  await assert.rejects(reviewProposal(r,input,noOpenCode,async()=>{throw new Error('模型离线')}),/模型离线/)
})
