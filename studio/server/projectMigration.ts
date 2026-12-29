import { upgradeLayout } from './upgradeLayout.ts'
import { createHash, randomUUID } from 'node:crypto'
import { constants, copyFileSync, createReadStream, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, statfsSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { InputSet, Project } from '../../ui/src/modules/scan/production/types.ts'
import { createProjectDirectory, ProjectDirectory } from './projectDirectory.ts'
import { emptyData, fingerprint, type Data } from './storage.ts'

// Read the offline manifest directly. Constructing a live Store can change task
// status, start discovery or issue writes. Nothing here starts the AI or engine.
type Choice = {id:string; name?:string}
type Asset = {file:string; bytes:number; hash:string; target:string[]; source?:string}
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const sid=/^[a-f0-9]{20}$/
const legacy=/^[A-Za-z0-9_-]{1,80}$/
const notebook=/^(?:draft\.(?:lapin|ifc)|mesh\.json|build\.json|deviation\.json|outline\.json)$/
const history=/^(?:input\.lapin|working\.lapin(?:\.bak)?|handoff\.md|audit\.json|detection\.json|region\.bin)$/
const evidence=/^(?:initial|verify|trial-\d+|(?:opening|slab|column)-[A-Za-z0-9_-]+)$/
const privateKey=/^(?:.*(?:session|thread)(?:id)?|authorization|cookie|auth|credentials?|.*token|.*secret|apiKey|password|workspacePath|privateKey)$/i
const portable=(value:unknown)=>JSON.parse(JSON.stringify(value,(key,v)=>
  privateKey.test(key.replaceAll('_','').replaceAll('-','')) ? undefined : v))

function fileInfo(path:string) {
  const st=lstatSync(path)
  if (!st.isFile() || st.nlink!==1 || realpathSync.native(path)!==path) throw Error('文件不是独立的本机文件')
  return st
}
function folder(path:string) {
  if (!lstatSync(path).isDirectory() || realpathSync.native(path)!==path) throw Error('目录包含链接')
  return path
}
async function read(file:string) {
  const before=fileInfo(file)
  const digest=createHash('sha256')
  for await(const chunk of createReadStream(file)) digest.update(chunk)
  const after=fileInfo(file)
  if(before.ino!==after.ino || before.size!==after.size || before.ctimeMs!==after.ctimeMs) throw Error('读取期间文件改变')
  return {file,hash:digest.digest('hex'),bytes:before.size,stamp:after.ctimeMs}
}

function readSource(home:string) {
  const path=join(folder(home),'workspace.json')
  fileInfo(path)
  const original=readFileSync(path)
  const workspace:Data=JSON.parse(original.toString())
  if(!Array.isArray(workspace.projects)||!Array.isArray(workspace.runs)||!workspace.files)
    throw Error('旧工作区格式无效')
  return {workspace,unchanged(){
    fileInfo(path)
    if(!original.equals(readFileSync(path))) throw Error('旧工作区记录已变化，停止迁移。')
  }}
}

function unique(ids:string[],valid:RegExp) {
  return ids.every(id=>typeof id==='string' && valid.test(id)) && new Set(ids).size===ids.length
}

async function plan(home:string,selected?:Choice[]) {
  const {workspace,unchanged}=readSource(home)
  const data=emptyData()
  const assets:(Asset & {stamp:number})[]=[]
  const choices=selected ?? workspace.projects.map(p=>({id:p.id,name:p.name}))
  if(!unique(choices.map(s=>s.id),sid)||!unique(workspace.projects.map(p=>p.id),sid)||
     !unique(workspace.runs.map(r=>r.id),uuid)||workspace.runs.some(r=>!workspace.projects.some(p=>p.id===r.project)))
    throw Error('扫描组、任务编号重复、格式错误或归属缺失。')
  const allGroups=new Set(workspace.projects.map(p=>p.id))
  const sourceIds=new Set<string>()
  const duplicates=new Map<string,string>()
  async function scanGroup(choice:Choice) {
    const original=workspace.projects.find(p=>p.id===choice.id)
    if (!original) throw Error('选中的扫描组不存在。')
    const p:Project=portable(original)
    if(choice.name!==undefined) p.name=choice.name.trim()
    const sources=[p,...p.references??[],...p.detached??[]]
    const drafts=p.direct??[], runs=workspace.runs.filter(r=>r.project===p.id)
    const lists:InputSet[]=portable(workspace.inputSets?.[p.id]??[])
    const issues:string[]=[], warnings:string[]=[]
    const group={id:p.id,name:p.name,scans:sources.length,detached:p.detached?.length||0,lists:lists.length,
      drafts:drafts.length,workflows:runs.length,versions:p.versions.map(v=>v.number),
      reviews:drafts.filter(d=>d.review).length,marks:drafts.reduce((n,d)=>n+(d.marks?.length??0)+(d.stationReview?.length??0),0),
      inspections:runs.reduce((n,r)=>n+Object.keys(r.inspections??{}).length,0),
      modifiedCopies:0,excluded:0,files:0,bytes:0,issues,warnings}
    if (!p.name||p.name.length>120||!unique(sources.map(s=>s.id),sid)||sources.some(s=>sourceIds.has(s.id)||(s!==p&&allGroups.has(s.id)))||
        !unique(drafts.map(d=>d.id),legacy)) throw Error('扫描组名称、来源或稿件编号无效。')
    const base=join(home,'projects',p.id)
    const start=assets.length
    const planned=new Map<string,Asset>()
    async function add(label:string,file:string,target:string[],expected?:string,source?:string) {
      try {
        const asset={...await read(file),target,source}
        if(expected!==undefined&&asset.hash!==expected)issues.push(label+' 内容与原摘要不符')
        assets.push(asset)
        if(!source)planned.set(relative(base,file).split(sep).join('/'),asset)
        return asset
      }catch{issues.push(label+' 缺失、已变化或不可读取')}
    }
    for(const s of sources){
      sourceIds.add(s.id)
      const file=workspace.files[s.id], label='扫描 '+s.id
      if(!file||basename(file)!==s.file||!/\.(laz|las|xyz|pts|e57|ply)$/i.test(s.file)){
        issues.push(label+' 文件映射无效'); continue
      }
      const expected=workspace.hashes?.[s.id]
      const asset=await add(label,file,['Sources','PointClouds',randomUUID(),s.file],expected,s.id)
      if(!asset)continue
      s.available=true
      if(asset.bytes!==s.bytes)issues.push(label+' 文件大小变化')
      if(!expected){
        if(fingerprint(file)!==(workspace.fingerprints?.[s.id]??s.id))issues.push(label+' 旧指纹不符')
        else warnings.push(label+' 由旧指纹建立内容摘要')
      }
      if(duplicates.has(asset.hash))warnings.push(label+' 与 '+duplicates.get(asset.hash)+' 内容相同，独立保留')
      else duplicates.set(asset.hash,s.id)
      ;(data.hashes??={})[s.id]=asset.hash
    }
    function checkList(list:InputSet) {
      if(!list.items.length||!unique(list.items.map(i=>i.id),sid)||list.items[0].id!==p.id||
         list.items.some((i,j)=>i.digest!==data.hashes?.[i.id]||i.role!==(j===0?'primary':'reference')||
           !sources.some(s=>s.id===i.id&&s.bytes===i.bytes))) issues.push('资料清单或稿件输入与扫描不一致')
    }
    for(const list of lists)checkList(list)
    const mapped=new Map(drafts.map(d=>[d.id,uuid.test(d.id)?d.id:randomUUID()]))
    if(drafts.some(d=>mapped.get(d.id)!==d.id))warnings.push('旧稿件编号将转换为独立工程编号')
    const knownRuns=new Set(runs.map(r=>r.id))
    const versions=new Set(p.versions.map(v=>'v'+v.number+'.lapin'))
    const previewPaths=new Map<string,number>()
    for(const s of sources)if(s.scan){
      if(s.previewId&&!sid.test(s.previewId))issues.push('预览编号无效')
      const rel=(s===p?'':'scans/'+s.id+'/')+(s.previewId?'preview-'+s.previewId+'/':'')+'cloud.bin'
      previewPaths.set(rel,s.scan.samples*16)
    }
    function destination(parts:string[]) {
      const [kind,id,name,sub,file]=parts
      if(previewPaths.has(parts.join('/')))return parts
      if(kind==='versions'&&parts.length===2&&versions.has(id))return parts
      if(kind==='direct'&&parts.length===3&&mapped.has(id)&&/^(?:draft|working|base)\.lapin(?:\.bak)?$/.test(name))
        return [kind,mapped.get(id)!,name]
      if(kind==='runs'&&knownRuns.has(id)){
        if(parts.length===3&&(notebook.test(name)||history.test(name)))return parts
        if(parts.length===5&&name==='audit'&&evidence.test(sub)&&notebook.test(file))return parts
      }
    }
    async function walk(dir:string,parts:string[]){
      for(const entry of readdirSync(folder(dir),{withFileTypes:true})){
        const path=join(dir,entry.name),next=[...parts,entry.name]
        if(entry.isDirectory() && next.length<=4) {await walk(path,next);continue}
        const target=destination(next)
        if(!entry.isFile()||!target) {group.excluded++; continue}
        const key=next.join('/')
        const file=await add(key,path,['.lapin','projects',p.id,...target])
        if(file&&/\.(json|md)$/.test(entry.name)){
          const text=readFileSync(path,'utf8')
          if(/"(?:session|thread_?id|access_?token|authorization|api_?key|password|secret)"\s*:/i.test(text))
            issues.push(key+' 可能含有会话或认证字段')
        }
      }
    }
    if(existsSync(base))await walk(base,[])
    function requireFile(key:string,digest?:string){
      const item=planned.get(key)
      if(!item)issues.push(key+' 缺失')
      else if(digest!==undefined&&item.hash!==digest)issues.push(key+' 内容与记录不符')
      return item
    }
    for(const [key,size] of previewPaths)if(requireFile(key)?.bytes!==size)issues.push(key+' 预览不完整')
    const remap=(id:string)=>{
      const next=mapped.get(id)
      if(!next)issues.push('稿件引用不存在')
      return next??id
    }
    const parents=new Map(drafts.map(d=>[d.id,d.revision?.id]))
    for(const d of drafts){
      const seen=new Set<string>()
      for(let id:string|undefined=d.id;id;id=parents.get(id)){
        if(seen.has(id)){issues.push('修订循环引用');break}
        seen.add(id)
      }
      const dir='direct/'+d.id+'/'
      if(['preparing','modeling','checking'].includes(d.status))issues.push('存在未结束的原生委托')
      if(d.sourceHash&&d.sourceHash!==data.hashes?.[p.id])issues.push('稿件主扫描不匹配')
      if(d.inputSnapshot)checkList(d.inputSnapshot)
      if(d.scanInput&&(d.scanInput.id!==p.id||d.scanInput.bytes!==p.bytes))issues.push('原委托的主扫描不一致')
      if(d.stationReview?.some(note=>!sources.some(s=>s.id===note.source)))issues.push('站点审查资料缺失')
      if(d.status!=='ready'&&d.candidateHash)requireFile(dir+'draft.lapin',d.candidateHash)
      if(d.survey?.stations.some(station=>!sources.some(s=>s.id===station.source)))issues.push('站点资料缺失')
      if(d.status==='ready'){
        if(!d.hash || !d.sourceHash)issues.push('已交付稿件缺少摘要')
        requireFile(dir+'draft.lapin',d.hash)
        const work=planned.get(dir+'working.lapin')
        if(work&&work.hash!==d.hash)group.modifiedCopies++
      }
      if(d.revision){
        d.revision.id=remap(d.revision.id)
        requireFile(dir+'base.lapin',d.revision.hash)
      }
      if(d.recoveredFrom)d.recoveredFrom=remap(d.recoveredFrom)
      for(const mark of d.marks??[])if(mark.origin)mark.origin.draft=remap(mark.origin.draft)
      if(d.review?.version&&!p.versions.some(v=>v.number===d.review?.version&&v.directId===d.id&&v.digest===d.review.hash))
        issues.push('审查决定与正式版本不一致')
      d.id=remap(d.id)
    }
    for(const [i,v] of p.versions.entries()){
      if(!Number.isSafeInteger(v.number)||v.number<1||(i&&v.number<=p.versions[i-1].number)||!v.digest)
        issues.push('正式版本顺序或摘要无效')
      if(v.number!==i+1&&!warnings.includes('保留原版本号空缺'))warnings.push('保留原版本号空缺')
      requireFile('versions/v'+v.number+'.lapin',v.digest)
      if(v.directId){
        if(v.runId!=='direct:'+v.directId)issues.push('正式版本的原生稿件引用冲突')
        v.directId=remap(v.directId)
        v.runId='direct:'+v.directId
      }else if(!knownRuns.has(v.runId))issues.push('正式版本的工作流不存在')
    }
    for(const r of runs){
      const dir='runs/'+r.id+'/'
      if(['queued','running','paused'].includes(r.status))issues.push('工作流尚未结束')
      if([r.parent,r.replacedBy].some(id=>id&&!knownRuns.has(id)))issues.push('工作流修订关系断开')
      if(r.base&&!p.versions.some(v=>v.number===r.base))issues.push('工作流基线版本不存在')
      if(r.draftHash){
        requireFile(dir+'draft.lapin',r.draftHash)
        const work=planned.get(dir+'working.lapin')
        if(work&&work.hash!==r.draftHash)group.modifiedCopies++
      }
      if(r.inherited)requireFile(dir+'input.lapin',r.inherited.hash)
      if(r.detectionHash)requireFile(dir+'detection.json',r.detectionHash)
      if(r.audit?.original)requireFile(dir+'audit/initial/draft.lapin',r.audit.original.hash)
      for(const trial of r.audit?.trials??[])if(trial.hash)requireFile(dir+'audit/trial-'+trial.number+'/draft.lapin',trial.hash)
    }
    data.projects.push(p)
    ;(data.inputSets??={})[p.id]=lists
    group.files=assets.length-start
    group.bytes=assets.slice(start).reduce((sum,a)=>sum+a.bytes,0)
    return group
  }
  const groups=[]
  for(const choice of choices)groups.push(await scanGroup(choice))
  data.runs=portable(workspace.runs.filter(r=>choices.some(c=>c.id===r.project)))
  const bytes=assets.reduce((sum,a)=>sum+a.bytes,0)
  const estimatedBytes=bytes+Buffer.byteLength(JSON.stringify(data))*2+assets.length*4096+1024*1024
  const report={groups,bytes,estimatedBytes,ready:groups.length>0&&groups.every(g=>!g.issues.length)}
  function checkStable(){
    unchanged()
    for(const a of assets)if(fileInfo(a.file).ctimeMs!==a.stamp)throw Error('盘点期间原始文件发生变化。')
  }
  checkStable()
  return {report,data,assets,checkStable}
}

export async function preflight(input:string,choices?:Choice[]){
  return (await plan(resolve(input),choices)).report
}

export async function migrate(input:string,target:string,choices:Choice[]){
  const home=resolve(input),output=resolve(target)
  const parent=folder(dirname(output))
  if(lstatSync(output,{throwIfNoEntry:false})||parent===home||parent.startsWith(home+sep))
    throw Error('请在旧工作区之外指定一个不存在的新工程。')
  if(!choices?.length)throw Error('必须选择扫描组。')
  if(choices.length!==1)throw Error('请为每组点云分别指定独立工程。')
  const {report,data,assets,checkStable}=await plan(home,choices)
  if(!report.ready)throw Error('迁移预检没有通过，请检查报告。')
  const fs=statfsSync(parent)
  if(fs.bavail*fs.bsize<report.estimatedBytes)throw Error('可用空间不足。')
  // The picker only lists immediate children with an entry file. Never publish
  // a partial copy, even if interrupted between a file copy and the SQL commit.
  const temp=mkdtempSync(join(parent,'.lapin-import-'))
  const root=join(temp,'stage')
  createProjectDirectory(root,basename(output))
  for(const asset of assets){
    const to=join(root,...asset.target)
    mkdirSync(dirname(to),{recursive:true})
    copyFileSync(asset.file,to,constants.COPYFILE_EXCL)
    if((await read(to)).hash!==asset.hash)throw Error('复制文件内容不一致，停止发布。')
    if(asset.source){
      data.files[asset.source]=to
      ;(data.fingerprints??={})[asset.source]=fingerprint(to)
    }
  }
  data.revision=1
  const db=new ProjectDirectory(root)
  try {upgradeLayout(db,data);db.commit(data)} finally {db.close()}
  const reopened=new ProjectDirectory(root)
  try {
    const back=reopened.load()
    if(!isDeepStrictEqual(back.runs,data.runs)||!isDeepStrictEqual(back.inputSets,data.inputSets)||
      !isDeepStrictEqual(back.hashes,data.hashes)||!isDeepStrictEqual(back.projects,data.projects))
      throw Error('工程重开后来源或历史不一致。')
  }finally{reopened.close()}
  checkStable()
  if(lstatSync(output,{throwIfNoEntry:false}))throw Error('目标已存在，停止发布。')
  renameSync(root,output)
  try{rmdirSync(temp)}catch{/* Empty staging parent only. */}
  return report
}
