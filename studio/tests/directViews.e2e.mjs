import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { withStudio } from './browser.mjs'

// A review can consist entirely of a new drawing, without a changed mesh.
// Construct the two saved projects with Lapin. No model account is involved.
test('open a new section and recover the original selection in a view-only revision', {timeout:150000},async()=>{
  await withStudio(async({browser,origin,home,store,project})=>{
    const {deployment}=await import('../editor/bridge.ts')
    const {digestFile}=await import('../server/store.ts')
    const {root}=await import('../server/native.ts')
    const {host,product,modules}=deployment()
    const bundled=join(root,'../tools/dotnet',process.platform==='win32'?'dotnet.exe':'dotnet')
    const command=(command,args)=>({method:'doc.execute',params:{command,args}})
    function create(id,step,open){
      const dir=join(store.projectDir(project),'direct',id)
      mkdirSync(dir,{recursive:true})
      const job=join(dir,'job.json'),file=join(dir,'draft.lapin')
      if(open)copyFileSync(open,join(dir,'base.lapin'))
      writeFileSync(job,JSON.stringify({open,steps:[step],saveAs:file}))
      const raw=execFileSync(existsSync(bundled)?bundled:'dotnet',
        [host,'--product',product,'--modules-dir',modules,'--run',job],
        {cwd:dir,encoding:'utf8',windowsHide:true,timeout:30000,env:{...process.env,TEMP:home,TMP:home}})
      const result=JSON.parse(raw)
      assert.ok(result.ok)
      const node=result.steps[0].result.id
      assert.ok(node)
      const draft={id,started:Date.now(),ended:Date.now(),goal:id,status:'ready',hash:digestFile(file),commands:0}
      return {file,node,draft}
    }
    const a=create('source',command('architecture.addWall',{x1:0,y1:0,x2:0,y2:5,height:3}))
    const b=create('revision',command('view.create',{name:'入口核验',kind:'section',start:[-1,2],end:[2,2],depth:2}),a.file)
    b.draft.revision={id:a.draft.id,hash:a.draft.hash,view:'3d',selection:[a.node]}
    const {localEngine,reopen}=await import('../server/directWorkspace.ts')
    for(const item of [a,b]){
      const dir=join(store.projectDir(project),'direct',item.draft.id)
      item.draft.elements=await reopen(localEngine(),dir,AbortSignal.timeout(30000))
    }
    const sourceHash=digestFile(store.source(project))
    a.draft.sourceHash=b.draft.sourceHash=sourceHash
    copyFileSync(a.file,join(store.projectDir(project),'direct',a.draft.id,'working.lapin'))
    project.direct=[b.draft,a.draft]
    store.persist()
    const page=await browser.newPage({viewport:{width:1450,height:930}})
    await page.goto(origin+'/?view=task&project='+project.id+'&run='+b.draft.id,{waitUntil:'domcontentloaded'})
    await page.getByRole('button',{name:'打开工作副本'}).click({timeout:45000})
    const panel=page.locator('.astra-panel')
    await panel.getByText('没有检测到三维构件变化').waitFor({timeout:45000})
    // Switching comparison modes must not open another file or discard the selection.
    const button=name=>page.getByRole('button',{name,exact:true}).first()
    await button('版本对比').click()
    await page.locator('[data-astra-compare=delta]').first().waitFor({timeout:30000})
    await button('改前').click()
    await page.locator('[data-astra-compare=before]').first().waitFor()
    await button('改后').click()
    await page.locator('[data-astra-compare=after]').first().waitFor()
    await button('退出对比').click()
    await page.locator('[data-astra-compare]').first().waitFor({state:'detached'})
    await panel.getByRole('button',{name:/入口核验/}).click()
    await panel.locator('.astra-focus').getByText('入口核验').first().waitFor()
    await panel.locator('.astra-intent summary').click()
    const target=panel.locator('.astra-targets button')
    assert.equal(await target.getAttribute('title'),a.node)
    await target.click()
    await page.getByTestId('view3d').waitFor()
    await panel.getByRole('button',{name:'取消选择'}).waitFor()
    assert.equal(digestFile(a.file),a.draft.hash)
    assert.equal(digestFile(b.file),b.draft.hash)
    assert.deepEqual(project.versions,[])
    await panel.getByRole('button',{name:'审查合入'}).click({timeout:15000})
    const confirm=page.getByRole('button',{name:'确认合入 v1'})
    assert.ok(await confirm.isDisabled())
    await page.getByRole('textbox',{name:'审查意见'}).fill('剖面已核对')
    await confirm.click()
    await panel.getByText('已合入 v1',{exact:true}).waitFor({timeout:15000})
    assert.equal(project.versions.length,1)
    assert.equal(digestFile(store.publishedFile(project,1)),b.draft.hash)
    assert.equal(b.draft.review.note,'剖面已核对')
  })
})
