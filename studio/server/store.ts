import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync, statSync, readdirSync, copyFileSync, constants, realpathSync } from 'node:fs'
import { basename, join, extname } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import type { Project, Run, Scan, StudioState } from '../../ui/src/modules/scan/production/types.ts'
import { builtin, insist, Problem } from './policy.ts'
import { home, dataDir, Native } from './native.ts'

// Windows can briefly deny replacement while an indexer or reader holds the
// manifest. Keep the same flushed bytes and the old manifest throughout. The
// synchronous bound preserves Store.approve's single-turn compare-and-swap.
export function replaceFile(commit:()=>void, windows=process.platform==='win32') {
  for(let i=0;;i++){
    try { commit(); return }
    catch(error) {
      const code=(error as NodeJS.ErrnoException)?.code
      if(!windows||i>=5||!['EPERM','EBUSY','EACCES'].includes(code??''))throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10*2**i)
    }
  }
}
export function writeJson(path: string, data: unknown) {
  const tmp = path + '.new'
  writeFileSync(tmp, JSON.stringify(data),{flush:true})
  replaceFile(()=>renameSync(tmp,path))
}
export const digestFile = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex')
export function fingerprint(path: string) {
  const info = statSync(path)
  return createHash('sha256').update(path + ':' + info.size + ':' + info.mtimeMs).digest('hex').slice(0,20)
}
export type Data = Omit<StudioState, 'providers'> & { files: Record<string,string> }
export class Store extends EventEmitter {
  path: string
  dir: string
  data: Data
  indexing = new Map<string, AbortController>()
  constructor(dir = home) {
    super()
    this.dir = dir
    this.path = join(dir,'workspace.json')
    mkdirSync(dir,{recursive:true})
    this.data = existsSync(this.path) ? JSON.parse(readFileSync(this.path,'utf8')) : {
      projects: [], runs: [], agents: structuredClone(builtin), files: {}, revision: 0, templates: [],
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
  publicState() {
    const {projects,agents,templates,runs,revision}=this.data
    return { projects,agents,templates,runs,revision }
  }
  persist() {
    this.data.revision++
    writeJson(this.path,this.data)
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
  projectDir(p: Project) { return join(this.dir,'projects',p.id) }
  runDir(r: Run) { return join(this.projectDir(this.project(r.project)),'runs',r.id) }
  versionFile(p: Project, n: number) {
    return join(this.projectDir(p),'versions', 'v' + n + '.lapin')
  }
  private checkVersionFile(p: Project,n: number,hash: string) {
    const file=this.versionFile(p,n)
    const stat=lstatSync(file,{throwIfNoEntry:false})
    insist(stat?.isFile() && stat.nlink===1 &&
      realpathSync.native(file)===join(realpathSync.native(this.dir),'projects',p.id,'versions','v'+n+'.lapin') &&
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
    const dir=join(project,'versions')
    mkdirSync(dir,{recursive:true})
    insist(realpathSync.native(dir)===join(realpathSync.native(project),'versions'),'正式版本目录无效。',409)
    const n=base+1, output=this.versionFile(p,n)
    if(!lstatSync(output,{throwIfNoEntry:false}))copyFileSync(input,output,constants.COPYFILE_EXCL)
    this.checkVersionFile(p,n,hash)
    return n
  }
  source(p: Project) {
    const path = this.data.files[p.id]
    insist(path && existsSync(path) && fingerprint(path)===p.id,'源文件已经变化或不可用，请刷新数据源后重新建模。',409)
    return path
  }
  addSource(input: string, name?: string) {
    const file=realpathSync(input)
    const id=fingerprint(file)
    const existing = this.data.projects.find(x => x.id===id)
    if (existing) { existing.available=true; return existing }
    const info = statSync(file)
    const base=basename(file)
    const p: Project={ id, name: name || base.slice(0,-extname(base).length).slice(0,60),
      file:base, bytes:info.size,versions:[],available:true }
    this.data.projects.push(p)
    this.data.files[id]=file
    return p
  }
  discover() {
    for (const p of this.data.projects) {
      try { this.source(p); p.available=true } catch { p.available=false }
    }
    if (existsSync(dataDir)) for (const entry of readdirSync(dataDir, {withFileTypes:true})) {
      if (entry.isFile() && /\.(laz|las|e57|ply|xyz|pts)$/i.test(entry.name)) this.addSource(join(dataDir,entry.name))
    }
    this.persist()
  }
  async index(p: Project) {
    if (this.indexing.has(p.id)) return
    const dir = this.projectDir(p)
    if (p.scan && existsSync(join(dir,'cloud.bin'))) return
    const cancel = new AbortController()
    this.indexing.set(p.id,cancel)
    let engine: Native | undefined
    try {
      const source=this.source(p)
      mkdirSync(dir,{recursive:true})
      p.error=undefined
      p.progress=0
      p.message='正在构建空间索引'
      this.persist()
      engine = new Native(cancel.signal)
      let last = 0
      const scan = await engine.call<Scan>({op:'open',source,dir},(progress,message)=>{
        if (Date.now()-last<500) return
        last=Date.now()
        Object.assign(p,{progress,message})
        this.persist()
      })
      insist(scan.points && scan.samples && scan.bounds?.length === 6 && scan.box?.length === 6 &&
        statSync(join(dir,'cloud.bin')).size === scan.samples*16,'点云预览数据不完整')
      this.source(p)
      p.scan=scan
      p.message=undefined
      p.progress=1
    } catch(e) { p.error=(e as Error).message; p.progress=undefined }
    finally {
      engine?.close()
      this.indexing.delete(p.id)
      this.persist()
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
    const dir=join(this.dir,'imports',randomUUID())
    mkdirSync(dir,{recursive:true})
    return join(dir,name)
  }
}
