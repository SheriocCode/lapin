import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Native } from './native.ts'
import { Store, digestFile, writeJson } from './store.ts'
import { insist, record } from './policy.ts'
import { shapeStats, trySlab } from './slabs.ts'
import { pairedScores, readMeshes } from './paired.ts'
import { executeCode, replaceEdge, type LabFocus } from './labCode.ts'
import type { LabReport, LabEntry, LabLanguage } from './labReport.ts'
import type { Run, ReviewItem } from '../../ui/src/modules/scan/production/types.ts'

const read=(p:string)=>JSON.parse(readFileSync(p,'utf8'))
const round=(n:number)=>Math.round(n*1e6)/1e6
const metrics=({p95,coverage,mean,within}:ReviewItem)=>({p95,coverage,mean,within})

// Restrict the result channel to a bounded numeric summary. No host paths,
// model identifiers, raw buffers, arbitrary logs or exception strings.
export function statistics(value:unknown){
  insist(record(value)&&Object.keys(value).length<=32,'stats 需要 ≤32 个指标')
  let size=0
  const number=(v:unknown)=>{
    insist(++size<=256&&typeof v==='number'&&Number.isFinite(v)&&Math.abs(v)<=1e9,'统计摘要最多 256 个有限数字')
    return round(v)
  }
  return Object.fromEntries(Object.entries(value).map(([k,v])=>{
    insist(/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(k),'指标名称仅限英文数字下划线')
    return [k,Array.isArray(v)?v.map(number):number(v)]
  }))
}
export function ring(value:unknown,box:number[]){
  insist(Array.isArray(value)&&value.length>=4&&value.length<=256,'轮廓应有 4 至 256 个顶点')
  const r=value.map(p=>{
    insist(Array.isArray(p)&&p.length===2&&p.every((n,i)=>Number.isFinite(n)&&n>=box[i]-1&&n<=box[i+3]+1),'轮廓坐标不在选区附近')
    return p.map(round)
  })
  shapeStats(r)
  return r
}
export async function prepareLab(store:Store,run:Run,key:string,reference?:Run,signal:AbortSignal=new AbortController().signal,focus?:LabFocus){
  insist(/^[A-Za-z0-9-]{1,60}$/.test(key)&&run.draftHash&&run.samples&&run.samples<=700000,'请先生成草稿和区域采样')
  insist(!run.audit?.locked?.includes(key)&&!run.inspections?.[key],'请从未锁定的原稿开展独立实验')
  const project=store.project(run.project),source=store.source(project)
  const dir=store.runDir(run),src=join(dir,'draft.lapin'),hash=run.draftHash
  const check=run.graph.nodes.find(n=>n.type==='check')!
  const tolerance=Number(check.params.tolerance)
  const item=run.elements.find(e=>e.key===key&&e.kind==='slab')
  insist(item&&item.top!=null&&item.thickness&&digestFile(src)===hash,'找不到有效的楼板或原稿已变化')
  const top=item.top
  const origin=[(run.box[0]+run.box[3])/2,(run.box[1]+run.box[4])/2,top]
  const local=(p:number[])=>p.map((v,i)=>round(v-origin[i]))
  const world=(p:number[])=>p.map((v,i)=>round(v+origin[i]))
  const box=run.box.map((v,i)=>round(v-origin[i%3]))
  const bytes=readFileSync(join(dir,'region.bin'))
  insist(bytes.length===run.samples*16,'区域采样不完整')
  const raw=new Float32Array(bytes.buffer,bytes.byteOffset,bytes.length/4)
  const points=new Float32Array(run.samples*3)
  for(let i=0;i<run.samples;i++)for(let j=0;j<3;j++)points[i*3+j]=raw[i*4+j]-origin[j]
  const root=join(store.dir,'experiments',randomUUID())
  mkdirSync(root,{recursive:true})
  // New tasks' build.json holds creation receipts rather than the mesh's actual corners.
  async function geometry(r:Run,label:string){
    const path=store.runDir(r)
    const cached=read(join(path,'build.json')).candidates
    if(cached?.some((c:any)=>c.key===key&&c.outline))return cached
    const folder=join(root,label)
    mkdirSync(folder)
    const worker=new Native(signal)
    try{
      const priorKeys=Object.fromEntries(r.elements.map(e=>[e.modelId,e.key]))
      const res=await worker.call<{candidates:unknown[]}>({op:'open',dir:folder,source,priorKeys,
        editable:join(path,'draft.lapin'),refine:true,sample:false,base:r.base?store.versionFile(project,r.base):undefined})
      return res.candidates
    }finally{worker.close()}
  }
  const candidates=await geometry(run,'original')
  const target=candidates.find((c:any)=>c.key===key&&c.id===item.modelId)
  insist(target?.outline?.length,'缺少原稿轮廓')
  const outline:number[][]=target.outline.map(local)
  const data:LabReport={key,top,box,thickness:item.thickness,assumed:!!item.assumedThickness,tolerance,
    entries:[{step:0,title:'原稿',status:'baseline',outline,...shapeStats(outline),...metrics(item),reason:'独立试验，保留原稿。'}]}
  if(reference){
    const other=store.runDir(reference)
    const e=reference.elements.find(e=>e.modelId===item.modelId&&e.key===key)
    insist(reference.project===run.project&&e?.top===top&&e.thickness===item.thickness&&
      digestFile(join(other,'draft.lapin'))===reference.draftHash&&JSON.stringify(reference.box)===JSON.stringify(run.box)&&
      Number(reference.graph.nodes.find(n=>n.type==='check')?.params.tolerance)===tolerance,'参照不是同一楼板或测量条件不同')
    const alt=(await geometry(reference,'reference')).find((c:any)=>c.id===item.modelId).outline.map(local)
    const mesh=(path:string)=>readMeshes(path).find(m=>m.key===key&&m.id===item.modelId)!
    const paired=pairedScores(raw,mesh(dir),mesh(other),tolerance)
    data.entries.push({step:-1,title:'既有方案',status:'reference',outline:alt,...shapeStats(alt),...metrics(e),paired,reason:'仅作对照，保留原有审查状态。'})
  }
  if(focus){
    data.instruction=focus.instruction
    data.edge=focus.edge
    data.parent=focus.parent
    if(focus.seed)data.entries.push({...focus.seed,step:-2,title:'续做起点 · #'+focus.parent!.step,status:'reference',code:undefined})
  }
  const manifest={run:run.id,key,reference:reference?.id,hash,origin,sampleHash:digestFile(join(dir,'region.bin')),meshHash:digestFile(join(dir,'mesh.json'))}
  writeJson(join(root,'source.json'),manifest)
  const baseRing=focus?.seed?.outline??outline
  if(focus?.edge!==undefined)insist(Number.isInteger(focus.edge)&&focus.edge>=0&&focus.edge<baseRing.length,'选中的板边已失效')
  const input={box,thickness:item.thickness,assumed:data.assumed,tolerance,outline:baseRing,
    edge:focus?.edge===undefined?undefined:{index:focus.edge,a:baseRing[focus.edge],b:baseRing[(focus.edge+1)%baseRing.length]},
    reference:data.entries.find(e=>e.step===-1)?.outline,
    walls:candidates.filter((c:any)=>c.kind==='wall'&&c.start&&c.end).map((c:any)=>[...local(c.start),...local(c.end),c.thickness])}
  const verify=()=>insist(store.source(project)===source&&digestFile(src)===hash&&
    digestFile(join(dir,'region.bin'))===manifest.sampleHash&&digestFile(join(dir,'mesh.json'))===manifest.meshHash,'原始点云、样本或草稿已变化')
  const save=()=>writeJson(join(root,'lab.json'),data)
  save()
  async function measure(entry:LabEntry,signal:AbortSignal){
    verify()
    const folder=join(root,'trial-'+entry.step)
    const trial=await trySlab({dir,source,base:run.base?store.versionFile(project,run.base):undefined,run,key,signal,
      experiment:{folder,outline:entry.outline!.map(world)}})
    signal.throwIfAborted()
    entry.hash=trial.hash
    entry.status=trial.status==='ready'?'ready':'rejected'
    entry.reason=trial.reason
    entry.paired=trial.paired
    if(trial.after.length){
      entry.outline=trial.after.map(local)
      Object.assign(entry,shapeStats(entry.outline))
    }
    if(existsSync(join(folder,'review.json')))Object.assign(entry,metrics(read(join(folder,'review.json')).find((e:ReviewItem)=>e.key===key)))
    verify()
  }
  function conflicts(e:LabEntry){
    const path=join(root,'trial-'+e.step,'review.json')
    if(e.status!=='rejected'||!existsSync(path))return []
    const items:ReviewItem[]=read(path)
    return items.flatMap(t=>{
      const old=run.elements.find(a=>a.key===t.key)
      const geom=candidates.find((c:any)=>c.key===t.key)
      if(old?.coverage==null||t.coverage==null||old.coverage-t.coverage<=.015||!geom)return []
      return [{kind:t.kind,center:geom.at?local(geom.at.slice(0,2)):undefined,width:geom.width,
        start:geom.start?local(geom.start.slice(0,2)):undefined,end:geom.end?local(geom.end.slice(0,2)):undefined,
        before:old.coverage,after:t.coverage}]
    })
  }
  function select(step:number,conclusion:string){
    const entry=data.entries.find(e=>e.step===step&&e.status==='ready')
    insist(entry&&!data.selected,'候选不可用或已经提交')
    verify()
    const folder=join(root,'trial-'+step)
    const audit=read(join(folder,'outline.json'))
    insist(audit.baseHash===hash&&audit.hash===digestFile(join(folder,'draft.lapin')),'候选已变化')
    for(const ext of ['lapin','ifc'])copyFileSync(join(folder,'draft.'+ext),join(root,'candidate.'+ext))
    data.selected=step
    data.conclusion=conclusion
    save()
  }
  function skipTimeout(title:string,code:string){
    const step=data.entries.filter(e=>e.step>0).length+1
    data.entries.push({step,title,code,status:'rejected',reason:'脚本超时，回放保留失败记录，未重新执行。'})
    save()
  }
  let state:unknown=null
  async function execute(title:string,code:string,signal:AbortSignal,language:LabLanguage='javascript'){
    const step=data.entries.filter(e=>e.step>0).length+1
    const e:LabEntry={step,title,code,language,status:'analysis',reason:'只读分析'}
    writeFileSync(join(root,'step-'+step+{javascript:'.js',python:'.py',csharp:'.cs'}[language]),code,{flag:'wx'})
    data.entries.push(e)
    save()
    let stats
    try{
      const result=await executeCode(language,code,{...input,state,trials:data.entries.filter(t=>t.outline).map(t=>({step:t.step,outline:t.outline,status:t.status}))},points,signal)
      insist(record(result),'脚本必须 return 对象')
      stats=statistics(result.stats??{})
      writeJson(join(root,'stats-'+step+'.json'),stats)
      if(result.state!==undefined)state=result.state
      insist(result.actions===undefined,'楼板实验请返回轮廓')
      if(result.outline!==undefined||result.replacement!==undefined){
        const value=input.edge?replaceEdge(baseRing,input.edge.index,result.replacement):result.outline
        insist(input.edge?result.outline===undefined:result.replacement===undefined,'板边修改只能返回 replacement')
        e.outline=ring(value,box)
        Object.assign(e,shapeStats(e.outline))
        e.status='rejected'
        await measure(e,signal)
      }
    }catch(error){
      if(signal.aborted){
        e.status='rejected'
        e.reason='已取消试算'
        save()
        signal.throwIfAborted()
      }
      e.status='rejected'
      e.reason=String((error as Error).message).slice(0,350)
    }
    save()
    return {entry:e,stats}
  }
  return {root,points,input,data,select,execute,save,verify,conflicts,skipTimeout}
}
export type Lab=Awaited<ReturnType<typeof prepareLab>>
