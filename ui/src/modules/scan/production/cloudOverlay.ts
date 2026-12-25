import { create } from 'zustand';
import { Box3, Vector3, type Scene } from 'three';
import type { SessionState } from '@lapin/engine/session';
import { decodeCloud, SurveyPoints, type Cloud, type Display } from './viewer/cloud';
import { checkDirectPath } from '../workCopy';

export type Preview = { project: string; path: string | null; cloud: Cloud };
export type Appearance = Pick<Display, 'size' | 'color' | 'opacity'> & { through: boolean };

export const useCloudOverlay = create<{
  visibility?: { project: string; on: boolean };
  framed?: string;
  preview?: Preview;
  style: Appearance;
}>(() => ({
  style: { color: 'height', size: 2, opacity: .75, through: false },
}));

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
  signal.throwIfAborted();
  if (!/^[a-f0-9]+$/.test(project)) throw new Error('点云项目编号无效。');
  const res = await fetch('/api/projects/' + project + '/cloud.bin', {
    mode: 'same-origin', redirect: 'error', cache: 'no-store', signal,
  });
  if (!res.ok) throw new Error('点云预览读取失败，请检查项目索引。');
  const data = await res.arrayBuffer();
  signal.throwIfAborted();
  if (data.byteLength !== samples * 16) throw new Error('点云预览与索引不一致，请重新索引。');
  return decodeCloud(data);
}

/** A screen-only layer for one native viewport. Navigation, picking, snapping,
 * undo and document saves continue to belong to Lapin. */
export function mountPreview(scene: Scene, cloud: Cloud, ratio: number, invalidate: () => void, standalone = false) {
  const points = new SurveyPoints(cloud);
  const { object } = points;
  object.name = 'astra-scan-preview';
  object.raycast = () => undefined;
  object.material.depthWrite = false;
  scene.add(object);
  // Only an unbound survey can provide Fit extents. The model always wins.
  const [x, y, z, x1, y1, z1] = cloud.dense;
  const bounds = standalone && new Box3(new Vector3(x, y, z), new Vector3(x1, y1, z1));
  if (bounds) scene.userData.lapinSurveyFit = bounds;
  const update = ({ through, ...style }: Appearance) => {
    object.material.depthTest = !through;
    // Do not crop to the dense percentiles. Native section planes clip both
    // the scan and the model; dense bounds drive framing and the colour ramp.
    points.style({ ...style, mode: 'overlay', scope: 'all', ceiling: null, grid: false, showIssues: false },
      [-Infinity, -Infinity, -Infinity, Infinity, Infinity, Infinity], ratio, false, cloud.dense);
    invalidate();
  };
  update(useCloudOverlay.getState().style);
  const stop = useCloudOverlay.subscribe((s, prev) => {
    if (s.style !== prev.style) update(s.style);
  });
  return () => {
    stop();
    if (bounds && scene.userData.lapinSurveyFit === bounds) delete scene.userData.lapinSurveyFit;
    scene.remove(object);
    points.dispose();
    invalidate();
  };
}
