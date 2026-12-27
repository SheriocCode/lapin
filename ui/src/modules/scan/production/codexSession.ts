import { useUi } from '@lapin/app/store'
import { useSession } from '@lapin/engine/session'
import { useSectionBox } from '@lapin/viewport/sectionBox'
import { captureWall, previewWallMove, type WallContext } from '../codexWall'
import { deviationOf, hasCloud, selectedElements, type DeviationDto } from '../scan'
import type { Slice } from './sectionEvidence'
export interface Context { comparing:boolean; model?:string }
export type Move={id:string;dxMm:number;dyMm:number}
export type Trial=Move & {before:WallContext;note:string;scan?:DeviationDto}

// A post-edit query samples the new neighbourhood. It is not a paired point comparison.
export async function compareWallScan({id,scan}:Trial){
  if(!scan)return ''
  const current=useSession.getState()
  const after=await deviationOf([id]).catch(()=>null)
  if(!after||current.doc!==useSession.getState().doc||current.version!==useSession.getState().version||
    after.tolerance!==scan.tolerance||after.radius!==scan.radius||JSON.stringify(after.links)!==JSON.stringify(scan.links))
    return '复测条件已变化或查询失败，未对比。'
  const a=scan.elements.find(e=>e.id===id), b=after.elements.find(e=>e.id===id)
  if(!a?.points||!b?.points||a.p95==null||b.p95==null)return '点云支持不足，无法比较偏差。'
  const mm=(m:number)=>(m*1000).toFixed(1)
  const coverage=(v:number|null)=>v==null?'未知':(v*100).toFixed(1)+'%'
  const warn=b.p95>a.p95||b.p95>after.tolerance||a.coverage!=null&&(b.coverage==null||b.coverage<a.coverage)
  return '局部复测（采样点可能变化）P95 '+mm(a.p95)+' → '+mm(b.p95)+' mm，覆盖率 '+
    coverage(a.coverage)+' → '+coverage(b.coverage)+'。'+(warn?'偏差或覆盖率需复核，必要时撤销。':'')
}
export type Line={role:'user'|'assistant'|'local';text:string}
export const labels:Record<string,string>={
  lapin_selection:'读取当前选择',lapin_section:'提取点云剖面',lapin_measure:'核对点云偏差',
  lapin_preview_wall:'试移墙体并核查影响',
}
type Event={step?:string;result?:{status:string;p95?:number;coverage?:number};error?:string;done?:boolean;text?:string;steered?:string;channel?:string;ticket?:string;tool?:string;move?:Move;section?:Slice}

export async function stream(body:object,signal:AbortSignal,onEvent:(e:Event)=>Promise<void>,path:'codex/turn'|'experiments/start'='codex/turn'){
  const response=await fetch('/api/'+path,{method:'POST',signal,redirect:'error',
    headers:{'Content-Type':'application/json','X-Lapin-Studio':'1'},body:JSON.stringify(body)})
  if(!response.ok||!response.body)throw Error('无法连接 Codex 服务，请检查开发服务。')
  const reader=response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer=''
  try{
    for(;;){
      const {done,value}=await reader.read()
      if(done)throw Error('本轮会话意外中断。')
      const rows=(buffer+value).split('\n')
      buffer=rows.pop()!
      for(const row of rows){
        if(!row)continue
        const event:Event=JSON.parse(row)
        if(event.error)throw Error(event.error)
        if(event.done)return
        await onEvent(event)
      }
    }
  } finally {void reader.cancel().catch(()=>{})}
}

// Only derived numbers and engine identifiers cross the tool bridge. Never serialize a
// node, document, run, project, file name, raw point buffer or an engine error.
export function bindTools(trial:(move:Trial)=>void){
  const {doc,version,nodes}=useSession.getState()
  const ids=selectedElements()
  const wall=captureWall()
  const {view,storeyId}=useUi.getState()
  const section=view==='3d'?useSectionBox.getState().box:null
  const current=()=>useSession.getState().doc===doc&&version===useSession.getState().version&&
    view===useUi.getState().view&&JSON.stringify(ids)===JSON.stringify(selectedElements())
  let measured:Promise<DeviationDto|null>|undefined
  const measure=()=>measured??=deviationOf(ids)
  return async(tool:string,move?:Move)=>{
    if(!current())return '当前工程、选择或视图已改变，请重新提问。'
    if(tool==='lapin_selection'){
      return {view,storeyId,version,sectionM:section,hasCloud:hasCloud(),wall,
        count:ids.length,selection:ids.slice(0,12).map(id=>({id,type:nodes.get(id)?.type,storey:nodes.get(id)?.storeyId}))}
    }
    if(tool==='lapin_measure'){
      if(!hasCloud()||!ids.length||ids.length>12)return '需要关联点云并选择 1 至 12 个实体构件。'
      const result=await measure()
      if(!current()||!result)return '无法取得本轮实测。'
      return {toleranceM:result.tolerance,radiusM:result.radius,elements:result.elements.map(
        ({id,points,p95,within,coverage,verdict})=>({id,points,p95M:p95,within,coverage,verdict}))}
    }
    if(tool==='lapin_preview_wall'){
      if(!wall||!move||wall.id!==move.id)return '请在原生工程中选择一面可编辑直墙。'
      const scan=hasCloud()?await measure().catch(()=>null):null
      const note=await previewWallMove(wall,move.dxMm,move.dyMm)
      trial({...move,before:wall,note,scan:scan??undefined})
      return note
    }
    return '不支持此工具。'
  }
}
