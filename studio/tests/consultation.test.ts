import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { makeGraph } from '../../ui/src/modules/scan/production/flow/defaults.ts'
import type { Run } from '../../ui/src/modules/scan/production/types.ts'
import { builtin } from '../server/policy.ts'

// Isolate the fixed consultation home before loading the server modules. Calls
// use the production MCP endpoint over stdio; there is no provider or network.
const tmp=mkdtempSync(join(tmpdir(),'lapin-consultation-'))
after(()=>rmSync(tmp,{recursive:true,force:true,maxRetries:5}))
const previous=process.env.LAPIN_STUDIO_HOME
process.env.LAPIN_STUDIO_HOME=tmp
const {consult}=await import('../server/opencode.ts')
const {reviewProposal}=await import('../server/review.ts')
const {home}=await import('../server/native.ts')
assert.equal(home,tmp)
if(previous===undefined)delete process.env.LAPIN_STUDIO_HOME
else process.env.LAPIN_STUDIO_HOME=previous

type Call=[string,Record<string,unknown>?]
function mcp(dir:string,calls:Call[]){
  const input=[{method:'tools/list',params:{}},...calls.map(([name,args])=>({
    method:'tools/call',params:{name,arguments:args??{}},
  }))].map((item,id)=>JSON.stringify({jsonrpc:'2.0',id,...item})).join('\n')+'\n'
  const out=spawnSync(process.execPath,[join(import.meta.dirname,'../opencode-tools.mjs'),dir],
    {input,windowsHide:true,encoding:'utf8',timeout:12000})
  assert.equal(out.status,0,out.stderr)
  const [list,...results]=out.stdout.trim().split('\n').map(s=>JSON.parse(s).result)
  assert.equal(results.length,calls.length)
  assert.ok(results.every(Boolean))
  return {tools:list.tools,results}
}
function fixture(){
  return {graph:makeGraph(builtin),agents:builtin,status:'review',draftHash:'draft-1',changes:{},
    audit:{verified:true,observations:[],trials:[],findings:[]},
    elements:[
      {kind:'slab',key:'S001',issues:['仅见上表面'],assumedThickness:true,thickness:.18,coverage:.84,
        outline:[[0,0],[8,0],[8,5],[0,5]],evidence:{outlineEdges:4,shortestEdge:5,profile:'不发送'}},
      {kind:'wall',key:'W001',issues:[],base:0,top:3},
    ]} as unknown as Run
}
const selected={prompt:'板边需要规整吗？',selected:['S001']}
const inspect:Call[]=[['brief'],['evidence',{keys:['S001']}]]
const submit=(changes?:unknown[],comment='请先试算并核对轮廓。'):Call=>['submit_revision',{comment,changes}]
const slab={key:'S001',regularize:true}

test('三方会审仅重试已经取证却未提交的角色，沿用授权范围、重新取证并保留真实调用顺序',async()=>{
  const r=fixture()
  const attempts:Record<string,number>={}
  const requests=new Map<string,string>()
  const dirs=new Set<string>()
  const results=await Promise.all(['survey','architect','quality'].map(agent=>reviewProposal(r,{...selected,agent},async(dir,message,timeout)=>{
    const count=attempts[agent]=(attempts[agent]||0)+1
    assert.ok(timeout>0&&timeout<=150000)
    assert.ok(!dirs.has(dir))
    dirs.add(dir)
    const request=readFileSync(join(dir,'request.json'),'utf8')
    assert.doesNotMatch(request,/"outline"|不发送|W001/)
    const {context}=JSON.parse(request)
    assert.equal(context.elements[0].canRegularize,agent!=='survey')
    assert.equal(context.elements[0].evidence.outlineEdges,4)
    if(count===1)requests.set(agent,request)
    else {
      assert.equal(request,requests.get(agent))
      assert.match(message,/上次已取证/)
    }
    const cfg=JSON.parse(readFileSync(join(dir,'opencode.json'),'utf8'))
    assert.deepEqual(cfg.permissions.map((p:{action:string})=>p.action),['*','lapin_brief','lapin_evidence','lapin_submit_revision'])
    const calls:Call[]=agent==='survey'&&count===1?inspect:[...inspect,
      agent==='architect'?submit([{...slab,comment:'outlineEdges 为 4'}]):
        submit(undefined,'S001 的 coverage 为 84%。\\nmodelThicknessM 为 0.18 m，需补测。')]
    const {tools,results}=mcp(dir,calls)
    assert.ok(results.every(t=>!t.isError))
    const schema=tools.at(-1).inputSchema.properties.changes
    assert.equal(schema.maxItems,agent==='survey'?0:1)
    assert.equal(!!schema.items.properties.regularize,agent!=='survey')
    assert.equal(schema.items.properties.thicknessMm,undefined)
    return {session:'ses_'+agent+'_'+count}
  })))
  assert.deepEqual(attempts,{survey:2,architect:1,quality:1})
  const [survey,architect,quality]=results
  assert.equal(survey.session,'ses_survey_2')
  assert.deepEqual(survey.trace,['brief','evidence','brief','evidence','submit_revision'])
  assert.deepEqual(quality.trace,['brief','evidence','submit_revision'])
  assert.deepEqual(survey.changes,{})
  assert.equal(survey.answer,'S001 的覆盖率为 84%。\n模型厚度为 0.18 m，需补测。')
  assert.deepEqual(architect.changes,{S001:{regularize:true,comment:'轮廓边数为 4'}})
  assert.deepEqual(r.changes,{})
})

