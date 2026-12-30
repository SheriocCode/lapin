import { createStore } from 'zustand/vanilla'
import { cloudFitKey, fitGeometry, deleteCloudFit, lastCloudFit, loadCloudFit, saveCloudFit, updateCloudFit,
  type FitRef, type FitScope } from './cloudFitCache'
import { defaultDistanceRules, validateDistanceRules, type DistanceRules, type DistanceSummary } from './distanceRules'
import { measureCloud, rebinDistances, type Distances } from './measureCloud'
import { targetFaces, type FaceSet } from './surfaceDistance'
import type { Preview } from './cloudOverlay'
import type { ScanSource } from './types'

export function fitScope({engineeringId,project,path}:{engineeringId?:string;project:string;path:string}):FitScope {
  return {id:engineeringId??project,model:engineeringId?'Models/'+path.split(/[\\/]/).at(-1):path}
}

type Target = string[] | null
export type TargetMode = 'original'|'all'|'selected'
export const missingTarget='原目标中有构件缺失或无法测量，请重新选择构件或改用整个模型。'

export function fitFaces(...args:Parameters<typeof targetFaces>){
  const [render,,ids]=args
  if(ids?.some(id=>!render.has(id)))throw Error(missingTarget)
  const faces=targetFaces(...args)
  if(ids&&faces.count!==new Set(ids).size)throw Error(missingTarget)
  return faces
}

type Settings = { rules:DistanceRules; coloring:boolean; legendVisible:boolean; collapsed:boolean }
type Result = {
  target:Target; label:string; input:string; geometry:string; ref?:FitRef
  distances:Distances; order:Map<string,string>
  summary:DistanceSummary; bands:Map<string,Uint8Array>
}
type State = Settings & {
  panelBounds?:DOMRectReadOnly
  original?:Target; mode:TargetMode
  result?:Result; stale?:FitRef; checking:boolean; updating:boolean; done?:number; error?:string
}
export type FitContext = {
  cloud:Preview['cloud']; total:number
  sources:{source:ScanSource;placement?:number[]}[]
  faces:(target:Target)=>{parts:FaceSet[];label:string}
}

function settings({rules,coloring,legendVisible,collapsed}:Settings):Settings {
  validateDistanceRules(rules)
  if([coloring,legendVisible,collapsed].some(v=>typeof v!=='boolean'))throw Error('贴合度显示设置无效。')
  return {rules,coloring,legendVisible,collapsed}
}
const defaults=():Settings=>({rules:defaultDistanceRules(),coloring:true,legendVisible:true,collapsed:false})
const message=(e:unknown)=>e instanceof Error?e.message:'贴合度分析失败。'
const expired='点云、配准或目标几何已变化，贴合度已过期，请重新计算。'
const sameBins=(a:DistanceRules,b:DistanceRules)=>a.threshold===b.threshold&&a.stops.join()===b.stops.join()

// A document can close and reopen while a delete is still behind a settings write.
// Keep only the pending barrier, never a scene or a distance array.
const deleting=new Map<string,Promise<void>>()
const modelKey=({id,model}:FitScope)=>JSON.stringify([id,model])

// Only valid while the same stream stays mounted. Resource replacement and
// registration edits must go through the full point-order check.
function mountedStream({cloud,total}:FitContext){
  if(!('resources' in cloud))return
  const stamp=JSON.stringify([cloud.project,total,[...cloud.resources].map(([id,r])=>[
    id,r.rev,r.source.id,r.source.previewId,r.source.revision,r.source.bytes,r.source.output,
    r.placement,r.missing,r.tiles?.url,r.tiles?.index
  ])])
  return {resources:cloud.resources,stamp}
}

// One active working model. Keep CPU data across viewport lifetimes, never the scene or model meshes.
export class CloudFitSession {
  readonly store=createStore<State>(()=>({...defaults(),mode:'all',checking:false,updating:false}))
  private set=this.store.setState
  private get=this.store.getState
  private mounted?:ReturnType<typeof mountedStream>
  private attached?:FitContext
  private task?:AbortController
  private edit?:AbortController
  private writes=Promise.resolve()
  private empty=false
  private current?:Result
  private applied=defaults()

