import type { Candidate, Change, FlowNode, Kind, ReviewItem } from '../../ui/src/modules/scan/production/types.ts'
import type { Comparison, EvidenceScore, PairedScore } from '../../ui/src/modules/scan/production/autonomy.ts'
import { insist } from './policy.ts'

export type Built = { warnings?:string[]; overlapKeys?:string[]; evidence?:ReviewItem['evidence']; key: string; id: string; kind: Kind; thickness?: number; height?: number; deviation?: { p95?: number; points?: number; coverage?: number; mean?: number; within?: number } }

export function evaluate(c: Candidate, e: Built, settings: FlowNode['params'], change?: Change): ReviewItem {
  const issues: string[]=[]
  const d=e.deviation
  const p95=typeof d?.p95==='number' ? d.p95 : undefined
  const coverage=typeof d?.coverage==='number' ? d.coverage : undefined
  if (!d?.points || p95 === undefined) issues.push('没有足够的复测点')
  else if (p95 > Number(settings.tolerance)) issues.push('P95 偏差超限')
  if (coverage === undefined || coverage < Number(settings.minCoverage)) issues.push('点云覆盖不足')
  if (c.single && !change?.thickness) issues.push('单面观测，墙厚待核')
  if (c.kind==='slab' && !c.thickness && !e.evidence?.assumedThickness) issues.push('板厚采用构件类型值')
  if (c.kind==='column' && (c.height??10)<2.1) issues.push('柱顶标高待核')
  if (c.kind==='opening' && (c.width??1)<.5) issues.push('小洞口，需排查遮挡')
  if(c.proposal)issues.push('原生洞口试建，需确认净空与用途')
  else if (c.confidence<.5) issues.push('识别置信度偏低')
  const { key,id,hostKey,single,height,length,width,thickness,area,base,top,confidence,notes,deviation }=c
  return {key,id,hostKey,single,height:e.height??height,length,width,thickness:e.thickness??change?.thickness??thickness,area,
    base:change?.base??base,top:change?.top??top,confidence,notes,deviation,kind:change?.kind||e.kind,
    proposal:c.proposal,along:c.along,frameDepth:c.frameDepth,frameOffset:c.frameOffset,thicknessSource:c.thicknessSource,assumedThickness:c.assumedThickness,
    modelId:e.id,p95,coverage,mean:d?.mean,within:d?.within,measured:d?.points,issues:[...new Set([...issues,...e.warnings??[]])],evidence:e.evidence,overlapKeys:e.overlapKeys,assumed:!!(single && !change?.thickness)}
}


export function score(item:ReviewItem):EvidenceScore {
  const {key,kind,p95,coverage,measured,mean,within,issues}=item
  return {key,kind,p95,coverage,measured,mean,within,issues}
}

// Warnings describe a condition, sometimes with a measured distance in it.
// Stable identifiers prevent a 50 → 40 mm improvement counting as a new defect.
export const issueFamily = (message:string) => message.replace(/\d+(?:\.\d+)?(?=\s*(?:mm|m|%))/g,'#')
const gap = (item:ReviewItem,name:string) => {
  const value=item.evidence?.[name]
  return typeof value==='number' ? Math.abs(value) : undefined
}

export function verifyIdentity(before:ReviewItem[],after:ReviewItem[]) {
  const byKey=new Map(after.map(e=>[e.key,e]))
  insist(byKey.size===before.length && after.length===before.length && new Set(after.map(e=>e.modelId)).size===before.length,
    '试修改变了构件数量或生成了重复标识')
  for (const a of before) {
    const b=byKey.get(a.key)
    insist(b && b.modelId===a.modelId && b.kind===a.kind && b.hostKey===a.hostKey,
      a.key+' 构件标识、类别或宿主发生变化')
  }
}

