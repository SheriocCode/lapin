/** A wall proposal belongs to one selection in one local Lapin revision. Only the
 * numeric displacement crosses back from the agent. Lapin builds the actual command. */
import { useEffect } from 'react';
import * as THREE from 'three';
import { create } from 'zustand';
import { useUi } from '../../app/store';
import { inWorld } from '../../engine/instances';
import { usePending } from '../../engine/pending';
import type { DocState, NodeDto, Props } from '../../engine/protocol';
import { engineInBrowser, execute, previewImpact, useSession, type SessionState } from '../../engine/session';
import { isGuest, useShare } from '../../engine/share';
import type { Overlay3DProps } from '../../platform/module';
import { useScope } from '../../platform/scope';
import { arcOf } from '../../viewport/arc';
import type { Impact } from '../../viewport/impactReview';

interface Axis { x1: number; y1: number; x2: number; y2: number; arc: number }
export interface WallContext extends Axis {
  id: string; version: number; storeyId: string | null;
  joined: string[]; joinedCount: number; openingCount: number; hosted: string[]; hostedCount: number;
}

// The local identity stays out of all JSON. Even a freshly opened copy with identical
// ids and version has a different DocState and cannot inherit the proposal.
const identities = new WeakMap<WallContext, { doc: DocState; node: NodeDto }>();

function axis(props: Props): Axis | undefined {
  const c = arcOf(props);
  if (!c || ![c.a.x, c.a.y, c.b.x, c.b.y, c.rise].every(Number.isFinite)) return;
  return { x1: c.a.x, y1: c.a.y, x2: c.b.x, y2: c.b.y, arc: c.rise };
}

function links(s: SessionState, id: string) {
  const joined = new Set<string>(), openings = new Set<string>(), hosted = new Map<string, string>();
  for (const r of s.relations.values()) {
    if (r.class === 'IfcRelConnectsPathElements') {
      const others = r.relating === id ? r.related : r.related.includes(id) ? [r.relating] : [];
      for (const other of others) if (s.nodes.get(other)?.type === 'IfcWall') joined.add(other);
    } else if (r.class === 'IfcRelVoidsElement' && r.relating === id) {
      for (const other of r.related) if (s.nodes.get(other)?.type === 'IfcOpeningElement') openings.add(other);
    }
  }
  for (const r of s.relations.values()) if (r.class === 'IfcRelFillsElement' && openings.has(r.relating)) {
    for (const other of r.related) {
      const type = s.nodes.get(other)?.type;
      if (type === 'IfcDoor' || type === 'IfcWindow') hosted.set(other, r.relating);
    }
  }
  return { joined, openings, hosted };
}

