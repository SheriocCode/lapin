import { randomUUID } from 'node:crypto'
import { sampleFrame } from '../../ui/src/modules/scan/production/surveyPlacement.ts'
import { carryPending } from './fieldLineage.ts'
import { constants,copyFileSync,lstatSync, realpathSync, unlinkSync } from 'node:fs'
import { mkdir, realpath, rmdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { DirectDraft, FieldMark, Project } from '../../ui/src/modules/scan/production/types.ts'
import { getWorkingFile, verifyOpenWorkingCopy } from '../editor/bridge.ts'
import { savedCopy, snapshotRevision } from './direct.ts'
import { isDeepStrictEqual } from 'node:util'
import { verifyDraftInputs } from './scanInputs.ts'
import { localEngine, reopen } from './directWorkspace.ts'
import { insist, Problem, string } from './policy.ts'
import { digestFile, type Store } from './store.ts'

const busy=new WeakSet<Store>()
export function reviewBusy(store:Store){return busy.has(store)}

async function exclusive<T>(store:Store,action:()=>Promise<T>) {
  insist(!reviewBusy(store),'正在核验工程，请稍后重试。',409)
  busy.add(store)
  try {return await action()} finally {busy.delete(store)}
}

type ReviewState={base:number;blocked?:string;ancestorId?:string}

function checkFile(file:string,hash:string) {
  const stat=lstatSync(file,{throwIfNoEntry:false})
  insist(stat?.isFile()&&stat.nlink===1&&digestFile(file)===hash,'审查基线缺失或已变更，请重新核对。',409)
}

// Compare each parent to the bytes actually used for its child. A checkpoint
// compares against the parent's delivery but contains the parent's manual save.
// The current formal version is the boundary, even after an export/reimport.
export function reviewState(store:Store,p:Project,id:unknown):ReviewState {
  const latest=p.versions.at(-1)
  const base=latest?.number??0
  let ancestorId:string|undefined
  try {
    let current=savedCopy(store,p,id)
    const candidate=current.d
    insist(!candidate.review,'此稿已有审查结论。',409)
    insist(current.hash===candidate.hash,'副本有后续编辑，请先将已保存修改创建为新稿。',409)
    insist(candidate.sourceHash&&candidate.elements&&candidate.elements>0,'缺少原生核验记录。',409)

    if(latest){
      store.publishedFile(p,latest.number)
      insist(candidate.hash!==latest.digest,'本稿与最新正式版相同。',409)
    }
    const seen=new Set([candidate.id])
    while(current.d.revision){
      const child:DirectDraft=current.d
      const revision=current.d.revision
      checkFile(join(current.dir,'base.lapin'),revision.hash)
      insist(!seen.has(revision.id),'修订来源形成循环，已停止合入。',409)
      seen.add(revision.id)
      ancestorId=revision.id
      current=savedCopy(store,p,revision.id)
      insist(current.d.sourceHash===candidate.sourceHash,'修订来源的点云不一致。',409)
      if(child.checkpoint||(current.d.inputSnapshot?.items.length??0)>1)
        insist(isDeepStrictEqual(current.d.inputSnapshot,child.inputSnapshot),'修订来源的资料清单不一致。',409)
      if(child===candidate&&current.d.review?.decision==='rejected')
        insist(current.d.review.hash!==candidate.hash,'此稿与被退回的来源稿相同，请修改后再提交。',409)
      if(child.checkpoint)insist(current.d.hash===revision.hash,'人工修改的原稿已变化。',409)
      insist(current.hash===(child.checkpoint?child.hash:revision.hash),'来源副本有后续编辑，请从该副本继续修订。',409)
      if(latest&&current.d.hash===latest.digest)return {base}
    }
    if(current.d.baseVersion===base)return {base}
    if(latest)return {base,ancestorId:latest.directId,blocked:'本稿未基于最新正式版，请从最新版继续修订。'}
    return {base}
  } catch(error) {
    return {base,ancestorId,blocked:error instanceof Problem?error.message:'无法核对交付稿、来源或正式文件。'}
  }
}

function input(store:Store,p:Project,data:Record<string,unknown>) {
  insist(data.confirm===true,'请先确认本次操作。',403)
  const note=string(data.note,1000,'说明')
  const saved=savedCopy(store,p,data.id)
  insist(saved.hash===data.hash,'工作副本已变化，请刷新并重新确认。',409)
  return {...saved,note}
}

// Bind observations to the exact open delivery. They do not change the model,
// constitute approval or flow into the prompt for a later commission.
export async function reviewStation(store:Store,p:Project,data:Record<string,unknown>,verify=verifyOpenWorkingCopy) {
  return exclusive(store,async()=>{
    const {d,file,hash}=savedCopy(store,p,data.id)
    const {source,state,revision}=data
    insist(data.project===p.id&&hash===d.hash&&hash===data.hash&&!d.review,'稿件已变化，请重新核对。',409)
    insist(state==='checked'||state==='issue'||state==='pending','请选择核对结果。')
    insist(typeof data.note==='string'&&data.note.length<=500,'说明最多 500 字。')
    const note=data.note.trim()
    insist(state!=='issue'||note,'请填写要复核的问题。')
    const item=d.inputSnapshot?.items.find(s=>s.id===source)
    insist(item&&d.survey?.stations.some(row=>row.source===source),'本站不属于本稿。',409)
    const selected=d.inputSnapshot!.items.filter(s=>s.id===source||s.id===p.id)
    const view=store.surveyView(p,d)
    insist(selected.every(s=>view.matchingSources?.includes(s.id)),'站点来源已变化，请先核对资料。',409)
    const recheck=await verifyDraftInputs(store,p,{sourceHash:d.sourceHash,
      inputSnapshot:{...d.inputSnapshot!,items:selected}},AbortSignal.timeout(120000))
    await verify(file)
    recheck()
    const current=savedCopy(store,p,d.id)
    insist(current.d===d&&!d.review&&current.hash===hash,'稿件已变化，请重新核对。',409)
    const before=d.stationReview
    const old=before?.find(r=>r.source===source)
    insist((old?.revision??null)===revision,'本站已有新记录，请刷新后再修改。',409)
    const entry:NonNullable<DirectDraft['stationReview']>[number]={
      source:item.id,state,note,time:Date.now(),revision:randomUUID()
    }
    d.stationReview=[...before?.filter(r=>r.source!==source)??[],entry]
    try {store.persist()} catch(error){d.stationReview=before;throw error}
    return entry
  })
}

function position(value:unknown):FieldMark['point'] {
  insist(Array.isArray(value)&&value.length===3&&value.every(n=>Number.isFinite(n)&&Math.abs(n)<1e10),'无效的现场位置。')
  return [value[0],value[1],value[2]]
}

function readMark(p:Project,d:DirectDraft,data:Record<string,unknown>):FieldMark {
  const {source,note,selection}=data
  insist(typeof note==='string'&&note.trim()&&note.length<=500,'请填写不超过 500 字的修改意见。')
  const sample=data.sample!==undefined&&typeof source==='string'?sampleFrame(p,d,source):undefined
  if(data.sample!==undefined){
    insist(sample&&isDeepStrictEqual(data.sample,sample)&&Array.isArray(selection)&&!selection.length,'扫描来源或定位已变化，请重新选点。',409)
  }
  insist(source===undefined||typeof source==='string'&&(sample||d.survey?.stations.some(s=>s.source===source)),'站点与本稿不符。')
  insist(Array.isArray(selection)&&selection.length<=100&&selection.every(id=>typeof id==='string'&&id.length>0&&id.length<=128),'请选择至多 100 个构件。')
  return {id:randomUUID(),revision:randomUUID(),time:Date.now(),source,...(sample?{sample}:{}),note:note.trim(),selection:[...selection],
    resolved:false,...readScene(data)}
}

export function readScene(data:Record<string,unknown>){
  const v=data.view as FieldMark['view']
  insist(v&&[v.azimuth,v.pitch,v.distance,v.fov,v.zoom].every(n=>Number.isFinite(n)&&Math.abs(n)<1e10)&&
    v.distance>0&&v.fov>0&&v.fov<Math.PI&&v.zoom>0&&typeof v.ortho==='boolean'&&typeof v.twoPoint==='boolean','无效的三维视角。')
  const box=data.cut as FieldMark['cut']
  let cut:FieldMark['cut']
  if(box){
    const min=position(box.min),max=position(box.max)
    insist(min.every((n,i)=>n<max[i])&&Number.isFinite(box.rot)&&typeof box.hidden==='boolean','无效的剖切范围。')
    cut={min,max,rot:box.rot,hidden:box.hidden}
  }
  return {point:position(data.point),...(cut?{cut}:{}),view:{azimuth:v.azimuth,pitch:v.pitch,distance:v.distance,
      fov:v.fov,zoom:v.zoom,ortho:v.ortho,twoPoint:v.twoPoint,target:position(v.target)}}
}

export async function markField(store:Store,p:Project,data:Record<string,unknown>,verify=verifyOpenWorkingCopy){
  return exclusive(store,async()=>{
    const {d,file,hash}=savedCopy(store,p,data.id)
    insist(data.project===p.id&&hash===d.hash&&hash===data.hash&&!d.review,'请在未改动的待审稿中标记。',409)
    const before=d.marks
    if(data.inherit!==undefined){
      await verify(file)
      const current=savedCopy(store,p,d.id)
      insist(current.d===d&&!d.review&&current.hash===hash&&before===d.marks,'稿件已变化，请重新核对。',409)
      const copy={...d}
      const inherited=carryPending(p,copy)
      const parent=p.direct?.find(row=>row.id===d.revision?.id)
      const token=parent?.marks?.map(m=>m.revision).join('/')
      insist(inherited.length&&token===data.inherit,'来源意见已变化，请刷新后重试。',409)
      d.marks=copy.marks
      try{store.persist()}catch(error){d.marks=before;throw error}
      return inherited[0]
    }
    const old=before?.find(m=>m.id===data.mark)
    if(data.mark!==undefined)insist(old&&old.revision===data.revision&&typeof data.resolved==='boolean','意见已变化，请刷新。',409)
    const mark=old?{...old,resolved:data.resolved as boolean,revision:randomUUID()}:readMark(p,store.surveyView(p,d),data)
    const inputs=d.inputSnapshot
    const check=!old&&mark.sample?await verifyDraftInputs(store,p,{sourceHash:d.sourceHash,
      inputSnapshot:inputs&&{...inputs,items:inputs.items.filter(i=>i.id===p.id||i.id===mark.source)}},
      AbortSignal.timeout(120000)):undefined
    await verify(file)
    check?.()
    const current=savedCopy(store,p,d.id)
    insist(current.d===d&&!d.review&&current.hash===hash&&before===d.marks,'稿件已变化，请重新核对。',409)
    if(!old&&mark.sample)insist(isDeepStrictEqual(mark.sample,sampleFrame(p,store.surveyView(p,d),mark.source!)),'扫描来源已变化，请重新选点。',409)
    d.marks=old?before!.map(m=>m===old?mark:m):[...before??[],mark]
    try{store.persist()}catch(error){d.marks=before;throw error}
    return mark
  })
}

export async function reviewDirect(store:Store,p:Project,data:Record<string,unknown>,verify=verifyOpenWorkingCopy) {
  return exclusive(store,async()=>{
    insist(data.decision==='accept'||data.decision==='reject','请选择合入或退回。')
    const accept=data.decision==='accept'
    const candidate=p.direct?.find(d=>d.id===data.id)
    const observations=candidate?.stationReview?.map(row=>row.revision).join('/')
    insist(candidate?.marks?.map(m=>m.revision).join('/')===data.marks,'现场意见已变化，请重新审查。',409)
    insist(observations===data.observations,'逐站记录已更新，请重新审查。',409)
    const {file,d,note,hash}=input(store,p,data)
    insist(hash===d.hash,'当前工作副本与交付稿不同，请先创建新稿。',409)
    await verify(file)
    // No await after this point. Both review paths share a single version head.
    const current=savedCopy(store,p,d.id)
    insist(current.d===d&&current.hash===hash&&!d.review,'审查状态或工作副本已变化。',409)
    insist((p.versions.at(-1)?.number??0)===data.base,'正式版本已更新，请刷新并重新审查。',409)
    const review:NonNullable<DirectDraft['review']>={decision:accept?'accepted':'rejected',hash,time:Date.now(),note}
    if(accept){
      const {base,blocked}=reviewState(store,p,d.id)
      if(blocked)throw new Problem(blocked,409)
      const number=store.stageVersion(p,base,join(current.dir,'draft.lapin'),hash)
      review.version=number
      p.versions.push({number,runId:'direct:'+d.id,directId:d.id,digest:hash,time:review.time,count:d.elements!})
    }
    d.review=review
    try {store.persist()} catch(error){
      delete d.review
      if(accept)p.versions.pop()
      throw error
    }
    return review
  })
}

async function checkNative(dir:string,signal:AbortSignal){
  const config=localEngine()
  insist(config,'未找到本机 Lapin 引擎。',503)
  return reopen(config,dir,signal)
}

const runtime={verify:verifyOpenWorkingCopy,checkNative}
export async function checkpointDirect(store:Store,p:Project,data:Record<string,unknown>,checks=runtime) {
  return exclusive(store,async()=>{
    const {file,d,hash,note}=input(store,p,data)
    const publish=data.commit===true
    const base=p.versions.at(-1)?.number??0
    const marks=d.marks?.map(m=>m.revision).join('/')
    if(publish)insist(base===data.base&&marks===data.marks,'版本或意见已变化，请重新核对。',409)
    insist(d.hash&&hash!==d.hash,'本稿没有已保存的新修改。',409)
    await checks.verify(file)
    const id=randomUUID(),started=Date.now()
    const root=join(store.projectDir(p),'direct'),dir=join(root,id)
    const expected=join(realpathSync.native(store.dir),'projects',p.id,'direct',id)
    const signal=AbortSignal.timeout(180000)
    await mkdir(dir)
    try {
      insist(realpathSync.native(dir)===expected,'工作目录无效。',409)
      await snapshotRevision(join(root,d.id,'draft.lapin'),join(dir,'base.lapin'),d.hash,signal)
      await snapshotRevision(file,join(dir,'draft.lapin'),hash,signal)
      const elements=await checks.checkNative(dir,signal)
      await checks.verify(file)
      signal.throwIfAborted()
      const saved=savedCopy(store,p,d.id)
      insist(saved.d===d&&saved.hash===hash&&realpathSync.native(dir)===expected,'保存期间工程已变化，请重新确认。',409)
      checkFile(join(dir,'base.lapin'),d.hash)
      checkFile(join(dir,'draft.lapin'),hash)
      const result:DirectDraft={
        id,status:'ready',started,ended:Date.now(),checkpoint:true,commands:0,goal:note,
        hash,elements,sourceHash:d.sourceHash,context:d.context,scanInput:d.scanInput,inputSnapshot:structuredClone(d.inputSnapshot),
        survey:structuredClone(d.survey),
        revision:{id:d.id,hash:d.hash,view:'3d',selection:[]}
      }
      carryPending(p,result)
      p.direct!.unshift(result)
      // Only the confirmed commit publishes a new snapshot. The editor stays on its
      // original file until validation and persistence both succeed.
      let published:string|undefined
      const binding=d.modelFile
      let archive:string|undefined
      try {
        if(publish){
          insist((p.versions.at(-1)?.number??0)===base&&d.marks?.map(m=>m.revision).join('/')===marks,'版本或意见已变化，请重新核对。',409)
          if(binding&&store.storage.project){
            // A commit freezes the previous edit state, keeping the visible document in place.
            const previous=join(saved.dir,'working.lapin')
            copyFileSync(file,previous,constants.COPYFILE_EXCL)
            archive=previous
            checkFile(previous,hash)
            result.modelFile=binding
            delete d.modelFile
          }else getWorkingFile(dir,true)
          const {blocked}=reviewState(store,p,id)
          if(blocked)throw new Problem(blocked,409)
          const output=store.versionFile(p,base+1)
          const exists=lstatSync(output,{throwIfNoEntry:false})
          const version=store.stageVersion(p,base,join(dir,'draft.lapin'),hash)
          if(!exists)published=output
          result.review={decision:'accepted',hash,time:Date.now(),note,version}
          p.versions.push({number:version,runId:'direct:'+id,directId:id,digest:hash,time:result.review.time,count:elements})
        }
        store.persist()
      } catch(error){
        if(p.versions.at(-1)?.directId===id)p.versions.pop()
        p.direct!.shift()
        if(binding)d.modelFile=binding
        if(archive)unlinkSync(archive)
        if(published)unlinkSync(published)
        throw error
      }
      return id
    } catch(error) {
      if(await realpath(dir).catch(()=>undefined)===expected){
        for(const name of ['base.lapin','draft.lapin','working.lapin','query.json','result.json'])await unlink(join(dir,name)).catch(()=>{})
        await rmdir(dir).catch(()=>{})
      }
      if(error instanceof Problem)throw error
      throw new Problem('未能保存并重开人工修改，请检查本机工程后重试。',409)
    }
  })
}
