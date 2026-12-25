import { afterEach, describe, expect, it, vi } from 'vitest';
import { Scene } from 'three';
import type { Points, ShaderMaterial } from 'three';
import type { SessionState } from '@lapin/engine/session';
import { checkDirectPath } from '../workCopy';
import { decodeCloud } from './viewer/cloud';
import { emptySurveyView, mountPreview, readPreview, readSurvey, useCloudOverlay } from './cloudOverlay';

vi.mock('../workCopy', () => ({ checkDirectPath: vi.fn(async () => {}) }));

const sample = () => new Float32Array([813, -20.5, 1.5, 0, 811, -23, 2, 0]).buffer;

describe('native Astra preview', () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    useCloudOverlay.setState(useCloudOverlay.getInitialState(), true);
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
