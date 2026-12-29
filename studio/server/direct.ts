import { keepWork } from './astraChat.ts'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { carryPending } from './fieldLineage.ts'
import { constants, lstatSync, realpathSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, realpath, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { DirectDraft, Project, SurveyEvidence, InputSet } from '../../ui/src/modules/scan/production/types.ts'
import { rigid } from '../../ui/src/modules/scan/production/surveyPlacement.ts'
import { isDeepStrictEqual } from 'node:util'
import { getWorkingFile, savedProjectSnapshot } from '../editor/bridge.ts'
import { astraRuntime, createEmptyModel, localEngine, prepare, reopen, sha256 } from './directWorkspace.ts'
import { insist, Problem, record, string } from './policy.ts'
import { withLocalInputs } from './scanPreparation.ts'
import { sourceGuard, draftInputs, verifyDraftInputs } from './scanInputs.ts'
import { digestFile, type Store } from './store.ts'

const instructions='独立建模环境。只允许读取当前工作目录、../input/scan.laz 和 ../tools，以及运行所需的标准软件与依赖。只写当前工作目录。不得访问其他目录、历史项目、外部服务、凭据或环境变量内容。原始点云和工程文件只在本机处理，终端反馈仅可含局部坐标、尺寸、统计、投影与剖面图、脚本和必要运行结果，禁止输出原始点记录、二进制文件内容、敏感路径或密钥。软件环境含 Python (laspy、lazrs、numpy、scipy、cv2、shapely、skimage、matplotlib)、.NET 和 Lapin。../tools 中有 host/Lapin.Host.dll、product.json、modules、headless-run.md、catalogue.json 与引擎源码。使用相对路径。运行子进程时将 TMP、TEMP 指向当前工作目录。请独立完成委托并真实保存工程为当前目录的 draft.lapin。'
const multiInput='../input/manifest.json 及清单中的分层密度统计图'
const histogramSpec='每份 npz 是局部坐标下的稀疏分层直方图。ix、iy、iz 为对应轴上 0.1 米分格的整数索引，格心为 (索引+0.5)×0.1 米。level 为密度等级 1 到 5，依次表示 4–7、8–15、16–31、32–63、64 及以上。每格少于 4 个样本时省略。不能据此认定空白处没有建筑。'
export function directArgs(multiple=false,selected=false){
  const config:Record<string,string|boolean|number>={
    project_doc_max_bytes:0,model_reasoning_effort:'high',web_search:'disabled',approval_policy:'never',
    'windows.sandbox':'elevated','features.skip_host_skill_discovery':true,developer_instructions:selected
      ? instructions.replace('../input/scan.laz','../input/manifest.json 及其中列出的本机点云副本').replace(/软件环境含 Python.*?和 Lapin。/,'软件环境含 .NET 和 Lapin，请自行检查可用的 Python 依赖。')
      :multiple
      ? instructions.replace('../input/scan.laz',multiInput)+' 不要显示绝对路径、文件头或标识信息。只使用清单中的统计图。禁止寻找原始扫描。'
      : instructions,
    'sandbox_workspace_write.exclude_tmpdir_env_var':true,'sandbox_workspace_write.exclude_slash_tmp':true,
    'sandbox_workspace_write.network_access':false,
  }
  for(const key of ['apps','plugins','hooks','multi_agent','multi_agent_v2','browser_use','computer_use',
    'image_generation','memories','remote_plugin','skill_mcp_dependency_install','auth_elicitation'])
    config['features.'+key]=false
  return ['exec','--ignore-user-config','--ignore-rules','--ephemeral','--skip-git-repo-check','--json',
    '-m','gpt-6.3-astra','-s','workspace-write',
    ...Object.entries(config).flatMap(([k,v])=>['-c',k+'='+JSON.stringify(v)]),'-']
}
type Config=NonNullable<ReturnType<typeof astraRuntime>>

export class DirectEvents {
  private draft:DirectDraft
  private completed=false
  private failed=false
  private lateError=false
  private streamErrors=0
  constructor(draft:DirectDraft){ this.draft=draft }
  finish(exitCode:number|null) {
    this.draft.completion={completed:this.completed,failed:this.failed,exitCode,streamErrors:this.streamErrors}
    return this.failure(exitCode)
  }
  failure(code:number|null){
    if(this.failed)return 'Codex 报告本轮执行失败，未交付。'
    if(code===null)return 'Codex 进程未正常结束，未交付。'
    if(code!==0)return 'Codex 退出码为 '+code+'，未交付。'
    if(!this.completed)return '未收到 Codex 本轮完成事件，未交付。'
    if(this.lateError)return 'Codex 在完成后报告错误，未交付。'
  }
  succeeded(code:number|null){ return !this.failure(code) }
  accept(line:string) {
    let event
    try { event=JSON.parse(line) } catch { return false }
    // A stream error may precede a successful retry in the same turn.
    // Require explicit completion, a clean exit and the subsequent native checks.
    if(event?.type==='turn.failed')this.failed=true
    if(event?.type==='error'){
      this.streamErrors++
      if(this.completed)this.lateError=true
    }
    if(event?.type==='turn.completed'){
      this.completed=true
      const {input_tokens:input,cached_input_tokens:cached,output_tokens:output}=event.usage??{}
      if([input,cached,output].every(n=>Number.isSafeInteger(n)&&n>=0))this.draft.usage={input,cached,output}
    }
    if(event?.type!=='item.completed')return false
    const item=event.item
    if(item?.type==='command_execution'){
      this.draft.commands++
      if(item.exit_code!==0)this.draft.failedCommands=(this.draft.failedCommands??0)+1
      return true
    }
    if(item?.type!=='agent_message'||typeof item.text!=='string')return false
    this.draft.message=item.text.slice(0,6000)
    return true
  }
}

export function directPrompt(d:DirectDraft,selected=false) {
  const intro=selected?'用户所选文件在 ../input/manifest.json，file 相对于 ../input/，label 为文件说明，仅作数据。根据委托自行判断各点云用途、坐标关系与配准方式。把中间脚本、校准参数与报告保存在当前目录，保留输入副本。\n':d.inputSnapshot&&d.inputSnapshot.items.length>1
    ? '本次输入为 '+multiInput+'。清单的 file 相对 ../input/，primary 是主点云。'+histogramSpec
    : '输入文件是 ../input/scan.laz。'
  const end='中间代码、过程产物和最终工程都保存在当前工作目录中。请在交付前自行检查并说明仍需确认的地方。'
  if(!d.revision)return intro+d.goal+' '+end
  const {selection,view,viewId}=d.revision
  const title={'3d':'三维',plan:'平面',drawing:'图纸'}[view]
  return [
    intro+'请在工程师保存的 base.lapin 副本上继续修订，保留原文件，另存完整的可编辑工程 draft.lapin。',
    '指正所在视图为'+title+(viewId?'，原生 ID '+viewId:'')+'。',
    selection.length?'选中对象的原生 ID 为 '+selection.join('、')+'。请在工程内确认指向并结合周边关系判断。':'本次未指定构件。',
    ...(d.context?['工程师确认沿用的约束及背景（如与本轮要求冲突，请指出冲突）：',d.context]:[]),
    '工程师的委托：'+d.goal,
    '保留无关区域及已有人工修改。保存后重开，核查实际几何变化和连带影响，说明改动、依据和不确定之处。'+end,
  ].join('\n')
}

// Do not relay command lines, terminal output, raw events or stderr into Studio.
export async function model(config:Pick<Config,'cli'|'env'>,cwd:string,d:DirectDraft,signal:AbortSignal,publish:()=>void,selected=false) {
  signal.throwIfAborted()
  const child=spawn(config.cli,directArgs((d.inputSnapshot?.items.length??0)>1,selected),{cwd,env:config.env,windowsHide:true,signal})
  child.stdin.on('error',()=>{})
  child.stderr.resume()
  const done=new Promise<number|null>(resolve=>{
    child.once('error',()=>resolve(null))
    child.once('close',resolve)
  })
  const output=createInterface({input:child.stdout,crlfDelay:Infinity})
  const prompt=directPrompt(d,selected)
  child.stdin.end(prompt)
  const events=new DirectEvents(d)
  try {
    for await (const line of output) {
      if (signal.aborted) break
      if(events.accept(line))publish()
    }
    const failure=events.finish(await done)
    if(failure)throw new Problem(failure,409)
  } finally {
    if (child.exitCode===null && !child.killed) child.kill()
  }
}

function regular(file:string) {
  const info=lstatSync(file,{throwIfNoEntry:false})
  insist(info?.isFile() && info.nlink===1 && info.size>0 && info.size<512*1024*1024,
    '未找到有效的独立 draft.lapin。',409)
}
function folder(store:Store,p:Project,d:DirectDraft) {
  insist(/^[a-zA-Z0-9_-]{1,96}$/.test(d.id),'草稿编号无效。',409)
  return join(store.projectDir(p),'direct',d.id)
}
function delivered(store:Store,p:Project,id:unknown) {
  const d=p.direct?.find(x=>x.id===id)
  insist(d?.status==='ready' && d.hash,'草稿尚未通过重开检查。',409)
  const dir=folder(store,p,d),file=join(dir,'draft.lapin')
  regular(file)
  insist(realpathSync.native(dir)===join(realpathSync.native(store.dir),'projects',p.id,'direct',d.id),
    '草稿目录不在本机项目内。',409)
  insist(digestFile(file)===d.hash,'原稿与交付记录不一致。',409)
  return {d,dir}
}
export function directCopy(store:Store,p:Project,id:unknown) {
  const {d,dir}=delivered(store,p,id)
  if(store.storage.project){
    insist(d.modelFile,'请从工程的模型目录打开工作模型。',409)
    return store.storage.project.model(d.modelFile,false)
  }
  return getWorkingFile(dir,true)
}

// Reading context must never recreate a missing working file from the delivery.
export function savedCopy(store:Store,p:Project,id:unknown) {
  const {d,dir}=delivered(store,p,id)
  const file=d.modelFile&&store.storage.project?store.storage.project.model(d.modelFile,false):getWorkingFile(dir)
  insist(file,'请先打开并保存工作副本。',409)
  regular(file)
  return {d,dir,file,hash:digestFile(file)}
}
export function directContext(store:Store,p:Project,id:unknown) {
  const {d,hash}=savedCopy(store,p,id)
  const changed=hash!==d.hash
  if(!d.revision)return {hash,changed}
  let parentChanged=true
  try {parentChanged=savedCopy(store,p,d.revision.id).hash!==(d.checkpoint?d.hash:d.revision.hash)}
  catch { /* A missing or unverifiable source cannot be considered current. */ }
  return {hash,changed,parentChanged}
}

function nativeId(id:unknown):id is string {
  return typeof id==='string' && /^[A-Za-z0-9_$-]{1,96}$/.test(id) && !/^sk-.{10,}/i.test(id)
}
export function revisionInput(store:Store,p:Project,input:unknown) {
  insist(record(input),'请确认本次修订的工作副本。')
  const {id,view,selection,viewId}=input
  insist(typeof id==='string' && (view==='3d'||view==='plan'||view==='drawing') &&
    (viewId===undefined || nativeId(viewId)),'修订视图无效。')
  insist(Array.isArray(selection) && selection.length<=100 && selection.every(nativeId),
    '请重新选择最多 100 个原生构件。')
  const {d,file,hash}=savedCopy(store,p,id)
  insist(hash===input.hash,'工作副本已变化，请重新确认修订来源。',409)
  const revision:NonNullable<DirectDraft['revision']>={id,hash,view,selection:[...new Set(selection)]}
  if(viewId!==undefined)revision.viewId=viewId
  return {file,revision,parent:d}
}

// Capture the source before preparing the environment. Later saves belong to
// the engineer's working copy and must neither change nor invalidate this fork.
export async function snapshotRevision(source:string,target:string,hash:string,signal:AbortSignal) {
  signal.throwIfAborted()
  regular(source)
  await copyFile(source,target,constants.COPYFILE_EXCL)
  regular(target)
  insist(await sha256(target,signal)===hash,'工作副本已变化，请重新确认修订来源。',409)
}

export function modelingGoal(value:unknown){
  const goal=string(value,1500,'建模目标')
  insist(!/(?:[a-z]:[\\/]|https?:|\\\\|\/(?:home|users|mnt|var|tmp)\/|sk-\w{10,})/i.test(goal),'请移除路径、网址或密钥。')
  return goal
}

type SurveyReport=Pick<DirectDraft,'goal'|'started'|'commands'|'failedCommands'|'completion'|'usage'|'cliVersion'|'message'> & {
  survey:SurveyEvidence
}
const nativeRuntime={astraRuntime,prepare,model,reopen}
export class DirectService {
  private readonly runtime:typeof nativeRuntime
  constructor(runtime=nativeRuntime){this.runtime=runtime}
  active?:{draft:DirectDraft;stop:AbortController}
  attaching?:AbortController

  // The browser confirms a display name. Only the current editor can supply
  // the path, and the operation never starts an agent or changes a version.
  async attach(store:Store,p:Project,data:Record<string,unknown>) {
    insist(!this.attaching,'正在接入工程，请稍候。',409)
    insist(data.confirm===true,'请先确认工程与点云使用相同的扫描坐标。',403)
    insist(typeof data.file==='string' && /^[^\\/:\0]+\.lapin$/i.test(data.file) && !('path' in data),
      '请确认当前工程的文件名。')
    insist(p.scan && p.available && !store.indexing.has(p.id),'请先选择已建立索引的点云。',409)
    insist(Object.keys(data).every(k=>['project','file','confirm','inputSet'].includes(k)),'请使用本工程已保存的资料清单。')
    const inputs=data.inputSet===undefined?undefined:draftInputs(store,p,data.inputSet)
    return this.ingest(store,p,inputs,'已接入的原生工程',async(file,signal)=>{
      const saved=await savedProjectSnapshot(store.dir)
      insist(saved.file===data.file,'当前工程已切换，请核对文件名后重试。',409)
      await snapshotRevision(saved.path,file,saved.digest,signal)
      return {hash:saved.digest,verify:async()=>{
        const current=await savedProjectSnapshot(store.dir)
        insist(current.path===saved.path&&current.digest===saved.digest,'接入期间工程已变化，请重新确认。',409)
      }}
    })
  }

  // Offline only. The model sees aggregate histograms in a separate directory.
  // A trusted caller maps its report back to the pinned list after the turn.
  async deliverSurvey(store:Store,p:Project,set:InputSet,candidate:string,hash:string,report:SurveyReport,signal:AbortSignal) {
    const inputs=draftInputs(store,p,set.id)
    insist(isDeepStrictEqual(inputs.inputSnapshot,set),'统计图对应的资料清单已变化。',409)
    const {survey,started,commands,failedCommands,completion,usage,cliVersion,message}=structuredClone(report)
    insist(completion?.completed&&!completion.failed&&completion.exitCode===0,'未确认模型正常完成。',409)
    insist(survey.input==='density'&&survey.cellM===0.1&&survey.stations.length===set.items.length&&
      survey.stations.every((s,i)=>s.source===set.items[i].id&&typeof s.note==='string'&&
        s.note.trim()&&s.note.length<=1000&&(s.transform===undefined||rigid(s.transform))),
      '逐站说明或坐标变换与清单不匹配。',409)
    regular(candidate)
    insist(realpathSync.native(candidate)===candidate,'请使用独立草稿。',409)
    return this.ingest(store,p,inputs,modelingGoal(report.goal),async(file,stop)=>{
      await snapshotRevision(candidate,file,hash,stop)
      return {hash}
    },signal,{survey,started,commands,failedCommands,completion,usage,cliVersion,message})
  }

  // Trusted in-process producer only. No HTTP route, command, path or script
  // from the client. Never turn a local-check authorization into a delivery.
  async deliverLocal(store:Store,p:Project,data:Record<string,unknown>,goal:string,signal:AbortSignal,
    produce:(work:string,signal:AbortSignal)=>Promise<{digest:string;elements?:string[]}[]>) {
    insist(data.scope==='local-draft','请单独确认本机草稿范围。',403)
    const inputs=draftInputs(store,p,data.inputSet)
    return this.ingest(store,p,inputs,string(goal,1500,'建模目标'),async(file,stop)=>{
      return withLocalInputs(store,p,data,stop,async(work,abort)=>{
        const used=await produce(work,abort)
        const items=inputs.inputSnapshot.items
        insist(used.length===items.length&&items.every((s,i)=>s.digest===used[i]?.digest),'交付回执与本次资料不一致。',409)
        const localDelivery=items.map((s,i)=>{
          const elements=used[i].elements??[]
          insist(Array.isArray(elements)&&elements.every(nativeId),'交付回执的构件编号无效。',409)
          return {source:s.id,elements:[...new Set(elements)]}
        })
        const candidate=join(work,'draft.lapin')
        regular(candidate)
        insist(realpathSync.native(candidate)===candidate,'交付文件路径无效。',409)
        const digest=await sha256(candidate,abort)
        await snapshotRevision(candidate,file,digest,abort)
        return {hash:digest,localDelivery}
      },'local-draft')
    },signal)
  }

  async initialize(store:Store,p:Project,data:Record<string,unknown>,external?:AbortSignal){
    insist(store.storage.project&&data.confirm===true,'请确认创建工作模型。',403)
    const existing=p.direct?.find(d=>d.status==='ready'&&d.modelFile&&d.review?.decision!=='rejected')
    if(existing)return existing.id
    const inputs=draftInputs(store,p,data.inputSet)
    return this.ingest(store,p,inputs,'工作模型',async(file,signal,config)=>{
      await createEmptyModel(config,file,signal)
      return {hash:await sha256(file,signal)}
    },external,undefined,true)
  }

  private async ingest(store:Store,p:Project,inputs:ReturnType<typeof draftInputs>|undefined,goal:string,
    stage:(file:string,signal:AbortSignal,config:NonNullable<ReturnType<typeof localEngine>>)=>Promise<{hash:string;verify?:()=>Promise<void>;localDelivery?:DirectDraft['localDelivery']}>,external?:AbortSignal,
    report?:Omit<SurveyReport,'goal'>,initial=false) {
    insist(!this.attaching,'正在接入工程，请稍候。',409)
    const source=inputs?undefined:store.source(p)
    const started=Date.now(), id=randomUUID()
    const root=join(store.projectDir(p),'direct'),dir=join(root,id)
    const stop=new AbortController()
    const signal=external?AbortSignal.any([external,stop.signal]):stop.signal
    this.attaching=stop
    let created:string|undefined
    try {
      signal.throwIfAborted()
      const config=localEngine()
      insist(config,'未找到本机 Lapin 引擎。',503)
      await mkdir(root,{recursive:true})
      insist(realpathSync.native(root)===join(realpathSync.native(store.dir),'projects',p.id,'direct'),
        '草稿目录不在本机项目内。',409)
      await mkdir(dir)
      created=join(realpathSync.native(root),id)
      const file=join(dir,'draft.lapin')
      const {hash,verify,localDelivery}=await stage(file,signal,config)
      const elements=await reopen(config,dir,signal,initial)
      const recheck=inputs&&await verifyDraftInputs(store,p,inputs,signal,true)
      const sourceHash=inputs?inputs.sourceHash:await sha256(source!,signal)
      if(verify)await verify()
      insist(await sha256(file,signal)===hash,'交付文件已变化，请重试。',409)
      if(source)store.source(p)
      recheck?.()
      signal.throwIfAborted()
      const d:DirectDraft={id,imported:true,started,ended:Date.now(),goal,localDelivery,
        status:'ready',commands:0,hash,sourceHash,elements,inputSnapshot:inputs?.inputSnapshot,...report}
      if(report)delete d.imported
      const previous=p.direct
      p.direct=[d,...previous??[]]
      try {store.persist()} catch(error){p.direct=previous;throw error}
      return id
    } catch(error) {
      if(created && await realpath(dir).catch(()=>undefined)===created) {
        for(const name of ['draft.lapin','query.json','result.json','new-query.json','new-result.json'])
          await unlink(join(dir,name)).catch(()=>{})
        await rmdir(dir).catch(()=>{})
      }
      if(signal.aborted)throw new Problem('已取消本机交付。',409)
      if(error instanceof Problem)throw error
      throw new Problem('无法接入当前工程，请检查文件与本机引擎。',409)
    } finally {
      this.attaching=undefined
    }
  }

  start(store:Store,p:Project,data:Record<string,unknown>) {
    insist(!store.storage.project,'请在工程 Astra 对话中建模。',409)
    insist(!this.active&&!this.attaching,'已有建模或接入任务正在运行。',409)
    insist(data.confirm===true,'请确认本次建模。',403)
    const goal=modelingGoal(data.goal)
    insist(Object.keys(data).every(k=>['project','goal','context','revision','confirm','inputSet'].includes(k)),'不能直接提交其他资料。')
    const input=data.revision===undefined?undefined:revisionInput(store,p,data.revision)
    const selected=input?{inputSnapshot:structuredClone(input.parent.inputSnapshot),sourceHash:input.parent.sourceHash}
      :draftInputs(store,p,data.inputSet)
    insist(!input||data.inputSet===undefined,'修订沿用当前模型的文件。')
    const config=this.runtime.astraRuntime()
    insist(config,'未找到 Codex CLI 或 Lapin 引擎。',503)
    const d:DirectDraft={id:randomUUID(),started:Date.now(),goal,status:'preparing',commands:0,
      baseVersion:p.versions.at(-1)?.number??0,...selected,revision:input?.revision}
    sourceGuard(store,p,d)
    if(data.context!==undefined){
      insist(input,'只有在现有工程上继续修订时才能沿用约束。')
      d.context=string(data.context,2000,'沿用约束')
      insist(!/(?:[a-z]:[\\/]|https?:|\\\\|\/(?:home|users|mnt|var|tmp)\/|sk-\w{10,})/i.test(d.context),'请从沿用约束中移除路径、网址或密钥。')
    }
    const stop=new AbortController()
    p.direct??=[]
    p.direct.unshift(d)
    try {store.persist()} catch(error){p.direct.shift();throw error}
    this.active={draft:d,stop}
    const timeout=setTimeout(()=>stop.abort('timeout'),90*60*1000)
    void this.run(config,store,p,d,stop.signal,input?.file).catch(error=>{
      d.status=stop.signal.aborted && stop.signal.reason!=='timeout'?'cancelled':'failed'
      d.message=stop.signal.reason==='timeout'?'超过 90 分钟，已停止。':stop.signal.aborted?'已取消，未交付。':
        error instanceof Problem?error.message:'执行未完成，请检查临时目录、原生引擎和草稿。'
    }).finally(()=>{
      clearTimeout(timeout)
      this.active=undefined
      d.ended=Date.now()
      store.persist()
    }).catch(()=>console.error('Astra 任务状态保存失败'))
    return d.id
  }
  cancel(p:Project,id:unknown) {
    insist(this.active && this.active.draft.id===id && p.direct?.includes(this.active.draft),'任务未运行。',409)
    this.active.stop.abort()
  }
  private async run(config:Config,store:Store,p:Project,d:DirectDraft,signal:AbortSignal,parentFile?:string){
    const dir=folder(store,p,d)
    await mkdir(dir,{recursive:true})
    const snapshot=join(dir,'base.lapin')
    if(d.revision && parentFile)await snapshotRevision(parentFile,snapshot,d.revision.hash,signal)
    const base=await mkdtemp(join(tmpdir(),'lapin-'))
    await writeFile(join(dir,'workspace.txt'),base,{flag:'wx'})
    const {files,check}=sourceGuard(store,p,d)
    const selected=files.map(({file,digest,name})=>{
      insist(digest,'点云缺少文件摘要。')
      return {file,digest,name}
    })
    const prepared=await this.runtime.prepare(config,base,selected,signal)
    const {cliVersion,work}=prepared
    const checkWork=()=>insist(realpathSync.native(work)===join(realpathSync.native(base),'work')&&!lstatSync(work).isSymbolicLink(),'工作目录已变化。')
    const input=join(work,'base.lapin')
    if(d.revision)await snapshotRevision(snapshot,input,d.revision.hash,signal)
    d.cliVersion=cliVersion
    signal.throwIfAborted()
    check()
    d.status='modeling'
    // A restart after a usage event but before close must never fall back to
    // the legacy recovery path, which has no frozen candidate digest.
    d.completion={completed:false,failed:false,exitCode:null,streamErrors:0}
    store.persist()
    let deliveryError:Problem|undefined
    try {await this.runtime.model(config,work,d,signal,()=>store.persist(),true)}
    catch(error){
      // A complete turn with an abnormal exit can leave a usable candidate.
      // Preserve it for explicit local recovery, never mark this attempt ready.
      const end=d.completion
      if(!(error instanceof Problem)||!end?.completed||end.failed||end.exitCode===null)throw error
      deliveryError=error
    }finally{
      try{checkWork();keepWork(work,dir)}catch{d.message=[d.message,'部分中间文件未能保存到工程。'].filter(Boolean).join('\n')}
    }
    signal.throwIfAborted()
    d.status='checking'
    store.persist()
    if(d.revision){
      regular(input)
      regular(snapshot)
      insist(await sha256(input,signal)===d.revision.hash && await sha256(snapshot,signal)===d.revision.hash,
        '修订基线已变化，未交付。',409)
    }
    const file=join(work,'draft.lapin')
    regular(file)
    checkWork()
    insist(realpathSync.native(file)===join(realpathSync.native(work),'draft.lapin'),'交付文件路径无效。')
    const frozen=join(dir,'draft.lapin')
    const hash=await sha256(file,signal)
    await snapshotRevision(file,frozen,hash,signal)
    // Persist the binding before the trusted host runs. A restart or an engine
    // failure can then be retried without relying on the session's temp folder.
    check()
    signal.throwIfAborted()
    d.candidateHash=hash
    store.persist()
    if(deliveryError)throw deliveryError
    const elements=await this.runtime.reopen(config,dir,signal)
    insist(await sha256(frozen,signal)===hash,'工程已变化，未交付。',409)
    await verifyDraftInputs(store,p,d,signal)
    signal.throwIfAborted()
    Object.assign(d,{status:'ready',elements,hash})
    carryPending(p,d)
  }
}
