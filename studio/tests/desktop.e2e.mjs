// Opt-in Windows test. Drive the embedded WebView2 in an isolated profile.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createHash, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { chromium } from 'playwright-core'
import { makeRoom, reservePort } from './browser.mjs'
import { studioVersion } from '../version.mjs'
import { command } from './nativeCommand.ts'
import { observeFiles } from '../server/astraEvidence.ts'
import { ProjectDirectory } from '../server/projectDirectory.ts'

// Exercise the native 3D controls in a real WebView, including a survey without an editable model.
async function sectionSlice(page, surveyOnly) {
  const tool=page.locator('[data-tip-tool="scanAgent.sectionBox"]').first()
  if(!await tool.isVisible())await page.getByText('Scan2BIM',{exact:true}).first().click({timeout:5000})
  await tool.click({timeout:5000})
  const bar=page.locator('[data-section-box]:visible').first()
  await bar.waitFor({timeout:5000})
  const action=title=>bar.locator('[title="'+title+'"]')
  const edges=()=>bar.locator('.slice-grip').allTextContents().then(v=>v.map(Number))
  const prev=await action('前一片').boundingBox(),next=await action('后一片').boundingBox()
  assert.equal(prev.y,next.y,'slice navigation buttons stay together')
  await action('精确设置').click()
  const size=bar.getByLabel('Z 尺寸')
  await size.fill('100')
  await size.press('Enter')
  await bar.getByText('Z 厚 100 mm',{exact:true}).waitFor({timeout:5000})
  await action('精确设置').click()
  const before=await edges()
  assert.equal(before[1]-before[0],100)
  await action('后一片').click()
  assert.deepEqual(await edges(),before.map(x=>x+100))
  const band=await bar.locator('.slice-band').boundingBox()
  const x=band.x+band.width/2,y=band.y+band.height/2
  await page.mouse.move(x,y)
  await page.mouse.down()
  await page.mouse.move(x-32,y,{steps:6})
  await delay(130)
  const moved=await edges()
  assert.equal(moved[1]-moved[0],100)
  assert.ok(moved[0]<before[0]+100)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  assert.deepEqual(await edges(),before.map(n=>n+100))
  const grip=await bar.getByLabel('下界',{exact:true}).boundingBox()
  await page.mouse.move(grip.x+grip.width/2,grip.y+grip.height/2)
  await page.mouse.down()
  await page.mouse.move(grip.x+grip.width/2-18,grip.y+grip.height/2,{steps:5})
  await page.mouse.up()
  const adjusted=await edges()
  assert.ok(adjusted[0]<before[0]+100)
  assert.equal(adjusted[1],before[1]+100)
  await bar.getByText('Y',{exact:true}).click()
  await action('隐藏框').click()
  assert.equal(await page.locator('.section-box-handle:visible').count(),0)
  await action('显示框').click()
  await page.locator('.section-box-handle[data-shift]:visible').first().waitFor({timeout:5000})
  await page.mouse.move(10,10)
  await delay(250)
  await page.screenshot({path:'.artifacts/slice-'+(surveyOnly?'survey':'model')+'.png'})
  await action('关闭剖面框').click()
  await bar.waitFor({state:'hidden',timeout:5000})
}

// Seed two independent, locally generated deliveries. Never invoke a provider.
function seedReviews(root){
  mkdirSync(join(root,'Sources','Images'),{recursive:true})
  writeFileSync(join(root,'Sources','Images','现场.png'),Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'))
  const db=new ProjectDirectory(root)
  try{
    const data=db.load()
    const model=join(root,'Models','建筑.lapin')
    const hash=createHash('sha256').update(readFileSync(model)).digest('hex')
    for(const p of data.projects){
      const id=randomUUID(),dest=join(db.dir,'projects',p.id,'direct',id)
      mkdirSync(dest,{recursive:true})
      copyFileSync(model,join(dest,'draft.lapin'))
      p.direct=[{id,hash,sourceHash:data.hashes[p.id],status:'ready',imported:true,elements:1,
        commands:0,goal:'本机审查',started:Date.now(),ended:Date.now()}]
      copyFileSync(model,join(dest,'working.lapin'))
      const child=randomUUID(),revision=join(db.dir,'projects',p.id,'direct',child)
      mkdirSync(revision)
      copyFileSync(model,join(revision,'base.lapin'))
      copyFileSync(model,join(revision,'draft.lapin'))
      mkdirSync(join(root,'Workspace','分析'))
      writeFileSync(join(root,'Deliverables','交付.csv'),'id,area')
      writeFileSync(join(root,'Workspace','分析','usage.json'),'{}')
      p.direct.unshift({...p.direct[0],id:child,imported:false,goal:'核对北楼入口',
        revision:{id,hash,selection:[],view:'3d'},started:Date.now()+1,ended:Date.now()+2})
    }
    data.revision++
    db.commit(data)
  }finally{db.close()}
}

async function returnHome(page,url,name){
  await page.locator('button.brand').first().click({timeout:6000})
  const library=page.locator('#studio-library')
  await library.waitFor({timeout:5000})
  assert.ok(await page.locator('[data-template="house"]').isVisible())
  assert.ok(await page.locator('.recent-head').isVisible())
  assert.ok(await page.locator('[data-start=back]').isVisible())
  await page.locator('[data-start=scan]').click()
  assert.ok(await page.getByLabel('搜索工程').evaluate(el=>el===document.activeElement))
  if(name){
    const current=library.locator('[aria-current=true]')
    assert.equal(await current.locator('strong').innerText(),name)
    await page.screenshot({path:'.artifacts/studio-return.png'})
    await current.click()
  }else await page.locator('[data-start=back]').click()
  await library.waitFor({state:'detached',timeout:5000})
  assert.ok(await page.evaluate(()=>window.__TAURI_INTERNALS__.invoke('engine_url'))===url)
  console.log('Start screen round trip',name||'standalone')
}

// The desktop service can start before CDP attaches. The missing executable below
// isolates that interval too. Route every later check, including after navigation.
async function mockAstra(context,signedOut){
  const checks=[],unexpected=[]
  await context.route('**/api/astra/connection',async route=>{
    const request=route.request()
    const body=request.postDataJSON()
    checks.push({method:request.method(),header:request.headers()['x-lapin-studio'],body})
    if(body.refresh)signedOut=false
    await route.fulfill({json:{checkedAt:Date.now(),cli:'found',source:'override',version:body.refresh?'1.2.4':'1.2.3',
      service:'ready',engine:'found',modelSource:'default',model:'gpt-6.3-astra',effort:'high',
      ...signedOut?{auth:'signed-out'}:{auth:'signed-in',method:'chatgpt',maskedAccount:'t***'}}})
  })
  // The in-page stream stubs handle turns and steering. Never forward a missed call.
  await context.route(/\/api\/direct\/(turn|chat|start|steer)(\?|$)/,async route=>{
    unexpected.push(new URL(route.request().url()).pathname)
    await route.abort()
  })
  return {checks,unexpected}
}

async function checkConnection(page,right,mode,checks,login=false){
  const status=right.locator('.astra-connection > button').first()
  await status.filter({hasText:login?'Codex 未登录':'本机 Codex 已登录'}).waitFor({timeout:10000})
  assert.match(await status.innerText(),/gpt-6\.3-astra · 推理 高/)
  assert.deepEqual(checks.at(-1),{method:'POST',header:'1',body:{refresh:false}})
  const count=checks.length
  await status.click()
  const dialog=right.getByRole('dialog')
  await dialog.getByRole('heading',{name:'连接详情'}).waitFor()
  await dialog.getByText('1.2.3',{exact:true}).waitFor()
  await dialog.getByText(mode,{exact:true}).waitFor()
  await dialog.getByRole('button',{name:'Astra 设置'}).click()
  await dialog.getByText('工程权限 · 当前模式为'+mode,{exact:true}).waitFor()
  assert.equal(await dialog.locator('[aria-current=true] dt').innerText(),mode)
  await dialog.getByText('Lapin 默认',{exact:true}).waitFor()
  assert.equal(checks.length,count)
  await dialog.getByRole('button',{name:'重新检查'}).click()
  await dialog.getByText('1.2.4',{exact:true}).waitFor()
  await dialog.getByText('t***',{exact:true}).waitFor()
  assert.deepEqual(checks.slice(count),[{method:'POST',header:'1',body:{refresh:true}}])
  await page.screenshot({path:'.artifacts/astra-settings-'+(login?'analysis':'edit')+'.png'})
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'hidden'})
}

