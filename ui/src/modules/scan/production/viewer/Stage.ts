import * as THREE from 'three';
import { contextUsable, release } from '@lapin/viewport/glContext';
import { orbitPivot, type V3 } from '@lapin/viewport/navigate3d';
import { perFrame } from '@lapin/viewport/orbitFrame';
import type { Box, MeshElement } from '../types';
import type { LabPreview } from '../labView';
import { SurveyPoints, type Cloud, type Display, type Scope } from './cloud';
import { hoverDistance } from './deviation';
import { drawGrid, drawGuides, type Tool, type Trace } from './guides';
import { ModelLayer, type Markers } from './models';
import { boxKey, clamp, localFrame, Projection, type Pose, type View, type XY } from './projection';
import { drawSoftware } from './software';
import { edgeTransform, pickEdge } from './labEdges';

interface Hooks {
  select: (key?: string) => void;
  apply: (box: Box) => void;
  hover: (key?: string, at?: XY, distance?: number) => void;
  zoom: (factor: number) => void;
  context: (software: boolean) => void;
  datum: (p?: XY) => void;
  plan: (active: boolean) => void;
  labEdge: (preview: LabPreview, edge?: number) => void;
  edgeHover: (edge?: number, at?: XY) => void;
}

type Drag = { start: XY; point: XY; pan: boolean; moved: boolean; pointer: number; pivot: V3 | null };
type ScreenTrace = { a: THREE.Vector3; b: THREE.Vector3; tool: Trace['tool'] };

/** One demand-driven rendering session per active job, independent of status polling. */
export class Stage {
  readonly view: Projection;
  readonly models = new ModelLayer();
  readonly scene = new THREE.Scene();
  readonly renderer?: THREE.WebGLRenderer;
  private readonly fallback: HTMLCanvasElement;
  private software?: CanvasRenderingContext2D;
  private readonly grid: CanvasRenderingContext2D;
  private readonly hud: CanvasRenderingContext2D;
  private readonly host: HTMLCanvasElement;
  private readonly hooks: Hooks;
  private readonly observer: ResizeObserver;
  private readonly listeners = new AbortController();
  private readonly cut = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
  private readonly clouds: Partial<Record<Scope, SurveyPoints>> = {};
  private points?: SurveyPoints;
  private deviationPoints?: SurveyPoints;
  private box: Box;
  private display: Display;
  private marks: Markers = { issues: new Set(), excluded: new Set() };
  private lab?: { preview: LabPreview; group: SVGGElement };
  private tool: Tool = 'orbit';
  private beforeTool?: { pose: Pose; zoomHome: number; scope: Scope };
  private drag?: Drag;
  private trace?: ScreenTrace;
  private cursor?: XY;
  private animation?: { from: Pose; to: Pose; start: number };
  private touches = new Map<number, XY>();
  private ratio = 1;
  private fitted = false;
  private moving = false;
  private frame = perFrame(() => this.render(performance.now()));
  private idle = 0;
  private hovering = 0;
  private zoomHome = 1;

