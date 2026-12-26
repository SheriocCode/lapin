/** Astra tasks live in the native 3D view. The two docks reuse the user's
 * panel placement, floating panels, keyboard shortcuts and split panes. */
import { createContext, type ReactNode } from 'react';
import { create } from 'zustand';
import { emptyPane, useUi } from '../../app/store';
import { columns, usePanels, type PanelsState } from '../../app/panels';

export const agentsEnabled = import.meta.env.VITE_LAPIN_AGENTS === '1' && import.meta.env.VITE_ENGINE !== 'worker';
export const pages = { task: 'scanTask', flow: 'scanFlow', review: 'scanReview', team: 'scanTeam', versions: 'scanVersions' } as const;
export type ScanPage = keyof typeof pages;
export type AgentCommand = ScanPage | 'new' | 'sources' | 'templates' | 'copy' | 'run' | 'edit' | 'recheck' | 'export' | 'inspect' | 'selection' | 'section' | 'existing' | 'commission';
export const labels: Record<ScanPage, string> = { task: '流程预览', flow: '工作流', review: '草稿审查', team: '团队与工具', versions: '正式版本' };
export function scanPage(view:string):ScanPage|undefined {
  return (Object.keys(pages) as ScanPage[]).find(key=>pages[key]===view);
}
export function workflowView(view:string) {
  const page=scanPage(view)
  return !!page && page!=='versions'
}
export const useCodexDock=create<{open:boolean}>(()=>({open:false}));
export function showCodex(){
  usePanels.setState({propsOpen:true,overlay:null});
  useCodexDock.setState({open:true});
}
export const useAgentCommand = create<{command?:AgentCommand; n:number}>(()=>({ n:0 }));
export function showScan(page:ScanPage, workflowPreview=false) {
  const state = useUi.getState();
  if (state.screen !== 'workspace') return;
  const tasks=page==='task'&&!workflowPreview
  useAstraDock.setState(tasks?{tasks:true,right:true,history:true}:{tasks:false})
  useCodexDock.setState({open:false})
  if(tasks){
    // Keep the existing pane (including a saved camera) when opening a dock.
    useUi.setState({
      ...(state.view==='3d'?{}:emptyPane('3d')),tab:'scanAgent',
      viewTabs:state.viewTabs.filter(t=>!workflowView(t.view)),
    })
  }else useUi.setState({ ...emptyPane(pages[page]), tab: 'scanAgent', tool: null });
  if (page==='review' || page==='task') {
    const panels=usePanels.getState();
    if(!panels.propsOpen||!panels.browserOpen)
      usePanels.setState({propsOpen:true,browserOpen:true,overlay:null});
  }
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
export function commandScan(command:AgentCommand) {
  if (command!=='edit') useCodexDock.setState({open:false});
  useAgentCommand.setState(s=>({command,n:s.n+1}));
}

export const useAstraDock = create<{ right: boolean; history: boolean; tasks?: boolean; directTask?: boolean }>(() => ({ right: true, history: false }));
export function showAstra() {
  usePanels.setState({propsOpen:true,overlay:null});
  useCodexDock.setState({open:false});
  useAstraDock.setState({right:true,tasks:false});
}
export function showHistory() {
  usePanels.setState({browserOpen:true,overlay:null});
  useAstraDock.setState({history:true});
}
export interface ScanSlots {
  direct?: { bar: ReactNode; history: ReactNode; panel: ReactNode };
  views:Record<ScanPage,ReactNode>;
  clouds?:ReactNode;
  browser:ReactNode;
  right:ReactNode;
  status:ReactNode;
  revision:string;
  workflow:boolean;
  canDiscuss:boolean;
  codex?:ReactNode;
}
export const AgentContext=createContext<ScanSlots|null>(null);
