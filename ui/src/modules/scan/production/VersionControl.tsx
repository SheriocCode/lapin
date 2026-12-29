import { downloadVersion } from '../../../engine/studio'
import { Download } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { workingModel } from '../../../app/studioRecent'
import { useUi } from '@lapin/app/store'
import { compareWith, usePair } from './revisionView'
import type { DirectDraft, Project } from './types'
import { dateTime } from './runtime'

export function VersionControl({project,open,children,draft}:{project?:Project;draft?:DirectDraft;open:(id:string)=>void;children:ReactNode}){
  const latest=workingModel(project)
  const versions=project?.versions.slice().reverse()??[]
  return <>
    {children||<section className="version-empty">
      <b>当前改动</b>
      {latest?<button className="ls-btn full" onClick={()=>open(latest.id)}>打开工作模型查看改动</button>:<p>还没有工作模型。</p>}
    </section>}
    <section className="version-history" aria-label="提交记录">
      <b>提交记录 · {versions.length}</b>
      {project&&draft&&versions.filter(v=>v.directId).length>1&&<CompareVersions key={project.id+':'+versions[0].number} project={project} draft={draft}/>}
      {!versions.length&&<p>提交工作模型后，记录会显示在这里。</p>}
      <ol>{versions.map(v=>{
        const d=project?.direct?.find(item=>item.id===v.directId)
        const author=!d?'':d.checkpoint||(d.imported&&!d.localDelivery&&!d.survey)?'用户':'Astra'
        const note=d?.review?.note||d?.goal||'模型提交'
        return <li key={v.number}>
          <header>
            <small>v{v.number}　{author}　{dateTime(v.time)}</small>
            <a className="astra-link" title={'下载 v'+v.number} aria-label={'下载 v'+v.number} download
              href={'/api/projects/'+project!.id+'/v'+v.number+'.lapin'}
              onClick={e=>void downloadVersion(e,e.currentTarget.pathname)}><Download size={14}/></a>
          </header>
          <div title={note}>{note}</div>
        </li>
      })}</ol>
    </section>
  </>
}

function CompareVersions({project,draft}:{project:Project;draft:DirectDraft}){
  const versions=project.versions.filter(v=>v.directId).reverse()
  const pair=usePair(s=>s.pair)
  const [before,setBefore]=useState(pair?.history?pair.before:versions[1].directId!)
  const [after,setAfter]=useState(pair?.history?pair.after:versions[0].directId!)
  const is3d=useUi(s=>s.view==='3d')
  const reason=!is3d?'请先切换至三维视图':before===after?'请选择两个不同的版本':''
  const options=versions.map(v=><option key={v.number} value={v.directId}>v{v.number}</option>)
  return <>
    <div className="version-compare">
      <select aria-label="改前版本" value={before} onChange={e=>setBefore(e.target.value)}>{options}</select>
      <span>→</span>
      <select aria-label="改后版本" value={after} onChange={e=>setAfter(e.target.value)}>{options}</select>
      <button className="ls-btn" disabled={!!reason} onClick={e=>{
        e.currentTarget.closest('.project-changes')?.scrollTo(0,0)
        void compareWith(project,draft,{before,after})
      }}>对比</button>
    </div>
    {reason&&<small>{reason}</small>}
  </>
}
