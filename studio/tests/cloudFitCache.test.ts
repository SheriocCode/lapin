import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { CloudFitCache } from '../server/cloudFitCache.ts'

const model='Models/A.lapin', input='a'.repeat(64)
const data={model,input,target:['wall'],settings:{threshold:30},points:2}
const hash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex')
const chunk=(...values:number[])=>new Uint8Array(new Float32Array(values).buffer)
function setup(t:TestContext){
  const dir=mkdtempSync(join(tmpdir(),'fit-test-'))
  let cache=new CloudFitCache(dir,'project')
  const db=new DatabaseSync(join(dir,'cloud-fit.sqlite'))
  t.after(()=>{cache.close();db.close();rmSync(dir,{recursive:true,force:true})})
  function request(action:string,token?:string,extra:object={}){
    return cache.request({...data,action,token,n:0,...extra})
  }
  function begin(extra:object={}){
    return (request('begin',undefined,extra) as {token:string}).token
  }
  function put(token:string,bytes=chunk(10,20),n=0,checksum=hash(bytes)){
    cache.put(token,n,bytes,checksum)
  }
  async function publish(extra:object={}){
    const token=begin(extra)
    put(token)
    await request('finish',token,extra)
    return token
  }
  function reopen(project='project'){cache.close();cache=new CloudFitCache(dir,project)}
  return {request,begin,put,publish,reopen,db}
}

test('reopen and recolour without touching distances, isolate projects, models and inputs',async t=>{
  const {request,publish,reopen,db}=setup(t)
  const token=await publish()
  db.exec("CREATE TRIGGER no_rewrite BEFORE UPDATE ON blocks BEGIN SELECT RAISE(ABORT,'rewrite'); END")
  const before=db.prepare('SELECT rowid,* FROM blocks').all()
  request('settings',token,{settings:{threshold:25}})
  assert.deepEqual(db.prepare('SELECT rowid,* FROM blocks').all(),before)
  reopen()
  assert.deepEqual(request('last'),{token,input,target:['wall'],settings:{threshold:25},points:2})
  assert.deepEqual(request('read',token),chunk(10,20))
  assert.equal(request('get',undefined,{model:'Models/B.lapin'}),null)
  assert.equal(request('get',undefined,{input:'b'.repeat(64)}),null)
  assert.throws(()=>request('get',undefined,{input:'../outside'}))
  reopen('other')
  assert.equal(request('last'),null)
  request('delete',token)
  reopen()
  const second=await publish({input:'b'.repeat(64),target:null})
  request('delete',token)
  assert.equal(request('get'),null)
  assert.deepEqual(request('read',second,{input:'b'.repeat(64)}),chunk(10,20))
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM blocks').get()?.n,1)
})

test('deleting the selected target never restores an older whole model, including after reopen',async t=>{
  const {request,publish,reopen,begin}=setup(t)
  const whole={input:'b'.repeat(64),target:null}
  const first=await publish(whole)
  const selected=await publish()
  request('delete',selected)
  assert.equal(request('last'),null)
  reopen()
  assert.equal(request('last'),null)
  assert.equal(request('get'),null)
  assert.deepEqual(request('read',first,whole),chunk(10,20))
  request('settings',first,{...whole,settings:{threshold:25}})
  const pending=begin()
  await assert.rejects(async()=>request('finish',pending))
  request('cancel',pending)
  assert.equal(request('last'),null)
  const replacement=await publish()
  request('delete',selected)
  request('delete',first,whole)
  reopen()
  assert.deepEqual(request('last'),request('get'))
  assert.deepEqual(request('read',replacement),chunk(10,20))
})

test('retain three inputs per model by successful finish order and roll back failed eviction',async t=>{
  const {request,publish,reopen,begin,put,db}=setup(t)
  const other={model:'Models/B.lapin'}
  const unaffected=await publish(other)
  const target=(id:string)=>({input:id.repeat(64),target:[id]})
  const slow=begin()
  put(slow)
  const oldest=await publish(target('b'))
  const c=await publish(target('c'))
  await request('finish',slow)
  request('settings',oldest,{...target('b'),settings:{threshold:25}})
  const d=begin(target('d'))
  put(d)
  db.exec("CREATE TRIGGER fail BEFORE DELETE ON fits WHEN OLD.ready=1 BEGIN SELECT RAISE(ABORT,'disk full'); END")
  await assert.rejects(async()=>request('finish',d,target('d')),/disk full/)
  assert.deepEqual(request('last'),request('get'))
  assert.deepEqual(request('read',oldest,target('b')),chunk(10,20))
  db.exec('DROP TRIGGER fail')
  await request('finish',d,target('d'))
  const newest=await publish(target('c'))
  request('delete',c,target('c'))
  reopen()
  assert.equal(request('get',undefined,target('b')),null)
  assert.deepEqual(request('last'),request('get',undefined,target('c')))
  assert.deepEqual(request('last',undefined,other),request('get',undefined,other))
  assert.deepEqual(request('read',unaffected,other),chunk(10,20))
  assert.deepEqual(db.prepare('SELECT token FROM blocks ORDER BY token').all().map(r=>r.token),
    [unaffected,slow,d,newest].sort())
})

