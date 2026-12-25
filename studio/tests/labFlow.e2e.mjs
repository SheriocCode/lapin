import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdirSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import test from 'node:test'
import {withStudio,scanTool} from './browser.mjs'

test('Synthetic slab goes from local script through native trial to linked review, preserving the source', {timeout:140000}, async()=>{
  await withStudio(async ({project,store,source,browser,origin})=>{
    const {Native}=await import('../server/native.ts')
    const {writeJson,digestFile}=await import('../server/store.ts')
    const {makeGraph}=await import('../../ui/src/modules/scan/production/flow/defaults.ts')
    const {evaluate}=await import('../server/quality.ts')
    const {prepareLab}=await import('../server/slabLab.ts')
    const {writeLabReport}=await import('../server/labReport.ts')
    const {runLab}=await import('../server/labService.ts')
    const graph=makeGraph(store.data.agents)
    const check=graph.nodes.find(n=>n.type==='check')
    const box=[-.3,-.3,-.25,4.3,5.3,.5]
    const r={id:randomUUID(),project:project.id,title:'合成楼板',status:'review',planner:'test',created:Date.now(),
      graph,box,agents:store.data.agents,steps:Object.fromEntries(graph.nodes.map(n=>[n.id,{state:'done'}])),prompt:'合成实验',log:[],changes:{},base:0,skipped:[]}
    const dir=store.runDir(r)
    mkdirSync(dir,{recursive:true})
    const signal=new AbortController().signal,worker=new Native(signal)
    try{
      await worker.call({op:'open',source,dir,sample:false})
      Object.assign(r,await worker.call({op:'sample',box}))
      const detected=await worker.call({op:'detect',kinds:['slab'],box,density:.035,manhattan:false})
      const build=await worker.call({op:'build',keys:['S001'],thickness:.22})
      const dev=await worker.call({op:'check',tolerance:Number(check.params.tolerance)})
      writeJson(join(dir,'build.json'),build)
      writeJson(join(dir,'deviation.json'),dev)
      r.elements=[evaluate({...detected.candidates[0],...build.elements[0]},dev.elements[0],check.params)]
      await worker.call({op:'save'})
    }finally{worker.close()}
    r.draftHash=digestFile(join(dir,'draft.lapin'))
    store.data.runs.unshift(r)
    store.persist()
    const req={run:r.id,key:'S001',hash:r.draftHash}
    await assert.rejects(runLab(store,req,signal,()=>{}),/确认/)
    await assert.rejects(runLab(store,{...req,hash:'old',allowLocalMetrics:true},signal,()=>{}),/原稿/)
    const lab=await prepareLab(store,r,'S001')
    const invalid=await lab.execute('非法输出','return {stats:{points:[[1,2,3]]}}',signal)
    assert.equal(invalid.entry.status,'rejected')
    const code='return {stats:{n:points.length/3},outline:input.outline.map(([x,y])=>[x*.9999,y*.9999])}'
    const {entry,stats}=await lab.execute('轻微收缩',code,signal)
    assert.equal(stats.n,r.samples)
    assert.equal(entry.status,'ready',entry.reason)
    assert.ok(entry.paired.count>40)
    assert.throws(()=>lab.select(1,'invalid'))
    lab.select(2,'人工审查')
    writeLabReport(lab.root,lab.data,lab.points)
    assert.equal(digestFile(join(dir,'draft.lapin')),r.draftHash)
    assert.equal(project.versions.length,0)
    const page=await browser.newPage({viewport:{width:1440,height:960}})
    const errors=[]
    page.on('pageerror',e=>errors.push(e.message))
    await page.goto(origin+'/?view=review&run='+r.id)
    await page.locator('.ls-row').filter({has:page.getByText('S001',{exact:true})}).click({timeout:15000}).catch(async e=>{
      console.log(errors,(await page.locator('body').innerText()).slice(-700));throw e
    })
    await scanTool(page,'codex')
    await page.locator('.ls-lab summary').click()
    const link=page.getByRole('link',{name:/审查候选/})
    await link.waitFor({timeout:10000})
    const [report]=await Promise.all([page.waitForEvent('popup'),link.click()])
    await report.waitForSelector('#scale:not(:empty)',{timeout:10000})
    assert.equal(await report.locator('#sel').inputValue(),'2')
    const response=await fetch(new URL('candidate.lapin',report.url()))
    assert.equal(response.status,200)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),readFileSync(join(lab.root,'candidate.lapin')))
    assert.equal((await fetch(new URL('source.json',report.url()))).status,404)
    assert.deepEqual(errors,[])
  })
})
