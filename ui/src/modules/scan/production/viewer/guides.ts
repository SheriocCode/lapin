import { Vector3 } from 'three';
import type { Box } from '../types';
import { clamp, lengthLabel, Projection, scaleLength, type XY } from './projection';

export type Tool = 'orbit' | 'pan' | 'box' | 'ruler';
export type Trace = { start: XY; end: XY; tool: 'box' | 'ruler' };

function segment(ctx: CanvasRenderingContext2D, p: XY, q: XY) {
  ctx.moveTo(p.x, p.y);
  ctx.lineTo(q.x, q.y);
}

/** A survey grid in project metres, underneath the measured scene. */
export function drawGrid(ctx: CanvasRenderingContext2D, view: Projection, ground: number, shown: boolean) {
  const { width, height, pixels, pose: { target } } = view;
  ctx.clearRect(0, 0, width, height);
  if (!shown || Math.abs(view.up.z) > 0.995) return;
  const cell = scaleLength(74 / pixels);
  const range = Math.min(100, Math.ceil(Math.hypot(width, height) / (pixels * cell)));
  const x = Math.floor(target.x / cell), y = Math.floor(target.y / cell);
  const point = (a: number, b: number) => view.screen(new Vector3(a * cell, b * cell, ground));
  for (let major = 0; major <= 1; major++) {
    ctx.beginPath();
    for (let i = -range; i <= range; i++) {
      if (Number((x+i) % 5 === 0) === major) segment(ctx, point(x+i, y-range), point(x+i, y+range));
      if (Number((y+i) % 5 === 0) === major) segment(ctx, point(x-range, y+i), point(x+range, y+i));
    }
    ctx.strokeStyle = major ? 'rgba(158,193,201,.15)' : 'rgba(158,193,201,.072)';
    ctx.lineWidth = 0.8;
    ctx.stroke();
  }
}

function tag(ctx: CanvasRenderingContext2D, v: Projection, p: XY, text: string) {
  ctx.save();
  ctx.font = '500 11px Consolas, "Microsoft YaHei UI", monospace';
  const w = ctx.measureText(text).width + 16;
  const x = clamp(p.x - w/2, 8, v.width - w - 8), y = clamp(p.y - 29, 48, v.height - 34);
  ctx.fillStyle = 'rgba(14,31,31,.94)';
  ctx.beginPath();
  ctx.roundRect(x, y, w, 22, 4);
  ctx.fill();
  ctx.fillStyle = '#96ebda';
  ctx.textAlign = 'center';
  ctx.fillText(text, x+w/2, y+15);
  ctx.restore();
}

function drawScope(ctx: CanvasRenderingContext2D, view: Projection, box: Box) {
  const [x0, y0, z0, x1, y1, z1] = box;
  const vertices = [[x0,y0], [x1,y0], [x1,y1], [x0,y1]];
  const at = (z: number) => vertices.map(([x, y]) => view.screen(new Vector3(x, y, z)));
  const top = at(z1), bottom = at(z0);
  ctx.save();
  ctx.strokeStyle = '#67e6ca';
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  top.forEach(({ x, y }) => ctx.lineTo(x, y));
  ctx.closePath();
  ctx.fillStyle = 'rgba(72,232,195,.13)';
  ctx.fill();
  ctx.stroke();
  ctx.setLineDash([3, 4]);
  ctx.lineWidth = 0.8;
  ctx.beginPath();
  bottom.forEach((p, i) => {
    segment(ctx, top[i], p);
    segment(ctx, p, bottom[(i+1)%4]);
  });
  ctx.stroke();
  const anchor = top.reduce((a,b) => a.y < b.y ? a : b);
  if (anchor.x >= 0 && anchor.x <= view.width && anchor.y >= 0 && anchor.y <= view.height)
    tag(ctx, view, anchor, '任务范围');
  ctx.restore();
}

