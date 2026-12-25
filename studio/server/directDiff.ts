import { lstatSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import type { Project } from '../../ui/src/modules/scan/production/types.ts'
import { deployment } from '../editor/bridge.ts'
import { savedCopy } from './direct.ts'
import { sha256 } from './directWorkspace.ts'
import { Native } from './native.ts'
import { insist, Problem } from './policy.ts'
import type { Store } from './store.ts'

type Change = { id:string; name:string; type:string; geometryOnly?:boolean }
type Counts = { added:number; removed:number; changed:number }
type Comparison = {
  added: Change[]; removed: Change[]; changed: Change[]
  views: { id:string; name:string; change:'added'|'changed'|'removed'; previousName?:string|null }[]
  relations: Counts; metadata: Counts
  preview?: { id:string; positions:number[]; indices:number[] }[] | null
}

type Snapshot = { id:string; name:'draft.lapin'|'base.lapin'; hash:string }

// Compare the selected deliveries themselves. A revision's base may include
// manual edits that were never present in the earlier delivery.
export async function directCompare(store:Store,p:Project,before:unknown,after:unknown):Promise<Comparison> {
  insist(before!==after,'请选择两份不同的稿件。')
  function delivery(id:unknown){
    const d=p.direct?.find(x=>x.id===id)
    insist(d?.status==='ready' && d.hash && d.sourceHash && /^[a-f0-9]{64}$/.test(d.sourceHash),
      '请选择本项目已核验的交付稿。',409)
    return {id:d.id,name:'draft.lapin' as const,hash:d.hash,sourceHash:d.sourceHash}
  }
  const left=delivery(before),right=delivery(after)
  insist(left.sourceHash===right.sourceHash,'两稿对应的点云不同，无法直接比对。',409)
  return compare(store,p,left,right)
}

// Keep the frozen delivery comparison separate from any later source edits.
export async function directDiff(store:Store,p:Project,id:unknown,mode:'delivery'|'source'='delivery'):Promise<Comparison> {
  const d=p.direct?.find(x=>x.id===id)
  insist(d?.status==='ready' && d.hash && d.revision?.hash && /^[\w-]+$/.test(d.id),
    '该记录没有可比对的修订稿。',409)
  const draft:Snapshot={id:d.id,name:'draft.lapin',hash:d.hash}
  const base:Snapshot={id:d.id,name:'base.lapin',hash:d.revision.hash}
  if(mode==='source')return compare(store,p,d.checkpoint?draft:base,{workingId:d.revision.id})
  return compare(store,p,base,draft)
}

async function compare(store:Store,p:Project,left:Snapshot,right:Snapshot|{workingId:string}):Promise<Comparison> {
  const signal=AbortSignal.timeout(120000)
  async function snapshot({id,name,hash}:Snapshot) {
    insist(/^[\w-]{1,96}$/.test(id),'稿件编号无效。',409)
    const dir=join(store.projectDir(p),'direct',id)
    insist(realpathSync.native(dir)===join(realpathSync.native(store.dir),'projects',p.id,'direct',id),
      '工作目录无效。',409)
    const path=join(dir,name)
    const stat=lstatSync(path,{throwIfNoEntry:false})
    insist(stat?.isFile() && stat.nlink===1 && stat.size>0 && stat.size<512*1024*1024 &&
      await sha256(path,signal)===hash,'比对所需的原稿缺失或已变化。',409)
    return {file:path,hash}
  }
  let worker:Native|undefined
  try {
    const {file:before,hash:beforeHash}=await snapshot(left)
    const {file:after,hash:afterHash}='workingId' in right?savedCopy(store,p,right.workingId):await snapshot(right)
    const engine=deployment()
    insist(engine,'未找到本机 Lapin 引擎。',503)
    worker=new Native(signal)
    return await worker.call<Comparison>({op:'directDiff',before,after,preview:!('workingId' in right),
      beforeHash,afterHash,product:engine.product,modules:engine.modules})
  } catch(error) {
    if(error instanceof Problem) throw error
    throw new Problem(signal.aborted?'原生比对超时，请稍后再试。':'无法读取修订前后的原生模型，请检查文件和引擎版本。',409)
  } finally { worker?.close() }
}
