import { hasTileIndex, indexKey } from './scanTiles.ts'
import { tree, visibleRoots, filesIn, publishModel, scanPattern, unusedName } from './projectFiles.ts'
import { readFileSync, createReadStream, existsSync, lstatSync, mkdirSync, rmdirSync, unlinkSync, statSync, readdirSync, copyFileSync, constants, realpathSync } from 'node:fs'
import { basename, join, extname, relative, sep } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import type { DirectDraft, Project, Run, Scan, ScanSource } from '../../ui/src/modules/scan/production/types.ts'
import { builtin, insist, Problem, string } from './policy.ts'
import { cloudCache, home, dataDir, Native } from './native.ts'
import { writeJson, WorkspaceStorage, digestFile, fingerprint, type Storage, type Data } from './storage.ts'
export { digestFile, fingerprint, replaceFile, writeJson, type Data } from './storage.ts'

function newId() { return randomUUID().replaceAll('-','').slice(0,20) }
function retirePreview(dir:string) {
  try {
    if (!lstatSync(dir).isDirectory()) return
    const old=join(dir,'cloud.bin')
    if (existsSync(old)) unlinkSync(old)
    rmdirSync(dir)
  } catch { /* busy files can be retired later */ }
}

export class Store extends EventEmitter {
  readonly storage: Storage
  get dir() { return this.storage.dir }
  get path() { return this.storage.path }
  get runtimeDir() {
    if (!this.storage.project) return this.dir
    const dir = join(home,'runtime')
    mkdirSync(dir,{recursive:true})
    return dir
  }
  close() {
    this.closed=true
    for(const job of this.indexing.values())job.abort()
    this.outputs.clear()
    this.storage.close()
  }
  data: Data
  indexing = new Map<string, AbortController>()
  private closed=false
  get writing(){return [...this.indexing.keys()].some(id=>!this.jobs.has(id))}
  private active=0
  private waiting:Array<()=>void>=[]
  private jobs=new Map<string,Promise<void>>()
  get indexOptions(){
    const value=this.data.indexing
    const parallel=value?.parallel
    return {automatic:value?.automatic!==false,parallel:parallel&&Number.isInteger(parallel)&&parallel>=1&&parallel<=4?parallel:2}
  }
  setIndexOptions(automatic:unknown,parallel:unknown){
    insist(typeof automatic==='boolean'&&typeof parallel==='number'&&Number.isInteger(parallel)&&parallel>=1&&parallel<=4,'索引并行数应为 1 至 4。')
    this.data.indexing={automatic,parallel}
    this.persist()
    this.pump()
  }
  private pump(){
    while(this.waiting.length&&this.active<this.indexOptions.parallel){
      this.active++
      this.waiting.shift()!()
    }
  }
  private slot(){
    return new Promise<void>(resolve=>{this.waiting.push(resolve);this.pump()})
  }
  private repaired=new Set<string>()
  private background=new Map<string,()=>void>()
  private schedule(){
    if(this.closed||!this.indexOptions.automatic)return
    for(const [id,start] of this.background){
      if(this.indexing.size>=this.indexOptions.parallel)return
      this.background.delete(id)
      if(!this.indexing.has(id))start()
    }
  }
  constructor(storage: Storage | string = home) {
    super()
    this.storage = typeof storage === 'string' ? new WorkspaceStorage(storage) : storage
    try {
      this.data = this.storage.load()
      const p=this.data.projects[0]
      if(this.storage.project&&p){
        const d=p.direct?.find(d=>d.status==='ready'&&d.review?.decision!=='rejected')
        insist(!(d&&!d.modelFile&&existsSync(join(this.projectDir(p),'direct',d.id,'working.lapin'))) &&
          !p.versions.some(v=>existsSync(join(this.projectDir(p),'versions','v'+v.number+'.lapin'))),
          '该工程仍使用旧模型目录，请先离线升级工程副本。',409)
      }
    }
    catch (error) { this.close(); throw error }
    for (const project of this.data.projects) for (const source of [project,...project.references??[]]) {
      if (!source.scan || (source.progress!=null&&source.progress<1)) { delete source.progress; delete source.message }
    }
    for(const preset of builtin) if(!this.data.agents.some(a=>a.id===preset.id))
      this.data.agents.push(structuredClone(preset))
    for (const p of this.data.projects) for (const d of p.direct ?? []) {
      if (['preparing','modeling','checking'].includes(d.status)) {
        d.status='failed'
        d.ended=Date.now()
        d.message='服务中断，未交付草稿。请确认上一次 Codex 已退出后再试。'
      }
    }
    for (const r of this.data.runs) {
      if (['running','queued','paused'].includes(r.status)) {
        r.status='failed'
        r.pauseRequested=false
        r.error='上一次会话意外中断。草稿未合入，可以复用原参数重新运行。'
        r.ended=Date.now()
        for (const step of Object.values(r.steps)) if (step.state === 'running') step.state = 'failed'
      }
    }
  }
  // Index regeneration and edits to labels/groups change the revision, but
  // registration is tied to the pinned content. Do not expose registry hashes.
  surveyView(p:Project,d:DirectDraft):DirectDraft {
    if(!d.inputSnapshot)return d
    const sources=new Map([p,...p.references??[]].map(s=>[s.id,s]))
    const matchingSources=d.inputSnapshot.items.flatMap(item=>{
      const s=sources.get(item.id),digest=this.data.hashes?.[item.id]
      return s&&s.available&&s.file===item.file&&s.bytes===item.bytes&&s.scan?.points===item.points&&
        item.role===(s===p?'primary':'reference')&&item.digest&&
        (digest?digest===item.digest:item.revision===(s.revision??0))?[item.id]:[]
    })
    return {...d,matchingSources}
  }
  publicState() {
    const {projects,revision}=this.data
    const files = this.storage.project
    const images=files?.images()
    const paths=files?Object.fromEntries(Object.entries(this.data.files).map(([id,path])=>[id,relative(files.root,path).split(sep).join('/')])):undefined
    const projected=projects.map(p=>p.direct?{...p,direct:p.direct.map(d=>this.surveyView(p,d))}:p)
    return {projects:projected,revision,...(files ? {engineering:{id:files.id,name:files.name,models:files.models(),...(paths&&Object.keys(paths).length?{paths}:{}),...(images?.length?{images}:{})}} : {})}
  }
  persist() {
    const revision = this.data.revision + 1
    const p=this.data.projects[0]
    const undo=p&&publishModel(this,p)
    try { this.storage.commit({...this.data,revision}) }
    catch(error){undo?.();throw error}
    this.data.revision = revision
    this.emit('changed',this.data.revision)
  }
  project(id: string) {
    const p = this.data.projects.find(x=>x.id===id)
    if (!p) throw new Problem('找不到点云项目',404)
    return p
  }
  run(id: string) {
    const r = this.data.runs.find(x=>x.id===id)
    if (!r) throw new Problem('任务不存在',404)
    return r
  }
  projectDir(p: Pick<Project,'id'>) { return join(this.dir,'projects',p.id) }
  runDir(r: Run) { return join(this.projectDir(this.project(r.project)),'runs',r.id) }
  versionFile(p: Project, n: number) {
    return join(this.storage.project?this.dir:this.projectDir(p),'versions', 'v' + n + '.lapin')
  }
  private checkVersionFile(p: Project,n: number,hash: string) {
    const file=this.versionFile(p,n)
    const stat=lstatSync(file,{throwIfNoEntry:false})
    insist(stat?.isFile() && stat.nlink===1 &&
      realpathSync.native(file)===join(realpathSync.native(this.dir),this.storage.project?'':join('projects',p.id),'versions',basename(file)) &&
      digestFile(file)===hash,'正式文件缺失或与记录不一致，请检查版本目录。',409)
    return file
  }
  publishedFile(p: Project,n: number) {
    const version=p.versions.find(v=>v.number===n)
    insist(version,'未发布该版本。',404)
    return this.checkVersionFile(p,n,version.digest)
  }
  // Shared by workflow and native reviews. Never overwrite a numbered file.
  // A retry after a failed manifest write can reuse only the exact same bytes.
  stageVersion(p: Project,base:number,input:string,hash:string) {
    const latest=p.versions.at(-1)
    insist((latest?.number??0)===base,'正式模型已有新版本。请基于最新版重新审查。',409)
    if(latest)this.publishedFile(p,latest.number)
    insist(digestFile(input)===hash,'草稿文件已变化，合入已停止。',409)
    const project=this.projectDir(p)
    insist(realpathSync.native(project)===join(realpathSync.native(this.dir),'projects',p.id),'项目目录无效。',409)
    const dir=join(this.storage.project?this.dir:project,'versions')
    mkdirSync(dir,{recursive:true})
    insist(realpathSync.native(dir)===join(realpathSync.native(this.storage.project?this.dir:project),'versions'),'正式版本目录无效。',409)
    const n=base+1, output=this.versionFile(p,n)
    if(!lstatSync(output,{throwIfNoEntry:false}))copyFileSync(input,output,constants.COPYFILE_EXCL)
    this.checkVersionFile(p,n,hash)
    return n
  }
  // Display resources have no entry in the input registry or its audit snapshots.
  private outputs=new Map<string,{project:string;source:ScanSource;stamp:string}>()
  viewProject(id:string):Project {
    if(id==='00000000000000000000'&&this.storage.project&&!this.data.projects.length)
      return {id,file:'',bytes:0,name:'',available:false,versions:[]}
    return this.project(id)
  }
  displaySource(p:Project,id:string){
    const entry=this.outputs.get(id)
    return entry?.project===p.id?entry.source:this.scanSource(p,id)
  }
  private outputFile(name:string){
    const root=this.storage.project?.root
    insist(root&&typeof name==='string'&&visibleRoots.includes(name.split('/')[0])&&name.includes('/')&&scanPattern.test(name)&&
      name.split('/').every(x=>x&&x!=='.'&&x!=='..'&&!/[\\:\0]/.test(x)),'请选择工程目录内的点云。')
    const file=join(root,name)
    const stat=lstatSync(file,{throwIfNoEntry:false})
    insist(stat?.isFile()&&stat.nlink===1&&realpathSync.native(file)===file,'点云文件已移动或不可用。',409)
    return file
  }
  private output(p:Project,name:string){
    const file=this.outputFile(name),stamp=indexKey(file)
    const id=createHash('sha256').update(p.id+'/'+name).digest('hex').slice(0,24)
    const previous=this.outputs.get(id)
    if(previous?.stamp===stamp)return previous.source
    insist(!this.indexing.has(id),'点云文件正在更新。',409)
    const source:ScanSource={id,file:basename(file),bytes:statSync(file).size,available:true,output:name}
    this.outputs.set(id,{project:p.id,source,stamp})
    // Only reuse a sample generation paired with this file's native cache key.
    try{
      const {previewId,scan,version}=JSON.parse(readFileSync(join(this.scanDir(p,source),'view.json'),'utf8'))
      const box=(a:number[])=>Array.isArray(a)&&a.length===6&&a.every(Number.isFinite)
      if(version===1&&typeof previewId==='string'&&Number.isSafeInteger(scan.points)&&Number.isSafeInteger(scan.samples)&&
        scan.points>=scan.samples&&scan.samples>0&&box(scan.core)&&box(scan.bounds)&&box(scan.box)&&
        statSync(join(this.previewDir(p,source,previewId),'cloud.bin')).size===scan.samples*16&&
        (scan.points===scan.samples||hasTileIndex(file,source.bytes,scan.points)))
        Object.assign(source,{previewId,scan,progress:1})
    }catch{/* New or incomplete cache. */}
    return source
  }
  async viewOutput(p:Project,name:string,rebuild=false){
    const source=this.output(p,name)
    await (this.jobs.get(source.id)??this.index(p,source,rebuild))
    this.source(source)
    insist(source.scan&&!source.error,source.error||'点云索引失败。',409)
    return source
  }
  // Results appear in the catalogue, never in the modelling input registry or the viewport by default.
  catalog(rebuild?:unknown){
    const project=this.storage.project
    insist(project,'请先打开工程。')
    const p=this.data.projects[0]??this.viewProject('00000000000000000000')
    const folders:string[]=[]
    const files=tree(project.root,folders)
    let changed=false
    const tracked=new Set(Object.values(this.data.files))
    if(files.some(n=>n.startsWith('Sources/')&&scanPattern.test(n)&&!tracked.has(join(project.root,n))))
      void this.discoverFiles().catch(()=>{/* Files can be moved during discovery. */})
    const items:ScanSource[]=[]
    const registered=new Map([p,...p.references??[]].map(s=>[this.data.files[s.id],s]))
    const selected=new Set<string>()
    if(rebuild!==undefined){
      insist(Array.isArray(rebuild)&&rebuild.length>0&&rebuild.every(n=>typeof n==='string'&&files.includes(n)&&scanPattern.test(n)),'请选择工程内的点云。')
      for(const name of rebuild)selected.add(name)
    }
    this.background.clear()
    for(const [path,input] of registered){
      if(!path||this.indexing.has(input.id))continue
      const available=input.available
      try{input.available=this.source(input)===path}
      catch{input.available=false}
      if(available!==input.available)changed=true
    }
    if(changed)this.persist()
    for(const name of files){
      if(!scanPattern.test(name))continue
      const path=join(project.root,name)
      const input=registered.get(path)
      if(name.startsWith('Sources/')&&!tracked.has(path))continue
      let s:ScanSource
      if(input?.available)s=input
      else {
        // A changed original cannot silently take over a pinned input identity.
        try{s=this.output(p,name)}catch{continue}
        items.push(s)
      }
      if(this.indexing.has(s.id))continue
      if(selected.has(name))void this.index(p,s,true)
      else if(this.indexOptions.automatic&&!s.error&&(!s.scan||s.tilesMissing&&!this.repaired.has(s.id)))
        this.background.set(s.id,()=>{
          if(s.tilesMissing)this.repaired.add(s.id)
          void this.index(p,s)
        })
    }
    this.schedule()
    return {files,folders,items,settings:this.indexOptions,queued:[...this.background.keys()]}
  }
  changedOutputs(p:Project,ids:string[],previews?:Record<string,string>){
    insist(Array.isArray(ids)&&ids.length<=2048,'点云列表无效。')
    return ids.filter(id=>{
      const entry=this.outputs.get(id)
      if(entry?.project!==p.id||previews&&entry.source.previewId!==previews[id])return true
      try{return indexKey(this.outputFile(entry.source.output!))!==entry.stamp}catch{return true}
    })
  }
  source(s: ScanSource) {
    if(s.output){
      const entry=this.outputs.get(s.id)
      const file=this.outputFile(s.output)
      insist(entry?.source===s&&entry.stamp===indexKey(file),'点云文件已更改，请重新加载。',409)
      return file
    }
    const path = this.data.files[s.id]
    if (path && existsSync(path)) this.storage.checkSource?.(path)
    // Pre-multiple-source workspaces used the path fingerprint as project ID.
    const expected = this.data.fingerprints?.[s.id] ?? s.id
    insist(path && existsSync(path) && fingerprint(path)===expected,'源文件已经变化或不可用，请刷新数据源后重新建模。',409)
    return path
  }
  scanSource(p: Project, id: string): ScanSource {
    const source = p.id===id ? p : p.references?.find(s=>s.id===id)
    insist(source,'此项目中找不到该点云。',404)
    return source
  }
  scanDir(p: Pick<Project,'id'>, s: ScanSource) {
    if(s.output){
      const entry=this.outputs.get(s.id)
      insist(entry?.source===s&&entry.project===p.id,'点云缓存已失效。',409)
      return join(cloudCache,'views',entry.stamp)
    }
    return p.id===s.id ? this.projectDir(p) : join(this.projectDir(p),'scans',s.id)
  }
  previewDir(p: Pick<Project,'id'>, s: ScanSource, generation = s.previewId) {
    const base = this.scanDir(p,s)
    if (generation === undefined) return base
    insist(typeof generation === 'string' && /^[a-f0-9]{20}$/.test(generation),'点云预览编号无效。')
    return join(base,'preview-' + generation)
  }
  private register(input: string, hash?: string): ScanSource {
    this.storage.checkSource?.(input)
    const file=realpathSync.native(input), id=newId()
    const source={id,file:basename(file),bytes:statSync(file).size,available:true}
    ;(this.data.fingerprints??={})[id]=fingerprint(file)
    if (hash) (this.data.hashes??={})[id]=hash
    this.data.files[id]=file
    return source
  }
  addSource(input: string, name?: string, hash?: string) {
    const file=realpathSync(input), key=fingerprint(file)
    const canonical=fingerprint(realpathSync.native(input))
    const existing=this.data.projects.find(p=>[key,canonical].includes(this.data.fingerprints?.[p.id]??p.id))
    if (existing) { existing.available=true; return existing }
    // Synchronous with registration, including concurrent first uploads.
    insist(!this.storage.project || !this.data.projects.length,'工程已有点云，请刷新后追加到现有点云。',409)
    const source=this.register(file,hash)
    const p: Project={ ...source, name:name||basename(file,extname(file)).slice(0,60), versions:[] }
    this.data.projects.push(p)
    return p
  }
  expectedHash(p: Project,s: ScanSource) {
    const hash=this.data.hashes?.[s.id]
    if (hash || p!==s) return hash
    const trusted=new Set(p.direct?.filter(d=>d.status==='ready'&&d.sourceHash&&(!d.inputSnapshot||d.inputSnapshot.items.some(i=>i.id===p.id&&i.digest===d.sourceHash))).map(d=>d.sourceHash))
    return trusted.size===1?[...trusted][0]:undefined
  }
  // All project edits compare the exact resource revision the user saw.
  editScan(p:Project, data:Record<string,unknown>) {
    const restore=data.action==='restore'
    const s=restore?p.detached?.find(x=>x.id===data.source):this.scanSource(p,String(data.source))
    insist(s,'找不到解除关联的参照。',404)
    const version=s.revision??0
    insist(data.revision===version,'资料已更新，请刷新后再试。',409)
    const prior={...s}, refs=p.references, detached=p.detached
    if(data.action==='detach'||restore) {
      insist(s!==p,'主点云不能解除关联。',409)
      insist(!this.indexing.has(s.id),'正在索引此点云，请稍后再试。',409)
      if (restore) {
        const hash=this.expectedHash(p,s)
        insist(!hash||![p,...refs??[]].some(x=>this.expectedHash(p,x)===hash),'已存在相同点云。',409)
        p.detached=detached!.filter(x=>x!==s)
        p.references=[...refs??[],s]
        this.checkScan(p,s)
      } else {
        p.references=refs!.filter(x=>x!==s)
        p.detached=[...detached??[],s]
      }
    } else if(data.action==='edit') {
      const text=(v:unknown,limit:number)=>{
        insist(typeof v==='string'&&v.length<=limit&&!/[\x00-\x1f]/.test(v),'名称或分组无效。')
        return v.trim()||undefined
      }
      const label=text(data.label,80), group=text(data.group,48)
      Object.assign(s,{label,group})
    } else throw new Problem('未知的点云操作。')
    s.revision=version+1
    try { this.persist() } catch(e) {
      Object.assign(s,{label:undefined,group:undefined,revision:undefined},prior)
      p.references=refs
      p.detached=detached
      throw e
    }
  }
  relink(p:Project,id:string,version:number,file:string,hash:string) {
    const s=this.scanSource(p,id)
    insist((s.revision??0)===version&&!this.indexing.has(id),'资料已更新或正在索引。',409)
    const expected=this.expectedHash(p,s)
    insist(expected,'旧记录缺少原始摘要，无法安全重连。请保留旧稿并另建项目。',409)
    insist(hash===expected && extname(file).toLowerCase()===extname(s.file).toLowerCase(),'文件内容或格式与原记录不同，未替换。',409)
    let valid=false
    try { this.source(s); valid=true } catch { /* missing or changed */ }
    insist(!valid,'原资料仍然可用，请刷新目录。',409)
    // The .NET indexer expands Windows 8.3 paths before deriving the cache key.
    this.storage.checkSource?.(file)
    file=realpathSync.native(file)
    const before={...s}, old=this.data.files[id], fingerprints=this.data.fingerprints??={}, hashes=this.data.hashes??={}
    const stamp=fingerprints[id], previous=hashes[id]
    fingerprints[id]=fingerprint(file)
    hashes[id]=hash
    this.data.files[id]=file
    Object.assign(s,{available:true,revision:version+1,file:basename(file),error:undefined})
    try { this.persist() } catch(e) {
      Object.assign(s,{revision:undefined},before)
      fingerprints[id]=stamp
      hashes[id]=previous
      this.data.files[id]=old
      throw e
    }
    if(this.indexOptions.automatic)void this.index(p,s,true)
    return {id:p.id,source:id}
  }
  async importScan(file:string, hash:string, project?:Project, name?:string, existingFile=false) {
    if (project&&!existingFile) {
      // Only hash legacy files on a possible size match. The final duplicate
      // check and registration are synchronous, even for parallel uploads.
      const size=statSync(file).size
      for (const s of [project,...project.references??[]]) {
        if (s.bytes!==size || this.data.hashes?.[s.id] || !s.available) continue
        const digest=createHash('sha256')
        for await (const chunk of createReadStream(this.source(s))) digest.update(chunk)
        this.source(s)
        ;(this.data.hashes??={})[s.id]=digest.digest('hex')
      }
      insist(![project,...project.references??[]].some(s=>this.data.hashes?.[s.id]===hash),'项目中已有内容相同的点云。',409)
    }
    const p=project??this.addSource(file,name,hash)
    const s=project?this.register(file,hash):p
    if (project) (project.references??=[]).push(s)
    try { this.persist() } catch(error) {
      if (project) project.references!.pop()
      else this.data.projects.pop()
      delete this.data.files[s.id]
      delete this.data.hashes?.[s.id]
      delete this.data.fingerprints?.[s.id]
      throw error
    }
    if(this.indexOptions.automatic){
      this.background.set(s.id,()=>{void this.index(p,s)})
      this.schedule()
    }
    return {id:p.id,source:s.id}
  }
  private discovery?:Promise<void>
  discoverFiles(){
    return this.discovery??=this.readSources().finally(()=>{this.discovery=undefined})
  }
  private async readSources(){
    if(!this.storage.project)return
    const root=this.storage.imports
    for(const {file,name} of filesIn(root)){
      if(!scanPattern.test(name)||Object.values(this.data.files).includes(file))continue
      this.storage.checkSource?.(file)
      const stamp=fingerprint(file),hash=createHash('sha256')
      for await(const chunk of createReadStream(file))hash.update(chunk)
      if(this.closed||stamp!==fingerprint(file)||Object.values(this.data.files).includes(file))continue
      const p=this.data.projects[0],digest=hash.digest('hex')
      const match=p&&[p,...p.references??[]].find(s=>this.data.hashes?.[s.id]===digest)
      if(match&&!match.available&&!existsSync(this.data.files[match.id])&&extname(file).toLowerCase()===extname(match.file).toLowerCase()){
        this.relink(p,match.id,match.revision??0,file,digest)
        continue
      }
      await this.importScan(file,digest,p,undefined,true)
    }
  }
  private checkScan(p:Project,s:ScanSource) {
    let file:string
    try { file=this.source(s); s.available=true } catch { s.available=false; return }
    if(!this.storage.project||!s.scan||this.indexing.has(s.id))return
    try{
      const preview=statSync(join(this.previewDir(p,s),'cloud.bin'),{throwIfNoEntry:false})
      s.tilesMissing=preview?.size!==s.scan.samples*16||
        s.scan.points>s.scan.samples&&!hasTileIndex(file,s.bytes,s.scan.points)
    }catch{ s.tilesMissing=true }
  }
  discover() {
    for (const p of this.data.projects) for (const s of [p,...p.references??[]]) {
      this.checkScan(p,s)
    }
    if (!this.storage.project && existsSync(dataDir)) for (const entry of readdirSync(dataDir, {withFileTypes:true})) {
      if (entry.isFile() && /\.(laz|las|e57|ply|xyz|pts)$/i.test(entry.name)) this.addSource(join(dataDir,entry.name))
    }
    this.persist()
  }
  queueIndexes(p:Project,ids:unknown){
    insist(Array.isArray(ids)&&ids.length>0&&ids.length<=1+(p.references?.length??0),'请选择项目内的点云。')
    // Resolve the entire selection before submitting work.
    const selected=[...new Set(ids)].map(id=>this.scanSource(p,string(id,128,'点云编号')))
    const pending=selected.filter(s=>s.available&&!this.indexing.has(s.id))
    for(const s of pending)void this.index(p,s,true,true)
    if(pending.length)this.persist()
    return {queued:pending.length,skipped:selected.length-pending.length}
  }
  async index(p: Project, s: ScanSource=p, rebuild=false, batch=false) {
    const job=this.jobs.get(s.id)
    if(job)return job
    this.background.delete(s.id)
    const pending=this.buildIndex(p,s,rebuild,batch)
    this.jobs.set(s.id,pending)
    try{await pending}finally{this.jobs.delete(s.id);this.schedule()}
  }
  private async buildIndex(p: Project, s: ScanSource, rebuild:boolean, batch:boolean) {
    if (this.closed||this.indexing.has(s.id)) return
    const publish=()=>{if(!s.output&&!this.closed)this.persist()}
    // Never rewrite an in-flight viewport response. Windows can deny both
    // truncation and replacement while another process reads the old preview.
    const previousDir=this.previewDir(p,s), previousId=s.previewId
    const previewId=newId(), dir=this.previewDir(p,s,previewId)
    // Startup: a valid sample alone cannot serve zoomed-in views. Keep the preview
    // usable while repairing a missing tile cache once, never on each tile request.
    const prior=s.scan&&statSync(join(previousDir,'cloud.bin'),{throwIfNoEntry:false})?.size===s.scan.samples*16?s.scan:undefined
    if(!rebuild&&prior){
      if(!this.storage.project||!s.available||prior.points<=prior.samples)return
      try{ if(hasTileIndex(this.source(s),s.bytes,prior.points))return }catch{return}
    }
    const cancel=new AbortController()
    this.indexing.set(s.id,cancel)
    const slot=this.slot()
    let created=false
    let engine: Native | undefined
    try {
      Object.assign(s,{error:undefined,scan:prior,progress:0,message:'等待索引'})
      if(!batch)publish()
      await slot
      cancel.signal.throwIfAborted()
      const source=this.source(s)
      if (!s.output&&!this.data.hashes?.[s.id]) {
        const digest=createHash('sha256')
        for await (const chunk of createReadStream(source,{signal:cancel.signal})) digest.update(chunk)
        this.source(s)
        const hash=digest.digest('hex')
        const expected=this.expectedHash(p,s)
        insist(!expected||expected===hash,'点云与历史来源摘要不一致。',409)
        ;(this.data.hashes??={})[s.id]=hash
      }
      mkdirSync(this.scanDir(p,s),{recursive:true})
      mkdirSync(dir)
      created=true
      s.message='正在构建空间索引'
      publish()
      engine=new Native(cancel.signal)
      let last=0
      const scan=await engine.call<Scan>({op:'open',source,dir},(progress,message)=>{
        if (Date.now()-last<500) return
        last=Date.now()
        Object.assign(s,{progress,message})
        publish()
      })
      insist(scan.points && scan.samples && scan.bounds?.length===6 && scan.box?.length===6 &&
        statSync(join(dir,'cloud.bin')).size===scan.samples*16,'点云预览数据不完整')
      this.source(s)
      const tilesMissing=!!this.storage.project&&scan.points>scan.samples&&!hasTileIndex(source,s.bytes,scan.points)
      if(s.output)writeJson(join(this.scanDir(p,s),'view.json'),{version:1,previewId,scan})
      Object.assign(s,{previewId,scan,tilesMissing,message:tilesMissing?'分块不可用 · 保留预览':undefined,progress:1,revision:(s.revision??0)+1})
    } catch(e) {
      s.error=e instanceof Problem?e.message:'索引失败，请检查文件内容、格式与本机点云服务。'
      s.progress=undefined
      s.message=undefined
      if(prior&&s.available){
        try{
          const file=this.source(s)
          s.tilesMissing=prior.points>prior.samples&&!hasTileIndex(file,s.bytes,prior.points)
          s.message='重建失败 · 保留预览'
          s.error=undefined
        }catch{ /* The source itself is no longer valid. */ }
      }
    } finally {
      this.active--
      this.pump()
      engine?.close()
      this.indexing.delete(s.id)
      publish()
      // Retire only generated previews after the new pointer commits. Leave
      // any busy file for later maintenance, never delete a scan directory.
      const retired = s.previewId === previewId ? (previousId ? previousDir : undefined) : dir
      if (created && retired) retirePreview(retired)
    }
  }
  inspect(r: Run, hash: string, key: string, confirm: boolean, note: string) {
    const p=this.project(r.project)
    insist(r.status==='review' && r.draftHash && r.draftHash===hash && (p.versions.at(-1)?.number||0)===r.base,'请先刷新草稿及正式版本。',409)
    insist(r.elements.some(e=>e.key===key),'找不到该构件。')
    const time=Date.now()
    if(confirm) (r.inspections??={})[key]={time,note}
    else if (r.inspections) delete r.inspections[key]
    r.log.push({agent:'human',text:(confirm?'核对构件 ':'撤销核对 ')+key,detail:note,time})
    this.persist()
  }
  // Promotion is an append-only version, with a compare-and-swap on the reviewed base.
  // All approval checks and the manifest write run in one event-loop turn.
  approve(r: Run, hash: string, acceptWarnings: boolean, decision: string) {
    const p = this.project(r.project)
    insist(r.status==='review' && r.draftHash && hash===r.draftHash,'请刷新并重新审查当前草稿。',409)
    this.source(p)
    insist(r.elements.length>0,'空草稿无法合入')
    insist(acceptWarnings || (!r.elements.some(e=>e.issues.length) && !r.skipped.length && !r.audit?.discoveries?.length),
      '请查看并明确确认草稿中标记的风险及遗漏项。',409)
    const n=this.stageVersion(p,r.base,join(this.runDir(r),'draft.lapin'),hash)
    const undo=structuredClone(r)
    r.approved=Date.now()
    r.status='merged'
    r.decision=decision
    r.log.push({time:r.approved,agent:'human',text:'批准合入正式模型 v'+n,detail:decision})
    p.versions.push({number:n,runId:r.id,time:r.approved,digest:hash,count:r.elements.length})
    try { this.persist() } catch(e) {
      p.versions.pop()
      this.data.runs[this.data.runs.indexOf(r)]=undo
      throw e
    }
  }
  makeImport(name: string) {
    if(this.storage.project){
      insist(basename(name)===name&&scanPattern.test(name)&&!/[\\/:]/.test(name),'无效点云文件名。')
      const root=this.storage.imports
      return join(root,unusedName(root,name))
    }
    const dir=join(this.storage.imports,randomUUID())
    mkdirSync(dir,{recursive:true})
    return join(dir,name)
  }
}
