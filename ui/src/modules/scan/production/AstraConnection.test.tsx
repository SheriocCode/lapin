import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { AstraConnection, type AstraConnectionInfo, type AstraConnectionProps } from './AstraConnection'

const info: AstraConnectionInfo = {
  cli:'found', source:'auto', version:'0.123.0', service:'ready', auth:'signed-in',
  method:'chatgpt', maskedAccount:'a***', checkedAt:1800000000000,
  model:'gpt-6.3-astra', effort:'high', engine:'found',
}
function render(props: Partial<AstraConnectionProps> = {}) {
  return renderToStaticMarkup(<AstraConnection info={info} onRefresh={vi.fn()} {...props}/>)
}

describe('AstraConnection', ()=>{
  it('distinguishes a local check from an actual task and does not request on render', ()=>{
    const onRefresh = vi.fn()
    const html = render({onRefresh,lastTask:{result:'failed',at:1800000000000}})
    expect(onRefresh).not.toHaveBeenCalled()
    for (const label of ['自动查找','0.123.0','app-server · stdio','ChatGPT','a***',
      '本机 Codex 已登录','gpt-6.3-astra','推理 高','失败 · 2027','无法确认远端可用性']) expect(html).toContain(label)
    expect(html).not.toContain('已连接')
  })

  it.each([
    [{cli:'missing'},'未找到 Codex CLI'], [{cli:'invalid'},'CLI 验证失败'],
    [{service:'timeout'},'本机服务超时'], [{service:'failed'},'本机服务启动失败'],
    [{service:'unknown'},'本机服务未确认'], [{auth:'unknown'},'登录状态未确认'],
    [{auth:'signed-out'},'Codex 未登录'], [{engine:'missing'},'未找到建模引擎'],
  ] as const)('explains %o', (patch,label)=>{
    const html = render({info:{...info,...patch}})
    expect(html).toContain(label)
    if ('cli' in patch || 'service' in patch) expect(html).not.toContain('已登录')
  })

  it('hides stale results and disables rechecks during work', ()=>{
    for (const props of [{info:null},{checking:true},{failed:true}]) {
      expect(render(props)).not.toContain('已登录')
    }
    expect(render({busy:true})).toContain('任务进行中')
    for (const props of [{busy:true},{checking:true}]) expect(render(props)).toContain('disabled=""')
  })

  it('does not echo raw identity, paths, tokens or errors', ()=>{
    const html = render({info:{...info,maskedAccount:'private@example.test',model:'sk-private',
      version:'C:/private',effort:'private error'}})
    expect(html).not.toContain('private')
  })

  it.each(['gpt-5', 'gpt-6.3-astra'])('shows the safe model %s', model=>{
    expect(render({info:{...info,model}})).toContain(model+' · 推理 高')
  })

  it.each(['gpt-synthetic-model','gpt-sk-synthetic-never-return','codex-private','o3-private',
    'gpt-5-private','gpt-6.3-astra-private'])('hides unrecognized model %s in the summary', model=>{
    const html = render({info:{...info,model},modelSource:'override'})
    expect(html).not.toContain(model)
    expect(html).toContain('未确认 · 推理 高')
  })

  it.each([
    ['text','纯文字对话'], ['analysis','工程分析'], ['edit','模型编辑'], ['rebuild','重建模型'],
    ['unknown','未确认'], [undefined,'未确认'],
  ] as const)('only identifies the supplied collaboration mode %s', (mode,label)=>{
    expect(render({mode,busy:true})).toContain('<dt>当前协作模式</dt><dd>'+label+'</dd>')
  })

  it('keeps the last success independent of a later failed task and local recheck', ()=>{
    const at = 1798599000000
    const when = new Date(at).toLocaleString('zh-CN', {hour12:false})
    const lastTask = {result:'failed',at:at+60000} as const
    expect(render({lastTask,lastSuccessAt:at,checking:true})).toContain('<dt>本会话最近成功</dt><dd>'+when+'</dd>')
    expect(render({lastTask})).toContain('<dt>本会话最近成功</dt><dd>未确认</dd>')
    expect(render({lastTask:{result:'success',at}})).toContain('<dt>本会话最近成功</dt><dd>'+when+'</dd>')
  })
})
