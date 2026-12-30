/**
 * The section box over the 3D view: its edges, a handle on each face's
 * middle that drags the face along its axis (to the millimetre), and a round
 * handle past its top corner that turns it about the vertical through its
 * middle (by the degree; Shift: by 15°), as the plan's grips are drawn over
 * the plan. A drag ends as one change: a saved 3D view keeps the box then.
 */

import { useSectionGesture } from './sectionGesture';
import { AXES, shiftSlice, type Axis } from './sectionSlice';
import * as THREE from 'three';
import { useCameraWhile, type Vec3 } from './camera';
import { openContextMenu, type MenuItem } from '../shell/ContextMenu';
import { alongAxis, boxCentre, boxEdges, faceHandle, FACES, faceViews, moveFace, rotateBox, rotateHandle, useSectionBox, type FaceKey, type SectionBox } from './sectionBox';
import { viewFromFace } from './sectionBoxTools';

/** A face handle's right-click menu (report #217): the 2D views made from that side of the box. */
export function faceMenu(box: SectionBox, f: FaceKey): MenuItem[] {
  return faceViews(box, f).map((v): MenuItem => ({
    label: v.kind === 'section' ? 'Create section here' : v.kind === 'elevation' ? 'Create elevation here' : v.ceiling ? 'Create ceiling plan here' : 'Create floor plan here',
    hint: v.kind === 'elevation' && !v.enabled ? 'Turn the box square to north, south, east or west first' : undefined,
    disabled: !v.enabled,
    onSelect: () => void viewFromFace(f, v.kind),
  }));
}

