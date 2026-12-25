import { states } from './runtime'
import type { DirectDraft, Project, Run, RunStatus } from './types'

export function draftKind(d:DirectDraft) {
  if(d.checkpoint)return '人工修订'
  if(d.recoveredFrom)return '本机恢复稿'
  if(d.imported)return '接入工程'
  return d.revision?'Astra 修订':'Astra 直建'
}

export function draftNumber(p:Project,id:string) {
  const drafts=p.direct??[],index=drafts.findIndex(d=>d.id===id)
  return index<0?'':'稿 '+(drafts.length-index)
}

function taskStatus(d:DirectDraft):RunStatus {
  if(d.review)return d.review.decision==='accepted'?'merged':'rejected'
  if(d.status==='ready')return 'review'
  if(d.status==='failed'||d.status==='cancelled')return d.status
  return 'running'
}

export type TaskRow={
  direct:boolean; id:string; time:number; title:string; description:string
  status:RunStatus; label:string; search:string; source?:string
}

const normalized=(text:string)=>text.toLowerCase().replace(/\s+/g,'')

// Number by original project order. Search, filtering and interleaving workflow
// runs must not change the draft references used by the native editor.
export function taskHistory(project:Project|undefined,runs:Run[]):TaskRow[] {
  if(!project)return []
  const direct=project.direct??[]
  const numbers=new Map(direct.map((d,i)=>[d.id,'稿 '+(direct.length-i)]))
  const rows:TaskRow[]=direct.map(d=>{
    const from=d.revision&&numbers.get(d.revision.id)
    const status=taskStatus(d)
    const title=numbers.get(d.id)+' · '+draftKind(d)
    const label=d.review?.version?'已合入 v'+d.review.version:d.status==='failed'?'未交付':states[status][0]
    const description=d.imported&&d.elements?'本机工程 · '+d.elements+' 个对象':d.goal
    return {direct:true,id:d.id,time:d.started,title,description,status,label,source:from,
      search:normalized([title,d.goal,description,label,d.review?.note,d.context,from&&'来自'+from].join(' '))}
  })
  for(const r of runs){
    if(r.project!==project.id)continue
    const label=states[r.status][0]
    const description=r.parent?'工作流修订':'建模工作流'
    rows.push({direct:false,id:r.id,time:r.created,title:r.title,description,status:r.status,label,
      search:normalized([r.title,description,r.prompt,label,r.decision].join(' '))})
  }
  return rows.sort((a,b)=>b.time-a.time)
}

export function searchTasks(rows:TaskRow[],query:string) {
  const needle=normalized(query)
  if(/^稿\d+$/.test(needle))return rows.filter(row=>row.direct&&normalized(row.title).startsWith(needle+'·'))
  return needle?rows.filter(row=>row.search.includes(needle)):rows
}
