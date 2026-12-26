import { spawn, spawnSync } from 'node:child_process'
import { openSync, closeSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { join, resolve } from 'node:path'

const root=resolve(import.meta.dirname,'..')
const dir=resolve(process.env.LAPIN_STUDIO_HOME||join(root,'.artifacts/studio'))
const port=Number(process.env.STUDIO_PORT||5190)
const url='http://127.0.0.1:'+port
const log=join(dir,'lapin-agent.log')
const action=process.argv[2]??'start'
// The server loads TypeScript directly. A stale DLL cannot handle a newly
// added native operation even though the server and its health probe start.
function workerOutdated() {
  if(process.env.LAPIN_STUDIO_WORKER)return false
  const source=join(root,'studio','worker')
  const file=join(source,'bin','Release','net10.0','Studio.Worker.dll')
  if(!existsSync(file))return true
  const time=statSync(file).mtimeMs
  return readdirSync(source).some(name=>/\.(cs|csproj)$/i.test(name)&&statSync(join(source,name)).mtimeMs>time)
}
async function probe() {
  let response
  try {
    response=await fetch(url+'/api/health',{signal:AbortSignal.timeout(1500),redirect:'error'})
  } catch {return}
  const health=await response.json().catch(()=>null)
  if(health?.service!=='lapin-studio') throw Error('Port '+port+' is already in use.')
  return health
}
async function launch() {
  if(!Number.isInteger(port)||port<1024||port>65535)throw Error('Invalid STUDIO_PORT')
  const match=await probe()
  if(action==='status') return console.log(match?(match.dev?'Lapin · Vite HMR + Scan2BIM  ':'Lapin · Scan2BIM  ')+url+'/?view=task':'Lapin is not running on '+port+'.')
  if(action==='check') {
    if(match)throw Error('Stop Lapin before rebuilding with pnpm studio:stop. Unsaved edits will be lost.')
    return
  }
  if(action==='stop') {
    if(!match)return console.log('Lapin is already stopped.')
    const res=await fetch(url+'/api/stop',{method:'POST',redirect:'error',headers:{'Content-Type':'application/json','X-Lapin-Studio':'1'},body:'{}'})
    const reply=await res.json()
    if(!res.ok)throw Error(reply.error||'Stop failed')
    for(let i=0;i<80;i++) {
      await delay(150)
      if(!(await probe())) return console.log('Lapin stopped.')
    }
    throw Error('Timeout while stopping Lapin.')
  }
  if(action!=='start') throw Error('Use start, status, check or stop.')
  if(match?.dev) return console.log('Lapin · Vite HMR + Scan2BIM  '+url+'/?view=task · 切换到静态版前请运行 pnpm studio:stop。')
  if(match&&workerOutdated())console.warn('原生建模程序待更新。请保存文档并停止服务，重新启动时会自动编译。')
  if(!match) {
    const [major,minor]=process.versions.node.split('.').map(Number)
    if(major<22||(major===22&&minor<13))throw Error('Use Node 22.13+ or a newer LTS version.')
    const build=['.artifacts/agent-ui/index.html','.artifacts/studio-engine/product.json',
      'studio/worker/bin/Release/net10.0/Studio.Worker.dll','engine/src/Host/Lapin.Host/bin/Studio/net10.0/Lapin.Host.dll']
    const missing=!build.every(name=>existsSync(join(root,name)))
    if(missing||workerOutdated()) {
      console.log('Building Lapin with Scan2BIM…')
      const result=spawnSync(process.execPath,['studio/build.mjs',...(missing?[]:['worker'])],{cwd:root,env:process.env,stdio:'inherit',windowsHide:true})
      if(result.status!==0)throw result.error||Error('Build failed. Run pnpm install --frozen-lockfile followed by pnpm studio:build.')
    }
    mkdirSync(dir,{recursive:true})
    const output=openSync(log,'a')
    const child=spawn(process.execPath,['--experimental-strip-types','studio/server/main.ts'],{
      detached:true,windowsHide:true,env:process.env,cwd:root,stdio:['ignore',output,output],
    })
    closeSync(output)
    child.unref()
    for(let tries=0;tries<120;tries++) {
      if(child.exitCode!=null)throw Error('Server stopped during startup. See '+log)
      if(await probe())break
      await delay(250)
    }
    if(!(await probe()))throw Error('Startup timed out. See '+log)
  }
  console.log('Lapin · Scan2BIM  '+url+'/?view=task')
}
launch().catch(e=>{console.error(e.message);process.exitCode=1})
