import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useStore } from 'zustand'
import { ChartNoAxesColumn, Eye, EyeOff } from 'lucide-react'
import { useUi } from '@lapin/app/store'
import { useSession } from '@lapin/engine/session'
import { usePair } from './revisionView'
import { useCloudOverlay, type Preview } from './cloudOverlay'
import { CloudFitSession, fitFaces, fitScope, missingTarget, type FitContext } from './cloudFitSession'
import { CloudFitPanel } from './CloudFitPanel'
import { CloudFitLegend } from './CloudFitLegend'
import type { ScanSource } from './types'
import type { Placements } from './surveyPlacement'

type Props={
  cloud:Preview['cloud']; total:number; sources:ScanSource[]; placements?:Placements
  project:string; engineeringId?:string; path:string
}

let active:CloudFitSession|undefined
let stopWatching:(()=>void)|undefined

export function CloudFit(props:Props){
  const {cloud,total,engineeringId}=props
  const [session]=useState(()=>{
    const scope=fitScope(props)
    return active&&active.scope.id===scope.id&&active.scope.model===scope.model&&active.persistent===!!engineeringId
      ?active:new CloudFitSession(scope,!!engineeringId)
  })
  const state=useStore(session.store)
  const {result,checking,done,updating,rules,coloring,legendVisible}=state
  const anchor=useRef<HTMLButtonElement>(null)
  const [open,setOpen]=useState(false)
  const place=useCallback((panelBounds?:DOMRectReadOnly)=>session.store.setState({panelBounds}),[session])
  const close=useCallback(()=>setOpen(false),[])
  const {mode,original}=state
  const selected=useUi(s=>s.selected).filter(id=>!id.includes('#'))
  const render=useSession(s=>s.render)
  const meshes=useSession(s=>s.meshes)
  const compare=usePair(s=>!!s.pair)
  const issues=useCloudOverlay(s=>s.issues?.size??0)
  const reason=compare?'请退出版本对照后再计算。':issues?'请先修复异常索引，或隐藏异常点云。':
    !render.size?'当前模型没有实体。':''
  // The keyed parent remounts on source identity, registration or generation changes.
  const [sources]=useState(()=>props.sources.map(source=>({source,placement:props.placements?.get(source.id)})))
  const ctx=useMemo<FitContext>(()=>({
    cloud,total,sources,
    faces:ids=>{
      const {parts,count}=fitFaces(render,meshes,ids??undefined)
      const label=ids?.length===1?useSession.getState().nodes.get(ids[0])?.name||ids[0]:
        (ids?'所选':'整模')+' · '+count.toLocaleString('zh-CN')+' 个实体'
      return {parts,label}
    }
  }),[cloud,total,sources,render,meshes])
  useLayoutEffect(()=>{
    active=session
    // Subscribe after module initialization. Reopening a document must recheck disk inputs.
    stopWatching??=useSession.subscribe((s,prev)=>{
      if(s.doc?.path!==prev.doc?.path){
        active?.detach()
        active=undefined
        stopWatching?.()
        stopWatching=undefined
      }
    })
    return session.detach
  },[session])
  useLayoutEffect(()=>{
    if(!compare&&!issues)void session.refreshGeometry(ctx)
    else session.detach()
  },[session,ctx,compare,issues])
  const painted=!!result&&coloring&&!checking&&!updating&&!reason
  useLayoutEffect(()=>()=>{
    if(useCloudOverlay.getState().fit?.cloud===cloud)useCloudOverlay.setState({fit:undefined})
  },[cloud])
  useLayoutEffect(()=>{
    if(!painted||!result){
      if(useCloudOverlay.getState().fit?.cloud===cloud)useCloudOverlay.setState({fit:undefined})
      return
    }
    useCloudOverlay.setState({fit:{cloud,rules,bands:result.bands,distances:result.distances,
      order:result.order,mismatch:session.invalidate,session}})
  },[cloud,painted,result,rules,session])

  const toggle=()=>void session.change({coloring:!coloring})
  const summary=result?.summary
  const stale=original!==undefined&&!result&&!checking
  const caption=done!==undefined?'计算中 '+(100*done/total).toFixed(1)+'%':checking?'核验中…':updating?'更新中…':
    summary?'≤ '+rules.threshold+' mm · '+(100*summary.within/summary.count).toFixed(1)+'%':
    stale?'贴合度已过期':state.error?'贴合度异常':'贴合度'
  return <>
    <button ref={anchor} aria-label="点云贴合度" title={state.error||'点云到模型表面的距离（C2M）'}
      aria-expanded={open} aria-pressed={painted} onClick={()=>setOpen(!open)}>
      <ChartNoAxesColumn size={14}/>{caption}
    </button>
    {result&&<button aria-label="贴合度着色" title={coloring?'关闭着色':'开启着色'} disabled={done!==undefined}
      aria-pressed={coloring} onClick={toggle}>{coloring?<Eye size={14}/>:<EyeOff size={14}/>}</button>}
    {open&&createPortal(<CloudFitPanel anchor={anchor} total={total} stations={sources.length}
      temporary={sources.some(s=>!!s.placement)} selectedCount={selected.length} target={mode} original={original}
      onTargetChange={mode=>session.store.setState({mode})}
      rules={rules} onRulesChange={rules=>void session.change({rules})} legendVisible={legendVisible}
      onLegendVisibleChange={legendVisible=>void session.change({legendVisible})} coloring={coloring}
      onColoringChange={coloring=>void session.change({coloring})} checking={checking} updating={updating}
      stale={stale} done={done} reason={mode==='original'&&original?.some(id=>!render.has(id))?missingTarget:reason} error={state.error}
      result={result&&{target:result.label,summary:result.summary,status:result.ref?'saved':'session'}}
      onCalculate={()=>void session.calculateChoice(ctx,selected)}
      onCancel={session.cancel} onDelete={()=>void session.remove()} onPlace={place} onClose={close}/>,document.body)}
  </>
}

export function FitLegend({cloud}:{cloud:Preview['cloud']}){
  const session=useCloudOverlay(s=>s.fit?.cloud===cloud?s.fit.session:undefined)
  return session?<Legend session={session}/>:null
}

function Legend({session}:{session:CloudFitSession}){
  const {rules,legendVisible,collapsed,panelBounds}=useStore(session.store)
  const host=useRef<HTMLDivElement>(null)
  const [covered,setCovered]=useState(false)
  // The panel is a body portal and the legend is positioned inside the viewport.
  // Keep measuring the legend while hidden so resizing can restore it immediately.
  useLayoutEffect(()=>{
    const legend=host.current?.firstElementChild
    if(!legend||!panelBounds){setCovered(false);return}
    const measure=()=>{
      const box=legend.getBoundingClientRect()
      setCovered(box.left<panelBounds.right&&box.right>panelBounds.left&&
        box.top<panelBounds.bottom&&box.bottom>panelBounds.top)
    }
    const observer=new ResizeObserver(measure)
    observer.observe(legend)
    const viewport=host.current?.parentElement
    if(viewport)observer.observe(viewport)
    measure()
    return ()=>observer.disconnect()
  },[legendVisible,panelBounds])
  return legendVisible?<div ref={host} style={{display:'contents',visibility:covered?'hidden':undefined}}>
    <CloudFitLegend rules={rules} collapsed={collapsed}
      onCollapsedChange={collapsed=>void session.change({collapsed})}
      onClose={()=>void session.change({legendVisible:false})}/>
  </div>:null
}
