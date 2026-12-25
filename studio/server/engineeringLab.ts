import { randomUUID } from 'node:crypto'
import { copyFileSync,mkdirSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { prepareEngineering } from './engineeringModel.ts'
import type { LabEntry,LabLanguage,LabReport } from './labReport.ts'
import { digestFile,writeJson,type Store } from './store.ts'
import { insist,record } from './policy.ts'
import { executeCode } from './labCode.ts'
import { statistics } from './slabLab.ts'
import type { Run } from '../../ui/src/modules/scan/production/types.ts'

export async function engineeringLab(store:Store,run:Run,key:string,signal:AbortSignal,instruction:string){
  const {input,points,trial,verify}=await prepareEngineering(store,run,key,signal)
  const root=join(store.dir,'experiments',randomUUID())
  mkdirSync(root,{recursive:true})
  const dir=store.runDir(run)
  writeJson(join(root,'source.json'),{run:run.id,key,hash:run.draftHash,
    sampleHash:digestFile(join(dir,'region.bin')),meshHash:digestFile(join(dir,'mesh.json'))})
  const data:LabReport={key,kind:input.kind,box:input.box,instruction,top:0,thickness:0,assumed:false,tolerance:input.tolerance,
    entries:[{step:0,title:'原稿',reason:'',status:'baseline',...input.baseline}]}
  const save=()=>writeJson(join(root,'lab.json'),data)
  save()
  let state:unknown=null
  async function execute(title:string,code:string,abort:AbortSignal,language:LabLanguage='javascript'){
    const step=data.entries.length
    const entry:LabEntry={step,title,code,language,status:'analysis',reason:'只读计算'}
    writeFileSync(join(root,'step-'+step+{javascript:'.js',python:'.py',csharp:'.cs'}[language]),code,{flag:'wx'})
    const trials=data.entries.filter(e=>e.actions).map(({step,actions,status})=>({step,actions,status}))
    data.entries.push(entry)
    save()
    let stats
    try{
      const result=await executeCode(language,code,{...input,trials,state},points,abort)
      insist(record(result)&&!('outline' in result)&&!('replacement' in result),'请返回 stats 或 actions。')
      stats=statistics(result.stats??{})
      writeJson(join(root,'stats-'+step+'.json'),stats)
      if(result.state!==undefined)state=result.state
      if(result.actions!==undefined){
        const measured=await trial(join(root,'trial-'+step),result.actions,abort)
        Object.assign(entry,measured)
        if(measured.paired)entry.actions=result.actions
      }
    }catch(e){
      entry.status='rejected'
      entry.reason=abort.aborted?'试验已取消':(e as Error).message.slice(0,240)
    }
    save()
    abort.throwIfAborted()
    return {entry,stats}
  }
  function select(step:number,conclusion:string){
    const entry=data.entries.find(e=>e.step===step)
    insist(entry?.status==='ready'&&entry.hash&&!data.selected,'请选择已通过原生复测的候选。')
    verify()
    const folder=join(root,'trial-'+step)
    insist(digestFile(join(folder,'draft.lapin'))===entry.hash,'试算副本已变化。')
    for(const ext of ['lapin','ifc'])copyFileSync(join(folder,'draft.'+ext),join(root,'candidate.'+ext))
    data.selected=step
    data.conclusion=conclusion
    save()
  }
  return {root,input,points,verify,execute,select,data,save,conflicts:(_e:LabEntry)=>[]}
}
export type EngineeringLab=Awaited<ReturnType<typeof engineeringLab>>