test('staging, cancellation, incomplete chunks and a failed SQL commit preserve the prior result',async t=>{
  const {request,begin,put,publish,reopen,db}=setup(t)
  const old=await publish(), token=begin({points:262145})
  put(token,chunk(9),1)
  await assert.rejects(async()=>request('finish',token))
  request('cancel',token)
  await assert.rejects(async()=>request('finish',token))
  const bad=begin()
  assert.throws(()=>put(bad,chunk(-1,2)))
  assert.throws(()=>put(bad,chunk(NaN,0)))
  assert.throws(()=>put(bad,chunk(1,2),0,'bad'))
  assert.throws(()=>put(bad,chunk(1)))
  put(bad,chunk(3,4))
  db.exec("CREATE TRIGGER fail BEFORE DELETE ON fits WHEN OLD.ready=1 BEGIN SELECT RAISE(ABORT,'disk full'); END")
  await assert.rejects(async()=>request('finish',bad),/disk full/)
  assert.deepEqual(request('read',old),chunk(10,20))
  reopen()
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM fits').get()?.n,1)
  assert.deepEqual(request('read',old),chunk(10,20))
})

test('reject damaged staged or committed binary blocks and metadata, including equal-size substitutions',async t=>{
  const {request,begin,put,publish,db}=setup(t)
  const old=await publish(),token=begin()
  put(token)
  const corrupt=db.prepare('UPDATE blocks SET data=? WHERE token=?')
  corrupt.run(chunk(1,2),token)
  await assert.rejects(async()=>request('finish',token))
  assert.deepEqual(request('read',old),chunk(10,20))
  corrupt.run(chunk(5,7),old)
  assert.throws(()=>request('read',old))
  db.prepare("UPDATE fits SET target='null' WHERE token=?").run(old)
  assert.throws(()=>request('last'))
})

test('replace the same input atomically and reject delayed updates from old readers',async t=>{
  const {request,begin,put,publish}=setup(t)
  const old=await publish(),token=begin({points:262145})
  const first=new Uint8Array(1048576)
  put(token,first)
  put(token,chunk(42),1)
  assert.deepEqual(request('read',old),chunk(10,20))
  await request('finish',token)
  request('cancel',token)
  request('delete',old)
  assert.throws(()=>request('settings',old))
  assert.deepEqual(request('read',token,{n:1}),chunk(42))
})

test('cancel during final verification and retain the previously committed generation',async t=>{
  const {request,begin,put,publish}=setup(t)
  const old=await publish(),token=begin()
  put(token)
  const pending=request('finish',token)
  request('cancel',token)
  await assert.rejects(async()=>pending)
  assert.deepEqual(request('read',old),chunk(10,20))
})

test('desktop endpoint requires origin, session, project and header and keeps binary blocks outside the project',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'fit-http-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const prior=process.env.LAPIN_STUDIO_HOME
  process.env.LAPIN_STUDIO_HOME=join(dir,'profile')
  const {createStudio}=await import('../server/main.ts')
  if(prior===undefined)delete process.env.LAPIN_STUDIO_HOME
  else process.env.LAPIN_STUDIO_HOME=prior
  const {Store}=await import('../server/store.ts')
  const {createProjectDirectory,ProjectDirectory}=await import('../server/projectDirectory.ts')
  const project=new ProjectDirectory(createProjectDirectory(join(dir,'synthetic')))
  const origin='http://tauri.localhost',prefix='/session'
  const {server}=createStudio(0,new Store(project),undefined,{origin,prefix})
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  try{
    const addr=server.address()
    assert.ok(addr&&typeof addr!=='string')
    const base='http://127.0.0.1:'+addr.port
    const endpoint='/api/engineering/cloud-fit?id='
    const url=base+prefix+endpoint+project.project.id
    const headers={'Content-Type':'application/json',Origin:origin,'X-Lapin-Studio':'1'}
    const payload=JSON.stringify({...data,action:'begin'})
    const init={method:'POST',headers,body:payload}
    assert.equal((await fetch(base+endpoint+project.project.id,init)).status,403)
    assert.equal((await fetch(url+'x',init)).status,409)
    assert.equal((await fetch(url,{...init,headers:{...headers,Origin:'http://elsewhere'}})).status,403)
    assert.equal((await fetch(url,{...init,headers:{...headers,'X-Lapin-Studio':'0'}})).status,403)
    const {token}=await (await fetch(url,init)).json()
    const bytes=chunk(30,42)
    const saved=await fetch(url+'&token='+token+'&n=0&hash='+hash(bytes),{
      method:'POST',headers:{...headers,'Content-Type':'application/octet-stream'},body:bytes})
    assert.equal(saved.status,200)
    const call=(action:string)=>fetch(url,{...init,body:JSON.stringify({model,input,action,token,n:0})})
    assert.equal((await call('finish')).status,200)
    assert.deepEqual(new Uint8Array(await (await call('read')).arrayBuffer()),bytes)
    const {existsSync}=await import('node:fs')
    assert.ok(existsSync(join(dir,'profile','cloud-fit.sqlite')))
    assert.ok(!existsSync(join(project.dir,'cloud-fit.sqlite')))
  }finally{
    await new Promise<void>(resolve=>server.close(()=>resolve()))
  }
})
