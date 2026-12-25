import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { test } from 'node:test'
import { runPilot, withPilotTools } from '../server/pilot.ts'
import { Problem } from '../server/policy.ts'

type Request = Parameters<typeof withPilotTools>[0]
type Client = Parameters<typeof withPilotTools>[1]
type Call = [string,Record<string,unknown>?]
const summary = '墙顶偏差待人工复核。'
const finish:Call = ['finish',{summary}]
const probe = (...keys:string[]):Call => ['probe',{keys}]
const trial = (...optionIds:string[]):Call => ['trial',{optionIds,reason:'墙顶超出点云边缘。'}]
const targets = ['W001','W002'].map(key => ({key,kind:'wall',issues:['墙顶偏高'],canEdit:true}))
const evidence:Request['call'] = async (name,input) => {
  if (name === 'probe') return input.keys!.map(key => ({key,points:140,summary:'墙顶超出点云边缘。',
    options:[1,2].map(i => ({id:key+'-'+i,targets:[key]}))}))
  if (name === 'trial') return {tested:input.optionIds}
  return {accepted:false,reason:'覆盖率下降。'}
}

// Drive the actual MCP executable instead of OpenCode. The server and
// subprocess share only a fresh named pipe and never use a model provider.
function fixture(calls:Call[], expectedErrors:number[] = []) {
  const dirs:string[] = []
  const client:Client = async (cfg,cwd) => {
    dirs.push(cwd)
    assert.equal(cfg.snapshots,false)
    assert.equal(cfg.share,'disabled')
    assert.deepEqual(cfg.permissions[0],{action:'*',resource:'*',effect:'deny'})
    assert.deepEqual(cfg.agents['lapin-pilot'].permissions,cfg.permissions)
    assert.deepEqual(cfg.permissions.slice(1).map(p => p.action),
      ['lapin_brief','lapin_probe','lapin_trial','lapin_compare','lapin_finish'])
    const [exe,...args] = cfg.mcp.servers.lapin.command
    const child = spawn(exe,args,{cwd,windowsHide:true,timeout:8000,stdio:'pipe'})
    let output = ''
    child.stdout.on('data',chunk => { output += chunk })
    child.stderr.resume()
    const requests = [
      {method:'initialize',params:{protocolVersion:'2025-03-26'}},
      {method:'tools/list',params:{}},
      ...calls.map(([name,input]) => ({method:'tools/call',params:{name,arguments:input ?? {}}})),
    ]
    child.stdin.end(requests.map((r,id) => JSON.stringify({id,jsonrpc:'2.0',...r}) + '\n').join(''))
    const [code] = await once(child,'close')
    assert.equal(code,0)
    const replies = output.trim().split('\n').map(line => JSON.parse(line))
    assert.deepEqual(replies.map(r => r.id),requests.map((_,i) => i))
    assert.deepEqual(replies[1].result.tools.map((t:{name:string}) => t.name),['brief','probe','trial','compare','finish'])
    assert.deepEqual(replies.slice(2).flatMap((r,i) => r.result.isError ? [i] : []),expectedErrors)
    return 'ses_offline'
  }
  return async (overrides:Partial<Request> = {}) => {
    try {
      return await withPilotTools({brief:{targets},call:evidence,signal:AbortSignal.timeout(10000),...overrides},client)
    } finally {
      for (const dir of dirs) assert.ok(!existsSync(dir))
    }
  }
}

test('分批检查，首轮被拒后选择不同选项，逐轮比较，只交接事实摘要',async () => {
  const keys = Array.from({length:9},(_,i) => 'W00' + (i+1))
  const calls:Call[] = [['brief'],probe(...keys.slice(0,8)),probe(keys[8]),
    trial('W001-1','W002-1'),['compare'],trial('W001-2'),['compare'],finish]
  const local:string[] = []
  const result = await fixture(calls)({
    brief:{targets:keys.map(key => ({key,canEdit:true})),maxTrials:2},
    call:async (name,input) => {
      local.push(name)
      return evidence(name,input)
    },
  })
  assert.deepEqual(result,{summary,session:'ses_offline',trace:calls.map(([name]) => name)})
  assert.deepEqual(local,['probe','probe','trial','compare','trial','compare'])
})

test('拒绝任意路径、越界、未读取或冲突的试修，试修后必须比较，交接不可发布或重放',async () => {
  const calls:Call[] = [
    probe('W001'),['brief',{path:'x'}],['brief'],['publish'],probe('W999'),probe('W001','W001'),
    trial('W001-1'),probe('W001'),trial('W002-1'),trial('W001-1','W001-2'),finish,probe('W002'),
    trial('W002-1'),finish,['compare'],trial('W001-1'),['finish',{summary:'已发布。'}],finish,finish,
  ]
  const seen:string[] = []
  const result = await fixture(calls,[0,1,3,4,5,6,8,9,10,13,15,16,18])({
    brief:{targets,maxTrials:1},
    call:async (name,input) => {
      seen.push(name)
      return evidence(name,input)
    },
  })
  assert.deepEqual(seen,['probe','probe','trial','compare'])
  assert.deepEqual(result.trace,['brief',...seen,'finish'])
})

test('独立并发会话不共享证据，可直接交接没有可靠修复选项的构件',async () => {
  await Promise.all(targets.map(async target => {
    const result = await fixture([['brief'],probe(target.key),trial(target.key+'-1'),finish],[2])({
      brief:{targets:[target]},call:async () => [{key:target.key,options:[]}],
    })
    assert.deepEqual(result.trace,['brief','probe','finish'])
  }))
})

test('只读目标和再次取证时已失效的选项均不能试修',async () => {
  let probes = 0
  const result = await fixture([['brief'],probe('W001','W002'),trial('W001-1'),probe('W002'),trial('W002-1'),finish],[2,4])({
    brief:{targets:[{...targets[0],canEdit:false},targets[1]]},
    call:async (name,input) => {
      assert.equal(name,'probe')
      return ++probes === 1 ? evidence(name,input) : [{key:'W002',options:[]}]
    },
  })
  assert.deepEqual(result.trace,['brief','probe','probe','finish'])
})

test('中断进行中的本地调用时，关闭 stdio 进程和临时目录，不再进入后续工具',async () => {
  const controller = new AbortController()
  const calls:string[] = []
  const invoke = fixture([['brief'],probe('W001'),trial('W001-1')])
  await assert.rejects(invoke({signal:controller.signal,call:async name => {
    calls.push(name)
    controller.abort()
    return new Promise(() => {})
  }}), err => err instanceof Problem && err.status === 499)
  assert.deepEqual(calls,['probe'])
  await assert.rejects(runPilot({brief:{targets},signal:controller.signal,call:evidence}),/已取消/)
})

test('证据与请求不一致、输出过长、未交接、错误轮数均安全停止',async () => {
  const invoke = fixture([['brief'],probe('W001')])
  await assert.rejects(invoke({call:async () => [{key:'W002'}]}),/证据与当前目标不匹配/)
  await assert.rejects(invoke({call:async () => [{key:'W001',summary:'X'.repeat(40000)}]}),/证据过长/)
  await assert.rejects(invoke(),/未提交/)
  await assert.rejects(invoke({brief:{targets,maxTrials:4}}),/轮数/)
})
