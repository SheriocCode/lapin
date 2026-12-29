import { Eye, EyeOff, Focus, Folder, FolderCog, Plus, RefreshCw } from 'lucide-react'
import { notifyProblem, useUi } from '@lapin/app/store'
import { useSession } from '@lapin/engine/session'
import { useCamera } from '@lapin/viewport/camera'
import { useState, type ReactNode } from 'react'
import { inspectCloud } from './CloudProperties'
import { useDisplayProject, setShown, displayPlacements } from './displayClouds'
import { placedBox } from './surveyPlacement'
import { currentDirectCopy } from '../workCopy'
import { emptySurveyView, filterStations, restoreStations, useCloudOverlay, visibleSources, type Layers } from './cloudOverlay'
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
  const draft=copy?.project===id?project.direct?.find(d=>d.id===copy.id):undefined
  useCloudOverlay(s=>s.temporary)
  const placements=displayPlacements(project,draft?.id,raw)
  const displayedProject=useDisplayProject(project)
  const saved=useCloudOverlay(s=>s.returnView)
  const [query,search]=useState('')
  const [selection,select]=useState<string[]>([])
  const pathOf=(s:ScanSource)=>paths?.[s.id]?.replace(/^Sources\/PointClouds\//,'')??s.file
  const matches=all.filter(s=>pathOf(s).toLowerCase().includes(query.trim().toLowerCase()))
  const located=(s:ScanSource)=>!placements||placements.allowFileCoordinates||placements.has(s.id)
  const visible=connected&&on?visibleSources(displayedProject,layers,placements).map(s=>s.id===id?project:s):[]
  const preview=useCloudOverlay(s=>s.preview?.project===id?s.preview:undefined)
  const issues=useCloudOverlay(s=>s.issues)
  const drawn=useCloudOverlay(s=>s.drawn)
  const {repair,waiting,active}=indexSummary(all,preview?issues:undefined)
  const readyCount=visibleSources(project,undefined,placements).length
  const allVisible=visible.filter(s=>!s.output).length===readyCount
  function toggle(items:ScanSource[]) {
    const ids=new Set(visible.map(t=>t.id))
    const ready=items.filter(s=>s.available&&s.scan&&!s.error&&located(s))
    const hide=ready.every(s=>ids.has(s.id))
    for(const s of ready)if(hide)ids.delete(s.id);else ids.add(s.id)
    setShown(displayedProject,ids)
  }
  function focus(items:ScanSource[]) {
    const boxes=items.flatMap(s=>s.available&&s.scan&&located(s)?[placedBox(s.scan.core,placements?.get(s.id))]:[])
    if (!boxes.length) return
    if (items.length>1&& !allVisible) toggle(items)
    else if (!visible.includes(items[0])) toggle(items)
    const edge=(k:number)=>k<3?Math.min(...boxes.map(b=>b[k])):Math.max(...boxes.map(b=>b[k]))
    useCamera.getState().api?.fitBox?.({min:{x:edge(0),y:edge(1),z:edge(2)},max:{x:edge(3),y:edge(4),z:edge(5)}},true)
  }
  const usable=all.filter(s=>s.available&&s.scan&&!s.error).map(s=>s.id)
  return <section className="cloud-files">
    <div className="tree-branch">
      <button disabled={disabled} title="只查看点云" onClick={()=>connected&&!path?focus(all):visit()}>点云 <small>{all.length}</small></button>
      <button disabled={disabled} title="管理点云资料" aria-label="管理点云资料" onClick={manage}><FolderCog/></button>
      <button disabled={disabled} title="追加点云" aria-label="追加点云" onClick={append}><Plus/></button>
      <button disabled={!connected||!readyCount} onClick={()=>toggle(all)}
          aria-label={allVisible?'隐藏全部点云':'显示全部点云'} title={allVisible?'隐藏全部点云':'显示全部点云'}>{visible.length?<Eye/>:<EyeOff/>}</button>
    </div>
    {(!!repair.length||!!waiting.length)&&<div className="scan-index-summary">
      {!!waiting.length&&<small role="status">{active?'索引中 '+Math.round(active.progress!*100)+'% · ':''}剩余 {waiting.length} 份</small>}
      {!!repair.length&&<button disabled={disabled} title="只修复异常点云，正常点云保持显示" onClick={()=>{
        void api('index',{project:id,sources:repair.map(s=>s.id)}).catch(e=>notifyProblem(e.message))
      }}><RefreshCw/>修复异常索引 · {repair.length}</button>}
    </div>}
    {all.length>5&&<input className="scan-search" type="search" aria-label="搜索原始点云" placeholder="搜索文件或目录" value={query} onChange={e=>search(e.target.value)}/>}
    {connected&&<div className="cloud-actions">
      {selection.length>0&&<>
        <button onClick={()=>filterStations(displayedProject,draft?.id,all.filter(s=>selection.includes(s.id)&&usable.includes(s.id)&&located(s)))}>仅看选中 {selection.length}</button>
        <button onClick={()=>select([])}>清除选择</button>
      </>}
      {saved?.project===id&&saved.draft===draft?.id&&<button onClick={()=>restoreStations(id,draft?.id)}>恢复组合</button>}
    </div>}
    <div className="cloud-list">{directory(matches,'')}</div>
  </section>

  function directory(items:ScanSource[],prefix:string):ReactNode{
    const folders=new Map<string,ScanSource[]>(),files:ScanSource[]=[]
    for(const s of items){
      const name=pathOf(s).slice(prefix.length)
      if(!name.includes('/')){files.push(s);continue}
      const folder=name.split('/')[0]
      if(!folders.has(folder))folders.set(folder,[])
      folders.get(folder)!.push(s)
    }
    return <>
      {[...folders].map(([name,list])=><details key={name} open>
        <summary><Folder/> {name}<small>{list.length}</small>
          <button className="folder-location" disabled={!connected} aria-label={'切换目录 '+prefix+name} onClick={e=>{e.preventDefault();toggle(list)}}>
            {list.some(s=>visible.includes(s))?<Eye/>:<EyeOff/>}
          </button>
        </summary>
        {directory(list,prefix+name+'/')}
      </details>)}
      {files.map(s=>{
          const seen=visible.includes(s)
          const ready=usable.includes(s.id)
          const title=!ready?sourceState(s):!located(s)?'切换至文件坐标查看':!connected?'请打开点云或工作模型的三维视图':seen?'隐藏':'显示'
          const failed=s.tilesMissing||!!(seen&&preview&&issues?.has(s.id))
          const building=indexing(s)
          const display=seen&&preview&&visible.length===1?('resources' in preview.cloud?'按需加载':'完整预览'):undefined
          const label=building||s.error||s.message==='重建失败 · 保留预览'?sourceState(s):
            failed?issues?.get(s.id)==='missing'?'预览不可用':seen?'分块异常 · 固定预览':'分块异常':display
          return <div className="project-source" key={s.id} data-selected={selection.includes(s.id)}>
            <button title={[paths?.[s.id]??s.file,sourceState(s),placements?.has(s.id)?'视口已应用配准，文件未改写':located(s)?'文件坐标':'缺少有效配准','Ctrl 点击多选'].filter(Boolean).join(' · ')} disabled={disabled}
              onClick={e=>{
                if(e.ctrlKey||e.metaKey){select(ids=>ids.includes(s.id)?ids.filter(id=>id!==s.id):[...ids,s.id]);return}
                select([])
                inspectCloud(id,s.id)
                if(ready&&connected&&located(s))focus([s])
                else if(ready&&!connected)visit()
              }}><span>{s.file}{label&&<small className="survey-index-state">{label}
                {display&&!failed&&s.scan&&preview&&' · '+(('resources' in preview.cloud?drawn:preview.cloud.count)??0).toLocaleString('zh-CN')+' / '+s.scan.points.toLocaleString('zh-CN')+' 点'}
              </small>}</span></button>
            {paths?.[s.id]&&s.available&&<button className="locate-source" title={'在文件夹中定位 '+paths[s.id]} onClick={()=>reveal(paths[s.id])}><Folder/></button>}
            {(failed||s.error||s.message==='重建失败 · 保留预览')&&s.available&&<button disabled={disabled||building} title="重建索引" aria-label={'重建索引 '+s.file}
              onClick={()=>void api('index',{project:id,source:s.id,rebuild:true}).catch(e=>notifyProblem(e.message))}><RefreshCw/></button>}
            {connected&&sourcesOf(displayedProject).length>1&&ready&&located(s)&&<button aria-label={'仅显示 '+s.file} title="仅显示本站"
              onClick={()=>filterStations(displayedProject,draft?.id,[s])}><Focus/></button>}
            {!s.error&&
              <button disabled={!connected||!ready||!located(s)} aria-pressed={seen} aria-label={'显示 '+s.file} title={title} onClick={()=>toggle([s])}>
                {seen?<Eye/>:<EyeOff/>}
              </button>}
          </div>
      })}
    </>
  }
}
