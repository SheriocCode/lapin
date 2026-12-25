import type { Run } from './types'

// A repeated check can produce a new task without changing a byte of geometry.
// Only borrow display evidence. Never carry edit permissions or proposals forward.
export function withSlabHistory(run:Run|undefined, runs:Run[]) {
  if(!run?.draftHash||run.slabRevision?.length||!run.audit?.verified)return run
  const visited=new Set<string>()
  let cursor=run
  while(cursor.parent&&cursor.inherited?.hash===run.draftHash&&!visited.has(cursor.id)){
    visited.add(cursor.id)
    const parent=runs.find(r=>r.id===cursor.parent&&r.project===run.project)
    if(!parent||parent.draftHash!==run.draftHash)break
    if(parent.slabRevision?.length){
      const slabRevision=parent.slabRevision.filter(t=>t.status==='ready'&&run.changes[t.key]?.regularize&&
        run.elements.some(e=>e.key===t.key&&e.kind==='slab'&&e.p95===t.p95After&&e.coverage===t.coverageAfter))
      if(slabRevision.length)return {...run,slabRevision}
      break
    }
    cursor=parent
  }
  return run
}
