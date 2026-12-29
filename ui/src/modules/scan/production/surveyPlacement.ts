import type { Box, DirectDraft, Project, SampleFrame } from './types'

export type Placements = Map<string, number[]> & {allowFileCoordinates?:boolean}

// Validate rigid motion only. Accepting the matrix does not certify registration.
export function rigid(m: unknown): m is number[] {
  if (!Array.isArray(m) || m.length !== 12 || !m.every(Number.isFinite)) return false
  const near = (x: number, y: number) => Math.abs(x-y) < 1e-4
  for (const i of [0,4,8]) {
    for (let j=0; j<=i; j+=4) {
      if (!near(m[i]*m[j]+m[i+1]*m[j+1]+m[i+2]*m[j+2], i===j ? 1 : 0)) return false
    }
  }
  return near(m[0]*(m[5]*m[10]-m[6]*m[9])-m[1]*(m[4]*m[10]-m[6]*m[8])+m[2]*(m[4]*m[9]-m[5]*m[8]),1)
}

// Undefined means raw scanner coordinates. An empty map deliberately shows
// nothing, so an unavailable placement cannot silently appear at the origin.
export function draftPlacements(p: Project, id?: string, raw?: string): Placements | undefined {
  if (!id || id === raw) return
  const draft = p.direct?.find(d=>d.id===id && d.status==='ready')
  if (!draft?.survey || !draft.inputSnapshot) return
  const result: Placements = new Map()
  for (const s of [p,...p.references??[]]) {
    const item = draft.inputSnapshot.items.find(i=>i.id===s.id)
    const entries = draft.survey.stations.filter(row=>row.source===s.id)
    if (item && (draft.matchingSources?.includes(s.id)??item.revision===(s.revision??0)) && s.file===item.file && s.bytes===item.bytes &&
      s.scan?.points===item.points && entries.length===1 && rigid(entries[0].transform))
      result.set(s.id,entries[0].transform)
  }
  return result
}

export function placePoints(points: Float32Array | number[], stride: 3 | 4, m: number[]) {
  for (let i=0; i<points.length; i+=stride) {
    const x=points[i], y=points[i+1], z=points[i+2]
    points[i]   = m[0]*x+m[1]*y+m[2]*z+m[3]
    points[i+1] = m[4]*x+m[5]*y+m[6]*z+m[7]
    points[i+2] = m[8]*x+m[9]*y+m[10]*z+m[11]
  }
}

export function placedBox(box: Box, m?: number[]): Box {
  if (!m) return box
  const corners: number[] = []
  for (let i=0;i<8;i++) corners.push(box[i&4?3:0],box[i&2?4:1],box[i&1?5:2])
  placePoints(corners,3,m)
  const result: Box = [Infinity,Infinity,Infinity,-Infinity,-Infinity,-Infinity]
  for (let i=0;i<corners.length;i++) {
    const j=i%3
    result[j]=Math.min(result[j],corners[i])
    result[j+3]=Math.max(result[j+3],corners[i])
  }
  return result
}

// A mark in placed coordinates must never silently become a raw scanner point.
export function sampleFrame(p:Project,d:DirectDraft,id:string):SampleFrame|undefined {
  const src=[p,...p.references??[]].find(s=>s.id===id)
  if(!src?.available||src.error||!src.scan?.samples)return
  const item=d.inputSnapshot?.items.find(i=>i.id===id)
  const revision=src.revision??0
  if(d.inputSnapshot&&(!item||!(d.matchingSources?.includes(id)??item.revision===revision)||item.bytes!==src.bytes||
    item.file!==src.file||item.points!==src.scan.points))return
  const digest=item?.digest??(id===p.id?d.sourceHash:undefined)
  if(!digest)return
  const frame={revision:item?.revision??revision,digest}
  if(!d.survey)return frame
  const rows=d.survey.stations.filter(row=>row.source===id)
  const transform=rows[0]?.transform
  if(item&&rows.length===1&&rigid(transform))return {...frame,transform}
}

export function sameSampleFrame(a:SampleFrame|undefined,b:SampleFrame){
  return !!a&&a.digest===b.digest&&a.revision===b.revision&&
    (a.transform ? !!b.transform&&a.transform.length===b.transform.length&&a.transform.every((v,i)=>v===b.transform![i]) : !b.transform)
}
