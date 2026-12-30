import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, lstatSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { insist, record, string } from './policy.ts'

const block = 262144 // Float32 values
const retainedInputs = 3
const hash = (data:string|Uint8Array)=>createHash('sha256').update(data).digest('hex')
const invalid = '贴合度缓存无效。'
function digest(value:unknown) {
  insist(typeof value==='string' && /^[a-f0-9]{64}$/.test(value),invalid)
  return value
}
function metadata(value:unknown) {
  insist(record(value),invalid)
  const json=JSON.stringify(value)
  insist(json.length<=65536,invalid)
  return json
}
function selection(value:unknown) {
  insist(value===null || (Array.isArray(value)&&value.length>0&&value.every(id=>typeof id==='string'&&id.length>0&&id.length<=512)
    &&new Set(value).size===value.length),invalid)
  return JSON.stringify(value)
}

// One local project writer. Staged rows are never visible to readers.
// Each request is synchronous only for one bounded block or a metadata transaction.
export class CloudFitCache {
  private db:DatabaseSync
  private project:string
  constructor(home:string,project:string) {
    this.project=project
    mkdirSync(home,{recursive:true})
    const file=join(home,'cloud-fit.sqlite')
    if(existsSync(file)){
      const stat=lstatSync(file)
      insist(stat.isFile()&&stat.nlink===1,invalid)
    }
    const db=this.db=new DatabaseSync(file)
    try{
      db.exec(`PRAGMA foreign_keys=ON;
        CREATE TABLE IF NOT EXISTS fits(
          seq INTEGER PRIMARY KEY AUTOINCREMENT, token TEXT UNIQUE, project TEXT, model TEXT, input TEXT,
          target TEXT, settings TEXT, points INTEGER, checksum TEXT, ready INTEGER DEFAULT 0
        ) STRICT;
        CREATE TABLE IF NOT EXISTS blocks(
          token TEXT REFERENCES fits(token) ON DELETE CASCADE, n INTEGER, data BLOB, checksum TEXT,
          PRIMARY KEY(token,n)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS currentFit(
          project TEXT, model TEXT, token TEXT NOT NULL REFERENCES fits(token) ON DELETE CASCADE,
          PRIMARY KEY(project,model)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS byModel ON fits(project,model,input);
        DELETE FROM fits WHERE ready=0;`)
    }catch(e){db.close();throw e}
  }
  close(){this.db.close()}

  private transaction(fn:()=>void){
    this.db.exec('BEGIN IMMEDIATE')
    try{fn();this.db.exec('COMMIT')}
    catch(e){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw e}
  }

  private lookup(model:string,input?:string){
    const row=input===undefined?
      this.db.prepare(`SELECT fits.* FROM fits JOIN currentFit USING(project,model,token)
        WHERE project=? AND model=? AND ready=1`).get(this.project,model):
      this.db.prepare('SELECT * FROM fits WHERE project=? AND model=? AND ready=1 AND input=?').get(this.project,model,input)
    if(!row)return null
    const {token,project,target,settings,points,checksum}=row
    insist(hash(JSON.stringify([token,project,model,row.input,target,settings,points]))===checksum,invalid)
    return {token:String(token),input:row.input,target:JSON.parse(String(target)),settings:JSON.parse(String(settings)),points:Number(points)}
  }

  private read(token:string,n:number,points:number) {
    const row=this.db.prepare('SELECT data,checksum FROM blocks WHERE token=? AND n=?').get(token,n)
    insist(row?.data instanceof Uint8Array && row.data.length===4*Math.min(block,points-n*block)
      && row.checksum===hash(token+'/'+n+'/'+hash(row.data)),invalid)
    return row.data
  }

