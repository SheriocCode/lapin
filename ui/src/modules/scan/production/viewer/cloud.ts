import * as THREE from 'three';
import type { Box } from '../types';
import type { Deviation } from './deviation';
import { clamp } from './projection';

export type CloudColor = 'height' | 'rgb' | 'intensity' | 'mono';
export type Mode = 'cloud' | 'model' | 'overlay';
export type Scope = 'region' | 'all';

export interface Display {
  color: CloudColor;
  mode: Mode;
  scope: Scope;
  size: number;
  opacity: number;
  /** One horizontal clipping plane in the project's coordinate system. */
  ceiling: number | null;
  grid: boolean;
  showIssues: boolean;
  /** Solo a component and its surrounding scan without changing the task box. */
  isolated?: string;
  deviation?: Deviation;
}

export interface Cloud {
  /** Exclusive end offsets in the merged, decimated preview. */
  sources?: {end:number; id:string}[];
  /** Little-endian XYZ float32s then normalized RGBA8, A is intensity. 16 bytes per point. */
  xyz: Float32Array;
  rgba: Uint8Array;
  count: number;
  dense: Box;
  z: [number, number];
  intensity: [number, number];
}

/** Percentiles are for display only. Never crop the measured geometry to these values. */
function range(samples: number[], minSpan: number): [number, number] {
  samples.sort((a, b) => a - b);
  const lo = samples[Math.floor(samples.length * 0.015)] ?? 0;
  const hi = samples[Math.floor(samples.length * 0.985)] ?? 1;
  return [lo, Math.max(hi, lo + minSpan)];
}

export function decodeCloud(data: ArrayBuffer): Cloud {
  if (!data.byteLength) throw new Error('这个范围内没有点云样本');
  if (data.byteLength % 16) throw new Error('点云预览不完整，请重新读取');
  const xyz = new Float32Array(data), rgba = new Uint8Array(data), count = xyz.length / 4;
  const x: number[] = [], y: number[] = [], z: number[] = [], intensity: number[] = [];
  const step = Math.max(1, Math.ceil(count / 20000));
  for (let i = 0; i < count; i++) {
    const o = i * 4;
    if (!Number.isFinite(xyz[o] + xyz[o + 1] + xyz[o + 2])) throw new Error('点云包含无效坐标');
    if (i % step === 0) {
      x.push(xyz[o]);
      y.push(xyz[o + 1]);
      z.push(xyz[o + 2]);
      intensity.push(rgba[i * 16 + 15] / 255);
    }
  }
  const [x0, x1] = range(x, 0.1), [y0, y1] = range(y, 0.1), [z0, z1] = range(z, 0.05);
  return { xyz, rgba, count, dense: [x0, y0, z0, x1, y1, z1], z: [z0, z1], intensity: range(intensity, 0.01) };
}

/** Detect a locally dominant ceiling above the main floor. This sets an optional
 * viewing cut, never the volume used for reconstruction. */
export function suggestedCut({ xyz, count }: Cloud, box: Box): number | null {
  const [x0,y0,z0,x1,y1,z1] = box;
  const height = z1 - z0;
  if (height < 2.3 || height > 20) return null;
  const bins = new Int32Array(Math.ceil(height * 10) + 1);
  let n = 0;
  for (let i = 0, skip = 4 * Math.max(1, Math.floor(count / 250000)); i < xyz.length; i += skip) {
    if (xyz[i] < x0 || xyz[i] > x1 || xyz[i+1] < y0 || xyz[i+1] > y1 || xyz[i+2] < z0 || xyz[i+2] > z1) continue;
    bins[Math.floor((xyz[i+2] - z0) * 10)]++;
    n++;
  }
  if (n < 500) return null;
  const peaks = Array.from(bins, (v, i) => ({ z: z0 + (i + 0.5) * 0.1, v: v + (bins[i-1] || 0) + (bins[i+1] || 0) }))
    .filter(p => p.v > n * 0.093).sort((a, b) => b.v - a.v);
  const floor = peaks.find(p => p.z < z0 + height * 0.48);
  const top = floor && peaks.find(p => p.z - floor.z > 2.1 && p.z - floor.z < 7);
  return top ? Math.round((top.z - 0.29) * 100) / 100 : null;
}

// Keep the same ramp on the legend, in the software fallback and in the shader.
export const ramp = ['#386491', '#5ab1cc', '#90e5d9', '#f5d491'];
const palette = ramp.map(c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16)));
export function heightRange(box: Box, cloud: Cloud): [number, number] {
  const low = Math.max(box[2], cloud.z[0]), high = Math.min(box[5], cloud.z[1]);
  return high <= low + 0.001 ? [box[2], box[5] + 0.001] : [low, high];
}

export function pointsInside(data: Cloud, b: Box): number {
  const [x0, y0, z0, x1, y1, z1] = b;
  const p = data.xyz;
  let n = 0;
  for (let i = 0; i < p.length; i += 4) {
    if (p[i] >= x0 && p[i] <= x1 && p[i+1] >= y0 && p[i+1] <= y1 && p[i+2] >= z0 && p[i+2] <= z1) n++;
  }
  return n;
}

