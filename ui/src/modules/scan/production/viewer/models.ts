import * as THREE from 'three';
import type { Box, MeshElement } from '../types';
import type { Display } from './cloud';

export type Markers = {
  selected?: string;
  hover?: string;
  issues: Set<string>;
  excluded: Set<string>;
};

export const swatches = {
  existing: '#8d99a7',
  new: '#c0d8e4',
  issue: '#f2b85c',
  selected: '#58efd0',
  excluded: '#f58f8f',
};

export const classes: Record<string, string> = {
  wall: '墙', slab: '楼板', door: '门', window: '窗', opening: '洞口', column: '柱', beam: '梁',
};

function materialOf(kind: string) {
  if (kind === 'slab') return '#7c96a1';
  if (kind === 'window') return '#8ab9f4';
  if (kind === 'door') return '#92c9e5';
  if (kind === 'column' || kind === 'beam') return '#a9b8dd';
  return swatches.new;
}

export type Body = {
  element: MeshElement;
  solid: THREE.Mesh<THREE.BufferGeometry, THREE.MeshLambertMaterial>;
  lines: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  edges: number[];
  box: Box;
  /** Edge-only openings need a hit surface inside their measured box. */
  opening?: THREE.Mesh<THREE.BoxGeometry, THREE.MeshBasicMaterial>;
};

function bodyOf(element: MeshElement): Body | undefined {
  const { positions = [], indices = [], edges = [] } = element;
  if (positions.length % 3 || indices.length % 3 || edges.length % 6
    || !positions.every(Number.isFinite) || !edges.every(Number.isFinite)
    || indices.some(i => !Number.isInteger(i) || i < 0 || i >= positions.length / 3)) {
    throw new Error('构件几何数据不完整');
  }
  if (!positions.length && !edges.length) return;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  if (indices.length) geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const solid = new THREE.Mesh(geometry, new THREE.MeshLambertMaterial({
    side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, flatShading: true,
  }));
  const features = new THREE.BufferGeometry();
  features.setAttribute('position', new THREE.Float32BufferAttribute(edges, 3));
  const lines = new THREE.LineSegments(features, new THREE.LineBasicMaterial({ transparent: true }));
  const bounds = new THREE.Box3().setFromBufferAttribute((positions.length ? geometry : features).getAttribute('position') as THREE.BufferAttribute);
  const { min, max } = bounds;
  const box: Box = [min.x, min.y, min.z, max.x, max.y, max.z];
  const body: Body = { element, solid, lines, box, edges };
  if (!positions.length) {
    const size = bounds.getSize(new THREE.Vector3());
    const target = new THREE.Mesh(
      new THREE.BoxGeometry(Math.max(0.01, size.x), Math.max(0.01, size.y), Math.max(0.01, size.z)),
      new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
    );
    target.position.copy(bounds.getCenter(new THREE.Vector3()));
    target.updateMatrixWorld();
    body.opening = target;
  }
  return body;
}

/** Trace the real surface through a horizontal slice. Keeping individual segments
 * preserves door and window gaps, including meshes made from separate solids. */
export function sectionEdges({ positions: p, indices }: MeshElement, z: number): number[] {
  const out: number[] = [];
  const n = indices?.length || p.length / 3;
  const offset = (i: number) => 3 * (indices?.length ? indices[i] : i);
  for (let i = 0; i + 2 < n; i += 3) {
    const start = out.length;
    for (let j = 0; j < 3; j++) {
      const a = offset(i + j), b = offset(i + (j + 1) % 3);
      const za = p[a + 2], zb = p[b + 2];
      if ((za > z) === (zb > z)) continue;
      const t = (z - za) / (zb - za);
      out.push(p[a] + (p[b] - p[a]) * t, p[a + 1] + (p[b + 1] - p[a + 1]) * t, z);
    }
    if (out.length !== start && out[start] === out[start + 3] && out[start + 1] === out[start + 4]) out.length = start;
  }
  return out;
}

function section(body: Body, z: number | null) {
  const { element, box, lines } = body;
  const edges = element.edges ?? [];
  const crossing = z != null && element.positions?.length && box[2] < z && z < box[5];
  if (!crossing && edges === body.edges) return;
  body.edges = crossing ? edges.concat(sectionEdges(element, z)) : edges;
  // A small depth bias keeps a contour on the cut plane visible at float32 precision.
  const attr = new THREE.Float32BufferAttribute(body.edges, 3);
  if (z != null) {
    for (let i = edges.length / 3; i < attr.count; i++) attr.setZ(i, z - 0.0001);
  }
  lines.geometry.dispose();
  lines.geometry = new THREE.BufferGeometry().setAttribute('position', attr);
}

