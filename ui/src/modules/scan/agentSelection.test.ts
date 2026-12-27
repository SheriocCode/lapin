import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { select, useUi } from '../../app/store';
import * as files from '../../engine/files';
import type { DocState, NodeDto, RenderItem } from '../../engine/protocol';
import { engine, useSession } from '../../engine/session';
import { useCamera, type CameraApi } from '../../viewport/camera';
import { forget3d, recall3d, remember3d } from '../../viewport/viewState3d';
import { setCloudStatus, usePointClouds } from '../../viewport/pointClouds';
import { useSectionBox, type SectionBox } from '../../viewport/sectionBox';
import { useScan } from './scan';
import { openWorkCopy, sameDirectProject } from './workCopy';
import { canMeasure, canSectionSelection, measureSelection, sectionActive, toggleSelectionSection, watchSelectionTools } from './agentSelection';

const node = (id: string, type: string, props: NodeDto['props'] = {}) => ({ id, type, props } as NodeDto);
const wall = {
  nodeId: 'w', type: 'IfcWall', positions: new Float32Array([0, 0, 0, 4, 0, 0, 4, 0, 3]),
  indices: new Int32Array([0, 1, 2]),
} as RenderItem;
const doc = { path: 'C:/studio/projects/abcd/direct/one/working.lapin', dirty: true } as DocState;
const box: SectionBox = { min: [0, 0, 0], max: [8, 9, 10] };

