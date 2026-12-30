import assert from 'node:assert/strict'
import { ChildProcess, spawn, execFile } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { format, promisify } from 'node:util'

// Set the profile before importing modules that capture home and model at load time.
const original = process.env
const root = fs.mkdtempSync(join(tmpdir(), 'astra-private-'))
const binary = join(root, process.platform === 'win32' ? 'codex.exe' : 'codex')
const project = join(root, 'private-project')
const model = 'synthetic-model'
const secret = 'sk-synthetic-never-return'
process.env = {
  NODE_TEST_CONTEXT: original.NODE_TEST_CONTEXT, PATH: '', HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root,
  TEMP: root, TMP: root, TMPDIR: root, CODEX_HOME: root, LAPIN_STUDIO_HOME: join(root,'profile'),
  LAPIN_SCAN_DIR: project, STUDIO_CODEX_MODEL: model, STUDIO_API_KEY: secret, CODEX_THREAD_ID: secret,
}
fs.writeFileSync(binary, '')
fs.writeFileSync(join(root,'auth.json'), secret)
after(() => {
  process.env = original
  fs.rmSync(root, {recursive:true,force:true})
})
type Mode = 'chatgpt' | 'apiKey' | 'logout' | 'unknown' | 'timeout' | 'broken' | 'bad-version'
const script = String.raw`
  const [mode, log, secret, kind] = process.argv.slice(1)
  const error = {code:-32000,message:'raw-diagnostic /private/config ' + secret}
  console.error(error.message)
  if (kind === 'version') {
    console.log(mode === 'bad-version' ? error.message : 'codex-cli 0.123.4')
  } else {
    require('node:readline').createInterface({input:process.stdin}).on('line', line => {
      require('node:fs').appendFileSync(log, line+'\n')
      const {method,id} = JSON.parse(line)
      const send = result => console.log(JSON.stringify({id,result}))
      const fail = () => console.log(JSON.stringify({id,error}))
      if (method === 'initialize') {
        if (mode === 'timeout') return
        if (mode === 'broken') return fail()
        send({userAgent:'test',codexHome:'/private/config'})
      } else if (method === 'config/read') send({config:{mcp_servers:{}}})
      else if (method === 'account/read') {
        if (mode === 'unknown') return fail()
        const account = mode === 'logout' ? null : mode === 'apiKey' ? {type:'apiKey'} :
          {type:'chatgpt',email:'confidential@example.invalid',planType:'plus'}
        setTimeout(() => send({account,requiresOpenaiAuth:true}), 100)
      } else if (method !== 'initialized') fail()
    })
  }
`

// Both spawn and execFile (including promisified imports) use this launch boundary.
// Never execute the requested program. The placeholder on disk is deliberately inert.
type Launch = {file:string,args:string[],cwd?:string,envPairs:string[]}
function fixture(t:TestContext, mode:Mode) {
  process.env.STUDIO_CODEX_BIN = binary
  const log = join(root, mode+'.jsonl')
  fs.writeFileSync(log,'')
  const children = new Set<ChildProcess>()
  const launches:Launch[] = []
  const forbidden:string[] = []
  for (const key of ['error','warn','log','info','debug'] as const) {
    t.mock.method(console,key,(...values:unknown[])=>{
      if (/raw-diagnostic|sk-synthetic|private-project|astra-private-|confidential@|fake-session/i.test(format(...values)))
        forbidden.push('private console output')
    })
  }
  const proto = ChildProcess.prototype as ChildProcess & {spawn:(options:Launch)=>number}
  const launch = proto.spawn
  t.mock.method(proto,'spawn',function(this:ChildProcess, options:Launch) {
    launches.push({...options})
    const kind = options.args[1] === 'app-server' ? 'server' : 'version'
    if (options.file !== binary || (kind === 'version' && !['--version','-V'].includes(options.args[1])))
      throw new Error('unexpected subprocess')
    children.add(this)
    this.once('close',()=>children.delete(this))
    return launch.call(this,{...options,file:process.execPath,args:[process.execPath,'-e',script,mode,log,secret,kind]})
  })
  for (const [api,names] of [[fs,['readFileSync','readFile','openSync','open','createReadStream','readdirSync']],
    [fs.promises,['readFile','open','readdir']]] as const) {
    for (const name of names) {
      const methods = api as unknown as Record<string,(...args:unknown[])=>unknown>
      const read = methods[name]
      t.mock.method(methods,name,(...args:unknown[])=>{
        if (/auth\.json|private-project/i.test(String(args[0]))) {
          forbidden.push(name)
          throw new Error('private read')
        }
        return read.apply(api,args)
      })
    }
  }
  syncBuiltinESMExports()
  t.after(()=>{
    for (const child of children) child.kill()
    t.mock.restoreAll()
    syncBuiltinESMExports()
  })
  const frames = () => fs.readFileSync(log,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line))
  async function verify() {
    for (let i=0; i<100 && children.size; i++) await delay(20)
    assert.equal(children.size,0,'CLI processes must close before fixture teardown')
    assert.deepEqual(forbidden,[])
    for (const {file,args,cwd,envPairs} of launches) {
      assert.equal(file,binary)
      assert.doesNotMatch(JSON.stringify([args,cwd,envPairs]),/private-project|sk-synthetic|CODEX_THREAD_ID|STUDIO_API_KEY/i)
      if (args[1]==='app-server') assert.deepEqual(args.slice(1,4),['app-server','--listen','stdio://'])
      else assert.ok(args.length===2 && ['--version','-V'].includes(args[1]))
    }
    for (const frame of frames()) {
      assert.ok(['initialize','initialized','config/read','account/read'].includes(frame.method),frame.method)
      assert.doesNotMatch(JSON.stringify(frame),/private-project|sk-synthetic/i)
      if (frame.method==='account/read') assert.equal(frame.params.refreshToken,false)
    }
  }
  return {launches,frames,verify,forbidden}
}

