import { useEffect, useState, type PointerEvent } from 'react'
import { useCloudOverlay } from './cloudOverlay'

function cancel() { useCloudOverlay.setState({focus:undefined}) }

export function DetailBox() {
  const focus=useCloudOverlay(s=>s.focus)
  const [drag,setDrag]=useState<{id:number;x:number;y:number;toX:number;toY:number}>()
  useEffect(()=>{
    if(!focus)return
    const escape=(e:KeyboardEvent)=>{
      if(e.key!=='Escape'||(e.target instanceof HTMLElement&&e.target.closest('input,textarea,[contenteditable=true]')))return
      e.stopPropagation()
      cancel()
    }
    window.addEventListener('keydown',escape,true)
    return ()=>{window.removeEventListener('keydown',escape,true);setDrag(undefined)}
  },[focus])
  if(!focus)return null
  const box=focus!=='draw'?focus:drag&&rectangle(drag.x,drag.y,drag.toX,drag.toY)
  function point(e:PointerEvent<HTMLDivElement>){
    const r=e.currentTarget.getBoundingClientRect()
    const unit=(x:number)=>Math.max(0,Math.min(1,x))
    return {toX:unit((e.clientX-r.left)/r.width),toY:unit((e.clientY-r.top)/r.height)}
  }
  return <div className="survey-detail-box" data-overlay="cloud-detail">
    {focus==='draw'&&<div className="survey-detail-draw" onPointerDown={e=>{
      if(e.button!==0||!e.isPrimary)return
      e.stopPropagation()
      e.currentTarget.setPointerCapture(e.pointerId)
      const end=point(e)
      setDrag({id:e.pointerId,x:end.toX,y:end.toY,...end})
    }} onPointerMove={e=>{
      if(drag?.id===e.pointerId)setDrag({...drag,...point(e)})
    }} onPointerCancel={()=>setDrag(undefined)} onPointerUp={e=>{
      if(!drag||drag.id!==e.pointerId)return
      e.stopPropagation()
      const {toX,toY}=point(e)
      const r=rectangle(drag.x,drag.y,toX,toY)
      setDrag(undefined)
      if(r.width*e.currentTarget.clientWidth>=10&&r.height*e.currentTarget.clientHeight>=10)
        useCloudOverlay.setState({focus:r})
    }}/>}
    {box&&<div className="survey-detail-outline" style={{left:box.left*100+'%',top:box.top*100+'%',width:box.width*100+'%',height:box.height*100+'%'}}/>}
    <button className="survey-detail-end" onClick={cancel}>
      {focus==='draw'?'拖框选择细节 · 取消':'仅加载与框相交的分块 · 退出细化'} ×
    </button>
  </div>
}
function rectangle(x:number,y:number,endX:number,endY:number){
  return {left:Math.min(x,endX),top:Math.min(y,endY),width:Math.abs(x-endX),height:Math.abs(y-endY)}
}
