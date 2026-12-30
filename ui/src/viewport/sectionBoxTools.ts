/** The section box's commands (View → Section box, Cut at plan, Align), for the ribbon and the 3D view's chip; a saved 3D view keeps its box. */

import { notify, useUi } from '../app/store';
import { activeStorey, execute, query, useSession } from '../engine/session';
import { useCamera } from './camera';
import { localBounds, storeyRange, withRange } from './sectionSlice';
import { num, storeys } from '../engine/model';
import { modelBounds, rotateBox, runOf, selectionBounds, useSectionBox, type FaceKey, type FaceViewKind, type SectionBox } from './sectionBox';

/** The saved 3D view in front, if one is (not {3D}, which keeps no box). */
const savedView = (): string | null => {
  const ui = useUi.getState();
  const id = ui.view === '3d' ? ui.view3dId : null;
  return id && id !== '3d' && useSession.getState().nodes.get(id)?.props.kind === '3d' ? id : null;
};

/** The box as the 3D view now has it, kept by the saved 3D view in front (one undo step); {3D} keeps it only while open. */
export function commitBox(): void {
  const id = savedView();
  if (!id) return;
  const box = useSectionBox.getState().box;
  const kept = useSession.getState().nodes.get(id)?.props.sectionBox ?? null;
  if (JSON.stringify(kept) === JSON.stringify(box)) return;
  void execute('view.setSectionBox', { id, box });
}

export const setSection = (box: SectionBox | null) => { useSectionBox.setState(box ? { box } : { box: null, hidden: false }); commitBox(); };

// Use the actual visible scene before clipping. Framing the camera deliberately uses
// different extents (dense core only), which can leave out a whole scan station.
export function visibleBounds(rot = 0, pad = 0.5): SectionBox | null {
  const api = useCamera.getState().api;
  if (!api?.sectionExtent || useUi.getState().view !== '3d') {
    const { render, meshes } = useSession.getState();
    return modelBounds(render.values(), pad, rot, meshes);
  }
  const b = api.sectionExtent();
  return b && localBounds([b.min.x,b.min.y,b.min.z], [b.max.x,b.max.y,b.max.z], rot, pad);
}

export function fitSectionBox(): void {
  const box = visibleBounds(useSectionBox.getState().box?.rot);
  if (box) setSection(box);
  else notify(emptyScene);
}
const emptyScene = '请先显示模型或点云。';

export function cutAtStorey(): void {
  const level = activeStorey();
  if (!level) return;
  const b = visibleBounds(useSectionBox.getState().box?.rot, 0);
  if (!b) { notify(emptyScene); return; }
  const levels = storeys(useSession.getState()).map(n => num(n, 'elevation'));
  const range = storeyRange(num(level, 'elevation'), levels, b.max[2]);
  if (!range) { notify(noLevelData); return; }
  useUi.setState({ view: '3d' });
  const base = { ...b, min: [b.min[0] - 0.1, b.min[1] - 0.1, b.min[2]], max: [b.max[0] + 0.1, b.max[1] + 0.1, b.max[2]] } satisfies SectionBox;
  useSectionBox.setState({ axis: 2 });
  setSection(withRange(base, 2, ...range));
}
const noLevelData = '当前标高以上没有足够的可见数据。';

/** The box round the selected elements (as it is turned), with a small margin; the box turned on when it was off. Nothing selected or drawn: a note, the box as it was. */
export function fitSectionBoxToSelection(): void {
  const { selected } = useUi.getState();
  const { render, meshes } = useSession.getState();
  const box = selectionBounds(selected, render, useSectionBox.getState().box?.rot ?? 0, meshes);
  if (!box) { notify('Select one or more elements shown in 3D to put the box round them.'); return; }
  if (!useSectionBox.getState().box) useUi.setState({ view: '3d' });
  setSection(box);
}

/** The section box on (round the model, in the 3D view), or off. */
export function toggleSectionBox(): void {
  if (useSectionBox.getState().box) { setSection(null); return; }
  useUi.setState({ view: '3d' });
  fitSectionBox();
}

/** The box turned the way the selected element runs in plan (a wall's axis), about its middle. */
export function alignSectionBox(): void {
  const box = useSectionBox.getState().box;
  if (!box) return;
  const id = useUi.getState().selected[0];
  const angle = runOf(id ? useSession.getState().render.get(id) : undefined);
  if (angle == null) { notify('Select a wall, a beam or another element to turn the box the way it runs.'); return; }
  // The nearest of the four ways it runs: the box turns as little as it can.
  const now = box.rot ?? 0;
  const quarter = Math.PI / 2;
  setSection(rotateBox(box, angle + Math.round((now - angle) / quarter) * quarter));
}

/**
 * A 2D view made from a face of the box (report #217): a section looking into the box, an elevation, a plan or a
 * ceiling plan, as deep as the box and cropped to it (one undo step, view.fromSectionBox); the new view opens.
 */
export async function viewFromFace(face: FaceKey, kind: FaceViewKind): Promise<void> {
  const box = useSectionBox.getState().box;
  if (!box) return;
  // A refusal (an elevation on a face that looks along no compass side) lands in the session's error, as any command's.
  const r = await execute('view.fromSectionBox', { box, face, kind }) as { id?: string; storeyId?: string } | null;
  if (!r?.id) return;
  if (r.storeyId) useUi.setState({ view: 'plan', storeyId: r.storeyId, planViewId: r.id, selection: r.id, selected: [r.id] });
  else useUi.setState({ view: 'drawing', drawingViewId: r.id, selection: r.id, selected: [r.id] });
}

/**
 * The box's top at the active storey's plan cut (its view range's cut plane;
 * 1.20 m over the storey when it has no plan yet), so the storey reads in 3D
 * as its plan cuts it, with what is under it.
 */
export async function cutAtPlan(): Promise<void> {
  const storey = activeStorey();
  if (!storey) return;
  const nodes = useSession.getState().nodes;
  const ui = useUi.getState();
  const plan = (ui.planViewId && nodes.get(ui.planViewId)?.props.storeyId === storey.id ? nodes.get(ui.planViewId) : undefined)
    ?? [...nodes.values()].find((n) => n.type === 'LapinView' && n.props.kind === 'plan' && n.props.storeyId === storey.id);
  const range = plan ? await query<{ resolved: { cut: number } }>('view.range', { id: plan.id }) : null;
  if (useUi.getState().view3dId !== ui.view3dId || activeStorey()?.id !== storey.id) return;
  const cut = range?.resolved.cut ?? num(storey, 'elevation') + 1.2;
  const box = useSectionBox.getState().box ?? visibleBounds();
  if (!box) return;
  useUi.setState({ view: '3d' });
  useSectionBox.setState({ axis: 2 });
  setSection(withRange(box, 2, Math.min(num(storey, 'elevation'), box.min[2], cut - 0.05), cut));
}
