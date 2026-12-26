import { randomUUID } from 'node:crypto'
import { lstatSync, realpathSync } from 'node:fs'
import { mkdir, realpath, rmdir, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { DirectDraft, Project } from '../../ui/src/modules/scan/production/types.ts'
import { verifyOpenWorkingCopy } from '../editor/bridge.ts'
import { savedCopy, snapshotRevision } from './direct.ts'
import { localEngine, reopen, sha256 } from './directWorkspace.ts'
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
    store.source(p)
    if(latest){
      store.publishedFile(p,latest.number)
      insist(candidate.hash!==latest.digest,'本稿与最新正式版相同。',409)
    }
    const seen=new Set([candidate.id])
    while(current.d.revision){
      const child:DirectDraft=current.d
      const revision=current.d.revision
      checkFile(join(dirname(current.file),'base.lapin'),revision.hash)
      insist(!seen.has(revision.id),'修订来源形成循环，已停止合入。',409)
      seen.add(revision.id)
      ancestorId=revision.id
      current=savedCopy(store,p,revision.id)
      insist(current.d.sourceHash===candidate.sourceHash,'修订来源的点云不一致。',409)
      if(child===candidate&&current.d.review?.decision==='rejected')
        insist(current.d.review.hash!==candidate.hash,'此稿与被退回的来源稿相同，请修改后再提交。',409)
      if(child.checkpoint)insist(current.d.hash===revision.hash,'人工修改的原稿已变化。',409)
      insist(current.hash===(child.checkpoint?child.hash:revision.hash),'来源副本有后续编辑，请从该副本继续修订。',409)
      if(latest&&current.d.hash===latest.digest)return {base}
    }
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

async function checkSource(store:Store,p:Project,d:DirectDraft,signal:AbortSignal) {
  insist(d.sourceHash&&await sha256(store.source(p),signal)===d.sourceHash,'点云与交付时不一致。',409)
  store.source(p)
}

export async function reviewDirect(store:Store,p:Project,data:Record<string,unknown>,verify=verifyOpenWorkingCopy) {
  return exclusive(store,async()=>{
    insist(data.decision==='accept'||data.decision==='reject','请选择合入或退回。')
    const accept=data.decision==='accept'
    const {file,d,note,hash}=input(store,p,data)
    insist(hash===d.hash,'当前工作副本与交付稿不同，请先创建新稿。',409)
    if(accept)await checkSource(store,p,d,AbortSignal.timeout(120000))
    await verify(file)
    // No await after this point. Both review paths share a single version head.
    const current=savedCopy(store,p,d.id)
    insist(current.d===d&&current.hash===hash&&!d.review,'审查状态或工作副本已变化。',409)
    insist((p.versions.at(-1)?.number??0)===data.base,'正式版本已更新，请刷新并重新审查。',409)
    const review:NonNullable<DirectDraft['review']>={decision:accept?'accepted':'rejected',hash,time:Date.now(),note}
    if(accept){
      const {base,blocked}=reviewState(store,p,d.id)
      if(blocked)throw new Problem(blocked,409)
      const number=store.stageVersion(p,base,join(dirname(file),'draft.lapin'),hash)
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
    insist(d.hash&&hash!==d.hash,'本稿没有已保存的新修改。',409)
    await checks.verify(file)
    const id=randomUUID(),started=Date.now()
    const root=dirname(dirname(file)),dir=join(root,id)
    const expected=join(realpathSync.native(store.dir),'projects',p.id,'direct',id)
    const signal=AbortSignal.timeout(180000)
    await mkdir(dir)
    try {
      insist(realpathSync.native(dir)===expected,'工作目录无效。',409)
      await snapshotRevision(join(dirname(file),'draft.lapin'),join(dir,'base.lapin'),d.hash,signal)
      await snapshotRevision(file,join(dir,'draft.lapin'),hash,signal)
      const elements=await checks.checkNative(dir,signal)
      await checkSource(store,p,d,signal)
      await checks.verify(file)
      signal.throwIfAborted()
      const saved=savedCopy(store,p,d.id)
      insist(saved.d===d&&saved.hash===hash&&realpathSync.native(dir)===expected,'保存期间工程已变化，请重新确认。',409)
      checkFile(join(dir,'base.lapin'),d.hash)
      checkFile(join(dir,'draft.lapin'),hash)
      const result:DirectDraft={
        id,status:'ready',started,ended:Date.now(),checkpoint:true,commands:0,goal:note,
        hash,elements,sourceHash:d.sourceHash,context:d.context,scanInput:d.scanInput,
        revision:{id:d.id,hash:d.hash,view:'3d',selection:[]}
      }
      p.direct!.unshift(result)
      try {store.persist()} catch(error){p.direct!.shift();throw error}
      return id
    } catch(error) {
      if(await realpath(dir).catch(()=>undefined)===expected){
        for(const name of ['base.lapin','draft.lapin','query.json','result.json'])await unlink(join(dir,name)).catch(()=>{})
        await rmdir(dir).catch(()=>{})
      }
      if(error instanceof Problem)throw error
      throw new Problem('未能保存并重开人工修改，请检查本机工程后重试。',409)
    }
  })
}
