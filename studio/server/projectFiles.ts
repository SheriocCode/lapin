import { randomUUID } from 'node:crypto'
import { constants, copyFileSync, linkSync, lstatSync, mkdirSync, readdirSync, realpathSync, unlinkSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { insist } from './policy.ts'
import { digestFile, fingerprint } from './storage.ts'
import { copyFile } from 'node:fs/promises'
import type { Store } from './store.ts'
import type { Project } from '../../ui/src/modules/scan/production/types.ts'

export const visibleRoots=['Sources','Workspace','Models','Deliverables']
export const scanPattern=/\.(las|laz|ply|e57|xyz|pts)$/i

export function checkedDirectory(path:string) {
  insist(lstatSync(path).isDirectory()&&realpathSync.native(path)===path,'工程目录包含链接或已移动。',409)
  return path
}
export function ensureFolder(root:string,name:string) {
  const path=join(checkedDirectory(root),name)
  if(!lstatSync(path,{throwIfNoEntry:false}))mkdirSync(path)
  return checkedDirectory(path)
}
export function* filesIn(root:string,prefix='',folders?:string[]):Generator<{name:string;file:string;bytes:number}>{
  const dir=join(root,prefix)
  if(!lstatSync(dir,{throwIfNoEntry:false})?.isDirectory()||realpathSync.native(dir)!==dir)return
  for(const entry of readdirSync(dir)){
    const file=join(dir,entry)
    const stat=lstatSync(file,{throwIfNoEntry:false})
    if(!stat||stat.isSymbolicLink()||realpathSync.native(file)!==file)continue
    const name=prefix?prefix+'/'+entry:entry
    if(stat.isDirectory()){folders?.push(name);yield* filesIn(root,name,folders)}
    else if(stat.isFile()&&stat.nlink===1)yield {name,file,bytes:stat.size}
  }
}
export function tree(root:string,folders?:string[]) {
  return visibleRoots.flatMap(dir=>Array.from(filesIn(root,dir,folders),item=>item.name))
}
export function unusedName(dir:string,name:string) {
  const ext=extname(name),stem=basename(name,ext)
  let file=name
  for(let i=2;lstatSync(join(dir,file),{throwIfNoEntry:false});i++)file=stem.slice(0,140)+' ('+i+')'+ext
  return file
}

// Only publish a validated native delivery. Never substitute a draft for a missing user file.
export function publishModel(store:Store,p:Project) {
  const project=store.storage.project
  const d=p.direct?.find(d=>d.status==='ready'&&d.review?.decision!=='rejected')
  if(!project||!d||d.modelFile||!d.hash)return
  insist(/^[a-f0-9]{20}$/.test(p.id)&&/^[a-f0-9-]{36}$/.test(d.id),'工程模型记录无效。')
  const dir=checkedDirectory(join(store.projectDir(p),'direct',d.id))
  const input=join(dir,'draft.lapin')
  insist(lstatSync(input).isFile()&&realpathSync.native(input)===input&&lstatSync(input).nlink===1&&digestFile(input)===d.hash,'模型原稿已变化。',409)
  const name=unusedName(join(project.root,'Models'),project.name.slice(0,145)+'.lapin')
  const output=project.model(name,true)
  copyFileSync(input,output,constants.COPYFILE_EXCL)
  d.modelFile=name
  return ()=>{
    delete d.modelFile
    if(lstatSync(output,{throwIfNoEntry:false})?.isFile()&&digestFile(output)===d.hash)unlinkSync(output)
  }
}

export async function copyProjectFile(store:Store,name:string,target:'scan'|'delivery'){
  const project=store.storage.project
  insist(project&&tree(project.root).includes(name),'未找到工程文件。',404)
  const scan=target==='scan'
  insist(scan?name.startsWith('Workspace/')&&scanPattern.test(name):target==='delivery'&&/^(Workspace|Models)\//.test(name),'请选择处理后的点云或待交付的文件。')
  const input=join(project.root,name),before=fingerprint(input)
  const dir=scan?store.storage.imports:checkedDirectory(join(project.root,'Deliverables'))
  const partial=join(dir,'.'+randomUUID()+'.part')
  await copyFile(input,partial,constants.COPYFILE_EXCL)
  let output:string
  try{
    checkedDirectory(dir)
    insist(realpathSync.native(input)===input&&fingerprint(input)===before&&lstatSync(partial).size===lstatSync(input).size,
      '文件正在变化，请稍后重试。',409)
    output=join(dir,unusedName(dir,basename(input)))
    linkSync(partial,output)
  }finally{unlinkSync(partial)}
  if(scan)await store.discoverFiles()
  return {file:basename(output)}
}
