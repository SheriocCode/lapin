export type DistanceRules = {
  threshold: number
  stops: number[]
  colors: string[]
  visible: boolean[]
  onlyAbove: boolean
}

export function defaultDistanceRules(): DistanceRules {
  return {
    threshold:30, stops:[15,30,60,150],
    colors:['#26B9A5','#93D451','#FFD048','#FF8838','#F04255'],
    visible:[true,true,true,true,true], onlyAbove:false
  }
}

export type DistanceStats = {count:number; mean:number; median:number; p95:number}
export type DistanceSummary = DistanceStats & {bins:number[]; within:number}

export function validateDistanceRules({threshold,stops,colors,visible,onlyAbove}:DistanceRules) {
  if (!Number.isFinite(threshold) || threshold<=0) throw Error('请输入大于零的距离阈值。')
  // One unsigned byte per band index, including overflow.
  if (!Array.isArray(stops) || stops.length>255) throw Error('距离分段无效。')
  for (let i=0;i<stops.length;i++)
    if (!Number.isFinite(stops[i]) || stops[i]<0 || (i && stops[i]<=stops[i-1]))
      throw Error('距离分段须按递增顺序排列。')
  if (!Array.isArray(colors) || !Array.isArray(visible) || colors.length!==stops.length+1 ||
      visible.length!==colors.length || typeof onlyAbove!=='boolean')
    throw Error('距离分档设置无效。')
  for (let i=0;i<colors.length;i++)
    if (typeof colors[i]!=='string' || !/^#[\da-f]{6}$/i.test(colors[i]) || typeof visible[i]!=='boolean')
      throw Error('距离分档颜色或显隐无效。')
}

export function paintBands(bands:Uint8Array, stride:3|4, colors=defaultDistanceRules().colors) {
  const palette=colors.map(hex=>parseInt(hex.slice(1),16))
  const rgb=new Uint8Array(bands.length*stride)
  for (let i=0;i<bands.length;i++) {
    const c=palette[bands[i]]
    rgb[stride*i]=c>>16
    rgb[stride*i+1]=c>>8
    rgb[stride*i+2]=c
  }
  return rgb
}

// Worker only. Sort one private Float32 copy for exact nearest-rank percentiles
// on first measurement or reload. Subsequent rule edits need no scratch copy.
export class DistanceBinner {
  private readonly values?:Float32Array
  private readonly bins:number[]
  private count=0
  private within=0
  private sum=0

  constructor(private readonly rules:DistanceRules, private readonly total:number,
    private readonly stats?:DistanceStats) {
    validateDistanceRules(rules)
    if (!Number.isSafeInteger(total) || total<=0) throw Error('没有可计算的测点。')
    if (stats && (stats.count!==total || ![stats.mean,stats.median,stats.p95].every(n=>Number.isFinite(n)&&n>=0)))
      throw Error('距离统计无效。')
    if (!stats) this.values=new Float32Array(total)
    this.bins=new Array(rules.stops.length+1).fill(0)
  }

  add(distances:Float32Array) {
    if (this.count+distances.length>this.total) throw Error('索引点数与文件不符，请刷新或重建索引。')
    const bands=new Uint8Array(distances.length)
    const {threshold,stops}=this.rules
    for (let i=0;i<distances.length;i++) {
      const d=distances[i]
      if (!Number.isFinite(d) || d<0) throw Error('距离数值无效。')
      let band=0
      while (band<stops.length && d>stops[band]) band++
      bands[i]=band
      this.bins[band]++
      if (d<=threshold) this.within++
      if (this.values) this.sum+=d
    }
    this.values?.set(distances,this.count)
    this.count+=distances.length
    return bands
  }

  summary():DistanceSummary {
    if (this.count!==this.total) throw Error('索引点数与文件不符，请刷新或重建索引。')
    const sorted=this.values?.sort()
    const {count,mean,median,p95}=this.stats ?? {
      count:this.count, mean:this.sum/this.count,
      median:sorted![Math.ceil(this.count/2)-1], p95:sorted![Math.ceil(this.count*.95)-1]
    }
    return {count,mean,median,p95,bins:this.bins,within:this.within}
  }
}
