import {filesIn,ensureFolder,scanPattern} from './projectFiles.ts'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { insist, Problem } from './policy.ts'
import { emptyData, fingerprint, type Data, type ProjectFiles, type Storage } from './storage.ts'

const entry = 'project.lapinproj'
const version = 1
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const sourceId = /^[a-f0-9]{20}$/
const validName = (s: unknown): s is string => typeof s === 'string' && s.length > 0 && s.length <= 160 &&
  s === s.trim() && !/[<>:"/\\|?*\x00-\x1f]|\.$/.test(s) && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s)
const validImage = (s:string) => validName(s) && /^.+\.(png|jpe?g|webp)$/i.test(s)
const validModel = (s: string) => validName(s) && /^.+\.lapin$/.test(s)

function directory(path: string) {
  insist(lstatSync(path).isDirectory() && realpathSync.native(path) === path, '工程目录已移动或包含链接。',409)
  return path
}
function file(path: string) {
  const stat = lstatSync(path)
  insist(stat.isFile() && stat.nlink === 1 && realpathSync.native(path) === path, '工程文件必须是独立的本地文件。',409)
  return path
}

// Only needed when the source stamp changes (including moving the project).
// Bounded memory even for a multi-GiB scan. This runs before the server listens.
function contentDigest(path: string) {
  const fd = openSync(path,'r')
  try {
    const hash = createHash('sha256'), buffer = Buffer.allocUnsafe(1024 * 1024)
    for (let n; (n = readSync(fd,buffer)) > 0;) hash.update(buffer.subarray(0,n))
    return hash.digest('hex')
  } finally { closeSync(fd) }
}

function readEntry(input: string) {
  const candidate = resolve(input)
  const root = lstatSync(candidate).isDirectory() ? candidate : dirname(candidate)
  insist(candidate === root || basename(candidate) === entry,'请打开工程目录或 project.lapinproj。')
  insist(lstatSync(root).isDirectory(),'请选择本机工程目录。')
  const path = realpathSync.native(root)
  const manifest = file(join(path,entry))
  insist(lstatSync(manifest).size < 4096,'工程入口文件过大。')
  const data = JSON.parse(readFileSync(manifest,'utf8'))
  insist(data?.format === 'lapin-project' && data.version === version,'不支持该工程格式或版本。')
  insist(typeof data.id === 'string' && uuid.test(data.id) && validName(data.name),'工程身份或名称无效。')
  return {root:path,id:data.id as string,name:data.name as string}
}

export function createProjectDirectory(target: string, name = basename(resolve(target))) {
  insist(validName(name),'工程名称无效。')
  const root = resolve(target)
  // The parent must exist. Never initialize in, overwrite or remove an existing directory.
  mkdirSync(root)
  const header = {format:'lapin-project',version,id:randomUUID(),name}
  for (const sub of ['Models','Sources','Workspace','Deliverables','.lapin/projects','.lapin/versions'])
    mkdirSync(join(root,sub),{recursive:true})
  const db = new DatabaseSync(join(root,'.lapin','project.db'))
  try {
    db.exec('PRAGMA journal_mode=DELETE; BEGIN IMMEDIATE; ' +
      'CREATE TABLE identity(id TEXT PRIMARY KEY, format INTEGER NOT NULL, revision INTEGER NOT NULL, settings TEXT NOT NULL) STRICT;' +
      'CREATE TABLE surveys(id TEXT PRIMARY KEY, payload TEXT NOT NULL, inputs TEXT NOT NULL) STRICT;' +
      'CREATE TABLE sources(id TEXT PRIMARY KEY, survey TEXT NOT NULL REFERENCES surveys(id), location TEXT NOT NULL UNIQUE, digest TEXT NOT NULL, stamp TEXT NOT NULL) STRICT;' +
      'CREATE TABLE runs(id TEXT PRIMARY KEY, survey TEXT NOT NULL REFERENCES surveys(id), payload TEXT NOT NULL) STRICT;')
    const {agents,templates} = emptyData()
    db.prepare('INSERT INTO identity VALUES(?,?,0,?)').run(header.id,version,JSON.stringify({agents,templates,sourceBase:'Sources'}))
    db.exec('COMMIT')
  } finally { db.close() }
  // Publish the entry last. A partial creation cannot masquerade as a ready project.
  const path = join(root,entry)
  writeFileSync(path,JSON.stringify(header,null,2)+'\n',{flag:'wx',flush:true})
  return path
}

export class ProjectDirectory implements Storage {
  readonly root: string
  readonly project: ProjectFiles
  readonly path: string
  readonly dir: string
  get imports() { return directory(join(this.root,'Sources')) }
  private readonly db: DatabaseSync

  constructor(input: string) {
    const {root,id,name} = readEntry(input)
    this.root = root
    this.dir = directory(join(root,'.lapin'))
    directory(join(this.dir,'projects'))
    directory(join(root,'Sources'))
    const models = directory(join(root,'Models'))
    const images=this.imports
    this.project = {
      root,
      images:()=>Array.from(filesIn(images),f=>f.name).filter(name=>validImage(basename(name))).sort(),
      image:name=>{
        insist(typeof name==='string'&&name.split('/').every(validName)&&validImage(basename(name)),'请选择工程中的图片。')
        return file(join(directory(images),name))
      },
      id,name,
      models: () => readdirSync(directory(models),{withFileTypes:true})
        .filter(e => e.isFile() && validModel(e.name) && lstatSync(join(models,e.name)).nlink === 1)
        .map(e => e.name).sort(),
      model: (name,create) => {
        insist(validModel(name),'请输入有效的模型文件名。')
        const path = join(directory(models),name)
        if (!create) return file(path)
        insist(!lstatSync(path,{throwIfNoEntry:false}),'已有同名模型，请使用其他名称。',409)
        return path
      },
    }
    this.path = file(join(this.dir,'project.db'))
    for (const suffix of ['-journal','-wal','-shm'])
      if (lstatSync(this.path+suffix,{throwIfNoEntry:false})) file(this.path+suffix)
    this.db = new DatabaseSync(this.path)
    try {
      // SQLite retains the OS lock across commits and releases it on process exit.
      this.db.exec('PRAGMA trusted_schema=OFF; PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE')
      const rows = this.db.prepare('SELECT id,format FROM identity').all()
      insist(!this.db.prepare('SELECT 1 FROM surveys LIMIT 1 OFFSET 1').get(),'一个工程只能包含一组点云。请先离线拆分工程。',409)
      insist(rows.length === 1 && rows[0].id === id && rows[0].format === version,'工程入口与数据库不匹配。',409)
      for(const dir of ['Workspace','Deliverables'])ensureFolder(root,dir)
      ensureFolder(this.dir,'versions')
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.close()
      if (error instanceof Problem) throw error
      throw new Problem('工程已在其他进程中打开，或数据库不可用。请关闭后重试。',409)
    }
  }

  private closed = false
  close() {
    if (!this.closed) this.db.close()
    this.closed = true
  }

  private location(path: string) {
    const root = join(this.root,'Sources')
    const parts = relative(root,path).split(sep)
    insist(parts.length>0 && parts.every(validName) && scanPattern.test(basename(path)) && join(root,...parts) === path,
      '扫描必须是工程内的受管文件。',409)
    return parts.join('/')
  }

  checkSource(path: string) {
    this.location(path)
    file(path)
  }

  load(): Data {
    const db = this.db
    const meta = db.prepare('SELECT revision,settings FROM identity').get()!
    const {agents,templates,sourceBase} = JSON.parse(String(meta.settings))
    const data: Data = {...emptyData(),revision:Number(meta.revision),agents,templates}
    const imports = this.imports
    const files = new Map(db.prepare('SELECT * FROM sources').all().map(row => [row.id,row]))
    for (const row of db.prepare('SELECT * FROM surveys ORDER BY rowid').all()) {
      const p: Data['projects'][number] = JSON.parse(String(row.payload))
      insist(p.id === row.id && sourceId.test(p.id) && Array.isArray(p.versions) &&
        (p.direct??[]).every(d=>uuid.test(d.id)), '扫描组记录无效。')
      data.projects.push(p)
      ;(data.inputSets ??= {})[p.id] = JSON.parse(String(row.inputs))
      for (const source of [p,...p.references??[],...p.detached??[]]) {
        const asset = files.get(source.id)
        insist(sourceId.test(source.id) && asset?.survey === p.id && typeof asset.location === 'string' &&
          typeof asset.digest === 'string' && /^[a-f0-9]{64}$/.test(asset.digest),'扫描引用不完整。')
        files.delete(source.id)
        // Older databases stored paths relative to Sources/PointClouds. Preserve files in place.
        const location=sourceBase==='Sources'?asset.location:'PointClouds/'+asset.location
        const path = join(imports,location)
        insist(this.location(path) === location && basename(path) === source.file,'扫描引用越界或名称不符。')
        data.files[source.id] = path
        ;(data.hashes ??= {})[source.id] = asset.digest
        const stamps = data.fingerprints ??= {}
        stamps[source.id] = String(asset.stamp)
        source.available = false
        try {
          this.checkSource(path)
          const stamp = fingerprint(path)
          if (stamp !== asset.stamp && (contentDigest(path) !== asset.digest || stamp !== fingerprint(path))) continue
          stamps[source.id] = stamp
          source.available = true
        } catch { /* Keep the record and digest for a later explicit relink. */ }
      }
    }
    insist(!files.size,'工程内存在无归属的扫描记录。')
    for (const row of db.prepare('SELECT * FROM runs ORDER BY rowid DESC').all()) {
      const run: Data['runs'][number] = JSON.parse(String(row.payload))
      insist(uuid.test(run.id) && run.id === row.id && run.project === row.survey &&
        data.projects.some(p=>p.id===run.project),'任务归属无效。')
      data.runs.push(run)
    }
    return data
  }

  commit(data: Data) {
    insist(data.projects.length<=1,'一个工程只能包含一组点云。',409)
    const db = this.db
    db.exec('BEGIN IMMEDIATE')
    try {
      const {agents,templates} = data
      // Rewrite the complete set in the same transaction as the base change to avoid path collisions.
      const settings=JSON.parse(String(db.prepare('SELECT settings FROM identity').get()!.settings))
      if(settings.sourceBase!=='Sources')db.exec('DELETE FROM sources')
      const changed = db.prepare('UPDATE identity SET revision=?, settings=? WHERE id=? AND revision=?')
        .run(data.revision,JSON.stringify({agents,templates,sourceBase:'Sources'}),this.project.id,data.revision-1)
      insist(changed.changes === 1,'工程已变化，请重新打开。',409)
      // Progress events update one survey frequently. Keep unrelated rows and their
      // insertion order intact. Only update a row when the payload actually differs.
      const survey = db.prepare(`INSERT INTO surveys VALUES(?,?,?) ON CONFLICT(id) DO UPDATE
        SET payload=excluded.payload, inputs=excluded.inputs
        WHERE payload<>excluded.payload OR inputs<>excluded.inputs`)
      const source = db.prepare(`INSERT INTO sources VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE
        SET location=excluded.location, stamp=excluded.stamp, digest=excluded.digest
        WHERE location<>excluded.location OR stamp<>excluded.stamp OR digest<>excluded.digest`)
      const run = db.prepare(`INSERT INTO runs VALUES(?,?,?) ON CONFLICT(id) DO UPDATE
        SET payload=excluded.payload WHERE payload<>excluded.payload`)
      const ids = new Set<string>()
      for (const p of data.projects) {
        insist(sourceId.test(p.id) && (p.direct??[]).every(d=>uuid.test(d.id)),'扫描组编号无效。')
        survey.run(p.id,JSON.stringify(p),JSON.stringify(data.inputSets?.[p.id]??[]))
        for (const s of [p,...p.references??[],...p.detached??[]]) {
          insist(sourceId.test(s.id) && !ids.has(s.id) && basename(data.files[s.id])===s.file,'扫描记录重复或无效。')
          ids.add(s.id)
          const digest = data.hashes?.[s.id]
          insist(digest && /^[a-f0-9]{64}$/.test(digest),'缺少受管扫描的内容摘要。')
          source.run(s.id,p.id,this.location(data.files[s.id]),digest,data.fingerprints![s.id])
        }
      }
      for (const r of [...data.runs].reverse()) {
        insist(uuid.test(r.id),'任务编号无效。')
        // Provider thread identifiers are local capabilities, not portable context.
        run.run(r.id,r.project,JSON.stringify(r,(key,value)=>key === 'session' ? undefined : value))
      }
      db.prepare('DELETE FROM runs WHERE id NOT IN (SELECT value FROM json_each(?))').run(JSON.stringify(data.runs.map(r=>r.id)))
      db.prepare('DELETE FROM sources WHERE id NOT IN (SELECT value FROM json_each(?))').run(JSON.stringify([...ids]))
      db.prepare('DELETE FROM surveys WHERE id NOT IN (SELECT value FROM json_each(?))').run(JSON.stringify(data.projects.map(p=>p.id)))
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
}
