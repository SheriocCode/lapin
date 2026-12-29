import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Project, Run, Agent, Template, InputSet } from '../../ui/src/modules/scan/production/types.ts'
import { builtin } from './policy.ts'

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
export type Data = {
  indexing?: {automatic:boolean; parallel:number}
  projects: Project[]
  revision: number
  agents: Agent[]
  templates: Template[]
  runs: Run[]
  files: Record<string,string>
  fingerprints?: Record<string,string>
  hashes?: Record<string,string>
  inputSets?: Record<string,InputSet[]>
}

export function emptyData(): Data {
  return {projects:[], runs:[], agents:structuredClone(builtin), templates:[], files:{}, revision:0}
}

export interface ProjectFiles {
  root:string
  id: string
  name: string
  images(): string[]
  image(file: string): string
  models(): string[]
  model(file: string, create: boolean): string
}

export interface Storage {
  readonly dir: string
  readonly path: string
  readonly imports: string
  readonly project?: ProjectFiles
  load(): Data
  commit(data: Data): void
  checkSource?(file: string): void
  close(): void
}

// Existing installations stay in their original home until an explicit migration.
export class WorkspaceStorage implements Storage {
  readonly dir: string
  readonly path: string
  readonly imports: string
  constructor(dir: string) {
    this.dir = dir
    this.path = join(dir,'workspace.json')
    this.imports = join(dir,'imports')
    mkdirSync(dir,{recursive:true})
  }
  load(): Data {
    return existsSync(this.path) ? JSON.parse(readFileSync(this.path,'utf8')) : emptyData()
  }
  commit(data: Data) { writeJson(this.path,data) }
  close() {}
}
