import type { Project, StudioState } from '../modules/scan/production/types'

export type OpenRequest = {name:string; create:boolean; template?:string; folder?:string}
export type Library = {request?:OpenRequest|null; error?:string; folder:string; folderLocked?:boolean; names:string[]; base:string|null; opened:string|null; openedFolder?:string; edition:string}
export function activeInLibrary(library:Library){
  return (library.openedFolder??library.folder)===library.folder ? library.opened : null
}
export let homeLibrary:Library|undefined
export function setLibrary(value:Library){homeLibrary=value}

export type Target = {kind:'model';file:string} | {kind:'survey';group:string;draft?:string}
interface Recent {time?:number; pinned?:boolean; id?:string; target?:Target; label?:string}
type Desktop = {folder:string; name:string; fresh:boolean}
export let desktop:Desktop|undefined
export function bindDesktop(folder:string,name:string,fresh:boolean) {
  desktop={folder,name,fresh}
}

export function hasWorkspace(doc?:{path?:string|null;canUndo?:boolean;dirty?:boolean}|null,entered=false){
  return Boolean(entered || desktop || doc?.path || doc?.canUndo || doc?.dirty)
}

// Per-machine navigation hints, never a file-open capability. Deliberately outside
// the lapin.* synchronized preferences. Validate every target against live state.
function key(folder:string,name:string){return 'studio.recent.'+JSON.stringify([folder,name])}
export function recent(folder:string,name:string):Recent {
  try {
    const value=JSON.parse(localStorage.getItem(key(folder,name))||'{}')
    if(!value||typeof value!=='object')return {}
    const {time,pinned,label,id,target}=value
    const result:Recent={pinned:pinned===true}
    if(Number.isFinite(time))result.time=time
    if(typeof id==='string'&&(
      (target?.kind==='model'&&typeof target.file==='string')||
      (target?.kind==='survey'&&typeof target.group==='string'&&
        (target.draft===undefined||typeof target.draft==='string'))
    )){
      result.id=id
      result.target=target
      if(typeof label==='string')result.label=label
    }
    return result
  }catch{return {}}
}
export function remember(folder:string,name:string,entry:Recent){
  try{localStorage.setItem(key(folder,name),JSON.stringify({...recent(folder,name),...entry}))}
  catch{/* Local UI preferences are optional. */}
}

// Ready copies are newest first. A failed attempt or a returned delivery
// must not replace the working model when entering from the cloud.
export function workingModel(project?:Project){
  return project?.direct?.find(d=>d.status==='ready'&&d.review?.decision!=='rejected')
}

export function resumeTarget(state:StudioState,entry:Recent):Target|undefined {
  const project=state.engineering
  if(!project)return
  const target=entry.id===project.id&&entry.target
  if(target){
    if(target.kind==='model'&&project.models.includes(target.file))return target
    if(target.kind==='survey'){
      const group=state.projects.find(p=>p.id===target.group)
      if(group&&(!target.draft||group.direct?.some(d=>d.id===target.draft&&d.status==='ready')))return target
    }
    // A removed file must not silently switch the user to a different model.
    return
  }
  if(project.models.length===1&&!state.projects.length)return {kind:'model',file:project.models[0]}
  const first=state.projects.find(p=>p.available)??state.projects[0]
  if(!first)return
  return {kind:'survey',group:first.id,draft:workingModel(first)?.id}
}

export function managedModel(path:string|null|undefined,files:string[]){
  if(!desktop||!path)return
  const root=[desktop.folder,desktop.name,'Models'].join('/').replaceAll('\\','/').replace(/\/+/g,'/')
  return files.find(file=>path.replaceAll('\\','/')===root+'/'+file)
}

// Project-managed documents are reopened through the directory so its lock,
// model and review context stay together. Other native recents stay available.
export function managedDocument(path:string) {
  if(!homeLibrary&&!desktop)return false
  const file=path.replaceAll('\\','/').toLowerCase()
  if(file.includes('/.lapin/projects/'))return true
  if(desktop && file.startsWith([desktop.folder,desktop.name,'Models',''].join('/').replaceAll('\\','/').replace(/\/+/g,'/').toLowerCase()))return true
  const root=homeLibrary?.folder??desktop?.folder
  if(!root)return false
  const prefix=root.replaceAll('\\','/').replace(/\/+$/,'').toLowerCase()+'/'
  if(!file.startsWith(prefix))return false
  const [name,section]=file.slice(prefix.length).split('/')
  return section==='models'&&(homeLibrary?.names??[desktop?.name]).some(n=>n?.toLowerCase()===name)
}
