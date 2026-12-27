import { randomUUID } from 'node:crypto'
import { lstatSync } from 'node:fs'
import type { DirectDraft, InputSet, Project, ScanIdentity, ScanSource } from '../../ui/src/modules/scan/production/types.ts'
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

// Resolve a local association from the server's own catalog. Never accept a
// caller-supplied item list, path, digest or model permission.
export function draftInputs(store:Store,p:Project,setId:unknown) {
  const set=store.data.inputSets?.[p.id]?.find(item=>item.id===setId)
  insist(set?.scope==='local','当前工程没有这份本机清单。',409)
  const primary=set.items.find(item=>item.id===p.id)
  insist(primary,'请选用包含主点云的清单，不能自动添加清单外资料。',409)
  return {inputSnapshot:structuredClone(set),sourceHash:primary.digest}
}

type Origin=Pick<DirectDraft,'sourceHash'|'inputSnapshot'>

// The stored name/group/revision describes what the engineer saw at intake.
// A later rename is visible in review, but only content and identity gate merge.
export function sourceGuard(store:Store,p:Project,d:Origin,atIntake=false) {
  const set=d.inputSnapshot
  if(!set){
    const file=store.source(p)
    return {files:[{file,digest:d.sourceHash,name:p.file}],check:()=>{
      insist(store.source(p)===file,'点云与交付时不一致。',409)
    }}
  }
  insist(set.scope==='local'&&set.items.some(i=>i.id===p.id&&i.digest===d.sourceHash)&&
    new Set(set.items.map(i=>i.id)).size===set.items.length,'稿件的资料快照不完整。',409)
  const files=set.items.map(item=>{
    const s=sourcesOfProject(p).find(x=>x.id===item.id)
    const name=item.label||item.file
    insist(s,name+' 已解除关联，请先恢复。',409)
    const reason=name+' 已变化或不可用，请核对稿件资料。'
    const revision=s.revision??0
    function inspect(){
      insist(s&&sourcesOfProject(p).includes(s)&&s.available&&s.scan&&!s.error&&!store.indexing.has(s.id)&&
        (s.revision??0)===revision&&s.bytes===item.bytes&&s.scan.points===item.points&&
        item.role===(s===p?'primary':'reference')&&/^[a-f0-9]{64}$/.test(item.digest)&&
        (!atIntake||(revision===item.revision&&s.file===item.file&&s.label===item.label&&s.group===item.group)),reason,409)
      const expected=store.expectedHash(p,s)
      insist(!expected||expected===item.digest,reason,409)
      try{
        const file=store.source(s)
        const stat=lstatSync(file,{bigint:true})
        if(stat.isFile()&&stat.size===BigInt(item.bytes))
          return {file,stamp:[stat.dev,stat.ino,stat.ctimeNs,stat.mtimeNs].join('/')}
      }catch{/* Avoid returning private paths in UI errors. */}
      throw new Problem(reason,409)
    }
    const {file,stamp}=inspect()
    return {file,digest:item.digest,name,check:()=>{
      const now=inspect()
      insist(file===now.file&&stamp===now.stamp,reason,409)
    }}
  })
  return {files,check:()=>{for(const item of files)item.check()}}
}

function sourcesOfProject(p:Project){return [p,...p.references??[]]}

export async function verifyDraftInputs(store:Store,p:Project,d:Origin,signal:AbortSignal,atIntake=false) {
  const {files,check}=sourceGuard(store,p,d,atIntake)
  for(const {file,digest,name} of files){
    const actual=await sha256(file,signal).catch(()=>{throw new Problem(name+' 读取失败，请重新核验。',409)})
    insist(digest&&actual===digest,name+' 点云与交付时不一致。',409)
  }
  check()
  return check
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
