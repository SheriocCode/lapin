import { describe, expect, it, vi } from 'vitest'
import { Scene } from 'three'
import type { Project, DirectDraft } from './types'
import { baseline, comparisonLooks, options, originals, type Diff } from './revisionView'

vi.mock('@lapin/app/store',()=>({useUi:vi.fn()}))
vi.mock('@lapin/engine/session',()=>({useSession:vi.fn()}))
vi.mock('../agentState',()=>({showAstra:vi.fn()}))

const a:DirectDraft={id:'a',hash:'first',sourceHash:'scan',started:1,status:'ready',commands:0,goal:'原稿'}
const b:DirectDraft={...a,id:'b',hash:'second',started:2,revision:{id:'a',hash:'first',view:'3d',selection:[]}}
const project:Project={id:'p',name:'project',file:'source',available:true,bytes:1,versions:[],direct:[
  {...a,id:'unrelated',sourceHash:'other'},{...a,id:'failed',status:'failed'},b,a]}
const part=(id:string)=>({id,name:id,type:'IfcWall'})
const diff:Diff={added:[part('a')],changed:[part('b')],removed:[part('c')],relations:{added:0,removed:0,changed:0}}

describe('review in the native viewport',()=>{
  it('chooses a verified predecessor, retaining a distinct baseline after a manual save',()=>{
    expect(options(project,b)).toMatchObject({suggested:'a',drafts:[a]})
    expect(options(project,a)).toMatchObject({suggested:'b',drafts:[b]})
    expect(options(project,{...b,revision:{...b.revision!,hash:'manual'}}).suggested).toBe(baseline)
  })
  it('never shows a new object in the old geometry or hides unchanged parts after exit',()=>{
    const ids=['a','b','unchanged']
    expect(comparisonLooks(diff,ids,'before',false)).toEqual({a:{hidden:true},b:{hidden:true}})
    const marked=comparisonLooks(diff,ids,'delta',true)
    expect(marked.unchanged.hidden).toBe(true)
    expect(marked.a.color).not.toEqual(marked.b.color)
    expect(comparisonLooks(diff,ids,'after',false)).toEqual({})
  })
  it('projects a different target onto the open model and isolates only changes in the chosen pair',()=>{
    const mesh=(id:string)=>({id,positions:[0,0,0,0,1,0,1,0,0],indices:[0,1,2]})
    const projection={...diff,replacement:{hidden:['b','unrelated'],meshes:[mesh('a'),mesh('b'),mesh('same')]}}
    const nodes=['b','same','unrelated']
    expect(comparisonLooks(projection,nodes,'after',false)).toEqual({b:{hidden:true},unrelated:{hidden:true}})
    expect(comparisonLooks(projection,nodes,'delta',true).b).toEqual({hidden:true})
    const scene=new Scene()
    const layer=originals(scene,[mesh('c')],projection)
    const visible=()=>scene.children[0].children.filter((_,i)=>i%2===0).map(m=>m.visible)
    layer.display('before')
    expect(visible()).toEqual([true,false,false,true])
    layer.display('delta',true)
    expect(visible()).toEqual([true,true,true,false])
    layer.display('after')
    expect(visible()).toEqual([false,true,true,true])
    layer.dispose()
    expect(scene.children).toHaveLength(0)
  })
  it('switches the old geometry without rebuilding it, intercepting picks or leaving layers behind',()=>{
    const scene=new Scene()
    const layer=originals(scene,[{id:'c',positions:[0,0,0,0,1,0,1,0,0],indices:[0,1,2]}])
    const [group]=scene.children
    expect(group.children).toHaveLength(2)
    expect(group.children[0].raycast(null!,[])).toBeUndefined()
    layer.display('after')
    expect(group.visible).toBe(false)
    layer.display('before')
    expect(group.visible).toBe(true)
    expect(scene.children[0]).toBe(group)
    layer.dispose()
    expect(scene.children).toHaveLength(0)
  })
})
