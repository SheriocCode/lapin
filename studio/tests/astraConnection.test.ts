import assert from 'node:assert/strict'
import childProcess, { type SpawnOptions } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { test, type TestContext } from 'node:test'
import { createConnectionCheck } from '../server/astraConnection.ts'
import { codexEffort, codexModel } from '../server/codex.ts'

function fixture(t: TestContext, mode = 'chatgpt') {
  const saved = process.env
  process.env = { STUDIO_CODEX_BIN: process.execPath, STUDIO_API_KEY: 'private',
    SYSTEMROOT: saved.SYSTEMROOT, TEMP: saved.TEMP, TMP: saved.TMP, TMPDIR: saved.TMPDIR }
  t.after(() => { process.env = saved })
  const spawn = childProcess.spawn
  const dirs: string[] = []
  const frames: { method: string, params: unknown }[] = []
  const closed: Promise<void>[] = []
  t.mock.method(childProcess, 'spawn', (cmd: string, args: string[], options: SpawnOptions) => {
    assert.equal(cmd, process.execPath)
    assert.deepEqual(args.slice(0, 3), ['app-server', '--listen', 'stdio://'])
    assert.ok(args.includes('features.shell_tool=false'))
    assert.ok(args.includes('analytics.enabled=false'))
    assert.equal(options.env?.STUDIO_API_KEY, undefined)
    const cwd = String(options.cwd)
    assert.notEqual(cwd, process.cwd())
    assert.deepEqual(readdirSync(cwd), [])
    dirs.push(cwd)
    const child = spawn(cmd, ['-e', `
      const mode = ${JSON.stringify(mode)}
      const send = value => console.log(JSON.stringify(value))
      require('node:readline').createInterface({input:process.stdin}).on('line', line => {
        const {id, method} = JSON.parse(line)
        if (mode === 'timeout') return setInterval(() => {}, 1000)
        if (mode === 'exit') process.exit(1)
        if (mode === 'bad') return console.log('private')
        if (method === 'initialize') return send({id,result: mode === 'invalid' ? {} :
          {userAgent: mode === 'unsafe' ? 'lapin_studio/private' : 'lapin_studio/0.123.4 (private)'}})
        if (method !== 'account/read') return
        if (mode === 'unsupported') return send({id,error:{code:-32601,message:'private'}})
        if (mode === 'denied') return send({id,error:{code:401,message:'401 private'}})
        const account = mode === 'none' || mode === 'optional' ? null :
          {type:mode, email:'private@example.com', token:'private'}
        send({id,result:{account,requiresOpenaiAuth:mode !== 'optional'}})
      })
    `], options)
    closed.push(new Promise(resolve => child.once('close', () => resolve())))
    const write = child.stdin!.write.bind(child.stdin!)
    t.mock.method(child.stdin!, 'write', (data: string) => {
      frames.push(JSON.parse(data))
      return write(data)
    })
    return child
  })
  t.after(async () => {
    await Promise.all(closed)
    for (const dir of dirs) assert.equal(existsSync(dir), false)
  })
  return { dirs, frames }
}

test('missing CLI and invalid override never start a process', async t => {
  const { dirs } = fixture(t)
  const check = createConnectionCheck()
  delete process.env.STUDIO_CODEX_BIN
  const missing = await check(false)
  assert.equal(missing.source, 'auto')
  assert.equal(missing.cli, 'missing')
  assert.equal(missing.service, 'unknown')
  process.env.STUDIO_CODEX_BIN = 'private/relative'
  const invalid = await check(true)
  assert.equal(invalid.source, 'override')
  assert.equal(invalid.cli, 'invalid')
  assert.equal(invalid.auth, 'unknown')
  assert.equal(invalid.engine, missing.engine)
  assert.deepEqual(dirs, [])
})

test('only initialize and non-refreshing account read, coalesced and cached until manual refresh', async t => {
  const { dirs, frames } = fixture(t)
  const check = createConnectionCheck()
  const start = Date.now()
  const [a, b] = await Promise.all([check(false), check(true)])
  assert.equal(a, b)
  assert.equal(await check(false), a)
  assert.ok(a.checkedAt >= start && a.checkedAt <= Date.now())
  assert.deepEqual(a, { checkedAt: a.checkedAt, cli: 'found', source: 'override', service: 'ready',
    version: '0.123.4', auth: 'signed-in', method: 'chatgpt', model: codexModel,
    effort: codexEffort, engine: a.engine })
  assert.deepEqual(frames.map(f => f.method), ['initialize', 'initialized', 'account/read'])
  assert.deepEqual(frames[2].params, { refreshToken: false })
  assert.ok(!JSON.stringify(frames).includes('cwd'))
  assert.equal(dirs.length, 1)
  assert.notEqual(await check(true), a)
  assert.equal(new Set(dirs).size, 2)
})

for (const [mode, service, auth] of [
  ['apiKey', 'ready', 'signed-in'], ['none', 'ready', 'signed-out'], ['optional', 'ready', 'unknown'],
  ['unsupported', 'ready', 'unknown'], ['unsafe', 'ready', 'unknown'], ['invalid', 'failed', 'unknown'],
  ['denied', 'ready', 'unknown'],
  ['bad', 'failed', 'unknown'], ['exit', 'failed', 'unknown'], ['timeout', 'timeout', 'unknown'],
]) test('isolated probe: ' + mode, {timeout: 8000}, async t => {
  const { dirs } = fixture(t, mode)
  const result = await createConnectionCheck(mode === 'timeout' ? 250 : 4000)(false)
  assert.equal(dirs.length, 1)
  assert.equal(result.cli, 'found')
  assert.equal(result.service, service)
  assert.equal(result.auth, auth)
  assert.equal(result.method, mode === 'apiKey' ? 'apiKey' : undefined)
  if (mode === 'unsafe') assert.equal(result.version, undefined)
  assert.doesNotMatch(JSON.stringify(result), /private|token|email/i)
})