  constructor(canvas: HTMLCanvasElement, grid: HTMLCanvasElement, guides: HTMLCanvasElement, fallback: HTMLCanvasElement,
    bounds: Box, box: Box, display: Display, hooks: Hooks) {
    this.host = canvas;
    this.view = new Projection(bounds);
    this.box = box;
    this.display = display;
    this.hooks = hooks;
    this.grid = grid.getContext('2d')!;
    this.hud = guides.getContext('2d')!;
    this.fallback = fallback;
    try {
      const context = canvas.getContext('webgl2', { alpha: true, antialias: true, premultipliedAlpha: true });
      if (context && contextUsable(context)) {
        this.renderer = new THREE.WebGLRenderer({ canvas, context, alpha: true, antialias: true });
      }
    } catch {
      // Some GPU drivers expose a context but fail during renderer initialization.
    }
    if (this.renderer) {
      const renderer = this.renderer;
      renderer.setClearColor(0, 0);
      renderer.clippingPlanes = [this.cut];
      const fill = new THREE.HemisphereLight(0xe0f3ff, 0x8695ac, 1.75);
      fill.position.set(0, 0, 1);
      const key = new THREE.DirectionalLight(0xfff7e7, 1.85);
      key.position.set(-3, -6, 8);
      const rim = new THREE.DirectionalLight(0xd2e7ff, 1.1);
      rim.position.set(6, 2, 3);
      this.scene.add(this.models.group, fill, key, rim);
    }
    this.setFallback(!this.renderer);
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(canvas);
    this.resize();

    const signal = this.listeners.signal;
    canvas.addEventListener('contextmenu', e => e.preventDefault(), { signal });
    canvas.addEventListener('webglcontextlost', e => {
      e.preventDefault();
      // Release the old WebGLGeometry listeners before Three rebuilds the GL
      // resources. The CPU-side geometry and original scan buffers stay usable.
      for (const { solid, lines } of this.models.bodies.values()) {
        solid.geometry.dispose();
        solid.material.dispose();
        lines.geometry.dispose();
        lines.material.dispose();
      }
      for (const points of Object.values(this.clouds)) points.dispose();
      this.deviationPoints?.dispose();
      this.setFallback(true);
      this.draw();
    }, { signal });
    canvas.addEventListener('webglcontextrestored', () => {
      if (!this.renderer || !contextUsable(this.renderer.getContext())) return;
      this.setFallback(false);
      this.resize();
      this.draw();
    }, { signal });
    canvas.addEventListener('pointerdown', this.down, { signal });
    canvas.addEventListener('pointermove', this.move, { signal });
    canvas.addEventListener('pointerup', this.up, { signal });
    canvas.addEventListener('pointercancel', this.cancel, { signal });
    canvas.addEventListener('pointerleave', () => {
      this.hover();
      if (this.cursor) { this.cursor = undefined; this.guides(); }
    }, { signal });
    canvas.addEventListener('dblclick', e => {
      if (this.lab?.preview.picking) return;
      if (this.tool !== 'orbit' && this.tool !== 'pan') return;
      const hit = this.pick(this.xy(e));
      if (hit) this.focus(hit);
    }, { signal });
    canvas.addEventListener('wheel', this.wheel, { passive: false, signal });
  }

  // A canvas which previously held a WebGL context cannot acquire a 2D context.
  // Render on a separate surface while retaining the projection, loaded data and input.
  private setFallback(active: boolean) {
    if (active) {
      this.software = this.fallback.getContext('2d') ?? undefined;
      if (!this.software) throw new Error('此设备暂不支持图形预览');
      this.fallback.width = this.view.width;
      this.fallback.height = this.view.height;
    } else {
      this.software = undefined;
      this.fallback.width = this.fallback.height = 1;
    }
    this.hooks.context(active);
  }

