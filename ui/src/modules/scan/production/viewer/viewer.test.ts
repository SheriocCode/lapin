import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import type { Box } from '../types';
import { decodeCloud, suggestedCut } from './cloud';
import { corners, lengthLabel, localFrame, Projection, type View } from './projection';
import { ModelLayer, sectionEdges } from './models';

const bounds: Box = [-50, -80, -10, 60, 70, 40];
const band: Box = [-16, -8, -1.4, 6, 8, 2.4];

function frame(view: View) {
  const v = new Projection(bounds);
  v.size(940, 625);
  v.apply(v.framing(band, view));
  return v;
}

describe('studio viewport', () => {
  it('centres a room smaller than the suggested task, preserving its original box and heights', () => {
    const proposed: Box = [0,0,-0.3, 12,12,3.7];
    const room: Box = [0,0,0, 4,5,3];
    expect(localFrame(proposed, room)).toEqual([0,0,-0.3, 4,5,3.7]);
    expect(proposed).toEqual([0,0,-0.3, 12,12,3.7]);
    expect(localFrame(band, bounds)).toEqual(band);
    expect(localFrame([-8,-8,0, -2,-2,2], room)).toEqual([-8,-8,0, -2,-2,2]);
  });
  it.each(['iso', 'plan', 'front', 'side'] as const)('frames the whole region in the %s view', mode => {
    const v = frame(mode);
    expect(v.isPlan).toBe(mode === 'plan');
    for (const p of corners(band)) {
      const { x, y } = v.screen(p);
      const ndc = p.clone().project(v.camera);
      expect(x).toBeCloseTo((ndc.x + 1) * v.width / 2);
      expect(y).toBeCloseTo((1 - ndc.y) * v.height / 2);
      expect(x).toBeGreaterThanOrEqual(48);
      expect(y).toBeGreaterThanOrEqual(62);
      expect(x).toBeLessThanOrEqual(v.width - 48);
      expect(y).toBeLessThanOrEqual(v.height - 62);
    }
  });

  it('orbits around the selected component and keeps its projection fixed', () => {
    const v = frame('iso'), pivot = new Vector3(-4, 3, -1);
    const before = v.screen(pivot);
    v.orbit(44, 21, pivot);
    expect(v.screen(pivot).x).toBeCloseTo(before.x, 7);
    expect(v.screen(pivot).y).toBeCloseTo(before.y, 7);
  });

  it('displays metric distances with Lapin precision down to submillimetres', () => {
    expect(lengthLabel(0.0456)).toBe('45.6 mm');
    expect(lengthLabel(0.35)).toBe('35 cm');
    expect(lengthLabel(12)).toBe('12 m');
  });

  it('zoom keeps the cursor point fixed, crop clamps XY and preserves the floor', () => {
    const v = frame('plan');
    const p = { x: 247, y: 463 }, onPlane = v.plane(p);
    v.zoom(1.7, p);
    expect(v.plane(p).distanceTo(onPlane)).toBeLessThan(1e-9);
    const a = v.screen(new Vector3(-5, 8, 0));
    const b = v.screen(new Vector3(bounds[0] - 6, 12, 0));
    const picked = v.selection(a, b, band);
    expect(picked?.[0]).toBe(bounds[0]);
    expect(picked?.[1]).toBeCloseTo(8);
    expect(picked?.[2]).toBe(band[2]);
    expect(picked?.[5]).toBe(band[5]);
    expect(v.selection(b, b, band)).toBeNull();
  });

  it('uses the actual floor and ceiling surfaces, ignoring sparse outliers', () => {
    const b = new ArrayBuffer(16000), xyz = new Float32Array(b), channels = new Uint8Array(b);
    for (let i = 0; i < 1000; i++) {
      xyz[i * 4] = -2;
      xyz[i * 4 + 2] = i < 500 ? -1 : i < 985 ? 2.0 : 33;
      channels[i * 16 + 15] = 90;
    }
    const cloud = decodeCloud(b);
    expect(cloud.count).toBe(1000);
    const cut = suggestedCut(cloud, band)!;
    expect(cut).toBeLessThan(2.0);
    expect(cut).toBeGreaterThan(0.9);
    expect(suggestedCut(cloud, bounds)).toBeNull();
    expect(() => decodeCloud(b.slice(0, 121))).toThrow();
    xyz[3] = Number.NaN; // The fourth lane is packed RGBA bytes, not another float.
    expect(decodeCloud(b).count).toBe(1000);
    xyz[1] = Number.NaN;
    expect(() => decodeCloud(b)).toThrow();
  });

  it('can pick and clip an opening with measured edges but no solid mesh', () => {
    const layer = new ModelLayer(), v = frame('plan');
    const p = new Vector3(-8, 0, 0).project(v.camera);
    layer.set([{ key: 'O1', id: 'abc', kind: 'opening', positions: [], indices: [],
      edges: [-8.4, -0.1, -1, -8.4, -0.1, 1.1, -7.6, 0.1, -1, -7.6, 0.1, 1.1] }]);
    expect(layer.hit(p.x, p.y, v.camera, null)).toBe('O1');
    expect(layer.hit(p.x, p.y, v.camera, -1.1)).toBeUndefined();
    layer.dispose();
    expect(layer.bodies.size).toBe(0);
  });

  it('traces the intersected surfaces, leaving empty openings unbridged', () => {
    const element = { key: 'W1', id: 'a', kind: 'wall', edges: [],
      positions: [0,0,0, 2,0,0, 0,0,2, 4,0,0, 6,0,0, 4,0,2],
      indices: [0,1,2, 3,4,5] };
    expect(sectionEdges(element, 1)).toEqual([1,0,1, 0,0,1, 5,0,1, 4,0,1]);
    expect(sectionEdges({ ...element, indices: [] }, 1)).toEqual(sectionEdges(element, 1));
    expect(sectionEdges(element, 2)).toHaveLength(0);
    expect(sectionEdges(element, -1)).toHaveLength(0);
  });
});
