import { randomUUID } from 'node:crypto'
import type { DirectDraft, Project } from '../../ui/src/modules/scan/production/types.ts'
import { pendingFromParent } from '../../ui/src/modules/scan/production/fieldLineage.ts'

// Snapshot at delivery. Neither a later decision in another branch nor a
// stale client holding the parent's revision can close a child's observation.
export function carryPending(p:Project,d:DirectDraft){
  const marks=pendingFromParent(p,d).map(m=>({...structuredClone(m),id:randomUUID(),revision:randomUUID()}))
  if(marks.length)d.marks=[...d.marks??[],...marks]
  return marks
}