describe('native Scan2BIM selection tools', () => {
  let stop: () => void;
  beforeEach(() => {
    stop = watchSelectionTools();
    useSession.setState({
      doc, nodes: new Map([['w', node('w', 'IfcWall')], ['c', node('c', 'LapinLink', { kind: 'pointcloud' })]]),
      render: new Map([['w', wall]]),
    });
    useUi.setState({ view: '3d', view3dId: null });
    select('w');
    setCloudStatus('c', { state: 'ready' });
  });
  afterEach(() => {
    useSession.setState(useSession.getInitialState());
    useUi.setState(useUi.getInitialState());
    useScan.setState(useScan.getInitialState());
    usePointClouds.setState(usePointClouds.getInitialState());
    useSectionBox.setState(useSectionBox.getInitialState());
    useCamera.setState(useCamera.getInitialState());
    forget3d();
    stop();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('fits the native 100 mm margin and clears its own box even after deselection, without changing the document', () => {
    const call = vi.spyOn(engine, 'call');
    expect(canSectionSelection()).toBe(true);
    toggleSelectionSection();
    expect(sectionActive()).toBe(true);
    expect(useSectionBox.getState().box).toEqual({ min: [-.1, -.1, -.1], max: [4.1, .1, 3.1] });
    select(null);
    toggleSelectionSection();
    expect(useSectionBox.getState().box).toBeNull();
    expect(canSectionSelection()).toBe(false);
    expect(useSession.getState().doc).toBe(doc);
    expect(call).not.toHaveBeenCalled();
  });

  it('leaves saved views and existing or replaced boxes alone', () => {
    useUi.setState({ view3dId: 'saved' });
    toggleSelectionSection();
    expect(useSectionBox.getState().box).toBeNull();
    useUi.setState({ view3dId: '3d' });
    toggleSelectionSection();
    useSectionBox.setState({ box });
    expect(canSectionSelection()).toBe(false);
    toggleSelectionSection();
    expect(useSectionBox.getState().box).toBe(box);
  });

  it('requires one ready cloud visible in the active work copy and its current view', () => {
    expect(canMeasure()).toBe(true);
    setCloudStatus('c', { state: 'indexing' });
    expect(canMeasure()).toBe(false);
    setCloudStatus('c', { state: 'ready' });
    const { nodes } = useSession.getState();
    nodes.set('c', node('c', 'LapinLink', { kind: 'pointcloud', visible: false }));
    expect(canMeasure()).toBe(false);
    nodes.set('c', node('c', 'LapinLink', { kind: 'pointcloud', in3d: false }));
    expect(canMeasure()).toBe(false);
    nodes.set('c', node('c', 'LapinLink', { kind: 'pointcloud' }));
    nodes.set('p', node('p', 'IfcProject', { view3d: { graphics: { pointClouds: { c: { hidden: true } } } } }));
    expect(canMeasure()).toBe(false);
    nodes.delete('p');
    nodes.set('c2', node('c2', 'LapinLink', { kind: 'pointcloud' }));
    expect(canMeasure()).toBe(false);
  });

  it('prevents duplicate checks and rejects links, sub-parts and empty geometry', () => {
    const call = vi.spyOn(engine, 'call');
    useScan.setState({ running: true });
    expect(canMeasure()).toBe(false);
    measureSelection();
    useScan.setState({ running: false });
    for (const id of ['c', 'w#part', null]) {
      select(id);
      expect(canMeasure()).toBe(false);
      measureSelection();
    }
    select('w');
    useSession.setState({ render: new Map([['w', { ...wall, indices: new Int32Array() }]]) });
    expect(canMeasure()).toBe(false);
    expect(call).not.toHaveBeenCalled();
  });

  it('opens a saved view without replacing the document or fitting mesh geometry', async () => {
    const nodes = new Map([
      ['plan', node('plan', 'LapinView', { kind: 'plan', storeyId: 'level' })],
      ['cut', node('cut', 'LapinView', { kind: 'section' })],
      ['axon', node('axon', 'LapinView', { kind: '3d' })],
    ]);
    useSession.setState({ connected: true, nodes });
    useUi.setState({ screen: 'workspace' });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    vi.stubGlobal('fetch', async () => Response.json({ path: doc.path }));
    vi.spyOn(files, 'saveDone').mockResolvedValue(true);
    const open = vi.spyOn(files, 'openProject');
    await openWorkCopy('one', 'cut', 'abcd');
    expect(useUi.getState()).toMatchObject({ view: 'drawing', drawingViewId: 'cut', selected: ['cut'] });
    await openWorkCopy('one', 'plan', 'abcd');
    expect(useUi.getState()).toMatchObject({ view: 'plan', planViewId: 'plan', storeyId: 'level' });
    await openWorkCopy('one', 'axon', 'abcd');
    expect(useUi.getState()).toMatchObject({ view: '3d', view3dId: 'axon' });
    await expect(openWorkCopy('one', 'removed', 'abcd')).rejects.toThrow('找不到该对象');
    expect(useUi.getState().view3dId).toBe('axon');
    expect(open).not.toHaveBeenCalled();
  });

  function setupReview() {
    const path = (id: string, project = 'abcd') => 'C:/studio/projects/' + project + '/direct/' + id + '/working.lapin';
    useSession.setState({ connected: true, doc: { ...doc, dirty: false, path: path('a') } });
    useUi.setState({ screen: 'workspace' });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    vi.stubGlobal('requestAnimationFrame', vi.fn());
    vi.stubGlobal('fetch', async (_url: string, request: { body: string }) => {
      const { id, project } = JSON.parse(request.body);
      return Response.json({ path: path(id, project) });
    });
    vi.spyOn(files, 'saveDone').mockResolvedValue(true);
    vi.spyOn(files, 'openProject').mockImplementation(async path => {
      useSession.setState({ doc: { ...doc, dirty: false, path: path! } });
      select(null);
      forget3d();
      useUi.setState({ view: 'plan', drawingViewId: null, storeyId: null });
      useSectionBox.setState({ box: null, hidden: false });
      return true;
    });
    return path;
  }

  it('keeps the camera, independent orthographic zoom and temporary cut between drafts', async () => {
    setupReview();
    toggleSelectionSection();
    const clip = useSectionBox.getState().box;
    useSectionBox.setState({ hidden: true });
    const api = { setOrtho: vi.fn(), setTwoPoint: vi.fn(), orbitTo: vi.fn() } as unknown as CameraApi;
    const pose = { azimuth: .71, pitch: -.24, distance: 38, target: { x: 17, y: 12, z: 1 } };
    useCamera.setState({ api, ...pose, ortho: true, zoom: 3.5, twoPoint: true, fov: .75 });
    await openWorkCopy('b', undefined, 'abcd');
    expect(api.setOrtho).toHaveBeenCalledWith(true, { zoom: 3.5, fov: .75 });
    expect(api.setTwoPoint).toHaveBeenCalledWith(true);
    expect(api.orbitTo).toHaveBeenCalledWith(pose, false);
    expect(recall3d('3d')).toMatchObject({ pose, box: clip, zoom: 3.5 });
    expect(useUi.getState()).toMatchObject({ view: '3d', selected: [] });
    expect(useSectionBox.getState()).toMatchObject({ box: clip, hidden: true });
    expect(sectionActive()).toBe(true);
    toggleSelectionSection();
    expect(useSectionBox.getState().box).toBeNull();
    expect(requestAnimationFrame).not.toHaveBeenCalled();
  });

  it('reuses the last 3D frame from the task tab but fits another project and honours explicit object navigation', async () => {
    const path = setupReview();
    expect(sameDirectProject(path('a'), path('b').replace('studio', 'other'))).toBe(false);
    expect(sameDirectProject(path('a').replaceAll('/', '\\'), path('b'))).toBe(true);
    useUi.setState({ view: 'task' });
    remember3d('3d', { pose: { azimuth: 0, pitch: 0, distance: 9, target: { x: 0, y: 0, z: 0 } } });
    await openWorkCopy('b', undefined, 'abcd');
    expect(recall3d('3d')?.pose?.distance).toBe(9);
    expect(requestAnimationFrame).not.toHaveBeenCalled();
    await openWorkCopy('c', 'w', 'abcd');
    expect(useUi.getState().selection).toBe('w');
    expect(requestAnimationFrame).toHaveBeenCalledTimes(1);
    await openWorkCopy('b', undefined, '1234');
    expect(recall3d('3d')).toBeUndefined();
    expect(requestAnimationFrame).toHaveBeenCalledTimes(2);
  });

  it('keeps a shared drawing by native ID and falls back to 3D if it disappears', async () => {
    setupReview();
    const drawing = node('cut', 'LapinView', { kind: 'section' });
    useSession.setState({ nodes: new Map([['cut', drawing]]) });
    useUi.setState({ view: 'drawing', drawingViewId: 'cut' });
    await openWorkCopy('b', undefined, 'abcd');
    expect(useUi.getState()).toMatchObject({ view: 'drawing', drawingViewId: 'cut' });
    vi.mocked(files.openProject).mockImplementationOnce(async path => {
      useSession.setState({ doc: { ...doc, path: path! }, nodes: new Map() });
      return true;
    });
    await openWorkCopy('a', undefined, 'abcd');
    expect(useUi.getState()).toMatchObject({ view: '3d', drawingViewId: null });
    expect(requestAnimationFrame).toHaveBeenCalledTimes(1);
  });

  it('clears earlier measurements only after a different working file has actually opened', async () => {
    useSession.setState({ connected: true });
    useUi.setState({ screen: 'workspace' });
    vi.stubGlobal('requestAnimationFrame', vi.fn());
    useScan.setState({ order: ['w'], tolerance: .015 });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    vi.stubGlobal('fetch', async (_url: string, request: { body: string }) =>
      Response.json({ path: 'C:/studio/projects/abcd/direct/' + JSON.parse(request.body).id + '/working.lapin' }));
    vi.spyOn(files, 'saveDone').mockResolvedValue(true);
    const open = vi.spyOn(files, 'openProject').mockResolvedValue(false);
    await openWorkCopy('one', undefined, 'abcd');
    expect(open).not.toHaveBeenCalled();
    expect(useScan.getState().order).toEqual(['w']);
    await expect(openWorkCopy('two', undefined, 'abcd')).rejects.toThrow('未打开工作副本');
    expect(useScan.getState().order).toEqual(['w']);
    open.mockImplementation(async path => {
      useSession.setState({ doc: { ...doc, path: path! } });
      return true;
    });
    await openWorkCopy('two', undefined, 'abcd');
    expect(useScan.getState()).toEqual(useScan.getInitialState());
  });
});
