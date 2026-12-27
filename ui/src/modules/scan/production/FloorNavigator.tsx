import { useMemo } from 'react'
import { ChevronUp, ChevronDown, Crosshair, Layers, Scissors, X } from 'lucide-react'
import { emptyPane, useUi } from '@lapin/app/store'
import { activeStorey, useSession } from '@lapin/engine/session'
import { useCamera } from '@lapin/viewport/camera'
import { frameFloor, inspectFloor, leaveFloor, levels, useFloor } from './reviewFloors'
import { usePair } from './revisionView'

export function FloorNavigator(){
  const nodes=useSession(s=>s.nodes)
  const relations=useSession(s=>s.relations)
  const list=useMemo(levels,[nodes,relations])
  const slice=useFloor(s=>s.slice)
  const active=useUi(s=>s.storeyId)
  const is3d=useUi(s=>s.view==='3d'&&(!s.view3dId||s.view3dId==='3d'))
  const ready=useCamera(s=>!!s.api)
  const pair=usePair(s=>s.pair)
  if(!list.length)return null
  if(!is3d)return <button onClick={()=>useUi.setState(emptyPane('3d'))}><Layers size={14}/>返回三维查看楼层</button>
  const current=slice?.id??active??activeStorey()?.id
  const index=list.findIndex(l=>l.id===current)
  const step=(i:number)=>{if(list[i])inspectFloor(list[i].id)}
  return <div className="field-levels" role="group" aria-label="三维楼层浏览">
    <Layers size={15}/>
    <select aria-label="单独查看楼层" disabled={!ready||!!pair} value={slice?.id??''}
      onChange={e=>e.target.value?inspectFloor(e.target.value,true):leaveFloor()}>
      <option value="">整栋</option>
      {list.slice().reverse().map(l=><option key={l.id} value={l.id}>{l.name} · {l.z.toFixed(2)} m</option>)}
    </select>
    <button title="下一层" aria-label="下一层" disabled={!ready||!!pair||index<=0} onClick={()=>step(index-1)}><ChevronDown size={15}/></button>
    <button title="上一层" aria-label="上一层" disabled={!ready||!!pair||index>=list.length-1} onClick={()=>step(index+1)}><ChevronUp size={15}/></button>
    {slice&&<>
      <button title="本层水平剖切 · 1.20 m" aria-label="本层水平剖切" aria-pressed={slice.planCut}
        onClick={()=>inspectFloor(slice.id,false,!slice.planCut)}><Scissors size={14}/></button>
      <button title="定位本层" aria-label="定位本层" onClick={frameFloor}><Crosshair size={14}/></button>
      <button title="恢复整栋" aria-label="恢复整栋" onClick={()=>leaveFloor()}><X size={15}/></button>
    </>}
  </div>
}

export function FloorChip(){
  const slice=useFloor(s=>s.slice)
  const name=useSession(s=>slice&&s.nodes.get(slice.id)?.name)
  if(!slice||!name)return null
  return <button className="field-main" aria-label="退出单层查看" title="恢复原视角和剖切" onClick={()=>leaveFloor()}>
    <Layers size={14}/>{name}<X size={13}/>
  </button>
}
