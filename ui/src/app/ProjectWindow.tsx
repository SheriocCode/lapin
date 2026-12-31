import { invoke } from '@tauri-apps/api/core'
import { bindStudio } from '../engine/studio'
import { bindDesktop, type Library, remember, setLibrary } from './studioRecent'

// The directory is available on every visit to Start. The engine binding
// belongs to the window and survives navigation back to Start.
export async function prepareStudio() {
  const library=await invoke<Library>('studio_library')
  const {request}=library
  if(request && !library.opened){
    try{
      library.base=await invoke<string>('studio_open',{name:request.name,create:request.create,expectedFolder:request.folder??library.folder})
      library.opened=request.name
      if(request.create)library.names.push(request.name)
    }catch(e){
      library.error=String(e)
    }
  }
  setLibrary(library)
  if (!library.base || !library.opened) {
    await invoke('studio_open',{name:null,create:false})
    return
  }
  const intent=sessionStorage.getItem('studio.opening')
  sessionStorage.removeItem('studio.opening')
  if(request?.create && request.template)sessionStorage.setItem('studio.newTemplate',request.template)
  const fresh=!!request || intent===library.opened
  const openedFolder=library.openedFolder??library.folder
  if(fresh)remember(openedFolder,library.opened,{time:Date.now()})
  bindDesktop(openedFolder,library.opened,fresh)
  bindStudio(library.base)
  if (!location.search)history.replaceState(null,'','/?view=task')
}
