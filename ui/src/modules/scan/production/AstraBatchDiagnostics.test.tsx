import { renderToStaticMarkup } from 'react-dom/server'
import { expect,it,vi } from 'vitest'
import { AstraProcess } from './AstraProcess'
import type { AstraBatchFailure,AstraStep } from './types'

vi.mock('@lapin/engine/session',()=>({useSession:()=>undefined}))
vi.mock('@lapin/assistant/Markdown',()=>({}))
vi.mock('../../../engine/studio',()=>({}))
vi.mock('./AstraPlaces',()=>({}))
vi.mock('../agentState',()=>({}))
vi.mock('../workCopy',()=>({}))
vi.mock('./runtime',()=>({clock:()=>''}))
vi.mock('./common',()=>({}))

function render(batchFailure:AstraBatchFailure){
  const row:AstraStep={kind:'tool',label:'edit.batch',index:0,at:0,status:'failed',edit:true,
    failureKind:'unknown',batchFailure}
  return renderToStaticMarkup(<AstraProcess project="test" survey="test" steps={JSON.parse(JSON.stringify([row]))}/>)
}

it.each<[AstraBatchFailure,string]>([
  [{stage:'arguments'},'批处理参数解析失败。'],
  [{stage:'begin'},'批处理事务开始失败，原因未知。'],
  [{stage:'unknown'},'批处理失败，位置未知，原因未知。'],
  [{stage:'batch',reason:'invalid_structure'},'批处理整体失败，结构无效。'],
  [{stage:'step',step:2,command:'mep.createSystem',reason:'command_rejected'},'批处理第 2 步（mep.createSystem）失败，命令被拒绝。'],
  [{stage:'step',step:3,reason:'unknown_command'},'批处理第 3 步失败，命令未知。']
])('renders a saved failure in the existing process group %j',(detail,text)=>{
  const html=render(detail)
  expect(html).toContain('aria-expanded="true"')
  expect(html).toContain('edit.batch')
  expect(html).toContain(text)
  expect(html).not.toMatch(/回滚|重试|未保留|构件|undefined/)
})
