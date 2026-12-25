import { describe, expect, it } from 'vitest';
import { Triangle, Vector3 } from 'three';
import { decodeCloud } from './cloud';
import { hasSurface, hoverDistance, measureDeviation, Surface } from './deviation';
import type { Box, MeshElement } from '../types';
import { Projection } from './projection';

const bounds: Box = [-1,-1,-1, 3,3,2];
const surface: MeshElement = {
  key: 'S1', kind: 'slab', id: 'test',
  positions: [0,0,0, 2,0,0, 0,2,0], indices: [0,1,2], edges: [],
};

function samples(points: number[][]) {
  const data = new ArrayBuffer(points.length * 16);
  const floats = new Float32Array(data);
  points.forEach((p, i) => floats.set(p, i * 4));
  return decodeCloud(data);
}

describe('preview point-to-surface distances', () => {
  it('measures the finite face, edge and vertex on either side of the surface', () => {
    const s = new Surface(surface);
    expect(s.distance(new Vector3(0.3,0.2,0.5))).toBeCloseTo(0.5);
    expect(s.distance(new Vector3(0.3,0.2,-0.5))).toBeCloseTo(0.5);
    expect(s.distance(new Vector3(0.3,-0.4,0.3))).toBeCloseTo(0.5);
    expect(s.distance(new Vector3(3,0,0))).toBeCloseTo(1);
    expect(s.distance(new Vector3(1.5,1.5,0))).toBeCloseTo(Math.SQRT1_2);
    expect(s.distance(new Vector3(3,0,0), 0.5)).toBe(Infinity);
    expect(s.distance(new Vector3(3,0,0), 1)).toBe(1);
  });

  it('keeps openings empty and ignores degenerate faces', () => {
    const s = new Surface({ ...surface, positions: [...surface.positions, 0,4,0, 2,4,0, 0,6,0],
      indices: [0,1,2, 3,4,5, 1,1,1] });
    expect(s.distance(new Vector3(0,3,0))).toBeCloseTo(1);
    expect(hasSurface({ ...surface, positions: [], indices: [] })).toBe(false);
    expect(() => new Surface({ ...surface, indices: [0,0,0] })).toThrow('没有可测量的三角面');
  });

  it('matches exhaustive nearest-triangle queries across a multilevel index', () => {
    const positions: number[] = [];
    const triangles: Triangle[] = [];
    for (let i = 0; i < 48; i++) {
      const x = i % 7 * 3, y = Math.floor(i / 7) * 2, z = i % 5 + 0.1;
      const t = new Triangle(new Vector3(x,y,z), new Vector3(x+1.5,y,z+0.2), new Vector3(x,y+1,z-0.13));
      triangles.push(t);
      positions.push(...t.a.toArray(), ...t.b.toArray(), ...t.c.toArray());
    }
    const index = new Surface({ ...surface, positions, indices: [] });
    const nearest = new Vector3();
    for (let i = 0; i < 140; i++) {
      const q = new Vector3(i * 4.13 % 21, i * 1.77 % 14, i * 2.35 % 6);
      const d = Math.min(...triangles.map(t => t.closestPointToPoint(q, nearest).distanceTo(q)));
      expect(index.distance(q)).toBeCloseTo(d, 10);
      if (d > 1) expect(index.distance(q, 1)).toBe(Infinity);
      else expect(index.distance(q, 1)).toBeCloseTo(d, 10);
    }
  });

  it('restricts samples to the task box and four times the tolerance, preserving the original cloud', async () => {
    const input = samples([[0,0,0],[0.3,0.7,0.025],[0.3,0.7,-0.04],[0.3,0.7,0.13],[5,0,0]]);
    const saved = input.rgba.slice();
    const data = await measureDeviation(input, surface, bounds, 0.03, new AbortController().signal);
    expect(data.sourceCount).toBe(4);
    expect(data.cloud.count).toBe(3);
    expect(data.within).toBe(2);
    expect(data.distances[2]).toBeCloseTo(0.04);
    expect(data.cloud.rgba[12]).not.toBe(data.cloud.rgba[44]);
    expect(input.rgba).toEqual(saved);
    const v = new Projection(bounds);
    v.size(800, 600);
    v.apply(v.framing(bounds,'plan'));
    expect(hoverDistance(data, v, v.screen(new Vector3(0.3,0.7,0)), 3)).toBeCloseTo(0.025);
    expect(hoverDistance(data, v, { x: 0,y: 0 }, 3)).toBeUndefined();
  });

  it('allows empty distance bands and cancels calculations when the selection changes', async () => {
    const input = samples([[1,1,0.9]]);
    const controller = new AbortController();
    const data = await measureDeviation(input, surface, bounds, 0.03, controller.signal);
    expect(data.cloud.count).toBe(0);
    controller.abort();
    await expect(measureDeviation(input, surface, bounds, 0.03, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });
});
