// Windows development distribution. Native binaries and Studio are resolved from this checkout.
import { existsSync, readFileSync, writeFileSync, copyFileSync, mkdirSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { spawnSync } from 'node:child_process'

const repo=resolve(import.meta.dirname,'..')
const out=join(repo,'.artifacts','desktop')
const settings=join(out,'projects.txt')
const uiOnly=process.argv[2]==='--ui-only'
const [directory,...extra]=process.argv.slice(uiOnly?3:2)
if(process.platform!=='win32'||extra.length||(directory&&!isAbsolute(directory)))
  throw Error('Windows 用法：pnpm studio:desktop [--ui-only] [工程根目录的绝对路径]')
const folder=resolve(directory || (existsSync(settings)?readFileSync(settings,'utf8').trim():join(homedir(),'LapinProjects')))
mkdirSync(out,{recursive:true})
const env={...process.env,CARGO_PROFILE_DEV_DEBUG:'0',LAPIN_STUDIO_NODE:process.execPath,
  LAPIN_PROJECTS_ROOT:folder,TAURI_CONFIG:JSON.stringify({identifier:'com.lapin.studio.local',build:{frontendDist:'../../.artifacts/agent-ui'}})}
for (const key of ['LAPIN_STUDIO_RELEASE','LAPIN_UI_OUT','LAPIN_STUDIO_DEV','LAPIN_DEV_SLOT','CARGO_TARGET_DIR']) delete env[key]
function run(cmd,args) {
  const child=spawnSync(cmd,args,{cwd:repo,stdio:'inherit',env,windowsHide:true})
  if(child.error)throw child.error
  if(child.status!==0)process.exit(child.status??1)
}
run(process.execPath,['studio/build.mjs',...uiOnly?['check','app']:[]])
run('cargo',['build','--manifest-path','desktop/src-tauri/Cargo.toml','--locked','--bin','lapin-desktop'])
const exe=join(out,'Lapin Studio dev.exe')
copyFileSync(join(repo,'desktop/src-tauri/target/debug/lapin-desktop.exe'),exe)
writeFileSync(settings,folder)
console.log('Lapin 桌面应用',exe)
console.log('工程目录',folder)
