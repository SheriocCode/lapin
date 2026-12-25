import assert from 'node:assert/strict'
import { mkdtempSync,readFileSync,rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { writeLabReport } from '../server/labReport.ts'
import { launchBrowser } from './browser.mjs'

test('Offline slab report compares outlines and paired distances without running generated scripts',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'lapin-report-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const file=join(dir,'review.html')
  const malicious='</script><script>window.unsafe=true</script><img src="https://example.invalid/">'
  const original=[[0,0],[4,0],[4,3],[3,3],[3,4],[0,4]]
  const revised=[[0,0],[4,0],[4,3.1],[3,3.1],[3,4.15],[0,4.15]]
  const before={mean:.006,p95:.017,within:.95}
  const after={mean:.005,p95:.016,within:.955}
  const report={key:'S001',box:[-1,-1,-1,5,4,1],top:-1.25,thickness:.22,assumed:true,
    tolerance:.03,selected:3,conclusion:'请核对外缘。',entries:[
      {step:0,status:'baseline',title:'原始外缘',reason:'',outline:original,min:1,area:15,coverage:.5,...before},
      {step:-1,status:'reference',title:'早期方案',reason:'参考轮廓',outline:original,area:15.25},
      {step:1,status:'analysis',title:'点云探索',reason:'检查板顶附近的样点。',code:'return {}'},
      {step:2,status:'rejected',title:'不可用的轮廓',reason:'邻接墙面发生变化。',outline:original},
      {step:3,status:'ready',title:'保留凹口',code:malicious,reason:'已复测',outline:revised,
        min:.9,area:15.55,coverage:.51,...after,paired:{count:1450,before,after}},
    ]}
  const points=new Float32Array([0,0,0,1,1,.01,1,2,.03,4,4,-.03,1,1,.031,2.123456,2,-.031,-2,0,0])
  assert.throws(()=>writeLabReport(dir,report,points.slice(1)),/样点/)
  writeLabReport(dir,{...report,points,privateState:'private script output'},points)
  const html=readFileSync(file,'utf8')
  assert.ok(!html.includes(malicious)&&!html.includes('2.123456')&&!html.includes('private script output'))
  const browser=await launchBrowser()
  t.after(()=>browser.close())
  const page=await browser.newPage({viewport:{width:1360,height:910}})
  const errors=[],requests=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text())})
  await page.route(/^https?:/,route=>{requests.push(route.request().url());return route.abort()})
  await page.goto(pathToFileURL(file).href)
  await page.waitForSelector('#scale:not(:empty)',{timeout:5000})
  assert.equal(await page.locator('#sel').inputValue(),'3')
  assert.match(await page.locator('#count').innerText(),/^4 点/)
  assert.match(await page.locator('#bounds').innerText(),/150.0 mm/)
  assert.match(await page.locator('#pairCount').innerText(),/1,450/)
  assert.match(await page.locator('#paired').innerText(),/16.000/)
  await page.locator('#compareRef').check()
  assert.equal(await page.locator('#compareName').textContent(),'参考稿')
  assert.match(await page.locator('#metrics').innerText(),/15.250/)
  assert.ok(await page.locator('#ref').isChecked())
  assert.equal(await page.locator('#pair th').nth(1).textContent(),'原稿')
  assert.equal(await page.locator('#files a').first().getAttribute('href'),'./candidate.lapin')
  const pixels=()=>page.locator('canvas').evaluate(canvas=>canvas.toDataURL().length)
  const a=await pixels()
  await page.locator('#current').uncheck()
  assert.notEqual(await pixels(),a)
  await page.locator('#plus').click()
  assert.equal(await page.locator('#scale').textContent(),'1.5×')
  await page.locator('#fit').click()
  assert.equal(await page.locator('#scale').textContent(),'1.0×')
  await page.locator('summary').click()
  assert.equal(await page.locator('#code').textContent(),malicious)
  assert.equal(await page.evaluate(()=>window.unsafe),undefined)
  await page.locator('#prev').click()
  assert.match(await page.locator('#why').innerText(),/邻接墙面/)
  assert.ok(await page.locator('#pair').isHidden())
  assert.ok(await page.locator('#script').isHidden())
  await page.locator('#sel').selectOption('1')
  assert.match(await page.locator('#bounds').innerText(),/无可绘制/)
  await page.setViewportSize({width:390,height:820})
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  writeLabReport(dir,{...report,selected:2},points)
  await page.reload()
  assert.ok(await page.locator('#files').isHidden())
  assert.equal(await page.locator('#sel').inputValue(),'0')
  assert.deepEqual(errors,[])
  assert.deepEqual(requests,[])
})
