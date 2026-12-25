import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { select } from '../../app/store';
import type { DocState, NodeDto, RelationDto } from '../../engine/protocol';
import { useSession } from '../../engine/session';
import { usePending } from '../../engine/pending';
import { applyWallMove, captureWall, clearWallPreview, previewWallMove } from './codexWall';

const { execute, previewImpact } = vi.hoisted(() => ({ execute: vi.fn(), previewImpact: vi.fn() }));
vi.mock('../../engine/session', async orig => ({ ...(await orig<typeof import('../../engine/session')>()), execute, previewImpact }));

function node(id: string, type = 'IfcWall', start = [3, 0], end = [3, 5]): NodeDto {
  return { id, name: 'Private', type, parentId: 's', props: { start, end }, storeyId: 's', px: 0, py: 0, editable: true, module: 'architecture' };
}
const relation = (id: string, cls: string, relating: string, ...related: string[]): RelationDto => ({ id, class: cls, relating, related });
const doc: DocState = { path: '/confidential/home.lapin', canUndo: false, canRedo: false, undoLabel: null, redoLabel: null,
  nodeCount: 5, edgeCount: 3, dirty: false };
const trial = { changed: [node('A', 'IfcWall', [2.9, 0], [2.9, 5])], removed: [],
  impact: { elements: [{ id: 'A', type: 'IfcWall' }, { id: 'B', type: 'IfcWall' }, { id: 'D', type: 'IfcDoor' }] } };

beforeEach(() => {
  vi.resetAllMocks();
  usePending.setState({ n: 0 });
  const nodes = [node('A'), node('B', 'IfcWall', [3, 5], [7, 5]), node('C'), node('O', 'IfcOpeningElement'), node('D', 'IfcDoor')];
  const relations = [relation('j', 'IfcRelConnectsPathElements', 'B', 'A'), relation('f', 'IfcRelFillsElement', 'O', 'D'),
    relation('v', 'IfcRelVoidsElement', 'A', 'O')];
  useSession.setState({ connected: true, doc, version: 11, error: null, nodes: new Map(nodes.map(n => [n.id, n])),
    relations: new Map(relations.map(r => [r.id, r])) });
  select('A');
  previewImpact.mockResolvedValue(trial);
});
afterEach(clearWallPreview);

describe('Native wall proposal', () => {
  it('captures only one editable wall with bounded relation IDs, excluding names and paths', () => {
    const wall = captureWall()!;
    expect(wall).toMatchObject({ id: 'A', version: 11, storeyId: 's', joined: ['B'], joinedCount: 1,
      hosted: ['D'], hostedCount: 1, openingCount: 1, x1: 3, y1: 0, x2: 3, y2: 5 });
    expect(JSON.stringify(wall)).not.toMatch(/Private|confidential/);
    select('B', true);
    expect(captureWall()).toBeUndefined();
    select('D');
    expect(captureWall()).toBeUndefined();
    select('A');
    usePending.setState({ n: 1 });
    expect(captureWall()).toBeUndefined();
  });

  it('protects unmodified Studio drafts and versions even if opened with File > Open', () => {
    for (const suffix of ['versions/v1.lapin', 'runs/r/draft.lapin', 'runs/r/audit/initial/draft.lapin']) {
      useSession.setState({ doc: { ...doc, path: 'C:/studio/projects/p/' + suffix } });
      expect(captureWall()).toBeUndefined();
    }
    useSession.setState({ doc: { ...doc, path: 'C:/studio/projects/p/runs/r/working.lapin' } });
    expect(captureWall()?.id).toBe('A');
  });

  it('checks the exact same native edit on a copy and verifies the real diff even when execute returns null', async () => {
    const wall = captureWall()!;
    const args = { id: 'A', x1: 2.9, x2: 2.9, y1: 0, y2: 5, moveJoinedEnds: true };
    expect(await previewWallMove(wall, -100, 0)).toContain('1 面墙、1 个门窗');
    expect(previewImpact).toHaveBeenCalledWith('architecture.updateWall', args);
    expect(execute).not.toHaveBeenCalled();
    execute.mockImplementation(() => {
      const { nodes, relations } = useSession.getState();
      useSession.setState({ version: 12, nodes: new Map(nodes).set('A', trial.changed[0]).set('B', node('B', 'IfcWall', [2.9, 5], [7, 5])),
        relations: new Map(relations).set('new', relation('new', 'IfcRelConnectsPathElements', 'A', 'C')) });
      return null;
    });
    const report = await applyWallMove(wall, -100, 0);
    expect(report).toContain('相邻墙轴线变化 1/1，门窗宿主保留 1/1');
    expect(report).toContain('新增连接 C');
    expect(execute).toHaveBeenCalledWith('architecture.updateWall', args);
    await expect(applyWallMove(wall, -100, 0)).rejects.toThrow();
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('refuses a changed selection, a reopened document at the same path, or a stale revision', async () => {
    const wall = captureWall()!;
    await previewWallMove(wall, -100, 0);
    select('B');
    await expect(applyWallMove(wall, -100, 0)).rejects.toThrow();
    select('A');
    await expect(applyWallMove(wall, -100, 0)).rejects.toThrow();
    await previewWallMove(wall, -100, 0);
    useSession.setState({ doc: { ...doc } });
    await expect(applyWallMove(wall, -100, 0)).rejects.toThrow();
    const newer = captureWall()!;
    await previewWallMove(newer, -100, 0);
    useSession.setState({ version: 12 });
    await expect(applyWallMove(newer, -100, 0)).rejects.toThrow();
    expect(execute).not.toHaveBeenCalled();
  });

  it('rejects fabricated snapshots, invalid displacement, mismatched approval and cancelled previews', async () => {
    const wall = captureWall()!;
    await expect(previewWallMove({ ...wall }, -100, 0)).rejects.toThrow();
    for (const [x, y] of [[0, 0], [1, NaN], [Infinity, 0], [800, 800]]) await expect(previewWallMove(wall, x, y)).rejects.toThrow();
    expect(previewImpact).not.toHaveBeenCalled();
    await previewWallMove(wall, -100, 0);
    await expect(applyWallMove(wall, 100, 0)).rejects.toThrow();
    const late = previewWallMove(wall, -100, 0);
    clearWallPreview();
    await expect(late).rejects.toThrow();
    await expect(applyWallMove(wall, -100, 0)).rejects.toThrow();
    expect(execute).not.toHaveBeenCalled();
  });

  it('blocks removals, new diagnostics, failed previews and endpoints re-snapped by the engine', async () => {
    const wall = captureWall()!;
    for (const result of [null, { problem: 'rejected' }, { ...trial, removed: ['C'] },
      { ...trial, impact: { elements: [{ problem: 'collision' }] } }, { ...trial, changed: [node('A')] }]) {
      previewImpact.mockResolvedValueOnce(result);
      await expect(previewWallMove(wall, -100, 0)).rejects.toThrow();
      await expect(applyWallMove(wall, -100, 0)).rejects.toThrow();
    }
    expect(execute).not.toHaveBeenCalled();
  });

  it('does not report an edit when the engine refused it or no diff arrived', async () => {
    const wall = captureWall()!;
    await previewWallMove(wall, -100, 0);
    await expect(applyWallMove(wall, -100, 0)).rejects.toThrow(/无法确认/);
    await previewWallMove(wall, -100, 0);
    execute.mockImplementation(() => useSession.setState({ error: 'locked' }));
    await expect(applyWallMove(wall, -100, 0)).rejects.toThrow('locked');
  });
});
