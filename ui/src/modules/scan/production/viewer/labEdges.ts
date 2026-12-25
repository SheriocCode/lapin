import { Vector3 } from 'three';
import type { LabPreview } from '../labView';
import { clamp, type Projection, type XY } from './projection';

/** Orthographic projection of a single horizontal plane, shared by picking and SVG.
 * Keep vertices near a local origin to retain drawing precision on surveyed sites. */
export function edgeTransform(view: Projection, lab: LabPreview) {
  const [ox, oy] = lab.outline[0];
  const { x, y } = view.screen(new Vector3(ox, oy, lab.top));
  const { right, up, pixels } = view;
  const a = right.x * pixels, b = -up.x * pixels, c = right.y * pixels, d = -up.y * pixels;
  return {
    matrix: 'matrix(' + [a, b, c, d, x, y].join(' ') + ')',
    project: ([u, v]: number[]) => ({ x: x + a * (u - ox) + c * (v - oy), y: y + b * (u - ox) + d * (v - oy) }),
  };
}

export function pickEdge(view: Projection, lab: LabPreview, at: XY, radius = 8): number | undefined {
  // In an elevation, opposite sides project to the very same line.
  if (!lab.picking || lab.outline.length < 3 || Math.abs(view.normal.z) < 0.01) return;
  const { project } = edgeTransform(view, lab);
  const vertices = lab.outline.map(project);
  let best = radius * radius, edge: number | undefined;
  for (let i = 0; i < vertices.length; i++) {
    const a = vertices[i], b = vertices[(i + 1) % vertices.length];
    const dx = b.x - a.x, dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    if (len2 < 1e-8) continue;
    const u = at.x - a.x, v = at.y - a.y;
    const t = clamp((u * dx + v * dy) / len2, 0, 1);
    const distance = (u - t * dx) ** 2 + (v - t * dy) ** 2;
    if (distance < best) { best = distance; edge = i; }
  }
  return edge;
}

export function edgeLength(lab: LabPreview, index: number) {
  const [x, y] = lab.outline[index], [u, v] = lab.outline[(index + 1) % lab.outline.length];
  return Math.hypot(u - x, v - y);
}
