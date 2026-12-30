import { MIN_SIZE, moveFace, type FaceKey, type SectionBox, type Triple } from './sectionBox';

export type Axis = 0 | 1 | 2;
export const AXES = ['X', 'Y', 'Z'] as const;
export type Range = readonly [number, number];
export const widthOf = (b: SectionBox, k: Axis) => b.max[k] - b.min[k];

export function withRange(b: SectionBox, k: Axis, lo: number, hi: number): SectionBox {
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) return b;
  const min: Triple = [...b.min], max: Triple = [...b.max];
  min[k] = lo;
  max[k] = Math.max(lo + MIN_SIZE, hi);
  return { ...b, min, max };
}

/** Shift in local coordinates. Stop as a unit at the end of a slider. */
export function shiftSlice(b: SectionBox, k: Axis, distance: number, span?: Range) {
  const delta = span ? Math.max(span[0] - b.min[k], Math.min(distance, span[1] - b.max[k])) : distance;
  return withRange(b, k, b.min[k] + delta, b.max[k] + delta);
}

export function resizeSlice(b: SectionBox, k: Axis, size: number, span?: Range) {
  const width = Math.max(MIN_SIZE, span ? Math.min(size, span[1] - span[0]) : size);
  let lo = (b.min[k] + b.max[k] - width) / 2;
  if (span) lo = Math.max(span[0], Math.min(lo, span[1] - width));
  return withRange(b, k, lo, lo + width);
}

export type Grip = 'min' | 'max' | 'move';
export function slide(b: SectionBox, k: Axis, grip: Grip, delta: number, span: Range) {
  if (grip === 'move') return shiftSlice(b, k, delta, span);
  const face = (AXES[k].toLowerCase() + (grip === 'min' ? '0' : '1')) as FaceKey;
  return moveFace(b, face, Math.min(span[1], Math.max(span[0], b[grip][k] + delta)));
}

/** Highest storey has no successor. Use the visible data top, never a guessed storey height. */
export function storeyRange(base: number, levels: number[], top: number): Range | null {
  const next = levels.filter(z => z > base).sort((a, b) => a - b)[0] ?? top;
  return next >= base + MIN_SIZE ? [base, next] : null;
}

/** A rotated box is expressed in its own horizontal axes. */
export function localBounds(lo: Triple, hi: Triple, rot: number, pad = 0.5): SectionBox {
  const c = Math.cos(rot), s = Math.sin(rot);
  const x = (hi[0] + lo[0]) / 2, y = (hi[1] + lo[1]) / 2;
  const dx = (hi[0] - lo[0]) / 2, dy = (hi[1] - lo[1]) / 2;
  const cx = c*x + s*y, cy = c*y - s*x;
  const rx = Math.abs(c)*dx + Math.abs(s)*dy + pad, ry = Math.abs(s)*dx + Math.abs(c)*dy + pad;
  return { min: [cx-rx, cy-ry, lo[2]-pad], max: [cx+rx, cy+ry, hi[2]+pad], ...(rot ? { rot } : {}) };
}
