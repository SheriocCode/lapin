import { constants, copyFileSync, existsSync, readdirSync, renameSync, rmdirSync } from 'node:fs'
import { basename, dirname, join, relative, sep } from 'node:path'
import { digestFile, fingerprint, type Data } from './storage.ts'
import { unusedName } from './projectFiles.ts'
import type { ProjectDirectory } from './projectDirectory.ts'
import { insist } from './policy.ts'

// Offline only. The caller supplies an unpublished independent copy with no links.
export function upgradeLayout(db:ProjectDirectory,data:Data){
  const p=data.projects[0]
  if(!p)return
  const root=db.project.root,base=join(db.dir,'projects',p.id)
  function move(from:string,to:string){
    insist(!existsSync(to),'升级目标已存在。')
    renameSync(from,to)
  }
  for(const s of [p,...p.references??[],...p.detached??[]]){
    const file=data.files[s.id],parts=relative(db.imports,file).split(sep)
    db.checkSource(file)
    if(parts.length!==2||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(parts[0]))continue
    const name=unusedName(db.imports,basename(file)),to=join(db.imports,name)
    move(file,to)
    s.file=name
    data.files[s.id]=to
    ;(data.fingerprints??={})[s.id]=fingerprint(to)
    if(!readdirSync(dirname(file)).length)rmdirSync(dirname(file))
  }
  for(const v of p.versions){
    insist(Number.isSafeInteger(v.number)&&v.number>0,'版本号无效。')
    const name='v'+v.number+'.lapin',out=join(db.dir,'versions',name)
    const old=join(base,'versions',name)
    if(existsSync(old))move(old,out)
    insist(digestFile(out)===v.digest,'版本文件与记录不一致。')
  }
  const latest=p.direct?.find(d=>d.status==='ready'&&d.review?.decision!=='rejected')
  if(latest&&!latest.modelFile){
    const dir=join(base,'direct',latest.id)
    const source=join(dir,'working.lapin'),draft=join(dir,'draft.lapin')
    insist(digestFile(draft)===latest.hash,'原始交付文件内容不符。')
    const name=unusedName(join(root,'Models'),db.project.name.slice(0,145)+'.lapin')
    const target=db.project.model(name,true)
    if(existsSync(source))move(source,target)
    else copyFileSync(draft,target,constants.COPYFILE_EXCL)
    latest.modelFile=name
  }
}
