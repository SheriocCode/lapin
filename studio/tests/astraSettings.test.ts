import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import childProcess, { type SpawnOptions } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { astraSettings } from '../server/astraSettings.ts'
import { createConnectionCheck, desktopLogin } from '../server/astraConnection.ts'
import { CodexClient, codexAvailable } from '../server/codexClient.ts'
import { runCodex } from '../server/codex.ts'

function fixture(t:TestContext){
  const dir=mkdtempSync(join(tmpdir(),'astra-preferences-'))
  const file=join(dir,'astra.json')
  const saved=process.env
  process.env={LAPIN_STUDIO_ASTRA_FILE:file,STUDIO_CODEX_BIN:process.execPath,
    TEMP:saved.TEMP,TMP:saved.TMP,SYSTEMROOT:saved.SYSTEMROOT}
  t.after(()=>{process.env=saved;rmSync(dir,{recursive:true,force:true})})
  return (patch:object)=>writeFileSync(file,JSON.stringify({automatic:false,binary:null,model:null,effort:null,...patch}))
}

test('changed preferences invalidate the local check and never expose paths',async t=>{
  const save=fixture(t)
  const check=createConnectionCheck()
  save({automatic:true,model:'gpt-5',effort:'medium'})
  const first=await check(false)
  assert.equal(first.cli,'missing')
  assert.equal(first.source,'auto')
  assert.equal(first.model,'gpt-5')
  assert.equal(first.modelSource,'settings')
  assert.equal(first.effort,'medium')
  save({binary:join(tmpdir(),'private','codex.exe'),model:'gpt-5.4',effort:'low'})
  const next=await check(false)
  assert.equal(next.cli,'invalid')
  assert.equal(next.model,'gpt-5.4')
  assert.equal(next.effort,'low')
  assert.doesNotMatch(JSON.stringify(next),/private/)
  for(const bad of [{binary:'codex.exe'},{binary:process.execPath},{model:'private'},{effort:2},{automatic:'false'},{key:'private'}]){
    save(bad)
    assert.throws(()=>astraSettings(),/Astra 设置/)
    assert.equal(codexAvailable(),false)
  }
})

test('a turn pins its executable, model and effort and the next turn reads changes',async t=>{
  const save=fixture(t)
  const selected=join(tmpdir(),'tool','codex.exe')
  save({binary:selected,model:'gpt-5',effort:'medium'})
  const seen:unknown[]=[]
  class Fake extends CodexClient{
    end:()=>void
    constructor(...args:ConstructorParameters<typeof CodexClient>){
      super(...args)
      this.end=()=>args[1]('turn/completed',{threadId:'task',turn:{id:'turn',status:'completed'}})
    }
    override async start(binary?:string){
      seen.push(binary)
      save({automatic:true,model:'gpt-5.4',effort:'low'})
    }
    override async request<T>(method:string,params:any):Promise<T>{
      if(method==='thread/start'){
        seen.push(params.model)
        return {thread:{id:'task'},model:params.model} as T
      }
      assert.equal(method,'turn/start')
      seen.push(params.effort)
      setImmediate(this.end)
      return {turn:{id:'turn'}} as T
    }
  }
  for(let i=0;i<2;i++)await runCodex({key:'setup',prompt:'synthetic',instructions:'',tools:[],call:async()=>''},Fake)
  assert.deepEqual(seen,[selected,'gpt-5','medium','','gpt-5.4','low'])
})

test('explicit CLI login has a private temporary cwd and never returns output',async t=>{
  fixture(t)
  const spawn=childProcess.spawn
  let cwd='',code=0
  t.mock.method(childProcess,'spawn',(exe:string,args:string[],options:SpawnOptions)=>{
    assert.equal(exe,process.execPath)
    assert.deepEqual(args,['login'])
    assert.equal(options.stdio,'ignore')
    assert.equal(options.env?.LAPIN_STUDIO_ASTRA_FILE,undefined)
    assert.equal(options.windowsHide,true)
    cwd=String(options.cwd)
    assert.notEqual(cwd,process.cwd())
    return spawn(exe,['-e','console.log("private");process.exit('+code+')'],options)
  })
  assert.equal(await desktopLogin(),undefined)
  assert.equal(existsSync(cwd),false)
  code=1
  await assert.rejects(desktopLogin(),/未完成 Codex 登录/)
  assert.equal(existsSync(cwd),false)
})
