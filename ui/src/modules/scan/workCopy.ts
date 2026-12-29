import { bindDocument, documentBinding, documentPath } from './production/modelIdentity';
import { studioFetch } from '../../engine/studio';
import { emptyPane, notify, select, useUi } from '../../app/store';
import { enter, openProject, saveDone } from '../../engine/files';
import { activeStorey, engineInBrowser, useSession } from '../../engine/session';
import { isGuest } from '../../engine/share';
import { itemOf } from '../../shell/browserSets';
import { showModelView, showPlan } from '../../shell/modelView';
import { useCamera } from '../../viewport/camera';
import { useSectionBox } from '../../viewport/sectionBox';
import { captureCamera, key3d, recall3d, remember3d, restoreCamera } from '../../viewport/viewState3d';
import { useWalk } from '../../viewport/walk';
import { zoomHost } from '../../viewport/zoom';
import { currentFloor, inspectFloor, useFloor } from './production/reviewFloors';
import { useCloudOverlay } from './production/cloudOverlay';
import { useScan } from './scan';

const normalized = (path: string) => path.replaceAll('\\', '/');
const currentPath = () => normalized(useSession.getState().doc?.path ?? '');

/** Resolve the open model, independently of the last project visited in the task browser. */
export function currentDirectCopy(path = currentPath()): { project: string; id: string } | undefined {
  const bound = documentBinding(normalized(path));
  if (bound) return bound;
  const match = normalized(path).match(/^(?:[A-Za-z]:)?\/.*\/projects\/([a-f0-9]+)\/direct\/([a-zA-Z0-9_-]{1,100})\/working\.lapin$/);
  return match ? { project: match[1], id: match[2] } : undefined;
}

/** A project ID identifies a scan. Copies of that project in other workspaces must remain independent. */
export function sameDirectProject(a: string, b: string): boolean {
  if (documentBinding(normalized(a)) && documentBinding(normalized(b)))
    return currentDirectCopy(a)?.project === currentDirectCopy(b)?.project;
  const root = (path: string) => currentDirectCopy(path) && normalized(path).replace(/[^/]+\/working\.lapin$/, '');
  const from = root(a);
  return !!from && from === root(b);
}

/** Check the full path returned by the local service, not just the document suffix. */
export async function checkDirectPath(project: string, id: string): Promise<void> {
  const path = currentPath();
  const file = normalized(await workingPath(id, project));
  if (path !== file || currentPath() !== file) throw new Error('当前工程不属于这份工作副本，请从版本图重新打开。');
}

export async function verifyDirectCopy(project: string, id: string): Promise<void> {
  const file = currentPath();
  await checkDirectPath(project, id);
  if (!(await saveDone()) || currentPath() !== file || useSession.getState().doc?.dirty)
    throw new Error('请先保存当前工作副本，再发起修订。');
}

async function workingPath(runId: string, project: string): Promise<string> {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(runId)) throw new Error('无效的任务编号。');
  if (!useSession.getState().connected || engineInBrowser || isGuest())
    throw new Error('请连接本机 Lapin 引擎后再编辑工作副本。');
  const response = await studioFetch('/api/direct/working', {
    method: 'POST', mode: 'same-origin', redirect: 'error', cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'X-Lapin-Studio': '1' },
    body: JSON.stringify({ id: runId, project }),
  });
  const result: { path?: string; modelFile?:string; error?: string } = await response.json();
  if (!response.ok || result.error) throw new Error(result.error || '无法准备工作副本。');
  const path = typeof result.path === 'string' ? normalized(result.path) : '';
  if (result.modelFile && path && path === documentPath(result.modelFile)) {
    bindDocument(result.modelFile,{project,id:runId});
    return result.path!;
  }
  if (typeof result.path !== 'string' || !/^[a-f0-9]+$/.test(project) ||
      !path.endsWith('/projects/' + project + '/direct/' + runId + '/working.lapin'))
    throw new Error('工作副本路径与任务不匹配。');
  return result.path;
}

let pending = false;
let frame = 0;

/** File → Open clears the tab state. Carry only the review viewpoint across related drafts.
 * Never carry selections, scene objects, document properties or the source's saved-view ID into 3D. */
function reviewView() {
  const { view, view3dId, drawingViewId, planViewId } = useUi.getState();
  const camera = useCamera.getState();
  const { box, hidden } = useSectionBox.getState();
  const kept = view === '3d' && camera.api && !useWalk.getState().start
    ? { ...captureCamera(camera), box } : recall3d(key3d(view === '3d' ? view3dId : null));
  const viewId = view === 'drawing' ? drawingViewId : view === 'plan' ? planViewId : null;
  const node = viewId && useSession.getState().nodes.get(viewId);
  const kind = node && itemOf(node)?.kind;
  const level = view === 'plan' && !planViewId ? activeStorey()?.id : undefined;
  const floor = currentFloor();
  if (floor && kept) kept.box = floor.previous.box;
  return { kept, hidden: floor ? floor.previous.hidden : hidden, viewId, kind, level, floor };
}