  constructor(readonly scope:FitScope, readonly persistent:boolean) {
    if(persistent)this.writes=deleting.get(modelKey(scope))??this.writes
  }

  detach=()=>{
    this.attached=undefined
    this.mounted=undefined
    this.task?.abort()
    this.edit?.abort()
    this.set({...this.applied,result:undefined,checking:false,updating:false,done:undefined})
  }

  invalidate=()=>{
    this.detach()
    this.set({stale:this.current?.ref,error:expired})
  }

  // Only render/mesh changes inside a live viewport can use this fast path.
  // An explicit attach, including turning coloring back on, always reads all blocks.
  async refreshGeometry(ctx:FitContext){
    const {result,updating,done}=this.get()
    const old=this.attached, mounted=this.mounted
    const sameStream=()=> {
      if(!mounted||old?.cloud!==ctx.cloud||old.sources!==ctx.sources)return false
      const next=mountedStream(ctx)
      return next?.resources===mounted.resources&&next.stamp===mounted.stamp
    }
    if(!result||updating||done!==undefined||!sameStream())return this.attach(ctx)
    this.task?.abort()
    const {signal}=this.task=new AbortController()
    this.attached=ctx
    this.set({checking:true,result:undefined})
    try{
      const {parts,label}=ctx.faces(result.target)
      const digest=(await fitGeometry(parts,signal)).join()
      signal.throwIfAborted()
      if(digest!==result.geometry||!sameStream())return this.attach(ctx)
      this.current={...result,label}
      this.set({result:this.current,checking:false})
    }catch{
      if(!signal.aborted)return this.attach(ctx)
    }
  }

  async attach(ctx:FitContext){
    this.detach()
    this.attached=ctx
    const {signal}=this.task=new AbortController()
    this.set({checking:true,error:undefined,stale:undefined})
    try{
      await this.writes
      signal.throwIfAborted()
      const previous=this.current
      const entry=previous??(this.persistent&&!this.empty?await lastCloudFit(this.scope,signal):null)
      signal.throwIfAborted()
      if(!entry){this.empty=true;this.set({original:undefined,mode:'all'});return}
      const ref='token' in entry?{...this.scope,input:entry.input,token:entry.token}:entry.ref
      const {target}=entry
      this.set({stale:ref,original:target,mode:'original'})
      const {parts,label}=ctx.faces(target)
      // The index and source revision can be unchanged after the tile bytes change.
      // Verify every block before publishing statistics, even when no tile is drawn.
      const key=await cloudFitKey(this.scope,target,parts,ctx.cloud,ctx.sources,signal)
      signal.throwIfAborted()
      if(key.points!==ctx.total)throw Error(expired)
      if(previous&&previous.input===key.input){
        this.mounted=mountedStream(ctx)
        this.current={...previous,label,order:key.order}
        this.set({result:this.current,stale:undefined})
        return
      }
      const saved=this.persistent?await loadCloudFit(key,signal):null
      signal.throwIfAborted()
      if(!saved)throw Error(expired)
      const display=settings(saved.settings as Settings)
      const bins=await rebinDistances(saved.distances,display.rules,signal)
      signal.throwIfAborted()
      this.applied=display
      this.mounted=mountedStream(ctx)
      this.current={...bins,label,target,ref:saved.ref,input:key.input,geometry:key.geometry,distances:saved.distances,
        order:key.order}
      this.set({...display,result:this.current,stale:undefined})
    }catch(e){
      if(!signal.aborted)this.set({error:(this.get().stale?'贴合度已过期或无法验证。':'')+message(e)})
    }finally{
      if(!signal.aborted)this.set({checking:false})
    }
  }

  cancel=()=>{
    this.task?.abort()
    this.set({done:undefined})
  }

  calculateChoice(ctx:FitContext,selected:string[]){
    const {mode,original}=this.get()
    const ids=mode==='original'?original:mode==='selected'?selected:null
    if(ids===undefined||ids?.length===0){
      this.set({error:missingTarget})
      return
    }
    return this.calculate(ctx,ids)
  }

