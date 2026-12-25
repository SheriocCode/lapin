import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { resolveProduct } from '../scripts/product.mjs'
const root=resolve(import.meta.dirname,'..')
const dev=process.env.LAPIN_STUDIO_DEV==='1'
const slot=process.env.LAPIN_DEV_SLOT || ''
if(!/^\d{0,5}$/.test(slot))throw Error('Invalid dev build slot')
const build=join(root,dev?'.artifacts/dev-engine'+slot:'.artifacts/studio-engine')
const sdk=join(root,'../tools/dotnet')
const bundled=existsSync(join(sdk,'dotnet.exe'))
const dest=join(build,'modules').replaceAll('\\','/')+'/'
const commands=process.argv.slice(2)
const want=t=>!commands.length||commands.includes(t)
const env={...process.env,DOTNET_NOLOGO:'1',DOTNET_CLI_TELEMETRY_OPTOUT:'1',NODE_OPTIONS:'--max-old-space-size=8192'}
if(bundled) Object.assign(env,{DOTNET_ROOT:sdk,NUGET_PACKAGES:join(root,'../tools/nuget')})
function run(cmd,args,cwd=root) {
  const result=spawnSync(cmd,args,{stdio:'inherit',env,windowsHide:true,cwd})
  if(result.error) throw result.error
  if(result.status!==0) process.exit(result.status??1)
}
function buildNet(...args) {
  run(bundled?join(sdk,'dotnet.exe'):'dotnet',['build',...args,'-nologo','-tl:off','-v','quiet','-p:NuGetAudit=false','-p:LapinCatalogue=off'])
}
const ui=join(root,'ui')
const vite=join(ui,'node_modules/vite/bin/vite.js')
if(want('engine')){
  // Isolate the Studio profile from the regular desktop host (which can be running).
  mkdirSync(build,{recursive:true})
  buildNet('studio/editor/Studio.Engine.csproj','-c',dev?'StudioDev'+slot:'Studio','-p:Optimize=true','-p:LapinModulesDir='+dest,'-m:6')
  writeFileSync(join(build,'product.json'),JSON.stringify(resolveProduct(root,'lapin'),null,2))
}
if(want('worker'))buildNet('studio/engineering/Lapin.Engineering.csproj','-c','Release')
if(want('worker'))buildNet('studio/worker/Studio.Worker.csproj','-c',dev?'StudioDev'+slot:'Release','-p:Optimize=true','-p:LapinModuleCopy=false')
if(want('check'))run(process.execPath,[join(ui,'node_modules/typescript/bin/tsc'),'--noEmit','-p','tsconfig.scan.json'],ui)
// Same Vite entry, product manifest, ribbon and workspace as the regular Lapin build.
if (want('app')) {
  Object.assign(env,{VITE_LAPIN_AGENTS:'1',LAPIN_UI_OUT:env.LAPIN_UI_OUT?resolve(env.LAPIN_UI_OUT):join(root,'.artifacts/agent-ui')})
  run(process.execPath,[vite,'build'],ui)
}
