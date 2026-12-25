import { useUi } from '@lapin/app/store'
import { useSession } from '@lapin/engine/session'
import { useSectionBox } from '@lapin/viewport/sectionBox'
import { captureWall, previewWallMove, type WallContext } from '../codexWall'
import { deviationOf, hasCloud, selectedElements, type DeviationDto } from '../scan'
import { api } from './runtime'
import type { Box, OutlineTrial, Project, Run } from './types'
import type { Slice } from './sectionEvidence'
import type { OptionControls } from './Alternatives'

export interface Context {
  project?:Project; page?:string; run?:Run; selected?:string; box:Box; comparing:boolean
  controls:OptionControls; refresh:()=>Promise<void>; edit:()=>void; model?:string
}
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
  lapin_preview_wall:'试移墙体并核查影响',lapin_trial_slab:'试算板边并复测',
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
export function bindTools(ctx:Context,trial:(move:Trial)=>void,slab:(key:string)=>void){
  const {page,run,selected,project,box}=ctx
  const item=page?run?.elements.find(e=>e.key===selected):undefined
  const {doc,version,nodes}=useSession.getState()
  const ids=selectedElements()
  const wall=page?undefined:captureWall()
  const {view,storeyId}=useUi.getState()
  const section=view==='3d'?useSectionBox.getState().box:null
  const current=()=>useSession.getState().doc===doc&&version===useSession.getState().version&&
    view===useUi.getState().view&&JSON.stringify(ids)===JSON.stringify(selectedElements())
  let tried=false
  let measured:Promise<DeviationDto|null>|undefined
  const measure=()=>measured??=deviationOf(ids)
  return async(tool:string,move?:Move)=>{
    if(!page&&!current())return '当前工程、选择或视图已改变，请重新提问。'
    if(tool==='lapin_selection'){
      if(page)return {view,boxM:box,points:project?.scan?.points,status:run?.status,
        draftElements:run?.elements.length,issueCount:run?.elements.filter(e=>e.issues.length).length,
        selected:item&&{key:item.key,kind:item.kind,host:item.hostKey,lengthM:item.length,widthM:item.width,
          thicknessM:item.thickness,assumed:item.assumedThickness,measuredThicknessM:item.measuredThickness,
          outlineEdges:item.outline?.length,baseM:item.base,topM:item.top}}
      return {view,storeyId,version,sectionM:section,hasCloud:hasCloud(),wall,
        count:ids.length,selection:ids.slice(0,12).map(id=>({id,type:nodes.get(id)?.type,storey:nodes.get(id)?.storeyId}))}
    }
    if(tool==='lapin_measure'){
      if(page)return item?{source:'草稿记录',key:item.key,p95M:item.p95,meanM:item.mean,coverage:item.coverage,
        within:item.within,points:item.measured,issues:item.issues.length,assumed:item.assumed,assumedThickness:item.assumedThickness,
        measuredThicknessM:item.measuredThickness}:'请先在草稿中选中构件。'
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
    if(tool==='lapin_trial_slab'){
      if(!item||item.kind!=='slab'||!run?.draftHash||run.status!=='review'||!ctx.controls.previewSlab||
        run.inspections?.[item.key]||ctx.controls.pending.includes(item.key)||tried)return '当前没有可试算的待审楼板。'
      tried=true
      const result=await api<OutlineTrial>('slab-trial',{id:run.id,hash:run.draftHash,key:item.key})
      await ctx.refresh()
      if(result.hash)slab(item.key)
      return {status:result.status,edgesBefore:result.before.length,edgesAfter:result.after.length,
        p95BeforeM:result.p95Before,p95AfterM:result.p95After,coverageBefore:result.coverageBefore,coverageAfter:result.coverageAfter}
    }
    return '不支持此工具。'
  }
}
