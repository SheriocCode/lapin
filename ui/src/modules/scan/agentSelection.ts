/** Selection tools in Scan2BIM. Keep the generic Manage → Scan commands independent of work copies. */
import { useUi } from '../../app/store';
import { useSession } from '../../engine/session';
import { refreshRibbon } from '../../platform/ribbonTick';
import { cloudSpecs, isCloudLink, usePointClouds, viewClouds } from '../../viewport/pointClouds';
import { useSectionBox, type SectionBox } from '../../viewport/sectionBox';
import { fitSectionBoxToSelection, toggleSectionBox } from '../../viewport/sectionBoxTools';
import { view3dNode } from '../../viewport/storeys3d';
import { checkSelection, hasCloud, selectedElements, useScan } from './scan';
import { currentDirectCopy, currentWorkCopy, sameDirectProject } from './workCopy';

/** ScanSurface needs triangles. Lines, empty openings, cloud links and sub-elements have no surface to check. */
function solidSelection(): boolean {
  const { render, meshes, nodes } = useSession.getState();
  const ids = selectedElements();
  return ids.length > 0 && ids.every(id => {
    const item = render.get(id);
    if (!item || !nodes.has(id) || isCloudLink(nodes.get(id))) return false;
    const shared = item.instance && meshes.get(item.instance.mesh);
    return item.indices.length >= 3 || !!(shared?.parts ?? item.parts)?.some(p => p.indices.length >= 3);
  });
}

function defaultView(): boolean {
  const { view, view3dId } = useUi.getState();
  return view === '3d' && (view3dId === null || view3dId === '3d') && (!!currentWorkCopy() || !!currentDirectCopy());
}

// Only undo this button's own temporary box. A box replaced by the native tools belongs to the user.
let temporary: SectionBox | null = null;

export function sectionActive(): boolean {
  return !!temporary && temporary === useSectionBox.getState().box && defaultView();
}

export function canSectionSelection(): boolean {
  return useSectionBox.getState().box ? sectionActive() : defaultView() && solidSelection();
}

export function toggleSelectionSection(): void {
  if (!canSectionSelection()) return;
  // Both native commands persist the box in saved 3D views. Only {3D} is session-local.
  if (sectionActive()) {
    toggleSectionBox();
    temporary = null;
  } else {
    fitSectionBoxToSelection();
    temporary = useSectionBox.getState().box;
  }
  refreshRibbon();
}

export function canMeasure(): boolean {
  if (useScan.getState().running) return false;
  if (!currentWorkCopy()) return selectedElements().length > 0 && hasCloud();
  const { view, view3dId } = useUi.getState();
  if (view !== '3d' || !solidSelection()) return false;
  const { nodes } = useSession.getState();
  const active = view3dId && view3dId !== '3d' ? nodes.get(view3dId) : view3dNode(nodes);
  const clouds = cloudSpecs(nodes, viewClouds(active));
  // A task has exactly one source. The native command would otherwise combine visible links.
  return clouds.length === 1 && clouds[0].shown && usePointClouds.getState().status[clouds[0].id]?.state === 'ready';
}

export function measureSelection(): void {
  if (canMeasure()) void checkSelection();
}

/** The ribbon already watches selection and model version. Avoid refreshing it for every streamed tile or drag. */
export function watchSelectionTools(): () => void {
  const stops = [
    useUi.subscribe((s, was) => {
      if (s.view !== was.view || s.view3dId !== was.view3dId) refreshRibbon();
    }),
    useScan.subscribe((s, was) => { if (s.running !== was.running) refreshRibbon(); }),
    useSectionBox.subscribe((s, was) => {
      if (!!s.box !== !!was.box || s.box === temporary || was.box === temporary) refreshRibbon();
    }),
    usePointClouds.subscribe((s, was) => {
      if (Object.keys(s.status).some(id => s.status[id].state !== was.status[id]?.state)) refreshRibbon();
    }),
    useSession.subscribe((s, was) => {
      if (s.doc?.path !== was.doc?.path) {
        // A same-project draft swap can retain the exact temporary section box.
        if (!sameDirectProject(was.doc?.path ?? '', s.doc?.path ?? '')) temporary = null;
        refreshRibbon();
      }
    }),
  ];
  return () => stops.forEach(stop => stop());
}
