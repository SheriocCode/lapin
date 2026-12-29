import { useEffect,useState } from 'react'
import { create } from 'zustand'
import { useUi } from '@lapin/app/store'
import { showTool } from '../agentState'
import { api } from './runtime'
import { useCloudOverlay } from './cloudOverlay'
import { displayPlacements,loadResult,useDisplayProject } from './displayClouds'
import { draftPlacements } from './surveyPlacement'
import { sourcesOf,sourceState } from './scanSources'
import type { EngineeringProject,Project,ScanSource } from './types'

const choice=create<{project?:string;source?:string}>(()=>({}))
export function inspectCloud(project:string,source:string){
  choice.setState({project,source})
  showTool('properties')
}
const close=()=>choice.setState({source:undefined})

export function useCloudProperties(engineering:EngineeringProject|undefined,base:Project,draft:string|undefined,refresh:()=>Promise<void>){
  const project=useDisplayProject(base)
  const focus=choice()
  const selection=useUi(s=>s.selected)
  useEffect(()=>{close()},[selection,base.id,draft])
  const s=focus.project===project.id?sourcesOf(project).find(r=>r.id===focus.source):undefined
  return engineering&&s?<Properties key={s.id} engineering={engineering} base={base} draft={draft} s={s} refresh={refresh}/>:undefined
}

function Properties({engineering,base,draft,s,refresh}:{engineering:EngineeringProject;base:Project;draft?:string;s:ScanSource;refresh:()=>Promise<void>}){
  const [busy,lock]=useState(false)
  const [message,report]=useState('')
  const [target,select]=useState('')
  const [confirm,ask]=useState('')
  const path=s.output??engineering.paths?.[s.id]
  const raw=useCloudOverlay(state=>state.rawDraft)
  const temporary=useCloudOverlay(state=>state.temporary)
  const matrix=displayPlacements(useDisplayProject(base),draft,raw)?.get(s.id)
  const results=useCloudOverlay(state=>state.results)
  const files=results?.project===base.id?results.items.filter(f=>f.file.split('.').pop()?.toLowerCase()===s.file.split('.').pop()?.toLowerCase()):[]
  const options=[...files.map(f=>({id:f.id,name:f.output!,args:{output:f.id,preview:f.previewId}})),
    ...s.backups?.map(b=>({id:b.id,name:'恢复备份 · '+new Date(b.time).toLocaleString()+' · '+b.bytes.toLocaleString()+' 字节',args:{backup:b.id}}))??[]]
  const chosen=options.find(o=>o.id===target)
  const signature=JSON.stringify([path,s.revision,chosen?.args])
  async function run(fn:()=>Promise<string>){
    if(busy)return
    lock(true);report('')
    try{report(await fn());await refresh()}catch(e){report((e as Error).message)}
    finally{ask('');lock(false)}
  }
  const id=engineering.id
  return <div className="cloud-properties" data-no-i18n>
    <button style={{float:'right'}} onClick={close} aria-label="关闭点云属性">×</button>
    <b>{s.file}</b>
    <dl>
      <dt>位置</dt><dd>{path}</dd>
      <dt>用途</dt><dd>{s.output?'工作区结果':'工程原件'}</dd>
      <dt>文件大小</dt><dd>{s.bytes.toLocaleString()} 字节</dd>
      <dt>文件点数</dt><dd>{s.scan?.points.toLocaleString()}</dd>
      <dt>单位</dt><dd>{s.scan?.sourceUnits||'未声明'}</dd>
      <dt>坐标系</dt><dd>{s.scan?.crs||'未声明'}</dd>
      <dt>文件范围</dt><dd>{s.scan?.bounds.map(n=>n.toFixed(3)).join(' / ')}</dd>
      <dt>索引</dt><dd>{s.tilesMissing?'分块异常':sourceState(s)}</dd>
      <dt>视口位置</dt><dd>{matrix?temporary?.project===base.id&&temporary.draft===draft&&temporary.matrices.get(s.id)?.matrix===matrix?'临时配准':'模型配准':!s.output&&draftPlacements(base,draft,raw)?'缺少有效配准':'文件坐标'}</dd>
    </dl>
    {matrix&&<details><summary>显示变换 · 文件未改写</summary>{[0,4,8].map(i=><p key={i}>{matrix.slice(i,i+4).join('　')}</p>)}</details>}
    <button disabled={busy||!path} onClick={()=>void run(async()=>{await api('engineering/reveal',{id,name:path});return ''})}>定位文件</button>
    <button disabled={busy} onClick={()=>void run(async()=>{
      if(s.output)await loadResult(id,base,s.output,true)
      else await api('index',{project:base.id,source:s.id,rebuild:true})
      return s.output?'已重新加载':'已提交索引任务'
    })}>{s.output?'重新加载':'重建索引'}</button>
    {!s.output&&!!options.length&&<details>
      <summary>替换工程内文件或恢复备份</summary>
      <p>仅列出已加载的同格式工作区结果和本站备份。替换会先备份当前文件，旧配准可能失效。</p>
      <select disabled={busy} aria-label="选择写入内容" value={target} onChange={e=>{select(e.target.value);ask('')}}>
        <option value="">选择结果或备份</option>
        {options.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}
      </select>
      {chosen&&(confirm!==signature?<button disabled={busy} onClick={()=>ask(signature)}>核对目标</button>:<>
        <p>将用「{chosen.name}」覆盖「{path}」。外部原件保持不变。</p>
        <button disabled={busy} onClick={()=>void run(async()=>{
          const result=await api<{indexed:boolean}>('engineering/write-scan',{id,project:base.id,source:s.id,revision:s.revision??0,confirm:true,...chosen.args})
          select('')
          return result.indexed?'已备份、替换并重新加载。':'已备份并替换，索引失败，可从备份恢复。'
        })}>确认备份并替换</button>
        <button disabled={busy} onClick={()=>ask('')}>取消</button>
      </>)}
    </details>}
    <p role="status">{busy?'处理中…':message}</p>
  </div>
}
