import test from 'node:test'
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
  renameSync(join(cache,key),join(tmp,'old-cache'))
  assert.equal(hasTileIndex(file,p.bytes,p.scan.points),false)
  store.close()
  close=()=>{}
  const reopened=new Store(new ProjectDirectory(entry))
  close=()=>reopened.close()
  const project=reopened.project(p.id)
  const repair=reopened.index(project)
  assert.ok(project.scan,'preview must stay available')
  await repair
  assert.equal(project.revision,(before??0)+1,project.message)
  assert.ok(hasTileIndex(file,p.bytes,p.scan.points))
  assert.equal(digestFile(file),digest)
})
