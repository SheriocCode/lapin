import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { command } from './tests/nativeCommand.ts'
import { ProjectDirectory } from './server/projectDirectory.ts'
import { digestFile } from './server/storage.ts'

const [library,manifest]=process.argv.slice(2)
const plan=JSON.parse(readFileSync(manifest,'utf8'))
assert.ok([plan.root,join(plan.safe,'stage')].includes(resolve(library)))
const home=mkdtempSync(join(tmpdir(),'lapin-readback-'))
Object.assign(process.env,{LAPIN_STUDIO_HOME:home,LAPIN_USER_DIR:join(home,'user'),LAPIN_POINTCLOUD_CACHE:join(home,'cache')})
const {engineAddress,closeEditors}=await import('./editor/bridge.ts')
try{
  const {url}=await engineAddress()
  for(const {name,info} of plan.rows){
    const db=new ProjectDirectory(join(library,name))
    try{
      const data=db.load(),p=data.projects[0]
      assert.equal(Object.keys(data.files).length,info.sources)
      assert.equal(p?.versions.length??0,info.versions)
      if(!p)continue
      assert.ok([p,...p.references??[],...p.detached??[]].every(s=>s.available))
      if(!info.model)continue
      const path=db.project.model(info.model,false)
      const d=p.direct.find(row=>row.modelFile===info.model)
      assert.equal(digestFile(path),info.work)
      await command(url,'project.open',{path})
      const {state,nodes}=await command(url,'doc.snapshot',{})
      assert.equal(state.path,path)
      assert.ok(nodes.length>0)
      for(const v of p.versions.length?p.versions:[null]){
        const diff=await command(url,'project.changes',{path,survey:p.id,draft:d.id,base:v?.number??0,
          digest:v?.digest??d.revision?.hash??d.hash,revision:!!d.revision})
        console.log(name,nodes.length,'nodes against',v?.number??'delivery',diff.added.length,diff.changed.length,diff.removed.length)
      }
      assert.equal(digestFile(path),info.work)
    }finally{db.close()}
  }
}finally{await closeEditors()}
