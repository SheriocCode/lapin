import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChartNoAxesColumn } from 'lucide-react'
import { useUi } from '@lapin/app/store'
import { useSession } from '@lapin/engine/session'
import { placePopover } from '@lapin/shell/framePickerState'
import { usePair } from './revisionView'
import { useCloudOverlay, type Preview } from './cloudOverlay'
import { measureCloud } from './measureCloud'
import { palette, targetFaces, type DistanceSummary } from './surfaceDistance'

type Props={cloud:Preview['cloud'];total:number;stations:number;temporary:boolean}
const number=(n:number)=>n.toLocaleString('zh-CN')
const pct=(n:number,total:number)=>(100*n/total).toFixed(1)+'%'
const fraction=(s:DistanceSummary)=>pct(s.bins[0]+s.bins[1],s.count)

export function CloudFit({cloud,total,stations,temporary}:Props) {
  const [open,setOpen]=useState(false)
  const [local,setLocal]=useState(false)
  const [threshold,setThreshold]=useState('30')
  const limit=Number(threshold)
  const [done,setDone]=useState<number>()
  const [result,setResult]=useState<{summary:DistanceSummary;target:string}>()
  const [error,setError]=useState('')
  const anchor=useRef<HTMLButtonElement>(null)
  const panel=useRef<HTMLDivElement>(null)
  const task=useRef<AbortController | null>(null)
  const render=useSession(s=>s.render)
  const compare=usePair(s=>!!s.pair)
  const selected=useUi(s=>s.selected).filter(id=>!id.includes('#'))
  const selection=local?selected.join(','):''
  const issues=useCloudOverlay(s=>s.issues?.size??0)
  const busy=done!==undefined
  const clear=()=>{
    task.current?.abort()
    task.current=null
    useCloudOverlay.setState({fit:undefined})
    setDone(undefined)
    setResult(undefined)
    setError('')
  }
  useLayoutEffect(()=>{
    clear()
    return ()=>{
      task.current?.abort()
      if(useCloudOverlay.getState().fit?.cloud===cloud)useCloudOverlay.setState({fit:undefined})
    }
  },[render,cloud,selection,issues,compare,local])
  useLayoutEffect(()=>{
    const el=panel.current, button=anchor.current
    if(!open||!el||!button)return
    const place=()=>{
      const at=placePopover(button.getBoundingClientRect(),{w:el.offsetWidth,h:el.offsetHeight},{w:innerWidth,h:innerHeight})
      el.style.left=at.left+'px'
      el.style.top=at.top+'px'
    }
    const outside=(e:PointerEvent)=>{
      if(!el.contains(e.target as Node)&&!button.contains(e.target as Node))setOpen(false)
    }
    const key=(e:KeyboardEvent)=>{
      if(e.key==='Escape'){e.stopPropagation();setOpen(false);button.focus()}
    }
    const observer=new ResizeObserver(place)
    observer.observe(el)
    place()
    window.addEventListener('pointerdown',outside,true)
    window.addEventListener('keydown',key,true)
    window.addEventListener('resize',place)
    return ()=>{
      observer.disconnect()
      window.removeEventListener('pointerdown',outside,true)
      window.removeEventListener('keydown',key,true)
      window.removeEventListener('resize',place)
    }
  },[open])

  const run=async()=>{
    clear()
    const controller=new AbortController()
    task.current=controller
    const {signal}=controller
    try{
      const {meshes,nodes}=useSession.getState()
      const {parts,count}=targetFaces(render,meshes,local?selected:undefined)
      const target=local&&selected.length===1?nodes.get(selected[0])?.name||selected[0]:
        (local?'所选':'整模')+' · '+number(count)+' 个实体'
      setDone(0)
      const {summary,colors}=await measureCloud(cloud,parts,total,limit,signal,setDone)
      if(signal.aborted||useSession.getState().render!==render)return
      setResult({summary,target})
      useCloudOverlay.setState({fit:colors})
    }catch(e){
      if(!signal.aborted)setError(e instanceof Error?e.message:'计算失败。')
    }finally{
      if(!signal.aborted){setDone(undefined);task.current=null}
    }
  }
  const reason=compare?'请退出版本对照后再计算。':issues?'请先修复异常索引，或隐藏异常点云。':
    !render.size?'当前模型没有实体。':local&&!selected.length?'请在三维中选择构件。':
    !Number.isFinite(limit)||limit<=0?'请输入大于零的阈值。':''
  const summary=result?.summary
  return <>
    <button ref={anchor} aria-label="点云贴合度" title="点云到模型表面的距离（C2M）"
      aria-expanded={open} aria-pressed={!!summary} onClick={()=>setOpen(!open)}>
      <ChartNoAxesColumn size={14}/>{summary?'≤ '+limit+' mm · '+fraction(summary):busy?'计算中 '+pct(done,total):'贴合度'}
    </button>
    {open&&createPortal(<div ref={panel} className="astra-cloud-options cloud-fit" data-no-i18n role="dialog" aria-label="点云贴合度">
      <strong>点到表面的距离 · C2M</strong>
      <span>{stations} 份已显示点云 · {number(total)} 点{temporary?' · 临时配准':''}</span>
      <label>对照目标<select value={local?'selected':'all'} onChange={e=>setLocal(e.target.value==='selected')} disabled={busy}>
        <option value="all">整个模型</option><option value="selected">所选构件（{selected.length}）</option>
      </select></label>
      <label>距离阈值（mm）<input type="number" min="0" step="any" value={threshold} disabled={busy}
        onChange={e=>{clear();setThreshold(e.target.value)}}/></label>
      <small>统计各站全部索引点到最近实体表面的无符号距离。缩放、剖切和模型显隐不改变统计范围。</small>
      {reason&&<small>{reason}</small>}
      {error&&<div role="alert">{error}</div>}
      {busy&&<><progress value={done} max={total}/><span>{done?number(done)+' / '+number(total)+' 点':'正在构建表面索引…'}</span></>}
      {summary&&<section aria-label="距离统计">
        <small>{result.target}</small>
        <div className="fit-head"><b>{fraction(summary)}</b> 在 {limit} mm 内</div>
        <div className="fit-stats">{[["中位数",summary.median],["P95",summary.p95],["平均值",summary.mean]].map(([label,value])=>
          <div key={label}><small>{label}</small><div>{Number(value).toFixed(1)}</div></div>)}</div>
        <small>距离分布（mm）</small>
        {summary.bins.map((n,i)=>{
          const color='#'+palette[i].toString(16).padStart(6,'0')
          const stops=[limit/2,limit,2*limit,5*limit]
          const label=i===0?'≤ '+stops[0]:i===4?'> '+stops[3]:stops[i-1]+' – '+stops[i]
          return <div className="fit-band" key={i} title={number(n)+' 点'}>
            <i style={{background:color}}/>{label}<div><div style={{width:pct(n,total),background:color}}/></div>{pct(n,total)}
          </div>
        })}
        <small>家具、杂物和目标以外的点也会计入。此比例仅表示点距分布，不能判断模型是否完整。</small>
      </section>}
      {busy||summary?<button className="ls-btn" onClick={clear}>{busy?'取消计算':'清除结果并恢复着色'}</button>:
        <button className="ls-btn" disabled={!!reason} onClick={run}>计算距离并着色</button>}
    </div>,document.body)}
  </>
}