test('板边请求须独立、显式、已取证，拒绝越权坐标、虚假开关和额外尺寸',async()=>{
  const response=await reviewProposal(fixture(),{prompt:'试算板边',agent:'architect'},async dir=>{
    const invalid=[{...slab,regularize:false},{...slab,regularize:'true'},{...slab,topMm:200},
      {...slab,outline:[[0,0],[2,2]]},{...slab,omit:true},{...slab,key:'W001'},{...slab,key:'S002'}]
    const {results}=mcp(dir,[['brief'],['evidence',{keys:['W001']}],submit([slab]),
      ['evidence',{keys:['S001']}],...invalid.map(e=>submit([e])),submit([slab]),submit([])])
    assert.ok(results[2].isError)
    assert.ok(results.slice(4,-2).every(t=>t.isError))
    assert.equal(results.at(-2).isError,false)
    assert.equal(results.at(-1).isError,true)
    const audit=readFileSync(join(dir,'events.jsonl'),'utf8')
    assert.doesNotMatch(audit,/S001|outline|W001|试算并核对/)
    assert.match(audit,/不接受轮廓坐标/)
    return {}
  })
  assert.deepEqual(response.changes,{S001:{regularize:true}})
})

test('只读、人工核对、未核验、已规整和试算失败的楼板不提供规整操作，不重发校验错误',async()=>{
  const r=fixture()
  for(const patch of [
    {manual:true},{inspections:{S001:{time:1,note:'保留'}}},{audit:undefined},
    {changes:{S001:{regularize:true}}},{slabTrials:[{key:'S001',baseHash:r.draftHash,status:'blocked'}]},
  ]){
    let attempts=0
    await assert.rejects(reviewProposal({...r,...patch} as Run,selected,async dir=>{
      attempts++
      const {tools}=mcp(dir,[...inspect,submit([slab])])
      assert.equal(tools.at(-1).inputSchema.properties.changes.items.properties.regularize,undefined)
      return {}
    }),/仅可答复|允许规整/)
    assert.equal(attempts,1)
  }
})

test('普通文本和缺失核验记录的文件不能充当授权修改，已提交答复可在进程中断后取回',async()=>{
  const r=fixture()
  let attempts=0
  await assert.rejects(reviewProposal(r,selected,async dir=>{
    attempts++
    mcp(dir,inspect)
    return {session:'ses_text',text:JSON.stringify({comment:'建议修改',changes:[slab]})}
  }),/已自动重试一次.*已取证但未提交/)
  assert.equal(attempts,2)
  await assert.rejects(reviewProposal(r,selected,async dir=>{
    mcp(dir,inspect)
    writeFileSync(join(dir,'proposal.json'),JSON.stringify({comment:'建议修改',changes:[slab]}))
    return {}
  }),/缺少完整的工具核验记录/)
  const answer=await reviewProposal(r,selected,async dir=>{
    mcp(dir,[...inspect,submit([])])
    return {failure:'模型请求超时'}
  })
  assert.equal(answer.answer,'请先试算并核对轮廓。')
  assert.deepEqual(answer.changes,{})
})

test('区分工具未连、未取证、请求超时和草稿变化，均不重复请求',async()=>{
  const r=fixture()
  let attempts=0
  await assert.rejects(reviewProposal(r,selected,async()=>{attempts++;return {}}),/未读取任务/)
  await assert.rejects(reviewProposal(r,selected,async dir=>{attempts++;mcp(dir,[['brief']]);return {}}),/未读取构件复测依据/)
  await assert.rejects(reviewProposal(r,selected,async dir=>{attempts++;mcp(dir,inspect);return {failure:'模型请求超时'}}),/请求超时/)
  await assert.rejects(reviewProposal(r,selected,async dir=>{
    attempts++
    mcp(dir,[...inspect,submit([slab])])
    r.draftHash='draft-2'
    return {}
  }),/草稿已变化/)
  assert.equal(attempts,4)
})

test('规划工具独立于会审，仍使用现有的任务与提交契约',async()=>{
  const value={title:'检查楼板',kinds:['slab']}
  const plan=await consult('plan',{assignment:'合成测试'},async dir=>{
    const {tools}=mcp(dir,[['brief'],['submit_plan',value]])
    assert.deepEqual(tools.map((t:{name:string})=>t.name),['brief','submit_plan'])
    return {session:'ses_plan'}
  })
  assert.deepEqual(plan,{...value,session:'ses_plan',trace:['brief','submit_plan']})
})
