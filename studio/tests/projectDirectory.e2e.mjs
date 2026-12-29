import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { createProjectDirectory } from '../server/projectDirectory.ts'
import { launchBrowser, makeRoom, reservePort } from './browser.mjs'
import { command } from './nativeCommand.ts'

async function session(entry,user,visit) {
  const port=await reservePort()
  const origin='http://127.0.0.1:'+port
  const env={...process.env,STUDIO_PORT:String(port),LAPIN_PROJECT_USER_DATA:user}
  for (const key of ['LAPIN_POINTCLOUD_CACHE','LAPIN_USER_DIR','STUDIO_OPENAI_URL']) delete env[key]
  const child=spawn(process.execPath,['--experimental-strip-types',fileURLToPath(new URL('../project.mjs',import.meta.url)),'open',entry],
    {env,windowsHide:true,stdio:['ignore','pipe','pipe']})
  const exited=once(child,'exit')
  let log=''
  for(const stream of [child.stdout,child.stderr]) stream.on('data',chunk=>log+=chunk)
  const headers={'X-Lapin-Studio':'1','Content-Type':'application/json',Origin:origin}
  const request=async(path,body)=>fetch(origin+'/api/'+path,{headers,...(body?{method:'POST',body:JSON.stringify(body)}:{})})
  try {
    for(let i=0;!log.includes('/?view=task');i++){
      if(i>200||child.exitCode!==null)throw Error(log)
      await delay(100)
    }
    const {url}=await (await request('engine')).json()
    await visit({origin,url,request})
    const response=await request('stop',{})
    assert.equal(response.status,200,await response.text())
    const [code]=await Promise.race([exited,delay(15000,[null],{ref:false})])
    assert.equal(code,0,log)
  } finally {
    if(child.exitCode===null){child.kill();await exited}
  }
}

test('open an empty project, save a native wall, import scans and reopen in another profile', {timeout:180000},async t=>{
  const parent=mkdtempSync(join(tmpdir(),'lapin-portable-'))
  t.after(()=>rmSync(parent,{recursive:true,force:true,maxRetries:4}))
  const initial=join(parent,'original'), moved=join(parent,'new location')
  const entry=createProjectDirectory(initial,'楼层测试')
  const browser=await launchBrowser()
  t.after(()=>browser.close())
  const source=join(parent,'hall.xyz')
  makeRoom(source)
  let id, group, inputs, wall
  await session(entry,join(parent,'profile-one'),async({origin,url,request})=>{
    const initialState=await (await request('state')).json()
    id=initialState.engineering.id
    assert.equal(initialState.projects.length,0)
    assert.equal((await request('engineering/model',{id:'wrong',action:'open',file:'a.lapin'})).status,409)
    await command(url,'project.new',{storeys:[{name:'大厅',height:3,elevation:0}]})
    await command(url,'doc.execute',{command:'architecture.addWall',args:{x1:0,y1:0,x2:4,y2:0,height:3}})
    const original=await command(url,'doc.snapshot',{})
    wall=original.nodes.find(n=>/wall$/i.test(n.type))?.id
    assert.ok(wall,'expected an actual wall')
    const page=await browser.newPage({viewport:{width:1600,height:920}})
    await page.goto(origin+'/?view=task')
    const panel=page.locator('.engineering-models')
    await panel.getByRole('button',{name:'另存当前模型到工程'}).click()
    await panel.getByLabel('模型名称').fill('建筑')
    await panel.getByText('保存',{exact:true}).click()
    await panel.getByText('建筑.lapin').waitFor()
    assert.ok(existsSync(join(initial,'Models','建筑.lapin')))
    await page.close()
    const upload=(name,groupId)=>fetch(origin+'/api/scans?name='+name+(groupId?'&project='+groupId:''),{
      method:'POST',headers:{'X-Lapin-Studio':'1',Origin:origin},
      body:Buffer.concat([readFileSync(source),Buffer.from(groupId?'1 1 1\n':'')])})
    const attempts=await Promise.all([upload('hall.xyz'),upload('hall.xyz')])
    assert.deepEqual(attempts.map(r=>r.status).sort(),[200,409])
    assert.match((await attempts.find(r=>!r.ok).json()).error,/追加/)
    group=(await attempts.find(r=>r.ok).json()).id
    const appended=await upload('west.xyz',group)
    const result=await appended.json()
    assert.ok(appended.ok,result.error)
    assert.equal(result.id,group)
    for(let i=0;i<180;i++){
      const p=(await (await request('state')).json()).projects[0]
      const sources=[p,...p.references]
      if(sources.every(s=>s.scan)){
        const res=await request('direct/inputs/save',{project:group,name:'两站',selection:sources.map(s=>({id:s.id,revision:s.revision}))})
        inputs=await res.json()
        assert.ok(res.ok,inputs.error)
        break
      }
      await delay(250)
    }
    assert.equal(inputs?.items.length,2)
  })
  renameSync(initial,moved)
  await session(moved,join(parent,'profile-two'),async({origin,url,request})=>{
    const {engineering,projects}=await (await request('state')).json()
    assert.deepEqual(engineering,{id,name:'楼层测试',models:['建筑.lapin']})
    assert.equal(projects[0].id,group)
    assert.ok(projects[0].available&&projects[0].references[0].available)
    const {sets}=await (await request('direct/inputs',{project:group})).json()
    assert.deepEqual(sets,[inputs])
    const page=await browser.newPage({viewport:{width:1600,height:920}})
    await page.goto(origin+'/?view=task')
    await page.locator('.engineering-models').getByText('建筑.lapin').click()
    await page.getByText('大厅',{exact:false}).first().waitFor({timeout:20000})
    const reopened=await command(url,'doc.snapshot',{})
    assert.equal(reopened.state.path,realpathSync.native(join(moved,'Models','建筑.lapin')))
    assert.equal(reopened.state.dirty,false)
    assert.ok(reopened.nodes.some(n=>n.id===wall),'original wall missing')
    await page.close()
    assert.ok(!existsSync(initial))
  })
})
