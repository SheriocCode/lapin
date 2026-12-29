// Offline, two-step publication. Never modify the only copy. Ignore unnamed projects and archives.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync, constants, copyFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ProjectDirectory } from './server/projectDirectory.ts'
import { upgradeLayout } from './server/upgradeLayout.ts'
import { checkedDirectory } from './server/projectFiles.ts'

const [mode,library,backup,...names]=process.argv.slice(2)
assert.ok(['prepare','apply'].includes(mode)&&library&&backup&&names.length,'prepare|apply <library> <sibling backup> <project names...>')
const root=checkedDirectory(resolve(library)),safe=resolve(backup)
assert.ok(dirname(root)===dirname(safe)&&root!==safe&&new Set(names).size===names.length)
const staged=join(safe,'stage'),originals=join(safe,'originals')
for(const name of names)assert.ok(name===basename(name)&&dirname(join(root,name))===root&&!/[<>:"|?*]/.test(name))
const manifest=join(safe,'verified.json')
async function digest(path){
  const hash=createHash('sha256')
  for await(const chunk of createReadStream(path))hash.update(chunk)
  return hash.digest('hex')
}
async function inventory(path,prefix='',copy){
  if(copy)mkdirSync(copy)
  const result=[]
  for(const name of readdirSync(checkedDirectory(path)).sort()){
    const file=join(path,name),stat=lstatSync(file)
    assert.ok(!stat.isSymbolicLink()&&realpathSync.native(file)===file,'目录含链接或已变化')
    if(stat.isDirectory())result.push([prefix+name,await inventory(file,prefix+name+'/',copy&&join(copy,name))])
    else{
      assert.ok(stat.isFile()&&stat.nlink===1&&!/^project\.db-/.test(name),'工程存在链接或未关闭的数据库')
      result.push([prefix+name,await digest(file)])
      if(copy)copyFileSync(file,join(copy,name),constants.COPYFILE_EXCL)
    }
  }
  return result
}
async function locked(dir,action){
  const path=join(checkedDirectory(join(checkedDirectory(dir),'.lapin')),'project.db')
  assert.ok(realpathSync.native(path)===path&&lstatSync(path).nlink===1)
  for(const suffix of ['-journal','-wal','-shm'])assert.ok(!existsSync(path+suffix))
  const db=new DatabaseSync(path)
  try{
    db.exec('PRAGMA trusted_schema=OFF; BEGIN EXCLUSIVE')
    assert.equal(db.prepare('PRAGMA quick_check').get().quick_check,'ok')
    return await action()
  }finally{if(db.isTransaction)db.exec('ROLLBACK');db.close()}
}
async function convert(path){
  const db=new ProjectDirectory(path)
  let expected,work,info
  try{
    const data=db.load(),p=data.projects[0]
    assert.ok(!p?.direct?.some(d=>['preparing','modeling','checking'].includes(d.status)))
    const latest=p?.direct?.find(d=>d.status==='ready'&&d.review?.decision!=='rejected')
    assert.ok(!latest?.modelFile,'模型目录已升级')
    if(latest){
      const base=join(db.dir,'projects',p.id,'direct',latest.id)
      work=await digest(join(base,existsSync(join(base,'working.lapin'))?'working.lapin':'draft.lapin'))
    }
    for(const [id,file] of Object.entries(data.files))assert.equal(await digest(file),data.hashes[id])
    upgradeLayout(db,data)
    data.revision++
    db.commit(data)
    expected=JSON.parse(JSON.stringify(data))
    info={sources:Object.keys(data.files).length,versions:p?.versions.length??0,model:latest?.modelFile??null,work:work??null}
  }finally{db.close()}
  const check=new ProjectDirectory(path)
  try{
    const actual=check.load()
    assert.deepEqual(JSON.parse(JSON.stringify(actual)),expected)
    for(const [id,file] of Object.entries(actual.files))assert.equal(await digest(file),actual.hashes[id])
    if(info.model)assert.equal(await digest(check.project.model(info.model,false)),work)
    for(const v of actual.projects[0]?.versions??[])assert.equal(await digest(join(check.dir,'versions','v'+v.number+'.lapin')),v.digest)
  }finally{check.close()}
  return info
}
async function main(){
  if(mode==='prepare'){
    mkdirSync(safe)
    mkdirSync(staged)
    mkdirSync(originals)
    const rows=[]
    for(const name of names){
      const source=join(root,name),dest=join(staged,name)
      console.log('Checking',name)
      const before=await locked(source,async()=>{
        console.log('Locked')
        const result=await inventory(source,'',dest)
        console.log('Copied')
        assert.deepEqual(await inventory(dest),result)
        return result
      })
      const info=await convert(dest)
      rows.push({name,info,before,after:await inventory(dest)})
      console.log('Verified',name,info.sources,'scans',info.versions,'versions',info.model)
    }
    writeFileSync(manifest,JSON.stringify({root,safe,rows}),{flag:'wx',flush:true})
  }else{
    for(const dir of [safe,staged,originals])checkedDirectory(dir)
    const plan=JSON.parse(readFileSync(manifest,'utf8'))
    assert.equal(plan.root,root)
    assert.equal(plan.safe,safe)
    assert.deepEqual(plan.rows.map(r=>r.name),names)
    const pending=[]
    for(const {name,before,after} of plan.rows){
      const source=join(root,name),dest=join(staged,name),previous=join(originals,name)
      if(existsSync(previous)&&!existsSync(dest)&&existsSync(source)){console.log('Already published',name);continue}
      assert.ok(!existsSync(previous))
      await locked(source,async()=>assert.deepEqual(await inventory(source),before))
      await locked(dest,async()=>assert.deepEqual(await inventory(dest),after))
      pending.push({name,source,dest,previous,before,after})
    }
    for(const {name,source,dest,previous,before,after} of pending){
      // Verify the exact direct children again immediately before switching.
      await locked(dest,async()=>assert.deepEqual(await inventory(dest),after))
      await locked(source,async()=>assert.deepEqual(await inventory(source),before))
      assert.ok(!existsSync(previous)&&dirname(checkedDirectory(source))===root&&dirname(checkedDirectory(dest))===staged)
      renameSync(source,previous)
      try{renameSync(dest,source)}
      catch(error){if(!existsSync(source))renameSync(previous,source);throw error}
      assert.deepEqual(await inventory(previous),before)
      assert.deepEqual(await inventory(source),after)
      console.log('Published',name)
    }
  }
}
main().catch(error=>{console.error(String(error.stack).slice(0,1500));process.exitCode=1})
