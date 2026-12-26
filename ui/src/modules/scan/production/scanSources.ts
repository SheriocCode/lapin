import type { Project, ScanSource } from './types'

export function sourcesOf(p: Project): ScanSource[] { return [p, ...p.references ?? []] }

export function groupedSources(sources:ScanSource[]) {
  const groups=new Map<string,ScanSource[]>()
  for(const s of sources) {
    const key=s.group??''
    if(!groups.has(key))groups.set(key,[])
    groups.get(key)!.push(s)
  }
  return [...groups]
}

export function sourceState(s: ScanSource) {
  if (!s.available) return '源已变化或缺失'
  if (s.error) return '索引失败'
  if (s.scan) return s.scan.points.toLocaleString('en-US')+' 点'
  return s.progress ? '索引中 '+Math.round(s.progress*100)+'%' : s.message || '待索引'
}

export function summaryOf(p: Project) {
  const sources=sourcesOf(p)
  const ready=sources.filter(s=>s.available && s.scan)
  const total=ready.reduce((n,s)=>n+s.scan!.points,0).toLocaleString('en-US')
  if (sources.length===1) return sourceState(p)
  return (ready.length===sources.length?sources.length:ready.length+'/'+sources.length)+' 份点云 · '+total+' 点'
}

// Redistribute spare capacity from small sources before downsampling large ones.
export function budgets(samples: number[], limit=2_000_000) {
  const order=samples.map((_,i)=>i).sort((a,b)=>samples[a]-samples[b])
  const counts:number[]=[]
  order.forEach((index,i)=>{
    counts[index]=Math.min(samples[index],Math.floor(limit/(order.length-i)))
    limit-=counts[index]
  })
  return counts
}
