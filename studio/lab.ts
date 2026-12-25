import { parseArgs } from 'node:util'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { Store } from './server/store.ts'
import { prepareLab } from './server/slabLab.ts'
import { exploreLab } from './server/labAgent.ts'
import { insist } from './server/policy.ts'
import { writeLabReport } from './server/labReport.ts'
import { codexModel } from './server/codex.ts'

const {values:o}=parseArgs({options:{run:{type:'string'},key:{type:'string'},reference:{type:'string'},'allow-local-metrics':{type:'boolean'},replay:{type:'string'},refine:{type:'string'}}})
insist(o.run&&o.key&&!(o.replay&&o.refine)&&!!o.replay!==!!o['allow-local-metrics'],'请指定 --run 和 --key，并选择 --allow-local-metrics 或 --replay')
const store=new Store()
const controller=new AbortController()
process.once('SIGINT',()=>controller.abort())
const lab=await prepareLab(store,store.run(o.run),o.key,o.reference?store.run(o.reference):undefined,controller.signal)
console.log(lab.root)
try{
  const previous=o.replay??o.refine
  if(previous){
    const old=JSON.parse(readFileSync(join(previous,'lab.json'),'utf8'))
    const source=(dir:string)=>readFileSync(join(dir,'source.json'),'utf8')
    insist(source(previous)===source(lab.root),'回放输入与实验记录不匹配')
    for(const e of old.entries.filter((e:{step:number})=>e.step>0)){
      // A wall-clock timeout is not reproducible. Such a script could not have
      // committed state, so preserve the failed slot without running it again.
      if(e.status==='rejected'&&!e.outline&&/^脚本超时/.test(e.reason)){
        lab.skipTimeout(e.title,e.code)
        continue
      }
      const {entry}=await lab.execute(e.title,e.code,controller.signal)
      console.log(entry.step,entry.status,entry.reason)
      for(const field of ['status','outline','paired','p95','coverage','mean','within'] as const)
        insist(JSON.stringify(entry[field])===JSON.stringify(e[field]),'回放结果不一致，步骤 '+entry.step+' · '+field)
    }
    if(o.replay&&old.selected)lab.select(old.selected,old.conclusion)
  }
  if(!o.replay){
    console.log('使用 '+codexModel+'，发送局部几何与统计反馈。')
    await exploreLab(lab,controller.signal,msg=>console.log(msg))
  }
}finally{
  lab.verify()
  writeLabReport(lab.root,lab.data,lab.points)
}
