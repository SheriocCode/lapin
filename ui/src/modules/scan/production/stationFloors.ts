import type { Level } from './reviewFloors'
import type { DirectDraft, Project, ScanSource } from './types'
import { sourcesOf } from './scanSources'
import { draftPlacements, placedBox } from './surveyPlacement'

export type Assignment={level:Level;basis:'资料分组'|'Astra 楼层建议'|'Astra 逐站说明'|'配准后主要范围'}
export function floorNames(levels:Level[]){
  return levels.filter(l=>l.name.trim()&&l.name===l.name.trim()&&l.name.length<=48&&
    levels.filter(x=>x.name===l.name).length===1)
}

// Notes are evidence only. Never extract storey numbers from a scan filename.
function mentions(note:string,level:Level){
  const name=level.name.trim()
  const code=name.match(/^F\d+(?=$|[^a-z0-9])/i)?.[0]
  return [name,code].some(token=>token&&new RegExp('(?<![a-z0-9])'+
    token.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'(?![a-z0-9])','i').test(note))
}

function latestSuggestions(p:Project,d?:DirectDraft){
  const result=new Map<string,Set<string>>()
  if(!d)return result
  for(const {trace} of p.dialogue??[]){
    if(trace?.draft!==d.id||trace.status!=='done')continue
    const turn=new Map<string,Set<string>>()
    for(const step of trace.steps){
      if(step.kind!=='cloud'||!step.usage.suggestion)continue
      const {sourceId,storeyId,name}=step.usage.suggestion
      const ids=turn.get(sourceId)??new Set<string>()
      ids.add(JSON.stringify([storeyId,name]))
      turn.set(sourceId,ids)
    }
    turn.forEach((ids,id)=>result.set(id,ids))
  }
  return result
}

export function assignStations(p:Project,d:DirectDraft|undefined,levels:Level[]){
  const names=floorNames(levels)
  const hints=latestSuggestions(p,d)
  const registered=draftPlacements(p,d?.id)
  const assignments=new Map<string,Assignment>()
  for(const s of sourcesOf(p)){
    if(s.group){
      const level=names.find(l=>l.name===s.group)
      if(level)assignments.set(s.id,{level,basis:'资料分组'})
      continue
    }
    const matrix=registered?.get(s.id)
    if(!s.available||!s.scan||s.error||(registered&&!matrix))continue
    const ids=hints.get(s.id)
    const note=d?.survey?.stations.find(row=>row.source===s.id)?.note??''
    // A station may describe several floors even when only one is in this model.
    if(matrix&&/跨层|跨楼层|多楼层|待定|无法确定|不确定|未确定|multi[- ]?storey/i.test(note))continue
    const named=matrix?levels.filter(l=>mentions(note,l)):[]
    if(ids||named.length){
      const level=ids?names.find(l=>ids.size===1&&ids.has(JSON.stringify([l.id,l.name]))):named[0]
      if(level&&names.includes(level)&&named.every(l=>l.id===level.id))
        assignments.set(s.id,{level,basis:ids?'Astra 楼层建议':'Astra 逐站说明'})
      continue
    }
    if(!matrix)continue
    const box=placedBox(s.scan.core,matrix)
    const lower=Math.max(...levels.filter(l=>l.z<=box[2]).map(l=>l.z))
    const upper=Math.min(...levels.filter(l=>l.z>lower).map(l=>l.z))
    const band=levels.filter(l=>l.z===lower)
    if(band.length===1&&names.includes(band[0])&&Number.isFinite(upper)&&box[5]<upper)
      assignments.set(s.id,{level:band[0],basis:'配准后主要范围'})
  }
  return {assignments,registered,names}
}

export function floorSources(sources:ScanSource[],assignments:Map<string,Assignment>,levels:Level[],id:string,adjacent:boolean){
  const level=levels.find(l=>l.id===id)
  if(!level)return []
  const above=Math.min(...levels.filter(l=>l.z>level.z).map(l=>l.z))
  const below=Math.max(...levels.filter(l=>l.z<level.z).map(l=>l.z))
  return sources.filter(s=>{
    const match=assignments.get(s.id)?.level
    return match&&(match.id===id||(adjacent&&(match.z===above||match.z===below)))
  })
}

export function stationStatus(d:DirectDraft|undefined,id:string,located:boolean){
  const record=d?.stationReview?.find(r=>r.source===id)
  if(!located)return '定位不可用'
  return record?.state==='checked'?'已人工核对':record?.state==='issue'?'存在异常':'待核对'
}
