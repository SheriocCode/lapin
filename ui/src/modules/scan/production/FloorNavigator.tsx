import { Layers, X } from 'lucide-react'
import { useSession } from '@lapin/engine/session'
import { leaveFloor, useFloor } from './reviewFloors'

export function FloorChip(){
  const slice=useFloor(s=>s.slice)
  const name=useSession(s=>slice&&s.nodes.get(slice.id)?.name)
  if(!slice||!name)return null
  return <button className="field-main" aria-label="退出单层查看" title="恢复原视角和剖切" onClick={()=>leaveFloor()}>
    <Layers size={14}/>{name}<X size={13}/>
  </button>
}
