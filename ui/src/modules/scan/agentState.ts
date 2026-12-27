/** Astra tasks live in the native 3D view. The two docks reuse the user's
 * panel placement, floating panels, keyboard shortcuts and split panes. */
import { createContext, type ReactNode } from 'react';
import { create } from 'zustand';
import { emptyPane, useUi } from '../../app/store';
import { columns, usePanels, type PanelsState } from '../../app/panels';

export const agentsEnabled = import.meta.env.VITE_LAPIN_AGENTS === '1' && import.meta.env.VITE_ENGINE !== 'worker';
export type AgentCommand = 'task' | 'new' | 'sources' | 'existing' | 'commission' | 'versions';
export const useCodexDock=create<{open:boolean;question?:{path:string;text:string}}>(()=>({open:false}));
export function showCodex(){
  usePanels.setState({propsOpen:true,overlay:null});
  useAstraDock.setState({right:true,history:false});
  useCodexDock.setState({open:true});
}
export const useAgentCommand = create<{command?:AgentCommand; n:number}>(()=>({ n:0 }));
export function showScan() {
  const state = useUi.getState();
  if (state.screen !== 'workspace') return;
  useAstraDock.setState({tasks:true,right:true,history:false,clouds:true});
  useCodexDock.setState({open:false});
  useUi.setState({...(state.view==='3d'?{}:emptyPane('3d')),tab:'scanAgent'});
  usePanels.setState({propsOpen:true,browserOpen:true,overlay:null});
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
  useCodexDock.setState({open:false});
  useAgentCommand.setState(s=>({command,n:s.n+1}));
}

export const useAstraDock = create<{ right: boolean; history: boolean; clouds?:boolean; tasks?: boolean }>(() => ({ right: true, history: false }));
export function showAstra() {
  usePanels.setState({propsOpen:true,overlay:null});
  useCodexDock.setState({open:false});
  useAstraDock.setState({right:true,tasks:false,history:false});
}
export function showHistory() {
  usePanels.setState({propsOpen:true,overlay:null});
  useCodexDock.setState({open:false});
  useAstraDock.setState({right:true,history:true});
}
export interface ScanSlots {
  inspectFloor?:(id:string)=>void;
  direct?: { bar: ReactNode; history: ReactNode; panel: ReactNode };
  explorer?:(native:ReactNode)=>ReactNode;
  field?:ReactNode;
  codex?:ReactNode;
}
export const AgentContext=createContext<ScanSlots|null>(null);
