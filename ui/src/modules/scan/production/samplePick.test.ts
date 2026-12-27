import { expect, it, vi } from 'vitest'
import { Group, OrthographicCamera, PerspectiveCamera, PointsMaterial, Scene, Vector3 } from 'three'
import { tileObject } from '@lapin/viewport/pointClouds3d'
import { mountPreview,readLayers } from './cloudOverlay'
import { pickSample } from './samplePick'

vi.mock('../workCopy',()=>({checkDirectPath:vi.fn()}))

const rect={left:30,top:80,width:400,height:400}
const empty=()=>({hit:null,ray:{origin:[0,0,0],dir:[0,0,-1]}})
const wall=()=>({...empty(),hit:{nodeId:'wall',point:[0,0,-1]}})

it('retains the actual source after an intermediate preview fails and clips in draft coordinates',async()=>{
  const sources=['aa','bb','cc'].map(id=>({id,file:id,bytes:16,available:true,scan:{samples:1}}))
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>url.includes('/bb/')?new Response('',{status:404}):
    new Response(new Float32Array([0,0,-3,0]).buffer)))
  const matrix=[1,0,0,0,0,1,0,0,0,0,1,0]
  const transforms=new Map(sources.map(s=>[s.id,matrix.slice()]))
  transforms.get('cc')![11]=1
  const scene=new Scene()
  const cam=new OrthographicCamera(-2,2,2,-2,.1,10)
  const report=vi.fn()
  try{
    const cloud=await readLayers('aa',undefined,sources as Parameters<typeof readLayers>[2],new AbortController().signal,report,transforms)
    expect(report).toHaveBeenCalledOnce()
    const dispose=mountPreview(scene,cloud,1,vi.fn())
    expect(pickSample(scene,cam,rect,230,280,[],empty,false)).toEqual({source:'cc',point:[0,0,-2]})
    expect(pickSample(scene,cam,rect,230,280,[{normal:[0,0,-1],constant:-2.5}],empty,false)?.source).toBe('aa')
    expect(pickSample(scene,cam,rect,230,280,[],wall,false)).toBeUndefined()
    expect(pickSample(scene,cam,rect,230,280,[],wall,true)?.source).toBe('cc')
    expect(pickSample(scene,cam,rect,238,280,[],empty,false)).toBeUndefined()
    dispose()
    expect(pickSample(scene,cam,rect,230,280,[],empty,false)).toBeUndefined()
  }finally{vi.unstubAllGlobals()}
})

it('uses only visible LOD tiles, respects depth limits and an off-axis perspective camera',()=>{
  const cam=new PerspectiveCamera(60,1,.2,10)
  cam.setViewOffset(500,500,80,10,400,400)
  const group=new Group()
  const points=tileObject({link:'station',name:'r0',positions:new Float32Array([0,0,3,0,0,-.1,0,0,-11,0,0,-4]),
    colors:new Int32Array(4),values:new Int32Array(4)},new PointsMaterial())
  group.add(points)
  const v=new Vector3(0,0,-4).project(cam)
  const click=()=>pickSample(group,cam,rect,230+200*v.x,280-200*v.y,[],empty,false)
  expect(click()).toEqual({source:'station',point:[0,0,-4]})
  points.visible=false
  expect(click()).toBeUndefined()
  points.visible=true
  points.geometry.setDrawRange(0,3)
  expect(click()).toBeUndefined()
})
