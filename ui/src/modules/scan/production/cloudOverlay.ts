import type { Density, DetailState, DetailRect } from './cloudDensity'
import { studioFetch } from '../../../engine/studio'
import { create } from 'zustand';
import { paintBands, type DistanceRules } from './distanceRules';
import { Box3, BufferAttribute, Vector3, type Scene } from 'three';
import type { SessionState } from '@lapin/engine/session';
import { decodeCloud, SurveyPoints, type Cloud, type Display } from './viewer/cloud';
import { budgets, sourcesOf } from './scanSources';
import { placedBox, placePoints, type Placements } from './surveyPlacement';
import type { Stream } from './scanStream';
import type { Project, ScanSource } from './types';
import { checkDirectPath } from '../workCopy';

export type Layers = { project: string; hidden: string[]; only?: string[]; solo?: string };
export function visibleSources(project: Project, layers?: Layers) {
  return sourcesOf(project).filter(s => s.available && s.scan?.samples && !s.error &&
    (layers?.project !== project.id || (layers.solo && sourcesOf(project).some(x=>x.id===layers.solo&&x.scan&&x.available) ? layers.solo === s.id : (layers.only?.includes(s.id) ?? true) && !layers.hidden.includes(s.id))));
}
export type Preview = { project: string; path: string | null; cloud: Cloud | Stream };
export type Appearance = Pick<Display, 'size' | 'color' | 'opacity'> & { through: boolean };

export type FitPaint = {
  session?: import('./cloudFitSession').CloudFitSession
  cloud: Preview['cloud']
  rules: DistanceRules
  bands: Map<string,Uint8Array>
  distances: Map<string,Float32Array>
  order: Map<string,string>
  mismatch: () => void
}

// Index the original vertices so rendering and picking see exactly the same subset.
export function paintBlock(fit:FitPaint,key:string,stride:3|4,order?:string) {
  const {rules}=fit, bands=fit.bands.get(key), mm=fit.distances.get(key)
  if(!bands||!mm||mm.length!==bands.length||(stride===3&&(!order||fit.order.get(key)!==order))){
    queueMicrotask(()=>{if(useCloudOverlay.getState().fit===fit)fit.mismatch()})
    return
  }
  const rgb=paintBands(bands,stride,rules.colors)
  if(!rules.onlyAbove&&rules.visible.every(Boolean))return {rgb}
  const indices=new Uint32Array(mm.length)
  let n=0
  for(let i=0;i<mm.length;i++)
    if(rules.visible[bands[i]]&&(!rules.onlyAbove||mm[i]>rules.threshold))indices[n++]=i
  return {rgb,index:indices.subarray(0,n)}
}

export const useCloudOverlay = create<{
  temporary?:{project:string;draft?:string;matrices:Map<string,{preview?:string;matrix:number[]}>};
  results?: {project:string; items:ScanSource[]};
  visibility?: { project: string; on: boolean };
  layers?: Layers;
  returnView?: {project:string; draft?:string; layers?:Layers; on:boolean; ids:string[]};

  framed?: string;
  focus?: 'draw' | DetailRect;
  density: Density;
  limit: number;
  detail?: DetailState;
  drawn?: number;
  issues?: ReadonlyMap<string,'sample'|'missing'>;
  preview?: Preview;
  fit?: FitPaint;
  style: Appearance;
}>(() => ({
  density: 'auto', limit: 300,
  style: { color: 'height', size: 2, opacity: .75, through: false },
}));

// Preserve the combination from before the first filter, including a hidden overlay.
export function filterStations(p:Project,draft:string|undefined,items:ScanSource[],before=p){
  if(!items.length)return
  const {layers,visibility,returnView}=useCloudOverlay.getState()
  const project=p.id
  const on=visibility?.project===project?visibility.on:!draft
  const keep=returnView?.project===project&&returnView.draft===draft
  const ids=new Set(items.map(s=>s.id))
  useCloudOverlay.setState({
    returnView:keep?returnView:{project,draft,on,ids:sourcesOf(before).map(s=>s.id),layers:layers?.project===project?layers:undefined},
    layers:{project,hidden:sourcesOf(p).filter(s=>!ids.has(s.id)).map(s=>s.id)},
    visibility:{project,on:true}
  })
}

export function restoreStations(project:string,draft?:string){
  const {returnView:view}=useCloudOverlay.getState()
  if(view?.project!==project||view.draft!==draft)return
  const results=useCloudOverlay.getState().results
  const added=results?.project===project?results.items.filter(s=>!view.ids.includes(s.id)).map(s=>s.id):[]
  const layers=added.length?{...view.layers,project,hidden:[...view.layers?.hidden??[],...added]}:view.layers
  useCloudOverlay.setState({layers,visibility:{project,on:view.on},returnView:undefined})
}

// An unnamed document can also be a model opened from HTML or a template.
// Never put a standalone scan over an unrelated native model or link.
export function emptySurveyView(s: Pick<SessionState, 'doc' | 'render' | 'nodes'>): boolean {
  if (s.doc?.path || s.doc?.dirty) return false;
  for (const item of s.render.values())
    if (item.positions.length || item.parts?.length || item.lines?.length || item.instance) return false;
  for (const node of s.nodes.values()) if (node.type === 'LapinLink') return false;
  return true;
}

// Studio samples keep the scanner's original XYZ in metres. Never fit them to the
// model or write them as a document link. A renamed/exported file is not a match.
export async function readPreview(project: string, id: string, samples: number, signal: AbortSignal): Promise<Cloud> {
  await checkDirectPath(project, id);
  return readSurvey(project, samples, signal);
}

