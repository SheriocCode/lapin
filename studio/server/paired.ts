import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { MeshElement } from '../../ui/src/modules/scan/production/types.ts'
import type { Discovery, PairedScore } from '../../ui/src/modules/scan/production/autonomy.ts'
import { Surface, hasSurface } from '../../ui/src/modules/scan/production/viewer/deviation.ts'
import { insist } from './policy.ts'

export function readMeshes(dir:string):MeshElement[] {
  return JSON.parse(readFileSync(join(dir,'mesh.json'),'utf8')).elements
}

// An independent holdout against the SAME xyz samples on the finite IFC faces.
// Never drop a point because the revised face has moved outside the search band.
export function pairedScores(points:Float32Array,before:MeshElement,after:MeshElement,tolerance:number):PairedScore {
  const old=new Surface(before), next=new Surface(after)
  const radius=Math.min(.1,Math.max(.05,2*tolerance))
  const a:number[]=[], b:number[]=[]
  for(let i=0;i<points.length;i+=4) {
    const x=points[i], y=points[i+1], z=points[i+2]
    const d=old.distanceAt(x,y,z,radius)
    if(!Number.isFinite(d))continue
    const measured=next.distanceAt(x,y,z)
    insist(Number.isFinite(measured),'新的三角面无法完整复测')
    a.push(d)
    b.push(measured)
  }
  return {count:a.length,before:stats(a,tolerance),after:stats(b,tolerance)}
}
function stats(values:number[],tolerance:number) {
    if (!values.length)return {mean:0,p95:0,within:0}
    values.sort((x,y)=>x-y)
    const mean=values.reduce((n,x)=>n+x,0)/values.length
    const within=values.filter(v=>v<=tolerance).length/values.length
    return {p95:values[Math.ceil(values.length*.95)-1],mean,within}
  }

// A new opening can expose floor points that used to be nearest to the wall.
// Report both measurements. Do not discard these points, change tolerance, or
// overwrite the host-only veto. Only unchanged neighbouring solids can explain
// the discrepancy, never the proposed opening itself.
export function explainOpening(points:Float32Array,prior:MeshElement[],next:MeshElement[],hostKey:string,tolerance:number):NonNullable<Discovery['crossCheck']> {
  const before=prior.find(m=>m.key===hostKey)!,after=next.find(m=>m.key===hostKey)!
  const old=new Surface(before), trial=new Surface(after)
  const neighbours=prior.filter(m=>m.key!==hostKey && hasSurface(m) && adjacent(before,m)).flatMap(m=>{
    const other=next.find(n=>n.id===m.id)
    if(!other || JSON.stringify([m.positions,m.indices])!==JSON.stringify([other.positions,other.indices]))return []
    return [{key:m.key,geometry:new Surface(m)}]
  })
  const band=Math.min(.1,Math.max(.05,2*tolerance)), a:number[]=[],b:number[]=[]
  let changed=0,supported=0
  const hits=new Map<string,number>()
  for(let i=0;i<points.length;i+=4) {
    const x=points[i],y=points[i+1],z=points[i+2]
    const d=old.distanceAt(x,y,z,band)
    if(!Number.isFinite(d))continue
    const n=trial.distanceAt(x,y,z)
    let nearest=Math.max(d,n,tolerance)+1e-6,key=''
    for(const other of neighbours){
      const value=other.geometry.distanceAt(x,y,z,nearest)
      if(value<nearest){nearest=value;key=other.key}
    }
    a.push(Math.min(d,nearest))
    b.push(Math.min(n,nearest))
    if(n-d<.01)continue
    changed++
    if(key && nearest<=tolerance){
      supported++
      hits.set(key,(hits.get(key)??0)+1)
    }
  }
  return {changed,supported,support:[...hits].map(([key,count])=>({key,count})).sort((x,y)=>y.count-x.count),
    assembly:{count:a.length,before:stats(a,tolerance),after:stats(b,tolerance)}}
}

// Automatic joins at a wall end and boolean openings can re-tessellate a
// neighbouring solid without moving its native placement. The worker separately
// rejects all unintended native placement changes. Limit secondary checks to
// direct contact with a target, and never permit them on the approved baseline.
function adjacent(a:MeshElement,b:MeshElement) {
  const u=a.bounds,v=b.bounds
  return !!u && !!v && [0,1,2].every(i=>u[i]<=v[i+3]+.04 && v[i]<=u[i+3]+.04)
}

export function compareMeshes(region:Float32Array,prior:MeshElement[],trial:MeshElement[],
  targets:Set<string>,allowed:Set<string>,tolerance:number) {
  const map=new Map(trial.map(m=>[m.id,m]))
  insist(prior.length===trial.length && map.size===trial.length,'网格总数或构件标识发生变化')
  const pairs=new Map<string,PairedScore>()
  for(const a of prior){
    const b=map.get(a.id)
    insist(b && a.key===b.key && a.kind===b.kind && !!a.previous===!!b.previous,'模型或基底网格被替换')
    const changed=JSON.stringify([a.positions,a.indices,a.edges])!==JSON.stringify([b.positions,b.indices,b.edges])
    if(changed)insist(!a.previous && (allowed.has(a.key) || prior.some(m=>targets.has(m.key) && adjacent(a,m))),
      a.key+' 发生了方案外几何变化')
    if(!targets.has(a.key)&&!changed)continue
    if(hasSurface(a)&&hasSurface(b))pairs.set(a.key,pairedScores(region,a,b,tolerance))
    else insist(!changed,'无法核验变动构件的三角面 '+a.key)
  }
  return pairs
}
