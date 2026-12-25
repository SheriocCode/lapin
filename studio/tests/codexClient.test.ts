import assert from 'node:assert/strict'
import childProcess, { type SpawnOptions } from 'node:child_process'
import { test, type TestContext } from 'node:test'
import { CodexClient, codexAvailable, findCodex } from '../server/codexClient.ts'
import { Problem } from '../server/policy.ts'

// A real second process exchanges JSON lines without loading a user's Codex profile.
const fake = `
  const { createInterface } = require('node:readline')
  const send = frame => process.stdout.write(JSON.stringify(frame) + '\\r\\n')
  let initialized = false, answers = []
  createInterface({ input: process.stdin }).on('line', line => {
    const { id, method, params, result, error } = JSON.parse(line)
    const reply = result => send({id, result})
    if (method === 'initialize') {
      if (params.capabilities.experimentalApi) reply({})
    } else if (method === 'initialized') initialized = true
    else if (method === 'config/read' && initialized) reply({config:{mcp_servers:{example:{enabled:true}}}})
    else if (method === 'thread/start' || method === 'thread/resume') reply(params)
    else if (method === 'turn/start') {
      send({method:'turn/started',params:{turn:{id:'test'}}})
      const methods = ['item/tool/call','item/tool/call','item/tool/call','item/commandExecution/requestApproval',
        'item/fileChange/requestApproval','item/permissions/requestApproval','mcpServer/elicitation/request','unknown']
      for (const [i,method] of methods.entries()) send({id:'req'+i,method,params:{tool:'lapin_'+i}})
      reply(params)
    } else if (!method) {
      answers.push([id,result ?? error])
      if (answers.length === 8) send({method:'done',params:Object.fromEntries(answers)})
    } else if (method === 'fail') send({id,error:{code:-32602,message:'private-data'}})
    else if (method === 'exit') process.exit(42)
    else if (method === 'bad') process.stdout.write('invalid JSON\\n')
    else if (method === 'echo') setTimeout(() => reply(params.value),params.delay)
  })
`

function fixture(t: TestContext) {
  const saved = process.env
  process.env = { ...saved, STUDIO_CODEX_BIN: process.execPath, STUDIO_API_KEY: 'test', CODEX_THREAD_ID: 'test' }
  t.after(() => { process.env = saved })
  const spawn = childProcess.spawn
  t.mock.method(childProcess, 'spawn', (cmd: string, args: string[], opts: SpawnOptions) => {
    assert.equal(cmd, process.execPath)
    assert.deepEqual(args.slice(0,3), ['app-server','--listen','stdio://'])
    assert.equal(opts.env?.STUDIO_API_KEY, undefined)
    assert.equal(opts.env?.CODEX_THREAD_ID, undefined)
    assert.equal(opts.shell, undefined)
    assert.equal(opts.windowsHide, true)
    for (const name of ['shell_tool', 'unified_exec', 'hooks', 'apps', 'plugins'])
      assert.ok(args.includes('features.' + name + '=false'))
    return spawn(cmd, ['-e', fake], opts)
  })
  const events: string[] = [], calls: string[] = [], exits: Error[] = []
  let finish!: (result: Record<string, any>) => void
  const done = new Promise<Record<string, any>>(resolve => { finish = resolve })
  const client = new CodexClient(process.cwd(), (method, params) => {
    events.push(method)
    if (method === 'done') finish(params)
  }, async (p,attach) => {
    calls.push(p.tool)
    if (p.tool === 'lapin_1') throw new Problem('尺寸无效')
    if (p.tool === 'lapin_2') throw new Error('private-data')
    attach?.('data:image/png;base64,TEST')
    return '墙体已定位'
  }, error => exits.push(error))
  t.after(() => client.close())
  return { client, events, calls, exits, done }
}

test('Codex uses only the configured native executable and refuses missing overrides', t => {
  const {client} = fixture(t)
  assert.equal(findCodex(), process.execPath)
  assert.equal(codexAvailable(), true)
  process.env.STUDIO_CODEX_BIN = 'relative/codex'
  assert.equal(codexAvailable(), false)
  return assert.rejects(client.start(), /找不到 Codex CLI/)
})

test('Codex routes tool calls, declines approvals, and isolates new and resumed threads', {timeout:8000}, async t => {
  const { client, events, calls, exits, done } = fixture(t)
  await client.start()
  for (const method of ['thread/start', 'thread/resume']) {
    const request = await client.request(method, { cwd: 'elsewhere', sandbox: 'workspace-write' })
    assert.equal(request.cwd, process.cwd())
    assert.equal(request.sandbox, 'read-only')
    assert.equal(request.approvalPolicy, 'never')
    assert.deepEqual(request.config.mcp_servers, {example:{enabled:false}})
  }
  const turn = await client.request('turn/start', {})
  assert.deepEqual(turn.environments, [])
  assert.deepEqual(turn.sandboxPolicy, {type:'readOnly', networkAccess:false})
  const replies = await done
  assert.deepEqual(events, ['turn/started','done'])
  assert.deepEqual(calls, ['lapin_0','lapin_1','lapin_2'])
  assert.deepEqual(replies.req0, {success:true,contentItems:[{type:'inputText',text:'墙体已定位'},{type:'inputImage',imageUrl:'data:image/png;base64,TEST'}]})
  assert.deepEqual(replies.req1, {success:false,contentItems:[{type:'inputText',text:'尺寸无效'}]})
  assert.equal(replies.req2.success, false)
  assert.doesNotMatch(JSON.stringify(replies), /private-data/)
  assert.equal(replies.req3.decision,'decline')
  assert.equal(replies.req4.decision,'decline')
  assert.deepEqual(replies.req5.permissions,{})
  assert.equal(replies.req6.action,'decline')
  assert.equal(replies.req7.code,-32601)
  client.close()
  client.close()
  assert.deepEqual(exits, [])
})

test('Codex correlates concurrent responses, masks server errors and cancels outstanding calls', async t => {
  const { client } = fixture(t)
  await client.start()
  const pair = await Promise.all([client.request('echo',{delay:30,value:'a'}),client.request('echo',{delay:0,value:'b'})])
  assert.deepEqual(pair,['a','b'])
  await assert.rejects(client.request('fail',{}), (e:Error) => /32602/.test(e.message) && !/private-data/.test(e.message))
  const pending = client.request('hang',{})
  client.close()
  await assert.rejects(pending, /已关闭/)
  await assert.rejects(client.request('echo', {}), /未连接/)
})

for (const method of ['exit', 'bad']) {
  test('Codex rejects pending requests once on ' + method, async t => {
    const { client, exits } = fixture(t)
    await client.start()
    const pending = client.request('hang',{})
    await Promise.all([assert.rejects(pending), assert.rejects(client.request(method,{}))])
    assert.equal(exits.length,1)
  })
}
