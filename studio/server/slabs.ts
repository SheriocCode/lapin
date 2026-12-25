import { join } from 'node:path'
import { mkdirSync,readFileSync } from 'node:fs'
import type { Run, Candidate, OutlineTrial } from '../../ui/src/modules/scan/production/types.ts'
import { Native } from './native.ts'
import { insist } from './policy.ts'
import { compareMeshes, readMeshes } from './paired.ts'
import { assess,evaluate,verifyIdentity,type Built } from './quality.ts'
import { digestFile,writeJson } from './store.ts'
import type {Store} from './store.ts'

export function slabFolder(dir:string,key:string) {
  insist(/^[a-zA-Z0-9-]{1,80}$/.test(key),'楼板编号无效')
  return join(dir,'audit','slab-'+key)
}
export function shapeStats(vertices:number[][]) {
  insist(Array.isArray(vertices)&&vertices.length>=4&&vertices.length<=4096&&vertices.every(p=>
    Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)),'未找到有效的楼板轮廓')
  const n=vertices.length
  let area=0,min=Infinity,maxCos=0
  for(let i=0;i<n;i++){
    const [x,y]=vertices[i],[u,v]=vertices[(i+1)%n],[a,b]=vertices[(i+n-1)%n]
    area+=(x-vertices[0][0])*(v-vertices[0][1])-(y-vertices[0][1])*(u-vertices[0][0])
    const length=Math.hypot(u-x,v-y)
    insist(length>1e-5,'板边过短或有重复顶点')
    min=Math.min(min,length)
    maxCos=Math.max(maxCos,Math.abs((x-a)*(u-x)+(y-b)*(v-y))/(length*Math.hypot(x-a,y-b)))
  }
  return {area:Math.abs(area)*.5,min,maxCos}
}
export function validateOutline(before:Candidate,after:Candidate) {
  insist(before.kind==='slab'&&after.kind==='slab'&&before.id===after.id&&before.key===after.key,'楼板标识已改变')
  insist(before.top===after.top&&before.thickness===after.thickness&&before.assumedThickness===after.assumedThickness,'板顶或厚度信息发生变化')
  const old=shapeStats(before.outline!),next=shapeStats(after.outline!)
  insist(old.area>0&&next.area>0&&next.maxCos<.001,'轮廓包含非正交边或无有效面积')
  insist(Math.abs(next.area/old.area-1)<=.08,'板边调整后面积变化超过 8%')
  insist(after.outline!.length<before.outline!.length||old.maxCos>.001,'轮廓已为方正板边')
}
type Input={dir:string;source:string;base?:string;run:Run;key:string;signal:AbortSignal
  experiment?:{folder:string;outline:number[][]}}
