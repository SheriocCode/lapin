import type { DirectDraft, Project } from './types'

export function draftKind(d:DirectDraft) {
  if(d.checkpoint)return '人工修订'
  if(d.recoveredFrom)return '本机恢复稿'
  if(d.survey)return 'Astra 多源建模'
  if(d.localDelivery)return '本机交付'
  if(d.imported)return '接入工程'
  return d.revision?'Astra 修订':'Astra 直建'
}

export function draftNumber(p:Project,id:string) {
  const drafts=p.direct??[],index=drafts.findIndex(d=>d.id===id)
  return index<0?'':'稿 '+(drafts.length-index)
}
