// Windows x64 Studio distribution. Runtime inputs are explicitly enumerated.
// Never copy .artifacts, user profiles, generic build roots or developer settings.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, join, relative, resolve, sep } from 'node:path'
import { build } from '../ui/node_modules/vite/dist/node/index.js'
import { studioVersion } from './version.mjs'

const repo=resolve(import.meta.dirname,'..')
const artifacts=join(repo,'.artifacts')
const tauri=join(repo,'desktop/src-tauri')
const env={...process.env,LAPIN_STUDIO_NODE:'portable',LAPIN_STUDIO_RELEASE:'1'}
for(const k of ['LAPIN_UI_OUT','LAPIN_STUDIO_DEV','LAPIN_DEV_SLOT','CARGO_TARGET_DIR','LAPIN_PROJECTS_ROOT','TAURI_CONFIG'])delete env[k]
const flags=process.argv.slice(2)
if(process.platform!=='win32'||process.arch!=='x64'||flags.some(f=>!['--reuse-engine','--portable-only'].includes(f)))
  throw Error('Windows x64 用法：pnpm studio:package [--portable-only] [--reuse-engine]')
function run(cmd,args,cwd=repo,extra={}) {
  const child=spawnSync(cmd,args,{cwd,stdio:'inherit',env:{...env,...extra},windowsHide:true})
  if(child.error)throw child.error
  if(child.status!==0)throw Error(basename(cmd)+' 退出码 '+child.status)
}
const config={identifier:'com.lapin.studio',productName:'Lapin Studio',version:studioVersion,
  build:{frontendDist:'../../.artifacts/studio-package-ui'}}
mkdirSync(artifacts,{recursive:true})
if(!flags.includes('--reuse-engine')) run(process.execPath,['studio/build.mjs'],repo,{LAPIN_UI_OUT:join(artifacts,'studio-package-ui')})
const rustFlags=[env.CARGO_ENCODED_RUSTFLAGS,'--remap-path-prefix='+homedir()+'=/build/home',
  '--remap-path-prefix='+repo+'=/build/lapin'].filter(Boolean).join('\x1f')
run('cargo',['build','--release','--manifest-path','desktop/src-tauri/Cargo.toml','--locked','--bin','lapin-desktop'],
  repo,{TAURI_CONFIG:JSON.stringify(config),CARGO_ENCODED_RUSTFLAGS:rustFlags})
const output=mkdtempSync(join(artifacts,'studio-win-x64-'))
const app=join(output,'Lapin Studio')
const runtime=join(app,'runtime')
console.log('Output',output)
function copy(from,to,include=()=>true) {
  cpSync(from,to,{recursive:true,force:false,errorOnExist:true,filter:path=>{
    const parts=relative(from,path).split(sep)
    return include(parts,basename(path),path)
  }})
}
function put(from,to=from,filter) {copy(resolve(repo,from),join(runtime,to),filter)}
function binaries(parts,file,path) {
  if(parts.includes('runtimes')&&parts.length>parts.indexOf('runtimes')+1&&
     !['win-x64','win'].includes(parts[parts.indexOf('runtimes')+1]))return false
  return lstatSync(path).isDirectory() || /\.(dll|json|md)$/i.test(file)
}
mkdirSync(runtime,{recursive:true})
copyFileSync(join(tauri,'target/release/lapin-desktop.exe'),join(app,'Lapin Studio.exe'))
put(process.execPath,'node.exe')
put('LICENSE','LICENSE')
const notice=join(artifacts,'node-'+process.version+'-LICENSE.txt')
if(!existsSync(notice)){
  const response=await fetch('https://raw.githubusercontent.com/nodejs/node/'+process.version+'/LICENSE',{signal:AbortSignal.timeout(30000)})
  if(!response.ok)throw Error('Node license '+response.status)
  writeFileSync(notice,await response.text())
}
if(!readFileSync(notice,'utf8').includes('Node.js'))throw Error('Missing Node.js license')
put(notice,'NODE-LICENSE.txt')

// Ship only the matching shared frameworks and host, never the SDK or NuGet store.
const sdk=resolve(repo,'../tools/dotnet')
const versions=readdirSync(join(sdk,'host/fxr')).filter(v=>/^10\.0\.\d+$/.test(v))
const version=versions.sort((a,b)=>Number(b.split('.')[2])-Number(a.split('.')[2]))[0]
if(!version)throw Error('需要本机 .NET 10 x64 运行库')
for(const file of ['dotnet.exe','LICENSE.txt','ThirdPartyNotices.txt','host/fxr/'+version,
    'shared/Microsoft.NETCore.App/'+version,'shared/Microsoft.AspNetCore.App/'+version])
  put(join(sdk,file),'dotnet/'+file)
