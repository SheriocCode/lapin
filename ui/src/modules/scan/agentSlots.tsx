import { lazy, Suspense, useContext, useState, type ReactNode } from 'react';
import { useUi } from '../../app/store';
import { AgentContext, agentsEnabled, scanPage, type ScanPage } from './agentState';

const Controller = agentsEnabled ? lazy(()=>import('./production/Controller')) : undefined;
export function ScanWorkspace({children}:{children:ReactNode}) {
  return Controller ? <Suspense fallback={<div className="notice" role="status">正在载入工作区…</div>}><Controller>{children}</Controller></Suspense> : <>{children}</>;
}
export function AgentStatus() {
  return useContext(AgentContext)?.status??null;
}
export function AgentDock({side,children}:{side:'browser'|'right';children:ReactNode}) {
  const ctx=useContext(AgentContext);
  const view=useUi(s=>s.view);
  const tab=useUi(s=>s.tab);
  const tool=useUi(s=>s.tool);
  const page=scanPage(view);
  const [manual,choose]=useState<{key:string;active:boolean}>();
  if(!ctx||!ctx[side]||(!page && !ctx.canDiscuss && tab!=='scanAgent'))return <>{children}</>;
  const key=[ctx.revision,view,tool,tab].join('/');
  const active=manual?.key===key?manual.active:!!page;
  const native=side==='browser'?'项目浏览器':'属性';
  const title=side==='browser'?(page==='review'?'构件审查':'点云任务'):(page==='review'?'复测结果':'Agent');
  return <div className="side-tabbed" data-agent-dock={side}>
    <div className="side-tabs" role="tablist">
      <button type="button" role="tab" className={'browser-tab'+(active?'':' on')} aria-selected={!active} onClick={()=>choose({key,active:false})}>{native}</button>
      <button type="button" role="tab" className={'browser-tab'+(active?' on':'')} aria-selected={active} onClick={()=>choose({key,active:true})}>{title}</button>
    </div>
    {active?<div className="panel ls-host" data-no-i18n>{ctx[side]}</div>:children}
  </div>;
}
export function ScanView({page}:{page:ScanPage}) {
  const ctx=useContext(AgentContext);
  return <div className="ls-native-view" data-scan-view={page} data-no-i18n>{ctx?.views[page]}</div>;
}
