import test from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {once} from 'node:events'
import assert from 'node:assert/strict'
import {mkdtempSync,realpathSync,rmSync,writeFileSync,renameSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

test('a missing point store is rebuilt on reopen even with an intact million-point preview',async t=>{
  const tmp=realpathSync.native(mkdtempSync(join(tmpdir(),'lapin-index-')))
  const cache=join(tmp,'cache')
  const old=process.env.LAPIN_POINTCLOUD_CACHE
  process.env.LAPIN_POINTCLOUD_CACHE=cache
  let close=()=>{}
  t.after(()=>{
    close()
    if(old===undefined)delete process.env.LAPIN_POINTCLOUD_CACHE
    else process.env.LAPIN_POINTCLOUD_CACHE=old
    rmSync(tmp,{recursive:true,force:true,maxRetries:5})
  })
  const {Store,digestFile}=await import('../server/store.ts')
  const {ProjectDirectory,createProjectDirectory}=await import('../server/projectDirectory.ts')
  const {hasTileIndex,indexKey}=await import('../server/scanTiles.ts')
  const entry=createProjectDirectory(join(tmp,'test'))
  const store=new Store(new ProjectDirectory(entry))
  close=()=>store.close()
  const file=store.makeImport('floor.xyz')
  const rows=Array.from({length:10000},(_,i)=>(i%100)+' '+Math.floor(i/100)+' 0\n').join('')
  writeFileSync(file,rows.repeat(100)+'1 2 3\n')
  const digest=digestFile(file)
  const p=store.addSource(file,'floor',digest)
  await store.index(p)
  assert.ok(p.scan,p.error)
  assert.equal(p.scan.points,1000001)
  assert.equal(p.scan.samples,1000000)
  const key=indexKey(file)
  assert.ok(hasTileIndex(file,p.bytes,p.scan.points))
  const before=p.revision
  await store.index(p)
  assert.equal(p.revision,before)
  // A native reader can retain its directory handle briefly after close on Windows.
  async function removeIndex(key:string,name:string){
    for(let n=0;;n++){
      try{return renameSync(join(cache,key),join(tmp,name))}
      catch(e){
        if(n>=30||!['EPERM','EBUSY','EACCES'].includes((e as NodeJS.ErrnoException).code??''))throw e
        await delay(100)
      }
    }
  }
  await removeIndex(key,'old-cache')
  assert.equal(hasTileIndex(file,p.bytes,p.scan.points),false)
  store.close()
  close=()=>{}
  const reopened=new Store(new ProjectDirectory(entry))
  close=()=>reopened.close()
  const project=reopened.project(p.id)
  reopened.discover()
  assert.equal(project.tilesMissing,true)
  const repair=reopened.index(project)
  assert.ok(project.scan,'preview must stay available')
  await repair
  assert.equal(project.revision,(before??0)+1,project.message)
  assert.ok(hasTileIndex(file,p.bytes,p.scan.points))
  assert.equal(project.tilesMissing,false)

  const waitForQueue=async()=>{
    while(reopened.indexing.size)await once(reopened,'changed',{signal:AbortSignal.timeout(30000)})
  }
  for(const name of ['upper','lower']){
    const f=reopened.makeImport(name+'.xyz')
    writeFileSync(f,rows.repeat(100)+'1 2 '+(name==='upper'?5:1)+'\n')
    await reopened.importScan(f,digestFile(f),project)
  }
  await waitForQueue()
  const [upper,lower]=project.references!
  assert.ok(upper.scan&&lower.scan)
  const stable=project.previewId
  for(const s of [upper,lower])
    await removeIndex(indexKey(reopened.source(s)),s.id)
  reopened.discover()
  assert.deepEqual([project,upper,lower].map(s=>s.tilesMissing),[false,true,true])
  assert.throws(()=>reopened.queueIndexes(project,[upper.id,'other-project']))
  assert.equal(reopened.indexing.size,0)
  assert.deepEqual(reopened.queueIndexes(project,[upper.id,lower.id]),{queued:2,skipped:0})
  assert.deepEqual(reopened.queueIndexes(project,[upper.id,lower.id]),{queued:0,skipped:2})
  assert.ok(upper.scan&&lower.scan)
  await waitForQueue()
  reopened.discover()
  assert.deepEqual([project,upper,lower].map(s=>s.tilesMissing),[false,false,false])
  assert.equal(project.previewId,stable)
  assert.equal(digestFile(file),digest)
})