export async function readSurvey(project: string, samples: number, signal: AbortSignal): Promise<Cloud> {
  return decodeCloud(await readSamples(project, project, samples, signal));
}

export async function readSamples(project: string, source: string, samples: number, signal: AbortSignal) {
  signal.throwIfAborted();
  if (![project, source].every(v => /^[a-f0-9]+$/.test(v))) throw new Error('点云项目编号无效。');
  const part = source === project ? '' : '/scans/' + source;
  const res = await studioFetch('/api/projects/' + project + part + '/cloud.bin', {
    mode: 'same-origin', redirect: 'error', cache: 'no-store', signal,
  });
  if (!res.ok) throw new Error('点云预览读取失败，请检查项目索引。');
  const data = await res.arrayBuffer();
  signal.throwIfAborted();
  if (data.byteLength !== samples * 16) throw new Error('点云预览与索引不一致，请重新索引。');
  return data;
}

// Keep each XYZ + packed RGBA record intact. Only one additional source
// buffer is needed at a time, irrespective of the number of references.
export async function readLayers(project: string, draft: string | undefined, sources: ScanSource[],
  signal: AbortSignal, report: (message: string) => void, placements?: Placements) {
  if (draft) await checkDirectPath(project, draft);
  const samples = async (s: ScanSource) => {
    const data = await readSamples(project, s.id, s.scan!.samples, signal);
    const transform = placements?.get(s.id);
    if (transform) placePoints(new Float32Array(data), 4, transform);
    return data;
  };
  if (sources.length === 1) {
    const s = sources[0];
    const cloud = decodeCloud(await samples(s));
    cloud.sources = [{end:cloud.count,id:s.id}];
    return cloud;
  }
  const counts = budgets(sources.map(s => s.scan!.samples));
  const out = new Uint32Array(4 * counts.reduce((a,b) => a+b, 0));
  const ranges: NonNullable<Cloud['sources']> = [];
  let offset = 0;
  for (const [i, s] of sources.entries()) {
    const n = s.scan!.samples, take = counts[i];
    try {
      const data = new Uint32Array(await samples(s));
      if (take === n) out.set(data, offset);
      else for (let j = 0; j < take; j++) {
        const from = 4 * Math.floor(j * n / take);
        out.set(data.subarray(from, from + 4), offset + j * 4);
      }
      offset += 4 * take;
      ranges.push({end:offset/4,id:s.id});
    } catch {
      signal.throwIfAborted();
      report(s.file + ' 预览不可用，请刷新目录或重建索引。');
    }
  }
  const cloud = decodeCloud(offset === out.length ? out.buffer : out.buffer.slice(0, offset * 4));
  cloud.sources = ranges;
  // A small, distant scan may be outside the aggregate percentiles.
  if (offset === out.length && sources.every(s => s.scan!.core?.length === 6)) {
    const boxes = sources.map(s => placedBox(s.scan!.core, placements?.get(s.id)));
    for (let i = 0; i < 6; i++) {
      const values = boxes.map(b => b[i]);
      cloud.dense[i] = i < 3 ? Math.min(...values) : Math.max(...values);
    }
  }
  return cloud;
}

/** A screen-only layer for one native viewport. Navigation, picking, snapping,
 * undo and document saves continue to belong to Lapin. */
export function mountPreview(scene: Scene, cloud: Cloud, ratio: number, invalidate: () => void, standalone = false) {
  const points = new SurveyPoints(cloud);
  const { object } = points;
  object.name = 'astra-scan-preview';
  object.userData.scanSources = cloud.sources;
  object.raycast = () => undefined;
  object.material.depthWrite = false;
  scene.add(object);
  object.geometry.computeBoundingBox();
  scene.userData.surveyExtent = object.geometry.boundingBox;
  // Only an unbound survey can provide Fit extents. The model always wins.
  const [x, y, z, x1, y1, z1] = cloud.dense;
  const bounds = standalone && new Box3(new Vector3(x, y, z), new Vector3(x1, y1, z1));
  if (bounds) scene.userData.lapinSurveyFit = bounds;
  const original = object.geometry.getAttribute('scanColor');
  let painted: FitPaint | undefined;
  let index: BufferAttribute | null = null;
  const update = ({ through, ...style }: Appearance) => {
    const {fit}=useCloudOverlay.getState();
    const next=fit?.cloud===cloud ? fit : undefined;
    if (next!==painted) {
      const paint=next&&paintBlock(next,'preview',4);
      object.geometry.dispose();
      object.geometry.setAttribute('scanColor',paint ? new BufferAttribute(paint.rgb,4,true) : original);
      index=paint?.index ? new BufferAttribute(paint.index,1) : null;
      painted=next;
    }
    if (painted) style.color='rgb';
    object.material.depthTest = !through;
    // Do not crop to the dense percentiles. Native section planes clip both
    // the scan and the model; dense bounds drive framing and the colour ramp.
    points.style({ ...style, mode: 'overlay', scope: 'all', ceiling: null, grid: false, showIssues: false },
      [-Infinity, -Infinity, -Infinity, Infinity, Infinity, Infinity], ratio, false, cloud.dense);
    object.geometry.setIndex(index);
    invalidate();
  };
  update(useCloudOverlay.getState().style);
  const stop = useCloudOverlay.subscribe((s, prev) => {
    if (s.style !== prev.style || s.fit !== prev.fit) update(s.style);
  });
  return () => {
    stop();
    if (scene.userData.surveyExtent === object.geometry.boundingBox) delete scene.userData.surveyExtent;
    if (bounds && scene.userData.lapinSurveyFit === bounds) delete scene.userData.lapinSurveyFit;
    scene.remove(object);
    points.dispose();
    invalidate();
  };
}
