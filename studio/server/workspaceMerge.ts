// Offline only. Import reviewed native projects and local input lists, never
// provider settings, session state, task logs or authorization from another home.
import { constants, copyFileSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { fileURLToPath } from 'node:url'
import type { Project, ScanSource } from '../../ui/src/modules/scan/production/types.ts'
import { sha256 } from './directWorkspace.ts'
import { insist } from './policy.ts'
import { indexKey, readIndex } from './scanTiles.ts'
import { Store, fingerprint, replaceFile, type Data } from './store.ts'

const signal=new AbortController().signal
const scans=(p:Project)=>[p,...p.references??[]]
const stat=(path:string)=>lstatSync(path,{throwIfNoEntry:false})
function safeId(id:string) {
  insist(/^[a-zA-Z0-9_-]+$/.test(id)&&!Object.hasOwn(Object.prototype,id),'工作区编号无效。')
  return id
}
function regular(file:string) {
  const info=stat(file)
  insist(info&&info.isFile()&&info.nlink===1&&realpathSync.native(file)===file,'文件缺失或包含链接。')
  return info
}
function directory(root:string,...parts:string[]) {
  for(const part of parts){
    root=join(root,part)
    if(!stat(root))mkdirSync(root)
    insist(stat(root)?.isDirectory()&&realpathSync.native(root)===root,'目标目录包含链接。')
  }
  return root
}
function openHome(path:string) {
  const root=realpathSync.native(path), file=join(root,'workspace.json')
  regular(file)
  const bytes=readFileSync(file)
  const data:Data=JSON.parse(bytes.toString())
  insist(!data.runs.some(r=>['running','paused','queued'].includes(r.status))&&
    !data.projects.some(p=>p.direct?.some(d=>['preparing','modeling','checking'].includes(d.status))),
    '工作区包含未结束任务，请先完成或取消。')
  const store=new Store(root)
  // Preserve the target exactly, without applying server startup repairs.
  store.data=data
  return {store,unchanged:()=>insist(readFileSync(file).equals(bytes),'迁移期间工作区发生变化，请重新核对。')}
}

// Never replace a destination file. A retry can reuse identical staged bytes.
async function stage(source:string,out:string,expected?:string) {
  regular(source)
  const hash=await sha256(source,signal)
  insist(!expected||hash===expected,'文件与记录摘要不一致。')
  if(!stat(out))copyFileSync(source,out,constants.COPYFILE_EXCL)
  regular(out)
  insist(await sha256(out,signal)===hash,'目标文件内容冲突。')
}

async function verify(store:Store,p:Project) {
  const result=new Map<string,string>()
  insist(!p.detached?.length,'请先处理未关联资料。')
  for(const s of scans(p)){
    safeId(s.id)
    const file=store.source(s)
    insist(s.available&&s.scan?.points&&!s.error&&regular(file).size===s.bytes&&!result.has(s.id),'点云未就绪或编号重复。')
    const hash=await sha256(file,signal), known=store.expectedHash(p,s)
    insist(!known||known===hash,'点云内容与历史记录不一致。')
    result.set(s.id,hash)
  }
  return result
}

async function importScan(from:Store,to:Store,p:Project,s:ScanSource,hash:string) {
  const file=from.source(s)
  insist(s.file===basename(file)&&!/[\\/:]/.test(s.file)&&/\.(las|laz|xyz|pts|ply|e57)$/i.test(s.file),'资料文件名无效。')
  const out=join(directory(to.dir,'imports',s.id),s.file)
  await stage(file,out,hash)
  to.data.files[s.id]=out
  ;(to.data.fingerprints??={})[s.id]=fingerprint(out)
  ;(to.data.hashes??={})[s.id]=hash
  const preview=join(from.previewDir(p,s),'cloud.bin')
  insist(regular(preview).size===s.scan!.samples*16,'预览数据不完整。')
  const dir=directory(to.dir,'projects',p.id,...(s===p?[]:['scans',s.id]))
  const target=s.previewId ? directory(dir,'preview-'+s.previewId) : dir
  await stage(preview,join(target,'cloud.bin'))

  // The native index key includes the absolute path and modification time.
  // Only re-key an index for a byte-for-byte identical copy of the scan.
  const key=indexKey(file), next=indexKey(out)
  const index=readIndex(key,s.bytes,s.scan!.points,join(from.dir,'cache'))
  let total=0
  for(const node of index.entries.values())total+=node.count
  insist(total===s.scan!.points,'分块点数与点云不符。')
  const meta=JSON.parse(readFileSync(join(dirname(index.file),'meta.json'),'utf8'))
  const dest=directory(to.dir,'cache',next)
  await stage(index.file,join(dest,'points.bin'))
  const path=join(dest,'meta.json')
  meta.sourceKey=next
  if(!stat(path))writeFileSync(path,JSON.stringify(meta),{flag:'wx'})
  regular(path)
  insist(isDeepStrictEqual(meta,JSON.parse(readFileSync(path,'utf8'))),'索引冲突。')
  readIndex(next,s.bytes,s.scan!.points,join(to.dir,'cache'))
}

async function importHistory(from:Store,to:Store,p:Project,target:Project,hash:string) {
  const drafts=p.direct??[]
  insist(!target.direct?.length||isDeepStrictEqual(target.direct,drafts),'原生稿件历史冲突。')
  insist(!target.versions.length||isDeepStrictEqual(target.versions,p.versions),'正式版本历史冲突。')
  const ids=new Set(drafts.map(d=>safeId(d.id)))
  insist(ids.size===drafts.length,'稿件编号重复。')
  for(const d of drafts){
    insist(d.status==='ready'&&d.sourceHash===hash&&d.hash,'稿件未就绪或来源不符。')
    const input=join(from.projectDir(p),'direct',d.id)
    const output=directory(to.dir,'projects',p.id,'direct',d.id)
    await stage(join(input,'draft.lapin'),join(output,'draft.lapin'),d.hash)
    await stage(join(input,'working.lapin'),join(output,'working.lapin'))
    if(d.revision){
      insist(d.revision.id!==d.id&&ids.has(d.revision.id)&&d.revision.hash,'修订基准缺失。')
      await stage(join(input,'base.lapin'),join(output,'base.lapin'),d.revision.hash)
    }
  }
  for(const [i,v] of p.versions.entries()){
    insist(v.number===i+1&&v.directId&&ids.has(v.directId),'正式版本与稿件不匹配。')
    directory(to.dir,'projects',p.id,'versions')
    await stage(from.publishedFile(p,v.number),to.versionFile(target,v.number),v.digest)
  }
  if(drafts.length)target.direct=drafts
  target.versions=p.versions
}

async function importLists(from:Store,to:Store,targets:Project[]) {
  for(const [id,sets] of Object.entries(from.data.inputSets??{})){
    if(!sets.length)continue
    const p=from.project(safeId(id)), hashes=await verify(from,p)
    const same=(a:ScanSource,b:ScanSource,project:Project)=>
      (a===p)===(b===project)&&hashes.get(a.id)===to.data.hashes?.[b.id]&&
      a.file===b.file&&a.bytes===b.bytes&&a.scan?.points===b.scan?.points&&a.label===b.label&&a.group===b.group
    const matches=targets.filter(t=>scans(t).length===hashes.size&&
      scans(p).every(a=>scans(t).filter(b=>same(a,b,t)).length===1))
    insist(matches.length===1&&new Set(hashes.values()).size===hashes.size,'无法唯一匹配清单所属的工程。')
    const t=matches[0]
    const saved=(to.data.inputSets??={})[t.id]??=[]
    for(const set of sets){
      insist(set.scope==='local'&&set.items.length&&new Set(set.items.map(i=>i.id)).size===set.items.length,'清单无效。')
      const items=set.items.map(item=>{
        const a=from.scanSource(p,item.id)
        insist(item.digest===hashes.get(a.id)&&item.revision===(a.revision??0)&&item.file===a.file&&
          item.bytes===a.bytes&&item.points===a.scan?.points&&item.role===(a===p?'primary':'reference')&&
          item.label===a.label&&item.group===a.group,'清单已过期。')
        const b=scans(t).find(b=>same(a,b,t))!
        return {...item,id:b.id,revision:b.revision??0}
      })
      const mapped={...set,items}
      const old=saved.find(s=>s.id===set.id)
      if(old)insist(isDeepStrictEqual(old,mapped),'清单编号冲突。')
      else saved.push(mapped)
    }
  }
}

export async function mergeWorkspaces(destination:string,projects:string,lists?:string) {
  const dest=openHome(destination), src=openHome(projects), extra=lists?openHome(lists):undefined
  const to=dest.store, from=src.store
  insist(to.dir!==from.dir&&to.dir!==extra?.store.dir,'不能向自身迁移。')
  insist(!from.data.runs.length,'不支持从含旧任务的目录导入原生稿件。')
  const before=JSON.stringify(to.data)
  const targets:Project[]=[]
  const seen=new Set<string>()
  for(const p of from.data.projects){
    for(const s of scans(p)){
      insist(!seen.has(s.id),'原生工作区内存在重复的点云编号。')
      seen.add(s.id)
    }
    const hashes=await verify(from,p)
    let t=to.data.projects.find(x=>x.id===p.id)
    if(t){
      const existing=await verify(to,t)
      insist(isDeepStrictEqual(existing,hashes),'同编号项目的点云内容冲突。')
      for(const [id,hash] of hashes)(to.data.hashes??={})[id]=hash
    }else{
      for(const s of scans(p)){
        insist(!Object.hasOwn(to.data.files,s.id),'点云编号已被占用。')
        await importScan(from,to,p,s,hashes.get(s.id)!)
      }
      t=structuredClone(p)
      to.data.projects.push(t)
    }
    await importHistory(from,to,p,t,hashes.get(p.id)!)
    targets.push(t)
  }
  await importLists(from,to,targets)
  if(extra)await importLists(extra.store,to,targets)
  src.unchanged()
  extra?.unchanged()
  dest.unchanged()
  const changed=JSON.stringify(to.data)!==before
  if(changed){
    const token=randomUUID(), tmp=to.path+'.'+token+'.new'
    copyFileSync(to.path,to.path+'.'+token+'.bak',constants.COPYFILE_EXCL)
    to.data.revision++
    writeFileSync(tmp,JSON.stringify(to.data),{flag:'wx',flush:true})
    dest.unchanged()
    replaceFile(()=>renameSync(tmp,to.path))
  }
  return {changed,projects:to.data.projects.length,runs:to.data.runs.length,
    drafts:to.data.projects.reduce((n,p)=>n+(p.direct?.length??0),0),
    versions:to.data.projects.reduce((n,p)=>n+p.versions.length,0),
    lists:Object.values(to.data.inputSets??{}).flat().length}
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [mode,dest,projects,lists,...rest]=process.argv.slice(2)
  insist(mode==='--offline'&&dest&&projects&&!rest.length,'请停服后使用 --offline 目标工作区 原生工作区 [清单工作区]。')
  console.log(await mergeWorkspaces(dest,projects,lists))
}
