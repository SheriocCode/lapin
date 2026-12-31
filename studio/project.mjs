// Explicit local entry point. No browser API chooses a filesystem root.
import { once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { createProjectDirectory, ProjectDirectory } from './server/projectDirectory.ts'

// One Tauri process owns this pipe. Never attach to an existing port.
async function desktop(store) {
  const {createStudio} = await import('./server/main.ts')
  const {desktopWindowAddress, closeEditors} = await import('./editor/bridge.ts')
  const prefix='/'+randomUUID()
  const origin=process.platform==='win32'?'http://tauri.localhost':'tauri://localhost'
  const app=createStudio(0,store,undefined,{origin,prefix})
  let stopped=false
  async function stop() {
    if (stopped) return
    stopped=true
    process.stdin.pause()
    for (const controller of store.indexing.values()) controller.abort()
    await closeEditors().catch(()=>{})
    app.shutdown()
  }
  process.stdin.once('end',()=>void stop())
  process.stdin.resume()
  try {
    app.server.listen(0,'127.0.0.1')
    await once(app.server,'listening')
    store.discover()
    const {url}=await desktopWindowAddress()
    if (stopped) return
    const address=app.server.address()
    const source=store.data.projects.find(p=>p.available)
    if (source&&store.indexOptions.automatic) void store.index(source)
    void store.discoverFiles().catch(()=>console.error('点云目录读取失败，请刷新工程。'))
    console.log(JSON.stringify({base:'http://127.0.0.1:'+address.port+prefix,url}))
  } catch(error) {
    await stop()
    throw error
  }
}

async function main() {
  const [action,input,name,...rest] = process.argv.slice(2)
  // Pin the dev engine once per process. An already-open project keeps its own host.
  if(process.env.LAPIN_STUDIO_PACKAGED!=='1' && !process.env.LAPIN_STUDIO_DEV){
    const marker=resolve(import.meta.dirname,'../.artifacts/desktop-engine-slot')
    const slot=existsSync(marker)?readFileSync(marker,'utf8').trim():''
    if(/^\d{1,5}$/.test(slot))Object.assign(process.env,{LAPIN_STUDIO_DEV:'1',LAPIN_DEV_SLOT:slot})
  }
  const user = process.env.LAPIN_PROJECT_USER_DATA || process.env.LOCALAPPDATA || process.env.XDG_DATA_HOME || join(homedir(),'.local','share')
  if ((action==='desktop-check'||action==='desktop-login') && !input) {
    const {createConnectionCheck,desktopLogin}=await import('./server/astraConnection.ts')
    if(action==='desktop-login')await desktopLogin()
    console.log(JSON.stringify(await createConnectionCheck()(true)))
    return
  }
  if (action==='desktop-home' && !input) {
    // The native start screen can author standalone documents before a
    // directory is chosen. No project store, scan service or project lock.
    process.env.LAPIN_STUDIO_HOME = resolve(user,'Lapin','Standalone')
    const {desktopWindowAddress,closeEditors}=await import('./editor/bridge.ts')
    process.stdin.once('end',()=>void closeEditors().catch(()=>{}))
    process.stdin.resume()
    try {
      const {url}=await desktopWindowAddress()
      console.log(JSON.stringify({base:'',url}))
    } catch(error) {
      process.stdin.pause()
      throw error
    }
    return
  }
  if (!input || rest.length || (name && action !== 'create') || !['open','create','inspect','dev','desktop','desktop-create'].includes(action))
    throw Error('用法：pnpm project create <新目录> [工程名称] | open <目录或入口文件> | inspect <目录或入口文件> | dev <目录或入口文件>')
  if (action === 'create') {
    console.log(createProjectDirectory(input,name))
    return
  }
  if (action==='desktop-create') createProjectDirectory(input)
  const directory = new ProjectDirectory(input)
  try {
    if (action === 'inspect') {
      const data = directory.load()
      console.log(JSON.stringify({id:directory.project.id,name:directory.project.name,models:directory.project.models(),
        surveys:data.projects.map(p=>({name:p.name,scans:1+(p.references?.length??0),versions:p.versions.length})),
        revision:data.revision},null,2))
      directory.close()
      return
    }
    // Must be set before native.ts, the editor and provider modules are imported.
    process.env.LAPIN_STUDIO_HOME = resolve(user,'Lapin','Projects',directory.project.id)
    process.env.STUDIO_PORT ||= '5191'
    // Opening an engineering project never transfers the development host’s single-scan grant.
    const dev = action === 'dev' ? await import('../ui/dev.mjs') : undefined
    const { Store } = await import('./server/store.ts')
    const store = new Store(directory)
    if (action==='desktop'||action==='desktop-create') {
      await desktop(store)
    } else if (dev) {
      await dev.startDev(store)
    } else {
      const { serveStudio } = await import('./server/main.ts')
      serveStudio(store)
    }
  } catch (error) {
    directory.close()
    throw error
  }
}

main().catch(error=>{
  console.error(error.code === 'EEXIST' ? '目标已存在，请指定一个新目录。' : error.message)
  process.exitCode = 1
})