export async function trySlab({dir,source,base,run:r,key,signal,experiment}:Input):Promise<OutlineTrial>{
  const input=join(dir,'draft.lapin')
  const hash=digestFile(input)
  if(r.draftHash)insist(hash===r.draftHash,'原稿与记录不一致。',409)
  const target=r.elements.find(e=>e.key===key)
  insist(target?.kind==='slab'&&!r.inspections?.[key],'请选择未锁定的楼板。',409)
  const folder=experiment?.folder??slabFolder(dir,key)
  if(experiment){
    insist(!r.audit?.locked?.includes(key),'楼板已锁定。')
    mkdirSync(folder)
  }else mkdirSync(folder,{recursive:true})
  const step=r.graph.nodes.find(n=>n.type==='check')!
  const tolerance=Number(step.params.tolerance)
  const worker=new Native(signal)
  const draft:OutlineTrial={key,baseHash:hash,time:Date.now(),before:[],after:[],status:'blocked',reason:'',
    areaBefore:target.area??0,areaAfter:0,p95Before:target.p95,coverageBefore:target.coverage}
  try {
    const ids=Object.fromEntries(r.elements.map(e=>[e.modelId,e.key]))
    const opened=await worker.call<{candidates:Candidate[]}>({op:'open',source,dir:folder,editable:input,base,refine:true,priorKeys:ids,sample:false})
    const before=opened.candidates.find(c=>c.key===key)
    insist(before?.outline&&before.id===target.modelId,'原生文件缺少指定的楼板轮廓')
    draft.before=before.outline
    draft.areaBefore=before.area??shapeStats(before.outline).area
    const revised=await worker.call<{candidates:Candidate[]}>(experiment?
      {op:'outline',key,outline:experiment.outline}:{op:'revise',changes:{[key]:{regularize:true}}})
    const after=revised.candidates.find(c=>c.key===key)
    insist(after?.outline,'未生成规整轮廓')
    if(experiment){
      insist(before.id===after.id&&before.kind==='slab'&&after.kind==='slab'&&before.top===after.top&&
        before.thickness===after.thickness&&before.assumedThickness===after.assumedThickness,'标识、板顶或厚度信息发生变化')
      insist(after.outline.length===experiment.outline.length,'轮廓回读不一致')
    }else validateOutline(before,after)
    draft.after=after.outline
    draft.areaAfter=after.area??shapeStats(after.outline).area
    writeJson(join(folder,'build.json'),revised)
    const check=await worker.call<{elements:Built[]}>({op:'check',tolerance})
    writeJson(join(folder,'deviation.json'),check)
    const next=check.elements.map(e=>{
      const c=revised.candidates.find(c=>c.key===e.key),prev=r.elements.find(i=>i.key===e.key)
      insist(c&&prev&&c.id===e.id,'试算构件身份不一致')
      return evaluate({...c,single:prev.single||c.single,confidence:prev.confidence},e,step.params,r.changes[e.key])
    })
    verifyIdentity(r.elements,next)
    const item=next.find(e=>e.key===key)!
    if(experiment)writeJson(join(folder,'review.json'),next)
    draft.p95After=item.p95
    draft.coverageAfter=item.coverage
    const saved=await worker.call<{verified:boolean}>({op:'save'})
    insist(saved.verified,'楼板试算未通过工程重开校验')
    const raw=readFileSync(join(dir,'region.bin'))
    insist(raw.length===Number(r.samples)*16,'复测点集不完整')
    const samples=new Float32Array(raw.buffer,raw.byteOffset,raw.byteLength/4)
    const subset=new Set([key])
    const pairs=compareMeshes(samples,readMeshes(dir),readMeshes(folder),subset,subset,tolerance)
    draft.paired=pairs.get(key)
    insist(draft.paired&&pairs.size===1,'规整板边影响了其他实体表面')
    const measured=assess(r.elements,next,subset,pairs,new Set(r.audit?.locked))
    draft.hash=digestFile(join(folder,'draft.lapin'))
    insist(!measured.regressions.length,measured.regressions.join('。'))
    if(experiment)insist(item.p95!=null&&item.p95<=tolerance&&item.coverage!=null&&item.coverage>=Number(step.params.minCoverage),'未达到复测阈值')
    draft.status='ready'
    const [x0,y0,,x1,y1]=r.box
    const outside=draft.after.reduce((d,[x,y])=>Math.max(d,x0-x,x-x1,y0-y,y-y1),0)
    draft.reason='原生工程与 IFC 已重开。板顶、厚度与构件身份保持不变。'+
      (outside>.001?'角点沿坐标轴最远超出选区 '+Math.round(1000*outside)+' mm，区外未复测。请核对凹口与外缘。':'请核对凹口及外缘。')
  } catch(e){
    signal.throwIfAborted()
    draft.reason=(e as Error).message.slice(0,350)
  } finally {worker.close()}
  insist(hash===digestFile(input),'试算期间原工程发生改变。',409)
  writeJson(join(folder,'outline.json'),draft)
  return draft
}

export async function requestSlab(store:Store,r:Run,hash:string,key:string,signal:AbortSignal) {
  const project=store.project(r.project),dir=store.runDir(r)
  const stillValid=()=>r.status==='review'&&r.draftHash&&r.draftHash===hash&&!r.manual&&
    (r.audit?.verified||r.inherited)&&!r.inspections?.[key]&&r.base===(project.versions.at(-1)?.number??0)&&
    r.elements.some(e=>e.key===key&&e.kind==='slab')&&digestFile(join(dir,'draft.lapin'))===hash
  insist(stillValid(),'请刷新并选择一块可修订的楼板。',409)
  const existing=r.slabTrials?.find(t=>t.baseHash===hash&&t.key===key)
  if(existing?.hash&&digestFile(join(slabFolder(dir,key),'draft.lapin'))===existing.hash)return existing
  const trial=await trySlab({run:r,key,signal,dir,source:store.source(project),base:r.base?store.versionFile(project,r.base):undefined})
  insist(stillValid(),'审查记录已变化，请重新试算。',409)
  r.slabTrials=[...(r.slabTrials??[]).filter(t=>t.key!==key),trial]
  r.log.push({time:Date.now(),agent:'architect',text:key+' 板边规整'+(trial.status==='ready'?'试算通过':'暂不采纳'),detail:trial.reason})
  store.persist()
  return trial
}
