import { useContext, useEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import { Check, CheckCircle2, ChevronLeft, ChevronRight, CircleAlert, MapPin, Scan, MessageSquarePlus, Scissors, X } from 'lucide-react'
import { useUi, notify } from '@lapin/app/store'
import { useCamera, useCameraWhile } from '@lapin/viewport/camera'
import { useSession } from '@lapin/engine/session'
import { useSectionBox } from '@lapin/viewport/sectionBox'
import { showAstra, showCodex, useCodexDock } from '../agentState'
import { canSectionSelection, toggleSelectionSection, sectionActive } from '../agentSelection'
import { SamplePicker } from './samplePick'
import { useCloudOverlay, visibleSources } from './cloudOverlay'
import { draftPlacements, sampleFrame } from './surveyPlacement'
import { markText, sampleAvailable, displayStation, placedStations, revisit, snapshot, useStation, vec, xyz, type Address } from './fieldView'
import { compareWith, usePair } from './revisionView'
import { overlapsFloor, useFloor } from './reviewFloors'
import { FloorChip } from './FloorNavigator'
import { draftNumber } from './taskHistory'
import { pendingFromParent } from './fieldLineage'
import { api } from './runtime'
import type { FieldMark, SampleFrame } from './types'

type Props=Address&{refresh:()=>Promise<void>}
type Editor={anchor:ReturnType<typeof snapshot>&{sample?:SampleFrame};text:string}
export const useCheckpoint=create<{draft?:string}>(()=>({}))
const useMark=create<{id?:string}>(()=>({}))
const showMark=(id?:string)=>useMark.setState({id})

export function visitMark(a:Address,m:FieldMark){
  if(!revisit(a,m))return false
  showMark(m.id)
  showAstra()
  return true
}

export function askAbout(note:string,scan=false){
  const path=useSession.getState().doc?.path
  if(!path)return
  useCodexDock.setState({question:{path,text:(scan?'请分析这个点云位置的现场意见，并给出核对方法。':'请结合当前选区分析这条现场意见，并给出核对方法。')+'\n'+note}})
  showCodex()
}

export function MarkList({a,propose,refresh,editable}:{a:Address;propose?:(m:FieldMark)=>void;refresh:Props['refresh'];editable:boolean}){
  const [pending,setPending]=useState(false)
  const parent=a.p.direct?.find(d=>d.id===a.draft.revision?.id)
  const available=editable?pendingFromParent(a.p,a.draft).length:0
  async function inherit(){
    setPending(true)
    try{
      await api('direct/mark',{project:a.p.id,id:a.draft.id,hash:a.draft.hash,inherit:parent?.marks?.map(m=>m.revision).join('/')})
      await refresh()
    }catch(e){notify((e as Error).message)}
    finally{setPending(false)}
  }
  const active=useMark(s=>s.id)
  const [closed,toggle]=useState(false)
  const all=a.draft.marks??[]
  if(!all.length&&!available)return null
  const open=all.filter(m=>!m.resolved)
  return <section className="field-list">
    <div><b>现场意见 · {open.length} 待处理</b>
      {all.length>open.length&&<button onClick={()=>toggle(!closed)}>{closed?'仅待处理':'含已处理'}</button>}</div>
    {!!available&&parent&&<button disabled={pending} onClick={()=>void inherit()}>从{draftNumber(a.p,parent.id)} 带入 {available} 条待处理意见</button>}
    {all.map((m,i)=>(!m.resolved||closed)&&<div key={m.id}>
      <button className="field-link" aria-current={active===m.id} title="回到现场" onClick={()=>{visitMark(a,m)}}>
        {m.resolved?<Check size={14}/>:m.sample?<Scan size={14}/>:<MapPin size={14}/>}<b>{i+1}</b><span className="ls-ell">{m.note}</span>{m.origin&&<small>{draftNumber(a.p,m.origin.draft)}</small>}</button>
      {propose&&!m.resolved&&<button onClick={()=>{if(revisit(a,m)){showMark(m.id);propose(m)}}}>带入修订</button>}
    </div>)}
  </section>
}

function Pin({point,n,active,open}:{point:FieldMark['point'];n:number;active:boolean;open:()=>void}){
  const layer=useRef<HTMLSpanElement>(null)
  useCameraWhile(true)
  const [ready,mounted]=useState(false)
  useEffect(()=>{mounted(true)},[])
  const screen=ready&&useCamera.getState().api?.screenOf?.(vec(point))
  const rect=layer.current?.getBoundingClientRect()
  return <span ref={layer} className="field-pin-layer">
    {screen&&rect&&<button className="field-pin" aria-label={'现场意见 '+n} aria-pressed={active}
      style={{left:screen.x-rect.left,top:screen.y-rect.top}} onClick={open}><span>{n||'+'}</span></button>}
  </span>
}

export function FieldReview(props:Props){
  const view=useUi(s=>s.view)
  const tab=useUi(s=>s.tab)
  const pair=usePair(s=>s.pair)
  if(view!=='3d'||tab!=='scanAgent')return null
  if(!pair)return <ReviewTools {...props}/>
  const marks=props.draft.marks??[]
  const index=marks.findIndex(m=>m.id===pair.mark)
  return index<0?null:<div className="field-overlay" data-overlay="field-review">
    <Pin point={marks[index].point} n={index+1} active open={()=>revisit(props,marks[index])}/>
  </div>
}
function ReviewTools(a:Props){
  const {p,draft,refresh}=a
  const station=useStation(a)
  const floor=useFloor(s=>s.slice)
  const stations=placedStations(a).filter(s=>overlapsFloor(s.bounds,floor?.box))
  const stationIndex=stations.findIndex(s=>s.item.id===station?.item.id)
  const source=station?.item.id
  const selected=useUi(s=>s.selected)
  const nodes=useSession(s=>s.nodes)
  const dirty=useSession(s=>s.doc?.dirty)
  const viewId=useUi(s=>s.view3dId)
  const apiReady=useCamera(s=>!!s.api)
  const cut=useSectionBox(s=>s.box)
  const pick=useContext(SamplePicker)
  const raw=useCloudOverlay(s=>s.rawDraft===draft.id)
  const layers=useCloudOverlay(s=>s.layers)
  const on=useCloudOverlay(s=>s.visibility?.project===p.id&&s.visibility.on&&s.preview?.project===p.id)
  const visible=on&&!raw?visibleSources(p,layers,draftPlacements(p,draft.id)):[]
  const canPick=!!pick&&visible.some(s=>sampleFrame(p,draft,s.id))
  const [placing,place]=useState<false|'model'|'cloud'>(false)
  const cloud=placing==='cloud'
  const shown=(m:Pick<FieldMark,'source'|'sample'>)=>m.sample?sampleAvailable(a,m)&&visible.some(s=>s.id===m.source):!m.source||!source||m.source===source
  const [editor,edit]=useState<Editor>()
  const [busy,setBusy]=useState(false)
  const [error,warn]=useState('')
  const activeId=useMark(s=>s.id)
  const marks=draft.marks??[]
  const active=marks.find(m=>m.id===activeId&&(!m.sample||shown(m))&&(!floor||m.point[2]>=floor.box.min[2]&&m.point[2]<=floor.box.max[2])&&
    (!m.source||m.source===source||!stations.some(s=>s.item.id===m.source&&s.bounds)))
  const origin=active?.origin&&p.direct?.find(d=>d.id===active.origin?.draft&&d.status==='ready'&&d.sourceHash===draft.sourceHash)
  const missing=active?.selection.filter(id=>!nodes.has(id)).length
  const unresolved=marks.filter(m=>!m.resolved)
  const next=unresolved[(unresolved.findIndex(m=>m===active)+1)%unresolved.length]
  const [changed,setChanged]=useState<boolean>()
  useEffect(()=>{
    const abort=new AbortController()
    setChanged(undefined)
    if(!dirty&&!draft.review)void api<{changed:boolean}>('direct/context',{project:p.id,id:draft.id},abort.signal)
      .then(result=>{if(!abort.signal.aborted)setChanged(result.changed)})
      .catch(e=>{if(!abort.signal.aborted)warn((e as Error).message)})
    return ()=>abort.abort()
  },[p.id,draft.id,dirty,draft.review?.time])
  const canEdit=!dirty&&!draft.review&&changed===false
  const localView=!viewId||viewId==='3d'
  const close=()=>{place(false);edit(undefined);showMark();warn('')}
  useEffect(()=>{
    if(!placing&&!editor&&!active)return
    function escape(e:KeyboardEvent){if(e.key==='Escape'&&!busy){e.preventDefault();e.stopPropagation();close()}}
    window.addEventListener('keydown',escape,true)
    return ()=>window.removeEventListener('keydown',escape,true)
  },[placing,editor,active,busy])
  const base={project:p.id,id:draft.id,hash:draft.hash}
  async function save(path:string,data:object){
    if(busy)return
    setBusy(true);warn('')
    try{
      await api('direct/'+path,{...base,...data})
      close()
      if(path==='mark')showAstra()
      await refresh()
      notify(path==='mark'?'现场意见已保存':'本站已核对')
    }catch(e){warn((e as Error).message)}
    finally{setBusy(false)}
  }
  function begin(){
    close()
    const box=selected.length&&useCamera.getState().api?.boxOf?.(selected)
    if(box){
      const {min,max}=box
      edit({anchor:snapshot([(min.x+max.x)/2,(min.y+max.y)/2,(min.z+max.z)/2],selected,source),text:''})
    }else place('model')
  }
  function jump(step:number){
    if(!station)return
    const next=stations[stationIndex+step]
    if(next&&displayStation(a,next.item.id,true))close()
  }
  const object=editor?.anchor.selection[0]??active?.selection[0]
  const anchor=editor?.anchor??active
  const scan=anchor?.sample&&visible.find(s=>s.id===anchor.source)
  const lost=!!editor?.anchor.sample&&!shown(editor.anchor)
  const title=object&&(nodes.get(object)?.name||nodes.get(object)?.type)
  return <div className="field-overlay" data-overlay="field-review" data-floor={floor?.id} data-no-i18n>
    {marks.map((m,i)=>(active===m||!m.resolved&&shown(m)&&
      (!cut||m.point[2]>=cut.min[2]&&m.point[2]<=cut.max[2]))&&<Pin key={m.id} point={m.point}
      n={i+1} active={m.id===activeId} open={()=>{if(!busy&&!editor)visitMark(a,m)}}/>)}
    {placing&&<button className="field-pick" aria-label={cloud?'点击点云标记':'点击模型标记'} onClick={e=>{
      if(cloud){
        const hit=canPick&&pick?.(e.clientX,e.clientY)
        if(!hit){warn('此处没有可见采样点，请靠近点云重选');return}
        const sample=sampleFrame(p,draft,hit.source)
        if(!sample||!visible.some(s=>s.id===hit.source)){warn('请在本稿有效的点云图层上选点');return}
        useUi.setState({selected:[],selection:null})
        warn('');place(false)
        edit({anchor:{...snapshot(hit.point,[],hit.source),sample},text:''})
        return
      }
      const hit=useCamera.getState().api?.probe?.(e.clientX,e.clientY,{skipAnnotations:true}).hit
      if(!hit){warn('请点在模型表面，Esc 取消');return}
      const ids=[hit.nodeId]
      useUi.setState({selected:ids,selection:hit.nodeId})
      warn('');place(false)
      edit({anchor:snapshot(xyz(vec(hit.point)),ids,source),text:''})
    }}/>}
    {editor&&!lost&&<Pin point={editor.anchor.point} n={0} active open={()=>{}}/>}
    <div className="field-float">
      {error&&<div className="field-error" role="alert">{error}<button aria-label="关闭提示" onClick={()=>warn('')}><X size={13}/></button></div>}
      {editor||active?<div className="field-card">
        <div><MapPin size={14}/><b className="ls-ell">{scan?'点云 · '+(scan.label||scan.file):title||'现场意见'}</b>
          <button disabled={busy} title="关闭" aria-label="关闭" onClick={close}><X size={15}/></button></div>
        {anchor?.sample&&<small>工程坐标 · {anchor.point.map(n=>n.toFixed(3)).join('，')} m</small>}
        {lost&&<small role="status">原扫描已隐藏或变化，请恢复图层后再保存。</small>}
        {editor?<><textarea autoFocus maxLength={500} aria-label="修改意见" placeholder="这里需要怎样修改？"
          value={editor.text} onChange={e=>edit({...editor,text:e.target.value})}/>
          <div><small>{editor.anchor.sample?'采样点':editor.anchor.selection.length+' 个构件'} · 含视角{editor.anchor.cut?'和剖切':''}</small>
            <button disabled={!canEdit||lost||busy||!editor.text.trim()} onClick={()=>void save('mark',{...editor.anchor,note:editor.text})}>保存意见</button></div></>:
          active&&<><p>{active.note}</p>
            {active.origin&&<div>
              {origin?<button className="field-main" disabled={dirty||changed} title={dirty||changed?'请先将编辑另存为待审稿':'在原位置比较两稿'} onClick={()=>{
                if(revisit(a,active))void compareWith(p,draft,origin.id,draft.id,active.id)
              }}>对照{draftNumber(p,origin.id)} → {draftNumber(p,draft.id)}</button>:<small>来源稿不可用</small>}
              <small>{active.resolved?'已处理':'待复查'}</small>
            </div>}
            {!!missing&&<small role="status">{missing} 个原构件未找到，保留原标记位置</small>}
            {!active.sample&&active.source&&source!==active.source&&<small>原站点不可用，未叠加点云</small>}
            {next&&next!==active&&<button onClick={()=>{if(revisit(a,next))showMark(next.id)}}>下一条待处理意见 <ChevronRight size={13}/></button>}
            <div>
            <button onClick={()=>{if(revisit(a,active))showAstra()}}>回到现场</button>
            <button title="将意见填入问答，确认后发送" onClick={()=>{if(revisit(a,active))askAbout(markText(active),!!active.sample)}}>问 AI</button>
            {canEdit&&<button disabled={busy} onClick={()=>void save('mark',{mark:active.id,revision:active.revision,resolved:!active.resolved})}>
              <CheckCircle2 size={14}/>{active.resolved?'重新打开':'标为已处理'}</button>}</div></>}
      </div>:<div className="field-tools">
        {placing?<><span>{cloud?'点击可见采样点':'点击构件表面'}</span><button onClick={close}>取消</button></>:<>
          <FloorChip/>
          {station&&<>
            <button aria-label="上一站" disabled={!stations[stationIndex-1]} onClick={()=>jump(-1)}><ChevronLeft size={15}/></button>
            <b>第 {station.number} 站</b>
            <button aria-label="下一站" disabled={!stations[stationIndex+1]} onClick={()=>jump(1)}><ChevronRight size={15}/></button>
            {canEdit&&<button disabled={busy} title={station.record?.note||'记录本站核对状态'} onClick={()=>void save('station-review',{
              source,state:station.record?.state==='checked'?'pending':'checked',revision:station.record?.revision??null,note:station.record?.note??''})}>
              {station.record?.state==='issue'?<CircleAlert size={14}/>:<Check size={14}/>}{station.record?.state==='checked'?'撤销核对':'核对完成'}</button>}
          </>}
          {!!selected.length&&canSectionSelection()&&<button onClick={toggleSelectionSection}><Scissors size={14}/>{sectionActive()?'退出剖切':'剖切'}</button>}
          {changed&&!dirty&&!draft.review&&<button className="field-main" onClick={()=>{
            showAstra()
            useCheckpoint.setState({draft:draft.id})
          }}><MessageSquarePlus size={15}/>另存为待审稿</button>}
          {canEdit&&<button className="field-main" disabled={busy||!apiReady||!localView||selected.length>100} onClick={begin}
            title={localView?'在当前选择或模型表面留下修改意见':'请打开默认三维视图'}><MessageSquarePlus size={15}/>{selected.length?'标记所选':'标记意见'}</button>}
          {canEdit&&canPick&&<button disabled={busy||!apiReady||!localView} onClick={()=>{close();place('cloud')}} title="在漏建位置选择扫描点"><Scan size={15}/>标记点云</button>}
          {!!marks.length&&<button title="查看现场意见" onClick={showAstra}><MapPin size={14}/>{marks.filter(m=>!m.resolved).length}</button>}
        </>}
      </div>}
    </div>
  </div>
}
