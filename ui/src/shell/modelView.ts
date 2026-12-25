import { useUi } from '../app/store';
import { useSession } from '../engine/session';
import { useCamera } from '../viewport/camera';
import { forgetPose, key3d, savedPose } from '../viewport/viewState3d';
import type { BrowserItem } from './browserSets';

// A plan's own view is selected too, so its properties (discipline, style, range, storeys shown, reference level) come to the panel; a level's default plan has no entity to select.
export const showPlan = (id: string, planViewId: string | null = null) => useUi.setState({ view: 'plan', storeyId: id, planViewId, selection: planViewId, selected: planViewId ? [planViewId] : [] });
export const showDrawing = (id: string) => useUi.setState({ view: 'drawing', drawingViewId: id, selection: id, selected: [id] });
export const show3d = (id: string | null) => {
  // A saved view opened goes to the camera it keeps (in-app report #342), not to where it was last orbited this session; opened
  // again while in front, it goes back there at once.
  const saved = id ? savedPose(useSession.getState().nodes.get(id)?.props.camera) : null;
  if (id && saved) {
    forgetPose(key3d(id));
    const ui = useUi.getState();
    const api = useCamera.getState().api;
    if (ui.view === '3d' && ui.view3dId === id && api) { api.setOrtho(saved.ortho); api.setTwoPoint?.(saved.twoPoint); api.orbitTo(saved.pose, false); }
  }
  useUi.setState({ view: '3d', view3dId: id, ...(id ? { selection: id, selected: [id] } : {}) });
};

/** Same navigation from the project tree, sheet contents and a revision. */
export function showModelView(item: BrowserItem) {
  if (item.kind === 'plan' || item.kind === 'site') showPlan(item.storeyId ?? '', item.node ? item.id : null);
  else if (item.kind === '3d') show3d(item.node ? item.id : null);
  else showDrawing(item.id);
}