function drawTrace(ctx: CanvasRenderingContext2D, view: Projection, trace: Trace, box: Box) {
  const { start, end, tool } = trace;
  ctx.save();
  ctx.strokeStyle = '#77fadc';
  ctx.fillStyle = '#77fadc';
  ctx.lineWidth = 1.4;
  if (tool === 'box') {
    const dx = end.x - start.x, dy = end.y - start.y;
    ctx.fillStyle = 'rgba(49,218,177,.16)';
    ctx.fillRect(start.x,start.y,dx,dy);
    ctx.strokeRect(start.x,start.y,dx,dy);
    const selected = view.selection(start, end, box);
    const text = selected ? (selected[3]-selected[0]).toFixed(2) + ' × ' + (selected[4]-selected[1]).toFixed(2) + ' m' : '请在点云范围内框选';
    tag(ctx, view, end, text);
  } else {
    ctx.beginPath();
    segment(ctx, start, end);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(end.x, end.y, 3.5, 0, 2 * Math.PI);
    ctx.fill();
    const distance = view.plane(start).distanceTo(view.plane(end));
    tag(ctx, view, { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 }, 'XY  ' + lengthLabel(distance));
  }
  ctx.restore();
}

/** The orthographic projection makes a single scale valid at every depth. */
function drawScale(ctx: CanvasRenderingContext2D, view: Projection) {
  const len = scaleLength((view.width < 490 ? 68 : 102) / view.pixels), w = Math.round(len * view.pixels);
  const x = 18.5, y = view.height - 15.5;
  ctx.save();
  ctx.font = '11px Consolas, monospace';
  ctx.fillStyle = '#c2d0d5';
  ctx.strokeStyle = '#93a5ad';
  ctx.shadowColor = '#0e1113';
  ctx.shadowBlur = 3;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x, y-5); ctx.lineTo(x, y); ctx.lineTo(x+w, y); ctx.lineTo(x+w, y-5);
  ctx.moveTo(x + Math.floor(w / 2), y-3); ctx.lineTo(x + Math.floor(w / 2), y);
  ctx.stroke();
  ctx.fillText(lengthLabel(len), x, y-10);
  ctx.restore();
}

function drawAxes(ctx: CanvasRenderingContext2D, view: Projection) {
  const x = view.width - 48, y = view.height - 47;
  const { normal, right, up } = view;
  const axes = [
    { u: right.x, v: -up.x, d: normal.x, color: '#f1a69a', label: 'X' },
    { u: right.y, v: -up.y, d: normal.y, color: '#87e1ba', label: 'Y' },
    { u: right.z, v: -up.z, d: normal.z, color: '#8cbdff', label: 'Z' },
  ].sort((a,b) => a.d-b.d);
  ctx.save();
  ctx.lineCap = 'round';
  ctx.translate(x, y);
  ctx.font = 'bold 11px Consolas, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = '#101317';
  ctx.shadowBlur = 4;
  for (const { u,v,color,label } of axes) {
    const l = Math.hypot(u,v);
    if (l < 0.1) continue;
    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.moveTo(0,0); ctx.lineTo(u*25,v*25);
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.fillText(label, u*(25+8/l), v*(25+8/l));
  }
  ctx.fillStyle = '#d7e2e5';
  ctx.beginPath(); ctx.arc(0,0,2.75,0,Math.PI*2); ctx.fill();
  ctx.restore();
}

export function drawGuides(ctx: CanvasRenderingContext2D, view: Projection, box: Box,
  showScope: boolean, trace?: Trace, cursor?: XY) {
  ctx.clearRect(0, 0, view.width, view.height);
  if (showScope) drawScope(ctx, view, box);
  if (trace) drawTrace(ctx, view, trace, box);
  if (cursor && view.isPlan && view.height > 325) {
    const p = view.plane(cursor);
    tag(ctx, view, { x: 0, y: 88 }, 'X ' + p.x.toFixed(3) + '   Y ' + p.y.toFixed(3) + ' m');
  }
  drawScale(ctx, view);
  if (!view.isPlan && view.width > 390 && view.height > 280) drawAxes(ctx, view);
}
