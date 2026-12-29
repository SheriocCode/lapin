import { create } from 'zustand';
import { Vector3 } from 'three';

type Mode = 'auto' | 'pick' | 'miss' | 'fixed' | 'stand' | 'standMiss';
export interface SavedCenter { name: string; xyz: [number, number, number]; recent?: boolean }
const key = (scope: string) => 'lapin.orbitCenters.v1:' + scope;

function read(scope: string): SavedCenter[] {
  if (!scope) return [];
  try {
    const entries = JSON.parse(localStorage.getItem(key(scope)) ?? '[]');
    return Array.isArray(entries) ? entries.filter(item => typeof item?.name === 'string' &&
      Array.isArray(item.xyz) && item.xyz.length === 3 && item.xyz.every(Number.isFinite)) : [];
  } catch { return []; }
}

const RECENT_LIMIT = 10;

export function centerIndex(saved: SavedCenter[], point: Vector3 | null) {
  return saved.findIndex(p => point && point.distanceToSquared(new Vector3(...p.xyz)) < 1e-8);
}

export function nextCenterName(saved: SavedCenter[], prefix: string) {
  const names = new Set(saved.map(p => p.name));
  let n = 1;
  while (names.has(prefix + ' ' + n)) n++;
  return prefix + ' ' + n;
}

/** Named and pinned centers never count towards the rolling list of picks. */
function rememberPick(saved: SavedCenter[], point: Vector3, prefix: string) {
  const match = saved[centerIndex(saved, point)];
  if (match && !match.recent) return saved;
  const entry: SavedCenter = match ?? {
    name: nextCenterName(saved, prefix), xyz: [point.x, point.y, point.z], recent: true,
  };
  const recent = saved.filter(p => p.recent && p !== match);
  return [...saved.filter(p => !p.recent), entry, ...recent.slice(0, RECENT_LIMIT - 1)];
}

/** The lock is per pane. The list belongs to the document or standalone survey. */
export function createOrbitCenter() {
  const useMode = create<{
    mode: Mode; menu: boolean; outside: boolean; saved: SavedCenter[]; temporary: boolean;
  }>(() => ({ mode: 'auto', menu: false, outside: false, saved: [], temporary: true }));
  let scope = '';
  const center = {
    useMode,
    id: Symbol('3d pane'),
    stand: (_point: Vector3) => {},
    walkHere: () => {},
    flyHere: () => {},
    focus: (_point: Vector3) => {},
    orbitHere: () => {},
    marker: null as HTMLSpanElement | null,
    point: null as Vector3 | null,
    dragging: null as Vector3 | null,
    hit: null as ((x: number, y: number) => Vector3 | null) | null,
    repaint: () => {},
    syncDocument: () => {},
    reset() {
      center.point = null;
      if (center.marker) center.marker.hidden = true;
      useMode.setState({ mode: 'auto', menu: false, outside: false });
    },
    setScope(next: string) {
      if (scope === next) return;
      scope = next;
      center.reset();
      useMode.setState({ saved: read(scope), temporary: !scope });
    },
    entries() {
      const { saved, temporary } = useMode.getState();
      return temporary ? saved : read(scope);
    },
    toggleMenu() {
      const { menu, saved } = useMode.getState();
      // Another pane may have changed the same document's list.
      useMode.setState({ menu: !menu, saved: menu ? saved : center.entries() });
    },
    save(saved: SavedCenter[]) {
      let temporary = !scope;
      if (scope) {
        try { localStorage.setItem(key(scope), JSON.stringify(saved)); }
        catch { temporary = true; }
      }
      useMode.setState({ saved, temporary });
    },
    pin(index: number, name: string) {
      const { saved } = useMode.getState();
      const item = saved[index];
      if (!item) return;
      const pinned = { name, xyz: item.xyz };
      center.save(item.recent ? [pinned, ...saved.filter(p => p !== item)] :
        saved.map(p => p === item ? pinned : p));
    },
    cancel() {
      useMode.setState({ mode: center.point ? 'fixed' : 'auto', menu: false });
    },
    lock(point: Vector3) {
      center.point = point;
      useMode.setState({ mode: 'fixed', outside: false, menu: false });
      center.repaint();
    },
    choose(x: number, y: number, prefix = 'Orbit center') {
      const hit = center.hit?.(x, y) ?? null;
      const { mode } = useMode.getState();
      const stand = mode === 'stand' || mode === 'standMiss';
      if (!hit) { useMode.setState({ mode: stand ? 'standMiss' : 'miss' }); return; }
      center.lock(hit);
      if (stand) center.stand(hit);
      else if (mode === 'pick' || mode === 'miss') center.save(rememberPick(center.entries(), hit, prefix));
    },
    showMarker(visible: boolean) {
      if (center.marker) center.marker.hidden = !visible;
      if (center.point && useMode.getState().outside !== !visible) useMode.setState({ outside: !visible });
    },
  };
  return center;
}

export type Center = ReturnType<typeof createOrbitCenter>;
