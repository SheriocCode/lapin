import { Box3, Triangle, Vector3 } from 'three';
import type { Box, MeshElement } from '../types';
import type { Cloud } from './cloud';
import type { Projection, XY } from './projection';

type Face = { tri: Triangle; center: Vector3; bounds: Box3 };
type Node = { bounds: Box3 } & (
  { faces: Face[] } | { left: Node; right: Node }
);
export interface Deviation {
  /** Only the preview points in the displayed distance band, never the full LAS. */
  cloud: Cloud;
  distances: Float32Array;
  sourceCount: number;
  within: number;
  tolerance: number;
  radius: number;
}

export function hasSurface(element?: MeshElement) {
  return !!element && element.positions?.length >= 9 && (element.indices?.length >= 3 || element.positions.length % 9 === 0);
}

function split(faces: Face[]): Node {
  const bounds = new Box3();
  for (const { tri } of faces) bounds.expandByPoint(tri.a).expandByPoint(tri.b).expandByPoint(tri.c);
  if (faces.length <= 6) return { bounds, faces };
  const size = bounds.getSize(new Vector3());
  const axis = size.x >= size.y && size.x >= size.z ? 'x' : size.y > size.z ? 'y' : 'z';
  faces.sort((a, b) => a.center[axis] - b.center[axis]);
  const mid = faces.length >> 1;
  return { bounds, left: split(faces.slice(0, mid)), right: split(faces.slice(mid)) };
}

function distanceSquared(p: Vector3, { min, max }: Box3) {
  const dx = p.x < min.x ? min.x - p.x : p.x > max.x ? p.x - max.x : 0;
  const dy = p.y < min.y ? min.y - p.y : p.y > max.y ? p.y - max.y : 0;
  const dz = p.z < min.z ? min.z - p.z : p.z > max.z ? p.z - max.z : 0;
  return dx * dx + dy * dy + dz * dz;
}

/** Nearest point on the actual finite triangles, including their edges and
 * vertices. Unlike a plane or a box, the index leaves openings empty. */
export class Surface {
  private readonly index: Node;
  private readonly closest = new Vector3();

  constructor({ positions, indices }: MeshElement) {
    const n = indices?.length || positions.length / 3;
    const vertex = (i: number) => new Vector3().fromArray(positions, 3 * (indices?.length ? indices[i] : i));
    const faces: Face[] = [];
    for (let i = 0; i + 2 < n; i += 3) {
      const tri = new Triangle(vertex(i), vertex(i+1), vertex(i+2));
      if (tri.getArea() > 1e-14) faces.push({
        tri, center: tri.getMidpoint(new Vector3()), bounds: new Box3().setFromPoints([tri.a, tri.b, tri.c]),
      });
    }
    if (!faces.length) throw new Error('这个构件没有可测量的三角面');
    this.index = split(faces);
  }

  private visit(node: Node, point: Vector3, limit: number): number {
    if ('faces' in node) {
      for (const { tri, bounds } of node.faces) {
        if (distanceSquared(point, bounds) >= limit) continue;
        tri.closestPointToPoint(point, this.closest);
        limit = Math.min(limit, point.distanceToSquared(this.closest));
      }
      return limit;
    }
    const dl = distanceSquared(point, node.left.bounds);
    const dr = distanceSquared(point, node.right.bounds);
    if (dl <= dr) {
      if (dl < limit) limit = this.visit(node.left, point, limit);
      if (dr < limit) limit = this.visit(node.right, point, limit);
    } else {
      if (dr < limit) limit = this.visit(node.right, point, limit);
      if (dl < limit) limit = this.visit(node.left, point, limit);
    }
    return limit;
  }

  private readonly query = new Vector3();

  distanceAt(x: number, y: number, z: number, radius = Infinity) {
    return this.distance(this.query.set(x, y, z), radius);
  }

  distance(point: Vector3, radius = Infinity) {
    const max2 = radius * radius;
    if (distanceSquared(point, this.index.bounds) > max2) return Infinity;
    const d = this.visit(this.index, point, max2 + Number.EPSILON * Math.max(1, max2));
    return d > max2 ? Infinity : Math.sqrt(d);
  }
}

// The step at one tolerance makes the reference explicit even at low contrast.
// The first segment represents [0, tolerance], the next two continue to 4×.
export const distanceStops = ['#3ca5ff', '#67edc0', '#ffd76c', '#ff9852', '#f35d77'];
const channels = distanceStops.map(color => [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16)));

