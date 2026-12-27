import { afterEach, expect, it, vi } from 'vitest';
import { Vector3 } from 'three';
import { createOrbitCenter } from './orbitPoints';

afterEach(() => vi.unstubAllGlobals());

it('keeps an offscreen lock when a replacement pick misses or is cancelled', () => {
  const c = createOrbitCenter();
  const p = new Vector3(1, 2, 3);
  c.lock(p);
  c.showMarker(false);
  expect(c.useMode.getState().outside).toBe(true);
  c.useMode.setState({ mode: 'pick' });
  c.choose(0, 0);
  c.cancel();
  expect(c.point).toBe(p);
  c.showMarker(true);
  expect(c.useMode.getState()).toMatchObject({ outside: false, mode: 'fixed' });
});

it('loads only saved centers in the same coordinate space, even after remount', () => {
  const db = new Map();
  vi.stubGlobal('localStorage', { getItem: db.get.bind(db), setItem: db.set.bind(db) });
  const c = createOrbitCenter();
  c.setScope('doc:a');
  c.lock(new Vector3(1, 2, 3));
  c.save([{ name: 'Hall', xyz: [1, 2, 3] }]);
  c.setScope('doc:b');
  expect(c.point).toBeNull();
  expect(c.useMode.getState().saved).toEqual([]);
  const other = createOrbitCenter();
  other.setScope('doc:a');
  expect(other.useMode.getState().saved).toEqual([{ name: 'Hall', xyz: [1, 2, 3] }]);
  other.setScope('survey:a');
  expect(other.useMode.getState().saved).toEqual([]);
});

it('automatically remembers a successful new center across reloads, without collecting navigation gestures', () => {
  const db = new Map();
  vi.stubGlobal('localStorage', { getItem: db.get.bind(db), setItem: db.set.bind(db) });
  const c = createOrbitCenter();
  c.setScope('survey:alpha');
  c.useMode.setState({ mode: 'pick' });
  c.choose(0, 0);
  expect(c.entries()).toEqual([]);
  c.hit = () => new Vector3(1, 2, 3);
  c.choose(0, 0);
  c.reset();
  c.lock(new Vector3(4, 5, 6));
  c.useMode.setState({ mode: 'stand' });
  c.hit = () => new Vector3(7, 8, 9);
  c.choose(0, 0);
  const reopened = createOrbitCenter();
  reopened.setScope('survey:alpha');
  expect(reopened.entries()).toEqual([{ name: 'Orbit center 1', xyz: [1, 2, 3], recent: true }]);
  reopened.setScope('survey:beta');
  expect(reopened.entries()).toEqual([]);
});

it('moves repeat picks to the front and keeps pinned names outside the ten recent picks', () => {
  const c = createOrbitCenter();
  const pick = (x: number) => {
    c.hit = () => new Vector3(x, 0, 0);
    c.useMode.setState({ mode: 'pick' });
    c.choose(0, 0);
  };
  pick(1);
  pick(2);
  pick(1);
  expect(c.entries().map(p => p.xyz[0])).toEqual([1, 2]);
  c.pin(0, 'Hall');
  for (let x = 3; x <= 14; x++) pick(x);
  pick(1);
  expect(c.entries().map(p => p.xyz[0])).toEqual([1, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5]);
  expect(c.entries()[0]).toEqual({ name: 'Hall', xyz: [1, 0, 0] });
});
