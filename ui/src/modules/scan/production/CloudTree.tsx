import { Eye, EyeOff, Focus, Folder, FolderCog, Plus, RefreshCw } from 'lucide-react'
import { notifyProblem, useUi } from '@lapin/app/store'
import { useSession } from '@lapin/engine/session'
import { useCamera } from '@lapin/viewport/camera'
import { useStationFloors } from './useStationFloors'
import { StationFilters } from './StationFilters'
import { stationStatus } from './stationFloors'
import { placedBox } from './surveyPlacement'
import { currentDirectCopy } from '../workCopy'
import { emptySurveyView, filterStations, useCloudOverlay, visibleSources, type Layers } from './cloudOverlay'
import { indexSummary, indexing, sourcesOf, sourceState } from './scanSources'
import { api } from './runtime'
import type { Project, ScanSource } from './types'

export function CloudTree({project,disabled,manage,append,visit,paths,reveal}:{
  project:Project;disabled:boolean;paths?:Record<string,string>;reveal:(name:string)=>void
  manage:()=>void;append:()=>void;visit:()=>void
}) {
  const path=useSession(s=>s.doc?.path)
  const empty=useSession(emptySurveyView)
  const view=useUi(s=>s.view)
  const id=project.id
  const all=sourcesOf(project)
  const current=useCloudOverlay(s=>s.layers)
  const layers:Layers=current?.project===id?current:{project:id,hidden:[]}
  const on=useCloudOverlay(s=>s.visibility?.project===id?s.visibility.on:!path)
  const copy=path?currentDirectCopy(path):undefined
  const connected=view==='3d'&&(empty||(copy?.project===id&&project.direct?.some(d=>d.id===copy.id&&d.status==='ready')))
  const raw=useCloudOverlay(s=>s.rawDraft)
  const data=useStationFloors(project)
  const {draft,assignments,registered}=data
  const placements=raw===draft?.id?undefined:registered
  const groups=new Map<string,ScanSource[]>()
  for(const s of all){
    const group=s.group||assignments.get(s.id)?.level.name||''
    if(!groups.has(group))groups.set(group,[])
    groups.get(group)!.push(s)
  }
  const height=(s:ScanSource)=>assignments.get(s.id)?.level.z??Infinity
  const located=(s:ScanSource)=>!placements||placements.has(s.id)
  const visible=connected&&on?visibleSources(project,layers,placements):[]
  const preview=useCloudOverlay(s=>s.preview?.project===id?s.preview:undefined)
  const issues=useCloudOverlay(s=>s.issues)
  const drawn=useCloudOverlay(s=>s.drawn)
  const {repair,waiting,active}=indexSummary(all,preview?issues:undefined)
  const readyCount=visibleSources(project,undefined,placements).length
  const allVisible=visible.length===readyCount
  function show(next:Layers,enabled=true) {
    useCloudOverlay.setState({layers:next,visibility:{project:id,on:enabled&&!!visibleSources(project,next,placements).length}})
  }
  function toggle(s:ScanSource) {
    const shown=new Set(visible.map(t=>t.id))
    if (shown.has(s.id)) shown.delete(s.id)
    else shown.add(s.id)
    const hidden=all.filter(t=>!shown.has(t.id)).map(t=>t.id)
    show({project:id,hidden})
  }
  function focus(items:ScanSource[]) {
    const boxes=items.flatMap(s=>s.available&&s.scan&&located(s)?[placedBox(s.scan.core,placements?.get(s.id))]:[])
    if (!boxes.length) return
    if (items.length>1) show({project:id,hidden:[]})
    else if (!visible.includes(items[0])) toggle(items[0])
    const edge=(k:number)=>k<3?Math.min(...boxes.map(b=>b[k])):Math.max(...boxes.map(b=>b[k]))
    useCamera.getState().api?.fitBox?.({min:{x:edge(0),y:edge(1),z:edge(2)},max:{x:edge(3),y:edge(4),z:edge(5)}},true)
  }
  const usable=all.filter(s=>s.available&&s.scan&&!s.error).map(s=>s.id)
  return <section className="cloud-files">
    <div className="tree-branch">
      <button disabled={disabled} title="只查看点云" onClick={()=>connected&&!path?focus(all):visit()}>点云 <small>{all.length}</small></button>
      <button disabled={disabled} title="管理点云资料" aria-label="管理点云资料" onClick={manage}><FolderCog/></button>
      <button disabled={disabled} title="追加点云" aria-label="追加点云" onClick={append}><Plus/></button>
      <button disabled={!connected||!readyCount} onClick={()=>show({project:id,hidden:[]},!allVisible)}
          aria-label={allVisible?'隐藏全部点云':'显示全部点云'} title={allVisible?'隐藏全部点云':'显示全部点云'}>{visible.length?<Eye/>:<EyeOff/>}</button>
    </div>
    {(!!repair.length||!!waiting.length)&&<div className="scan-index-summary">
      {!!waiting.length&&<small role="status">{active?'索引中 '+Math.round(active.progress!*100)+'% · ':''}剩余 {waiting.length} 份</small>}
      {!!repair.length&&<button disabled={disabled} title="只修复异常点云，正常点云保持显示" onClick={()=>{
        void api('index',{project:id,sources:repair.map(s=>s.id)}).catch(e=>notifyProblem(e.message))
      }}><RefreshCw/>修复异常索引 · {repair.length}</button>}
    </div>}
    {connected&&<StationFilters project={project} data={data} key={draft?.id??id}/>}
    {registered&&<small className="station-legend">{raw===draft?.id?'原始扫描位置':'Astra 配准位置'}
      {['待核对','已人工核对','存在异常','定位不可用'].map(status=>{
        const count=all.filter(s=>stationStatus(draft,s.id,registered.has(s.id))===status).length
        return count?<span key={status}><i className="station-status" data-state={status}/>{status} {count}</span>:null
      })}</small>}
    <div className="cloud-list">
      {[...groups].sort((a,b)=>height(a[1][0])-height(b[1][0])).map(([group,items])=>{
        const suggested=items.filter(s=>!s.group&&assignments.has(s.id)).length
        const rows=items.map(s=>{
          const status=registered?stationStatus(draft,s.id,registered.has(s.id)):undefined
          const seen=visible.includes(s)
          const ready=usable.includes(s.id)
          const title=!ready?sourceState(s):!located(s)?'切换至原始坐标查看':!connected?'请打开点云或工作模型的三维视图':seen?'隐藏':'显示'
          const failed=s.tilesMissing||!!(seen&&preview&&issues?.has(s.id))
          const building=indexing(s)
          const display=seen&&preview&&visible.length===1?('resources' in preview.cloud?'按需加载':'完整预览'):undefined
          const label=building||s.error||s.message==='重建失败 · 保留预览'?sourceState(s):
            failed?issues?.get(s.id)==='missing'?'预览不可用':seen?'分块异常 · 固定预览':'分块异常':display
          return <div className="project-source" key={s.id}>
            <button title={[s.file,sourceState(s),status,assignments.get(s.id)?.basis].filter(Boolean).join(' · ')} disabled={!ready||disabled}
              onClick={()=>connected&&located(s)?focus([s]):visit()}>{status&&<i className="station-status" data-state={status} aria-label={status}/>}<span>{s.label||s.file}{label&&<small className="survey-index-state">{label}
                {display&&!failed&&s.scan&&preview&&' · '+(('resources' in preview.cloud?drawn:preview.cloud.count)??0).toLocaleString('zh-CN')+' / '+s.scan.points.toLocaleString('zh-CN')+' 点'}
              </small>}</span></button>
            {paths?.[s.id]&&s.available&&<button className="locate-source" title={'在文件夹中定位 '+paths[s.id]} onClick={()=>reveal(paths[s.id])}><Folder/></button>}
            {(failed||s.error||s.message==='重建失败 · 保留预览')&&s.available&&<button disabled={disabled||building} title="重建索引" aria-label={'重建索引 '+s.file}
              onClick={()=>void api('index',{project:id,source:s.id,rebuild:true}).catch(e=>notifyProblem(e.message))}><RefreshCw/></button>}
            {connected&&all.length>1&&ready&&located(s)&&<button aria-label={'仅显示 '+s.file} title="仅显示本站"
              onClick={()=>filterStations(project,draft?.id,[s])}><Focus/></button>}
            {!s.error&&
              <button disabled={!connected||!ready||!located(s)} aria-pressed={seen} aria-label={'显示 '+s.file} title={title} onClick={()=>toggle(s)}>
                {seen?<Eye/>:<EyeOff/>}
              </button>}
          </div>
        })
        return group||groups.size>1?<details open key={group}><summary><Folder/> {group||'未分组'}<small>{items.length}{suggested?' · 建议 '+suggested:''}</small></summary>{rows}</details>:rows
      })}
    </div>
  </section>
}
