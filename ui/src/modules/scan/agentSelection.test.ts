import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { select, useUi } from '../../app/store';
import * as files from '../../engine/files';
import type { DocState, NodeDto, RenderItem } from '../../engine/protocol';
import { engine, useSession } from '../../engine/session';
import { setCloudStatus, usePointClouds } from '../../viewport/pointClouds';
import { useSectionBox, type SectionBox } from '../../viewport/sectionBox';
import { useScan } from './scan';
import { openWorkCopy } from './workCopy';
import { canMeasure, canSectionSelection, measureSelection, sectionActive, toggleSelectionSection, watchSelectionTools } from './agentSelection';

const node = (id: string, type: string, props: NodeDto['props'] = {}) => ({ id, type, props } as NodeDto);
const wall = {
  nodeId: 'w', type: 'IfcWall', positions: new Float32Array([0, 0, 0, 4, 0, 0, 4, 0, 3]),
  indices: new Int32Array([0, 1, 2]),
} as RenderItem;
const doc = { path: 'C:/studio/runs/one/working.lapin', dirty: true } as DocState;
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

  it('clears earlier measurements only after a different working file has actually opened', async () => {
    useSession.setState({ connected: true });
    useUi.setState({ screen: 'workspace' });
    useScan.setState({ order: ['w'], tolerance: .015 });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    vi.stubGlobal('fetch', async (_url: string, request: { body: string }) =>
      Response.json({ path: 'C:/studio/runs/' + JSON.parse(request.body).id + '/working.lapin' }));
    vi.spyOn(files, 'saveDone').mockResolvedValue(true);
    const open = vi.spyOn(files, 'openProject').mockResolvedValue(false);
    await openWorkCopy('one');
    expect(open).not.toHaveBeenCalled();
    expect(useScan.getState().order).toEqual(['w']);
    await expect(openWorkCopy('two')).rejects.toThrow('未打开工作副本');
    expect(useScan.getState().order).toEqual(['w']);
    open.mockImplementation(async path => {
      useSession.setState({ doc: { ...doc, path: path! } });
      return true;
    });
    await openWorkCopy('two');
    expect(useScan.getState()).toEqual(useScan.getInitialState());
  });
});
