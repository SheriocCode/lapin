import { readFileSync } from 'node:fs'
import { basename, isAbsolute } from 'node:path'
import { Problem, record } from './policy.ts'

const startupModel = process.env.STUDIO_CODEX_MODEL
const models = ['gpt-6.3-astra','gpt-5.5','gpt-5.4','gpt-5.4-mini','gpt-5']
export const publicModel = (model:string) => models.includes(model) ? model : 'unknown'
export const codexModel=startupModel||models[0]
export const codexModelSource=startupModel?'override':'default'
export const codexEffort='high'

// The desktop binds this path before spawning the local service. One immutable
// snapshot per turn, even if another window changes preferences during a task.
export function astraSettings() {
  const file=process.env.LAPIN_STUDIO_ASTRA_FILE
  const fallback={binary:process.env.STUDIO_CODEX_BIN||'',model:codexModel,
    source:codexModelSource,effort:codexEffort} as const
  if(!file)return fallback
  try {
    const data:unknown=JSON.parse(readFileSync(file,'utf8'))
    if(!record(data)||typeof data.automatic!=='boolean'||
      Object.keys(data).some(key=>!['binary','automatic','model','effort'].includes(key))||
      (data.binary!=null&&(data.automatic||typeof data.binary!=='string'||!isAbsolute(data.binary)||basename(data.binary).toLowerCase()!=='codex.exe'))||
      (data.model!=null&&(typeof data.model!=='string'||!models.includes(data.model)))||
      (data.effort!=null&&(typeof data.effort!=='string'||!['low','medium','high','xhigh'].includes(data.effort))))throw Error()
    return {binary:data.automatic?'':data.binary??fallback.binary,model:data.model??fallback.model,
      source:data.model?'settings' as const:fallback.source,effort:data.effort??fallback.effort}
  }catch(e){
    if((e as NodeJS.ErrnoException).code==='ENOENT')return fallback
    throw new Problem('无法读取 Astra 设置，请在首页恢复默认设置。',503)
  }
}