test('fixture independently exercises version, stdio, private read guard and process tracking',async t=>{
  const f=fixture(t,'chatgpt')
  assert.throws(()=>fs.readFileSync(join(root,'auth.json')),/private read/)
  assert.equal(f.forbidden.pop(),'readFileSync')
  const env={PATH:''}
  const version=await promisify(execFile)(binary,['--version'],{env})
  assert.equal(version.stdout.trim(),'codex-cli 0.123.4')
  const child=spawn(binary,['app-server','--listen','stdio://'],{env})
  const closed=once(child,'close')
  let out=''
  child.stdout.on('data',data=>{out+=data})
  child.stdin.end('{"id":1,"method":"initialize"}\n{"id":2,"method":"account/read","params":{"refreshToken":false}}\n')
  await closed
  assert.match(out,/confidential@example.invalid/)
  assert.equal(f.launches.length,2)
  assert.equal(f.frames().length,2)
  await f.verify()
})

const origin='http://tauri.localhost'
const prefix='/fake-session'
const endpoint='/api/astra/connection'
async function desktop(t:TestContext,mode:Mode) {
  const {createStudio}=await import('../server/main.ts')
  const {Store}=await import('../server/store.ts')
  const store=new Store(project)
  const f=fixture(t,mode)
  const guarded=new Proxy(store,{get(target,key){
    if (key==='close') return target.close.bind(target)
    f.forbidden.push(String(key))
    throw new Error('project accessed')
  }})
  const {server}=createStudio(0,guarded,undefined,{origin,prefix})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(async()=>{
    server.closeAllConnections()
    await new Promise<void>(resolve=>server.close(()=>resolve()))
  })
  const address=server.address()
  assert.ok(address && typeof address!=='string')
  const base='http://127.0.0.1:'+address.port
  const connect=Socket.prototype.connect
  t.mock.method(Socket.prototype,'connect',function(this:Socket,...args:unknown[]) {
    const options=Array.isArray(args[0])?args[0][0]:args[0]
    if (options?.host!=='127.0.0.1'||Number(options.port)!==address.port) {
      f.forbidden.push('unexpected network connection')
      throw new Error('only the test server is reachable')
    }
    return Reflect.apply(connect,this,args)
  })
  async function post(refresh:boolean,session=prefix,from=origin,header='1') {
    const response=await fetch(base+session+endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(20000),
      headers:{Origin:from,'X-Lapin-Studio':header,'Content-Type':'application/json'},body:JSON.stringify({refresh})})
    const body=await response.text()
    assert.doesNotMatch(body,/raw-diagnostic|sk-synthetic|private-project|astra-private-|confidential@|[\\/]|fake-session/i)
    return {status:response.status,body}
  }
  async function check(refresh=true) {
    const before=Date.now()
    const {status,body}=await post(refresh)
    assert.equal(status,200,endpoint)
    const info=JSON.parse(body)
    const keys=['checkedAt','cli','source','version','service','auth','method','maskedAccount','model','effort','engine']
    for (const key of Object.keys(info)) assert.ok(keys.includes(key),key)
    assert.ok(Number.isSafeInteger(info.checkedAt) && info.checkedAt<=Date.now() && info.checkedAt>=before)
    assert.equal(info.model,model)
    assert.equal(info.effort,'high')
    assert.ok(['found','missing','unknown'].includes(info.engine))
    assert.equal(info.source,process.env.STUDIO_CODEX_BIN?'override':'auto')
    if (info.version!==undefined) assert.match(info.version,/^(?:codex-cli )?0\.123\.4$/)
    if (info.maskedAccount!==undefined) {
      assert.equal(info.method,'chatgpt')
      assert.match(info.maskedAccount,/[*…•]/)
    }
    return info
  }
  return {...f,post,check}
}

