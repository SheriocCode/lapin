import { afterEach, describe, expect, it, vi } from 'vitest';
import { Scene } from 'three';
import type { Points, ShaderMaterial } from 'three';
import type { SessionState } from '@lapin/engine/session';
import { checkDirectPath } from '../workCopy';
import { decodeCloud } from './viewer/cloud';
import { draftPlacements, rigid } from './surveyPlacement';
import { budgets } from './scanSources';
import type { Project } from './types';
import { filterStations, restoreStations, readLayers, visibleSources, emptySurveyView, mountPreview, readPreview, readSurvey, useCloudOverlay } from './cloudOverlay';

vi.mock('../workCopy', () => ({ checkDirectPath: vi.fn(async () => {}) }));

const sample = () => new Float32Array([813, -20.5, 1.5, 0, 811, -23, 2, 0]).buffer;

describe('native Astra preview', () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    useCloudOverlay.setState(useCloudOverlay.getInitialState(), true);
  });

  it('applies only matching draft placements to previews and leaves raw samples intact',async()=>{
    const transform=[0,-1,0,100,1,0,0,-10,0,0,1,5];
    expect(rigid(transform)).toBe(true);
    for(const bad of [[],[...transform,1],[-1,...transform.slice(1)],transform.map(x=>x*2),
      transform.map((x,i)=>i===3?Infinity:x),transform.map((x,i)=>i===10?-1:x)]) expect(rigid(bad)).toBe(false);
    const source={id:'abc',available:true,scan:{samples:2,points:2},file:'one',bytes:32};
    const project={...source,references:[{...source,id:'bb'}],direct:[{id:'review',status:'ready',
      inputSnapshot:{items:[{...source,revision:0,points:2}]},
      survey:{stations:[{source:source.id,transform}]}}]} as unknown as Project;
    const map=draftPlacements(project,'review');
    expect(visibleSources(project,undefined,map)).toEqual([project]);
    expect(draftPlacements(project,'review','review')).toBeUndefined();
    expect(draftPlacements(project,'other')).toBeUndefined();
    vi.stubGlobal('fetch',vi.fn(async()=>new Response(sample())));
    const load=(poses?:Map<string,number[]>)=>readLayers(project.id,'review',[project],
      new AbortController().signal,vi.fn(),poses);
    expect(Array.from((await load(map)).xyz)).toEqual([120.5,803,6.5,0,123,801,7,0]);
    expect(Array.from((await load()).xyz)).toEqual(Array.from(new Float32Array(sample())));
    project.revision=1;
    expect(visibleSources(project,undefined,draftPlacements(project,'review'))).toEqual([]);
  });

  it('keeps shared coordinates, capacity and a failed reference independent', async () => {
    const project = { id:'abc', available:true, scan:{samples:2}, references:[
      {id:'de',available:true,scan:{samples:1}}, {id:'fe',file:'missing',available:true,scan:{samples:1}},
    ] } as Project;
    expect(budgets([1000000,100,1000000,1000000])).toEqual([666633,100,666633,666634]);
    const layers={project:'abc',hidden:['abc']};
    expect(visibleSources(project,layers).map(s=>s.id)).toEqual(['de','fe']);
    expect(visibleSources(project,{...layers,solo:'abc'})).toEqual([project]);
    expect(visibleSources(project,{...layers,project:'other'})).toHaveLength(3);
    const fetch=vi.fn(async (url:string)=>url.includes('/fe/')?new Response('',{status:404})
      :new Response(url.includes('/de/')?new Float32Array([-10,3,0,0]).buffer:sample()));
    vi.stubGlobal('fetch',fetch);
    const report=vi.fn();
    const cloud=await readLayers(project.id,'working',visibleSources(project),new AbortController().signal,report);
    expect(checkDirectPath).toHaveBeenCalledWith('abc','working');
    expect(fetch.mock.calls[1][0]).toBe('/api/projects/abc/scans/de/cloud.bin');
    expect(cloud.count).toBe(3);
    expect(Array.from(cloud.xyz)).toEqual([813,-20.5,1.5,0,811,-23,2,0,-10,3,0,0]);
    expect(report).toHaveBeenCalledOnce();
  });

  it('loads an unbound survey directly from its project and frames only the dense range', async () => {
    const fetch = vi.fn(async () => new Response(sample()));
    vi.stubGlobal('fetch', fetch);
    const { signal } = new AbortController();
    await expect(readSurvey('../wrong', 2, signal)).rejects.toThrow('编号');
    expect(fetch).not.toHaveBeenCalled();
    const cloud = await readSurvey('abc', 2, signal);
    expect(checkDirectPath).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledWith('/api/projects/abc/cloud.bin', expect.objectContaining({ signal, mode: 'same-origin' }));
    const scene = new Scene();
    const release = mountPreview(scene, cloud, 1, vi.fn(), true);
    expect(scene.userData.lapinSurveyFit.min.toArray()).toEqual([811, -23, 1.5]);
    expect(scene.userData.lapinSurveyFit.max.toArray()).toEqual([813, -20.5, 2]);
    release();
    expect(scene.userData.lapinSurveyFit).toBeUndefined();
  });

  it('limits unbound previews to clean empty views, including when an HTML model has no path', () => {
    const permits = (doc: object | null, item?: object, node?: object) => emptySurveyView({
      doc, render: new Map(item ? [['a',item]] : []), nodes: new Map(node ? [['b',node]] : []),
    } as Pick<SessionState, 'doc' | 'render' | 'nodes'>);
    const unnamed={path:null,dirty:false};
    expect(permits(null)).toBe(true);
    expect(permits(unnamed,{positions:[]},{type:'IfcBuildingStorey'})).toBe(true);
    expect(permits({path:'another.lapin',dirty:false})).toBe(false);
    expect(permits({path:null,dirty:true})).toBe(false);
    expect(permits(unnamed,{positions:[1,2,3]})).toBe(false);
    expect(permits(unnamed,{positions:[],instance:{}})).toBe(false);
    expect(permits(unnamed,undefined,{type:'LapinLink'})).toBe(false);
  });

  it('checks the actual open copy before reading any sample and rejects a stale index', async () => {
    const fetch = vi.fn(async () => new Response(sample()));
    vi.stubGlobal('fetch', fetch);
    const { signal } = new AbortController();
    vi.mocked(checkDirectPath).mockRejectedValueOnce(new Error('其他副本'));
    await expect(readPreview('abc', 'run', 2, signal)).rejects.toThrow('其他副本');
    expect(fetch).not.toHaveBeenCalled();
    await expect(readPreview('abc', 'run', 10, signal)).rejects.toThrow('索引');
    const cloud = await readPreview('abc', 'run', 2, signal);
    expect(fetch).toHaveBeenCalledWith('/api/projects/abc/cloud.bin', expect.objectContaining({ signal, mode: 'same-origin' }));
    expect(cloud.count).toBe(2);
  });

  it('discards a response that finished after the working file changed', async () => {
    const controller = new AbortController();
    vi.stubGlobal('fetch', async () => ({
      ok: true,
      arrayBuffer: async () => { controller.abort(); return sample(); },
    }));
    await expect(readPreview('abc', 'run', 2, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('retains scan coordinates, clips with the model, never intercepts picks and releases each view', () => {
    const scene = new Scene();
    const invalidate = vi.fn();
    const dispose = mountPreview(scene, decodeCloud(sample()), 1, invalidate);
    expect(scene.userData.lapinSurveyFit).toBeUndefined();
    const preview = scene.children[0] as Points;
    const mat = preview.material as ShaderMaterial;
    const freeGeo = vi.spyOn(preview.geometry, 'dispose');
    const freeMaterial = vi.spyOn(mat, 'dispose');
    const points = preview.geometry.getAttribute('position');
    expect([points.getX(0), points.getY(0), points.getZ(0)]).toEqual([813, -20.5, 1.5]);
    expect(preview.position.toArray()).toEqual([0, 0, 0]);
    const hits: never[] = [];
    preview.raycast({} as never, hits);
    expect(hits).toEqual([]);
    expect(mat.clipping).toBe(true);
    expect(mat.depthWrite).toBe(false);
    expect(mat.depthTest).toBe(true);
    const settings = { style: { through: true, color: 'rgb' as const, opacity: .55, size: 3 } };
    useCloudOverlay.setState(settings);
    expect(scene.children[0]).toBe(preview);
    expect(mat.depthTest).toBe(false);
    expect(mat.uniforms.pixelSize.value).toBe(3);
    expect(mat.uniforms.alpha.value).toBe(.55);
    dispose();
    expect(scene.children).toHaveLength(0);
    expect(freeGeo).toHaveBeenCalledTimes(1);
    expect(freeMaterial).toHaveBeenCalledTimes(1);
    invalidate.mockClear();
    useCloudOverlay.setState(useCloudOverlay.getInitialState(), true);
    expect(invalidate).not.toHaveBeenCalled();
  });
});

it('restores the first station combination and coordinates only for its own working copy',()=>{
  const src={id:'a',available:true,scan:{samples:20}}
  const p={...src,references:[{...src,id:'b'},{...src,id:'c'}]} as unknown as Project
  const original=useCloudOverlay.getState()
  try{
    const layers={project:p.id,hidden:['c']}
    const visibility={project:p.id,on:false}
    useCloudOverlay.setState({layers,visibility,rawDraft:'review',returnView:undefined})
    filterStations(p,'review',[p.references![1]])
    expect(visibleSources(p,useCloudOverlay.getState().layers)).toEqual([p.references![1]])
    expect(useCloudOverlay.getState().visibility?.on).toBe(true)
    useCloudOverlay.setState({rawDraft:undefined})
    filterStations(p,'review',visibleSources(p))
    restoreStations('other','review')
    restoreStations(p.id,'elsewhere')
    expect(visibleSources(p,useCloudOverlay.getState().layers)).toHaveLength(3)
    restoreStations(p.id,'review')
    expect(useCloudOverlay.getState()).toMatchObject({visibility,layers,rawDraft:'review',returnView:undefined})
  }finally{useCloudOverlay.setState(original,true)}
})
