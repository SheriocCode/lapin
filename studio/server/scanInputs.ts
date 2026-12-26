import { randomUUID } from 'node:crypto'
import type { InputSet, Project, ScanIdentity, ScanSource } from '../../ui/src/modules/scan/production/types.ts'
import { sha256 } from './directWorkspace.ts'
import { insist, Problem, record, string } from './policy.ts'
import type { Store } from './store.ts'

function identity(s:ScanSource):ScanIdentity {
  return {id:s.id,revision:s.revision??0,file:s.file,label:s.label,group:s.group,bytes:s.bytes,points:s.scan?.points}
}

// Local plans are separate from the project state broadcast to every view.
// Only the server supplies names, roles, point counts and content digests.
export async function saveInputs(store:Store,p:Project,data:Record<string,unknown>) {
  const name=string(data.name,60,'清单名称')
  const rows=data.selection
  insist(Array.isArray(rows)&&rows.length>0 && rows.length<=1+(p.references?.length??0),'请勾选工程内的点云。')
  const seen=new Set<string>()
  const choices=rows.map(row=>{
    insist(record(row)&&typeof row.id==='string'&&!seen.has(row.id),'资料编号无效或重复。')
    seen.add(row.id)
    const s=store.scanSource(p,row.id)
    const check=()=>{
      insist(store.scanSource(p,s.id)===s&&(s.revision??0)===row.revision,'资料已更新，请重新核对选择。',409)
      insist(s.available&&s.scan&&!s.error&&!store.indexing.has(s.id),s.file+' 尚未就绪，请先检查文件和索引。',409)
      return store.source(s)
    }
    return {s,check,file:check()}
  })
  const items:InputSet['items']=[]
  // Verify even a same-size replacement with a preserved modification time.
  const signal=new AbortController().signal
  for(const {s,file} of choices){
    const digest=await sha256(file,signal).catch(()=>{
      throw new Problem(s.file+' 读取失败，请检查文件状态后重试。',409)
    })
    const expected=store.expectedHash(p,s)
    insist(!expected||digest===expected,s.file+' 内容已变化，未保存清单。',409)
    items.push({...identity(s),digest,role:s===p?'primary':'reference'})
  }
  // No await between the final membership checks and committing the snapshot.
  for(const {file,check} of choices)insist(check()===file,'资料已变化，请重试。',409)
  const set:InputSet={id:randomUUID(),created:Date.now(),name,scope:'local',items}
  const all=store.data.inputSets??={}
  const previous=all[p.id]
  all[p.id]=[set,...previous??[]]
  try {store.persist()} catch(e){
    if(previous)all[p.id]=previous
    else delete all[p.id]
    throw e
  }
  return set
}

export function commissionInput(store:Store,p:Project,data:Record<string,unknown>,digest:string) {
  insist(Object.keys(data).every(k=>['project','goal','context','revision','confirm','inputSet'].includes(k)),
    '请使用已保存的委托清单，不能直接提交其他资料。')
  const known=store.expectedHash(p,p)
  insist(!known||known===digest,'这份主点云未获本机授权。',403)
  const set=store.data.inputSets?.[p.id]?.find(s=>s.id===data.inputSet)
  if(data.inputSet!==undefined){
    insist(set,'当前工程没有这份清单。',404)
    const [item]=set.items
    insist(set.items.length===1&&item.id===p.id&&item.role==='primary','当前仅允许使用主点云，不能提交这份清单。',403)
    insist(item.revision===(p.revision??0)&&item.digest===digest,'清单与当前资料或本机授权不一致，请重新核对。',409)
  }
  return {...identity(p),scope:'primary' as const,setId:set?.id,setName:set?.name}
}