function selected(s: SessionState) {
  const { selected, selection } = useUi.getState();
  if (selected.length !== 1 || selected[0] !== selection || !s.connected || !s.doc
    || engineInBrowser || isGuest() || useShare.getState().status?.active || usePending.getState().n || useScope.getState().scope) return;
  const file = s.doc.path?.replaceAll('\\', '/');
  if (file && /\/projects\/[^/]+\/(runs|versions)\//i.test(file) && !/\/runs\/[^/]+\/working\.lapin$/i.test(file)) return;
  const node = s.nodes.get(selected[0]);
  if (node?.type === 'IfcWall' && node.editable) return node;
}

export function captureWall(): WallContext | undefined {
  const s = useSession.getState();
  const node = selected(s);
  const a = node && axis(node.props);
  if (!node || !s.doc || !a || a.arc !== 0) return;
  const { joined, openings, hosted } = links(s, node.id);
  const context = Object.freeze({
    id: node.id, ...a, storeyId: node.storeyId, version: s.version,
    joined: [...joined].slice(0, 32), joinedCount: joined.size, openingCount: openings.size,
    hosted: [...hosted.keys()].slice(0, 32), hostedCount: hosted.size,
  });
  identities.set(context, { doc: s.doc, node });
  return context;
}

function current(before: WallContext) {
  const s = useSession.getState(), identity = identities.get(before);
  return !!identity && s.version === before.version && s.doc === identity.doc && selected(s) === identity.node;
}

function step(before: WallContext, dxMm: number, dyMm: number) {
  if (!current(before)) throw new Error('工程、版本或选中墙体已变化，请重新提案。');
  const length = Math.hypot(dxMm, dyMm);
  if (!Number.isFinite(dxMm) || !Number.isFinite(dyMm) || length < 0.1 || length > 1000)
    throw new Error('平移距离应在 0.1 至 1000 mm 范围内。');
  const dx = dxMm / 1000, dy = dyMm / 1000;
  return { id: before.id, x1: before.x1 + dx, y1: before.y1 + dy, x2: before.x2 + dx, y2: before.y2 + dy, moveJoinedEnds: true };
}

const command = 'architecture.updateWall';
type Preview = { changed?: { id: string; props: Props }[]; removed?: string[]; impact?: Impact; problem?: string };
type Ghost = { before: WallContext; dxMm: number; dyMm: number; impact: Impact };
const useGhost = create<{ ghost: Ghost | null }>(() => ({ ghost: null }));
let generation = 0;
let release: (() => void)[] = [];

export function clearWallPreview() {
  generation++;
  for (const stop of release) stop();
  release = [];
  useGhost.setState({ ghost: null });
}

const same = (a: Axis | undefined, b: Axis) => !!a && Math.max(Math.abs(a.x1 - b.x1), Math.abs(a.y1 - b.y1),
  Math.abs(a.x2 - b.x2), Math.abs(a.y2 - b.y2), Math.abs(a.arc - b.arc)) <= 1e-6;

/** Run the real command on the engine's disposable copy, before enabling the review. */
export async function previewWallMove(before: WallContext, dxMm: number, dyMm: number): Promise<string> {
  clearWallPreview();
  const args = step(before, dxMm, dyMm), ticket = generation;
  const result = await previewImpact<Preview>(command, args);
  if (ticket !== generation || !current(before)) throw new Error('预览已失效，请重新选择墙体。');
  if (!result?.impact || result.problem) throw new Error(result?.problem || 'Lapin 暂时无法验证该改动。');
  const { elements } = result.impact;
  const problem = elements.find(e => e.problem)?.problem;
  if (problem) throw new Error('试移产生新问题，已停止。' + problem);
  if (result.removed?.length || elements.some(e => e.change === 'removed')) throw new Error('试移将移除构件，已停止。');
  const wall = result.changed?.find(n => n.id === before.id);
  if (!wall || !same(axis(wall.props), { ...args, arc: before.arc }))
    throw new Error('试移后的墙端与提案不符，请核对连接约束。');
  const invalidate = () => { if (!current(before)) clearWallPreview(); };
  release = [useUi.subscribe(invalidate), useSession.subscribe(invalidate), useShare.subscribe(invalidate),
    usePending.subscribe(invalidate), useScope.subscribe(invalidate)];
  useGhost.setState({ ghost: { before, dxMm, dyMm, impact: result.impact } });
  const walls = elements.filter(e => e.id !== before.id && e.type === 'IfcWall').length;
  const fills = elements.filter(e => e.type === 'IfcWindow' || e.type === 'IfcDoor').length;
  return `试移通过，另有 ${walls} 面墙、${fills} 个门窗的包围盒发生变化。未写入模型。`;
}

/** One normal undoable command, no save. The command returns null on success too,
 * so verify the actual endpoints and relationships in the native session diff. */
export async function applyWallMove(before: WallContext, dxMm: number, dyMm: number): Promise<string> {
  const args = step(before, dxMm, dyMm);
  const ghost = useGhost.getState().ghost;
  if (!ghost || ghost.before !== before || ghost.dxMm !== dxMm || ghost.dyMm !== dyMm)
    throw new Error('请先预览当前提案。');
  clearWallPreview();
  const prior = useSession.getState(), old = links(prior, before.id);
  await execute(command, args);
  const after = useSession.getState();
  if (after.error) throw new Error(after.error);
  // A snapshot request from another window and multipart diffs also increment the version.
  if (!after.connected || after.doc?.path !== prior.doc?.path || after.version <= before.version)
    throw new Error('无法确认本次操作对应的模型版本，请检查当前工程和撤销记录。');
  const target = after.nodes.get(before.id);
  const exact = target && same(axis(target.props), { ...args, arc: before.arc });
  const now = links(after, before.id);
  let moved = 0;
  for (const id of old.joined) {
    const a = prior.nodes.get(id), b = after.nodes.get(id);
    const oldAxis = a && axis(a.props);
    if (oldAxis && b && !same(axis(b.props), oldAxis)) moved++;
  }
  const lost = [...old.joined].filter(id => !now.joined.has(id));
  const added = [...now.joined].filter(id => !old.joined.has(id));
  const kept = [...old.hosted].filter(([id, host]) => now.hosted.get(id) === host).length;
  const effects = [`相邻墙轴线变化 ${moved}/${old.joined.size}，门窗宿主保留 ${kept}/${old.hosted.size}。`];
  if (lost.length) effects.push(`断开连接 ${lost.slice(0, 5).join('、')}。`);
  if (added.length) effects.push(`新增连接 ${added.slice(0, 5).join('、')}。`);
  if (!exact) effects.push('实际墙端与提案不符。');
  if (!exact || lost.length || added.length || kept !== old.hosted.size) effects.push('请复核，必要时撤销。');
  return '已执行，未保存。' + (exact ? '两端位移已核对。' : '') + effects.join('');
}

/** Cyan is the selected wall translated rigidly, amber outlines are the engine's
 * predicted bounds of affected elements. Joins are rebuilt on apply. */
export function CodexWallGhost3D({ scene, canvas, invalidate }: Overlay3DProps) {
  const ghost = useGhost(s => s.ghost);
  useEffect(() => {
    if (!ghost || !scene) return;
    let frame = 0;
    const group = new THREE.Group();
    const host = canvas.current, refresh = invalidate?.current;
    const show = () => {
      if (!scene.current) { frame = requestAnimationFrame(show); return; }
      const { render, meshes } = useSession.getState();
      const item = render.get(ghost.before.id);
      if (item) {
        const wall = inWorld(item, meshes);
        for (const p of wall.parts?.length ? wall.parts : [wall]) {
          if (!p.indices.length) continue;
          const geometry = new THREE.BufferGeometry();
          geometry.setAttribute('position', new THREE.BufferAttribute(p.positions, 3));
          geometry.setIndex(new THREE.BufferAttribute(Uint32Array.from(p.indices), 1));
          const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
            color: '#29d6ce', opacity: 0.5, transparent: true, depthWrite: false, side: THREE.DoubleSide,
          }));
          mesh.position.set(ghost.dxMm / 1000, ghost.dyMm / 1000, 0);
          group.add(mesh);
        }
      }
      for (const e of ghost.impact.elements) {
        if (!e.after || e.id === ghost.before.id) continue;
        const [lo, hi] = e.after;
        group.add(new THREE.Box3Helper(new THREE.Box3(new THREE.Vector3(...lo), new THREE.Vector3(...hi)), 0xe09a12));
      }
      group.traverse(o => { o.raycast = () => undefined; o.renderOrder = 4; });
      scene.current.add(group);
      if (host) host.dataset.codexWallGhost = ghost.before.id;
      refresh?.();
    };
    show();
    return () => {
      cancelAnimationFrame(frame);
      group.removeFromParent();
      if (host) delete host.dataset.codexWallGhost;
      for (const o of group.children) if (o instanceof THREE.Mesh || o instanceof THREE.Box3Helper) {
        o.geometry.dispose();
        (o.material as THREE.Material).dispose();
      }
      refresh?.();
    };
  }, [ghost, scene, canvas, invalidate]);
  return null;
}
