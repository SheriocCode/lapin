import { mkdirSync, mkdtempSync, readFileSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { Candidate, Run } from '../../ui/src/modules/scan/production/types.ts'
import type { PairedScore } from '../../ui/src/modules/scan/production/autonomy.ts'
import { protect } from './autonomy.ts'
import { Native } from './native.ts'
import { compareMeshes, readMeshes } from './paired.ts'
import { insist, record } from './policy.ts'
import { assess, evaluate, verifyIdentity, type Built } from './quality.ts'
import { digestFile, writeJson, type Store } from './store.ts'

// These are fields of a native repair, not command names accepted from scripts.
// All values are metres, elevations use the same local Z datum as the sample.
const fields = {
  wall: ['shift', 'base', 'top', 'thickness'],
  column: ['base', 'top'],
  window: ['frameDepth', 'frameOffset'],
  door: ['frameDepth', 'frameOffset'],
}
type Supported = keyof typeof fields
type Shape = Candidate & {
  start?:number[]; end?:number[]; at?:number[]; depth?:number; diameter?:number
  rotation?:number; bottom?:number; head?:number; flipSide?:boolean
}
type Geometry = {candidates:Shape[]}
export type EngineeringTrial = {
  status:'ready'|'rejected'; reason:string; hash?:string; meshHash?:string; ifcHash?:string
  p95?:number; mean?:number; coverage?:number; within?:number; paired?:PairedScore
}

function supported(kind:string):kind is Supported { return Object.hasOwn(fields,kind) }
const rounded=(v:number)=>Math.round(v*1e6)/1e6

// Validate the complete transaction before opening an editor. A script can
// neither choose a different entity nor change the acceptance thresholds.
export function engineeringPatch(kind:Supported,actions:unknown,zOrigin:number) {
  insist(supported(kind)&&Array.isArray(actions)&&actions.length===1&&record(actions[0]),'请对当前构件提交一个建模动作。')
  const action=actions[0]
  insist(Object.hasOwn(action,'op')&&action.op===kind,'建模动作与所选构件不符。')
  const patch:Record<string,number>={}
  for(const [field,v] of Object.entries(action)){
    if(field==='op')continue
    insist(fields[kind].includes(field)&&typeof v==='number'&&Number.isFinite(v),'建模参数不支持或不是有限数值。')
    if(field==='base'||field==='top'){
      insist(Math.abs(v+zOrigin)<1e6,'标高超出工程范围。')
      patch[field]=rounded(v+zOrigin)
    }else{
      const min=field==='thickness'?.03:field==='frameDepth'?.005:-1.5
      insist(v>=min&&v<=1.5,'尺寸或偏移超出原生建模范围。')
      patch[field]=v
    }
  }
  insist(Object.keys(patch).length>0,'缺少建模参数。')
  return patch
}

function localGeometry(shape:Shape,origin:number[]){
  const xy=(p?:number[])=>p&&[rounded(p[0]-origin[0]),rounded(p[1]-origin[1])]
  const z=(v?:number)=>v==null?undefined:rounded(v-origin[2])
  const {kind,thickness,single,assumedThickness,width,height,depth,diameter,rotation,frameDepth,frameOffset,flipSide}=shape
  return {kind,start:xy(shape.start),end:xy(shape.end),at:xy(shape.at),base:z(shape.base),top:z(shape.top),
    bottom:z(shape.bottom),head:z(shape.head),thickness,single,assumedThickness,width,height,depth,diameter,rotation,
    frameDepth,frameOffset,flipSide}
}

export async function prepareEngineering(store:Store,run:Run,key:string,signal:AbortSignal){
  signal.throwIfAborted()
  const target=run.elements.find(e=>e.key===key)
  insist(target&&supported(target.kind),'请选择直墙、直柱或有框门窗。')
  const {kind,modelId}=target
  const {draftHash:baseHash,samples,box}=run
  insist(baseHash&&samples&&Number.isInteger(samples)&&samples>0&&samples<=700000,'请先生成草稿和区域采样。')
  const project=store.project(run.project),source=store.source(project)
  const dir=store.runDir(run),editable=join(dir,'draft.lapin'),sample=join(dir,'region.bin'),mesh=join(dir,'mesh.json')
  const sampleHash=digestFile(sample),meshHash=digestFile(mesh)
  const base=run.base?store.versionFile(project,run.base):undefined
  const baseDigest=base?digestFile(base):undefined
  const settings=run.graph.nodes.find(n=>n.type==='check')?.params
  const tolerance=Number(settings?.tolerance),minCoverage=Number(settings?.minCoverage)
  insist(settings&&Number.isFinite(tolerance)&&tolerance>0&&minCoverage>=0&&minCoverage<=1,'缺少有效的复测条件。')
  function locked(){return new Set([...protect(run),...run.audit?.locked??[]])}
  function verify(){
    signal.throwIfAborted()
    insist(run.status==='review'&&!run.manual&&!locked().has(key),'请选择未锁定的待审草稿构件。',409)
    insist(run.draftHash===baseHash&&digestFile(editable)===baseHash&&store.source(project)===source&&
      digestFile(sample)===sampleHash&&digestFile(mesh)===meshHash&&(!base||digestFile(base)===baseDigest)&&
      run.elements.some(e=>e.key===key&&e.kind===kind&&e.modelId===modelId)&&
      Number(settings?.tolerance)===tolerance&&Number(settings?.minCoverage)===minCoverage,
      '工程、测量范围或草稿内容已变化，请重新开始试验。',409)
  }
  verify()
  const bytes=readFileSync(sample)
  insist(bytes.length===samples*16,'区域采样长度与记录不符。')
  const raw=new Float32Array(bytes.buffer,bytes.byteOffset,bytes.length/4)
  const origin=[0,1,2].map(i=>(box[i]+box[i+3])/2)
  const points=new Float32Array(samples*3)
  for(let i=0;i<samples;i++)for(let j=0;j<3;j++)points[3*i+j]=raw[4*i+j]-origin[j]

  const priorKeys=Object.fromEntries(run.elements.map(e=>[e.modelId,e.key]))
  async function open(worker:Native,folder:string){
    const {candidates}=await worker.call<Geometry>({op:'open',source,dir:folder,base,editable,priorKeys,refine:true,sample:false})
    const selected=candidates.find(c=>c.key===key&&c.id===modelId&&c.kind===kind)
    insist(selected,'原生草稿与所选构件不匹配。')
    return {selected,host:candidates.find(c=>c.key===selected.hostKey)}
  }
  // Re-read the actual edited geometry. Detection receipts may predate a repair.
  async function readGeometry(){
    const folder=mkdtempSync(join(tmpdir(),'lapin-read-geometry-'))
    const worker=new Native(signal)
    try{return await open(worker,folder)}
    finally{worker.close();rmdirSync(folder)}
  }
  const {selected,host}=await readGeometry()
  verify()
  if(kind==='window'||kind==='door')insist(selected.frameDepth!=null,'仅支持有框门窗。')
  const input={kind,target:localGeometry(selected,origin),host:host?localGeometry(host,origin):undefined,
    box:box.map((n,i)=>rounded(n-origin[i%3])),tolerance,minCoverage,
    baseline:{p95:target.p95,coverage:target.coverage,mean:target.mean,within:target.within}}
  async function trial(folder:string,actions:unknown,abort:AbortSignal):Promise<EngineeringTrial>{
    const stop=AbortSignal.any([signal,abort])
    stop.throwIfAborted()
    verify()
    insist(isAbsolute(folder),'试算需要独立的绝对路径。')
    mkdirSync(folder)
    const result:EngineeringTrial={status:'rejected',reason:''}
    let worker:Native|undefined
    let patch:Record<string,number>|undefined
    try{
      patch=engineeringPatch(kind,actions,origin[2])
      worker=new Native(stop)
      await open(worker,folder)
      const revised=await worker.call<Geometry>({op:'repair',edits:{[key]:patch}})
      writeJson(join(folder,'build.json'),revised)
      const check=await worker.call<{elements:Built[]}>({op:'check',tolerance})
      writeJson(join(folder,'deviation.json'),check)
      const next=check.elements.map(e=>{
        const c=revised.candidates.find(a=>a.key===e.key&&a.id===e.id)
        const prior=run.elements.find(a=>a.key===e.key)
        insist(c&&prior,'试算构件身份不一致。')
        return evaluate({...c,confidence:prior.confidence,single:prior.single||c.single},e,settings!,run.changes[e.key])
      })
      verifyIdentity(run.elements,next)
      writeJson(join(folder,'review.json'),next)
      const {p95,mean,within,coverage}=next.find(e=>e.key===key)!
      Object.assign(result,{p95,mean,within,coverage})
      const saved=await worker.call<{verified:boolean}>({op:'save'})
      insist(saved.verified,'原生模型或 IFC 未能重开。')
      const subset=new Set([key])
      const pairs=compareMeshes(raw,readMeshes(dir),readMeshes(folder),subset,subset,tolerance)
      result.paired=pairs.get(key)
      insist(result.paired&&pairs.size===1,'试算改变了所选范围之外的构件表面。')
      const decision=assess(run.elements,next,subset,pairs,locked())
      insist(!decision.regressions.length,decision.regressions.join('。'))
      insist(p95!=null&&p95<=tolerance&&coverage!=null&&coverage>=minCoverage,'目标未达到原生复测要求。')
      insist(decision.accepted,decision.reasons.join('。'))
      result.hash=digestFile(join(folder,'draft.lapin'))
      result.ifcHash=digestFile(join(folder,'draft.ifc'))
      result.meshHash=digestFile(join(folder,'mesh.json'))
      result.status='ready'
      result.reason=decision.reasons.join('。')+'。已重开原生模型与 IFC，等待人工审查。'
    }catch(e){
      stop.throwIfAborted()
      result.reason=(e as Error).message.slice(0,350)
    }finally{worker?.close()}
    stop.throwIfAborted()
    verify()
    writeJson(join(folder,'engineering.json'),{...result,baseHash,key,kind,patch})
    return result
  }
  return {input,points,verify,trial}
}
