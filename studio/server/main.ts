import { writeScan } from './scanWrite.ts'
import { preview } from './astraEvidence.ts'
import { streamAstra } from './astraStream.ts'
import { editing,projectTurn,steerAstra } from './astraTurn.ts'
import { tree,visibleRoots,checkedDirectory,copyProjectFile } from './projectFiles.ts'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { basename, extname, join, resolve } from 'node:path'
import { mkdirSync, linkSync, openSync, statSync, fstatSync, createReadStream, createWriteStream, existsSync, readdirSync, unlinkSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { labFile, listLabs, runLab } from './labService.ts'
import { checkInputs } from './scanPreparation.ts'
import { saveInputs } from './scanInputs.ts'
import { astraRuntime } from './directWorkspace.ts'
import { createConnectionCheck } from './astraConnection.ts'
import { DirectService, directContext, directCopy } from './direct.ts'
import { recoverDirect, recoveryBusy } from './directRecovery.ts'
import { checkpointDirect, markField, reviewBusy, reviewDirect, reviewState, reviewStation } from './directReview.ts'
import { chat, outputs } from './astraChat.ts'
import { directCompare, directDiff, workingDiff } from './directDiff.ts'
import { serveScanTiles } from './scanTiles.ts'
import { Store, digestFile } from './store.ts'
import { home, root } from './native.ts'
import { CloudFitCache } from './cloudFitCache.ts'
import { conversation, codexControl, codexBusy } from './codex.ts'
import { plan, providers } from './planner.ts'
import { builtin, insist, Problem, record, schedule, string, validateAgent } from './policy.ts'
import { Runner } from './run.ts'
import { alternative } from './explore.ts'
import { requestSlab,slabFolder } from './slabs.ts'
import { columnFolder } from './columns.ts'
import { reviewProposal } from './review.ts'
import { engineAddress, getWorkingFile, closeEditors, savedProjectSnapshot } from '../editor/bridge.ts'

const dist = resolve(process.env.LAPIN_UI_OUT || join(root,'.artifacts/agent-ui'))
const content: Record<string,string>={
  '.md':'text/markdown; charset=utf-8','.ico':'image/x-icon','.jpeg':'image/jpeg','.gif':'image/gif','.mp4':'video/mp4','.txt':'text/plain','.mjs':'text/javascript',
  '.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml',
  '.wasm':'application/wasm','.jsonl':'application/json','.webmanifest':'application/manifest+json','.jpg':'image/jpeg','.webp':'image/webp','.woff':'font/woff','.ttf':'font/ttf','.otf':'font/otf','.woff2':'font/woff2','.json':'application/json; charset=utf-8','.png':'image/png',
}
function json(res: ServerResponse, value: unknown, status=200) {
  res.writeHead(status, {'Content-Type':content['.json'],'Cache-Control':'no-store'})
  res.end(JSON.stringify(value))
}
async function body(req: IncomingMessage, limit=512*1024) {
  insist(req.headers['content-type']?.startsWith('application/json'),'请提交 JSON 请求')
  const blocks: Buffer[]=[]
  let bytes=0
  for await (const chunk of req) {
    bytes+=chunk.length
    insist(bytes<=limit,'请求内容过大',413)
    blocks.push(chunk)
  }
  try {
    const parsed=JSON.parse(Buffer.concat(blocks).toString('utf8'))
    if (record(parsed)) return parsed as Record<string,any>
  } catch { /* handled below */ }
  throw new Problem('请求体无效')
}
function stream(res: ServerResponse, file: string, name?: string) {
  insist(existsSync(file),'文件尚未生成或已不可用',404)
  if (name) res.setHeader('Content-Disposition',"attachment; filename*=UTF-8''"+encodeURIComponent(name))
  // Pin the same generation for the length and the body before yielding.
  const fd=openSync(file,'r')
  const input=createReadStream(file,{fd})
  res.once('close',()=>input.destroy())
  res.writeHead(200,{'Content-Type':content[extname(file)]||'application/octet-stream',
    'Content-Length':fstatSync(fd).size,'Cache-Control':'private, no-cache'})
  input.on('error',()=>res.destroy()).pipe(res)
}
async function upload(store: Store, req: IncomingMessage, url: URL) {
  const name=string(url.searchParams.get('name'),160)
  insist(name===basename(name) && !/[<>:"/\\|?*\u0000-\u001f]/.test(name) &&
    /\.(laz|las|ply|e57|pts|xyz)$/i.test(name),'请选择 LAZ、LAS、E57、PLY、XYZ 或 PTS 文件')
  const limit=16*1024**3
  insist(Number(req.headers['content-length'])>0 && Number(req.headers['content-length'])<=limit,'请选择 16 GiB 以内的点云',413)
  const id=url.searchParams.get('project')
  const project=id===null?undefined:store.project(id)
  const relink=url.searchParams.get('relink')
  if (relink!==null) insist(project&&url.searchParams.has('revision'),'请指定原项目和点云。')
  const title=url.searchParams.get('title')
  const label=title===null?undefined:string(title,60,'项目名')
  const hash=createHash('sha256')
  if(!store.storage.project)mkdirSync(store.storage.imports,{recursive:true})
  const part=join(store.storage.imports,'.'+randomUUID()+'.part')
  let file=''
  let count=0
  try {
    await pipeline(req,new Transform({transform(chunk,_,cb) {
      hash.update(chunk)
      count+=chunk.length
      cb(count>limit ? new Problem('点云文件过大',413):null,chunk)
    }}),createWriteStream(part,{flags:'wx'}))
    const target=store.makeImport(name)
    // Atomic no-clobber publication, including two concurrent uploads with the same name.
    linkSync(part,target)
    file=target
    unlinkSync(part)
    if (relink!==null) return store.relink(project!,relink,Number(url.searchParams.get('revision')),file,hash.digest('hex'))
    return await store.importScan(file,hash.digest('hex'),project,label)
  } catch(e) {
    // Only this request's new private copy is eligible for cleanup.
    for (const path of [part,file]) if (existsSync(path)) unlinkSync(path)
    throw e instanceof Problem ? e : new Problem('点云导入失败，请检查文件和工作区空间。',500)
  }
}

type DevUI = {
  ready: boolean
  nonce: string
  serve(req: IncomingMessage, res: ServerResponse): void
  close(): Promise<void>
}
export function createStudio(port:number, store=new Store(), dev?:DevUI, desktop?:{origin:string; prefix:string}) {
  let hostname='127.0.0.1:'+port
  const runner=new Runner(store)
  let fitCache:CloudFitCache|undefined
  const direct=new DirectService()
  const checkConnection=createConnectionCheck()
  let inputCheck:AbortController|undefined
  const slabJobs=new Set<string>()
  const assets=new Map<string,string>()
  if (!desktop && !dev && existsSync(dist)) for (const f of readdirSync(dist,{recursive:true,withFileTypes:true})) {
    if (!f.isFile()) continue
    const file=join(f.parentPath,f.name)
    assets.set(file.slice(dist.length).replaceAll('\\','/'),file)
  }
  async function handle(req: IncomingMessage,res: ServerResponse) {
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('X-Frame-Options','DENY')
    res.setHeader('Cross-Origin-Resource-Policy','same-origin')
    const refresh = dev ? " 'nonce-"+dev.nonce+"'" : ''
    res.setHeader('Content-Security-Policy',"default-src 'self'; connect-src 'self' ws://127.0.0.1:*; script-src 'self' 'wasm-unsafe-eval'"+refresh+"; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data: blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
    const origin=desktop?.origin ?? 'http://'+hostname
    insist(req.headers.host===hostname && (req.headers.origin===origin || (!desktop&&!req.headers.origin)),'仅接受本机 Studio 请求',403)
    const url=new URL(req.url||'/','http://'+hostname)
    if (desktop) {
      insist(url.pathname.startsWith(desktop.prefix+'/api/'),'本次工程会话无效',403)
      url.pathname=url.pathname.slice(desktop.prefix.length)
      res.setHeader('Access-Control-Allow-Origin',origin)
      res.setHeader('Vary','Origin')
      res.setHeader('Cache-Control','no-store')
      if (req.method==='OPTIONS') {
        res.setHeader('Access-Control-Allow-Headers','Content-Type, X-Lapin-Studio')
        res.setHeader('Access-Control-Allow-Methods','GET, HEAD, POST')
        res.writeHead(204).end()
        return
      }
    }
    const key=url.pathname
    if (dev && !dev.ready) {
      res.writeHead(503,{'Retry-After':'2','Cache-Control':'no-store'}).end('Starting Lapin…')
      return
    }
    if (req.method==='GET' || req.method==='HEAD') {
      if (key==='/api/health') return json(res,{service:'lapin-studio',pid:process.pid,scanLibrary:1,...(dev?{dev:true}:{})})
      if (key==='/api/engine') {
        insist(req.headers['x-lapin-studio']==='1','请求无效',403)
        return json(res,await engineAddress())
      }
      if (key==='/api/state') return json(res,{...store.publicState(),providers:providers(),directEnabled:!!astraRuntime(),inputLibrary:true,attachInputs:true})
      if (key==='/api/events') {
        res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive'})
        const push=(revision:number)=>res.write('data: '+revision+'\n\n')
        push(store.data.revision)
        store.on('changed',push)
        const keep=setInterval(()=>res.write(': ping\n\n'),15000)
        res.once('close',()=>{clearInterval(keep);store.off('changed',push)})
        return
      }
      const tiles=key.match(/^\/api\/projects\/([a-f0-9]+)\/scans\/([a-f0-9]+)\/tiles$/)
      if (tiles) return serveScanTiles(store,res,tiles[1],tiles[2],url.searchParams.get('nodes'))
      const reference=key.match(/^\/api\/projects\/([a-f0-9]+)\/scans\/([a-f0-9]+)\/cloud\.bin$/)
      if (reference) {
        const p=store.viewProject(reference[1]), s=store.displaySource(p,reference[2])
        insist(s.available&&s.scan,'点云不可用或尚未就绪',404)
        store.source(s)
        return stream(res,join(store.previewDir(p,s),'cloud.bin'))
      }
      const proj=key.match(/^\/api\/projects\/([a-f0-9]+)\/(cloud.bin|v(\d+)\.lapin)$/)
      if (proj) {
        const p=store.project(proj[1])
        if (proj[2]==='cloud.bin') {
          insist(p.available&&p.scan,'点云尚未就绪',404)
          store.source(p)
          return stream(res,join(store.previewDir(p,p),'cloud.bin'))
        }
        insist(p.versions.some(v=>v.number===Number(proj[3])),'未发布该版本',404)
        return stream(res,store.publishedFile(p,Number(proj[3])),p.name+'-'+proj[2])
      }
      const experiment=key.match(/^\/api\/experiments\/([a-f0-9-]+)\/(review\.html|candidate\.lapin|candidate\.ifc)$/)
      if(experiment){
        const file=labFile(store,experiment[1],experiment[2])
        if(experiment[2]==='review.html'){
          // The offline report includes a stricter CSP with a hash of its renderer.
          res.setHeader('Content-Security-Policy',"sandbox allow-scripts allow-downloads; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
          return stream(res,file)
        }
        return stream(res,file,experiment[2])
      }
      const progress=key.match(/^\/api\/runs\/([a-f0-9-]+)\/progress\/(0|[1-9][0-9]?)\/mesh\.json$/)
      if(progress) {
        const r=store.run(progress[1]),n=Number(progress[2])
        const audit=r.audit
        insist(audit?.original && ['running','paused','review','superseded','merged','rejected'].includes(r.status),'尚无可用的验收结果。',404)
        const hash=n===0?audit.original.hash:audit.trials.find(t=>t.number===n&&t.status==='kept')?.hash
        insist(hash,'此轮未通过验收。',404)
        const dir=join(store.runDir(r),'audit',n===0?'initial':'trial-'+n)
        insist(digestFile(join(dir,'draft.lapin'))===hash,'显示的模型与验收记录不一致。',409)
        return stream(res,join(dir,'mesh.json'))
      }
      const slab=key.match(/^\/api\/runs\/([a-f0-9-]+)\/alternatives\/slab-([a-zA-Z0-9-]+)\/mesh\.json$/)
      if(slab) {
        const r=store.run(slab[1]),trial=r.slabTrials?.find(t=>t.key===slab[2])
        insist(r.draftHash&&trial?.hash&&trial.baseHash===r.draftHash,'试算结果不存在。',404)
        const dir=slabFolder(store.runDir(r),trial.key)
        insist(digestFile(join(dir,'draft.lapin'))===trial.hash,'试算文件与记录不符。',409)
        return stream(res,join(dir,'mesh.json'))
      }
      const columns=key.match(/^\/api\/runs\/([a-f0-9-]+)\/alternatives\/columns\/mesh\.json$/)
      if(columns) {
        const r=store.run(columns[1]),c=r.audit?.columnTrial
        insist(r.draftHash&&c?.hash&&c.status==='verified'&&c.baseHash===r.draftHash,'未生成可对照的去重副本。',404)
        insist(c.retained,'未保留去重试算。',404)
        const dir=columnFolder(store.runDir(r),c.retained)
        insist(digestFile(join(dir,'draft.lapin'))===c.hash,'去重副本与验收记录不一致。',409)
        return stream(res,join(dir,'mesh.json'))
      }
      const proposal=key.match(/^\/api\/runs\/([a-f0-9-]+)\/alternatives\/(O[0-9]{3,6})\/mesh\.json$/)
      if(proposal) {
        const r=store.run(proposal[1])
        const option=r.audit?.discoveries?.find(v=>v.key===proposal[2])
        insist(r.draftHash && option?.hash,'未生成可对照的方案。',404)
        return stream(res,join(alternative(store.runDir(r),option.key),'mesh.json'))
      }
      const baseline=key.match(/^\/api\/runs\/([a-f0-9-]+)\/baseline\/(mesh\.json|deviation\.json|draft\.lapin)$/)
      if(baseline){
        const r=store.run(baseline[1])
        insist(r.audit?.original && r.draftHash,'尚无可对照的初检稿',404)
        const file=join(store.runDir(r),'audit','initial',baseline[2])
        if(baseline[2]==='draft.lapin')insist(digestFile(file)===r.audit.original.hash,'初检文件已改变。',409)
        return stream(res,file,baseline[2]==='mesh.json'?undefined:'initial-'+baseline[2])
      }
      const job=key.match(/^\/api\/runs\/([a-f0-9-]+)\/(region\.bin|mesh\.json|draft\.ifc|draft\.lapin|deviation\.json|detection\.json|build\.json|report\.json|handoff\.md|audit\.json)$/)
      if (job) {
        const r=store.run(job[1]), kind=job[2]
        if (kind==='region.bin') insist(r.samples,'局部点云尚未就绪',404)
        else if (!['detection.json','build.json','deviation.json','report.json'].includes(kind)) insist(r.draftHash,'尚未提交草稿',404)
        const name=r.title.replace(/[<>:"/\\|?*]/g,'_')+'-'+kind
        if (kind==='report.json') {
          res.setHeader('Content-Disposition',"attachment; filename*=UTF-8''"+encodeURIComponent(name))
          return json(res,{source:store.project(r.project).file,units:'m',...r})
        }
        return stream(res,join(store.runDir(r),kind),['region.bin','mesh.json'].includes(kind)?undefined:name)
      }
      if (dev && key!=='/api' && !key.startsWith('/api/')) return dev.serve(req,res)
      const asset=assets.get(key==='/'?'/index.html':decodeURIComponent(key))
      insist(asset,'找不到文件',404)
      return stream(res,asset)
    }
    insist(req.method==='POST' && req.headers['x-lapin-studio']==='1','请求无效',403)
    if(key==='/api/astra/connection'){
      insist(req.headers.origin===origin,'请从本机 Lapin 发起请求。',403)
      const data=await body(req,128)
      insist(typeof data.refresh==='boolean'&&Object.keys(data).length===1,'检查参数无效。')
      return json(res,await checkConnection(data.refresh))
    }
    if(key==='/api/engineering/cloud-fit'){
      const project=store.storage.project
      insist(project&&req.headers.origin===origin&&url.searchParams.get('id')===project.id,'当前工程已变化。',409)
      const cache=fitCache??=new CloudFitCache(home,project.id)
      if(req.headers['content-type']==='application/octet-stream'){
        const length=Number(req.headers['content-length'])
        insist(Number.isInteger(length)&&length>0&&length<=1024*1024,'分块大小无效。',413)
        const parts:Buffer[]=[]
        for await(const chunk of req)parts.push(chunk)
        cache.put(string(url.searchParams.get('token'),36),Number(string(url.searchParams.get('n'),12)),
          Buffer.concat(parts),string(url.searchParams.get('hash'),64))
        return json(res,{})
      }
      const result=await cache.request(await body(req),()=>res.destroyed)
      if(result instanceof Uint8Array){
        res.writeHead(200,{'Content-Type':'application/octet-stream','Cache-Control':'no-store'})
        return res.end(result)
      }
      return json(res,result)
    }
    if (key==='/api/upload'||key==='/api/scans') return json(res,await upload(store,req,url))
    const viewportInput=key==='/api/direct/turn'||key==='/api/direct/steer'
    const data=await body(req,viewportInput?24*1024*1024:undefined)
    if(key==='/api/engineering/write-scan'){
      insist(req.headers.origin===origin,'请从当前工程发起操作。',403)
      checkIdle()
      return json(res,await writeScan(store,data))
    }
    if(key==='/api/engineering/catalog'){
      insist(store.storage.project&&req.headers.origin===origin&&data.id===store.storage.project.id,'当前工程已变化。',409)
      if(data.settings)store.setIndexOptions(data.settings.automatic,data.settings.parallel)
      return json(res,store.catalog(data.rebuild))
    }
    if(key==='/api/engineering/cloud'){
      insist(store.storage.project&&req.headers.origin===origin&&data.id===store.storage.project.id,'当前工程已变化。',409)
      const p=store.viewProject(data.project)
      if(data.source){
        const s=store.scanSource(p,data.source)
        await store.index(p,s)
        insist(s.available&&s.scan&&!s.error,s.error||'点云尚未就绪。',409)
        const {id,file,bytes,available,scan,previewId}=s
        return json(res,{id,file,bytes,available,scan,previewId})
      }
      if(data.check)return json(res,store.changedOutputs(p,data.check,data.previews))
      return json(res,await store.viewOutput(p,data.name,data.rebuild===true))
    }
    if(key==='/api/engineering/reveal'||key==='/api/engineering/copy'){
      const project=store.storage.project
      insist(project&&req.headers.origin===origin&&data.id===project.id,'当前工程已变化。',409)
      if(key.endsWith('/copy'))return json(res,await copyProjectFile(store,data.name,data.target))
      const folder=data.name===''||visibleRoots.includes(data.name)||(
        typeof data.name==='string'&&visibleRoots.includes(data.name.split('/')[0])&&
        data.name.split('/').every((part:string)=>part&&part!=='.'&&part!=='..'&&!/[\\:\0]/.test(part))&&
        statSync(join(project.root,data.name),{throwIfNoEntry:false})?.isDirectory())
      insist(typeof data.name==='string'&&(folder||tree(project.root).includes(data.name)),'未找到工程文件。',404)
      const path=join(project.root,data.name)
      if(folder)checkedDirectory(path)
      insist(process.platform==='win32','请在 Windows 资源管理器中查看工程文件。')
      const explorer=execFile(join(process.env.SystemRoot!,'explorer.exe'),folder?[path]:['/select,',path],{windowsHide:true})
      await new Promise<void>((resolve,reject)=>explorer.once('spawn',resolve).once('error',reject))
      return json(res,{ok:true})
    }
    if(key==='/api/engineering/evidence'){
      const project=store.storage.project
      insist(project&&req.headers.origin===origin&&data.id===project.id,'当前工程已变化。',409)
      const {mime,body}=preview(project.root,data.name,data.stamp)
      res.writeHead(200,{'Content-Type':mime,'Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'"})
      return res.end(body)
    }
    if(key==='/api/engineering/image'){
      const project=store.storage.project
      insist(project && req.headers.origin===origin && data.id===project.id,'当前工程已变化，请重新打开。',409)
      return stream(res,project.image(data.file),data.file)
    }
    if(key==='/api/engineering/model'){
      const project=store.storage.project
      insist(project && req.headers.origin===origin && data.id===project.id,'当前工程已变化，请重新打开。',409)
      insist(typeof data.file==='string' && (data.action==='open'||data.action==='create'),'模型操作无效。')
      return json(res,{path:project.model(data.file,data.action==='create')})
    }
    if(key.startsWith('/api/direct/')){
      insist(req.headers.origin===origin,'请从本机 Lapin 发起请求。',403)
      const project=store.project(data.project)
      if(key==='/api/direct/steer'){
        await steerAstra(store,project,data)
        return json(res,{ok:true})
      }
      if(editing(store)&&['initialize','start','turn','chat','commit','attach','recover','review'].includes(key.slice('/api/direct/'.length)))
        throw new Problem('请先结束当前 Astra 对话。',409)
      if(key==='/api/direct/initialize'){
        insist(!reviewBusy(store)&&!recoveryBusy(store)&&!direct.active,'请等待模型操作结束。',409)
        const cancel=new AbortController()
        const stop=()=>cancel.abort()
        res.once('close',stop)
        try{return json(res,{id:await direct.initialize(store,project,data,cancel.signal)})}
        finally{res.off('close',stop)}
      }
      if(key==='/api/direct/chat'||key==='/api/direct/turn'){
        const cancel=new AbortController()
        const stop=()=>cancel.abort()
        res.once('close',stop)
        try{
          const edit=key==='/api/direct/turn'
          if(edit)insist(!reviewBusy(store)&&!recoveryBusy(store)&&!direct.active&&!direct.attaching,'请先等待模型操作完成。',409)
          const execute=async(run?:typeof import('./codex.ts').runCodex,emit?:import('./astraProcess.ts').ProcessSink)=>{
            if(edit)return projectTurn(store,project,data,cancel.signal,run,emit)
            await chat(store,project,data,cancel.signal,run)
            return {ok:true}
          }
          if(req.headers.accept==='application/x-ndjson')return await streamAstra(res,cancel.signal,execute)
          return json(res,await execute())
        }finally{res.off('close',stop)}
      }
      if(key==='/api/direct/outputs')return json(res,outputs(store,project).map(({id,name,bytes})=>({id,name,bytes})))
      if(key==='/api/direct/output'){
        const entry=outputs(store,project).find(f=>f.id===data.id&&f.name===data.name)
        insist(entry,'未找到该运行产物。',404)
        return stream(res,entry.file,entry.name)
      }
      if(key==='/api/direct/inputs'){
        return json(res,{sets:store.data.inputSets?.[project.id]??[]})
      }
      if(key==='/api/direct/inputs/save')return json(res,await saveInputs(store,project,data))
      if(key==='/api/direct/inputs/check'){
        insist(!inputCheck,'已有清单正在核验，请稍后重试。',409)
        const controller=inputCheck=new AbortController()
        const interrupt=()=>controller.abort()
        res.once('close',interrupt)
        if(res.destroyed)interrupt()
        try {
          const result=await checkInputs(store,project,data,controller.signal)
          if(!res.destroyed)return json(res,result)
          return
        } finally {
          res.off('close',interrupt)
          inputCheck=undefined
        }
      }
      if(key==='/api/direct/mark')return json(res,await markField(store,project,data))
      if(key==='/api/direct/station-review')return json(res,await reviewStation(store,project,data))
      if(key==='/api/direct/review-state')return json(res,reviewState(store,project,data.id))
      if(['/api/direct/recover','/api/direct/review','/api/direct/commit'].includes(key)){
        insist(!reviewBusy(store)&&(key==='/api/direct/recover'||!recoveryBusy(store)),'正在核验其他稿件，请稍候。',409)
        if(key==='/api/direct/recover')return json(res,{id:await recoverDirect(store,project,data)})
        if(key==='/api/direct/commit')return json(res,{id:await checkpointDirect(store,project,{...data,commit:true})})
        return json(res,await reviewDirect(store,project,data))
      }
      if(key==='/api/direct/attach')return json(res,{id:await direct.attach(store,project,data)})
      if(key==='/api/direct/start')return json(res,{id:direct.start(store,project,data)})
      if(key==='/api/direct/cancel'){direct.cancel(project,data.id);return json(res,{ok:true})}
      if(key==='/api/direct/working')return json(res,{path:directCopy(store,project,data.id),modelFile:project.direct?.find(d=>d.id===data.id)?.modelFile})
      if(key==='/api/direct/context')return json(res,directContext(store,project,data.id))
      if(key==='/api/direct/compare'){
        insist(Object.keys(data).every(k=>['project','before','after'].includes(k)),'比对仅接收项目和两份稿件的编号。')
        return json(res,await directCompare(store,project,data.before,data.after))
      }
      if(key==='/api/direct/working-diff')return json(res,await workingDiff(store,project,data.id,data.before,data.hash))
      if(key==='/api/direct/source-diff')return json(res,await directDiff(store,project,data.id,'source'))
      if(key==='/api/direct/diff')return json(res,await directDiff(store,project,data.id))
      throw new Problem('未找到操作',404)
    }
    if(key==='/api/experiments/list')return json(res,listLabs(store,string(data.run,80),string(data.key,60)))
    if(key==='/api/codex/turn'||key==='/api/experiments/start'){
      const abort=new AbortController()
      res.on('close',()=>abort.abort())
      res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8','Cache-Control':'no-store'})
      const emit=(value:object)=>{if(!res.destroyed)res.write(JSON.stringify(value)+'\n')}
      try{
        if(key==='/api/experiments/start')await runLab(store,data,abort.signal,emit)
        else await conversation(data,emit,abort.signal)
      }
      catch(e){emit({error:e instanceof Problem?e.message:'Codex 会话中断，请检查本机服务。'})}
      return res.end()
    }
    if(key.startsWith('/api/codex/'))return json(res,await codexControl(key.slice('/api/codex/'.length),data)??{ok:true})
    if (desktop && key==='/api/desktop/can-close') {
      checkIdle()
      return json(res,{ok:true})
    }
    if (!desktop && key==='/api/stop') {
      await prepareStop()
      json(res,{ok:true})
      setTimeout(shutdown,100)
      return
    }
    if (key==='/api/refresh') {store.discover();await store.discoverFiles()}
    else if (key==='/api/scans/edit') store.editScan(store.project(data.project),data)
    else if (key==='/api/index') {
      const p=store.project(data.project)
      if(data.sources!==undefined)return json(res,store.queueIndexes(p,data.sources))
      void store.index(p,store.scanSource(p,data.source??p.id),data.rebuild===true)
    }
    else if (key==='/api/project') {
      store.project(data.id).name=string(data.name,60,'项目名')
      store.persist()
    } else if (key==='/api/plan') {
      const cancel=new AbortController()
      res.once('close',()=>{if(!res.writableEnded)cancel.abort()})
      const result=await plan(store.data.agents,{prompt:data.prompt,graph:data.graph,provider:data.provider,allowRemote:data.allowRemote,signal:cancel.signal})
      return json(res,result)
    } else if (key==='/api/run') {
      const r=runner.submit({prompt:data.prompt,title:data.title,project:data.project,graph:data.graph,box:data.box,
        parent:data.parent,note:data.note,changes:data.changes,planner:data.planner,session:data.session,trace:data.trace,allowEvidence:data.allowEvidence})
      return json(res,{id:r.id})
    } else if(key==='/api/adopt-opening'){
      insist(data.confirm===true,'请确认以洞口方案创建新的待审草稿。')
      const r=runner.adoptOpening(store.run(data.id),data.hash,string(data.key,16,'洞口编号'),data.proposalHash,data.acceptConflict===true)
      return json(res,{id:r.id})
    } else if(key==='/api/refine'){
      const r=runner.refine(store.run(data.id),data.hash,data.mode??'local',data.allowEvidence===true,data.keys,data.limit)
      return json(res,{id:r.id})
    } else if (key==='/api/working') {
      const r=store.run(data.id)
      insist(r.draftHash,'此任务没有可编辑的草稿。')
      const dir=store.runDir(r)
      insist(digestFile(join(dir,'draft.lapin'))===r.draftHash,'原稿文件与审查记录不一致。',409)
      return json(res,{path:getWorkingFile(dir,true)})
    } else if (key==='/api/saved-project') {
      const snapshot=await savedProjectSnapshot(store.dir)
      insist(snapshot.file===data.file,'当前编辑的文件已切换，请检查文件名后重试。',409)
      return json(res,{id:runner.reviewExisting(data.project,snapshot).id})
    } else if (key==='/api/recheck') {
      const r=store.run(data.id)
      const file=getWorkingFile(store.runDir(r))
      insist(r.draftHash && file,'请先在 Lapin 中保存副本。')
      return json(res,{id:runner.recheck(r,file).id})
    } else if (key==='/api/slab-trial') {
      const r=store.run(data.id)
      insist(!slabJobs.has(r.id)&&slabJobs.size<2,'已在试算，请稍候。',409)
      slabJobs.add(r.id)
      try{
        const trial=await requestSlab(store,r,data.hash,string(data.key,80,'楼板编号'),AbortSignal.timeout(180000))
        return json(res,trial)
      }finally{slabJobs.delete(r.id)}
    } else if (key==='/api/ask') {
      const r=store.run(data.id)
      insist(data.allowRemote===true && r.draftHash && data.hash===r.draftHash,'请确认只发送文字及相关复测数据。')
      const proposed=await reviewProposal(r,data)
      ;(r.discussion??=[]).push(proposed)
      store.persist()
      return json(res,proposed)
    } else if (key==='/api/inspect') {
      insist(typeof data.confirm==='boolean','请明确核对结论。')
      store.inspect(store.run(data.id),data.hash,string(data.key,80,'构件编号'),data.confirm,data.note?string(data.note,500,'核对说明'):'')
    } else if (key==='/api/action') {
      const r=store.run(data.id)
      if (data.op==='approve') store.approve(r,data.hash,data.acceptWarnings===true,data.note?string(data.note,1000,'审批意见'):'')
      else if (data.op==='reject') {
        insist(r.status==='review' && data.hash===r.draftHash,'草稿状态已改变',409)
        r.decision=string(data.note,1000,'退回说明')
        r.rejected=Date.now()
        r.status='rejected'
        r.log.push({time:r.rejected,agent:'human',text:'已退回草稿',detail:r.decision})
        store.persist()
      } else runner.action(r,data.op)
    } else if (key==='/api/agent') {
      const list=store.data.agents
      const existing=list.find(a=>a.id===data.id)
      if (data.remove) {
        insist(existing && !builtin.some(a=>a.id===data.id),'内置角色不能删除')
        insist(!store.data.templates.some(t=>t.graph.nodes.some(n=>n.agent===data.id)),'工作流模板中仍在使用该角色')
        list.splice(list.indexOf(existing),1)
      } else {
        const agent=validateAgent(data.agent)
        insist(!list.some(a=>a.name===agent.name && a!==existing),'角色名已存在')
        if (existing) {
          const updated={...agent,id:existing.id}
          insist(!store.data.templates.some(t=>t.graph.nodes.some(n=>n.agent===existing.id && !agent.tools.includes(n.type))),'该角色的权限仍被模板使用')
          Object.assign(existing,updated)
        } else {
          insist(!data.agent.id && list.length<24,'请刷新角色列表，或移除不再使用的角色')
          list.push({...agent,id:randomUUID()})
        }
      }
      store.persist()
    } else if (key==='/api/template') {
      const list=store.data.templates
      if (data.remove) store.data.templates=list.filter(t=>t.id!==data.id)
      else {
        const name=string(data.name,48,'模板名')
        insist(list.length<50 && !list.some(t=>t.name===name),'模板名已存在或已达 50 个模板上限')
        schedule(data.graph,store.data.agents)
        list.push({id:randomUUID(),name,graph:data.graph})
      }
      store.persist()
    } else throw new Problem('操作不存在',404)
    return json(res,{ok:true})
  }
  function checkIdle() {
    insist(!editing(store) && !inputCheck && !direct.active && !direct.attaching && !recoveryBusy(store) && !reviewBusy(store) && !codexBusy() && !runner.control.size && !store.writing && !slabJobs.size,'有任务进行中，请先暂停并取消或等任务完成。',409)
  }
  async function prepareStop() {
    checkIdle()
    await closeEditors()
  }
  function shutdown() {
    inputCheck?.abort()
    server.close()
    server.closeAllConnections()
    void dev?.close()
  }
  const server=createServer((req,res)=>void handle(req,res).catch(e=>{
    if (res.destroyed || res.headersSent) return res.destroy()
    if (!(e instanceof Problem)) console.error(e)
    json(res,{error:(e as Error).message},e instanceof Problem ? e.status : 500)
  }))
  if (desktop) server.once('listening',()=>{
    const bound=server.address()
    if (bound && typeof bound!=='string') hostname='127.0.0.1:'+bound.port
  })
  server.on('close',()=>{direct.active?.stop.abort();direct.attaching?.abort();fitCache?.close();store.close()})
  server.requestTimeout=30*60*1000
  return {server,store,runner,prepareStop,shutdown}
}
export function serveStudio(store=new Store()) {
  const port=Number(process.env.STUDIO_PORT||5190)
  insist(Number.isInteger(port)&&port>=1024&&port<65536,'端口无效。')
  insist(existsSync(join(dist,'index.html')),'请先运行 pnpm studio:build，生成本机应用。')
  const app=createStudio(port,store)
  const {server}=app
  const stop=()=>void app.prepareStop().then(()=>app.shutdown()).catch(e=>console.error(e.message))
  process.on('SIGINT',stop)
  process.on('SIGTERM',stop)
  server.once('close',()=>{
    process.off('SIGINT',stop)
    process.off('SIGTERM',stop)
  })
  server.once('error',error=>{
    console.error((error as NodeJS.ErrnoException).code==='EADDRINUSE'?'端口已被占用，请使用其他 STUDIO_PORT。':error.message)
    store.close()
    process.exitCode=1
  })
  server.listen(port,'127.0.0.1',()=>{
    store.discover()
    const p=store.data.projects.find(p=>p.available)
    if (p&&store.indexOptions.automatic) void store.index(p)
    console.log('Lapin BIM · Scan2BIM · http://127.0.0.1:'+port+'/?view=task')
  })
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) serveStudio()