export function assess(before:ReviewItem[],after:ReviewItem[],targets:Set<string>,
  pairs:Map<string,PairedScore>,locked:Set<string>) {
  verifyIdentity(before,after)
  const byKey=new Map(after.map(e=>[e.key,e]))
  const comparisons: Comparison[]=[]
  const reject=new Set<string>(), gains=new Set<string>()
  const mm=(m:number)=>Number((m*1000).toFixed(1))+' mm'
  const pct=(p:number)=>Number((p*100).toFixed(1))+'%'
  for (const a of before) {
    const b=byKey.get(a.key)!
    const pair=pairs.get(a.key)
    const target=targets.has(a.key)
    const was=score(a), now=score(b)
    if(!target && !pair && JSON.stringify(was)===JSON.stringify(now) &&
      JSON.stringify(a.evidence)===JSON.stringify(b.evidence) && JSON.stringify(a.overlapKeys)===JSON.stringify(b.overlapKeys) &&
      !!a.assumed===!!b.assumed)continue
    const fail=(why:string)=>reject.add(a.key+' '+why)
    comparisons.push({key:a.key,before:was,after:now,paired:pair})
    if(locked.has(a.key) && (target || pair || JSON.stringify(was)!==JSON.stringify(now)))fail('人工锁定的构件发生变化')
    const known=new Set(a.issues.map(issueFamily))
    const added=b.issues.filter(i=>!known.has(issueFamily(i)))
    if(added.length)fail('新增问题 · '+added.join('、'))
    if((b.overlapKeys??[]).some(k=>!a.overlapKeys?.includes(k)))fail('出现新重叠')
    if(a.assumed && !b.assumed)fail('单面观测的厚度仍需独立证据')
    if((b.measured??0)<(a.measured??0)*.95)fail('复测支持点减少超过 5%')
    if((a.coverage??0)-(b.coverage??0)>.015)fail('覆盖下降 '+pct((a.coverage??0)-(b.coverage??0)))
    if((a.within??0)-(b.within??0)>.01)fail('容差内点占比下降超过 1 个百分点')
    if(a.mean!==undefined && (b.mean===undefined || b.mean>a.mean+.001))fail('平均偏差上升超过 1 mm')
    if(a.p95!==undefined && (b.p95===undefined || b.p95>a.p95+.001))fail('P95 由 '+mm(a.p95)+' 变为 '+(b.p95===undefined?'未知':mm(b.p95)))
    for(const field of ['ceilingGap','frameExtension']) {
      const x=gap(a,field), y=gap(b,field)
      if(x!==undefined && (y===undefined || y>x+.001))fail(field==='ceilingGap'?'邻近顶面关系变差或丢失':'框体外伸增大或丢失')
      if(x!==undefined && y!==undefined && x-y>=.005 && (target || pair))
        gains.add(a.key+(field==='ceilingGap'?' 顶面高差':' 框体外伸')+'从 '+mm(x)+' 降至 '+mm(y))
    }
    if(target && !pair)fail('缺少可对照的三角面或同点样本')
    if(pair){
      if(pair.count<40)fail('独立对照不足 40 点')
      if(pair.after.mean>pair.before.mean+.001 || pair.after.p95>pair.before.p95+.002 ||
        pair.after.within<pair.before.within-.01)fail('相同点集上的拟合变差')
    }
    if (target || pair) {
      if(a.p95!==undefined && b.p95!==undefined && a.p95-b.p95>=.001)
        gains.add(a.key+' P95 从 '+mm(a.p95)+' 降至 '+mm(b.p95))
      if(a.mean!==undefined && b.mean!==undefined && a.mean-b.mean>=.0005 && pair && pair.after.mean<pair.before.mean-.0002)
        gains.add(a.key+' 平均偏差从 '+mm(a.mean)+' 降至 '+mm(b.mean))
      if((b.coverage??0)>(a.coverage??0)+.02 && (b.measured??0)>=(a.measured??0))
        gains.add(a.key+' 覆盖率提高 '+pct((b.coverage??0)-(a.coverage??0)))
    }
  }
  const regressions=[...reject]
  if(!gains.size)reject.add('未测得足以保留的几何改善')
  return {accepted:!reject.size,regressions, reasons:[...(reject.size?reject:gains)], comparisons}
}