export function styleOf(element: MeshElement, display: Display, marks: Markers) {
  const { key, kind, previous } = element;
  const selected = key === marks.selected;
  const hover = key === marks.hover;
  const issue = display.showIssues && marks.issues.has(key);
  const excluded = marks.excluded.has(key);
  const strong = selected || hover;
  if (display.deviation) return { fill: '#a1aebb', stroke: '#dbe4ed', strong, excluded: false };
  const base = previous ? swatches.existing : materialOf(kind);
  const fill = selected ? swatches.selected : excluded ? swatches.excluded : hover ? '#bffff1' : issue ? swatches.issue : base;
  const stroke = excluded ? swatches.excluded : strong ? '#adffed' : issue ? '#ffd692' :
    kind === 'opening' ? '#97d8da' : display.mode === 'overlay' ? '#cbe4e8' : '#28343b';
  return { fill, stroke, strong, excluded };
}

function free(o: THREE.Mesh | THREE.LineSegments) {
  o.removeFromParent();
  o.geometry.dispose();
  if (o.material instanceof THREE.Material) o.material.dispose();
}

export class ModelLayer {
  readonly group = new THREE.Group();
  readonly bodies = new Map<string, Body>();
  private readonly raycaster = new THREE.Raycaster();
  private isolated?: string;
  private sectionZ: number | null = null;

  set(elements: MeshElement[]) {
    this.dispose();
    try {
      for (const e of elements) {
        if (!e.key || this.bodies.has(e.key)) throw new Error('构件标识重复或缺失');
        const body = bodyOf(e);
        if (!body) continue;
        this.bodies.set(e.key, body);
        if (e.positions?.length) this.group.add(body.solid);
        this.group.add(body.lines);
      }
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  style(display: Display, marks: Markers) {
    this.isolated = display.isolated;
    this.group.visible = display.mode !== 'cloud';
    if (!this.group.visible) return;
    if (display.ceiling !== this.sectionZ) {
      this.sectionZ = display.ceiling;
      for (const body of this.bodies.values()) section(body, this.sectionZ);
    }
    for (const { element, solid, lines } of this.bodies.values()) {
      const { fill, stroke, strong, excluded } = styleOf(element, display, marks);
      solid.material.color.set(fill);
      solid.material.emissive.set(fill).multiplyScalar(strong ? 0.26 : 0.045);
      // Reveal both measured faces of a selected wall. Opaque geometry would
      // hide points just behind the surface and bias visual inspection.
      if (solid.material.transparent !== !!display.deviation) {
        solid.material.transparent = !!display.deviation;
        solid.material.depthWrite = !display.deviation;
        solid.material.opacity = display.deviation ? 0.12 : 1;
        solid.material.needsUpdate = true;
      }
      lines.visible = !this.isolated || this.isolated === element.key;
      solid.visible = lines.visible && (!excluded || strong);
      lines.material.color.set(stroke);
      lines.material.opacity = display.deviation ? 0.56 : strong ? 0.96 : excluded ? 0.54 : display.mode === 'overlay' ? 0.74 : 0.55;
      lines.material.depthTest = !strong && !excluded;
      lines.material.depthWrite = false;
      lines.renderOrder = strong ? 5 : 4;
    }
  }

  hit(x: number, y: number, camera: THREE.Camera, ceiling: number | null): string | undefined {
    if (!this.group.visible) return;
    this.raycaster.setFromCamera(new THREE.Vector2(x, y), camera);
    let nearest = Infinity, key: string | undefined;
    for (const { element, solid, opening, box } of this.bodies.values()) {
      if (this.isolated && this.isolated !== element.key) continue;
      if (ceiling != null && box[2] > ceiling) continue;
      const intersects = this.raycaster.intersectObject(opening ?? solid, false);
      for (const { point, distance } of intersects) {
        if (distance < nearest && (ceiling == null || point.z <= ceiling)) {
          key = element.key;
          nearest = distance;
        }
      }
    }
    return key;
  }

  dispose() {
    for (const { solid, lines, opening } of this.bodies.values()) {
      free(solid);
      free(lines);
      if (opening) free(opening);
    }
    this.bodies.clear();
    this.sectionZ = null;
  }
}
