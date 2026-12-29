import { describe, expect, it, vi } from 'vitest'
import { Scene, Mesh } from 'three'
import type { Project, DirectDraft } from './types'
import { splitPreview, renderDiff, baseline, comparisonLooks, comparisonBase, originals, type Diff } from './revisionView'

vi.mock('@lapin/app/store',()=>({useUi:vi.fn()}))
vi.mock('@lapin/engine/session',()=>({useSession:vi.fn()}))
vi.mock('../agentState',()=>({showChanges:vi.fn()}))

const a:DirectDraft={id:'a',hash:'first',sourceHash:'scan',started:1,status:'ready',commands:0,goal:'原稿'}
const b:DirectDraft={...a,id:'b',hash:'second',started:2,revision:{id:'a',hash:'first',view:'3d',selection:[]}}
const project:Project={id:'p',name:'project',file:'source',available:true,bytes:1,versions:[],direct:[
  {...a,id:'unrelated',sourceHash:'other'},{...a,id:'failed',status:'failed'},b,a]}
const part=(id:string)=>({id,name:id,type:'IfcWall'})
const diff:Diff={added:[part('a')],changed:[part('b')],removed:[part('c')],relations:{added:0,removed:0,changed:0}}

describe('review in the native viewport',()=>{
  it('keeps a removed column separate from a derived wall and retains the exact before mesh',()=>{
    const column=part('column')
    const wall={...part('wall'),geometryOnly:true}
    const live={...diff,added:[],changed:[],removed:[column]}
    const preview={...live,changed:[wall],preview:[column,wall].map(({id})=>({id,positions:[],indices:[]}))}
    const pair={version:1,path:'',mounted:'',before:'v1',after:'working',only:false,mode:'delta' as const,diff:preview,...splitPreview(preview,live)}
    expect(pair.relatedRows).toEqual([wall])
    expect(renderDiff(pair)?.changed).toEqual([wall])
    const hidden={...pair,showRelated:false}
    expect(renderDiff(hidden)?.changed).toEqual([])
    expect(renderDiff(hidden)?.preview?.map(x=>x.id)).toEqual(['column'])
    expect(renderDiff({...pair,showRelated:true})).toBe(preview)
    expect(renderDiff({...hidden,mode:'before'})).toBe(preview)
    expect(renderDiff({...hidden,mode:'before',only:true})?.preview).toHaveLength(1)
    const opening={...part('opening'),focusId:'wall'}
    expect(splitPreview(preview,{...live,changed:[opening]})).toEqual({})
  })
  it('wraps native LPF1 indices in a GPU attribute for the before overlay',()=>{
    const scene=new Scene()
    const layer=originals(scene,[{id:'opening',positions:new Float32Array([0,0,0,0,1,0,1,0,0]),
      indices:new Int32Array([0,1,2])}])
    const [body,edges]=scene.children[0].children as Mesh[]
    expect(body.geometry.index?.array).toEqual(new Uint32Array([0,1,2]))
    expect(edges.geometry.getAttribute('position').count).toBe(6)
    layer.dispose()
  })
  it('uses the selected version even if the open model has newer geometry',()=>{
    const replacement={hidden:['new-wall','b'],meshes:[{id:'b',positions:[0,0,0,0,1,0,1,0,0],indices:[0,1,2]}]}
    const historical={...diff,replacement}
    const scene=new Scene()
    const layer=originals(scene,[],historical)
    const mesh=scene.children[0].children[0]
    for(const mode of ['before','after','delta'] as const){
      layer.display(mode)
      const looks=comparisonLooks(historical,['new-wall','b'],mode,false)
      expect(looks['new-wall'].hidden).toBe(true)
      expect(looks.b.hidden).toBe(true)
      expect(mesh.visible).toBe(mode!=='before')
    }
    layer.dispose()
    expect(scene.children).toHaveLength(0)
  })
  it('by default compares the working model to its frozen source or the latest commit',()=>{
    expect(comparisonBase(project)).toBe(baseline)
    const committed={...project,versions:[{number:1,directId:'v1',digest:'v',count:1,time:1,runId:'direct:v1'}]}
    expect(comparisonBase(committed)).toBe('v1')
  })
  it('never shows a new object in the old geometry or hides unchanged parts after exit',()=>{
    const ids=['a','b','unchanged']
    expect(comparisonLooks(diff,ids,'before',false)).toEqual({a:{hidden:true},b:{hidden:true}})
    const marked=comparisonLooks(diff,ids,'delta',true)
    expect(marked.unchanged.hidden).toBe(true)
    expect(marked.a.color).not.toEqual(marked.b.color)
    expect(comparisonLooks(diff,ids,'after',false)).toEqual({})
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