export function SectionBox3D({ camera, canvas }: { camera: React.RefObject<THREE.Camera | null>; canvas: React.RefObject<HTMLElement | null> }) {
  const box = useSectionBox((s) => (s.hidden ? null : s.box));
  // Drawn again as the camera moves only while it shows something (forum topic 391, decision 4250: idle, each overlay was drawn
  // again on every moving frame, garbage the collector paused panning for).
  useCameraWhile(!!box);
  const { active, start } = useSectionGesture();
  if (!box) return null;
  const rect = () => canvas.current?.getBoundingClientRect();
  const toScreen = (p: Vec3) => {
    const c = camera.current, r = rect();
    if (!c || !r) return null;
    // The camera as it is now (frames are drawn on demand: it may have moved since the last).
    c.updateMatrixWorld();
    const v = new THREE.Vector3(p.x, p.y, p.z).project(c);
    if (v.z > 1 || v.z < -1) return null;
    return { x: ((v.x + 1) / 2) * r.width, y: ((1 - v.y) / 2) * r.height };
  };
  const rayAt = (e: Pick<PointerEvent, 'clientX' | 'clientY'>) => {
    const c = camera.current, r = rect();
    if (!c || !r) return null;
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), c);
    return ray.ray;
  };
  /** The pointer's angle about the box's middle, on the plane of its top. */
  const angleAt = (e: Pick<PointerEvent, 'clientX' | 'clientY'>, b: SectionBox) => {
    const ray = rayAt(e);
    if (!ray) return null;
    const hit = ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), -b.max[2]), new THREE.Vector3());
    if (!hit) return null;
    const c = boxCentre(b);
    return Math.atan2(hit.y - c.y, hit.x - c.x);
  };
  const centre = boxCentre(box);
  const origin = toScreen(centre);
  const axisDrag = (e: React.PointerEvent, axis: Axis, face?: FaceKey) => {
    const anchor = face ? faceHandle(box, face).at : centre;
    const coordinate = (p: Pick<PointerEvent, 'clientX' | 'clientY'>) => {
      const ray = rayAt(p);
      return ray && alongAxis(box, anchor, axis, ray.origin, ray.direction);
    };
    const initial = coordinate(e);
    if (initial == null) return;
    if (e.button !== 0) return;
    useSectionBox.setState({ axis });
    start(e, face ?? AXES[axis], p => {
      const at = coordinate(p);
      if (at == null) return null;
      const d = Math.round((at - initial) * 1000) / 1000;
      return face ? moveFace(box, face, (face[1] === '1' ? box.max : box.min)[axis] + d) : shiftSlice(box, axis, d);
    });
  };
  const lines = boxEdges(box).map(([a, b]) => [toScreen(a), toScreen(b)] as const).filter((l) => l[0] && l[1]);
  const turn = toScreen(rotateHandle(box)), corner = toScreen(boxEdges(box)[11][1]);
  return (
    <svg className="grip-overlay section-box">
      {lines.map(([a, b], i) => <line key={i} className="section-box-edge" x1={a!.x} y1={a!.y} x2={b!.x} y2={b!.y} />)}
      {FACES.map((f) => {
        const h = faceHandle(box, f);
        const at = toScreen(h.at), tip = toScreen({ x: h.at.x + h.out.x * 0.01, y: h.at.y + h.out.y * 0.01, z: h.at.z + h.out.z * 0.01 });
        if (!at) return null;
        // An arrow out of the face, the way it grows.
        let dx = tip ? tip.x - at.x : 0, dy = tip ? tip.y - at.y : -1;
        const len = Math.hypot(dx, dy) || 1;
        dx /= len; dy /= len;
        const p = (s: number, n: number) => `${at.x + dx * s - dy * n},${at.y + dy * s + dx * n}`;
        return (
          <g key={f} className={`section-box-handle${active === f ? ' active' : ''}`} data-face={f}
            onPointerDown={(e) => axisDrag(e, h.axis, f)}
            onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); openContextMenu(e.clientX, e.clientY, faceMenu(box, f)); }}>
            <circle cx={at.x} cy={at.y} r={9} className="section-box-hit" />
            <polygon points={`${p(16, 0)} ${p(4, 6)} ${p(4, -6)}`} />
            <circle cx={at.x} cy={at.y} r={4} />
          </g>
        );
      })}
      {origin && AXES.map((name, index) => {
        const axis = index as Axis;
        const {out} = faceHandle(box, (name.toLowerCase() + '1') as FaceKey);
        const tip = toScreen({ x: centre.x + out.x, y: centre.y + out.y, z: centre.z + out.z });
        if (!tip) return null;
        const x = tip.x - origin.x, y = tip.y - origin.y;
        const len = Math.hypot(x, y);
        if (len < 0.01) return null;
        const dx = x / len, dy = y / len;
        return <g key={name} data-shift={name} className={`section-box-handle slice-arrow` + (active === name ? ' active' : '')}
          transform={`translate(${origin.x} ${origin.y})`} onPointerDown={e => axisDrag(e, axis)}>
          <title>沿 {name} 轴移动剖面框</title>
          <g transform={`rotate(${Math.atan2(y,x)*180/Math.PI})`}>
            <path d="M 6 0 H 42" strokeWidth="2" stroke="currentColor" />
            <path d="M 45 0 L 35 -5 L 35 5 Z" fill="currentColor" />
            <rect x="10" y="-8" width="36" height="16" className="section-box-hit" />
          </g>
          <text x={dx*55} y={dy*55} textAnchor="middle" dominantBaseline="central">{name}</text>
        </g>;
      })}
      {turn && (
        <g className={`section-box-handle section-box-turn${active === 'turn' ? ' active' : ''}`} data-face="turn"
          onPointerDown={(e) => {
            const initial = angleAt(e, box);
            if (initial == null) return;
            start(e, 'turn', p => {
              const a = angleAt(p, box);
              if (a == null) return null;
              const step = p.shiftKey ? Math.PI / 12 : Math.PI / 180;
              return rotateBox(box, Math.round(((box.rot ?? 0) + a - initial) / step) * step);
            });
          }}>
          {corner && <line className="section-box-edge" x1={corner.x} y1={corner.y} x2={turn.x} y2={turn.y} />}
          <circle cx={turn.x} cy={turn.y} r={11} className="section-box-hit" />
          <path d={`M ${turn.x - 6} ${turn.y + 2} A 6 6 0 1 1 ${turn.x + 2} ${turn.y + 6}`} className="section-box-turn-arc" />
          <polygon points={`${turn.x - 9},${turn.y + 1} ${turn.x - 3},${turn.y + 1} ${turn.x - 6},${turn.y + 6}`} />
        </g>
      )}
    </svg>
  );
}
