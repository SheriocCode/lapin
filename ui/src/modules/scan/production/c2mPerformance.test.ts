import { expect, it } from 'vitest'
import { defaultDistanceRules, DistanceBinner, paintBands } from './distanceRules'
import { SurfaceDistance } from './surfaceDistance'

// LAPIN_C2M_BENCH=1 pnpm --dir ui exec vitest run c2mPerformance.test.ts
// CPU baseline only. One triangle, deterministic heights, no viewport or file IO.
it.skipIf(!process.env.LAPIN_C2M_BENCH).each([1_000_000,15_000_000])('measures and recolors %i synthetic points',total=>{
  const start=performance.now(), rss=process.memoryUsage().rss
  let peak=rss
  const sample=()=>{peak=Math.max(peak,process.memoryUsage().rss)}
  const rules=defaultDistanceRules()
  const surface=new SurfaceDistance([{positions:Float32Array.of(0,0,0,1,0,0,0,1,0),indices:Int32Array.of(0,1,2)}])
  const first=new DistanceBinner(rules,total)
  const chunks=new Map<number,Float32Array>()
  const xyz=new Float32Array(125000*3)
  for(let i=0;i<xyz.length/3;i++){
    xyz[i*3]=(i%100)/200
    xyz[i*3+1]=.25
    xyz[i*3+2]=(i%8)/64
  }
  for(let i=0;i<total;i+=xyz.length/3){
    const distances=surface.measure(xyz,3)
    chunks.set(i,distances)
    first.add(distances)
    sample()
  }
  const stats=first.summary()
  expect(stats.within).toBe(total/4)
  const measured=performance.now()
  const edited=new DistanceBinner({...rules,threshold:50,stops:[20,40,60,80]},total,stats)
  const bands=Array.from(chunks.values(),mm=>edited.add(mm))
  expect(edited.summary()).toEqual({...stats,within:total/2,bins:[2,1,1,2,2].map(n=>n*total/8)})
  sample()
  const rebinned=performance.now()
  let bytes=0
  for(const block of bands){
    const rgb=paintBands(block,3,['#123456',...rules.colors.slice(1)])
    expect(rgb[0]).toBe(0x12)
    bytes+=block.byteLength*4
    sample()
  }
  expect(bytes).toBe(total*4)
  console.log({total,chunks:chunks.size,measureAndSortMs:measured-start,rebinMs:rebinned-measured,
    paintMs:performance.now()-rebinned,distanceBytes:bytes,rssStart:rss,sampledPeakRss:peak})
},120000)
