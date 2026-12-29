/** Astra tasks live in the native 3D view. The two docks reuse the user's
 * panel placement, floating panels, keyboard shortcuts and split panes. */
import { createContext, type ReactNode } from 'react';
import { create } from 'zustand';
import { desktop, homeLibrary } from '../../app/studioRecent';
import { emptyPane, notifyProblem, useUi } from '../../app/store';
import { columns, usePanels, type PanelsState, type WorkspaceTool } from '../../app/panels';

export const agentsEnabled = import.meta.env.VITE_LAPIN_AGENTS === '1' && import.meta.env.VITE_ENGINE !== 'worker';
export type BrowserView = 'tree' | 'changes' | 'native';
interface Navigation {
  browser: BrowserView;
  survey: boolean;
  reveal: number;
}
export const useNavigation=create<Navigation>(()=>({browser:'tree',survey:false,reveal:0}));
export function showChanges(){
  useNavigation.setState({browser:'changes'});
  usePanels.setState({browserOpen:true,overlay:null});
}
export function showTree(){
  useNavigation.setState(s=>({browser:'tree',reveal:s.reveal+1}));
  usePanels.setState({browserOpen:true,overlay:null});
}
export function showTool(workspaceTool:WorkspaceTool){
  usePanels.setState({workspaceTool,propsOpen:true,overlay:null});
}
export function showAstra(){ showTool('astra'); }
function needsProject() {
  if (!homeLibrary || desktop) return false;
  void import('@tauri-apps/api/core').then(({invoke})=>invoke('studio_home')).catch(e=>notifyProblem(String(e)));
  return true;
}
export const useAttachment = create<{requested:boolean}>(()=>({requested:false}));
export function showScan() { enterScanWorkspace(true); }
export function enterScanWorkspace(survey:boolean) {
  const state = useUi.getState();
  if (state.screen !== 'workspace') return;
  useNavigation.setState({survey,browser:'tree'});
  useUi.setState({...(state.view==='3d'?{}:emptyPane('3d')),tab:'scanAgent'});
  usePanels.setState({workspaceTool:'astra',propsOpen:true,browserOpen:true,overlay:null});
}
// Preserve the user's stored dock widths. On small screens keep enough
// room for the model and the native view tabs, including UI scaling.
export function scanColumns(s:PanelsState,scale:number) {
  const narrow=Math.min(1200,innerWidth/scale)
  if(narrow>=1200)return columns(s,scale)
  return columns({...s,
    browserWidth:Math.min(s.browserWidth,Math.max(180,Math.round(.206*narrow))),
    propsWidth:Math.min(s.propsWidth,Math.max(218,Math.round(.259*narrow)))},scale)
}
export function requestAttachment(){
  if(!needsProject())useAttachment.setState({requested:true});
}

export interface ScanSlots {
  cloudProperties?:ReactNode;
  tree:ReactNode;
  changes:ReactNode;
  bar?:ReactNode;
  inspectFloor?:(id:string)=>void;
  field?:ReactNode;
  astra:ReactNode;
}
export const AgentContext=createContext<ScanSlots|null>(null);