function resumeReview(snapshot: ReturnType<typeof reviewView>): boolean {
  const { kept, hidden, viewId, kind, level } = snapshot;
  const { nodes } = useSession.getState();
  // The native plan and drawing tabs already remember their centre and zoom by ID.
  if (kept?.pose) remember3d('3d', kept);
  const node = viewId && nodes.get(viewId);
  const item = node && itemOf(node);
  if (item && item.kind === kind) {
    showModelView(item);
    return true;
  }
  if (level && nodes.get(level)?.type === 'IfcBuildingStorey') {
    showPlan(level);
    return true;
  }
  if (viewId || level) notify('目标稿中没有相同视图，已返回三维。');
  if (!kept?.pose) return false;
  // A remounted viewport reads the seeded memory. A retained viewport needs the pose now.
  useSectionBox.setState({ box: kept.box ?? null, hidden: !!kept.box && hidden });
  useUi.setState({ ...emptyPane('3d'), tool: null });
  restoreCamera(useCamera.getState().api, kept);
  const { floor } = snapshot;
  if (floor && nodes.get(floor.id)?.type === 'IfcBuildingStorey') {
    inspectFloor(floor.id, false, floor.planCut);
    const next = currentFloor();
    if (next) useFloor.setState({ slice: { ...next, camera: floor.camera, storeyId: floor.storeyId } });
  }
  return true;
}

/** Locate in the mounted model without navigating to a draft or closing a comparison. */
export function locateInWorkingModel(project: string, draft: string, id: string): void {
  const current = currentDirectCopy();
  if (current?.project !== project || current.id !== draft) return;
  if (!useSession.getState().nodes.has(id)) { notify('当前模型中找不到该构件。'); return; }
  showModel(currentPath(), id);
}

function showModel(path: string, modelId?: string, fit = false): void {
  cancelAnimationFrame(frame);
  if (useUi.getState().screen === 'start') enter();
  const node = modelId ? useSession.getState().nodes.get(modelId) : undefined;
  if (modelId && !node) throw new Error('工作副本中找不到该对象，可能已被删除。');
  if (node?.type === 'LapinView') {
    const item = itemOf(node);
    if (!item) throw new Error('当前工作副本无法打开该视图。');
    useUi.setState({ tool: null });
    showModelView(item);
    return;
  }
  useUi.setState({ ...emptyPane('3d'), tool: null });
  if (!modelId) {
    // A direct draft can retain scan coordinates far from the default camera.
    // Frame it once on open. Returning to an edited copy keeps the user's zoom.
    if (!fit) return;
    const until = performance.now() + 5000;
    const fitDraft = () => {
      if (useUi.getState().view !== '3d' || currentPath() !== path) return;
      // The entity list can precede the render mesh. Fitting an empty scene
      // centres the camera on Lapin's fallback box instead of the scan.
      const nodes = useSession.getState().nodes;
      const api = useCamera.getState().api;
      // Include detached wings and entrances that the general "fit main body"
      // heuristic can discard. Never carry another project's framing across.
      const bounds = nodes.size && api?.boxOf?.([...nodes.keys()]);
      if (bounds && api?.fitBox) api.fitBox(bounds, false);
      else if (performance.now() < until) frame = requestAnimationFrame(fitDraft);
    };
    frame = requestAnimationFrame(fitDraft);
    return;
  }
  select(modelId);
  // Wait for the native 3D tab to mount and publish the selection's geometry.
  // Use the same zoom history as Shift+Z, and stop if the user moves on.
  const until = performance.now() + 5000;
  const focus = () => {
    const ui = useUi.getState();
    if (ui.view !== '3d' || ui.selection !== modelId || currentPath() !== path) return;
    if (zoomHost()?.fitSelection()) return;
    if (performance.now() < until) frame = requestAnimationFrame(focus);
    else notify('已选中构件，当前视图中没有可缩放的几何体。');
  };
  frame = requestAnimationFrame(focus);
}

/** Use File → Open, including its unsaved changes and open-elsewhere prompts.
 *  For another selection in this document, leave its pending edits and undo history intact. */
export async function openWorkCopy(runId: string, modelId: string | undefined, project: string): Promise<void> {
  if (pending) throw new Error('正在打开或保存工作副本，请稍后重试。');
  pending = true;
  try {
    const file = await workingPath(runId, project);
    const path = normalized(file);
    if (!(await saveDone())) throw new Error('当前工程保存失败，已取消切换。');
    const switching = currentPath() !== path;
    const survey = useCloudOverlay.getState().preview;
    const fromSurvey = survey?.path === null && survey.project === project && useUi.getState().view === '3d';
    const review = switching && project && !modelId && (fromSurvey || sameDirectProject(currentPath(), path)) ? reviewView() : null;
    if (switching && !(await openProject(file))) throw new Error('未打开工作副本。');
    if (currentPath() !== path) throw new Error('当前工程与任务工作副本不一致。');
    // Successive drafts reuse element IDs. An old signed-distance map belongs to the previous document.
    if (switching) useScan.setState(useScan.getInitialState());
    if (review) {
      cancelAnimationFrame(frame);
      if (resumeReview(review)) return;
    }
    const firstView = !recall3d('3d')?.pose && useUi.getState().view !== '3d';
    showModel(path, modelId, !!project && (switching || firstView));
  } finally { pending = false; }
}
