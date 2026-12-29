import { verifyDraftInputs } from './scanInputs.ts'
import { randomUUID } from 'node:crypto'
import { carryPending } from './fieldLineage.ts'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { mkdir, rmdir, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import type { DirectDraft, Project } from '../../ui/src/modules/scan/production/types.ts'
import { snapshotRevision } from './direct.ts'
import { localEngine, reopen, sha256 } from './directWorkspace.ts'
import { insist, Problem } from './policy.ts'
import type { Store } from './store.ts'

const running=new WeakMap<Store,{attempt:DirectDraft; task:Promise<string>}>()
export function recoveryBusy(store:Store){return running.has(store)}

function independent(file:string,label:string,limit=512*1024*1024) {
  const stat=lstatSync(file,{throwIfNoEntry:false})
  insist(stat?.isFile() && stat.nlink===1 && stat.size>0 && stat.size<limit,
    label+'缺失、被链接或大小无效，无法恢复。',409)
}

// Old records predate the candidate digest. Only accept a server-created
// session directly under the local temp root, including Windows 8.3 aliases.
function legacySession(dir:string) {
  const pointer=join(dir,'workspace.txt')
  independent(pointer,'原执行记录',4096)
  const path=readFileSync(pointer,'utf8')
  const name=basename(path),temp=realpathSync.native(tmpdir())
  insist(isAbsolute(path)&&!/^[/\\]{2}/.test(path)&&/^lapin-[A-Za-z0-9]{6}$/.test(name)
    &&realpathSync.native(dirname(path))===temp,'原执行目录无效。',409)
  const base=join(temp,name)
  for(const path of [base,join(base,'work'),join(base,'input')])
    insist(lstatSync(path,{throwIfNoEntry:false})?.isDirectory()&&realpathSync.native(path)===path,
      '原执行目录已清理或被替换，无法恢复。',409)
  return base
}

async function restore(store:Store,p:Project,attempt:DirectDraft) {
  const started=Date.now(),id=randomUUID(),signal=AbortSignal.timeout(180000)
  const {revision,sourceHash,completion,candidateHash}=attempt
  const root=join(realpathSync.native(store.dir),'projects',p.id,'direct')
  const previous=join(root,attempt.id),target=join(root,id)
  let created=false
  try {
    insist(sourceHash&&/^[a-f0-9]{64}$/.test(sourceHash),'缺少原点云摘要，无法恢复。',409)
    insist(realpathSync.native(previous)===previous,'原执行目录不在本机项目内。',409)
    if(revision)insist(p.direct?.some(d=>d.id===revision.id&&d.status==='ready'&&d.sourceHash===sourceHash)
      &&/^[a-f0-9]{64}$/.test(revision.hash),'缺少对应的修订来源。',409)
    if(completion)insist(completion.completed&&!completion.failed&&Number.isInteger(completion.exitCode)
      &&candidateHash&&/^[a-f0-9]{64}$/.test(candidateHash),'没有完整的已核验候选文件。',409)
    else insist(!candidateHash&&(attempt.usage?.output??0)>0,'没有模型完成记录，不能恢复中间文件。',409)

    const engine=localEngine()
    insist(engine,'请安装匹配的本机 Lapin 引擎后再核验。',503)
    insist(completion || !store.storage.project,'独立工程只能恢复已核验的候选文件。',409)
    const legacy=completion?undefined:legacySession(previous)
    const frozen=join(previous,'draft.lapin')
    const candidate=legacy?join(legacy,'work','draft.lapin'):frozen
    const baseline=join(previous,'base.lapin')
    const copy=join(target,'draft.lapin')
    independent(candidate,'候选工程')
    const hash=candidateHash??await sha256(candidate,signal)
    async function check(file:string,expected:string,label:string,scan=false) {
      independent(file,label,scan?Infinity:undefined)
      insist(await sha256(file,signal)===expected,label+'与委托不符，不能恢复。',409)
    }
    // Never read the parent's working copy. The engineer may have saved
    // useful changes there after the fork, including during this check.
    async function verify() {
      insist(realpathSync.native(previous)===previous,'原执行目录已变化。',409)
      if(legacy){
        insist(legacySession(previous)===legacy,'原执行目录已变化。',409)
        await check(join(legacy,'input','scan.laz'),sourceHash!,'点云副本',true)
        if(revision)await check(join(legacy,'work','base.lapin'),revision.hash,'建模基线')
        if(lstatSync(frozen,{throwIfNoEntry:false}))await check(frozen,hash,'留存工程')
      }
      await verifyDraftInputs(store,p,attempt,signal)
      if(revision)await check(baseline,revision.hash,'冻结基线')
      await check(candidate,hash,'候选工程')
    }
    await verify()
    await mkdir(target)
    created=true
    insist(realpathSync.native(target)===target,'恢复目录无效。',409)
    if(revision)await snapshotRevision(baseline,join(target,'base.lapin'),revision.hash,signal)
    await snapshotRevision(candidate,copy,hash,signal)
    const elements=await reopen(engine,target,signal)
    await verify()
    insist(realpathSync.native(target)===target,'恢复目录已变化。',409)
    if(revision)await check(join(target,'base.lapin'),revision.hash,'恢复基线')
    await check(copy,hash,'恢复工程')
    signal.throwIfAborted()
    const drafts=p.direct
    insist(store.project(p.id)===p && drafts && drafts.includes(attempt) && attempt.status==='failed',
      '委托状态已变化，请刷新。',409)
    const restored:DirectDraft={
      id,started,ended:Date.now(),commands:0,status:'ready',elements,hash,sourceHash,inputSnapshot:structuredClone(attempt.inputSnapshot),baseVersion:attempt.baseVersion,
      recoveredFrom:attempt.id,goal:attempt.goal,context:attempt.context,revision:structuredClone(revision),
      message:'本机已核验点云与工程，并用 Lapin 重新打开。原执行记录与人工编辑均保留，请审查恢复稿。'
    }
    carryPending(p,restored)
    drafts.unshift(restored)
    try {store.persist()} catch(error){drafts.shift();throw error}
    return id
  } catch(error) {
    if(created&&lstatSync(target,{throwIfNoEntry:false})?.isDirectory()&&realpathSync.native(target)===target){
      for(const file of ['draft.lapin','base.lapin','query.json','result.json'])
        await unlink(join(target,file)).catch(()=>{})
      await rmdir(target).catch(()=>{})
    }
    if(error instanceof Problem)throw error
    throw new Problem(signal.aborted?'本机核验超时，未恢复。':'无法核验原执行目录或重开候选工程，原文件已保留。',409)
  }
}

export async function recoverDirect(store:Store,p:Project,data:Record<string,unknown>):Promise<string> {
  insist(data.confirm===true,'请先确认仅在本机核验并恢复。',403)
  insist(Object.keys(data).every(k=>['id','project','confirm'].includes(k))&&(!('project' in data)||data.project===p.id),
    '恢复只接受本项目的执行编号。')
  const d=p.direct?.find(x=>x.id===data.id)
  insist(d?.status==='failed'&&d.ended&&!d.imported&&!d.recoveredFrom&&/^[\w-]{1,96}$/.test(d.id)
    &&/^[a-f0-9]{20}$/.test(p.id)&&store.project(p.id)===p,'仅能恢复本项目已结束的失败委托。',409)
  const existing=p.direct?.find(x=>x.recoveredFrom===d.id&&x.status==='ready')
  if(existing)return existing.id
  const active=running.get(store)
  if(active){
    insist(active.attempt===d,'正在核验其他草稿，请稍后重试。',409)
    return active.task
  }
  const task=restore(store,p,d)
  running.set(store,{attempt:d,task})
  try{return await task}finally{running.delete(store)}
}
