import { lazy, Suspense, useContext, type ReactNode } from 'react';
import { desktop, homeLibrary } from '../../app/studioRecent';
import { usePanels } from '../../app/panels';
import { AgentContext, agentsEnabled, useNavigation, showTool, type BrowserView, type ScanSlots } from './agentState';

const Controller = agentsEnabled ? lazy(()=>import('./production/Controller')) : undefined;
export function ScanWorkspace({children}:{children:ReactNode}) {
  return Controller && (!homeLibrary || desktop) ? <Suspense fallback={<div className="notice" role="status">正在载入工作区…</div>}><Controller>{children}</Controller></Suspense> : <>{children}</>;
}
export function AgentBar() {
  return useContext(AgentContext)?.bar ?? null;
}
function tab(label:string,active:boolean,select:()=>void){
  return <button type="button" role="tab" className={'browser-tab'+(active?' on':'')} aria-selected={active} onClick={select}>{label}</button>;
}
function Explorer({ctx,children}:{ctx:ScanSlots;children:ReactNode}){
  const page=useNavigation(s=>s.browser);
  const view=(id:BrowserView,label:string)=>tab(label,page===id,()=>useNavigation.setState({browser:id}));
  return <aside className="side-tabbed field-browser" data-agent-dock="browser">
    <div className="side-tabs" role="tablist" aria-label="工程导航">
      {view('tree','工程')}{view('changes','版本控制')}{view('native','浏览器')}
    </div>
    <div className="panel project-tree" hidden={page!=='tree'}>{ctx.tree}</div>
    {page==='changes'&&<div className="panel ls-host project-changes" data-no-i18n>{ctx.changes}</div>}
    {page==='native'?children:null}
  </aside>;
}

export function AgentDock({side,children}:{side:'browser'|'right';children:ReactNode}) {
  const ctx=useContext(AgentContext);
  const tool=usePanels(s=>s.workspaceTool??'properties');
  if(!ctx)return <>{children}</>;
  if(side==='browser')return <Explorer ctx={ctx}>{children}</Explorer>;
  const props=tool==='properties';
  return <div className="side-tabbed" data-agent-dock="right">
    <div className="side-tabs" role="tablist" aria-label="工程工具">
      {tab('属性',props,()=>showTool('properties'))}
      {tab('Astra',!props,()=>showTool('astra'))}
    </div>
    {props?(ctx.cloudProperties??children):<div className="panel ls-host" data-no-i18n>
      {ctx.astra}
    </div>}
  </div>;
}
