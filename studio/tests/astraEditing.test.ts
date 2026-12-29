import assert from 'node:assert/strict'
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { command } from './nativeCommand.ts'
import { turnInput, type TurnOptions } from '../server/codex.ts'

// Explicit opt-in only. "second" reproduces the first turn locally.
const mode=process.env.LAPIN_ASTRA_LIVE_TEST
const live=mode==='1'||mode==='second'
test('Astra on synthetic walls, two turns, undo, conflicts and rollback'+(live?' (real Codex)':''),async t=>{
  const home=realpathSync.native(mkdtempSync(join(tmpdir(),'lapin-p7-')))
  const root=join(home,'Synthetic')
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
  const {engineAddress,editorAvailable,closeEditors,verifyOpenWorkingCopy}=await import('../editor/bridge.ts')
  if(!editorAvailable()&&!live)return t.skip('Lapin.Host not built')
  const {Store,digestFile}=await import('../server/store.ts')
  const {createProjectDirectory,ProjectDirectory}=await import('../server/projectDirectory.ts')
  const {projectTurn,editing,steerAstra}=await import('../server/astraTurn.ts')
  const store=new Store(new ProjectDirectory(createProjectDirectory(root)))
  try{
    const index=store.index.bind(store)
    store.index=async(project,source,rebuild,batch)=>{if(source?.output)await index(project,source,rebuild,batch)}
    const file=store.makeImport('synthetic.xyz')
    writeFileSync(file,'0 0 0\n')
    const p=store.addSource(file,'Synthetic',digestFile(file))
    const {DirectService}=await import('../server/direct.ts')
    const {saveInputs}=await import('../server/scanInputs.ts')
    const workspaceRoot=join(root,'Workspace')
    const controller=new AbortController()
    const context={view:'3d',selection:[],files:[],version:0,confirm:true,text:'分析'}
    const service=new DirectService()
    assert.throws(()=>service.start(store,p,context),/工程 Astra/)
    await assert.rejects(projectTurn(store,p,{...context,id:'stale'},controller.signal,async()=>{throw Error('unexpected')}),/已变化/)
    await projectTurn(store,p,context,controller.signal,async o=>{
      assert.equal(o.workspace,workspaceRoot)
      assert.deepEqual(o.tools.map(tool=>tool.name),['lapin_files','lapin_cloud_usage','lapin_cloud_view'])
      assert.match(await o.call('lapin_files',{}),/synthetic.xyz/)
      writeFileSync(join(o.workspace!,'inspect.py'),'# initial')
      return {threadId:'files',answer:'完成'}
    })
    p.scan={points:1} as NonNullable<typeof p.scan>
    const set=await saveInputs(store,p,{name:'Synthetic',selection:[{id:p.id,revision:0}]})
    const request={inputSet:set.id,confirm:true}
    const initialized=await service.initialize(store,p,request)
    assert.equal(await service.initialize(store,p,request),initialized)
    const path=join(root,'Models',p.direct![0].modelFile!)
    const {url}=await engineAddress()
    const call=(method:string,params:Record<string,unknown>={})=>command<any>(url,method,params)
    const state=()=>call('doc.nodes')
    const rename=(id:string,name:string)=>({command:'element.rename',args:{id,name}})
    await call('project.open',{path})
    let ticket=''
    const camera={kind:'camera',label:'三维视角',note:'从这个方向看入口',point:[3,4,0],eye:[3,0,0],aspect:1.5,selection:[],
      view:{target:[3,4,0],azimuth:Math.PI/2,pitch:0,distance:4,fov:1.2,zoom:1,ortho:false,twoPoint:false},
      cut:{min:[-1,-2,-3],max:[4,5,6],hidden:false,rot:0}}
    await assert.rejects(projectTurn(store,p,{...context,id:initialized,places:[{...camera,note:{}}]},controller.signal,async()=>{throw Error('invalid')}),/备注/)
    await assert.rejects(projectTurn(store,p,{...context,id:initialized,places:[{...camera,point:[2]}]},controller.signal,async()=>{throw Error('invalid')}),/现场位置/)
    const image='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
    const photo={...camera,image}
    for(const bad of [{...photo,image:'https://example.invalid/image.png'},{...photo,kind:'surface'}])
      await assert.rejects(projectTurn(store,p,{...context,id:initialized,places:[bad]},controller.signal,async()=>{throw Error('invalid')}),/视口附图/)
    const first=await projectTurn(store,p,{...context,places:[photo],version:(await state()).version,id:initialized,files:[p.id]},controller.signal,async o=>{
      assert.equal(o.workspace,workspaceRoot)
      const [source]=JSON.parse(o.prompt).references
      assert.match(source,/synthetic.xyz$/)
      const report={source,input:source,stage:'复测',method:'crop',region:'入口',sampling:'无抽样',readPoints:1,usedPoints:1}
      const usage=(changes:Record<string,unknown>)=>o.call('lapin_cloud_usage',{...report,...changes})
      await assert.rejects(usage({source:'unregistered.xyz'}),/未登记/)
      await assert.rejects(usage({input:'Workspace/../other.xyz'}),/工作区已有文件/)
      await assert.rejects(usage({readPoints:2}),/原件总点数/)
      await assert.rejects(usage({usedPoints:2}),/使用点数超过/)
      await assert.rejects(usage({readPoints:-1}),/非负整数/)
      await usage({})
      writeFileSync(join(o.workspace!,'cache.xyz'),'0 0 0\n')
      await assert.rejects(o.call('lapin_cloud_view',{action:'place',files:[source],matrix:[1]}),/刚体/)
      await assert.rejects(o.call('lapin_cloud_view',{action:'show',files:['Workspace/../other.xyz']}))
      assert.ok(JSON.parse(await o.call('lapin_cloud_view',{action:'only',files:['Workspace/cache.xyz']})).requested)
      await usage({input:'Workspace/cache.xyz',method:'unknown',readPoints:null,usedPoints:null})
      assert.deepEqual(JSON.parse(o.prompt).places,[camera])
      assert.deepEqual(JSON.parse(o.prompt).imagePlaces,[1])
      assert.deepEqual(turnInput(o.prompt,o.images).slice(1),[{type:'image',url:image}])
      assert.ok(!o.prompt.includes('base64'))
      assert.equal(readFileSync(join(o.workspace!,'inspect.py'),'utf8'),'# initial')
      writeFileSync(join(o.workspace!,'inspect.py'),'# updated')
      for(const y of [0,4])await o.call('lapin_execute',{command:'architecture.addWall',args:JSON.stringify({x1:0,y1:y,x2:4,y2:y,height:3})})
      if(!live){
        // The initial turn started empty. Steer at a newly created wall, then change selection.
        const walls=(await state()).nodes.filter((n:any)=>/wall$/i.test(n.type))
        const sent:any[]=[]
        o.control!(async (value,images)=>{
          assert.deepEqual(images,sent.length===2?[image]:[])
          assert.ok(!value.includes('base64'))
          sent.push(JSON.parse(value))
        })
        const update={ticket,id:initialized,view:'3d',viewId:'view-1',text:'这里应该是没有围护的',selection:[walls[1].id]}
        await assert.rejects(steerAstra(store,p,{...update,id:'wrong'}),/切换/)
        await assert.rejects(steerAstra(store,p,{...update,selection:['missing']}),/重新选择/)
        await Promise.all([o.call('lapin_nodes',{ids:[walls[0].id]}),steerAstra(store,p,update)])
        await steerAstra(store,p,{...update,view:'plan',selection:[walls[1].id,walls[0].id]})
        const pin={...camera,kind:'surface',note:'只核对这面墙',label:'围护 180',selection:[walls[1].id],point:[1,4,1.2]}
        await assert.rejects(steerAstra(store,p,{...update,places:[{...pin,selection:['gone']}]}),/重新标记/)
        await steerAstra(store,p,{...update,selection:[],places:[pin,photo]})
        assert.deepEqual(sent[2].imagePlaces,[2])
        assert.deepEqual(sent[2].places,[pin,camera])
        assert.deepEqual(sent.map(x=>x.selection),[[walls[1].id],[walls[1].id,walls[0].id],[]])
        assert.equal(sent[0].question,update.text)
        assert.equal(sent[0].viewId,'view-1')
        assert.equal(sent[1].view,'plan')
        assert.equal(sent[0].model,p.direct![0].modelFile)
        assert.deepEqual(sent[0].targets,[{id:walls[1].id,name:walls[1].name,type:walls[1].type}])
      }
      return {threadId:'first',answer:'完成'}
    },frame=>{if('traceId' in frame&&frame.ready)ticket=frame.traceId})
    if(!live){
      const steps=store.storage.load().projects[0].dialogue!.at(-1)!.trace!.steps
      const clouds=steps.flatMap(s=>s.kind==='cloud'?[s.usage]:[])
      assert.equal(clouds.length,3)
      assert.equal(clouds[0].total,1)
      assert.equal(clouds[0].report,undefined)
      assert.equal(clouds[1].report?.input,clouds[0].source)
      assert.equal(clouds[1].report?.usedPoints,1)
      assert.equal(clouds[2].report?.input,'Workspace/cache.xyz')
      assert.equal(clouds[2].report?.readPoints,null)
      const notes=steps.flatMap(s=>s.kind==='instruction'?[s]:[])
      assert.deepEqual(notes.map(n=>n.targets?.length),[1,2,0])
      assert.deepEqual(notes[2].places?.map(p=>p.kind),['surface','camera'])
      assert.deepEqual(notes[2].places?.[0].point,[1,4,1.2])
      assert.deepEqual(notes[2].places?.map(p=>p.note),['只核对这面墙','从这个方向看入口'])
      assert.deepEqual(store.storage.load().projects[0].dialogue!.at(-1)!.places,[camera])
      assert.equal(notes[0].targets![0].id,notes[1].targets![0].id)
    }
    assert.equal(first.writes,2)
    const firstChanges=async()=>call('project.changes',{path,base:0,survey:p.id,draft:initialized,digest:p.direct![0].hash})
    assert.equal((await firstChanges()).added.length,2)
    const walls=async()=> (await state()).nodes.filter((n:any)=>/wall$/i.test(n.type)).length
    assert.equal(await walls(),2)
    await call('doc.undo')
    assert.equal(await walls(),0)
    assert.equal((await firstChanges()).added.length,0)
    assert.equal(readFileSync(join(workspaceRoot,'inspect.py'),'utf8'),'# updated')
    assert.deepEqual(readdirSync(workspaceRoot),['cache.xyz','inspect.py'])
    assert.equal(p.versions.length,0)
    await call('doc.redo')
    await call('project.save',{path})
    // Freeze the first saved model as the reference for later edits.
    copyFileSync(path,join(store.dir,'versions','v1.lapin'))
    const id=initialized,hash=digestFile(path)
    const initial=(await state()).version
    await verifyOpenWorkingCopy(path)
    assert.equal((await state()).version,initial)
    const changes=async()=> (await call('project.changes',{path,base:1,survey:p.id,draft:id,digest:hash})).changed.map((n:any)=>n.id).sort()
    const selection=(await state()).nodes.filter((n:any)=>/wall$/i.test(n.type)).map((n:any)=>n.id)
    assert.equal(selection.length,2)
    const names=async()=>{const {nodes}=await state();return selection.map((id:string)=>nodes.find((n:any)=>n.id===id).name)}
    await call('doc.execute',rename(selection[0],'Manual'))
    const manual=await names()
    const turn=async(text:string,run?:Parameters<typeof projectTurn>[4],signal=new AbortController().signal)=>
      projectTurn(store,p,{id,view:'3d',selection,files:[p.id],version:(await state()).version,confirm:true,text},signal,run)
    const apply=async(o:TurnOptions,i:number,name:string)=>o.call('lapin_execute',{command:'element.rename',args:JSON.stringify({id:selection[i],name})})
    const ok={threadId:'synthetic',answer:'完成'}
    const ask='仅测试合成墙体，不读取任何无关目录。用 lapin_nodes 查选中墙体，按 selection 数组顺序，用 lapin_execute 的 element.rename 命令改名，args 为 {id,name} 的 JSON 字符串。回读并简短回复。'
    // A single live turn cannot learn the target name from the simulated conversation.
    const nextName=mode==='1'?'A2':'Wall-'+randomUUID().slice(0,8)
    const instruction=mode==='1'?'将文本 A2 写入当前目录的 note.txt，供下一轮使用。':'将下次使用的墙名写入当前目录的 note.txt。'
    const result=await turn(ask+'将两面墙分别改名为 A1 和 B1。'+instruction,mode==='1'?undefined:async o=>{
      assert.ok(editing(store))
      assert.match(o.prompt,/Sources\/PointClouds\/synthetic.xyz/)
      assert.match(await o.call('lapin_nodes',{ids:selection}),/Manual/)
      assert.match(await o.call('lapin_files',{}),/synthetic.lapin/i)
      assert.match(await o.call('lapin_catalogue',{filter:'element.rename'}),/element.rename/)
      await apply(o,0,'A1')
      assert.equal((await names())[0],'A1')
      await apply(o,1,'B1')
      writeFileSync(join(o.workspace!,'note.txt'),nextName)
      return ok
    })
    assert.equal(result.writes,2)
    assert.deepEqual(await names(),['A1','B1'])
    const workspace=join(root,'Workspace')
    const note=join(workspace,'note.txt')
    if(!live)assert.deepEqual(readdirSync(workspace),['cache.xyz','inspect.py','note.txt'])
    if(mode!=='1')assert.ok(!JSON.stringify(p.dialogue).includes(nextName))
    t.diagnostic('First turn applied two native edits')
    const second=await turn(ask+'读取上一轮写入当前目录的 note.txt，把第一面墙改名为文件中的完整名称（去除首尾空白），第二面墙保持不动。',live?undefined:async o=>{
      assert.equal(o.workspace,workspace)
      assert.match(await o.call('lapin_files',{}),/note.txt/)
      await apply(o,0,readFileSync(note,'utf8'))
      return ok
    })
    assert.equal(second.writes,1)
    assert.deepEqual(await names(),[nextName,'B1'])
    assert.equal(readFileSync(note,'utf8').trim(),nextName)
    assert.deepEqual(await changes(),[...selection].sort())
    assert.equal(p.direct!.length,1)
    assert.equal(p.versions.length,0)
    assert.equal(digestFile(path),hash)
    assert.deepEqual(readdirSync(join(root,'Models')).filter(file=>file.endsWith('.lapin')),[p.direct![0].modelFile!])
    await call('doc.undo')
    assert.deepEqual(await names(),['A1','B1'])
    await call('doc.undo')
    assert.deepEqual(await names(),manual)
    assert.deepEqual(await changes(),[selection[0]])
    await call('doc.redo')
    await call('doc.redo')
    assert.deepEqual(await names(),[nextName,'B1'])
    await assert.rejects(turn('bad command',async o=>{
      await apply(o,0,'Discard')
      await o.call('lapin_execute',{command:'missing.invalid',args:'{}'})
      return ok
    }),/未保留/)
    for(let i=0;i<50&&(await names())[0]!==nextName;i++)await new Promise(r=>setTimeout(r,20))
    assert.deepEqual(await names(),[nextName,'B1'])
    await assert.rejects(turn('fail',async o=>{await apply(o,0,'Discard');throw Error('failed')}),/failed/)
    assert.deepEqual(await names(),[nextName,'B1'])
    await assert.rejects(turn('race',async o=>{
      await call('doc.execute',rename(selection[0],'Later'))
      await apply(o,0,'Overwrite')
      return ok
    }),/已变化|已切换|其他编辑/)
    const cancel=new AbortController()
    await assert.rejects(turn('stop',async o=>{await apply(o,1,'Stop');cancel.abort();return ok},cancel.signal))
    for(let i=0;i<50&&(await names())[1]!=='B1';i++)await new Promise(r=>setTimeout(r,20))
    assert.deepEqual(await names(),['Later','B1'])
    assert.equal(editing(store),false)
    if(!live)assert.deepEqual(readdirSync(workspace),['cache.xyz','inspect.py','note.txt'])
    const saved=store.storage.load().projects[0].dialogue!
    assert.deepEqual(saved.map(m=>m.trace?.status),['done','done','done','done','failed','failed','failed','stopped'])
    assert.deepEqual(saved.map(m=>m.edits),[0,2,2,1,0,0,0,0])
    assert.ok(saved[2].trace!.steps.some(s=>s.kind==='tool'&&s.edit&&s.target===selection[0]))
    assert.ok(saved[0].trace!.steps.some(s=>s.kind==='file'&&s.file.name==='Workspace/inspect.py'))
    assert.ok(saved[1].trace!.steps.some(s=>s.kind==='file'&&s.file.action==='modified'))
    await call('project.save',{path})
    await call('project.new',{plain:true})
    await call('project.open',{path})
    assert.deepEqual(await names(),['Later','B1'])
    if(live)return
    p.versions.push({number:1,digest:hash,runId:id,directId:id,time:Date.now(),count:2})
    const history=async(o:TurnOptions)=>JSON.parse(await o.call('lapin_query',{name:'history.recent',args:'{}'})).steps
    const revert=(o:TurnOptions,seq:number,ids:string[])=>o.call('lapin_execute',{command:'history.revert',args:JSON.stringify({seq,ids})})
    await call('doc.execute',rename(selection[0],'History'))
    await call('doc.execute',rename(selection[1],'Keep'))
    await assert.rejects(turn('wrong target',async o=>{
      const [,step]=await history(o)
      await revert(o,step.seq,[selection[1]])
      return ok
    }),/全部构件/)
    assert.deepEqual(await names(),['History','Keep'])
    await assert.rejects(turn('cancel after inverse',async o=>{
      const [,step]=await history(o)
      await revert(o,step.seq,[selection[0]])
      throw Error('cancel test')
    }),/cancel test/)
    assert.deepEqual(await names(),['History','Keep'])
    await turn('only reverse first wall',async o=>{
      const [,step]=await history(o)
      assert.equal(step.canRevert,true)
      assert.equal(step.entities[0].id,selection[0])
      await revert(o,step.seq,[selection[0]])
      return ok
    })
    assert.deepEqual(await names(),['Later','Keep'])
    await turn('inspect conflict',async o=>{
      assert.equal((await history(o))[2].canRevert,false)
      return ok
    })
    await call('doc.undo')
    assert.deepEqual(await names(),['History','Keep'])
    await assert.rejects(turn('unreviewed restore',async o=>{
      await o.call('lapin_execute',{command:'version.restore',args:JSON.stringify({base:1,ids:[selection[0]]})})
      return ok
    }),/核对最近一次提交/)
    await turn('restore from v1',async o=>{
      const diff=JSON.parse(await o.call('lapin_query',{name:'version.changes',args:'{}'}))
      assert.equal(diff.base,1)
      await o.call('lapin_execute',{command:'version.restore',args:JSON.stringify({base:1,ids:[selection[0]]})})
      return ok
    })
    assert.equal((await names())[1],'Keep')
    assert.deepEqual(await changes(),[selection[1]])
    await call('doc.undo')
    assert.deepEqual(await names(),['History','Keep'])
  }finally{await closeEditors();store.close()}
})
