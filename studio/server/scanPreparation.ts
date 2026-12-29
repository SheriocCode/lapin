import { createReadStream, createWriteStream, lstatSync, realpathSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rename, rm, statfs, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { Project } from '../../ui/src/modules/scan/production/types.ts'
import { sha256 } from './directWorkspace.ts'
import { insist, Problem, record } from './policy.ts'
import type { Store } from './store.ts'

// A local check has no model capability. Its only consumer is a server-side
// reader. Never accept a directory, a command, or extra files from the browser.
function resolveSelection(store:Store,p:Project,data:Record<string,unknown>,scope:'local-check'|'local-draft') {
  insist(data.project===p.id&&data.scope===scope&&
    Object.keys(data).every(k=>['project','inputSet','scope','selection'].includes(k)),'请确认本次仅在本机核验。',403)
  const set=store.data.inputSets?.[p.id]?.find(s=>s.id===data.inputSet)
  insist(set&&set.scope==='local','此工程没有这份清单。',404)
  const selection=data.selection
  insist(Array.isArray(selection)&&selection.length>0&&selection.length===set.items.length,
    '核验范围与清单不一致，请重新选择。',403)
  const seen=new Set<string>()
  return set.items.map((item,index)=>{
    const row=selection[index]
    const number=index+1
    insist(record(row)&&row.id===item.id&&row.digest===item.digest&&row.revision===item.revision&&
      !seen.has(item.id)&&/^[a-f0-9]{64}$/.test(item.digest),'第 '+number+' 份资料未获本次核验许可。',403)
    seen.add(item.id)
    const source=store.scanSource(p,item.id)
    const suffix=extname(item.file).toLowerCase()
    insist(/^\.(laz|las|ply|pts|xyz|e57)$/.test(suffix),'清单中有不支持的文件类型。')
    const path=store.source(source)
    const changed='第 '+number+' 份资料已变化或不可用，请核对清单。'
    const stamp=()=>{
      const info=lstatSync(path,{bigint:true})
      insist(info.isFile()&&info.size===BigInt(item.bytes),changed,409)
      return [info.dev,info.ino,info.mtimeNs,info.ctimeNs].join('/')
    }
    const before=stamp()
    const check=()=>{
      const expected=store.expectedHash(p,source)
      insist(store.data.inputSets?.[p.id]?.includes(set)&&store.scanSource(p,item.id)===source&&
        source.available&&source.scan&&!source.error&&!store.indexing.has(item.id)&&
        (source.revision??0)===item.revision&&source.file===item.file&&source.scan.points===item.points&&
        item.role===(source===p?'primary':'reference')&&(!expected||expected===item.digest)&&
        store.source(source)===path&&stamp()===before,changed,409)
    }
    check()
    const alias='scan_'+String(number).padStart(3,'0')+suffix
    return {path,check,digest:item.digest,entry:{file:'scans/'+alias,role:item.role,bytes:item.bytes,points:item.points!}}
  })
}

export async function withLocalInputs<T>(store:Store,p:Project,data:Record<string,unknown>,signal:AbortSignal,
  consume:(work:string,signal:AbortSignal)=>Promise<T>,scope:'local-check'|'local-draft'='local-check') {
  let base:string|undefined
  let root:string|undefined
  try {
    signal.throwIfAborted()
    root=realpathSync.native(store.runtimeDir)
    const choices=resolveSelection(store,p,data,scope)
    const space=await statfs(root,{bigint:true})
    const bytes=choices.reduce((n,c)=>n+BigInt(c.entry.bytes),0n)
    insist(space.bavail*space.bsize>bytes,'工作区磁盘空间不足，无法创建本机核验副本。',409)
    base=await mkdtemp(join(root,'input-check-'))
    const work=join(base,'work'), pending=join(base,'pending')
    await mkdir(work)
    await mkdir(join(pending,'scans'),{recursive:true})
    const manifest=JSON.stringify({version:1,scans:choices.map(c=>c.entry)})
    for(const [index,c] of choices.entries()){
      signal.throwIfAborted()
      c.check()
      const copy=join(pending,c.entry.file)
      await pipeline(createReadStream(c.path),createWriteStream(copy,{flags:'wx',mode:0o600}),{signal})
      insist(await sha256(copy,signal)===c.digest,'第 '+(index+1)+' 份资料内容与清单不一致。',409)
    }
    await writeFile(join(pending,'manifest.json'),manifest,{flag:'wx',signal})
    await rename(pending,join(base,'input'))
    const validate=()=>{
      signal.throwIfAborted()
      for(const choice of choices)choice.check()
    }
    validate()
    const result=await consume(work,signal)
    validate()
    return result
  } catch(e){
    if(signal.aborted)throw new Problem('本机核验已取消。',409)
    if(e instanceof Problem)throw e
    throw new Problem('本机核验失败，请检查源文件与工作区空间后重试。',409)
  } finally {
    if(base){
      try {
        // Only remove the unique directory created by this invocation.
        if(dirname(base)!==root||!/^input-check-[a-zA-Z0-9]{6}$/.test(basename(base))||
          realpathSync.native(base)!==base)throw Error()
        await rm(base,{recursive:true,maxRetries:4})
      } catch {throw new Problem('临时核验副本未清理，请检查本机工作区。',500)}
    }
  }
}

// Read through the same relative paths available to a local modelling script.
// This is a byte-level rehearsal, with no script or provider supplied by a client.
export async function checkInputs(store:Store,p:Project,data:Record<string,unknown>,signal:AbortSignal) {
  return withLocalInputs(store,p,data,signal,async(work,stop)=>{
    const input=join(work,'..','input')
    const manifest=JSON.parse(await readFile(join(input,'manifest.json'),{encoding:'utf8',signal:stop}))
    const set=store.data.inputSets![p.id].find(s=>s.id===data.inputSet)!
    insist(manifest.version===1&&manifest.scans.length===set.items.length,'无法读取完整清单。',409)
    let bytes=0,points=0
    for(const [i,item] of set.items.entries()){
      stop.throwIfAborted()
      const scan=manifest.scans[i]
      const expected='scans/scan_'+String(i+1).padStart(3,'0')+extname(item.file).toLowerCase()
      insist(scan.file===expected&&scan.role===item.role&&scan.points===item.points&&scan.bytes===item.bytes&&
        await sha256(join(input,expected),stop)===item.digest,'第 '+(i+1)+' 份资料回读失败。',409)
      bytes+=scan.bytes
      points+=scan.points
    }
    return {files:set.items.length,bytes,points}
  })
}
