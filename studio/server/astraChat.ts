import {copyFileSync,mkdirSync,constants} from 'node:fs'
import {join} from 'node:path'
import {lstatSync,realpathSync,readdirSync} from 'node:fs'
import {runCodex} from './codex.ts'
import {insist,string} from './policy.ts'
import type {Store} from './store.ts'
import type {Project} from '../../ui/src/modules/scan/production/types.ts'

// A conversation turn cannot start a job, grant file access or change a model.
// Each request includes only the approved text and the preceding chat turns.
export async function chat(store:Store,p:Project,data:Record<string,unknown>,signal:AbortSignal,run=runCodex){
  insist(data.confirm===true,'请先确认对话发送范围。',403)
  const prompt=string(data.text,2000,'消息')
  const previous=p.dialogue
  const context=(previous??[]).slice(-3).map(({question,answer})=>[question,answer.slice(0,3000)])
  const result=await run({key:'astra/'+p.id,ephemeral:true,signal,tools:[],
    instructions:'你是 Lapin 工程助手 Astra。只讨论提供的对话文字。没有文件访问、模型查看或编辑能力，不得声称已执行操作。若要建模，提醒用户引用点云。若要修改已有模型，请用户先打开工程工作模型。',
    prompt:JSON.stringify({context,question:prompt}),call:async()=>{throw Error('对话不调用工具。')}})
  signal.throwIfAborted()
  insist(store.project(p.id)===p&&p.dialogue===previous,'对话已变化，请重试。',409)
  const answer=string(result.answer,48000,'Astra 回复')
  p.dialogue=[...previous??[],{question:prompt,answer,time:Date.now()}]
  try{store.persist()}catch(error){p.dialogue=previous;throw error}
}

// Enumerate the local run directory only. Never follow junctions, symlinks or
// hard links. Only server-enumerated names can be downloaded.
function* regularFiles(root:string,prefix=''):Generator<{name:string;file:string;bytes:number}>{
  const dir=join(root,prefix)
  if(!lstatSync(dir,{throwIfNoEntry:false})?.isDirectory()||realpathSync.native(dir)!==dir)return
  for(const entry of readdirSync(dir)){
    const file=join(dir,entry)
    const stat=lstatSync(file,{throwIfNoEntry:false})
    if(!stat||stat.isSymbolicLink()||realpathSync.native(file)!==file)continue
    const name=prefix?prefix+'/'+entry:entry
    if(stat.isDirectory())yield* regularFiles(root,name)
    else if(stat.isFile()&&stat.nlink===1)yield {name,file,bytes:stat.size}
  }
}

export function keepWork(work:string,dest:string){
  const dir=join(dest,'artifacts')
  mkdirSync(dir)
  if(lstatSync(work).isSymbolicLink())throw Error('工作目录已变化')
  for(const {file,name} of regularFiles(realpathSync.native(work))){
    if(name==='draft.lapin'||name==='base.lapin')continue
    const target=join(dir,name)
    mkdirSync(join(target,'..'),{recursive:true})
    copyFileSync(file,target,constants.COPYFILE_EXCL)
  }
}

export function outputs(store:Store,p:Project){
  const files=[]
  for(const d of p.direct??[]){
    if(!d.ended||d.checkpoint||!/^[a-zA-Z0-9_-]{1,96}$/.test(d.id))continue
    const dir=join(realpathSync.native(store.dir),'projects',p.id,'direct',d.id)
    if(!lstatSync(dir,{throwIfNoEntry:false})?.isDirectory()||realpathSync.native(dir)!==dir)continue
    for(const row of regularFiles(join(dir,'artifacts')))files.push({...row,id:d.id})
  }
  return files
}
