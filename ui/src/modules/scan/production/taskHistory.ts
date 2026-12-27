import { issueCount, pendingDrafts } from './fieldLineage'
import { states } from './runtime'
import type { DirectDraft, Project, RunStatus } from './types'

export function draftKind(d:DirectDraft) {
  if(d.checkpoint)return '人工修订'
  if(d.recoveredFrom)return '本机恢复稿'
  if(d.survey)return 'Astra 多源建模'
  if(d.localDelivery)return '本机交付'
  if(d.imported)return '接入工程'
  return d.revision?'Astra 修订':'Astra 直建'
}

export function draftNumber(p:Project,id:string) {
  const drafts=p.direct??[],index=drafts.findIndex(d=>d.id===id)
  return index<0?'':'稿 '+(drafts.length-index)
}

export function taskStatus(d:DirectDraft):RunStatus {
  if(d.review)return d.review.decision==='accepted'?'merged':'rejected'
  if(d.status==='ready')return 'review'
  if(d.status==='failed'||d.status==='cancelled')return d.status
  return 'running'
}

export type TaskRow={
  id:string; time:number; title:string; description:string
  parent?:string; issues?:number; status:RunStatus; label:string; search:string; source?:string
}

const normalized=(text:string)=>text.toLowerCase().replace(/\s+/g,'')

// Keep the project order. Draft numbers never change during filtering.
export function taskHistory(project?:Project):TaskRow[] {
  if(!project)return []
  const direct=project.direct??[]
  const numbers=new Map(direct.map((d,i)=>[d.id,'稿 '+(direct.length-i)]))
  const pending=new Set(pendingDrafts(project).map(d=>d.id))
  const rows:TaskRow[]=direct.map(d=>{
    const parent=d.recoveredFrom??d.revision?.id
    const from=parent&&numbers.get(parent)
    const status=d.status==='ready'&&!d.review&&!pending.has(d.id)?'superseded':taskStatus(d)
    const title=numbers.get(d.id)+' · '+draftKind(d)
    const version=d.review?.version??project.versions.find(v=>v.directId===d.id)?.number
    const label=version?'已合入 v'+version:d.status==='failed'?'未交付':states[status][0]
    const sources=d.inputSnapshot
    const description=d.survey&&!d.checkpoint
      ? [sources&&sources.items.length+' 站',d.elements!=null&&d.elements.toLocaleString('en-US')+' 个对象',d.marks?.some(m=>!m.resolved)||d.stationReview?.some(s=>s.state==='issue')?'有复核意见':''].filter(Boolean).join(' · ')
      :d.imported&&!d.localDelivery&&d.elements?(sources?sources.name+' · '+sources.items.length+' 份资料':'本机工程')+' · '+d.elements+' 个对象':d.goal
    return {id:d.id,time:d.started,title,description,status,label,source:from,parent,
      issues:issueCount(d),
      search:normalized([title,d.goal,description,label,d.marks?.map(m=>m.note).join(' '),sources?.name,sources?.items.map(i=>[i.file,i.label,i.group].join(' ')).join(' '),d.stationReview?.map(s=>s.note).join(' '),d.review?.note,d.context,from&&'来自'+from].join(' '))}
  })
  return rows
}

export function searchTasks(rows:TaskRow[],query:string) {
  const needle=normalized(query)
  if(/^稿\d+$/.test(needle))return rows.filter(row=>normalized(row.title).startsWith(needle+'·'))
  return needle?rows.filter(row=>row.search.includes(needle)):rows
}

// Newest first. The open lanes name real parents, never adjacent rows.
// A second child joins the lane of its sibling. Filtering cannot create edges.
export function graphLayout(rows:TaskRow[]){
  const order=new Map(rows.map((row,i)=>[row.id,i]))
  const lanes:(string|undefined)[]=[]
  return rows.map((row,i)=>{
    const incoming=lanes.indexOf(row.id)
    const free=lanes.indexOf(undefined)
    const lane=incoming>=0?incoming:free>=0?free:lanes.length
    const passing=lanes.flatMap((id,j)=>id&&j!==lane?[j]:[])
    lanes[lane]=undefined
    let to:number|undefined
    if(row.parent&&(order.get(row.parent)??-1)>i){
      const existing=lanes.indexOf(row.parent)
      to=existing>=0?existing:lane
      lanes[to]=row.parent
    }
    return {row,lane,passing,incoming:incoming>=0,to}
  })
}
