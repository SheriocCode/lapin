import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Camera, Check, ImagePlus, MapPin, Pencil, X } from 'lucide-react'
import { notify, useUi } from '@lapin/app/store'
import { useSession } from '@lapin/engine/session'
import { useCamera, useCameraWhile } from '@lapin/viewport/camera'
import { useWalk } from '@lapin/viewport/walk'
import { useSectionBox } from '@lapin/viewport/sectionBox'
import { restoreCamera } from '@lapin/viewport/viewState3d'
import { Pin } from './FieldReview'
import { snapshot, vec, xyz } from './fieldView'
import { showAstra } from '../agentState'
import './fieldReview.css'
import { SamplePicker } from './samplePick'
import type { AstraPlace } from './types'

export function placeRequest(text:string,items?:AstraPlace[]){
  return text.trim()||(items?.some(p=>p.note?.trim())?'请按各条引用的备注处理。':'')
}

function place(kind:AstraPlace['kind'],label:string,point:AstraPlace['point'],ids:string[],source?:string):AstraPlace{
  const {position,aspect}=useCamera.getState()
  return {kind,label,eye:xyz(position),aspect,...snapshot(point,[...ids],source)}
}

function returnTo(p:AstraPlace){
  const {api}=useCamera.getState()
  if(!api||useUi.getState().view!=='3d'){notify('请在三维视图中查看标记。');return}
  const {cut,view:v}=p
  useSectionBox.setState({box:cut?{min:cut.min,max:cut.max,rot:cut.rot}:null,hidden:!!cut?.hidden})
  const walk=useWalk.getState().start
  if(walk){
    useWalk.setState({start:{owner:walk.owner,name:'',eye:vec(p.eye),yaw:v.azimuth,pitch:v.pitch,flyFov:v.fov*180/Math.PI},fly:true})
  }else restoreCamera(api,{...v,pose:{...v,target:vec(v.target)}})
  if(p.selection.length){
    const selected=p.selection.filter(id=>useSession.getState().nodes.has(id))
    useUi.setState({selected,selection:selected.at(-1)??null})
    if(selected.length!==p.selection.length)notify('部分构件已移除，已返回标记时的视角。')
  }
}

export function useAstraPlaces(project?:string,path?:string|null){
  const [items,set]=useState<AstraPlace[]>([])
  const [placing,pick]=useState(false)
  const [editing,edit]=useState<number|null>(null)
  const on3d=useUi(s=>s.view==='3d')
  useEffect(()=>{set([]);pick(false);edit(null)},[project,path])
  useEffect(()=>{if(!on3d){pick(false);edit(null)}},[on3d])
  const picking=useRef(false)
  picking.current=placing
  useLayoutEffect(()=>{
    function cancel(e:KeyboardEvent){
      if(picking.current&&e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();pick(false)}
    }
    window.addEventListener('keydown',cancel,true)
    return ()=>window.removeEventListener('keydown',cancel,true)
  },[])
  function add(p:AstraPlace){
    edit(items.length)
    set(prev=>[...prev,p])
    pick(false)
    showAstra()
  }
  return {items,placing,pick,add,available:on3d,editing,edit,
    annotate:(index:number,note:string)=>set(prev=>prev.map((p,i)=>i===index?{...p,note}:p)),restore:(old:AstraPlace[])=>set(prev=>prev.length?prev:old),
    remove:(index:number)=>{edit(null);set(prev=>prev.filter((_,i)=>i!==index))},
    clear:()=>{set([]);pick(false);edit(null)}}
}
type Places=ReturnType<typeof useAstraPlaces>
function PlaceActions({places,disabled}:{places:Places;disabled:boolean}){
  const selected=useUi(s=>s.selected)
  if(!places.available)return null
  function mark(){
    const box=useCamera.getState().api?.boxOf?.(selected)
    if(!box){notify('无法定位所选构件，请在三维视图中重新选择。');return}
    const {min,max}=box
    const node=useSession.getState().nodes.get(selected[0])
    const name=(node?.name||node?.type||selected[0])+(selected.length>1?' 等 '+selected.length+' 项':'')
    const {start,selectionHit}=useWalk.getState()
    const point:AstraPlace['point']=selectionHit&&selectionHit.start===start&&selectionHit.selection===selected
      ?xyz(selectionHit.point):[(min.x+max.x)/2,(min.y+max.y)/2,(min.z+max.z)/2]
    places.add(place('selection',name,point,selected))
  }
  function view(withImage=false){
    const camera=useCamera.getState()
    if(!camera.api){notify('三维视图尚未就绪。');return}
    const p=place('camera','三维视角',xyz(camera.target),[])
    if(withImage){
      if(places.items.filter(item=>item.image).length>=3){notify('每条消息最多附 3 张视口图。');return}
      const image=camera.api.snapshot(1152,1152)
      if(!image?.startsWith('data:image/png;base64,')||image.length>7500000){notify('无法截取视口，请调整视图后重试。');return}
      p.image=image
    }
    places.add(p)
  }
  return <>
    {!!selected.length&&<button type="button" disabled={disabled} onClick={mark} title="将所选构件固定到 Astra 消息"><MapPin size={14}/>标记所选</button>}
    <button type="button" disabled={disabled} onClick={()=>places.pick(true)} title="点选模型表面或点云，将位置加入 Astra"><MapPin size={14}/>标记位置</button>
    <button type="button" disabled={disabled} title="只记录相机位置、方向和剖切范围，不发送截图" onClick={()=>view()}><Camera size={14}/>引用视角</button>
    <button type="button" disabled={disabled} title="引用视角并截取当前三维画面，含可见点云。发送时随本条消息附给 Astra" onClick={()=>view(true)}><ImagePlus size={14}/>附视口图</button>
  </>
}