function paint(rgba: Uint8Array, offset: number, ratio: number) {
  const a = ratio <= 1 ? 0 : ratio <= 2 ? 2 : 3;
  const t = a === 0 ? ratio : a === 2 ? ratio - 1 : (ratio - 2) / 2;
  for (let k = 0; k < 3; k++) {
    rgba[offset+k] = Math.round(channels[a][k] * (1-t) + channels[a+1][k] * t);
  }
  rgba[offset+3] = 255;
}

/** Scan the same source sample that is drawn in the viewer. Yield in short
 * slices so a user can orbit, change selection or cancel a large slab. */
export async function measureDeviation(source: Cloud, element: MeshElement, box: Box, tolerance: number,
  signal: AbortSignal, report?: (percent: number) => void): Promise<Deviation> {
  signal.throwIfAborted();
  if (!Number.isFinite(tolerance) || tolerance <= 0) throw new Error('偏差参考值必须大于零');
  const surface = new Surface(element);
  const radius = tolerance * 4;
  const point = new Vector3();
  const ids = new Uint32Array(source.count);
  const dist = new Float32Array(source.count);
  const p = source.xyz;
  let count = 0, within = 0, sourceCount = 0;
  const scheduler = (globalThis as typeof globalThis & { scheduler?: { yield?(): Promise<void> } }).scheduler;
  let next = performance.now() + 5, nextReport = next + 120;
  const checkpoint = async (progress: number) => {
    if (performance.now() >= nextReport) {
      report?.(Math.floor(100 * progress));
      nextReport = performance.now() + 100;
    }
    await (scheduler?.yield?.() ?? new Promise(resolve => setTimeout(resolve, 0)));
    signal.throwIfAborted();
    next = performance.now() + 5;
  };
  for (let i = 0; i < source.count; i++) {
    if ((i & 511) === 0 && performance.now() > next) await checkpoint(0.97 * i / source.count);
    const j = i * 4;
    if (p[j] < box[0] || p[j] > box[3] || p[j+1] < box[1] || p[j+1] > box[4] ||
      p[j+2] < box[2] || p[j+2] > box[5]) continue;
    sourceCount++;
    const d = surface.distance(point.fromArray(p, j), radius);
    if (!Number.isFinite(d)) continue;
    if (d <= tolerance) within++;
    ids[count] = j;
    dist[count++] = d;
  }
  const raw = new ArrayBuffer(count * 16);
  const xyz = new Float32Array(raw), rgba = new Uint8Array(raw);
  for (let i = 0; i < count; i++) {
    if ((i & 4095) === 0 && performance.now() > next) await checkpoint(0.97 + 0.03 * i / count);
    const j = ids[i], k = i * 4;
    xyz[k] = p[j]; xyz[k+1] = p[j+1]; xyz[k+2] = p[j+2];
    paint(rgba, i * 16 + 12, dist[i] / tolerance);
  }
  return {
    cloud: { ...source, xyz, rgba, count }, distances: dist.slice(0, count),
    sourceCount, within, tolerance, radius,
  };
}

/** Read the frontmost displayed sample under the cursor, falling back to a
 * nearby point within 5 screen pixels for sparse scans. */
export function hoverDistance(data: Deviation, view: Projection, at: XY, size: number) {
  const { right, up, normal, pixels, width, height, pose: { target } } = view;
  const points = data.cloud.xyz;
  let best = 26, depth = -Infinity, value: number | undefined;
  for (let i = 0; i < points.length; i += 4) {
    const dx = points[i] - target.x, dy = points[i+1] - target.y;
    const u = width / 2 + (dx * right.x + dy * right.y) * pixels - at.x;
    if (u > 5 || u < -5) continue;
    const dz = points[i+2] - target.z;
    const v = height / 2 - (dx * up.x + dy * up.y + dz * up.z) * pixels - at.y;
    const r2 = u*u + v*v;
    if (r2 > 25) continue;
    const score = r2 <= size*size/4 ? 0 : r2;
    const d = dx * normal.x + dy * normal.y + dz * normal.z;
    if (score < best || (score === best && d > depth)) {
      best = score;
      depth = d;
      value = data.distances[i/4];
    }
  }
  return value;
}