const archive=process.env.LAPIN_TEST_ARCHIVE
const desktop=process.env.LAPIN_TEST_DESKTOP
test('Tauri creates and reopens a project, sharing one engine and releasing its lock',
  {skip:(!desktop&&!archive) || process.platform!=='win32',timeout:210000},async()=>{
  const prefix=resolve(archive?realpathSync.native(tmpdir()):'.artifacts','desktop-test-')
  const root=mkdtempSync(prefix)
  const projects=join(root,'projects')
  const env={...process.env,LAPIN_PROJECT_USER_DATA:join(root,'profile'),WEBVIEW2_USER_DATA_FOLDER:join(root,'webview')}
  let exe=desktop
  if(archive){
    const clean=join(root,'独立 运行')
    mkdirSync(clean)
    execFileSync('tar.exe',['-xf',resolve(archive),'-C',clean],{windowsHide:true})
    const app=join(clean,'Lapin Studio')
    exe=join(app,'Lapin Studio.exe')
    for(const line of readFileSync(join(app,'SHA256SUMS.txt'),'utf8').trim().split('\n')){
      const hash=line.slice(0,64),file=line.slice(66)
      assert.equal(createHash('sha256').update(readFileSync(join(app,file))).digest('hex'),hash,file)
    }
    for(const key of Object.keys(env))if(/^(path$|node_|dotnet_|lapin_|cargo_|pnpm_)/i.test(key))delete env[key]
    // Windows resolves environment names case-insensitively only on process.env.
    env.PATH=join(process.env.SystemRoot,'System32')
    env.LAPIN_PROJECT_USER_DATA=join(root,'profile')
    env.LOCALAPPDATA=join(root,'appdata')
    const settings=join(env.LAPIN_PROJECT_USER_DATA,'Lapin','Studio')
    mkdirSync(settings,{recursive:true})
    writeFileSync(join(settings,'projects.txt'),'\ufeff'+projects+'\r\n')
  }else env.LAPIN_PROJECTS_ROOT=projects
  env.STUDIO_CODEX_BIN=join(root,'absent-cli','codex.exe')
  env.CODEX_HOME=join(root,'isolated-codex')
  assert.equal(existsSync(env.STUDIO_CODEX_BIN),false)
  let wall
  const review=!!process.env.LAPIN_TEST_WORKSPACE
  for(const round of (review?[0,1,2,3,4,5,6,7]:[0,1])){
    const first=round===0
    const fromTemplate=round===3
    const name=fromTemplate?'模板工程':'桌面测试工程'
    const port=await reservePort()
    // Reproduce the receiving side of a second window with its own debugging port.
    const args=round===7?['--studio-request='+JSON.stringify({name:'首次建模',create:true})]:round>=5?['--studio-request='+JSON.stringify({name:'另开工程',create:round===5,template:'twoStorey'})]:[]
    const child=spawn(exe,args,{cwd:root,windowsHide:true,env:{...env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port='+port}})
    const exit=once(child,'exit')
    let browser,page,astra
    try {
      for(let i=0;i<100 && child.exitCode===null;i++){
        if(await fetch('http://127.0.0.1:'+port+'/json/version').then(r=>r.ok).catch(()=>false))break
        await delay(250)
      }
      assert.equal(child.exitCode,null)
      browser=await chromium.connectOverCDP('http://127.0.0.1:'+port,{timeout:10000})
      const context=browser.contexts()[0]
      astra=await mockAstra(context,round===7)
      page=context.pages()[0] || await context.waitForEvent('page',{timeout:12000})
      const pageErrors=[]
      page.on('response',response=>{
        if(response.status()<400)return
        const path=new URL(response.url()).pathname
        if(path==='/api/engineering/cloud-fit'||path==='/api/astra/connection')
          astra.unexpected.push(path+' returned '+response.status())
        else if(response.status()===409)
          console.log('Desktop conflict',round,/^\/api\/[a-z-]+(?:\/[a-z-]+)?$/.test(path)?path:'other')
      })
      page.on('pageerror',e=>{
        pageErrors.push(e.message.slice(0,200))
        console.error((e.stack??e.message).replace(/127\.0\.0\.1:[^/]+/g,'localhost').slice(0,850))
      })
      page.on('console',e=>{if(e.type()==='error') console.error(e.text().replace(/127\.0\.0\.1:[^ ]+/g,'localhost').slice(0,230))})
      if(round===7){
        const panel=page.locator('.engineering-models')
        await panel.getByText('首次建模',{exact:true}).waitFor({timeout:20000})
        await panel.getByRole('button',{name:'导入点云'}).click()
        const dialog=page.getByRole('dialog')
        // Exercise real indexed streaming in the last, isolated first-model project.
        if(review){
          const rows=Array.from({length:10000},(_,i)=>((i%100)/10)+' '+(Math.floor(i/100)/10)+' 0').join('\n')
          writeFileSync(join(root,'room.xyz'),Array.from({length:100},(_,z)=>rows.replace(/ 0$/gm,' '+z/50)).join('\n')+'\n1 2 1\n')
        }
        await dialog.locator('input[type=file]').setInputFiles(join(root,'room.xyz'))
        await dialog.getByText('导入 1 份点云').click()
        if(review){
          await page.waitForFunction(()=>Number(document.querySelector('[data-direct-cloud]')?.dataset.directCloud)>0,null,{timeout:30000})
          await page.getByRole('button',{name:'点云显示设置',exact:true}).click()
          const options=page.getByRole('dialog',{name:'点云显示设置'})
          await options.getByLabel('显示密度').selectOption('full',{timeout:6000})
          await options.getByText('可见分块已全部加载',{exact:false}).waitFor({timeout:15000})
          await page.locator('[data-direct-cloud="1000001"]').first().waitFor({timeout:5000})
          await options.getByText('框选细化',{exact:true}).click()
          const overlay=page.locator('.survey-detail-draw')
          const rect=await overlay.boundingBox({timeout:5000})
          assert.ok(rect&&rect.width>100&&rect.height>100)
          await page.mouse.move(rect.x+rect.width*.4,rect.y+rect.height*.4)
          await page.mouse.down()
          await page.mouse.move(rect.x+rect.width*.6,rect.y+rect.height*.6,{steps:5})
          await page.mouse.up()
          await page.locator('.survey-detail-outline').waitFor({timeout:4000})
          await page.locator('.survey-detail-end').click()
          await page.locator('.survey-detail-outline').waitFor({state:'detached',timeout:4000})
          // Fail only the added station's hierarchy. The original million points
          // must remain visible, and a repair must not rebuild the healthy scan.
          await page.evaluate(()=>{
            const fetch=window.fetch
            window.fetch=(url,options)=>{
              const ids=String(url).match(/projects\/([a-f0-9]+)\/scans\/([a-f0-9]+)\/tiles$/)
              if(ids&&ids[1]!==ids[2]&&!window.repairRequest)return Promise.resolve(new Response(null,{status:409}))
              if(String(url).endsWith('/api/index'))window.repairRequest=JSON.parse(options.body)
              return fetch(url,options)
            }
          })
          const other=join(root,'upper_floor_scanner_0005.xyz')
          writeFileSync(other,'2 2 1\n3 2 1\n2 3 1\n3 3 1\n')
          await panel.getByLabel('追加点云').click({timeout:5000})
          await dialog.locator('input[type=file]').setInputFiles(other,{timeout:5000})
          await dialog.getByText('追加 1 份点云').click({timeout:5000})
          await panel.getByText('修复异常索引 · 1').waitFor({timeout:15000})
          await page.locator('[data-direct-cloud="1000005"]').first().waitFor({timeout:10000})
          await panel.getByLabel('工程设置').click({timeout:5000})
          await dialog.getByText('全选结果').click({timeout:5000})
          await dialog.getByText('重建所选 · 2').waitFor({timeout:5000})
          await dialog.getByLabel('只看异常和处理中').check({timeout:5000})
          assert.equal(await dialog.locator('.ls-library-row').count(),1)
          await dialog.getByText('修复全部异常 · 1').click({timeout:5000})
          await dialog.getByText('当前筛选范围没有异常或正在处理的点云。').waitFor({timeout:15000})
          const batch=await page.evaluate(()=>window.repairRequest)
          assert.equal(batch.sources.length,1)
          assert.notEqual(batch.sources[0],batch.project)
          await dialog.getByText('完成',{exact:true}).click({timeout:5000})
          await page.locator('[data-direct-cloud="1000005"]').first().waitFor({timeout:10000})
          await panel.getByLabel('仅显示 upper_floor_scanner_0005.xyz',{exact:true}).click({timeout:5000})
          await page.locator('[data-direct-cloud="4"]').first().waitFor({timeout:10000})
          await panel.getByRole('button',{name:'恢复组合'}).click({timeout:5000})
          await page.locator('[data-direct-cloud="1000005"]').first().waitFor({timeout:10000})
          const aligned=join(projects,'首次建模','Workspace','Aligned')
          mkdirSync(aligned,{recursive:true})
          const product=join(aligned,'upper_floor_scanner_0005.xyz')
          writeFileSync(product,'0 0 0\n10 10 2\n0 10 0\n')
          await panel.getByLabel('刷新目录').click({timeout:5000})
          await panel.getByLabel('仅显示 Workspace/Aligned/upper_floor_scanner_0005.xyz',{exact:true}).click({timeout:6000})
          await page.locator('[data-direct-cloud="3"]').first().waitFor({timeout:15000})
          const alignedRow=panel.getByTitle(/^Workspace\/Aligned\/upper_floor_scanner_0005.xyz ·/)
          const gap=await alignedRow.locator('.cloud-name').evaluate(label=>{
            const [head,tail]=label.children
            const range=document.createRange()
            range.selectNodeContents(head)
            return tail.getBoundingClientRect().left-range.getBoundingClientRect().right
          })
          assert.ok(gap<1,'filename suffix must immediately follow its prefix')
          await alignedRow.click({timeout:5000})
          await alignedRow.click({button:'right'})
          await page.getByRole('menuitem',{name:'在资源管理器中打开'}).waitFor({timeout:3000})
          await page.keyboard.press('Escape')
          assert.equal(await panel.getByRole('searchbox').count(),4)
          await panel.getByLabel('搜索Codex 工作区').fill('Aligned')
          assert.equal(await panel.locator('.project-source').filter({hasText:'upper_floor_scanner_0005.xyz'}).count(),1)
          await panel.getByLabel('搜索Codex 工作区').clear()
          const folder=panel.getByLabel('切换目录 Workspace/Aligned')
          const button=await folder.boundingBox(),title=await panel.getByText('Aligned',{exact:true}).boundingBox()
          assert.ok(button&&title&&Math.abs(button.y+button.height/2-title.y-title.height/2)<3)
          assert.ok(Math.abs(button.x-(await panel.getByLabel('显示 Workspace/Aligned/upper_floor_scanner_0005.xyz',{exact:true}).boundingBox()).x)<2)
          await panel.getByLabel('打开工程所在文件夹',{exact:true}).waitFor()
          await panel.getByLabel('工程设置').click()
          await dialog.getByLabel('查找点云').fill('Workspace/Aligned')
          assert.equal(await dialog.locator('.ls-library-row').count(),1)
          await dialog.getByLabel('最大并行任务数').selectOption('1')
          await page.waitForFunction(()=>document.querySelector('dialog select')?.value==='1')
          await dialog.getByText('完成',{exact:true}).click()
          await panel.screenshot({path:'.artifacts/cloud-tree.png'})
          await page.locator('.cloud-properties').getByText('工作区结果').waitFor({timeout:5000})
          writeFileSync(product,'0 0 0\n10 10 2\n0 10 0\n3 0 0\n4 0 0\n')
          await page.locator('[data-direct-cloud="5"]').first().waitFor({timeout:15000})
          await panel.getByRole('button',{name:'恢复组合'}).click({timeout:5000})
          for(const name of ['room.xyz','upper_floor_scanner_0005.xyz','Workspace/Aligned/upper_floor_scanner_0005.xyz'])
            assert.equal(await panel.getByLabel('显示 '+name,{exact:true}).getAttribute('aria-pressed'),name.startsWith('Workspace')?'false':'true')
          await page.locator('[data-direct-cloud="1000005"]').first().waitFor({timeout:15000})
          const source=join(projects,'首次建模','Sources','upper_floor_scanner_0005.xyz')
          assert.deepEqual(readFileSync(source),readFileSync(other))
          await panel.locator('.project-source button').filter({hasText:'upper_floor_scanner_0005.xyz'}).click({timeout:5000})
          const props=page.locator('.cloud-properties')
          await props.getByText('替换工程内文件或恢复备份').click({timeout:5000})
          const write=async index=>{
            await props.getByLabel('选择写入内容').selectOption({index},{timeout:5000})
            await props.getByText('核对目标',{exact:true}).click({timeout:5000})
            await props.getByText('确认备份并替换',{exact:true}).click({timeout:5000})
            await props.getByText('已备份、替换并重新加载。',{exact:true}).waitFor({timeout:20000})
          }
          await write(1)
          assert.deepEqual(readFileSync(source),readFileSync(product))
          await write(2)
          assert.deepEqual(readFileSync(source),readFileSync(other))
        }else await page.locator('[data-direct-cloud="144000"]').first().waitFor({timeout:30000})
        if(review)await sectionSlice(page,true)
        const right=page.locator('[data-agent-dock=right]')
        await right.getByRole('tab',{name:'Astra'}).click()
        const input=right.getByLabel('发消息给 Astra')
        await input.fill('建两面墙')
        await right.getByText('请查看上方连接详情，修复后重新检查。',{exact:true}).waitFor({timeout:10000})
        const send=right.getByRole('button',{name:'发送',exact:true})
        assert.ok(await send.isDisabled())
        await checkConnection(page,right,'工程分析',astra.checks,true)
        assert.ok(await send.isEnabled())
        await right.getByRole('button',{name:'引用点云'}).click()
        await right.getByLabel('引用 room.xyz',{exact:true}).check()
        await right.getByRole('button',{name:'完成',exact:true}).click()
        assert.equal(await input.inputValue(),'建两面墙')
        await right.getByRole('button',{name:'Astra 设置'}).click()
        await right.getByRole('dialog').getByText('工程权限 · 当前模式为重建模型',{exact:true}).waitFor()
        await page.keyboard.press('Escape')
        await right.getByRole('button',{name:'重建模型',exact:true}).click()
        // Use the actual initialization and document transition. Stub all provider calls.
        await page.evaluate(()=>{
          const original=window.fetch
          window.fetch=(url,options)=>{
            if(!String(url).endsWith('/api/direct/turn')){
              if(/\/direct\/(start|chat)$/.test(String(url)))throw Error('Unexpected agent request')
              return original(url,options)
            }
            window.pendingTurn=JSON.parse(options.body)
            return Promise.resolve(new Response('{"delta":"检查资料"}\n{"done":true}\n',{headers:{'Content-Type':'application/x-ndjson'}}))
          }
        })
        await right.getByText('确认发送').click()
        await page.waitForFunction(()=>!!window.pendingTurn,null,{timeout:30000})
        const turn=await page.evaluate(()=>window.pendingTurn)
        assert.equal(turn.confirm,true)
        assert.ok(turn.id&&Number.isInteger(turn.version))
        assert.deepEqual(turn.files,[turn.project])
        assert.equal(turn.text,'建两面墙')
        assert.ok(existsSync(join(projects,'首次建模','Models','首次建模.lapin')))
        await right.getByText('发送',{exact:true}).waitFor({timeout:6000})
        await right.getByRole('button',{name:'Astra 设置'}).click()
        const settings=right.getByRole('dialog')
        await settings.getByText('工程权限 · 当前模式为模型编辑',{exact:true}).waitFor({timeout:5000})
        await settings.getByText(/^成功 ·/).waitFor({timeout:5000})
        await page.keyboard.press('Escape')
        if(review){
          const engineUrl=await page.evaluate(()=>window.__TAURI_INTERNALS__.invoke('engine_url'))
          const wallArgs={x1:0,y1:0,x2:10,y2:0,height:3}
          await command(engineUrl,'doc.execute',{command:'architecture.addWall',args:wallArgs})
          const toggle=page.getByRole('button',{name:'叠加点云',exact:true})
          if(await toggle.getAttribute('aria-pressed')!=='true')await toggle.click()
          const fitButton=page.getByRole('button',{name:'点云贴合度'})
          await fitButton.click({timeout:10000})
          const fit=page.getByRole('dialog',{name:'点云贴合度'})
          await fit.getByText('计算距离并着色').click({timeout:5000})
          await fit.getByText('取消计算').click({timeout:4000})
          assert.equal(await fit.getByLabel('距离统计').count(),0)
          const started=performance.now()
          await fit.getByText('计算距离并着色').click({timeout:5000})
          await fit.getByLabel('距离统计').waitFor({timeout:30000})
          console.log('C2M stream calculate and save ms',Math.round(performance.now()-started))
          assert.match(await fit.innerText(),/1,000,00[15] 点/)
          await page.screenshot({path:'.artifacts/cloud-fit-stream.png'})
          await fitButton.click()
          await sectionSlice(page,false)
          assert.equal(await fitButton.getAttribute('aria-pressed'),'true')
          await fitButton.click()
          await fit.getByLabel('距离统计').waitFor({timeout:5000})
          await command(engineUrl,'doc.execute',{command:'architecture.addWall',args:{...wallArgs,y1:4,y2:4}})
          await fit.getByRole('alert').filter({hasText:'过期'}).waitFor({timeout:10000})
          await fit.getByText('重新计算',{exact:true}).waitFor()
          assert.equal(await fit.getByLabel('距离统计').count(),0)
          assert.equal(await fitButton.getAttribute('aria-pressed'),'false')
          await fitButton.click()
          await page.keyboard.press('Control+s')
          await page.getByText('编辑未保存',{exact:true}).waitFor({state:'hidden',timeout:5000})
        }
        assert.deepEqual(pageErrors,[])
        await page.evaluate(()=>{void window.__TAURI_INTERNALS__.invoke('plugin:window|close',{label:'main'})})
        assert.equal((await Promise.race([exit,delay(15000,[null],{ref:false})]))[0],0)
        console.log('First reconstruction uses live editor')
        continue
      }
      if(round>=5){
        const project=page.locator('.engineering-models').getByText('另开工程',{exact:true})
        await project.waitFor({timeout:20000})
        const url=await page.evaluate(()=>window.__TAURI_INTERNALS__.invoke('engine_url'))
        if(round===5){
          for(let i=0;i<35;i++){
            if(JSON.stringify((await command(url,'doc.snapshot',{})).nodes).includes('First floor'))break
            await delay(200)
          }
          assert.ok(JSON.stringify((await command(url,'doc.snapshot',{})).nodes).includes('First floor'))
        }
        await page.reload()
        await project.waitFor({timeout:15000})
        assert.ok(await page.evaluate(()=>window.__TAURI_INTERNALS__.invoke('engine_url'))===url)
        await page.evaluate(()=>{void window.__TAURI_INTERNALS__.invoke('plugin:window|close',{label:'main'})})
        assert.equal((await Promise.race([exit,delay(15000,[null],{ref:false})]))[0],0)
        new ProjectDirectory(join(projects,'另开工程')).close()
        console.log('Second window',round===5?'create':'reopen')
        continue
      }
      await page.locator('.lp-project-start').waitFor({timeout:15000})
      if(archive){
        const updates=page.locator('#studio-library').getByRole('button',{name:'检查更新',exact:true})
        await updates.waitFor({state:'visible',timeout:5000})
        assert.equal(await page.evaluate(()=>window.__TAURI_INTERNALS__.invoke('plugin:app|version')),studioVersion)
        if(first){
          const library=page.locator('#studio-library')
          const settings=join(env.LAPIN_PROJECT_USER_DATA,'Lapin','Studio')
          await library.getByRole('button',{name:'更改目录'}).waitFor()
          await library.getByRole('button',{name:'恢复默认目录'}).waitFor()
          const expected=join(root,'其他目录')
          writeFileSync(join(settings,'projects.txt'),expected)
          await library.getByLabel('刷新工程列表').click()
          await library.locator('.lp-directory').filter({hasText:expected}).waitFor({timeout:5000})
          assert.equal(readFileSync(join(settings,'projects.txt'),'utf8'),expected)
          writeFileSync(join(settings,'projects.txt'),projects)
          const stale=await page.evaluate(async expectedFolder=>{
            try {
              await window.__TAURI_INTERNALS__.invoke('studio_open',{name:'旧目录',create:true,expectedFolder})
              return false
            } catch(e){return String(e).includes('工程目录已更改')}
          },expected)
          assert.ok(stale)
          assert.ok(!existsSync(join(projects,'旧目录')))
          await library.getByLabel('刷新工程列表').click()
          await library.locator('.lp-directory').filter({hasText:projects}).waitFor({timeout:5000})
          const open=library.getByRole('button',{name:'Astra 设置',exact:true})
          await open.click()
          const prefs=library.getByRole('dialog',{name:'Astra 设置'})
          await prefs.getByText('CLI 验证失败',{exact:true}).waitFor({timeout:10000})
          assert.equal(await prefs.getByRole('button',{name:'登录 Codex'}).isDisabled(),true)
          await prefs.getByRole('combobox',{name:'模型',exact:true}).selectOption('gpt-5')
          await prefs.getByRole('combobox',{name:'推理强度',exact:true}).selectOption('medium')
          await prefs.getByRole('button',{name:'保存并检查'}).click()
          await prefs.locator('dd').filter({hasText:'本机设置'}).waitFor({timeout:10000})
          assert.deepEqual(JSON.parse(readFileSync(join(settings,'astra.json'),'utf8')),
            {binary:null,automatic:false,model:'gpt-5',effort:'medium'})
          await page.keyboard.press('Escape')
          await open.click()
          await prefs.getByText('CLI 验证失败',{exact:true}).waitFor({timeout:10000})
          assert.equal(await prefs.getByRole('combobox',{name:'推理强度',exact:true}).inputValue(),'medium')
          await prefs.getByRole('button',{name:'恢复默认设置'}).click()
          await prefs.getByText('Lapin 默认',{exact:true}).waitFor({timeout:10000})
          await page.keyboard.press('Escape')
        }
      }
      assert.equal(await page.locator('.lp-directory').innerText(),projects)
      if(review){
        await page.locator('.start-right [data-template="house"]').waitFor({timeout:5000})
        await page.locator('[data-start=scan]:enabled').waitFor({timeout:15000})
        await page.locator('#splash').waitFor({state:'detached'})
        assert.equal(await page.locator('.safe-mode-band').count(),0)
        for(const selector of ['[data-testid=new-project-standard] select','[data-start=templates]','[data-start=open-server]',
          '[data-start=optimize-ifc]','[data-testid=launch-sandbox]','.start-lang select','.recent-head','.start-foot']){
          assert.ok(await page.locator(selector).isVisible(),selector)
        }
        if(first){
          await page.locator('[data-start=scan]').click()
          assert.ok(await page.getByLabel('搜索工程').evaluate(el=>el===document.activeElement))
          await page.locator('[data-start=templates]').click()
          await page.getByRole('dialog').first().waitFor({timeout:5000})
          await page.getByRole('dialog').first().locator('button.icon').first().click()
          await page.getByRole('dialog').first().waitFor({state:'hidden',timeout:5000})
        }else if(round===2){
          await page.locator('#splash').waitFor({state:'detached'})
          assert.equal(await page.locator('.recent').filter({hasText:'working.lapin'}).count(),0)
          await page.screenshot({path:'.artifacts/studio-home.png'})
        }
        if(round===4){
          const url=await page.evaluate(()=>window.__TAURI_INTERNALS__.invoke('engine_url'))
          await page.locator('[data-template="twoStorey"]').click()
          await page.locator('[data-panel-id=browser] .panel.browser').first().waitFor({timeout:15000})
          assert.ok(JSON.stringify((await command(url,'doc.snapshot',{})).nodes).includes('First floor'))
          assert.equal(await page.locator('.engineering-models').count(),0)
          await returnHome(page,url)
          assert.ok(JSON.stringify((await command(url,'doc.snapshot',{})).nodes).includes('First floor'))
          await page.evaluate(()=>window.__TAURI_INTERNALS__.invoke('plugin:window|close',{label:'main'}))
          assert.equal((await Promise.race([exit,delay(15000,[null],{ref:false})]))[0],0)
          continue
        }
      }
      if(first||fromTemplate){
        if(fromTemplate)await page.getByLabel('新工程模板').selectOption('twoStorey')
        await page.getByLabel('新工程名称').fill(name)
        await page.getByText('新建工程',{exact:true}).click()
      }else {
        await page.getByLabel('新工程名称').fill(name)
        await page.getByText('新建工程',{exact:true}).click()
        await page.getByRole('alert').filter({hasText:'已存在'}).waitFor({timeout:8000})
        if(review){
          await page.getByLabel('搜索工程').fill('桌面')
          if(round===1)await page.getByLabel('置顶 '+name).click()
          await page.getByLabel('取消置顶 '+name).waitFor({timeout:5000})
          await page.getByText(round===1?/建筑\.lapin ·/:/工作模型 ·/).waitFor({timeout:5000})
        }
        await page.getByText(name,{exact:true}).click()
      }
      const panel=page.locator('.engineering-models')
      const left=page.locator('[data-agent-dock=browser]')
      const versions=left.getByRole('tab',{name:'版本控制'})
      await panel.getByText(name,{exact:true}).waitFor({timeout:30000})
      const url=await page.evaluate(()=>window.__TAURI_INTERNALS__.invoke('engine_url'))
      assert.ok(await page.evaluate(async()=>{
        const {base}=await window.__TAURI_INTERNALS__.invoke('studio_library')
        const r=await fetch(base+'/api/engine',{headers:{'X-Lapin-Studio':'1'}})
        const desktop=new URL(await window.__TAURI_INTERNALS__.invoke('engine_url'))
        if(!/^[0-9a-f]{64}$/.test(desktop.searchParams.get('window')??''))return false
        desktop.search=''
        return r.ok && (await r.json()).url===desktop.href
      }))
      if(fromTemplate){
        let names=''
        for(let i=0;i<35;i++){
          names=JSON.stringify((await command(url,'doc.snapshot',{})).nodes)
          if(names.includes('First floor')&&names.includes('Foundations'))break
          await delay(200)
        }
        assert.ok(names.includes('First floor')&&names.includes('Foundations'),'template creates its own levels')
      }else if(first){
        assert.equal(await page.evaluate(async()=>{
          const {base}=await window.__TAURI_INTERNALS__.invoke('studio_library')
          return (await fetch(base+'/api/desktop/can-close',{method:'POST',headers:{'X-Lapin-Studio':'1','Content-Type':'application/json'},body:'{}'})).ok
        }),true)
        const source=join(root,'room.xyz')
        makeRoom(source)
        await panel.getByRole('button',{name:'导入点云'}).click()
        const dialog=page.getByRole('dialog')
        assert.equal(await dialog.getByLabel('导入到').count(),0)
        await dialog.locator('input[type=file]').setInputFiles(source)
        await dialog.getByText('导入 1 份点云').click()
        await page.locator('[data-direct-cloud="144000"]').first().waitFor({timeout:30000})
        if(review){
          assert.equal(await panel.getByLabel('旧工程资料').count(),0)
          await panel.getByLabel('追加点云').click()
          assert.equal(await dialog.getByLabel('导入到').count(),0)
          await dialog.locator('input[type=file]').setInputFiles(source)
          await dialog.getByText('追加 1 份点云').waitFor()
          await dialog.getByRole('button',{name:'关闭'}).click()
          await dialog.waitFor({state:'hidden',timeout:3000})
          await returnHome(page,url,name)
          await page.locator('[data-direct-cloud="144000"]').first().waitFor({timeout:10000})
          const bounds=await panel.evaluate(p=>{
            const side=p.closest('[data-panel-id="browser"]')
            const col=side.parentElement
            const saved=col.style.cssText
            try{
              return [240,390].map(width=>{
                col.style.setProperty('width',width+'px','important')
                const diff=side.clientWidth-p.getBoundingClientRect().width
                return [side.clientWidth,diff,side.clientWidth-side.querySelector('[data-agent-dock=browser]').getBoundingClientRect().width]
              })
            }finally{col.style.cssText=saved}
          })
          console.log('Browser widths and unused space',bounds)
          assert.ok(bounds.every(([,top,bottom])=>Math.abs(top)<2&&Math.abs(bottom)<2))
          await page.locator('#splash').waitFor({state:'detached'})
          assert.equal(await page.locator('.safe-mode-band').count(),0)
          await page.screenshot({path:'.artifacts/studio-scan.png'})
          const host=page.locator('[data-agent-dock=browser]')
          const navTabs=host.locator(':scope > .side-tabs [role=tab]')
          assert.deepEqual(await navTabs.allTextContents(),['工程','版本控制','浏览器'])
          const eye=panel.getByLabel('显示 room.xyz',{exact:true})
          await eye.click()
          assert.equal(await eye.getAttribute('aria-pressed'),'false')
          assert.equal(await panel.getByRole('checkbox').count(),0)
          await eye.click()
          assert.equal(await eye.getAttribute('aria-pressed'),'true')
          await navTabs.nth(2).click()
          const native=host.locator('nav.panel.browser')
          for(const i of [1,2,3,0]){
            await native.locator('.browser-tabs [role=tab]').nth(i).click()
            const gaps=await native.evaluate(nav=>{
              const area=nav.closest('[data-agent-dock=browser]')
              const col=area.closest('.side').parentElement
              const saved=col.style.cssText
              try{
                return [240,390].map(w=>{
                  col.style.setProperty('width',w+'px','important')
                  return Math.round(area.getBoundingClientRect().bottom-nav.getBoundingClientRect().bottom)
                })
              }finally{col.style.cssText=saved}
            })
            console.log('Browser tab',i,'bottom gaps',gaps)
            assert.ok(gaps.every(g=>Math.abs(g)<2))
            if(i===3)await page.screenshot({path:'.artifacts/studio-groups.png'})
          }
          await host.locator('.side-tabs [role=tab]').first().click()
        }
        await page.reload()
        await page.locator('[data-direct-cloud="144000"]').first().waitFor({timeout:30000})
        await command(url,'doc.execute',{command:'architecture.addWall',args:{x1:0,y1:0,x2:4,y2:0,height:3}})
        wall=(await command(url,'doc.snapshot',{})).nodes.find(n=>/wall$/i.test(n.type))?.id
        assert.ok(wall)
        if(review)await command(url,'doc.execute',{command:'element.rename',args:{id:wall,name:'围护 180'}})
        if(review)await command(url,'doc.execute',{command:'architecture.addDoor',args:{wallId:wall,x:2,y:0}})
        await panel.getByRole('button',{name:'另存当前模型到工程'}).click()
        await panel.getByLabel('模型名称').fill('建筑')
        await panel.getByText('保存',{exact:true}).click()
        await panel.getByText('建筑.lapin').waitFor({timeout:20000})
        assert.ok(existsSync(join(projects,name,'Models','建筑.lapin')))
      } else {
        if(!review)await panel.getByText('建筑.lapin').click()
        for(let i=0;i<60;i++) {
          if((await command(url,'doc.snapshot',{})).nodes.some(n=>n.id===wall))break
          await delay(200)
        }
        const doc=await command(url,'doc.snapshot',{})
        assert.equal(doc.state.dirty,false)
        assert.ok(doc.nodes.some(n=>n.id===wall))
        if(review&&round===1){
          assert.ok(doc.state.path.endsWith('建筑.lapin'))
          const right=page.locator('[data-agent-dock=right]')
          const tabs=right.locator(':scope > .side-tabs [role=tab]')
          assert.deepEqual(await tabs.allTextContents(),['属性','Astra'])
          assert.equal(await panel.locator('.rev-row').count(),0)
          await panel.getByRole('button',{name:/工作模型/}).click()
          await page.locator('.astra-bar').getByText('工作模型').waitFor({timeout:10000})
          await panel.locator('.model-file[aria-current=true]').filter({hasText:'工作模型'}).waitFor()
          await right.getByRole('tab',{name:'属性'}).click()
          assert.equal(await right.locator('[data-testid=assistant-panel]').count(),0)
          await right.getByRole('tab',{name:'Astra'}).click()
          await checkConnection(page,right,'模型编辑',astra.checks)
          assert.equal(await right.getByLabel('协作方式').count(),0)
          assert.equal(await right.getByLabel('给 Codex 的指令').count(),0)
          const changes=page.locator('.project-changes')
          assert.equal(await right.getByText('任务详情').count(),0)
          await right.getByText('核对北楼入口').waitFor({timeout:5000})
          const compose=right.getByLabel('发消息给 Astra')
          const mapTools=page.locator('[data-overlay="astra-places"]')
          const cloudToggle=page.getByRole('button',{name:'叠加点云',exact:true})
          const hadCloud=await cloudToggle.getAttribute('aria-pressed')==='true'
          if(!hadCloud)await cloudToggle.click()
          await page.locator('[data-direct-cloud="144000"]').first().waitFor({timeout:30000})
          await page.getByRole('button',{name:'点云显示设置',exact:true}).click()
          const cloudMenu=page.getByRole('dialog',{name:'点云显示设置'})
          await cloudMenu.getByLabel('显示密度').waitFor({timeout:5000})
          assert.equal(await cloudMenu.getByText(/显示坐标|配准来源与范围|清除临时配准/).count(),0)
          await page.getByRole('button',{name:'点云显示设置',exact:true}).click()
          const fitButton=page.getByRole('button',{name:'点云贴合度'})
          await fitButton.click({timeout:5000})
          const fit=page.getByRole('dialog',{name:'点云贴合度'})
          // Observe the production worker and GPU uploads, without replacing their results.
          function observeFit(){
            const probe=window.fitProbe={queries:0,points:0,rebins:0,colored:0,indices:0}
            const post=Worker.prototype.postMessage
            Worker.prototype.postMessage=function(message,...rest){
              if(message?.rules&&message.total===144000){
                if(message.parts)probe.queries++
                else probe.rebins++
              }
              if(message?.xyz&&message.stride===4)probe.points+=message.xyz.length/4
              return post.call(this,message,...rest)
            }
            const gl=WebGL2RenderingContext.prototype, upload=gl.bufferData
            gl.bufferData=function(target,data,...rest){
              // Original RGBA is interleaved after XYZ. C2M uses a packed color attribute.
              if(target===this.ARRAY_BUFFER&&data instanceof Uint8Array&&data.length===144000*16)probe.colored=0
              if(target===this.ARRAY_BUFFER&&data instanceof Uint8Array&&data.length===144000*4){
                let count=0
                for(let i=0;i<data.length;i+=4)
                  if(data[i]===18&&data[i+1]===52&&data[i+2]===86)count++
                probe.colored=count
              }
              if(target===this.ELEMENT_ARRAY_BUFFER&&data instanceof Uint32Array)probe.indices=data.length
              return upload.call(this,target,data,...rest)
            }
          }
          await page.evaluate(observeFit)
          await fit.getByLabel('距离阈值').fill('25')
          await fit.getByText('计算距离并着色').click({timeout:5000})
          await fit.getByLabel('距离统计').waitFor({timeout:15000})
          assert.match(await fit.innerText(),/144,000 点/)
          assert.equal(await fit.locator('.fit-band').count(),5)
          assert.equal(await fitButton.getAttribute('aria-pressed'),'true')
          await page.screenshot({path:'.artifacts/cloud-fit.png'})
          const stats=fit.getByLabel('距离统计')
          assert.match(await stats.innerText(),/整模 · 2 个实体/)
          assert.equal(await stats.locator('b').innerText(),'5.5%')
          assert.deepEqual(await stats.locator('.cf-stats div div').allTextContents(),['2345.5 mm','4860.0 mm','2399.5 mm'])
          const bins=()=>stats.locator('.fit-band').evaluateAll(rows=>rows.map(row=>Number(row.title.replace(/\D/g,''))))
          const initial=await bins()
          assert.equal(initial.reduce((a,b)=>a+b),144000)
          await fitButton.click()
          await page.locator('button[data-tab=view]').click({timeout:5000})
          await page.getByText('平面图',{exact:true}).first().click({timeout:5000})
          await fitButton.waitFor({state:'detached',timeout:5000})
          await page.getByTestId('quick-view.3d').click({timeout:5000})
          await fitButton.filter({hasText:'5.5%'}).waitFor({timeout:15000})
          assert.equal(await fitButton.getAttribute('aria-pressed'),'true')
          const legend=page.getByLabel('贴合度图例')
          await legend.getByLabel('关闭图例').click({timeout:5000})
          await legend.waitFor({state:'detached'})
          assert.equal(await fitButton.getAttribute('aria-pressed'),'true')
          await fitButton.click()
          assert.deepEqual(await bins(),initial)
          await fit.getByLabel('距离阈值').fill('60')
          await stats.getByText('≤ 60 mm · '+initial.slice(0,3).reduce((a,b)=>a+b).toLocaleString('en-US')+' 点').waitFor()
          assert.deepEqual(await bins(),initial)
          const colors=fit.getByRole('tab',{name:'着色'})
          const analysis=fit.getByRole('tab',{name:'分析'})
          await colors.click()
          const icons=await fit.locator('.cf-row > button svg').evaluateAll(nodes=>nodes.map(node=>{
            const icon=node.getBoundingClientRect(),button=node.parentElement.getBoundingClientRect()
            return icon.width>=13&&icon.height>=13&&icon.left>=button.left&&icon.right<=button.right
          }))
          assert.equal(icons.length,9)
          assert.ok(icons.every(Boolean),'All five visibility and four remove icons must fit their buttons')
          await fit.getByLabel('在视口显示图例').check()
          // A panel overlapping the legend temporarily hides it on compact viewports.
          await fitButton.click()
          await legend.waitFor({timeout:5000})
          await fitButton.click()
          await colors.click()
          await fit.getByLabel('第 5 档颜色 HEX').fill('#123456')
          const checkPaint=async count=>page.waitForFunction(n=>window.fitProbe.colored===n,count,{timeout:5000})
          await checkPaint(initial[4])
          await fit.getByLabel('第 4 档上限').fill('500')
          await analysis.click()
          await stats.locator('.fit-band').last().filter({hasText:'500'}).waitFor()
          const changed=await bins()
          assert.ok(changed[4]>0&&changed[4]<initial[4])
          await checkPaint(changed[4])
          await colors.click()
          await fit.getByLabel('显示第 4 档').click()
          await fit.getByLabel('仅看超差').check()
          await page.waitForFunction(n=>window.fitProbe.indices===n,changed[4],{timeout:5000})
          await page.screenshot({path:'.artifacts/cloud-fit-colors.png'})
          await analysis.click()
          assert.deepEqual(await bins(),changed)
          const saved=await stats.innerText()
          await fit.getByText('关闭着色',{exact:true}).click()
          assert.equal(await fitButton.getAttribute('aria-pressed'),'false')
          await checkPaint(0)
          await fit.getByText('开启着色',{exact:true}).click()
          await checkPaint(changed[4])
          const before=await page.evaluate(()=>window.fitProbe)
          console.log('C2M before reload',before)
          assert.equal(before.queries,1)
          assert.equal(before.points,144000)
          assert.equal(before.rebins,2)
          await fitButton.click()
          // Analysis saves its own cache. Rewriting the clean seeded revision would
          // change its attribution for the version-control regression below.
          assert.equal((await command(url,'doc.snapshot',{})).state.dirty,false)
          // The delivery file has identical geometry but a different cache scope.
          await panel.locator('button[title="Models/建筑.lapin"]').click()
          await panel.locator('[aria-current="true"]').getByText('建筑.lapin').waitFor({timeout:10000})
          await fitButton.waitFor({state:'detached',timeout:5000})
          assert.equal(await page.getByLabel('贴合度图例').count(),0)
          await panel.getByRole('button',{name:/工作模型/}).click()
          await panel.locator('.model-file[aria-current=true]').filter({hasText:'工作模型'}).waitFor()
          await page.addInitScript(observeFit)
          await page.reload()
          await page.locator('.astra-bar').getByText('工作模型',{exact:true}).waitFor({timeout:15000})
          await right.getByRole('tab',{name:'Astra'}).click()
          await cloudToggle.waitFor()
          if(await cloudToggle.getAttribute('aria-pressed')!=='true')await cloudToggle.click()
          await page.locator('[data-direct-cloud="144000"]').first().waitFor({timeout:30000})
          await checkPaint(changed[4])
          await legend.waitFor({timeout:5000})
          await fitButton.click()
          await stats.waitFor()
          assert.equal(await fit.getByLabel('对照目标').inputValue(),'original')
          assert.equal(await stats.innerText(),saved)
          assert.deepEqual(await bins(),changed)
          const reopened=await page.evaluate(()=>window.fitProbe)
          console.log('C2M after reload',reopened)
          assert.equal(reopened.queries,0)
          assert.equal(reopened.points,0)
          assert.equal(reopened.rebins,1)
          assert.equal(reopened.indices,changed[4])
          await fit.getByText('删除结果').click()
          await fit.getByText('计算距离并着色').waitFor()
          assert.equal(await fitButton.getAttribute('aria-pressed'),'false')
          await fitButton.click()
          await delay(500)
          await mapTools.getByText('附视口图',{exact:true}).click({timeout:5000})
          const image=right.getByAltText('视口附图 1')
          await image.waitFor({timeout:5000})
          const attached=await image.getAttribute('src')
          assert.match(attached,/^data:image\/png;base64,/)
          writeFileSync('.artifacts/viewport-cloud.png',Buffer.from(attached.split(',')[1],'base64'))
          await page.screenshot({path:'.artifacts/astra-view-image.png'})
          const firstNote=mapTools.getByLabel('标记备注 1')
          await firstNote.fill('从这里核对入口',{timeout:4000})
          await firstNote.press('Enter')
          if(!hadCloud)await cloudToggle.click()
          assert.equal(await compose.inputValue(),'')
          await right.getByRole('button',{name:'发送',exact:true}).waitFor({timeout:4000})
          assert.ok(await right.getByRole('button',{name:'发送',exact:true}).isEnabled())
          await compose.fill('查看入口')
          await compose.press('Enter')
          await right.getByText('确认发送').waitFor({timeout:5000})
          assert.equal(await page.evaluate(()=>!!window.pendingTurn),false)
          // Intercept the entire direct API locally. Never spend account quota in desktop tests.
          await page.evaluate(()=>{
            const original=window.fetch
            window.restoreFetch=()=>{window.fetch=original}
            window.fetch=(url,options)=>{
              if(!String(url).includes('/api/direct/'))return original(url,options)
              if(String(url).endsWith('/api/direct/steer')){
                window.correction=JSON.parse(options.body)
                window.sendFrame({step:{index:window.correction.places?7:6,places:window.correction.places,kind:'instruction',text:window.correction.text,
                  targets:window.correction.selection.map(id=>({id,name:'围护 180',type:'Wall'})),at:Date.now()}})
                return Promise.resolve(Response.json({ok:true}))
              }
              if(!String(url).endsWith('/api/direct/turn'))throw Error('Unexpected API during chat')
              window.pendingTurn=JSON.parse(options.body)
              const body=new ReadableStream({start(controller){
                window.sendFrame=frame=>{
                  const bytes=new TextEncoder().encode(JSON.stringify(frame)+'\n')
                  controller.enqueue(bytes.slice(0,12))
                  controller.enqueue(bytes.slice(12))
                }
                window.sendFrame({traceId:'fixture',ready:true})
                window.sendFrame({step:{index:0,kind:'message',text:'正在核对',at:Date.now()}})
                window.sendFrame({activity:'正在读取模型构件',actions:0})
                options.signal.addEventListener('abort',()=>{
                  window.turnStopped=true
                  controller.error(options.signal.reason)
                })
              }})
              return Promise.resolve(new Response(body,{headers:{'Content-Type':'application/x-ndjson'}}))
            }
          })
          await right.getByText('确认发送').click()
          await right.getByText('停止',{exact:true}).waitFor({timeout:5000})
          assert.equal(await page.evaluate(()=>window.pendingTurn.confirm),true)
          await right.getByRole('button',{name:'Astra 设置'}).click()
          assert.ok(await right.getByRole('button',{name:'重新检查'}).isDisabled())
          await page.keyboard.press('Escape')
          await right.getByText('正在读取模型构件').waitFor({timeout:5000})
          await right.getByText('正在核对',{exact:true}).waitFor({timeout:5000})
          const turn=await page.evaluate(()=>window.pendingTurn)
          assert.equal(turn.text,'查看入口')
          assert.equal(turn.places[0].kind,'camera')
          assert.ok(turn.places[0].image===attached,'camera image is frozen when attached')
          assert.equal(turn.places[0].note,'从这里核对入口')
          assert.equal(turn.places[0].eye.length,3)
          assert.equal(turn.version,(await command(url,'doc.nodes',{})).version)
          await right.getByRole('tab',{name:'属性'}).click()
          await page.evaluate(()=>{
            window.sendFrame({step:{index:0,kind:'message',text:'正在核对入口圆柱。',at:Date.now()}})
            window.sendFrame({activity:'正在运行命令',actions:1})
          })
          await right.getByRole('tab',{name:'Astra'}).click()
          await right.getByText('正在核对入口圆柱。',{exact:true}).waitFor({timeout:5000})
          await right.getByText('正在运行命令',{exact:true}).waitFor({timeout:5000})
          const generated=[]
          const observe=observeFiles(join(projects,name),f=>generated.push(f))
          const work=join(projects,name,'Workspace')
          writeFileSync(join(work,'section.py'),[
            'import struct,zlib,pathlib',
            "points=pathlib.Path('../Sources/room.xyz').read_text().splitlines()",
            "print('Points:',len(points))",
            "def chunk(t,b): return struct.pack('>I',len(b))+t+b+struct.pack('>I',zlib.crc32(t+b))",
            "pixels=[bytearray([0]+[28,36,47]*200) for i in range(240)]",
            "for line in points:",
            " x,y,z=map(float,line.split())",
            " i=1+3*(20+round(40*x))",
            " pixels[20+round(y*40)][i:i+3]=bytes([57,210,183] if 0.5<z<2.5 else [65,95,112])",
            "data=bytes.fromhex('89504e470d0a1a0a')+chunk(b'IHDR',struct.pack('>IIBBBBB',200,240,8,2,0,0,0))",
            "pathlib.Path('plan.png').write_bytes(data+chunk(b'IDAT',zlib.compress(b''.join(pixels)))+chunk(b'IEND',b''))"
          ].join('\n'))
          const output=execFileSync(process.env.PYTHON||'python',['section.py'],{cwd:work,windowsHide:true,encoding:'utf8'})
          observe.scan()
          assert.equal(generated.length,2)
          await page.evaluate(({generated,output})=>{
            window.sendFrame({step:{index:1,at:Date.now(),kind:'command',command:'python section.py',output,exit:0,status:'done'}})
            for(const [i,file] of generated.reverse().entries())window.sendFrame({step:{index:2+i,at:Date.now(),kind:'file',file}})
          },{generated,output})
          await right.getByText('1 条命令',{exact:true}).click({timeout:5000})
          await right.getByText('Points: 144000').waitFor({timeout:3000})
          await right.getByText('生成 1 个文件',{exact:true}).click()
          await right.getByLabel('查看 section.py',{exact:true}).click()
          await page.locator('dialog pre').filter({hasText:'import struct'}).waitFor({timeout:5000})
          await page.getByRole('dialog').getByLabel('关闭').click()
          await page.waitForFunction(()=>document.querySelector('.ap-thumb img')?.naturalWidth===200,null,{timeout:5000})
          await right.getByLabel('查看 plan.png',{exact:true}).click()
          await page.waitForFunction(()=>document.querySelector('dialog img')?.naturalHeight===240,null,{timeout:5000})
          await page.getByRole('dialog').getByLabel('关闭').click()
          await page.evaluate(()=>window.sendFrame({step:{index:4,kind:'cloud',at:Date.now(),usage:{
            source:'Sources/room.xyz',total:144000,report:{input:'Sources/room.xyz',
              method:'raw',region:'全室',stage:'平面分析',sampling:'无抽样',readPoints:144000,usedPoints:144000}
          }}}))
          await right.getByText('平面分析 · 原始密度 · 使用 144,000 点').click({timeout:5000})
          await right.getByText('读取 144,000 点 · 使用 144,000 点').waitFor({timeout:3000})
          // Select a real model element after the original message has been sent.
          await page.evaluate(id=>window.sendFrame({step:{index:5,kind:'tool',edit:true,status:'done',label:'检查墙体',target:id,at:Date.now()}}),wall)
          await right.getByText('1 次模型编辑',{exact:true}).click({timeout:5000})
          await right.locator('.ap-tool button').click({timeout:5000})
          await right.locator('.astra-focus b').filter({hasText:'围护 180'}).waitFor({timeout:5000})
          if(!hadCloud)await cloudToggle.click()
          await fitButton.click({timeout:6000})
          await fit.getByLabel('对照目标').selectOption('selected')
          await fit.getByText('计算距离并着色').click({timeout:5000})
          await fit.getByLabel('距离统计').getByText('围护 180',{exact:true}).waitFor({timeout:12000})
          await fit.getByText('删除结果').click()
          await fit.getByText('计算距离并着色').waitFor()
          assert.equal(await fitButton.getAttribute('aria-pressed'),'false')
          await fitButton.click()
          if(!hadCloud)await cloudToggle.click()
          await mapTools.getByText('标记所选',{exact:true}).click({timeout:5000})
          await right.locator('.astra-compose .ap-places').getByText('围护 180',{exact:true}).waitFor({timeout:5000})
          await page.getByLabel('Astra 标记 1',{exact:true}).waitFor({timeout:5000})
          await right.getByLabel('移除引用 1').click({timeout:5000})
          await right.getByRole('textbox',{name:'追加要求'}).fill('这里应该是没有围护的')
          await right.getByRole('button',{name:'追加要求'}).click()
          await right.getByRole('log').getByText('这里应该是没有围护的',{exact:true}).waitFor({timeout:5000})
          await page.waitForFunction(()=>document.querySelector('textarea[aria-label="追加要求"]')?.value==='',null,{timeout:5000})
          const correction=await page.evaluate(()=>window.correction)
          assert.equal(correction.ticket,'fixture')
          assert.ok(turn.id)
          assert.equal(correction.id,turn.id)
          assert.equal(correction.view,'3d')
          assert.deepEqual(correction.selection,[wall])
          assert.notDeepEqual(turn.selection,correction.selection)
          await right.getByLabel('取消选择',{exact:true}).click({timeout:5000})
          await right.locator('.ap-selection').getByText('围护 180').waitFor({timeout:5000})
          await page.getByTestId('fly-here').click({timeout:6000})
          await page.locator('.mode-chip.walk .toggle[aria-pressed=true]').waitFor({timeout:6000})
          const actions=page.locator('[data-overlay="astra-places"]')
          await actions.getByText('引用视角',{exact:true}).click({timeout:5000})
          await actions.getByText('标记位置',{exact:true}).click({timeout:5000})
          await page.keyboard.press('Escape')
          await actions.getByText('标记位置',{exact:true}).waitFor({timeout:4000})
          await page.locator('.mode-chip.walk .toggle[aria-pressed=true]').waitFor({timeout:3000})
          await page.keyboard.down('w')
          await page.waitForTimeout(300)
          await page.keyboard.up('w')
          await actions.getByText('引用视角',{exact:true}).click({timeout:5000})
          await right.getByLabel('移除引用 2').click({timeout:5000})
          await actions.getByText('标记位置',{exact:true}).click({timeout:5000})
          const pick=actions.locator('.field-pick')
          const box=await pick.boundingBox()
          assert.ok(box)
          for(const [x,y] of [[.5,.5],[.32,.5],[.68,.5],[.5,.68],[.38,.6]]){
            await page.mouse.click(box.x+x*box.width,box.y+y*box.height)
            await page.waitForTimeout(150)
            if(!await pick.count())break
          }
          await right.getByLabel('移除引用 2').waitFor({timeout:3000})
          await actions.getByLabel('标记备注 2').fill('复核门洞尺寸',{timeout:3000})
          await actions.getByLabel('标记备注 2').press('Enter')
          await page.screenshot({path:'.artifacts/astra-scene.png'})
          // Turning out and back is still a drag. A click selects without opening the wall profile.
          const wx=box.x+.34*box.width, wy=box.y+.45*box.height
          await page.mouse.move(wx,wy)
          await page.mouse.down()
          await page.mouse.move(wx+28,wy,{steps:4})
          await page.mouse.move(wx,wy,{steps:4})
          await page.mouse.up()
          const markSelected=actions.getByText('标记所选',{exact:true})
          assert.equal(await markSelected.count(),0)
          await page.mouse.click(wx,wy)
          await markSelected.waitFor({timeout:3000})
          await page.mouse.dblclick(wx,wy)
          await page.keyboard.press('Delete')
          await page.locator('.mode-chip.walk .toggle[aria-pressed=true]').waitFor({timeout:3000})
          await right.locator('.astra-focus b').filter({hasText:'围护 180'}).waitFor({timeout:3000})
          await markSelected.click({timeout:3000})
          await right.getByLabel('移除引用 3').waitFor({timeout:3000})
          assert.equal(await page.getByTestId('selection-mini-bar').count(),0)
          assert.equal(await page.locator('.sel-card.adjust-last').count(),0)
          assert.equal(await page.getByTestId('idle-hint').count(),0)
          const wallNote=actions.getByLabel('标记备注 3')
          await wallNote.fill('检查墙面',{timeout:4000})
          await wallNote.press('Enter')
          await right.getByLabel('编辑备注 3').click({timeout:4000})
          assert.equal(await wallNote.inputValue({timeout:3000}),'检查墙面')
          await wallNote.fill('请对照点云检查这面墙')
          await page.screenshot({path:'.artifacts/astra-place-notes.png'})
          await actions.getByLabel('完成备注').click({timeout:4000})
          await page.mouse.click(box.x+.12*box.width,box.y+.55*box.height)
          await markSelected.waitFor({state:'detached',timeout:3000})
          assert.equal(await right.getByRole('textbox',{name:'追加要求'}).inputValue(),'')
          await right.getByRole('button',{name:'追加要求'}).click({timeout:4000})
          await right.getByRole('log').getByText('请对照点云检查这面墙',{exact:true}).waitFor({timeout:5000})
          const places=await page.evaluate(()=>window.correction.places)
          assert.equal(places[0].kind,'camera')
          assert.notDeepEqual(places[0].eye,places[1].eye)
          assert.equal(places[2].kind,'selection')
          assert.equal(places[1].note,'复核门洞尺寸')
          assert.equal(places[2].note,'请对照点云检查这面墙')
          assert.deepEqual(places[2].selection,[wall])
          assert.ok(Math.abs(places[2].point[0]-2)>.1,'wall marker should stay on the picked surface, away from the central door')
          assert.equal(places[1].kind,'surface')
          assert.ok(places[1].selection.length)
          assert.equal(places[1].point.length,3)
          const refButtons=right.locator('.astra-log .ap-places button')
          assert.ok(await refButtons.evaluateAll(els=>els.length===4&&els.every(el=>el.offsetWidth>20)))
          await refButtons.first().click({timeout:5000})
          await page.keyboard.press('Escape')
          await page.getByTestId('fly-here').waitFor({timeout:5000})
          await right.locator('.astra-log').evaluate(el=>el.scrollTop=el.scrollHeight)
          await page.screenshot({path:'.artifacts/astra-stream.png'})
          await right.locator('.astra-chat').screenshot({path:'.artifacts/astra-selection.png'})
          writeFileSync(join(work,'plan.png'),'changed')
          await right.getByLabel('查看 plan.png',{exact:true}).click()
          await right.getByText(/文件已更新/).waitFor({timeout:5000})
          await right.getByText('停止',{exact:true}).click({timeout:5000})
          await right.getByText('以上为部分输出').waitFor({timeout:5000})
          assert.equal(await page.evaluate(()=>{window.restoreFetch();return window.turnStopped}),true)
          await right.getByRole('button',{name:'Astra 设置'}).click()
          await right.getByRole('dialog').getByText(/^已停止 ·/).waitFor({timeout:5000})
          await page.keyboard.press('Escape')
          assert.equal(await compose.inputValue(),'查看入口')
          const eye=panel.getByLabel('显示模型 桌面测试工程.lapin',{exact:true})
          await eye.click({timeout:5000})
          assert.equal(await eye.getAttribute('aria-pressed'),'false')
          await eye.click()
          assert.equal(await eye.getAttribute('aria-pressed'),'true')
          await panel.getByLabel('搜索原始数据').fill('现场')
          assert.equal(await panel.getByText('room.xyz',{exact:true}).count(),0)
          await panel.getByLabel('搜索原始数据').clear()
          await panel.getByText('现场.png').click()
          await page.waitForFunction(()=>document.querySelector('dialog img')?.naturalWidth===1,null,{timeout:6000})
          await page.getByRole('dialog').getByLabel('关闭').click()
          const outputs=panel.locator('details').filter({has:page.locator('summary').filter({hasText:/Codex 工作区\s*[1-9]/})})
          await outputs.waitFor({timeout:5000})
          if(!await outputs.evaluate(el=>el.open))await outputs.locator('summary').first().click()
          await panel.getByText('交付.csv').waitFor({timeout:5000})
          await panel.getByText('建筑.lapin',{exact:true}).click({button:'right'})
          await page.getByRole('menuitem',{name:'复制已保存的模型到交付文件'}).click({timeout:5000})
          await panel.locator('details').filter({has:page.locator('summary').filter({hasText:/交付文件/})}).getByText('建筑.lapin',{exact:true}).waitFor({timeout:5000})
          await panel.getByText('usage.json').waitFor({timeout:5000})
          const extra=Array.from({length:1},(_,i)=>{
            const path=join(root,'pointcloud-floor-'+(i+2)+'-staircase.xyz')
            writeFileSync(path,Array.from({length:4096},(_,k)=>[k%64,Math.floor(k/64),i+(k%3)/10].join(' ')).join('\n')+'\n')
            return path
          })
          await panel.getByLabel('追加点云').click()
          const files=page.getByRole('dialog')
          await files.locator('input[type=file]').setInputFiles(extra)
          await files.getByText('追加 1 份点云').click()
          await files.waitFor({state:'hidden',timeout:60000})
          assert.equal((await command(url,'doc.snapshot',{})).state.path.endsWith(join('Models',name+'.lapin')),true)
          assert.equal(await panel.getByText(/模型快照/).count(),0)
          assert.equal(await panel.getByRole('checkbox').count(),0)
          await right.getByRole('button',{name:'引用点云'}).click()
          const last=right.getByLabel('引用 pointcloud-floor-2-staircase.xyz')
          await last.check({timeout:45000})
          assert.equal(await right.getByLabel('引用 room.xyz',{exact:true}).isChecked(),false)
          await right.locator('.astra-refs').getByText('pointcloud-floor-2-staircase.xyz',{exact:true}).waitFor()
          assert.equal(await panel.getByLabel('显示 pointcloud-floor-2-staircase.xyz',{exact:true}).getAttribute('aria-pressed'),'false')
          assert.equal(await panel.getByLabel('点云筛选楼层').count(),0)
          assert.equal(await panel.getByText('未分组').count(),0)
          await page.screenshot({path:'.artifacts/selected-file.png'})
          await last.uncheck()
          await last.check()
          await right.getByLabel('清除引用').click()
          const all=right.getByLabel('引用全部可用点云')
          await all.check()
          assert.equal(await last.isChecked(),true)
          assert.equal(await right.getByRole('button',{name:'重建模型',exact:true}).count(),0)
          await right.getByText('发送',{exact:true}).click()
          await right.getByText(/共享工作区运行脚本并编辑当前模型/).waitFor({timeout:5000})
          await right.getByText('取消',{exact:true}).click()
          await right.getByLabel('清除引用').click()
          assert.equal(await compose.inputValue(),'查看入口')
          assert.equal(await last.isChecked(),false)
          await right.getByRole('button',{name:'完成',exact:true}).click()
          await page.screenshot({path:'.artifacts/project-files.png'})
          assert.equal(await panel.getByLabel('显示 pointcloud-floor-2-staircase.xyz',{exact:true}).getAttribute('aria-pressed'),'false')
          if(!await outputs.evaluate(el=>el.open))await outputs.locator('summary').first().click()
          await panel.getByText('usage.json').waitFor({timeout:5000})
          await versions.click()
          await changes.getByText('初次提交 · 1 个对象').waitFor({timeout:20000})
          await page.screenshot({path:'.artifacts/commit-workspace.png'})
          await changes.getByRole('button',{name:'提交更改'}).click({timeout:12000})
          const confirm=page.getByRole('dialog')
          assert.ok(await confirm.getByText('确认提交 v1').isDisabled())
          await confirm.getByLabel('提交说明').fill('确认入口墙体')
          await confirm.getByText('确认提交 v1').click()
          await changes.getByText('提交记录 · 1').waitFor({timeout:20000})
          await changes.locator('li').filter({hasText:'确认入口墙体'}).getByText(/Astra/).waitFor()
        }else if(review){
          await page.locator('.astra-bar').getByText('工作模型',{exact:true}).waitFor({timeout:10000})
          assert.ok(doc.state.path.endsWith(join('Models',name+'.lapin')))
          await panel.locator('.model-file[aria-current=true]').filter({hasText:'工作模型'}).waitFor()
          await returnHome(page,url,name)
          assert.equal((await command(url,'doc.snapshot',{})).state.path,doc.state.path)
          await page.reload()
          await page.locator('.astra-bar').getByText('工作模型',{exact:true}).waitFor({timeout:15000})
          await page.waitForFunction(()=>!localStorage.getItem('lapin.starting'),null,{timeout:20000})
          // A filled opening owns its offset. It is the door that has visible geometry.
          const door=doc.nodes.find(n=>n.type==='IfcDoor')
          assert.ok(door)
          await command(url,'doc.execute',{command:'architecture.moveOpening',args:{id:door.id,along:2.3}})
          // Change the real working copy, then re-read it through the desktop lifecycle.
          await command(url,'doc.execute',{command:'architecture.addWall',args:{x1:0,y1:3,x2:4,y2:3,height:3}})
          await command(url,'doc.execute',{command:'architecture.addWall',args:{x1:0,y1:6,x2:4,y2:6,height:3}})
          await command(url,'project.save',{path:doc.state.path})
          await page.reload()
          const right=page.locator('[data-agent-dock=right]')
          await right.getByRole('tab',{name:'Astra'}).click()
          const changes=page.locator('.project-changes')
          await page.locator('.astra-bar').getByText('工作模型',{exact:true}).waitFor()
          await page.waitForFunction(()=>!localStorage.getItem('lapin.starting'),null,{timeout:20000})
          await page.locator('#splash').waitFor({state:'detached'})
          await versions.focus()
          await versions.press('Enter')
          const two=changes.getByRole('button',{name:'新增 2',exact:true})
          await two.waitFor({timeout:20000})
          const compareCurrent=changes.getByRole('button',{name:'对照更改',exact:true})
          assert.equal(await page.locator('.astra-bar').getByText('对照更改').count(),0)
          const measurement='中心距墙起点 2000 → 2300 mm（+300 mm）'
          const opening=changes.locator('.change-row').filter({hasText:measurement})
          await opening.waitFor({timeout:10000})
          assert.doesNotMatch(await opening.innerText(),/Opening|along/)
          const aligned=await opening.evaluate(row=>{
            const left=selector=>row.querySelector(selector).getBoundingClientRect().left
            const centre=selector=>{const r=row.querySelector(selector).getBoundingClientRect();return r.top+r.height/2}
            return Math.abs(left('.change-title')-left('.change-label small'))<1 &&
              Math.abs(centre('.astra-part svg')-centre('.restore-one'))<1 && row.scrollWidth<=row.clientWidth+1
          })
          assert.ok(aligned)
          await opening.locator('.astra-part').click()
          await opening.locator('[aria-current=true]').waitFor({timeout:5000})
          await right.getByText(door.name,{exact:true}).first().waitFor({timeout:5000})
          await delay(600) // Wait for the selection framing animation before capturing it.
          await page.screenshot({path:'.artifacts/working-opening.png'})
          const groups=changes.getByRole('group',{name:'构件变化'})
          const filters=await groups.innerText()
          const relations=changes.locator('.relation-changes').filter({hasText:'关系变化'})
          const relationToggle=relations.locator(':scope > summary')
          await relationToggle.click({timeout:5000})
          await relations.locator('article').first().waitFor({timeout:5000})
          assert.match(await relations.innerText(),/空间归属/)
          await relations.locator('article summary').first().click()
          assert.match(await relations.innerText(),/IfcRel/)
          assert.ok(await relations.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
          await page.screenshot({path:'.artifacts/working-relations.png'})
          await relationToggle.click()
          await compareCurrent.click()
          await changes.getByText(measurement,{exact:true}).waitFor({timeout:10000})
          await page.locator('[data-astra-compare=delta]').first().waitFor({timeout:10000})
          assert.equal(await groups.innerText(),filters)
          const related=changes.locator('details').filter({hasText:'关联几何变化'})
          await related.locator('summary').click({timeout:5000})
          const highlight=related.getByLabel('高亮关联变化')
          assert.ok(await highlight.isChecked())
          await highlight.uncheck()
          assert.equal(await groups.innerText(),filters)
          await highlight.check()
          await page.locator('[data-astra-compare=delta]').first().waitFor({timeout:5000})
          assert.equal(await compareCurrent.getAttribute('aria-pressed'),'true')
          await page.screenshot({path:'.artifacts/working-opening-overlay.png'})
          await page.getByRole('button',{name:'改前',exact:true}).click()
          await page.locator('[data-astra-compare=before]').first().waitFor()
          await page.screenshot({path:'.artifacts/working-opening-before.png'})
          assert.deepEqual(pageErrors,[],'The original opening must render in overlay and before mode')
          await page.getByRole('button',{name:'退出对比'}).click()
          await opening.locator('.restore-one').click()
          await opening.waitFor({state:'detached'})
          await two.click()
          assert.equal(await changes.getByText(/暂存|本次编辑|保存并查看更改/).count(),0)
          const restore=changes.getByRole('button',{name:/^还原构件 /}).first()
          await restore.click()
          await changes.getByText('未保存',{exact:true}).waitFor({timeout:10000})
          await changes.getByRole('button',{name:'新增 1',exact:true}).waitFor({timeout:10000})
          await page.keyboard.press('Control+z')
          await two.waitFor({timeout:10000})
          await restore.click()
          await changes.getByText('未保存',{exact:true}).waitFor({timeout:10000})
          await changes.getByText('相对 v1 的更改',{exact:false}).first().waitFor({timeout:25000})
          await changes.getByRole('button',{name:'新增 1',exact:true}).waitFor({timeout:5000})
          const working=(await command(url,'doc.snapshot',{})).state.path
          assert.equal(working,doc.state.path)
          assert.equal(await page.locator('.safe-mode-band').count(),0)
          await page.screenshot({path:'.artifacts/working-wall.png'})
          await compareCurrent.click()
          assert.equal(await page.getByLabel('比较基准').count(),0)
          await changes.getByRole('button',{name:'新增 1',exact:true}).waitFor({timeout:15000})
          await page.getByRole('button',{name:'退出对比'}).click()
          assert.equal((await command(url,'doc.snapshot',{})).state.path,working)
          await changes.getByRole('button',{name:'提交更改'}).click({timeout:12000})
          await page.getByText('保存并提交完整模型为',{exact:false}).waitFor({timeout:5000})
          await page.getByLabel('提交说明').fill('新增一面墙')
          await page.getByText('确认提交 v2').click()
          await changes.getByText('提交记录 · 2').waitFor({timeout:20000})
          await changes.getByText('没有未提交的改动').waitFor({timeout:20000})
          const committed=(await command(url,'doc.snapshot',{})).state.path
          assert.equal(committed,working)
          const history=await changes.locator('.version-history li').allTextContents()
          assert.match(history[0],/v2.*用户.*新增一面墙/)
          assert.equal(await changes.getByText('新增一面墙',{exact:true}).count(),1)
          await changes.getByLabel('下载 v1',{exact:true}).waitFor()
          assert.match(history[1],/v1.*Astra.*确认入口墙体/)
          await page.screenshot({path:'.artifacts/versions.png'})
          const compare=changes.getByRole('button',{name:'对比',exact:true})
          await compare.click()
          await changes.getByRole('button',{name:'新增 1',exact:true}).waitFor({timeout:20000})
          await relationToggle.click({timeout:5000})
          await relations.getByText(/空间归属/).first().waitFor({timeout:5000})
          await relationToggle.click()
          assert.ok(await changes.evaluate(el=>{
            const old=el.style.cssText
            el.style.flex='0 0 160px'
            el.style.height='160px'
            el.scrollTop=el.scrollHeight
            const ok=el.scrollTop>0&&getComputedStyle(el).overflowY==='auto'&&
              el.querySelector('.version-history li:last-child').getBoundingClientRect().bottom<=el.getBoundingClientRect().bottom+1
            el.style.cssText=old
            el.scrollTop=0
            return ok
          }),'The last commit must scroll into view during comparison')
          await page.getByRole('button',{name:'改前',exact:true}).click()
          await page.locator('[data-astra-compare=before]').waitFor()
          await page.getByRole('button',{name:'退出对比'}).click()
          await changes.getByLabel('改前版本').selectOption({label:'v2'})
          assert.equal(await compare.isDisabled(),true)
          await changes.getByLabel('改后版本').selectOption({label:'v1'})
          await compare.click()
          await changes.getByRole('button',{name:'移除 1',exact:true}).waitFor({timeout:20000})
          await page.getByRole('button',{name:'改后',exact:true}).click()
          await page.locator('[data-astra-compare=after]').waitFor()
          await page.getByRole('button',{name:'退出对比'}).click()
          assert.deepEqual(pageErrors,[],'Switching model versions must not break rendering')
          assert.equal((await command(url,'doc.snapshot',{})).state.path,committed)
          await left.getByRole('tab',{name:'工程',exact:true}).click()
          await panel.locator('button[title="Models/建筑.lapin"]').click()
          await panel.locator('[aria-current="true"]').getByText('建筑.lapin').waitFor({timeout:10000})
          await page.waitForFunction(()=>!new URLSearchParams(location.search).has('run'),null,{timeout:5000})
          await page.reload()
          await panel.locator('[aria-current="true"]').getByText('建筑.lapin').waitFor({timeout:15000})
          assert.equal(await page.locator('.astra-bar').count(),0)
          assert.ok((await command(url,'doc.snapshot',{})).state.path.endsWith('建筑.lapin'))
        }
      }
      await page.evaluate(()=>{void window.__TAURI_INTERNALS__.invoke('plugin:window|close',{label:'main'})})
      const [code]=await Promise.race([exit,delay(15000,[null],{ref:false})])
      assert.equal(code,0)
      if(review)assert.ok(existsSync(join(env.LAPIN_PROJECT_USER_DATA,'Lapin','Studio','settings.json')))
      new ProjectDirectory(join(projects,name)).close()
      if(review&&first)seedReviews(join(projects,name))
    } catch(error) {
      if(page && !page.isClosed()) {
        console.error('Desktop status',await page.locator('body').innerText({timeout:3000}).then(t=>t.slice(0,350)).catch(()=>'-'))
        await page.screenshot({path:'.artifacts/p3-failure.png',timeout:3000}).catch(()=>{})
      }
      throw error
    } finally {
      await browser?.close().catch(()=>{})
      if(child.exitCode===null){child.kill();await exit}
      if(astra)assert.deepEqual(astra.unexpected,[])
    }
  }
  if(root.startsWith(prefix))rmSync(root,{recursive:true,force:true,maxRetries:5})
})
