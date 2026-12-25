import { showPropsTab } from '../../app/panels';
import { emptyPane, notify, select, useUi } from '../../app/store';
import { enter, openProject, saveDone, saveProject } from '../../engine/files';
import { engineInBrowser, useSession } from '../../engine/session';
import { isGuest } from '../../engine/share';
import { zoomHost } from '../../viewport/zoom';
import { useScan } from './scan';

const normalized = (path: string) => path.replaceAll('\\', '/');
const currentPath = () => normalized(useSession.getState().doc?.path ?? '');
const runOf = (path: string) => path.match(/^(?:[A-Za-z]:)?\/.*\/runs\/([a-zA-Z0-9_-]{1,100})\/working\.lapin$/)?.[1];

/** Derive the task from Lapin's actual document, including File → Open recent and Save as. */
export function currentWorkCopy(): string | undefined {
  return runOf(currentPath());
}

async function workingPath(runId: string): Promise<string> {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(runId)) throw new Error('无效的任务编号。');
  if (!useSession.getState().connected || engineInBrowser || isGuest())
    throw new Error('请连接本机 Lapin 引擎后再编辑工作副本。');
  const response = await fetch('/api/working', {
    method: 'POST', mode: 'same-origin', redirect: 'error', cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'X-Lapin-Studio': '1' },
    body: JSON.stringify({ id: runId }),
  });
  const result: { path?: string; error?: string } = await response.json();
  if (!response.ok || result.error) throw new Error(result.error || '无法准备工作副本。');
  if (typeof result.path !== 'string' || runOf(normalized(result.path)) !== runId)
    throw new Error('工作副本路径与任务不匹配。');
  return result.path;
}

let pending = false;
let frame = 0;

function showModel(path: string, modelId?: string): void {
  cancelAnimationFrame(frame);
  if (useUi.getState().screen === 'start') enter();
  useUi.setState({ ...emptyPane('3d'), tool: null });
  if (!modelId) return;
  if (!useSession.getState().nodes.has(modelId)) throw new Error('工作副本中找不到该构件，可能已被删除。');
  select(modelId);
  showPropsTab('properties');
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
export async function openWorkCopy(runId: string, modelId?: string): Promise<void> {
  if (pending) throw new Error('正在打开或保存工作副本，请稍后重试。');
  pending = true;
  try {
    const file = await workingPath(runId);
    const path = normalized(file);
    if (!(await saveDone())) throw new Error('当前工程保存失败，已取消切换。');
    const switching = currentPath() !== path;
    if (switching && !(await openProject(file))) throw new Error('未打开工作副本。');
    if (currentPath() !== path) throw new Error('当前工程与任务工作副本不一致。');
    // Successive drafts reuse element IDs. An old signed-distance map belongs to the previous document.
    if (switching) useScan.setState(useScan.getInitialState());
    showModel(path, modelId);
  } finally { pending = false; }
}

/** Recheck the exact path before a normal Save. Never retarget a Save as or a different project. */
export async function saveWorkCopy(runId: string): Promise<void> {
  if (pending) throw new Error('正在打开或保存工作副本，请稍后重试。');
  if (currentWorkCopy() !== runId) throw new Error('请先在 Lapin 中打开当前任务的工作副本。');
  pending = true;
  try {
    const path = normalized(await workingPath(runId));
    if (!(await saveDone())) throw new Error('上次保存失败，请重试。');
    if (currentPath() !== path) throw new Error('当前工程已切换，未保存工作副本。');
    if (!(await saveProject())) throw new Error('保存工作副本失败。');
    if (currentPath() !== path || useSession.getState().doc?.dirty)
      throw new Error('保存期间工程已切换或又有修改，请重新保存后复测。');
  } finally { pending = false; }
}
