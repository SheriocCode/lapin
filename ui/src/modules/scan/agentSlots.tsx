import { lazy, Suspense, useContext, type ReactNode } from 'react';
import { useUi } from '../../app/store';
import { AgentContext, agentsEnabled, useAstraDock, useCodexDock, showScan } from './agentState';

const Controller = agentsEnabled ? lazy(()=>import('./production/Controller')) : undefined;
export function ScanWorkspace({children}:{children:ReactNode}) {
  return Controller ? <Suspense fallback={<div className="notice" role="status">正在载入工作区…</div>}><Controller>{children}</Controller></Suspense> : <>{children}</>;
}
export function AgentBar() {
  return useContext(AgentContext)?.direct?.bar ?? null;
}
export function AgentDock({side,children}:{side:'browser'|'right';children:ReactNode}) {
  const ctx=useContext(AgentContext);
  const tab=useUi(s=>s.tab);
  const show=useCodexDock(s=>s.open);
  const direct=ctx?.direct;
  const right=useAstraDock(s=>s.right);
  const records=useAstraDock(s=>s.history)&&!!direct&&!show;
  if(!ctx||(!direct&&tab!=='scanAgent'&&!(show&&side==='right')))return <>{children}</>;
  if(side==='browser')return ctx.explorer?.(children)??<>{children}</>;
  const active=show?'astra':!direct||!right?'props':records?'versions':'astra';
  function pick(key:string){
    if(key==='astra'&&!direct&&!show){showScan();return}
    if(active===key&&!show)return;
    useCodexDock.setState({open:false});
    useAstraDock.setState({right:key!=='props',history:key==='versions'});
  }
  const tabButton=(key:string,label:string)=><button type="button" role="tab" className={'browser-tab'+(active===key?' on':'')}
    aria-selected={active===key} onClick={()=>pick(key)}>{label}</button>;
  return <div className="side-tabbed" data-agent-dock="right">
    <div className="side-tabs" role="tablist">
      {tabButton('props','属性')}
      {tabButton('astra','Astra')}
      {direct&&tabButton('versions','版本')}
    </div>
    {active==='props'||(!direct&&!show)?children:<div className="panel ls-host" data-no-i18n>
      {show?ctx.codex:records?direct?.history:direct?.panel}
    </div>}
  </div>;
}