export function heightPalette() {
  const p = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const a = 3 * i / 255, k = Math.min(2, Math.floor(a)), f = a - k;
    for (let j = 0; j < 3; j++) p[i * 3 + j] = palette[k][j] * (1 - f) + palette[k + 1][j] * f;
  }
  return p;
}

export const colors: Record<CloudColor, string> = { height: '高程', rgb: '原色', intensity: '强度', mono: '单色' };

const vertexShader = /* glsl */ `
#include <clipping_planes_pars_vertex>
attribute vec4 scanColor;
uniform float pixelSize;
uniform int colorMode;
uniform vec3 lower;
uniform vec3 upper;
uniform vec2 elevations;
uniform vec2 intensities;
uniform vec3 palette[4];
varying vec3 c;
void main() {
  if (any(lessThan(position, lower)) || any(greaterThan(position, upper))) {
    c = vec3(0.);
    gl_Position = vec4(2., 2., 2., 1.);
    gl_PointSize = 0.;
    return;
  }
  float t = clamp((position.z - elevations.x) / (elevations.y - elevations.x), 0., 1.);
  float i = clamp((scanColor.a - intensities.x) / (intensities.y - intensities.x), 0., 1.);
  if (colorMode == 1) c = scanColor.rgb;
  else if (colorMode == 2) c = vec3(.2 + .8 * sqrt(i));
  else if (colorMode == 3) c = vec3(.78, .86, .9);
  else {
    float v = t * 3.;
    c = v < 1. ? mix(palette[0],palette[1],v) : v < 2. ? mix(palette[1],palette[2],v-1.) : mix(palette[2],palette[3],v-2.);
  }
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.);
  gl_Position = projectionMatrix * mvPosition;
  #include <clipping_planes_vertex>
  gl_PointSize = pixelSize;
}`;

const fragmentShader = /* glsl */ `
#include <clipping_planes_pars_fragment>
varying vec3 c;
uniform float alpha;
void main() {
  #include <clipping_planes_fragment>
  float dist = length(gl_PointCoord.xy - .5);
  if (dist > .5) discard;
  gl_FragColor = vec4(c, alpha * (1. - smoothstep(.31, .54, dist)));
}`;

export class SurveyPoints {
  readonly object: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly sparse: THREE.BufferAttribute | null;

  readonly data: Cloud;

  constructor(data: Cloud) {
    this.data = data;
    const geo = new THREE.BufferGeometry();
    const xyz = new THREE.InterleavedBuffer(data.xyz, 4);
    const rgba = new THREE.InterleavedBuffer(data.rgba, 16);
    geo.setAttribute('position', new THREE.InterleavedBufferAttribute(xyz, 3, 0));
    geo.setAttribute('scanColor', new THREE.InterleavedBufferAttribute(rgba, 4, 12, true));
    const stride = Math.ceil(data.count / 135000);
    this.sparse = stride > 1
      ? new THREE.Uint32BufferAttribute(Array.from({ length: Math.ceil(data.count / stride) }, (_, i) => i * stride), 1)
      : null;
    const mat = new THREE.ShaderMaterial({
      vertexShader, fragmentShader, clipping: true,
      transparent: true,
      depthWrite: true,
      uniforms: {
        colorMode: { value: 0 }, alpha: { value: 1 }, pixelSize: { value: 1 },
        lower: { value: new THREE.Vector3() }, upper: { value: new THREE.Vector3() },
        elevations: { value: new THREE.Vector2() }, intensities: { value: new THREE.Vector2(...data.intensity) },
        palette: { value: palette.map(col => new THREE.Vector3().fromArray(col).divideScalar(255)) },
      },
    });
    this.object = new THREE.Points(geo, mat);
    this.object.frustumCulled = false;
    this.object.renderOrder = 2;
  }

  style(display: Display, box: Box, ratio: number, moving: boolean, colorBox: Box) {
    this.object.visible = display.mode !== 'model';
    if (!this.object.visible) return;
    const { geometry, material } = this.object;
    const uniforms = material.uniforms;
    const subset = moving ? this.sparse : null;
    if (geometry.index !== subset) geometry.setIndex(subset);
    uniforms.pixelSize.value = ratio * clamp(display.size * (subset ? 1.38 : 1), 1, 9);
    uniforms.colorMode.value = ['height', 'rgb', 'intensity', 'mono'].indexOf(display.color);
    uniforms.alpha.value = display.opacity;
    uniforms.elevations.value.set(...heightRange(colorBox, this.data));
    uniforms.lower.value.set(box[0], box[1], box[2]);
    uniforms.upper.value.set(box[3], box[4], Math.min(display.ceiling ?? Infinity, box[5]));
  }

  dispose() {
    // Dispose the index even when the last frame drew at full resolution.
    if (!this.object.geometry.index) this.object.geometry.setIndex(this.sparse);
    this.object.geometry.dispose();
    this.object.material.dispose();
  }
}
