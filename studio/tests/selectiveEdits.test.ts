import type { RelationDetail } from '../../ui/src/modules/scan/production/relationChanges.ts'
import assert from 'node:assert/strict'
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { command } from './nativeCommand.ts'

test('live component changes preserve each native undo step without writing the file', async t=>{
  const home=mkdtempSync(join(tmpdir(),'lapin-revert-'))
  const path=join(home,'working.lapin')
  const env={LAPIN_STUDIO_HOME:home,LAPIN_USER_DIR:join(home,'user'),LAPIN_POINTCLOUD_CACHE:join(home,'cache')}
  const previous={...process.env}
  Object.assign(process.env,env)
  t.after(()=>{
    for(const key of Object.keys(env)){
      if(previous[key]===undefined)delete process.env[key]
      else process.env[key]=previous[key]
    }
    rmSync(home,{recursive:true,force:true,maxRetries:6,retryDelay:150})
  })
  const {engineAddress,desktopWindowAddress,activeEditorUrl,editorAvailable,closeEditors}=await import('../editor/bridge.ts')
  if(!editorAvailable())return t.skip('Lapin.Host not built')
  const {digestFile}=await import('../server/store.ts')
  try{
    const {url}=await engineAddress()
    const desktop=new URL((await desktopWindowAddress()).url)
    assert.ok(/^[0-9a-f]{64}$/.test(desktop.searchParams.get('window')??''), 'desktop window capability missing')
    desktop.search=''
    assert.ok(url===desktop.href && await activeEditorUrl()===url, 'program connections must not use window consent')
    const walls=async()=>(await command<{nodes:{type:string;id:string}[]}>(url,'doc.snapshot',{}))
      .nodes.filter(n=>/wall$/i.test(n.type)).map(n=>n.id).sort()
    const add=(y:number)=>command(url,'doc.execute',{command:'architecture.addWall',args:{x1:0,y1:y,x2:4,y2:y,height:3}})
    await command(url,'project.new',{plain:true})
    await command(url,'project.save',{path})
    const base=join(home,'draft.lapin')
    copyFileSync(path,base)
    let digest=digestFile(base)
    const changes=()=>command<{relationDetails:RelationDetail[];version:number;added:{id:string;at:number}[];changed:{id:string;at:number;name:string;fields:string[];values?:{key:string;before:number;after:number}[];focusId?:string;host?:string}[];removed:{id:string}[]}>(url,'project.changes',{path,base:0,digest})
    const restore=async(id:string,version:number,hash=digest)=>command(url,'project.restoreElement',{path,base:0,digest:hash,version,id})
    await add(0)
    const [wallId]=await walls()
    const first=await changes()
    assert.deepEqual(first.added.map(r=>r.id),[wallId])
    assert.ok(first.added[0].at)
    await add(4)
    await assert.rejects(restore(wallId,first.version),/模型已变化/)
    await assert.rejects(restore(wallId,(await changes()).version,'bad'),/版本文件已变化/)
    await restore(wallId,(await changes()).version)
    assert.equal((await changes()).added.length,1)
    await command(url,'doc.undo',{})
    assert.equal((await changes()).added.length,2)
    await command(url,'doc.execute',{command:'architecture.addDoor',args:{wallId,x:2,y:0}})
    await assert.rejects(restore(wallId,(await changes()).version),/删除关联构件/)
    assert.equal((await walls()).length,2)
    await command(url,'doc.undo',{})
    await command(url,'project.save',{path})
    copyFileSync(path,base)
    digest=digestFile(base)
    const other=(await walls()).find(id=>id!==wallId)!
    const rename=(id:string,name:string)=>command(url,'doc.execute',{command:'element.rename',args:{id,name}})
    const nameOf=async(id:string)=>(await command<{nodes:{id:string;name:string}[]}>(url,'doc.snapshot',{}))
      .nodes.find(n=>n.id===id)?.name
    const original=await nameOf(wallId)
    const times:number[]=[]
    for(let i=1;i<=5;i++){
      await rename(wallId,'东墙'+i)
      const diff=await changes()
      assert.equal(diff.changed.length,1)
      assert.equal(diff.changed[0].name,'东墙'+i)
      assert.deepEqual(diff.changed[0].fields,['name'])
      times.push(diff.changed[0].at)
    }
    assert.ok(times[4]>=times[0]&&times[0]>0)
    for(let i=4;i>=0;i--){
      await command(url,'doc.undo',{})
      const diff=await changes()
      assert.equal(diff.changed.length,i?1:0)
      if(i)assert.equal(diff.changed[0].at,times[i-1])
      assert.equal(await nameOf(wallId),i?'东墙'+i:original)
    }
    for(let i=0;i<5;i++)await command(url,'doc.redo',{})
    await rename(other,'保留的改动')
    const preview=await command<{changed:{id:string}[]}>(url,'project.changes',{path,digest,base:0,preview:true})
    assert.equal(preview.changed.length,2)
    await restore(wallId,(await changes()).version)
    assert.equal(await nameOf(wallId),original)
    assert.equal(await nameOf(other),'保留的改动')
    assert.deepEqual((await changes()).changed.map(e=>e.id),[other])
    await command(url,'doc.undo',{})
    assert.equal(await nameOf(wallId),'东墙5')
    await command(url,'doc.execute',{command:'element.delete',args:{id:wallId}})
    const deleted=await changes()
    assert.deepEqual(deleted.removed.map(e=>e.id),[wallId])
    const overlayDeleted=await command<{relationDetails:RelationDetail[]}>(url,'project.changes',{path,digest,base:0,preview:true})
    assert.deepEqual(overlayDeleted.relationDetails,deleted.relationDetails)
    assert.ok(deleted.relationDetails.some(row=>row.before?.related.some(item=>item.id===wallId&&item.type==='IfcWall')))
    await restore(wallId,deleted.version)
    assert.equal(await nameOf(wallId),original)
    assert.equal(await nameOf(other),'保留的改动')
    assert.equal((await changes()).removed.length,0)
    assert.equal(digestFile(path),digest)
    assert.equal(digestFile(base),digest)

    await command(url,'doc.execute',{command:'architecture.addDoor',args:{wallId,x:2,y:0}})
    const door=(await command<{nodes:{id:string;type:string}[]}>(url,'doc.snapshot',{})).nodes.find(n=>n.type==='IfcDoor')!
    await command(url,'project.save',{path})
    copyFileSync(path,base)
    digest=digestFile(base)
    await command(url,'doc.execute',{command:'architecture.moveOpening',args:{id:door.id,along:2.3}})
    const moved=await changes()
    const opening=moved.changed.find(e=>e.fields.includes('along'))!
    assert.notEqual(opening.id,door.id)
    assert.equal(opening.focusId,door.id)
    assert.equal(opening.host,original)
    assert.deepEqual(opening.values,[{key:'along',before:2,after:2.3}])
    const overlay=await command<{changed:{id:string;openingValues?:unknown}[]}>(url,'project.changes',{path,digest,base:0,preview:true})
    assert.deepEqual(overlay.changed.find(e=>e.id===door.id)?.openingValues,opening.values)
    await restore(opening.id,moved.version)
    assert.equal((await changes()).changed.length,0)
    await command(url,'doc.undo',{})
    assert.deepEqual((await changes()).changed.find(e=>e.id===opening.id)?.values,opening.values)
    assert.equal(digestFile(path),digest)

    // Disconnect and rebuild a T join. Both walls return to their original coordinates.
    await command(url,'project.new',{plain:true})
    await add(0)
    const [main]=await walls()
    const perpendicular=(y:number)=>({x1:2,y1:y,x2:2,y2:y+4})
    await command(url,'doc.execute',{command:'architecture.addWall',args:{...perpendicular(0),height:3}})
    const branch=(await walls()).find(id=>id!==main)!
    await command(url,'project.save',{path})
    copyFileSync(path,base)
    digest=digestFile(base)
    const move=(y:number)=>command(url,'doc.execute',{command:'architecture.updateWall',args:{id:branch,...perpendicular(y)}})
    await move(5)
    const disconnected=(await changes()).relationDetails
    assert.equal(disconnected.length,1)
    assert.equal(disconnected[0].kind,'removed')
    const {connectAstra}=await import('../server/astraEditor.ts')
    const editor=await connectAstra(path,(await changes()).version,new AbortController().signal)
    try{
      const {steps}=await editor.query('history.recent',{id:branch}) as {steps:{seq:number;entities:{id:string}[]}[]}
      const step=steps[0]
      await editor.execute('恢复墙体','history.revert',{seq:step.seq,ids:step.entities.map(e=>e.id)})
      await editor.finish()
    }finally{await editor.dispose()}
    const exact=await changes()
    assert.deepEqual(exact.changed,[])
    assert.deepEqual(exact.relationDetails,[])
    await command(url,'doc.undo',{})
    assert.deepEqual((await changes()).relationDetails,disconnected)
    await move(0)
    const restored=await changes()
    assert.deepEqual(restored.changed,[])
    assert.equal(restored.relationDetails.length,1)
    const [connection]=restored.relationDetails
    assert.equal(connection.kind,'rekeyed')
    assert.equal(connection.before!.id,disconnected[0].before!.id)
    assert.notEqual(connection.before!.id,connection.after!.id)
    assert.equal(connection.after!.relating.id,main)
    assert.equal(connection.after!.related[0].id,branch)
    assert.ok(connection.fields.some(f=>f.key==='kind'&&f.after==='"T"'))
    assert.ok(connection.fields.every(f=>f.before===f.after))
  }finally{await closeEditors()}
})