put('engine/src/Host/Lapin.Host/bin/StudioPackage/net10.0','engine/host',binaries)
put('studio/worker/bin/StudioPackage/net10.0','worker',binaries)
put('.artifacts/package-engine/modules','engine/modules',binaries)
put('.artifacts/package-engine/product.json','engine/product.json')
for(const dir of readdirSync(join(runtime,'engine/modules'))){
  const path=join(runtime,'engine/modules',dir)
  const module=JSON.parse(readFileSync(join(path,'module.json'),'utf8'))
  if(module.id!==dir||!existsSync(join(path,module.assembly)))throw Error('Missing module '+dir)
}

// Keep the dynamic boundary that initializes per-project storage before loading the server.
const service=join(runtime,'service')
await build({root:repo,configFile:false,envFile:false,publicDir:false,logLevel:'warn',
  plugins:[{name:'desktop-only',enforce:'pre',resolveId(id){if(id==='../ui/dev.mjs')return '\0no-dev'},
    load(id){if(id==='\0no-dev')return 'export function startDev(){throw Error("Development server unavailable")}'}}],
  build:{ssr:join(repo,'studio/project.mjs'),outDir:service,emptyOutDir:false,target:'node22',
    rollupOptions:{output:{entryFileNames:'project.mjs',chunkFileNames:'[name]-[hash].mjs'}}}})
put('studio/server/labWorker.mjs','service/labWorker.mjs')
// Copy runtime modules from the locked pnpm dependency tree, without package-manager links.
const installed=new Map()
function dependency(name,parent) {
  const path=realpathSync(join(parent,'node_modules',name))
  const pkg=JSON.parse(readFileSync(join(path,'package.json'),'utf8'))
  if(installed.has(name)){
    if(installed.get(name)!==pkg.version)throw Error('Conflicting dependency '+name)
    return
  }
  installed.set(name,pkg.version)
  put(path,'service/node_modules/'+name,(parts,file)=>!parts.includes('node_modules')&&!file.endsWith('.map'))
  const store=resolve(path,name.startsWith('@')?'../../..':'../..')
  for(const child of Object.keys(pkg.dependencies??{}))dependency(child,store)
}
dependency('quickjs-emscripten',repo)

// Astra uses this reference material only for an explicitly authorized job.
put('docs/headless-run.md')
for(const part of ['Modules/Architecture','Modules/Structure','Host/Lapin.Host']){
  const src='engine/src/'+part
  for(const file of readdirSync(join(repo,src),{recursive:true})){
    if(file.split(sep).some(s=>['bin','obj','.git'].includes(s)))continue
    if(part.startsWith('Host')?basename(file)==='HeadlessRun.cs':file.endsWith('.cs'))put(join(src,file))
  }
}
const files=readdirSync(app,{recursive:true,withFileTypes:true})
for(const required of ['node.exe','service/project.mjs','service/labWorker.mjs','dotnet/dotnet.exe',
    'engine/host/Lapin.Host.dll','worker/Studio.Worker.dll','engine/modules/scan/module.json']){
  if(!existsSync(join(runtime,required)))throw Error('Missing runtime file '+required)
}
const hashes=[]
for(const file of files){
  if(file.isDirectory())continue
  const path=join(file.parentPath,file.name)
  if(!file.isFile()||/\.(laz|las|xyz|e57|ply|rvt|rfa|ifc|lapin|lapinproj|db|sqlite|log|pdb|env|key|pem|pfx)$/i.test(file.name))
    throw Error('Unexpected distribution file '+file.name)
  hashes.push(createHash('sha256').update(readFileSync(path)).digest('hex')+'  '+relative(app,path).replaceAll('\\','/'))
}
writeFileSync(join(app,'SHA256SUMS.txt'),hashes.sort().join('\n')+'\n')
console.log('Runtime',process.version,version,hashes.length,'files')
const archive=join(output,'Lapin-Studio-windows-x64.zip')
run('tar.exe',['-a','-cf',archive,'-C',output,basename(app)])
console.log('Portable',archive)
if(!flags.includes('--portable-only')){
  const resources={}
  for(const dir of ['runtime']){
    resources[relative(tauri,join(app,dir)).replaceAll('\\','/')]=dir
  }
  const settings={...config,bundle:{active:true,targets:['nsis'],resources,useLocalToolsDir:true,createUpdaterArtifacts:false,
    windows:{nsis:{installMode:'currentUser',languages:['SimpChinese','English'],compression:'zlib'}}}}
  run(process.execPath,[join(repo,'node_modules/@tauri-apps/cli/tauri.js'),'bundle','--ci','--bundles','nsis','--config',JSON.stringify(settings)],tauri)
  const nsis=join(tauri,'target/release/bundle/nsis')
  const installer='Lapin Studio_'+studioVersion+'_x64-setup.exe'
  if(!existsSync(join(nsis,installer)))throw Error('未找到安装程序')
  const setup=join(output,'Lapin-Studio-'+studioVersion+'-windows-x64-setup.exe')
  copyFileSync(join(nsis,installer),setup)
  console.log('Installer',setup)
  const sums=[setup,archive].map(path=>createHash('sha256').update(readFileSync(path)).digest('hex')+'  '+basename(path))
  writeFileSync(join(output,'SHA256SUMS.txt'),sums.join('\n')+'\n')
}
