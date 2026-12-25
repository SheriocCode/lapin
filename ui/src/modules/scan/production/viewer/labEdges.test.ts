import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { matchingPreview, useLabView, type LabPreview } from '../labView';
import { edgeLength, edgeTransform, pickEdge } from './labEdges';
import { Projection } from './projection';

const slab: LabPreview = {
  run: 'r1', key: 'S001', picking: true, top: -1.249821,
  outline: [[810004, 4300000], [810010, 4300000], [810010, 4300003], [810004, 4300003]],
};

describe('interactive experiment geometry', () => {
  it('transforms and picks the entire closed ring after zoom, pan and orbit', () => {
    const view = new Projection([810000, 4299999, -3, 810015, 4300005, 2]);
    view.size(900, 630);
    view.apply(view.framing(view.bounds, 'plan'));
    const check = () => {
      const { project } = edgeTransform(view, slab);
      slab.outline.forEach((p, i, ring) => {
        const q = ring[(i + 1) % ring.length];
        const mid = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
        const screen = view.screen(new Vector3(mid[0], mid[1], slab.top));
        expect(project(mid).x).toBeCloseTo(screen.x, 6);
        expect(project(mid).y).toBeCloseTo(screen.y, 6);
        expect(pickEdge(view, slab, screen)).toBe(i);
      });
    };
    check();
    const mid = edgeTransform(view, slab).project([810007, 4300000]);
    expect(pickEdge(view, slab, { ...mid, y: mid.y + 7 })).toBe(0);
    expect(pickEdge(view, slab, { ...mid, y: mid.y + 9 })).toBeUndefined();
    expect(pickEdge(view, { ...slab, picking: false }, mid)).toBeUndefined();
    expect(edgeLength(slab, 3)).toBe(3);
    view.apply(view.framing(view.bounds, 'iso'));
    view.pan(21, -40);
    view.zoom(1.2);
    view.orbit(48, 26);
    check();
    view.apply(view.framing(view.bounds, 'side'));
    expect(pickEdge(view, slab, edgeTransform(view, slab).project(slab.outline[0]))).toBeUndefined();
  });

  it('scopes the preview to a single draft and clears stale edges on a new trial', () => {
    const { show, pick } = useLabView.getState();
    const url = '/api/runs/r1/mesh.json';
    expect(matchingPreview(slab, url, 'S001')).toBe(slab);
    expect(matchingPreview(slab, url, 'S002')).toBeUndefined();
    expect(matchingPreview(slab, '/api/runs/r1/baseline/mesh.json', 'S001')).toBeUndefined();
    expect(matchingPreview(slab, '/api/runs/r2/mesh.json', 'S001')).toBeUndefined();
    show(slab);
    pick(0);
    expect(useLabView.getState().edge).toBe(0);
    show({ ...slab, key: 'W001', outline: [], picking: false });
    expect(useLabView.getState().edge).toBeUndefined();
    pick(0);
    expect(useLabView.getState().edge).toBeUndefined();
    show();
  });
});
