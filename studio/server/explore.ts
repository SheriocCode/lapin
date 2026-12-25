import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Discovery } from '../../ui/src/modules/scan/production/autonomy.ts'
import type { Candidate, ReviewItem, Run } from '../../ui/src/modules/scan/production/types.ts'
import { Native } from './native.ts'
import { compareMeshes, explainOpening, readMeshes } from './paired.ts'
import { insist } from './policy.ts'
import { assess, verifyIdentity } from './quality.ts'
import type { Built } from './quality.ts'
import { digestFile, writeJson } from './store.ts'

interface Explore {
  worker:Native
  run:Run
  wallKeys:string[]
  source:string
  base?:string
  dir:string
  points:Float32Array
  signal:AbortSignal
  tolerance:number
  checkpoint:()=>Promise<void>
  update:(message:string)=>void
  measure:(candidates:Candidate[],data:{elements:Built[]})=>ReviewItem[]
}
export const alternative=(dir:string,key:string)=>{
  insist(/^O[0-9]{3,6}$/.test(key),'洞口方案编号无效。')
  return join(dir,'audit','opening-'+key)
}

export function openingKey(keys:Set<string>) {
  let i=1
  while(i<100000) {
    const key='O'+String(i++).padStart(3,'0')
    if(!keys.has(key)) {
      keys.add(key)
      return key
    }
  }
  throw new Error('洞口编号超出范围')
}

// Inspect negative space after fitting the surfaces. Discovery is a separate
// question from adjusting an existing wall. An added opening always remains
// outside the submitted model until a human explicitly requests a new draft.
export async function exploreWalls(context:Explore) {
  const {worker,run:r,dir,source,base,wallKeys,tolerance,signal,points,checkpoint,update,measure}=context
  const a=r.audit!
  if(a.stopRequested||!wallKeys.length)return
  const keys=new Set([...r.elements,...r.skipped].map(e=>e.key))
  const locked=new Set(a.locked)
  const ids=Object.fromEntries(r.elements.map(e=>[e.modelId,e.key]))
  a.discoveries=[]
  a.wallsExplored=0
  a.exploredOn=digestFile(join(dir,'draft.lapin'))
  for(let i=0;i<wallKeys.length&&!a.stopRequested;i+=8){
    await checkpoint()
    if(a.stopRequested)break
    const batch=wallKeys.slice(i,i+8)
    update('检查墙面连续性和漏检洞口 · '+(i+1)+'–'+(i+batch.length)+' / '+wallKeys.length)
    const result=await worker.call<{discoveries:Discovery[]}>({op:'discover',keys:batch,tolerance})
    for(const d of result.discoveries) {
      insist(batch.includes(d.hostKey)&&[d.along,d.width,d.bottom,d.head,d.strength].every(Number.isFinite) &&
        d.width>0 && d.head>d.bottom && d.along>0 && d.strength>=0 && d.strength<=1,'洞口证据与宿主不一致')
      a.discoveries.push({...d,key:openingKey(keys),status:'found'})
    }
    a.wallsExplored+=batch.length
  }
  const candidates=a.discoveries.slice().sort((a,b)=>b.strength-a.strength)
  let tried=0
  for(const d of candidates){
    if(locked.has(d.hostKey)||d.relatedKeys.some(key=>locked.has(key))){
      d.reason='宿主或邻接构件有人工批注，保留取证结果。'
      continue
    }
    if(d.strength<.7||tried>=2||a.stopRequested){
      d.reason=d.strength<.7?'洞壁与门楣证据不足，保留为线索。':'未继续试建，保留为线索。'
      continue
    }
    await checkpoint()
    if(a.stopRequested)break
    d.status='testing'
    update('在独立副本中试建 '+d.hostKey+' 上的洞口 '+d.key)
    const folder=alternative(dir,d.key)
    mkdirSync(folder,{recursive:true})
    const trial=new Native(signal)
    tried++
    try {
      const editable=join(dir,'draft.lapin')
      insist(digestFile(editable)===a.exploredOn,'试建前的模型已发生变化')
      await trial.call({op:'open',dir:folder,editable,source,base,refine:true,priorKeys:ids,sample:false})
      const {key,hostKey,along,width,bottom,head}=d
      const opened=await trial.call<{candidates:Candidate[];elements:Built[]}>({op:'proposeOpening',key,hostKey,along,width,bottom,head})
      writeJson(join(folder,'build.json'),opened)
      const added=opened.candidates.find(e=>e.key===key)
      insist(added?.kind==='opening' && added.hostKey===hostKey && added.proposal && !ids[added.id],'新增洞口缺少正确的宿主或标识')
      d.modelId=added.id
      const check=await trial.call<{elements:Built[]}>({op:'check',tolerance})
      insist(check.elements.length===r.elements.length+1&&check.elements.some(e=>e.key===key&&e.id===added.id),'洞口试建数量不符')
      writeJson(join(folder,'deviation.json'),check)
      const after=measure(opened.candidates,{elements:check.elements.filter(e=>e.key!==key)})
      verifyIdentity(r.elements,after)
      const saved=await trial.call<{verified:boolean}>({op:'save'})
      insist(saved.verified,'洞口方案未通过工程重开校验')
      const mesh=readMeshes(folder)
      insist(mesh.some(m=>m.key===key&&m.id===added.id),'新开洞口缺少审查几何')
      const host=new Set([hostKey])
      const original=readMeshes(dir)
      const pairs=compareMeshes(points,original,mesh.filter(m=>m.key!==key),host,host,tolerance)
      const result=assess(r.elements,after,host,pairs,locked)
      d.comparisons=result.comparisons
      d.hash=digestFile(join(folder,'draft.lapin'))
      d.status=result.regressions.length?'blocked':'ready'
      d.reason=result.regressions.length?result.regressions.join('。'):'宿主对照及原生工程、IFC 重开校验通过。尚未加入保留稿。'
      if(result.regressions.length){
        update('追查 '+hostKey+' 偏差点与其他构件的关系')
        const cross=explainOpening(points,original,mesh,hostKey,tolerance)
        d.crossCheck=cross
        const pair=cross.assembly
        const originalWall=r.elements.find(e=>e.key===hostKey)!
        const wall=after.find(e=>e.key===hostKey)!
        // A discrepancy is *never* an automatic pass. The explicit human route
        // can create a draft only when the competing explanation is supported.
        if(cross.changed>=40 && cross.supported>=.9*cross.changed && pair.count===pairs.get(hostKey)?.count &&
          pair.after.p95<=pair.before.p95+.002 && pair.after.mean<=pair.before.mean+.001 &&
          pair.after.within>=pair.before.within-.01 && (wall.p95??Infinity)<=tolerance &&
          (wall.coverage??0)>=(originalWall.coverage??0) && (wall.measured??0)>=(originalWall.measured??0) &&
          wall.issues.every(i=>originalWall.issues.includes(i)) &&
          result.regressions.every(reason=>reason.startsWith(hostKey+' ')) && !wall.overlapKeys?.length &&
          d.metrics.pairedFaces===true && Number(d.metrics.emptyCells)===Number(d.metrics.totalCells)){
          d.status='conflict'
        }
      }
    } catch(err) {
      signal.throwIfAborted()
      d.status='blocked'
      d.reason=(err as Error).message.slice(0,260)
    } finally { trial.close() }
  }
  update('已检查 '+a.wallsExplored+' 面墙 · '+a.discoveries.length+' 处新增线索')
}
