import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { cp, copyFile, lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { delimiter, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { deployment } from '../editor/bridge.ts'
import { environment, findCodex } from './codexClient.ts'
import { bundled, packaged, root } from './native.ts'
import { insist } from './policy.ts'

const exec = promisify(execFile)
export async function sha256(file:string, signal:AbortSignal) {
  const h=createHash('sha256')
  for await (const block of createReadStream(file,{signal})) h.update(block)
  return h.digest('hex')
}

// Opening a local project requires only Lapin and .NET.
export function localEngine() {
  const engine=deployment()
  if(!engine)return
  const env=environment()
  const paths=(env.PATH ?? env.Path ?? '').split(delimiter).filter(x=>isAbsolute(x))
  const dotnet=(packaged?[bundled]:[bundled,...paths])
    .map(dir=>join(dir,process.platform==='win32'?'dotnet.exe':'dotnet')).find(f=>existsSync(f))
  if (!dotnet) return
  for (const k of Object.keys(env)) if (k.toUpperCase()==='PATH') delete env[k]
  Object.assign(env,{PATH:[dirname(dotnet),...paths].join(delimiter),DOTNET_CLI_TELEMETRY_OPTOUT:'1',DOTNET_NOLOGO:'1'})
  return {engine,env,dotnet}
}
type LocalEngine=NonNullable<ReturnType<typeof localEngine>>

// Inputs are selected per turn, independently of runtime discovery.
export function astraRuntime() {
  const python=process.env.LAPIN_ASTRA_PYTHON
  const cli=findCodex(), local=localEngine()
  if (!cli || !local) return
  const {engine,env,dotnet}=local
  if(python&&isAbsolute(python)&&existsSync(python))env.PATH=dirname(python)+delimiter+env.PATH
  Object.assign(env,{PYTHONIOENCODING:'utf-8',PYTHONUTF8:'1'})
  return {python,cli,engine,env,dotnet}
}
type Config=NonNullable<ReturnType<typeof astraRuntime>>

// Use only the original installation to read a returned project. Never run
// scripts, assemblies or validation reports supplied by the modelling session.
async function host(config:LocalEngine,dir:string,job:object,signal:AbortSignal,prefix='') {
  const {host,product,modules}=config.engine
  const file=join(dir,prefix+'query.json'), out=join(dir,prefix+'result.json')
  await writeFile(file,JSON.stringify({plain:true,...job}),{flag:'wx'})
  await exec(config.dotnet,[host,'--product',product,'--modules-dir',modules,'--run',file,'--out',out],
    {cwd:dir,windowsHide:true,signal,timeout:120000,env:{...config.env,TEMP:dir,TMP:dir,TMPDIR:dir}})
  const result=JSON.parse(await readFile(out,'utf8'))
  insist(result.ok && !result.open?.absent?.length && !result.engine?.absent?.length &&
    result.steps.every((s:{error?:unknown})=>!s.error),'原生引擎核验失败，未交付。')
  return result.steps[0].result
}

export async function createEmptyModel(config:LocalEngine,file:string,signal:AbortSignal){
  await host(config,dirname(file),{saveAs:file,steps:[{method:'doc.query',params:{name:'fields.model',args:{sample:1,examples:1}}}]},signal,'new-')
}

export async function reopen(config:LocalEngine,dir:string,signal:AbortSignal,allowEmpty=false) {
  const {elements}=await host(config,dir,{open:join(dir,'draft.lapin'),
    steps:[{method:'doc.query',params:{name:'fields.model',args:{sample:10,examples:1}}}]},signal)
  insist(Number.isSafeInteger(elements)&&elements>=(allowEmpty?0:1),'重开工程后未找到模型对象，未交付。')
  return elements as number
}

type InputFile={file:string;digest:string;name:string}
export async function copySelection(base:string,files:InputFile[],signal:AbortSignal){
  const input=join(base,'input')
  await mkdir(input)
  const manifest=[]
  for(const [index,source] of files.entries()){
    signal.throwIfAborted()
    const ext=extname(source.file).toLowerCase()
    const name='scan-'+(index+1)+(/^[.][a-z0-9]+$/.test(ext)?ext:'')
    const scan=join(input,name)
    await copyFile(source.file,scan)
    insist(await sha256(scan,signal)===source.digest,'点云副本校验失败。')
    manifest.push({file:name,label:source.name})
  }
  await writeFile(join(input,'manifest.json'),JSON.stringify({files:manifest}),{flag:'wx'})
}

export async function prepare(config:Config,base:string,files:InputFile[],signal:AbortSignal) {
  const work=join(base,'work')
  await mkdir(work)
  await copySelection(base,files,signal)
  const cliVersion=await prepareTools(config,base,signal)
  return {work,cliVersion}
}

export async function prepareTools(config:Config,base:string,signal:AbortSignal) {
  const tools=join(base,'tools')
  await mkdir(tools)
  const {stdout}=await exec(config.cli,['--version'],{cwd:base,env:config.env,windowsHide:true,signal,timeout:15000})
  const cliVersion=stdout.match(/codex-cli (\d+\.\d+\.\d+)/)?.[1]
  insist(cliVersion,'无法确认本机 Codex CLI 版本。')
  const {engine}=config
  const catalogue=await host(config,base,{steps:[{method:'session.catalogue'}]},signal)
  insist(catalogue.commands?.length && catalogue.queries?.length,'原生命令目录不可用。')
  await writeFile(join(tools,'catalogue.json'),JSON.stringify(catalogue))
  await copyFile(engine.product,join(tools,'product.json'))
  await copyFile(join(root,'docs/headless-run.md'),join(tools,'headless-run.md'))
  await cp(dirname(engine.host),join(tools,'host'),{recursive:true})
  await cp(engine.modules,join(tools,'modules'),{recursive:true})
  for (const part of ['Modules/Architecture','Modules/Structure','Host/Lapin.Host']) {
    signal.throwIfAborted()
    const from=resolve(root,'engine/src',part)
    await cp(from,join(tools,'engine/src',part),{recursive:true,filter:async (file)=>{
      const info=await lstat(file)
      if (info.isDirectory()) return !/[\\/](bin|obj|\.git)$/i.test(file)
      return info.isFile() && (part.startsWith('Host') ? file.endsWith('HeadlessRun.cs') : file.endsWith('.cs'))
    }})
  }
  return cliVersion
}