  async calculate(ctx:FitContext,target:Target){
    this.attached=ctx
    this.task?.abort()
    const {signal}=this.task=new AbortController()
    this.edit?.abort()
    this.set({done:0,checking:false,updating:false,error:undefined})
    try{
      const {parts,label}=ctx.faces(target)
      const order=new Map<string,string>()
      const display={...settings(this.get()),coloring:true}
      const measured=await measureCloud(ctx.cloud,parts,ctx.total,display.rules,signal,
        done=>{if(!signal.aborted)this.set({done})},order)
      const key=await cloudFitKey(this.scope,target,parts,ctx.cloud,ctx.sources,signal,order)
      signal.throwIfAborted()
      if(key.points!==ctx.total)throw Error(expired)
      await this.writes
      signal.throwIfAborted()
      const ref=this.persistent?await saveCloudFit(key,measured.distances,display,signal):undefined
      signal.throwIfAborted()
      this.mounted=mountedStream(ctx)
      this.current={...measured,label,target:key.target,ref,input:key.input,geometry:key.geometry,order}
      this.applied=display
      this.set({...display,result:this.current,stale:undefined,original:key.target,mode:'original'})
    }catch(e){
      if(!signal.aborted)this.set({error:message(e)})
    }finally{
      if(!signal.aborted)this.set({done:undefined})
    }
  }

  async change(patch:Partial<Settings>){
    let state=this.get()
    if(state.checking||state.done!==undefined)return
    const ctx=this.attached
    if(ctx&&'resources' in ctx.cloud&&patch.coloring&&!state.coloring&&state.result){
      const pending=this.attach(ctx)
      const verification=this.task
      await pending
      state=this.get()
      if(this.task!==verification||!state.result)return
    }
    const display=settings({...state,...patch})
    const {result}=state
    this.edit?.abort()
    const {signal}=this.edit=new AbortController()
    try{
      let next=result
      if(result&&!sameBins(this.applied.rules,display.rules)){
        this.set({...display,updating:true})
        const bins=await rebinDistances(result.distances,display.rules,signal,result.summary)
        signal.throwIfAborted()
        next={...result,...bins}
      }
      // An edit made while stale is for the next calculation only. Never pair it
      // with the retained bands if undo brings the old geometry back.
      if(next||!this.current)this.applied=display
      if(next)this.current=next
      this.set({...display,result:next,updating:false})
      const ref=next?.ref
      if(ref){
        this.writes=this.writes.then(()=>updateCloudFit(ref,display)).catch(e=>{
          if(this.current?.ref===ref)this.set({error:'显示设置保存失败。'+message(e)})
        })
        await this.writes
      }
    }catch(e){
      if(!signal.aborted)this.set({...this.applied,updating:false,error:message(e)})
    }
  }

  async remove(){
    const {result,stale}=this.get()
    if(!result&&!stale&&this.get().original===undefined)return
    const ref=result?.ref??stale
    const ctx=this.attached
    // Retire the CPU copy immediately. The queued delete belongs to the model,
    // so a view change can cancel UI work but cannot abandon the write.
    this.current=undefined
    this.empty=true
    this.applied=defaults()
    this.detach()
    const {signal}=this.task=new AbortController()
    const deletion=this.writes.then(async()=>{
      if(ref)await deleteCloudFit(ref)
    })
    this.writes=deletion.catch(()=>{
      // The request may have committed before a response was lost. Only a
      // fresh read can tell whether the previous result is still available.
      this.empty=false
    })
    if(ref){
      const key=modelKey(ref), barrier=this.writes
      deleting.set(key,barrier)
      void barrier.then(()=>{if(deleting.get(key)===barrier)deleting.delete(key)})
    }
    this.set({checking:true,stale:undefined,error:undefined,original:undefined,mode:'all'})
    try{
      await deletion
      if(!signal.aborted)this.set({checking:false})
    }catch(e){
      const error='无法确认删除贴合度结果。'+message(e)
      if(signal.aborted){
        if(this.get().checking)this.set({error})
        return
      }
      if(ctx){
        const pending=this.attach(ctx)
        const recovery=this.task
        await pending
        if(this.task!==recovery||recovery?.signal.aborted)return
      }
      this.set({checking:false,error})
    }
  }
}
