import { lazy, Suspense, useContext, useState, type ReactNode } from 'react';
import { useUi } from '../../app/store';
import { AgentContext, agentsEnabled, useAstraDock, useCodexDock, showScan, scanPage, type ScanPage } from './agentState';

const Controller = agentsEnabled ? lazy(()=>import('./production/Controller')) : undefined;
export function ScanWorkspace({children}:{children:ReactNode}) {
  return Controller ? <Suspense fallback={<div className="notice" role="status">正在载入工作区…</div>}><Controller>{children}</Controller></Suspense> : <>{children}</>;
}
export function ProjectClouds() {
  return useContext(AgentContext)?.clouds ?? null;
}
export function AgentBar() {
  return useContext(AgentContext)?.direct?.bar ?? null;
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
  const show=useCodexDock(s=>s.open);
  const direct=ctx?.direct;
  const picked=useAstraDock(s=>side==='browser'?s.history:s.right);
  const codex=side==='right'&&!!ctx?.codex&&show;
  if(!ctx||!ctx[side]||(!codex&&!page && !ctx.canDiscuss && tab!=='scanAgent'))return <>{children}</>;
  const nativeTask=!ctx.workflow
  const key=[ctx.revision,view,tool,tab].join('/');
  const active=direct?picked:manual?.key===key?manual.active:!!page;
  const pick=(on:boolean)=>{
    if(side==='right')useCodexDock.setState({open:false});
    if(on&&nativeTask&&!direct){showScan('task');return}
    if(direct)useAstraDock.setState(side==='browser'?{history:on}:{right:on});
    else choose({key,active:on});
  };
  const native=side==='browser'?'项目浏览器':'属性';
  const title=nativeTask?(side==='browser'?'任务与修订':'Astra'):side==='browser'?(page==='review'?'构件审查':'任务记录'):(page==='review'?'复测结果':'任务');
  return <div className="side-tabbed" data-agent-dock={side}>
    <div className="side-tabs" role="tablist">
      <button type="button" role="tab" className={'browser-tab'+(active||codex?'':' on')} aria-selected={!active&&!codex} onClick={()=>pick(false)}>{native}</button>
      <button type="button" role="tab" className={'browser-tab'+(active&&!codex?' on':'')} aria-selected={active&&!codex} onClick={()=>pick(true)}>{title}</button>
      {side==='right'&&ctx.codex&&<button type="button" role="tab" className={'browser-tab'+(codex?' on':'')} aria-selected={codex} onClick={()=>useCodexDock.setState({open:true})}>{nativeTask?'快速问答':'Codex'}</button>}
    </div>
    {active||codex?<div className="panel ls-host" data-no-i18n>{codex?ctx.codex:direct?(side==='browser'?direct.history:direct.panel):ctx[side]}</div>:children}
  </div>;
}
export function ScanView({page}:{page:ScanPage}) {
  const ctx=useContext(AgentContext);
  return <div className="ls-native-view" data-scan-view={page} data-no-i18n>{ctx?.views[page]}</div>;
}
