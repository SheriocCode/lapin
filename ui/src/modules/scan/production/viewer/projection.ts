import { OrthographicCamera, Vector3 } from 'three';
import { lengthText } from '@lapin/engine/unitsStore';
import { STANDARD, poseOf, type Vec3 } from '@lapin/viewport/camera';
import { closeOrbitFactor, orbitAbout, orbitAngles, orthoZoomShift } from '@lapin/viewport/navigate3d';
import type { Box } from '../types';

export type View = 'iso' | 'plan' | 'front' | 'side';
export type XY = { x: number; y: number };
export type Pose = { target: Vector3; yaw: number; pitch: number; span: number };

export const clamp = (n: number, a: number, b: number) => Math.max(a, Math.min(b, n));

/** Stable keys keep a re-fetched job from moving a user's camera. */
export const boxKey = (b: Box) => b.join(',');
export const mid = (b: Box) => new Vector3((b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2);
export const validBox = (b: Box) => b.length === 6 && b.every(Number.isFinite) && b[0] < b[3] && b[1] < b[4] && b[2] <= b[5];
export const corners = (b: Box) => Array.from({ length: 8 }, (_, i) => new Vector3(b[i & 1 ? 3 : 0], b[i & 2 ? 4 : 1], b[i & 4 ? 5 : 2]));

/** Task proposals can extend past a small scan. Fit the measured part without
 * changing its requested coordinates, editing handles or vertical limits. */
export function localFrame(box: Box, bounds: Box): Box {
  const frame: Box = [...box];
  for (const i of [0, 1]) {
    if (box[i+3] - box[i] <= (bounds[i+3] - bounds[i]) * 1.1) continue;
    frame[i] = Math.max(box[i], bounds[i]);
    frame[i+3] = Math.min(box[i+3], bounds[i+3]);
  }
  return validBox(frame) ? frame : box;
}

export function angles(view: View, b: Box) {
  if (view !== 'iso') {
    const pose = view === 'plan' ? STANDARD.plan : view === 'front' ? STANDARD.S : STANDARD.E;
    // Lapin stores the look direction; the orbit below stores the eye direction.
    // An exact pole keeps the crop rectangular when translated to project XY.
    return { yaw: pose.azimuth - Math.PI / 2, pitch: view === 'plan' ? Math.PI / 2 : -pose.pitch };
  }
  const wide = b[3] - b[0] >= b[4] - b[1];
  return { yaw: (wide ? -30 : -60) * Math.PI / 180, pitch: 34 * Math.PI / 180 };
}

export const scaleLength = (metres: number) => {
  const unit = Math.pow(10, Math.floor(Math.log10(metres)));
  const v = metres / unit;
  return (v >= 5 ? 5 : v >= 2 ? 2 : 1) * unit;
};

export function lengthLabel(metres: number) {
  return lengthText(metres, metres < 0.1 ? 'mm' : metres < 1 ? 'cm' : 'm');
}

/** Project-space axes and metric pixel scale shared by WebGL, the 2D fallback and overlays. */
export class Projection {
  readonly camera = new OrthographicCamera();
  readonly right = new Vector3();
  readonly up = new Vector3();
  readonly normal = new Vector3();
  pose: Pose;
  width = 1;
  height = 1;
  pixels = 1;
  range: number;

  readonly bounds: Box;

  get isPlan() { return this.normal.z > 1 - 1e-9 && this.right.x > 1 - 1e-9; }

  constructor(bounds: Box) {
    this.bounds = bounds;
    this.range = Math.max(10, Math.hypot(bounds[3] - bounds[0], bounds[4] - bounds[1], bounds[5] - bounds[2]));
    this.pose = { target: mid(bounds), span: this.range, ...angles('iso', bounds) };
    this.apply();
  }

  size(width: number, height: number) {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.apply();
  }

  private basis(yaw: number, pitch: number) {
    const c = Math.cos(yaw), s = Math.sin(yaw), a = Math.cos(pitch), b = Math.sin(pitch);
    this.right.set(c, s, 0);
    this.up.set(-s * b, c * b, a);
    this.normal.set(s * a, -c * a, b);
  }

  /** Frame all corners, including roofs, giving the toolbars room above and below. */
  framing(b: Box, view?: View, focus = false): Pose {
    const { yaw, pitch } = view ? angles(view, b) : this.pose;
    this.basis(yaw, pitch);
    const target = mid(b);
    let w = 0, h = 0;
    for (const corner of corners(b)) {
      const v = corner.sub(target);
      w = Math.max(w, 2 * Math.abs(v.dot(this.right)));
      h = Math.max(h, 2 * Math.abs(v.dot(this.up)));
    }
    const factor = focus ? 1.48 : 1.05;
    const availableW = Math.max(this.width * 0.58, this.width - 96);
    const availableH = Math.max(this.height * 0.55, this.height - 124);
    const span = Math.max(focus ? 1.5 : 0.6, this.height * Math.max(h / availableH, w / availableW) * factor);
    this.basis(this.pose.yaw, this.pose.pitch);
    return { target, yaw, pitch, span };
  }

  apply(pose: Pose = this.pose) {
    this.pose = pose;
    this.basis(pose.yaw, pose.pitch);
    this.pixels = this.height / pose.span;
    const c = this.camera, z = (this.range + pose.span) * 2;
    c.position.copy(pose.target).addScaledVector(this.normal, z);
    c.up.copy(this.up);
    c.lookAt(pose.target);
    c.right = this.width / (2 * this.pixels);
    c.left = -c.right;
    c.top = pose.span / 2;
    c.bottom = -c.top;
    c.near = 0.01;
    c.far = z * 2;
    c.updateProjectionMatrix();
    c.updateMatrixWorld();
  }

  screen(p: Vector3) {
    const delta = p.clone().sub(this.pose.target);
    return { x: this.width / 2 + delta.dot(this.right) * this.pixels, y: this.height / 2 - delta.dot(this.up) * this.pixels };
  }

  plane({ x, y }: XY) {
    return this.pose.target.clone()
      .addScaledVector(this.right, (x - this.width / 2) / this.pixels)
      .addScaledVector(this.up, (this.height / 2 - y) / this.pixels);
  }

  pan(dx: number, dy: number) {
    this.pose.target.addScaledVector(this.right, -dx / this.pixels).addScaledVector(this.up, dy / this.pixels);
    this.apply();
  }

  zoom(factor: number, point?: XY) {
    const pivot = point ?? { x: this.width / 2, y: this.height / 2 };
    const span = clamp(this.pose.span / factor, 0.075, this.range * 5);
    const rig = { position: this.camera.position, target: this.pose.target };
    const shifted = orthoZoomShift(rig, this.plane(pivot), this.normal, 1, this.pose.span / span);
    this.pose.target.copy(shifted.target);
    this.pose.span = span;
    this.apply();
  }

  orbit(dx: number, dy: number, pivot?: Vec3 | null) {
    const { dAzimuth, dPolar } = orbitAngles(dx, dy, this.height, 0.85 * closeOrbitFactor(this.pose.span));
    const rig = { position: this.camera.position, target: this.pose.target };
    const moved = orbitAbout(rig, pivot ?? rig.target, dAzimuth, dPolar);
    const next = poseOf(moved.position, moved.target);
    this.pose.yaw = next.azimuth - Math.PI / 2;
    this.pose.pitch = -next.pitch;
    this.pose.target.copy(next.target);
    this.apply();
  }

  /** Called only after establishing an unrotated plan view. Preserve the job's floor band. */
  selection(start: XY, end: XY, band: Box): Box | null {
    const a = this.plane(start), b = this.plane(end), m = this.bounds;
    const box: Box = [
      Math.max(m[0], Math.min(a.x, b.x)), Math.max(m[1], Math.min(a.y, b.y)), band[2],
      Math.min(m[3], Math.max(a.x, b.x)), Math.min(m[4], Math.max(a.y, b.y)), band[5],
    ];
    return box[3] - box[0] < 0.1 || box[4] - box[1] < 0.1 ? null : box;
  }
}