export function PlaceList({items,active,remove,edit}:{items?:AstraPlace[];edit?:(i:number)=>void;active:boolean;remove?:(i:number)=>void}){
  if(!items?.length)return null
  return <div className="ap-places">{items.map((p,i)=><div key={i} className={p.image||p.note?.trim()?'has-note':''}>
    <button type="button" disabled={!active} onClick={()=>returnTo(p)}
      title={(active?'返回标记视角 · ':'')+p.point.map(x=>x.toFixed(3)).join(', ')+' m'}>
      {p.kind==='camera'?<Camera size={13}/>:<MapPin size={13}/>}<b>{i+1}</b>
      <span className="ls-ell">{p.image?'三维视角 · 含附图':p.label}</span>
    </button>
    {edit&&<button type="button" aria-label={'编辑备注 '+(i+1)} title="编辑备注" onClick={()=>edit(i)}><Pencil size={12}/></button>}
    {remove&&<button type="button" aria-label={'移除引用 '+(i+1)} onClick={()=>remove(i)}><X size={13}/></button>}
    {p.image&&<img className="ap-viewport-image" alt={'视口附图 '+(i+1)} src={p.image}/>}
    {p.note?.trim()&&<span className="ap-place-note">{p.note}</span>}
  </div>)}</div>
}

// Notes belong to the draft reference. Typing never sends a request or edits the model.
function PlaceNote({places,index}:{places:Places;index:number}){
  const p=places.items[index]
  const input=useRef<HTMLTextAreaElement>(null)
  const [container,mount]=useState<HTMLDivElement|null>(null)
  useCameraWhile(true)
  const close=()=>places.edit(null)
  useLayoutEffect(()=>{
    const el=input.current
    el?.focus({preventScroll:true})
    if(el)el.setSelectionRange(el.value.length,el.value.length)
  },[index])
  const screen=p.kind!=='camera'&&useCamera.getState().api?.screenOf?.(vec(p.point))
  const host=container?.parentElement?.getBoundingClientRect()
  let left='50%',top='72px'
  if(screen&&host){
    const x=screen.x-host.left,y=screen.y-host.top
    const w=Math.min(306,host.width-16)
    const px=x+22+w<=host.width-8?x+22:x-22-w
    left=Math.max(8,Math.min(px,host.width-w-8))+w/2+'px'
    top=Math.max(68,Math.min(y-38,host.height-90))+'px'
  }
  return <div ref={mount} className="ap-note-editor" style={{left,top}}
    onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))close()}}>
    <b>{index+1}</b>
    <textarea ref={input} aria-label={'标记备注 '+(index+1)} value={p.note??''} rows={1}
      placeholder="添加备注…" title={p.label+' · Enter 完成，Shift+Enter 换行'}
      onChange={e=>places.annotate(index,e.target.value)}
      onKeyDown={e=>{
        e.stopPropagation()
        if(e.nativeEvent.isComposing)return
        if(e.key==='Escape'||(e.key==='Enter'&&!e.shiftKey)){e.preventDefault();close()}
      }}/>
    <button type="button" aria-label="完成备注" title="完成备注" onClick={close}><Check size={16}/></button>
  </div>
}

export function PlaceOverlay({places,disabled}:{places:Places;disabled:boolean}){
  const sample=useContext(SamplePicker)
  if(!places.available)return null
  return <div className="field-overlay" data-overlay="astra-places" data-no-i18n>
    {places.items.map((p,i)=>p.kind!=='camera'&&<Pin key={i} label="Astra 标记" point={p.point} n={i+1} active open={()=>{if(!disabled)places.edit(i)}}/>)}
    {!disabled&&!places.placing&&places.editing!=null&&places.items[places.editing]&&
      <PlaceNote key={places.editing} places={places} index={places.editing}/>}
    {!places.placing&&<div className="field-float"><div className="field-tools" aria-label="添加到 Astra"><PlaceActions places={places} disabled={disabled}/></div></div>}
    {places.placing&&<>
      <button type="button" className="field-pick" aria-label="点击要标记的位置" onClick={e=>{
        const hit=useCamera.getState().api?.probe?.(e.clientX,e.clientY,{skipAnnotations:true}).hit
        if(hit){
          const n=useSession.getState().nodes.get(hit.nodeId)
          places.add(place('surface',n?.name||n?.type||'构件表面',xyz(vec(hit.point)),[hit.nodeId]))
          return
        }
        const pt=sample?.(e.clientX,e.clientY)
        if(pt)places.add(place('cloud','点云位置',pt.point,[],pt.source))
        else notify('请点击模型表面或可见点云，按 Esc 取消。')
      }}/>
      <div className="field-float"><div className="field-tools">点击构件表面或点云
        <button onClick={()=>places.pick(false)}>取消</button></div></div>
    </>}
  </div>
}