  put(token:string,n:number,bytes:Uint8Array,checksum:string){
    const row=this.db.prepare('SELECT points FROM fits WHERE token=? AND project=? AND ready=0').get(token,this.project)
    insist(row&&Number.isSafeInteger(n)&&n>=0&&bytes.length>0&&bytes.length===4*Math.min(block,Number(row.points)-n*block),invalid)
    insist(hash(bytes)===checksum,invalid)
    for(const x of new Float32Array(Uint8Array.from(bytes).buffer))insist(Number.isFinite(x)&&x>=0,invalid)
    this.db.prepare('INSERT INTO blocks VALUES(?,?,?,?)').run(token,n,bytes,hash(token+'/'+n+'/'+checksum))
  }

  request(data:Record<string,unknown>,cancelled=()=>false){
    const {action}=data
    const model=string(data.model,4096)
    if(action==='last')return this.lookup(model)
    const input=digest(data.input)
    if(action==='get')return this.lookup(model,input)
    if(action==='begin'){
      const token=randomUUID(),points=data.points
      insist(typeof points==='number'&&Number.isSafeInteger(points)&&points>0&&points<=2**40,invalid)
      const target=selection(data.target),settings=metadata(data.settings)
      const checksum=hash(JSON.stringify([token,this.project,model,input,target,settings,points]))
      this.db.prepare('INSERT INTO fits(token,project,model,input,target,settings,points,checksum) VALUES(?,?,?,?,?,?,?,?)')
        .run(token,this.project,model,input,target,settings,points,checksum)
      return {token}
    }
    const token=string(data.token,36)
    const args=[token,this.project,model,input]
    if(action==='cancel'||action==='delete'){
      this.db.prepare('DELETE FROM fits WHERE token=? AND project=? AND model=? AND input=? AND ready=?')
        .run(...args,action==='delete'?1:0)
      return {}
    }
    if(action==='finish')return (async()=>{
      const row=this.db.prepare('SELECT * FROM fits WHERE token=? AND project=? AND model=? AND input=? AND ready=0').get(...args)
      insist(row,invalid)
      const points=Number(row.points)
      insist(row.checksum===hash(JSON.stringify([token,this.project,model,input,row.target,row.settings,points])),invalid)
      for(let i=0;i*block<points;i++){
        this.read(token,i,points)
        await new Promise<void>(resolve=>setImmediate(resolve))
        insist(!cancelled(),'已取消。',409)
      }
      this.transaction(()=>{
        // A cancellation may have removed this generation during verification.
        const published=this.db.prepare(`UPDATE fits SET ready=1,seq=(SELECT MAX(seq)+1 FROM fits)
          WHERE token=? AND checksum=? AND ready=0`).run(token,row.checksum)
        insist(published.changes===1,invalid)
        // Only a successful publication sets the restore target. Deleting its
        // token cascades to this pointer without promoting a historical fit.
        this.db.prepare(`INSERT INTO currentFit(project,model,token) VALUES(?,?,?)
          ON CONFLICT(project,model) DO UPDATE SET token=excluded.token`).run(this.project,model,token)
        this.db.prepare('DELETE FROM fits WHERE project=? AND model=? AND input=? AND ready=1 AND token<>?')
          .run(this.project,model,input,token)
        this.db.prepare(`DELETE FROM fits WHERE seq IN (
          SELECT seq FROM fits WHERE project=? AND model=? AND ready=1 ORDER BY seq DESC LIMIT -1 OFFSET ?
        )`).run(this.project,model,retainedInputs)
      })
      return {token}
    })()
    const fit=this.lookup(model,input)
    insist(fit&&fit.token===token,'贴合度缓存已更新。',409)
    if(action==='read'){
      const n=data.n
      insist(typeof n==='number'&&Number.isSafeInteger(n)&&n>=0&&n*block<fit.points,invalid)
      return this.read(token,n,fit.points)
    }
    insist(action==='settings',invalid)
    const settings=metadata(data.settings)
    const checksum=hash(JSON.stringify([token,this.project,model,input,JSON.stringify(fit.target),settings,fit.points]))
    this.db.prepare('UPDATE fits SET settings=?,checksum=? WHERE token=?').run(settings,checksum,token)
    return {}
  }
}
