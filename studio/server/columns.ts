import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Attribution, ColumnTrial, Observation } from '../../ui/src/modules/scan/production/autonomy.ts'
import type { Candidate, MeshElement, ReviewItem, Run } from '../../ui/src/modules/scan/production/types.ts'
import { hasSurface, Surface } from '../../ui/src/modules/scan/production/viewer/deviation.ts'
import { Native } from './native.ts'
import { compareMeshes, readMeshes } from './paired.ts'
import { insist } from './policy.ts'
import { assess, verifyIdentity } from './quality.ts'
import type { Built } from './quality.ts'
import { digestFile, writeJson } from './store.ts'

/** Count only fixed samples close to a finite column face. A sample can be
 * supported by several elements. Score it once, and keep the nearest ID.
 * Other columns never count as an explanation, even in a cluster of fits. */
export function columnSupport(points:Float32Array,solids:MeshElement[],key:string,tolerance:number,
  opening?:string,wall?:string):Attribution|undefined{
  const model=solids.find(s=>s.key===key&&!s.previous&&s.kind==='column')
  const b=model?.bounds
  if(!b||b[5]<=b[2]||!model||!hasSurface(model))return
  const band=Math.min(.03,tolerance)
  if(!(band>0))return
  const a:Attribution={key,band,opening,wall,samples:0,shared:0,jamb:0,assembly:0,sharedWith:[],
    levels:Array.from({length:8},()=>({samples:0,shared:0}))}
  const adjacent=solids.filter(s=>{
    const q=s.bounds
    return s.kind!=='column'&&hasSurface(s)&&(!q||[0,1,2].every(i=>q[i]<=b[i+3]+2*band&&q[i+3]>=b[i]-2*band))
  }).map(s=>({
    key:s.previous?'previous:'+s.key:s.key, surface:new Surface(s),
    doorway:!s.previous&&(s.key===opening&&s.kind==='door'||s.key===wall&&s.kind==='wall'),
    ground:s.kind==='slab'&&!s.previous,
  }))
  const self=new Surface(model)
  const hits=new Map<string,number>()
  for(let i=0;i<points.length;i+=4) {
    const x=points[i],y=points[i+1],z=points[i+2]
    if(x<b[0]-band||x>b[3]+band||y<b[1]-band||y>b[4]+band||z<b[2]-band||z>b[5]+band)continue
    if(!Number.isFinite(self.distanceAt(x,y,z,band)))continue
    a.samples++
    const level=a.levels[Math.max(0,Math.min(7,Math.floor(8*(z-b[2])/(b[5]-b[2]))))]
    level.samples++
    let nearest='',distance=Infinity,doorway=false,floor=false
    for(const n of adjacent) {
      const d=n.surface.distanceAt(x,y,z,band)
      if(!Number.isFinite(d))continue
      if(n.doorway)doorway=true
      // Floor and ceiling can explain end caps. A slab at mid-height cannot
      // stand in for the missing vertical faces at a doorway.
      if(n.ground&&(z<=b[2]+band*2||z>=b[5]-band*2))floor=true
      if(d<distance){distance=d;nearest=n.key}
    }
    if(doorway){a.jamb++;level.shared++}
    if(doorway||floor)a.assembly++
    if(nearest){
      a.shared++
      hits.set(nearest,(hits.get(nearest)??0)+1)
    }
  }
  a.sharedWith=[...hits].map(([key,count])=>({key,count})).sort((x,y)=>y.count-x.count)
  return a
}

// The independent arc-vs-corner test, door geometry and local surface check
// must agree. These limits only nominate candidates for an isolated trial.
export function canTestJamb(a:Attribution,o:Observation,locked:Set<string>) {
  const m=o.metrics
  if(!a.opening||!a.wall||a.key!==o.key||o.kind!=='column'||a.opening!==m.relatedOpening||
    !m.jambRisk||!m.cornerRisk||!m.columnContradiction||[a.opening,a.wall,a.key].some(k=>locked.has(k)))return false
  if(a.samples<160||a.assembly<.98*a.samples||a.jamb<.9*a.samples)return false
  return a.levels.filter(l=>l.samples>=12&&l.shared>=l.samples*.95).length>=6
}

interface Context {
  run:Run;dir:string;source:string;base?:string;signal:AbortSignal;points:Float32Array;tolerance:number
  checkpoint:()=>Promise<void>
  update:(text:string)=>void
  measure:(candidates:Candidate[],data:{elements:Built[]})=>ReviewItem[]
}
export function columnFolder(dir:string,n:number) {
  insist(Number.isInteger(n)&&n>=1&&n<=6,'试算编号无效')
  return join(dir,'audit','column-'+n)
}

