import { createReadStream, constants, existsSync, lstatSync, mkdirSync, realpathSync, renameSync, unlinkSync } from 'node:fs'
import { copyFile } from 'node:fs/promises'
import { createHash,randomUUID } from 'node:crypto'
import { dirname,extname,join } from 'node:path'
import { checkedDirectory } from './projectFiles.ts'
import { fingerprint,replaceFile } from './storage.ts'
import type { Store } from './store.ts'
import { insist } from './policy.ts'

async function digest(path:string){
  const hash=createHash('sha256')
  for await(const chunk of createReadStream(path))hash.update(chunk)
  return hash.digest('hex')
}

// Only a user-confirmed, indexed Workspace result or a verified backup may replace
// an engineering copy. Neither the target path nor a backup path comes from the client.
export async function writeScan(store:Store,data:Record<string,unknown>){
  const p=store.project(data.project as string),s=store.scanSource(p,String(data.source))
  const project=store.storage.project
  insist(project&&project.id===data.id&&data.confirm===true&&data.revision===(s.revision??0),'请核对目标点云并确认替换。',409)
  const target=store.source(s),version=s.revision??0
  const expected=store.data.hashes?.[s.id]
  insist(expected&&s.available&&(s.scan||data.backup)&&!store.indexing.has(s.id)&&!store.writing&&lstatSync(target).nlink===1,'原件未就绪或无法确认身份。',409)
  const dir=join(store.scanDir(p,s),'backups')
  mkdirSync(dir,{recursive:true})
  checkedDirectory(dir)
  const old=s.backups?.find(b=>b.id===data.backup)
  insist(data.backup===undefined?typeof data.output==='string':old&&data.output===undefined,'请选择单个有效的备份或工作区结果。',409)
  const result=old?undefined:store.displaySource(p,String(data.output))
  insist(old||result?.output?.startsWith('Workspace/')&&!store.indexing.has(result.id)&&result.scan&&result.previewId===data.preview&&
    extname(result.file).toLowerCase()===extname(s.file).toLowerCase(),'请选择同格式的已加载工作区点云或有效备份。',409)
  if(old)insist(/^[a-f0-9-]{36}$/.test(old.id),'备份无效。')
  const input=old?join(dir,old.id):store.source(result!)
  insist(lstatSync(input).isFile()&&lstatSync(input).nlink===1&&realpathSync.native(input)===input,'输入路径不可用。')
  const id=randomUUID(),backup=join(dir,id),stage=join(dirname(target),'.'+id+'.tmp')
  const lock=new AbortController()
  store.indexing.set(s.id,lock)
  let staged=false,backedUp=false,swapped=false
  try{
    await copyFile(target,backup,constants.COPYFILE_EXCL)
    backedUp=true
    insist(await digest(backup)===expected,'原件内容与记录不符，未替换。',409)
    await copyFile(input,stage,constants.COPYFILE_EXCL)
    staged=true
    const hash=await digest(stage)
    insist(hash===(old?.digest??await digest(input))&&hash!==expected,'内容相同或校验未通过，未替换。',409)
    insist(await digest(target)===expected&&store.source(s)===target&&(s.revision??0)===version&&
      (!result||store.source(result)===input)&&!lock.signal.aborted,'点云已变化，未替换。',409)
    const prior={...s}
    replaceFile(()=>renameSync(stage,target))
    swapped=true
    staged=false
    try{
      store.data.fingerprints![s.id]=fingerprint(target)
      store.data.hashes![s.id]=hash
      Object.assign(s,{revision:version+1,bytes:lstatSync(target).size,scan:undefined,progress:0,error:undefined,
        backups:[{id,time:Date.now(),digest:expected,bytes:prior.bytes},...s.backups??[]]})
      store.persist()
    }catch(error){
      replaceFile(()=>renameSync(backup,target))
      store.data.fingerprints![s.id]=fingerprint(target)
      store.data.hashes![s.id]=expected
      Object.assign(s,{backups:undefined,progress:undefined},prior)
      throw error
    }
  }finally{
    store.indexing.delete(s.id)
    if(staged&&existsSync(stage))unlinkSync(stage)
    if(backedUp&&!swapped&&existsSync(backup))unlinkSync(backup)
  }
  await store.index(p,s,true)
  return {backup:id,indexed:!!s.scan}
}
