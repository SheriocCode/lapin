import { desktop } from '../../../app/studioRecent'
import type { StudioState } from './types'

type Binding={project:string;id:string}
const documents=new Map<string,Binding>()
export function documentPath(name:string){
  if(!desktop||!name||/[\\/:]/.test(name)||!name.endsWith('.lapin'))return
  return [desktop.folder,desktop.name,'Models',name].join('/').replaceAll('\\','/').replace(/\/+/g,'/')
}
export function bindDocument(name:string,target:Binding){
  const path=documentPath(name)
  if(path)documents.set(path,target)
}
export function indexDocuments(state:StudioState){
  if(!desktop||!state.engineering)return
  documents.clear()
  for(const p of state.projects)for(const d of p.direct??[]){
    if(d.modelFile&&d.status==='ready'&&state.engineering.models.includes(d.modelFile))
      bindDocument(d.modelFile,{project:p.id,id:d.id})
  }
}
export function documentBinding(path:string){return documents.get(path)}
