import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointer } from 'react';
import { useUi } from '../app/store';
import { useSession } from '../engine/session';
import { useSectionBox, type SectionBox } from './sectionBox';
import { commitBox } from './sectionBoxTools';

// A pointer gesture owns only its own preview, never a replacement from undo or another view.
export function useSectionGesture() {
  const [active, setActive] = useState<string | null>(null);
  const stop = useRef<(() => void) | null>(null);
  const id = useUi(s => s.view3dId);
  const path = useSession(s => s.doc?.path);
  useLayoutEffect(() => () => stop.current?.(), [id, path]);
  function start(e: ReactPointer, handle: string, project: (pointer: PointerEvent) => SectionBox | null) {
    const from = useSectionBox.getState().box;
    if (stop.current || !from || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const pointer = e.pointerId;
    const target = e.currentTarget;
    target.setPointerCapture?.(pointer);
    setActive(handle);
    let last = from;
    let frame = 0;
    let pending: PointerEvent | null = null;
    function flush() {
      frame = 0;
      if (!pending || useSectionBox.getState().box !== last) return;
      const box = project(pending);
      pending = null;
      if (box) {
        last = box;
        useSectionBox.setState({ box, dragging: true });
      }
    }
    function move(p: PointerEvent) {
      if (p.pointerId !== pointer) return;
      pending = p;
      if (!frame) frame = requestAnimationFrame(flush);
    }
    function finish(commit: boolean) {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', release, true);
      window.removeEventListener('pointercancel', lost, true);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', key, true);
      target.removeEventListener('lostpointercapture', cancel);
      stop.current = null;
      setActive(null);
      if (commit) flush();
      const owns = useSectionBox.getState().box === last;
      useSectionBox.setState(owns && !commit ? { box: from, dragging: false } : { dragging: false });
      if (owns && commit && last !== from) commitBox();
    }
    function release(p: PointerEvent) { if (p.pointerId === pointer) finish(true); }
    function lost(p: PointerEvent) { if (p.pointerId === pointer) cancel(); }
    function cancel() { finish(false); }
    function key(k: KeyboardEvent) {
      if (k.key === 'Escape') { k.preventDefault(); k.stopPropagation(); cancel(); }
    }
    stop.current = cancel;
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', lost, true);
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', key, true);
    target.addEventListener('lostpointercapture', cancel);
  }
  return { active, start };
}
