import { useMemo } from 'react'
import { useSession } from '@lapin/engine/session'
import { currentDirectCopy } from '../workCopy'
import { levels } from './reviewFloors'
import { assignStations } from './stationFloors'
import type { Project } from './types'

export function useStationFloors(project:Project){
  const path=useSession(s=>s.doc?.path)
  const nodes=useSession(s=>s.nodes)
  const copy=path?currentDirectCopy(path):undefined
  const draft=copy?.project===project.id?project.direct?.find(d=>d.id===copy.id&&d.status==='ready'):undefined
  const floors=useMemo(()=>draft?levels():[],[draft?.id,nodes])
  return useMemo(()=>({draft,floors,...assignStations(project,draft,floors)}),[project,draft,floors])
}
