import { Vector3 } from 'three';
import { clipSegment, screenRect } from '@lapin/viewport/screenClip';
import type { Box } from '../types';
import { heightPalette, heightRange, type Display, type Cloud } from './cloud';
import { styleOf, type Markers, type ModelLayer } from './models';
import { clamp, type Projection } from './projection';

const colors = heightPalette();

/** Orthographic point projection for machines without WebGL2. No synthetic preview. */
function drawCloud(ctx: CanvasRenderingContext2D, view: Projection, box: Box, data: Cloud, display: Display, moving: boolean, colorBox: Box) {
  const { width, height, right, up, normal, pixels } = view;
  const { target } = view.pose;
  const image = ctx.createImageData(width, height);
  const depth = new Float32Array(width * height).fill(-Infinity);
  const [x0, y0, z0, x1, y1, z1] = box;
  const top = Math.min(display.ceiling ?? Infinity, z1);
  const [low, high] = heightRange(colorBox, data);
  const { rgba, xyz, count } = data;
  const [i0, i1] = data.intensity;
  const step = moving ? Math.ceil(count / 110000) : 1;
  const size = Math.round(display.size);
  for (let i = 0; i < count; i += step) {
    const x = xyz[4*i], y = xyz[4*i+1], z = xyz[4*i+2];
    if (x < x0 || x > x1 || y < y0 || y > y1 || z < z0 || z > top) continue;
    const dx = x - target.x, dy = y - target.y, dz = z - target.z;
    const u = Math.floor(width / 2 + (dx * right.x + dy * right.y) * pixels);
    const v = Math.floor(height / 2 - (dx * up.x + dy * up.y + dz * up.z) * pixels);
    if (u < 0 || v < 0 || u >= width || v >= height) continue;
    const d = dx * normal.x + dy * normal.y + dz * normal.z;
    if (d <= depth[u + width * v]) continue;
    const idx = i * 16 + 12;
    let r: number, g: number, b: number;
    if (display.color === 'rgb') {
      r = rgba[idx]; g = rgba[idx+1]; b = rgba[idx+2];
    } else if (display.color === 'intensity') {
      r = g = b = 51 + 204 * Math.sqrt(clamp((rgba[idx+3] / 255 - i0) / (i1 - i0), 0, 1));
    } else if (display.color === 'mono') {
      r = 199; g = 219; b = 229;
    } else {
      const k = Math.trunc(255 * clamp((z - low) / (high - low), 0, 1)) * 3;
      r = colors[k]; g = colors[k+1]; b = colors[k+2];
    }
    for (let oy = 0; oy < size && v+oy < height; oy++) {
      for (let ox = 0; ox < size && u+ox < width; ox++) {
        const p = u+ox + width*(v+oy);
        if (d <= depth[p]) continue;
        depth[p] = d;
        image.data[p * 4] = r;
        image.data[p * 4 + 1] = g;
        image.data[p * 4 + 2] = b;
        image.data[p * 4 + 3] = display.opacity * 255;
      }
    }
  }
  ctx.putImageData(image, 0, 0);
}

export function drawSoftware(ctx: CanvasRenderingContext2D, view: Projection, box: Box, display: Display,
  layer: ModelLayer, marks: Markers, cloud: Cloud | undefined, moving: boolean, colorBox: Box,
) {
  ctx.clearRect(0, 0, view.width, view.height);
  if (cloud && display.mode !== 'model') drawCloud(ctx, view, box, cloud, display, moving, colorBox);
  if (display.mode === 'cloud') return;
  // Feature edges retain holes in a section. Intersect crossing edges with the
  // same cut used for points, rather than drawing a misleading closed volume.
  const plane = display.ceiling ?? Infinity;
  const clip = screenRect(view.width, view.height, 3);
  const sorted = [...layer.bodies.values()].sort((a, b) =>
    Number(a.element.key === marks.selected) - Number(b.element.key === marks.selected));
  for (const { element, edges } of sorted) {
    if (display.isolated && element.key !== display.isolated) continue;
    const { fill, excluded, strong } = styleOf(element, display, marks);
    if (!edges?.length) continue;
    ctx.beginPath();
    const p = new Vector3(), q = new Vector3();
    for (let i = 0; i < edges.length; i += 6) {
      p.fromArray(edges, i); q.fromArray(edges, i+3);
      if (p.z > plane && q.z > plane) continue;
      if (p.z > plane) p.lerp(q, (plane - p.z) / (q.z - p.z));
      if (q.z > plane) q.lerp(p, (plane - q.z) / (p.z - q.z));
      const segment = clipSegment(view.screen(p), view.screen(q), clip, excluded ? 8 : 0);
      if (!segment) continue;
      const [a, b] = segment;
      ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
    }
    ctx.setLineDash(excluded ? [4, 4] : []);
    ctx.strokeStyle = fill;
    ctx.lineWidth = strong && !display.deviation ? 2.4 : 1.1;
    ctx.globalAlpha = display.deviation ? 0.63 : strong ? 1 : 0.88;
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  ctx.setLineDash([]);
}
