import { useEffect, useRef, useState } from 'react'
import { Maximize2, X } from 'lucide-react'
import { arcOf } from '@lapin/viewport/arc'
import { useSession } from '@lapin/engine/session'
import { useUi } from '@lapin/app/store'
import { planeLabel, planes, type SectionEvidence, type Slice } from './sectionEvidence'
import { sectionReader } from './sectionSource'
import type { Context } from './codexSession'

function Image({item}:{item:SectionEvidence}){
  const dialog=useRef<HTMLDialogElement>(null)
  const {summary:s,image}=item
  const label=planeLabel[s.plane]+' 剖面 · '+s.normal+' = '+s.centerM+' m'
  return <>
    <button type="button" className="ls-section-image" title="放大剖面" onClick={()=>dialog.current?.showModal()}>
      <img src={image} alt={label}/><Maximize2 size={14}/>
    </button>
    <dialog ref={dialog} className="ls-section-zoom">
      <div className="ls-line"><b>{label}</b>
        <button type="button" className="ls-icon ls-push" onClick={()=>dialog.current?.close()} aria-label="关闭剖面"><X size={16}/></button>
      </div>
      <img src={image} alt={label}/>
      <small>{s.source} · {s.samples.toLocaleString()} 点 · 切片厚度 {s.thicknessMm} mm</small>
    </dialog>
  </>
}
export function SectionCard({item}:{item:SectionEvidence}){
  const s=item.summary,d=s.deviation
  return <div className="ls-section-card">
    <div className="ls-line"><b>{planeLabel[s.plane]} 剖面</b><span>{s.samples.toLocaleString()} 点</span>
      <small className="ls-push">{item.sent?'随本轮发送':'图像仅本机'}</small></div>
    <Image item={item}/>
    <div className="ls-section-legend"><span>采样点</span><span>模型切线</span><small className="ls-push">{s.source}</small></div>
    <small>{s.normal} = {s.centerM} m · 厚度 {s.thicknessMm} mm</small>
    {s.frame&&<small>L 沿墙长，N 沿厚度，原点为模型包围盒中心投影。</small>}
    {s.wallSupport&&<>
      <b>墙面附近有点的高度段</b>
      {s.wallSupport.faces.map((f,i)=><div className="ls-line" key={i}>
        <small>{i?'右':'左'}侧</small>
        <div className="ls-flex ls-section-bands">{f.points.map((points,j)=>
          <span key={j} title={'从下往上第 '+(j+1)+' 段 · '+points+' 点'} data-hit={points>=s.wallSupport!.minPointsPerBand}/>)}</div>
        <small>{f.supportedBands}/8</small>
      </div>)}
      <small>从低到高 · 两侧同时有点 {s.wallSupport.pairedBands}/8 段</small>
      <small>中部 80% 墙高 · 距截线 ≤ {s.wallSupport.radiusMm} mm · 每段至少 {s.wallSupport.minPointsPerBand} 点。仅作取证参考。</small>
    </>}
    {d&&<div className="ls-line"><b>样本 P95 {d.absP95Mm.toFixed(1)} mm</b>
      <small>容差内 {(d.within/s.samples*100).toFixed(1)}%</small></div>}
    {s.samples<30&&<small className="ls-warning">测点稀少，可换方向或增加厚度。空白区域不能据此判为洞口。</small>}
  </div>
}
export function LocalSection({ctx,discuss}:{ctx:Context;discuss:(slice:Slice)=>void}){
  const id=useUi(s=>s.selection)
  const wall=useSession(s=>{
    const node=id?s.nodes.get(id):undefined
    return node?.type==='IfcWall'&&arcOf(node.props)?.rise===0
  })
  const isWall=ctx.page?ctx.run?.elements.some(e=>e.key===ctx.selected&&e.kind==='wall'):wall
  const [slice,setSlice]=useState<Slice>({plane:'XY',positionPct:50,thicknessMm:150})
  const [item,setItem]=useState<SectionEvidence>()
  const [error,setError]=useState('')
  const reader=useRef<ReturnType<typeof sectionReader>>()
  const latest=useRef(ctx)
  latest.current=ctx
  useEffect(()=>{
    const cancel=new AbortController()
    reader.current=sectionReader(latest.current,cancel.signal)
    return ()=>cancel.abort()
  },[])
  useEffect(()=>{
    let active=true
    setError('');setItem(undefined)
    const timer=setTimeout(()=>{
      void reader.current!(slice).then(value=>{if(active)setItem(value)}).catch(e=>{if(active)setError(e.message)})
    },120)
    return ()=>{active=false;clearTimeout(timer)}
  },[slice])
  return <div className="ls-section-editor">
    <div className="ls-line">
      {(Object.keys(planes) as Slice['plane'][]).filter(p=>isWall||p.length===2).map(plane=><button className="ls-btn" aria-pressed={slice.plane===plane} key={plane}
        onClick={()=>setSlice({...slice,plane,thicknessMm:plane==='WALL'?Math.max(500,slice.thicknessMm):slice.plane==='WALL'?150:slice.thicknessMm})}>{planeLabel[plane]}</button>)}
      <select className="ls-push" aria-label="切片厚度" value={slice.thicknessMm}
        onChange={e=>setSlice({...slice,thicknessMm:Number(e.target.value)})}>
        {[20,50,100,150,250,500,1000].map(mm=><option key={mm} value={mm}>{mm} mm</option>)}
      </select>
    </div>
    <label className="ls-line">位置<input type="range" className="ls-flex" min="0" max="100" value={slice.positionPct}
      onChange={e=>setSlice({...slice,positionPct:Number(e.target.value)})}/>{slice.positionPct}%</label>
    {item?<><SectionCard item={item}/>{ctx.model&&<button className="ls-btn" onClick={()=>discuss(slice)}>将剖面参数填入指令</button>}</>:<small role="status">{error||'正在本机提取点云剖面…'}</small>}
  </div>
}
