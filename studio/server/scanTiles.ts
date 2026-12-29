import { createHash } from 'node:crypto'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join,resolve } from 'node:path'
import type { ServerResponse } from 'node:http'
import type { Store } from './store.ts'
import { cloudCache } from './native.ts'
import { insist,Problem } from './policy.ts'

// Match PointCloudLinks.KeyOfPath, including .NET ticks (100 ns from year 1).
export function indexKey(file:string) {
  if(process.platform==='win32'&&file.includes('~'))file=realpathSync.native(file)
  const stat=statSync(file,{bigint:true})
  const ticks=stat.mtimeNs/100n+621355968000000000n
  return createHash('sha256').update([resolve(file),stat.size,ticks].join('|')).digest('hex').slice(0,24)
}

type Entry={offset:number;count:number}
export function readIndex(key:string,length:number,points:number,cacheDir=cloudCache) {
  const root=realpathSync.native(cacheDir), dir=join(root,key)
  const meta=join(dir,'meta.json'), file=join(dir,'points.bin')
  insist([meta,file].every(path=>realpathSync.native(path)===path),'索引路径无效',409)
  const bytes=statSync(file).size
  const m=JSON.parse(readFileSync(meta,'utf8'))
  const triple=(a:number[])=>Array.isArray(a)&&a.length===3&&a.every(Number.isFinite)
  insist(m.version===1&&m.sourceKey===key&&m.sourceLength===length&&m.points===points&&
    triple(m.min)&&triple(m.step)&&Number.isFinite(m.size)&&m.size>0,'索引与点云不匹配',409)
  const entries=new Map<string,Entry>()
  const nodes=m.nodes.map(([name,offset,count]:[string,number,number])=>{
    insist(/^r[0-7]{0,64}$/.test(name)&&!entries.has(name)&&Number.isSafeInteger(offset)&&offset>=0&&
      Number.isSafeInteger(count)&&count>=0&&offset+count*18<=bytes,'分块索引损坏',409)
    entries.set(name,{offset,count})
    return [name,count]
  })
  insist(entries.has('r')&&[...entries.keys()].every(name=>name==='r'||entries.has(name.slice(0,-1)))&&
    [...entries.values()].reduce((total,e)=>total+e.count,0)===points,'点云分块层级或点数不完整',409)
  return {file,entries,public:{nodes,min:m.min,size:m.size,step:m.step,intensityRange:[m.intensityMin,m.intensityMax]}}
}
export function hasTileIndex(file:string,bytes:number,points:number) {
  try { readIndex(indexKey(file),bytes,points); return true }
  catch { return false }
}

const cache=new Map<string,ReturnType<typeof readIndex>>()

// The client may only request named nodes of a currently attached source.
// Offsets and lengths always come from the validated local PointStore.
export async function serveScanTiles(store:Store,res:ServerResponse,project:string,source:string,names:string|null) {
  const p=store.viewProject(project), s=store.displaySource(p,source)
  insist(s.available&&s.scan,'点云未就绪',409)
  try {
    const key=indexKey(store.source(s))
    // Reload metadata on each newly opened view and after a same-source rebuild.
    const index=(names===null?undefined:cache.get(key))??readIndex(key,s.bytes,s.scan.points)
    cache.delete(key)
    cache.set(key,index)
    if(cache.size>32) cache.delete(cache.keys().next().value!)
    if(names===null) {
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'})
      return res.end(JSON.stringify(index.public))
    }
    const batch=names.split(',')
    insist(batch.length<=12&&new Set(batch).size===batch.length,'分块请求无效')
    const ranges=batch.map(name=>{
      const entry=index.entries.get(name)
      insist(entry,'未知分块',404)
      return entry
    })
    const size=ranges.reduce((n,item)=>n+item.count*18,0)
    insist(size<=40*1024*1024,'分块请求过大',413)
    const input=await open(index.file,'r')
    const out=Buffer.alloc(size)
    try {
      let at=0
      for(const {offset,count} of ranges) {
        if(res.destroyed)return
        const length=count*18
        const {bytesRead}=await input.read(out,at,length,offset)
        insist(bytesRead===length,'分块读取不完整',409)
        at+=length
      }
    } finally {await input.close()}
    insist(store.displaySource(p,source)===s&&s.available&&indexKey(store.source(s))===key,'点云资料已变化',409)
    res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':size,'Cache-Control':'no-store'})
    res.end(out)
  } catch(e) {
    throw e instanceof Problem?e:new Problem('本机分块索引不可用，请重新索引。',409)
  }
}
