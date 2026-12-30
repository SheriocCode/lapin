import assert from 'node:assert/strict'
import test from 'node:test'
import { join } from 'node:path'
import process from 'node:process'
import { URL } from 'node:url'
import { withStudio } from '../../../../../studio/tests/browser.mjs'

// Run in a fresh process after studio:build. The server and browser have isolated, synthetic data.
test('Astra desktop dock checks only on open or request and remembers actual turns',async()=>{
  process.env.STUDIO_CODEX_BIN=join(import.meta.dirname,'absent-a04','codex.exe')
  await withStudio(async({browser,origin})=>{
    const page=await browser.newPage({viewport:{width:1440,height:900}})
    page.setDefaultTimeout(20000)
    const checks=[],turns=[]
    const info={checkedAt:Date.now(),cli:'missing',source:'override',service:'unknown',
      modelSource:'default',model:'gpt-test',effort:'high',engine:'missing',auth:'unknown'}
    await page.route('**/*',async route=>{
      const request=route.request()
      if(new URL(request.url()).origin!==origin)return route.abort()
      const path=new URL(request.url()).pathname
      if(path==='/api/astra/connection'){
        assert.equal(request.method(),'POST')
        assert.equal(request.headers()['x-lapin-studio'],'1')
        checks.push(request.postDataJSON())
        if(checks.length===4)return route.fulfill({status:503,json:{error:'private/sk-secret'}})
        return route.fulfill({json:info})
      }
      if(path.startsWith('/api/direct/')){
        if(path!=='/api/direct/chat')return route.abort()
        turns.push(request.postDataJSON())
        if(turns.length>=3)return // Leave the request pending until the user stops it.
        return route.fulfill({contentType:'application/x-ndjson',
          body:JSON.stringify(turns.length===1?{done:true}:{error:'C:/private/sk-secret 额度不足'})+'\n'})
      }
      return route.continue()
    })
    await page.goto(origin+'/?view=task',{waitUntil:'domcontentloaded'})
    const dock=page.locator('[data-agent-dock=right]')
    const tab=name=>dock.getByRole('tab',{name,exact:true}).click()
    const button=name=>dock.getByRole('button',{name,exact:true})
    await dock.waitFor({timeout:60000})
    assert.deepEqual(checks,[])
    await tab('Astra')
    await dock.getByText('未找到 Codex CLI',{exact:true}).first().waitFor()
    const input=dock.getByLabel('发消息给 Astra')
    await input.fill('合成文字')
    assert.ok(await button('发送').isDisabled())
    await button('Astra 设置').click()
    const dialog=dock.getByRole('dialog')
    await dialog.getByText('Lapin 默认',{exact:true}).waitFor()
    await dialog.getByText('纯文字对话',{exact:true}).waitFor()
    Object.assign(info,{cli:'found',service:'ready',auth:'signed-in',method:'chatgpt',maskedAccount:'a***'})
    await button('重新检查').click()
    await dialog.getByText('a***',{exact:true}).waitFor()
    await page.keyboard.press('Escape')
    for(const text of ['合成文字','第二轮']){
      await input.fill(text)
      await button('发送').click()
      assert.equal(turns.length,text==='合成文字'?0:1)
      await button('确认发送').click()
      await button('发送').waitFor()
    }
    assert.equal(turns.length,2)
    assert.ok(turns.every(t=>t.confirm===true))
    assert.deepEqual(checks,[{refresh:false},{refresh:true}])
    await tab('属性')
    await tab('Astra')
    await button('Astra 设置').click()
    await dialog.getByText('Codex 可用额度不足。',{exact:true}).waitFor()
    assert.doesNotMatch(await dock.innerText(),/private|sk-secret/)
    assert.notEqual(await dialog.locator('dt:has-text("本会话最近成功") + dd').innerText(),'未确认')
    await page.keyboard.press('Escape')
    // Locator.click scrolls clipped controls into view. Test the actual pointer target after resize.
    async function clickVisible(control,{requireFullComposer=false}={}){
      const point=await control.evaluate(async el=>{
        const doc=el.ownerDocument,view=doc.defaultView
        await new Promise(resolve=>view.requestAnimationFrame(()=>view.requestAnimationFrame(resolve)))
        const rect=el.getBoundingClientRect()
        const compose=el.closest('.astra-compose')
        const box=compose.getBoundingClientRect()
        const left=box.left+compose.clientLeft,top=box.top+compose.clientTop
        const x=rect.left+rect.width/2,y=rect.top+rect.height/2
        return {x,y,visible:rect.left>=Math.max(0,left)&&rect.top>=Math.max(0,top)&&
          rect.right<=Math.min(view.innerWidth,left+compose.clientWidth)&&
          rect.bottom<=Math.min(view.innerHeight,top+compose.clientHeight),
          hit:el.contains(doc.elementFromPoint(x,y)),height:compose.clientHeight,
          content:compose.scrollHeight,scroll:compose.scrollTop}
      })
      assert.ok(point.visible&&point.hit&&point.scroll===0,JSON.stringify(point))
      if(requireFullComposer)assert.ok(point.content<=point.height,JSON.stringify(point))
      await page.mouse.click(point.x,point.y)
    }
    const draft='停止测试，保留这段长草稿。'.repeat(60)
    const sizes=[[640,520],[480,720],[800,600],[1440,900]]
    for(const [width,height] of sizes){
      await input.fill(draft)
      await button('发送').click()
      const pending=page.waitForRequest('**/api/direct/chat')
      await button('确认发送').click()
      await pending
      await page.setViewportSize({width,height})
      await clickVisible(button('停止'),{requireFullComposer:true})
      await button('发送').waitFor()
      assert.equal(await input.inputValue(),draft)
      await clickVisible(input)
      await page.keyboard.press('Control+Home')
      assert.equal(await input.evaluate(el=>el.scrollTop),0)
      await page.keyboard.press('Control+End')
      assert.ok(await input.evaluate(el=>el.scrollTop>0))
      await page.keyboard.press('ControlOrMeta+a')
      await page.keyboard.insertText('可输入')
      assert.equal(await input.inputValue(),'可输入')
      await page.setViewportSize({width:1440,height:900})
    }
    // The dock must leave normal viewport controls interactive.
    await page.getByTestId('view-zoom-menu').click()
    await page.getByRole('menu').waitFor()
    await page.keyboard.press('Escape')
    await page.getByTestId('view-fit').click()
    await button('Astra 设置').click()
    await dialog.getByText(/^已停止 ·/).waitFor()
    assert.notEqual(await dialog.locator('dt:has-text("本会话最近成功") + dd').innerText(),'未确认')
    assert.deepEqual(checks,[{refresh:false},{refresh:true},{refresh:false}])
    await page.keyboard.press('Escape')
    await button('引用点云').click()
    await dock.getByLabel('引用全部可用点云').check()
    await button('完成').click()
    await input.fill('合成重建')
    assert.ok(await button('重建模型').isDisabled())
    await button('Astra 设置').click()
    await dialog.getByText('工程权限 · 当前模式为重建模型',{exact:true}).waitFor()
    await button('重新检查').click()
    await dialog.getByText('本机检查失败',{exact:true}).waitFor()
    assert.doesNotMatch(await dialog.innerText(),/private|sk-secret|a\*\*\*/)
    await page.keyboard.press('Escape')
    assert.ok(await button('重建模型').isEnabled())
    assert.deepEqual(checks,[{refresh:false},{refresh:true},{refresh:false},{refresh:true}])
    assert.equal(turns.length,2+sizes.length)
  })
})
