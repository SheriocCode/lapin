import type { DirectDraft, FieldMark, Project } from './types'

// Only follow the declared revision edge. An adjacent delivery in the list
// can be an independent import, a sibling or use a different point cloud.
export function pendingFromParent(p:Project,d:DirectDraft){
  const parent=p.direct?.find(row=>row.id===d.revision?.id)
  if(!parent||parent.id===d.id||parent.status!=='ready'||!parent.hash||!d.sourceHash||
    parent.sourceHash!==d.sourceHash||d.checkpoint&&parent.hash!==d.revision?.hash)return []
  const existing=new Set(d.marks?.map(key))
  return (parent.marks??[]).filter(m=>!m.resolved&&!existing.has(key(m))).map(m=>({
    ...m,origin:m.origin??{draft:parent.id,mark:m.id}
  }))
}

function key(m:FieldMark){return m.origin?.mark??m.id}

export function issueCount(d:DirectDraft){
  return (d.marks?.filter(m=>!m.resolved).length??0)+(d.stationReview?.filter(s=>s.state==='issue').length??0)
}

export function pendingDrafts(p:Project){
  const drafts=(p.direct??[]).filter(d=>d.status==='ready')
  const parents=new Set(drafts.map(d=>d.revision?.id))
  return drafts.filter(d=>!d.review&&!parents.has(d.id))
}

export function projectSummary(p:Project){
  const pending=pendingDrafts(p)
  const issues=pending.reduce((n,d)=>n+issueCount(d),0)
  return {pending:pending.length,issues,latest:p.direct?.find(d=>d.status==='ready')}
}