test('desktop denies other origins, session prefixes and missing Studio proof before launching',async t=>{
  const f=await desktop(t,'chatgpt')
  assert.equal((await f.post(true,'')).status,403)
  assert.equal((await f.post(true,'/another')).status,403)
  assert.equal((await f.post(true,prefix,'https://elsewhere.invalid')).status,403)
  assert.equal((await f.post(true,prefix,origin,'0')).status,403)
  assert.equal(f.launches.length,0)
  await f.verify()
})

for (const mode of ['chatgpt','apiKey','logout','unknown','broken','timeout','bad-version'] as const) {
  test('isolated connection check with '+mode,async t=>{
    const f=await desktop(t,mode)
    const info=await f.check(mode!=='chatgpt')
    await f.verify()
    assert.equal(f.launches.filter(x=>x.args[1]!=='app-server').length,1)
    if (mode==='bad-version') {
      assert.equal(info.version,undefined)
      assert.ok(['found','invalid'].includes(info.cli))
      if (info.cli==='invalid') {
        assert.equal(info.auth,'unknown')
        assert.notEqual(info.service,'ready')
        return
      }
    } else {
      assert.equal(info.cli,'found')
      assert.ok(info.version)
    }
    assert.equal(f.launches.filter(x=>x.args[1]==='app-server').length,1)
    const methods=f.frames().map(x=>x.method)
    assert.equal(methods[0],'initialize')
    if (mode==='timeout'||mode==='broken') {
      assert.deepEqual(methods,['initialize'])
      assert.equal(info.service,mode==='timeout'?'timeout':'failed')
      assert.equal(info.auth,'unknown')
    } else {
      assert.equal(methods[1],'initialized')
      assert.equal(methods.filter(x=>x==='account/read').length,1)
      assert.equal(info.service,'ready')
      assert.equal(info.auth,mode==='logout'?'signed-out':mode==='unknown'?'unknown':'signed-in')
    }
    assert.equal(info.method,info.auth==='signed-in'?(mode==='apiKey'?'apiKey':'chatgpt'):undefined)
    if (info.method!=='chatgpt') assert.equal(info.maskedAccount,undefined)
  })
}

for (const cli of ['missing','invalid']) test('no CLI launch for '+cli,async t=>{
  const f=await desktop(t,'chatgpt')
  if (cli==='missing') delete process.env.STUDIO_CODEX_BIN
  else process.env.STUDIO_CODEX_BIN='relative/codex'
  const info=await f.check()
  assert.equal(info.cli,cli)
  assert.equal(info.service,'unknown')
  assert.equal(info.auth,'unknown')
  assert.equal(info.version,undefined)
  assert.equal(info.method,undefined)
  assert.equal(info.maskedAccount,undefined)
  assert.equal(f.launches.length,0)
  await f.verify()
})

test('concurrent refreshes share one probe while a separate synthetic turn stays active',async t=>{
  const f=await desktop(t,'chatgpt')
  const {CodexClient}=await import('../server/codexClient.ts')
  const {runCodex,codexBusy}=await import('../server/codex.ts')
  let complete!:()=>void
  let closed=false
  class Task extends CodexClient {
    constructor(...args:ConstructorParameters<typeof CodexClient>) {
      super(...args)
      complete=()=>args[1]('turn/completed',{threadId:'task',turn:{id:'turn',status:'completed'}})
    }
    override async start(){}
    override async request<T>(method:string):Promise<T>{
      if (method==='thread/start') return {thread:{id:'task'},model} as T
      assert.equal(method,'turn/start')
      return {turn:{id:'turn'}} as T
    }
    override close(){closed=true}
  }
  const run=runCodex({key:'task',prompt:'synthetic',instructions:'',tools:[],call:async()=>''},Task)
  await delay(0)
  try {
    assert.equal(codexBusy(),true)
    const results=await Promise.all(Array.from({length:6},()=>f.check()))
    for (const result of results) assert.deepEqual(result,results[0])
    assert.equal(results[0].auth,'signed-in')
    await f.verify()
    assert.equal(f.launches.length,2)
    assert.equal(f.frames().filter(x=>x.method==='account/read').length,1)
    assert.equal(codexBusy(),true)
    assert.equal(closed,false)
  } finally {
    complete()
    assert.equal((await run).threadId,'task')
  }
  assert.equal(closed,true)
  assert.equal(codexBusy(),false)
})