export async function exploreColumns(ctx:Context) {
  const {run:r,dir,source,base,signal,points,tolerance,measure,checkpoint,update}=ctx
  const a=r.audit!,locked=new Set(a.locked)
  const columns=a.observations.filter(o=>o.kind==='column')
  if(!columns.length||a.stopRequested)return
  await checkpoint()
  if(a.stopRequested)return
  update('核对柱、门洞、墙与楼板的共同回波')
  const original=readMeshes(dir)
  const keys:string[]=[]
  a.columns=[]
  for(const o of columns){
    const door=r.elements.find(e=>e.kind==='door'&&e.key===o.metrics.relatedOpening)
    const wall=door&&r.elements.find(e=>e.kind==='wall'&&e.key===door.hostKey)
    const support=columnSupport(points,original,o.key,tolerance,door?.key,wall?.key)
    if(!support)continue
    a.columns.push(support)
    if(canTestJamb(support,o,locked))keys.push(o.key)
  }
  if(!keys.length)return
  await checkpoint()
  if(a.stopRequested)return
  const editable=join(dir,'draft.lapin')
  const proposal:ColumnTrial={keys,tests:[],status:'testing',baseHash:digestFile(editable),reason:'检查其他构件身份、表面及偏差'}
  a.columnTrial=proposal
  const all=a.columns
  const sourceElements=r.elements
  const priorKeys=Object.fromEntries(sourceElements.map(e=>[e.modelId,e.key]))
  const hosts=(selection:string[])=>new Set(all.filter(c=>selection.includes(c.key)).map(c=>c.wall!))
  // Every branch starts from the same retained file, including retries. A joined
  // wall may fill in the old column notch. No other mesh is allowed to move.
  async function tryGroup(selection:string[],diagnostic=false) {
    await checkpoint()
    if(a.stopRequested)return
    const walls=hosts(selection)
    const number=proposal.tests.length+1
    const record:ColumnTrial['tests'][number]={number,keys:selection,walls:[...walls],status:'testing',reason:''}
    proposal.tests.push(record)
    update((number===1?'副本试算门垛重复':'按宿主墙重新试算')+' · '+selection.join('、'))
    const folder=columnFolder(dir,number)
    mkdirSync(folder,{recursive:true})
    const worker=new Native(signal)
    try {
      insist(digestFile(editable)===proposal.baseHash,'试算依据已改变')
      await worker.call({op:'open',dir:folder,editable,source,base,refine:true,priorKeys,sample:false})
      const changes=Object.fromEntries(selection.map(k=>[k,{omit:true}]))
      const revised=await worker.call<{candidates:Candidate[]}>({op:'revise',changes})
      writeJson(join(folder,'build.json'),revised)
      const check=await worker.call<{elements:Built[]}>({op:'check',tolerance})
      writeJson(join(folder,'deviation.json'),check)
      const after=measure(revised.candidates,check)
      const kept=sourceElements.filter(e=>!selection.includes(e.key))
      insist(kept.length===sourceElements.length-selection.length&&kept.length>0,'试验目标数量不符')
      verifyIdentity(kept,after)
      const saved=await worker.call<{verified:boolean}>({op:'save'})
      insist(saved.verified,'去重副本未通过工程重开校验')
      const remainder=original.filter(m=>m.previous||!selection.includes(m.key))
      const next=readMeshes(folder)
      const changed=compareMeshes(points,remainder,next,new Set(),walls,tolerance)
      if(a.scope)insist([...changed.keys()].every(k=>a.scope!.includes(k)),'相接墙面超出指定范围')
      for(const key of changed.keys()){
        const b=remainder.find(m=>m.key===key)?.bounds, n=next.find(m=>m.key===key)?.bounds
        insist(walls.has(key)&&b&&n&&b.every((v,i)=>Math.abs(v-n[i])<.00001),key+' 墙面外包范围发生变化')
      }
      const result=assess(kept,after,new Set(),changed,locked)
      record.comparisons=result.comparisons
      insist(!result.regressions.length,result.regressions.join('。'))
      // Re-evaluate the original column points against the new surfaces. No
      // other column or new model element can hide a loss of support.
      record.recheck=[]
      const combined=[...next,...original.filter(m=>!m.previous&&selection.includes(m.key))]
      for(const c of all.filter(v=>selection.includes(v.key))){
        const obs=a.observations.find(o=>o.key===c.key)!
        const t=columnSupport(points,combined,c.key,tolerance,c.opening,c.wall)
        insist(t&&t.samples===c.samples,'无法按原样点复查 '+c.key)
        record.recheck.push(t)
        insist(canTestJamb(t,obs,locked),c.key+' 重算后门洞组合对近柱点的支撑不足')
      }
      record.hash=digestFile(join(folder,'draft.lapin'))
      record.status='verified'
      record.reason='其余 '+after.length+' 件的标识、类别及宿主一致。关联墙复测、原有近柱样点对照与工程重开均通过。'
      if(diagnostic)return true
      proposal.keys=selection
      proposal.retained=number
      proposal.remaining=after.length
      proposal.hash=record.hash
      proposal.status='verified'
      proposal.reason=record.reason
      return true
    } catch(error){
      signal.throwIfAborted()
      record.status='blocked'
      record.reason=(error as Error).message.slice(0,240)
      return false
    } finally {worker.close()}
  }

  const groups=hosts(keys)
  if(!await tryGroup(keys)&&groups.size>1){
    // Do not let one failing doorway veto unrelated openings. Try the larger
    // groups first and re-test their cumulative effect, bounded to six copies.
    const subsets=[...groups].map(w=>keys.filter(k=>all.some(v=>v.key===k&&v.wall===w)))
      .sort((p,q)=>q.length-p.length||p[0].localeCompare(q[0]))
    for(const subset of subsets){
      if(a.stopRequested||proposal.tests.length>=6)break
      const selection=proposal.retained?[...proposal.keys,...subset]:subset
      if(selection.length===keys.length){await tryGroup(subset,true);continue}
      await tryGroup(selection)
    }
  }
  if(!proposal.retained){
    proposal.status='blocked'
    proposal.reason=proposal.tests.at(-1)?.reason??'已提前交审，未进行副本试算。'
  }
  insist(digestFile(editable)===proposal.baseHash,'柱副本试算期间保留稿发生变化')
}