  private resize() {
    const width = this.host.clientWidth, height = this.host.clientHeight;
    if (!width || !height) return;
    this.ratio = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(4700000 / (width * height)));
    for (const ctx of [this.grid, this.hud]) {
      ctx.canvas.width = Math.round(width * this.ratio);
      ctx.canvas.height = Math.round(height * this.ratio);
      ctx.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    }
    if (this.software) { this.fallback.width = width; this.fallback.height = height; }
    else this.renderer?.setDrawingBufferSize(width, height, this.ratio);
    this.view.size(width, height);
    if (!this.fitted) {
      this.home('iso', false);
      this.fitted = true;
    } else {
      // Preserve the user's zoom relative to the model when side panels resize.
      const fit = this.view.framing(this.frameBox).span;
      const factor = fit / this.zoomHome;
      this.zoomHome = fit;
      this.view.pose.span *= factor;
      this.view.apply();
      this.draw();
    }
  }

  setPoints(scope: Scope, data?: Cloud) {
    const last = this.clouds[scope];
    if (last) {
      last.object.removeFromParent();
      last.dispose();
      if (this.points === last) this.points = undefined;
    }
    if (data) this.clouds[scope] = new SurveyPoints(data);
    else delete this.clouds[scope];
    if (scope === 'all' && data && this.display.scope === 'all') this.home(this.tool === 'box' || this.tool === 'ruler' ? 'plan' : 'iso', false);
    this.draw();
  }

  setMesh(elements: MeshElement[]) {
    this.models.set(elements);
    this.draw();
  }

  setLab(preview: LabPreview | undefined, group: SVGGElement | null) {
    if (!this.lab && !group) return;
    this.cancel();
    this.hover();
    this.lab = preview && group ? { preview, group } : undefined;
    this.projectLab();
  }

  private projectLab() {
    if (!this.lab) return;
    const { group, preview } = this.lab;
    group.setAttribute('transform', edgeTransform(this.view, preview).matrix);
    group.style.visibility = Math.abs(this.view.normal.z) < 0.01 ? 'hidden' : 'visible';
  }

  update(box: Box, display: Display, marks: Omit<Markers, 'hover'>, tool: Tool) {
    const scopeChanged = this.display.scope !== display.scope;
    const extentChanged = boxKey(this.box) !== boxKey(box);
    const deviationChanged = display.deviation !== this.display.deviation;
    if (deviationChanged) {
      this.deviationPoints?.object.removeFromParent();
      this.deviationPoints?.dispose();
      this.deviationPoints = display.deviation?.cloud.count ? new SurveyPoints(display.deviation.cloud) : undefined;
    }
    const toolChanged = tool !== this.tool;
    const inPlanTool = tool === 'box' || tool === 'ruler';
    if (inPlanTool && !this.beforeTool) {
      this.beforeTool = { pose: this.view.pose, zoomHome: this.zoomHome, scope: this.display.scope };
    }
    this.box = box;
    this.display = display;
    this.marks = { ...marks, hover: this.marks.hover };
    this.tool = tool;
    if (toolChanged || scopeChanged || extentChanged) this.cancel();
    if (toolChanged || deviationChanged || display.mode === 'cloud') this.hover();
    const restore = !inPlanTool && this.beforeTool;
    if (restore && !extentChanged && restore.scope === display.scope) {
      this.zoomHome = restore.zoomHome;
      this.go(restore.pose, false);
    } else if (scopeChanged || extentChanged || (toolChanged && inPlanTool)) {
      this.home(inPlanTool ? 'plan' : 'iso', false);
    }
    if (!inPlanTool) this.beforeTool = undefined;
    this.draw();
  }

  private get full() { return this.display.scope === 'all'; }
  private get volume(): Box {
    const source = this.full ? this.view.bounds : this.box;
    const b = this.display.isolated && this.models.bodies.get(this.display.isolated)?.box;
    if (!b) return source;
    const radius = this.display.deviation?.radius ?? 0;
    const xy = Math.max(0.42, radius), z = Math.max(0.18, radius);
    return [
      Math.max(source[0], b[0]-xy), Math.max(source[1], b[1]-xy), Math.max(source[2], b[2]-z),
      Math.min(source[3], b[3]+xy), Math.min(source[4], b[4]+xy), Math.min(source[5], b[5]+z),
    ];
  }
  private get frameBox(): Box {
    if (!this.full) return this.display.isolated ? this.volume : localFrame(this.box, this.view.bounds);
    const dense = this.clouds.all?.data.dense;
    if (!dense) return this.view.bounds;
    // Keep the selected zone in view even when it is far from the densest area.
    return [
      Math.min(dense[0], this.box[0]), Math.min(dense[1], this.box[1]), Math.min(dense[2], this.box[2]),
      Math.max(dense[3], this.box[3]), Math.max(dense[4], this.box[4]), Math.max(dense[5], this.box[5]),
    ];
  }

  home(view?: View, animate = true) {
    const pose = this.view.framing(this.frameBox, view);
    this.zoomHome = pose.span;
    this.trace = undefined;
    this.go(pose, animate);
  }

  focus(key: string) {
    const body = this.models.bodies.get(key);
    if (!body) return;
    this.trace = undefined;
    const destination = this.view.framing(body.box, undefined, true);
    if (this.display.isolated) this.zoomHome = this.view.framing(this.frameBox).span;
    this.go(destination, true);
  }

  private go(to: Pose, animate: boolean) {
    if (this.lab) this.hover();
    const from = this.view.pose;
    if (!animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.animation = undefined;
      this.view.apply(to);
    } else {
      const angle = to.yaw - from.yaw;
      to.yaw = from.yaw + Math.atan2(Math.sin(angle), Math.cos(angle));
      this.animation = { from, to, start: performance.now() };
    }
    this.draw();
  }

  zoom(factor: number, point?: XY) {
    if (this.lab) this.hover();
    this.animation = undefined;
    this.view.zoom(factor, point);
    this.draw(true);
  }

  private draw(active = false) {
    if (active) {
      this.moving = true;
      window.clearTimeout(this.idle);
      this.idle = window.setTimeout(() => { this.moving = false; this.draw(); }, 145);
    }
    this.frame.ask();
  }

  private render = (now: number) => {
    if (!this.fitted || !this.host.clientWidth) return;
    if (this.animation) {
      const { from, to, start } = this.animation;
      const t = 1 - Math.pow(1 - clamp((now - start) / 245, 0, 1), 3);
      this.view.apply({
        target: from.target.clone().lerp(to.target, t),
        yaw: from.yaw + (to.yaw - from.yaw) * t, pitch: from.pitch + (to.pitch - from.pitch) * t,
        span: from.span * Math.pow(to.span / from.span, t),
      });
      if (t >= 1) this.animation = undefined;
      else this.draw();
    }
    const { view, display, volume, models, marks } = this;
    const moving = this.moving || !!this.animation;
    const points = display.deviation ? this.deviationPoints : this.full ? this.clouds.all : this.clouds.region ?? this.clouds.all;
    drawGrid(this.grid, view, this.full ? this.frameBox[2] : this.box[2], display.grid);
    models.style(display, marks);
    if (this.software) {
      drawSoftware(this.software, view, volume, display, models, marks, points?.data, moving, this.full ? view.bounds : this.box);
    } else if (this.renderer) {
      if (this.points !== points) {
        this.points?.object.removeFromParent();
        if (points) this.scene.add(points.object);
        this.points = points;
      }
      this.cut.constant = display.ceiling ?? this.view.bounds[5] + 100;
      points?.style(display, volume, this.ratio, moving, this.full ? view.bounds : this.box);
      this.renderer.render(this.scene, view.camera);
    }
    this.guides();
    this.projectLab();
    this.hooks.plan(view.isPlan);
    this.hooks.zoom(Math.round(100 * this.zoomHome / view.pose.span));
  };

  private guides() {
    const t = this.trace;
    this.hooks.datum(t?.tool === 'ruler' ? this.view.screen(t.a) : undefined);
    drawGuides(this.hud, this.view, this.box, this.full, t && {
      start: this.view.screen(t.a), end: this.view.screen(t.b), tool: t.tool,
    }, this.cursor);
  }

  private xy(e: MouseEvent) {
    const r = this.host.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private pick(p: XY) {
    if (this.display.mode === 'cloud') return;
    return this.models.hit(p.x / this.view.width * 2 - 1, 1 - p.y / this.view.height * 2, this.view.camera, this.display.ceiling);
  }

  private hover(at?: XY) {
    cancelAnimationFrame(this.hovering);
    if (this.lab?.preview.picking) {
      const edge = at && pickEdge(this.view, this.lab.preview, at);
      this.hooks.edgeHover(edge, at);
      this.hooks.hover();
      return;
    }
    const distance = at && this.display.deviation && !this.moving
      ? hoverDistance(this.display.deviation, this.view, at, this.display.size) : undefined;
    const key = distance != null ? this.display.isolated : at ? this.pick(at) : undefined;
    this.hooks.hover(key, at, distance);
    if (key !== this.marks.hover) {
      this.marks.hover = key;
      this.draw();
    }
  }

  private wheel = (e: WheelEvent) => {
    e.preventDefault();
    const px = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.view.height : 1);
    this.hover();
    this.zoom(Math.exp(-clamp(px * 0.00175, -0.45, 0.45)), this.xy(e));
  };

  private down = (e: PointerEvent) => {
    if (e.button > 2) return;
    this.host.focus({ preventScroll: true });
    this.host.setPointerCapture(e.pointerId);
    this.animation = undefined;
    this.hover();
    const point = this.xy(e);
    if (e.pointerType === 'touch') this.touches.set(e.pointerId, point);
    if (this.touches.size > 1) { this.drag = undefined; this.trace = undefined; return; }
    const pan = e.button !== 0 || e.shiftKey || this.tool === 'pan';
    const selection = this.marks.selected && this.display.mode !== 'cloud' ? this.models.bodies.get(this.marks.selected)?.box : undefined;
    const pivot = orbitPivot(selection ? {
      min: new THREE.Vector3().fromArray(selection), max: new THREE.Vector3().fromArray(selection, 3),
    } : null, null);
    this.drag = { point, start: point, pointer: e.pointerId, pan, moved: false, pivot };
    if (!pan && (this.tool === 'box' || this.tool === 'ruler')) {
      const a = this.view.plane(point);
      this.trace = { a, b: a, tool: this.tool };
      this.guides();
    }
  };

  private move = (e: PointerEvent) => {
    const point = this.xy(e);
    const drag = this.drag;
    if (this.tool === 'box' || this.tool === 'ruler') this.cursor = point;
    if (e.pointerType === 'touch' && this.touches.has(e.pointerId)) {
      const old = this.touches.get(e.pointerId)!;
      this.touches.set(e.pointerId, point);
      const other = [...this.touches.entries()].find(([id]) => id !== e.pointerId)?.[1];
      if (other) {
        const distance = (p: XY) => Math.max(1, Math.hypot(p.x - other.x, p.y - other.y));
        this.view.pan((point.x - old.x) / 2, (point.y - old.y) / 2);
        this.zoom(distance(point) / distance(old), { x: (point.x + other.x) / 2, y: (point.y + other.y) / 2 });
        return;
      }
    }
    if (!drag) {
      if (this.cursor) {
        cancelAnimationFrame(this.hovering);
        this.hovering = requestAnimationFrame(() => this.guides());
      } else if ((this.display.mode !== 'cloud' || this.lab?.preview.picking) && !this.animation) {
        cancelAnimationFrame(this.hovering);
        this.hovering = requestAnimationFrame(() => this.hover(point));
      }
      return;
    }
    if (drag.pointer !== e.pointerId) return;
    if (!drag.moved && Math.hypot(point.x - drag.start.x, point.y - drag.start.y) < 3) return;
    drag.moved = true;
    const dx = point.x - drag.point.x, dy = point.y - drag.point.y;
    drag.point = point;
    if (drag.pan) this.view.pan(dx, dy);
    else if (this.trace) {
      this.trace.b = this.view.plane(point);
      this.guides();
      return;
    } else this.view.orbit(dx, dy, drag.pivot);
    this.draw(true);
  };

  private up = (e: PointerEvent) => {
    this.touches.delete(e.pointerId);
    const drag = this.drag;
    if (!drag || drag.pointer !== e.pointerId) return;
    this.drag = undefined;
    if (!drag.pan && this.trace) {
      if (this.trace.tool === 'box') {
        const selection = this.view.selection(this.view.screen(this.trace.a), this.xy(e), this.box);
        this.trace = undefined;
        if (selection && drag.moved) this.hooks.apply(selection);
      }
      if (!drag.moved) this.trace = undefined;
      this.guides();
    } else if (!drag.moved && e.button === 0 && this.lab?.preview.picking) {
      if (!drag.pan) {
        const { preview } = this.lab;
        const edge = pickEdge(this.view, preview, this.xy(e), e.pointerType === 'touch' ? 14 : 8);
        if (edge !== undefined) this.hooks.labEdge(preview, edge);
      }
    } else if (!drag.moved && e.button === 0 && this.tool !== 'box' && this.tool !== 'ruler' && this.display.mode !== 'cloud') {
      const hit = this.pick(this.xy(e));
      this.hooks.select(hit);
    }
  };

  private cancel = () => {
    this.drag = undefined;
    this.touches.clear();
    this.trace = undefined;
    this.cursor = undefined;
    this.guides();
  };

  dispose() {
    this.listeners.abort();
    this.observer.disconnect();
    this.frame.cancel();
    cancelAnimationFrame(this.hovering);
    window.clearTimeout(this.idle);
    this.models.dispose();
    this.deviationPoints?.dispose();
    Object.values(this.clouds).forEach(points => points.dispose());
    // React may immediately reattach a StrictMode layout effect to this canvas.
    const renderer = this.renderer, host = this.host;
    if (renderer) queueMicrotask(() => { if (host.isConnected) renderer.dispose(); else release(renderer); });
  }
}
