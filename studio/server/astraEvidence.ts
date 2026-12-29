import { createHash } from 'node:crypto'
import { closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync, type BigIntStats } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { filesIn } from './projectFiles.ts'
import { insist,Problem } from './policy.ts'
import type { Evidence } from '../../ui/src/modules/scan/production/types.ts'

export function displayText(input:string,limit=4096){
  const value=stripVTControlCharacters(input.slice(0,limit+512)).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g,'')
  const filtered=value.split('\n').map(line=>{
    if(/(?:password|passwd|authorization|api.?key|secret|token|cookie|credential|private key|bearer\s+|sk-[\w-]{8}|https?:\/\/\S+[:@?]|[a-z0-9+/=_-]{100,})/i.test(line))return '[已隐藏敏感内容]'
    if(/^\s*(?:[-+]?\d+(?:\.\d+)?[,\s]+){2}[-+]?\d+(?:\.\d+)?(?:[,\s]|$)/.test(line))return '[已隐藏点记录]'
    return line.replace(/(?:[a-z]:[\\/]|\\\\|(?<![\w.])\/(?=[\w.-]+\/))[^"'\n]*/gi,'[本机路径]')
  }).join('\n')
  return filtered.slice(0,limit)+(filtered.length>limit||input.length>limit?'\n… 已截取':'')
}

function allowed(name:string){
  return name.length<=512&&(/^Workspace\//.test(name)||/^Sources\/.+\.(png|jpe?g|webp)$/i.test(name))&&
    !/[\\:\x00-\x1f]/.test(name)&&name.split('/').every(p=>p&&!p.startsWith('.')&&!/[. ]$/.test(p)&&
      !/^(?:__pycache__|node_modules|credentials?|secrets?|id_rsa|private_key)(?:\.|$)/i.test(p))
}
function stamp(s:BigIntStats){
  return createHash('sha256').update([s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join('/')).digest('hex').slice(0,32)
}
function metadata(root:string,name:string){
  if(!allowed(name))return
  const file=join(root,name)
  const stat=lstatSync(file,{bigint:true,throwIfNoEntry:false})
  if(!stat?.isFile()||stat.nlink!==1n||realpathSync.native(file)!==file)return
  return {file,stamp:stamp(stat)}
}
function evidence(name:string,stamp:string,action:Evidence['action']):Evidence{
  const format=/\.(png|jpe?g|webp)$/i.test(name)?'image':
    /\.(py|js|mjs|ts|ps1|sh|cs|json|txt|md|csv|log|yaml|yml|toml)$/i.test(name)?'text':'file'
  return {name,stamp,format,action}
}

// Never trust the client, assistant, or a persisted path as authority to read a file.
export function preview(root:string,name:unknown,version:unknown){
  insist(typeof name==='string'&&typeof version==='string'&&allowed(name),'文件不可预览。',400)
  const {format}=evidence(name,version,'viewed')
  insist(format!=='file','请在工程目录中查看此文件。',400)
  try{
    const current=metadata(root,name)
    insist(current,'文件已移除或不可用。',404)
    insist(current.stamp===version,'文件已更新，无法预览当时的内容。',409)
    const fd=openSync(current.file,'r')
    try{
      const stat=fstatSync(fd,{bigint:true})
      insist(stamp(stat)===version&&stat.isFile()&&stat.nlink===1n,'文件已变化。',409)
      const size=Number(stat.size)
      insist(format==='text'||size<=16*1024*1024,'图片超过 16 MB，请在文件夹中查看。',413)
      const bytes=Buffer.alloc(format==='image'?size:Math.min(size,65536))
      const n=readSync(fd,bytes)
      insist(n===bytes.length&&stamp(fstatSync(fd,{bigint:true}))===version,'文件已变化。',409)
      if(format==='text'){
        insist(!bytes.includes(0),'无法预览二进制文件。')
        return {mime:'text/plain; charset=utf-8',body:Buffer.from(displayText(bytes.toString(),65536)+(size>n?'\n… 已截取':''))}
      }
      const mime=bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a'?'image/png':
        bytes.subarray(0,3).toString('hex')==='ffd8ff'?'image/jpeg':
        bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP'?'image/webp':''
      insist(mime,'无法识别图片。')
      return {mime,body:bytes}
    }finally{closeSync(fd)}
  }catch(e){
    if(e instanceof Problem)throw e
    throw new Problem('文件已移除或不可用。',404)
  }
}

// Includes outputs created directly by Python, which need not emit fileChange.
export function observeFiles(root:string,publish:(file:Evidence)=>void){
  let previous:Map<string,string>|undefined
  function scan(){
    const current=new Map<string,string>()
    try{
      // filesIn already checks every real path. No contents are opened here.
      for(const {name,file} of filesIn(root,'Workspace')){
        if(!allowed(name))continue
        const stat=lstatSync(file,{bigint:true,throwIfNoEntry:false})
        if(stat?.isFile()&&stat.nlink===1n)current.set(name,stamp(stat))
      }
    }catch{return} // A rename during enumeration is retried on the next scan.
    if(previous){
      for(const [name,key] of current)if(previous.get(name)!==key)
        publish(evidence(name,key,previous.has(name)?'modified':'created'))
      for(const [name,key] of previous)if(!current.has(name))publish(evidence(name,key,'deleted'))
    }
    previous=current
  }
  scan()
  function viewed(path:string){
    try{
      const name=relative(root,resolve(root,'Workspace',path)).split(sep).join('/')
      const meta=metadata(root,name)
      if(meta)publish(evidence(name,meta.stamp,'viewed'))
    }catch{/* Unavailable or outside the project. */}
  }
  return {scan,viewed}
}
