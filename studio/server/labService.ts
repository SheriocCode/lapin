import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join,basename } from 'node:path'
import { prepareLab } from './slabLab.ts'
import { exploreLab } from './labAgent.ts'
import { writeLabReport } from './labReport.ts'
import { digestFile,type Store } from './store.ts'
import { insist } from './policy.ts'

const read=(p:string)=>JSON.parse(readFileSync(p,'utf8'))
const validId=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const experiments=(s:Store)=>join(s.dir,'experiments')
export function labFile(store:Store,id:string,file:string){
  insist(validId.test(id)&&['review.html','candidate.lapin','candidate.ifc'].includes(file),'实验文件不存在',404)
  const root=join(experiments(store),id)
  const path=join(root,file)
  insist(existsSync(path)&&existsSync(join(root,'lab.json')),'实验尚未完成',404)
  if(file!=='review.html'){
    const {selected}=read(join(root,'lab.json'))
    insist(Number.isSafeInteger(selected)&&selected>0,'实验没有保留候选',404)
    const folder=join(root,'trial-'+selected)
    const trial=read(join(folder,'outline.json'))
    const expected=file==='candidate.lapin'?trial.hash:digestFile(join(folder,'draft.ifc'))
    insist(trial.status==='ready'&&digestFile(path)===expected,'候选文件已改变',409)
  }
  return path
}
export function listLabs(store:Store,runId:string,key:string){
  const run=store.run(runId),dir=experiments(store)
  if(!existsSync(dir))return []
  return readdirSync(dir).filter(id=>validId.test(id)).flatMap(id=>{
    try{
      const root=join(dir,id),source=read(join(root,'source.json'))
      if(source.key!==key||(source.run!==run.id&&source.reference!==run.id))return []
      const file=join(root,'review.html')
      if(!existsSync(file))return []
      const {selected,entries}=read(join(root,'lab.json'))
      return [{id,selected,steps:entries.filter((e:{step:number})=>e.step>0).length,time:statSync(file).mtimeMs,
        reference:source.reference===run.id}]
    }catch{return []}
  }).sort((a,b)=>b.time-a.time).slice(0,8)
}

const active=new Set<string>()
export async function runLab(store:Store,req:Record<string,unknown>,signal:AbortSignal,emit:(e:object)=>void){
  insist(req.allowLocalMetrics===true&&typeof req.run==='string'&&typeof req.key==='string','请确认本轮允许发送局部几何和统计。')
  const run=store.run(req.run),id=run.id
  insist(run.draftHash&&req.hash===run.draftHash&&run.status==='review'&&!run.manual,'请返回可试验的待审原稿。')
  insist(!active.has(id),'当前任务已有脚本实验。',409)
  active.add(id)
  try{
    const lab=await prepareLab(store,run,req.key,undefined,signal)
    const token=basename(lab.root)
    emit({experiment:token})
    try{
      await exploreLab(lab,signal,(_,event)=>{if(event)emit(event)})
    }finally{
      lab.verify()
      writeLabReport(lab.root,lab.data,lab.points)
    }
    emit({done:true})
  }finally{active.delete(id)}
}
