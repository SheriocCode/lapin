import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, LoaderCircle, Scan } from 'lucide-react';
import { notifyProblem, useUi } from '@lapin/app/store';
import { useSession } from '@lapin/engine/session';

import { poseKey, useCamera } from '@lapin/viewport/camera';
import { placePopover } from '@lapin/shell/framePickerState';
import type { Overlay3DProps } from '@lapin/platform/module';
import { useClip3d } from '@lapin/viewport/section3d';
import { SamplePicker, pickSample } from './samplePick';
import { useDisplayProject, displayPlacements } from './displayClouds';
import { draftPlacements } from './surveyPlacement';
import { sourcesOf } from './scanSources';
import { AgentContext } from '../agentState';
import { currentDirectCopy } from '../workCopy';
import { colors } from './viewer/cloud';
import { DetailBox } from './DetailBox';
import { customLimit, densityLabels, densityStatus, type Density } from './cloudDensity';
import { mountStream, readDisplay } from './scanStream';
import { emptySurveyView, mountPreview, visibleSources, useCloudOverlay, type Appearance } from './cloudOverlay';
import type { Project, Scan as ScanInfo } from './types';
import './directCloud.css';

export function DirectCloud3D({ camera, canvas, scene, invalidate }: Overlay3DProps) {
  const path = useSession(s => s.doc?.path || null);
  const empty = useSession(emptySurveyView);
  const preview = useCloudOverlay(s => s.preview?.path === path && (path || empty) ? s.preview : undefined);
  useLayoutEffect(() => {
    if (!preview || !scene) return;
    let frame = 0;
    let release: (() => void) | undefined;
    const attach = () => {
      if (!scene.current) { frame = requestAnimationFrame(attach); return; }
      const host = canvas.current;
      const viewport = scene.current;
      // Navigation is also available before there is an editable draft. The native
      // viewport resolves the scan against the front model hit on the same ray.
      viewport.userData.lapinSurveyChanged?.(preview.project);
      viewport.userData.lapinSurveyPick = (x:number,y:number) => {
        const root=viewport.getObjectByName('astra-scan-preview')
        if(!root||!host||!camera.current||preview!==useCloudOverlay.getState().preview)return
        return pickSample(root,camera.current,host.getBoundingClientRect(),x,y,
          useClip3d.getState().planes,undefined,true,6)?.point
      };
      if ('resources' in preview.cloud) {
        const dispose = mountStream(scene.current, host, preview.cloud, preview.path === null, () => invalidate?.current?.());
        release = () => { if (host) delete host.dataset.directCloud; dispose(); };
        return;
      }
      const dispose = mountPreview(scene.current, preview.cloud, Math.min(window.devicePixelRatio || 1, 2),
        () => invalidate?.current?.(), preview.path === null);
      if (host) host.dataset.directCloud = String(preview.cloud.count);
      release = () => {
        if (host) delete host.dataset.directCloud;
        dispose();
      };
    };
    attach();
    return () => {
      cancelAnimationFrame(frame);
      if (release && scene.current) {
        delete scene.current.userData.lapinSurveyPick;
        scene.current.userData.lapinSurveyChanged?.();
      }
      release?.();
    };
  }, [preview, scene, camera, canvas, invalidate]);
  const field=useContext(AgentContext)?.field;
  const pick=(x:number,y:number)=>{
    const {style,preview:current}=useCloudOverlay.getState()
    const root=scene?.current?.getObjectByName('astra-scan-preview')
    if(!path||!preview||current!==preview||!root||!camera.current||!canvas.current||style.opacity<=0)return
    const api=useCamera.getState().api
    return pickSample(root,camera.current,canvas.current.getBoundingClientRect(),x,y,
      useClip3d.getState().planes,api?.probe,style.through,Math.max(4,style.size/2))
  }
  return <SamplePicker.Provider value={preview?pick:undefined}>{field}{preview&&'resources' in preview.cloud&&<DetailBox/>}</SamplePicker.Provider>;
}

DirectCloud3D.duringWalk = true;

export function DirectCloud({ project:base }: { project: Project }) {
  const project=useDisplayProject(base);
  const path = useSession(s => s.doc?.path);
  const view = useUi(s => s.view);
  const copy = path && currentDirectCopy(path);
  if (view !== '3d' || !path || !copy || copy.project !== project.id || !visibleSources(project).length ||
      !project.direct?.some(d => d.id === copy.id && d.status === 'ready')) return null;
  return <CloudControls key={path} path={path} input={project} id={copy.id} />;
}

/** Use the same native renderer before the first model has been delivered. */
export function SurveyCloud({ project:base }: { project: Project }) {
  const project=useDisplayProject(base);
  const path = useSession(s => s.doc?.path);
  const empty = useSession(emptySurveyView);
  const view = useUi(s => s.view);
  if (view !== '3d' || !visibleSources(project).length) return null;
  const copy = path && currentDirectCopy(path);
  if (copy && copy.project === project.id && project.direct?.some(d => d.id === copy.id && d.status === 'ready'))
    return <DirectCloud project={base}/>;
  if (!empty) return <small className="astra-cloud-warning" role="status" title="打开此项目的工作副本或新建空白工程后即可查看点云。">当前工程未关联此点云</small>;
  return <CloudControls key={project.id} path={null} input={project} />;
}

function CloudControls({ path, input, id }: { path: string | null; input: Project; id?: string }) {
  const project = input.id;
  const layers = useCloudOverlay(s => s.layers);
  const raw = useCloudOverlay(s => s.rawDraft);
  useCloudOverlay(s=>s.temporary)
  const placements = displayPlacements(input, id, raw);
  const sources = visibleSources(input, layers, placements);
  const indexing = sourcesOf(input).some(s => s.available && !s.scan && !s.error);
  const key = sources.map(s => s.id + '/' + (s.previewId??s.revision??0) + '/' + !!s.tilesMissing + '/' + s.scan!.samples + '/' + (placements?.get(s.id)?.join(':') ?? '')).join(',');
  const samples = Math.min(2_000_000, sources.reduce((n,s) => n+s.scan!.samples, 0));
  const scan = { samples, points: sources.reduce((n,s) => n+s.scan!.points, 0), hasColor: sources.some(s => s.scan!.hasColor) };
  const on = useCloudOverlay(s => s.visibility?.project === project ? s.visibility.on : !path);
  const setOn = (on: boolean) => useCloudOverlay.setState({ visibility: { project, on }, ...(on && !sources.length ? { layers: undefined } : {}) });
  const issues=useCloudOverlay(s=>s.preview?.project===project?s.issues:undefined)
  const [settings, setSettings] = useState(false);
  const loaded = useCloudOverlay(s => s.preview?.path === path && s.preview.project === project ? s.preview.cloud : undefined);
  const api = useCamera(s => s.api);
  const button = useRef<HTMLButtonElement>(null);

  // Frame the survey once, before any delivery. Tabs and layer switches keep
  // their working viewpoint. A camera moved during download also wins.
  const initial = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (path || !on || !api || useCloudOverlay.getState().framed === project) return;
    if (!loaded || indexing) { initial.current ??= poseKey(); return; }
    const frame = requestAnimationFrame(() => {
      if (useCloudOverlay.getState().preview?.cloud !== loaded || !emptySurveyView(useSession.getState())) return;
      if (initial.current === undefined || initial.current === poseKey()) api.fit(false);
      useCloudOverlay.setState({ framed: project });
    });
    return () => cancelAnimationFrame(frame);
  }, [api, path, project, on, loaded, indexing]);
  // Preserve the live layer (and its GPU cache) when one station is repaired.
  useEffect(()=>()=>{
    const active=useCloudOverlay.getState().preview
    if(active?.project===project&&active.path===path)
      useCloudOverlay.setState({preview:undefined,focus:undefined,issues:undefined,drawn:undefined,detail:undefined})
  },[project,id,path,on,!!key])
  useEffect(() => {
    if (!on || !key) return;
    const controller = new AbortController();
    const {signal}=controller
    const prior=useCloudOverlay.getState().preview
    const stream=prior?.project===project&&prior.path===path&&'resources' in prior.cloud?prior.cloud:undefined
    void readDisplay(project,id,sources,signal,notifyProblem,placements,stream).then(cloud=>{
      const state=useSession.getState()
      if(signal.aborted||!(path?state.doc?.path===path:emptySurveyView(state)))return
      if(stream&&'resources' in cloud&&useCloudOverlay.getState().preview===prior){
        stream.resources=cloud.resources
        stream.sync?.()
      }else{
        useCloudOverlay.setState({preview:{project,path,cloud},issues:undefined,drawn:undefined,detail:undefined,focus:undefined,visibility:{project,on:true}})
      }
    }).catch(error=>{
      if(signal.aborted)return
      setOn(false)
      notifyProblem(error instanceof Error?error.message:'点云预览读取失败。')
    })
    return ()=>controller.abort()
  },[project,id,path,key,on])
  const loading = on && !!key && !loaded;
  const total = scan.points.toLocaleString('zh-CN');
  return <div className="astra-cloud" data-no-i18n>
    <button type="button" aria-label="叠加点云" aria-pressed={on} aria-busy={loading}
      title={on ? '关闭点云预览' : '在三维中叠加 ' + total + ' 个点'} onClick={() => setOn(!on)}>
      {loading ? <LoaderCircle size={14} className="ls-spin" /> : <Scan size={14} />}
      {loading ? '读取中' : on&&issues?.size ? '异常 '+issues.size+' 份' : placements&&sources.some(s=>placements.has(s.id)) ? '点云 · 已应用配准' : '叠加点云'}{input.references?.length ? ' · '+(on?sources.length:0)+'/'+(input.references.length+Number(!!input.file)) : ''}
    </button>
    <button type="button" ref={button} aria-label="点云显示设置" title="点云显示设置"
      aria-expanded={settings} aria-haspopup="dialog" onClick={() => setSettings(!settings)}><ChevronDown size={14} /></button>
    {settings && <CloudSettings input={input} project={project} draft={id} survey={input.direct?.find(d=>d.id===id)?.survey?id:undefined} anchor={button.current} scan={scan} close={() => setSettings(false)} />}
  </div>;
}

function CloudSettings({ input, project, draft, survey, anchor, scan, close }: { input:Project; draft?:string; project:string; survey?:string; anchor: HTMLElement | null; scan: Pick<ScanInfo,'points'|'samples'|'hasColor'>; close: () => void }) {
  const temporary=useCloudOverlay(s=>s.temporary?.project===project&&s.temporary.draft===draft?s.temporary:undefined)
  const box = useRef<HTMLDivElement>(null);
  const raw = useCloudOverlay(s => s.rawDraft);
  const style = useCloudOverlay(s => s.style);
  const preview = useCloudOverlay(s => s.preview?.project===project?s.preview.cloud:undefined);
  const streamed = useCloudOverlay(s => s.drawn??0);
  const issues=useCloudOverlay(s=>s.preview?.project===project?s.issues:undefined)
  const registered=draftPlacements(input,survey)
  const affected=issues?.size??0
  const missing=[...issues?.values()??[]].filter(v=>v==='missing').length
  const indexed=preview&&'resources' in preview?preview.resources.size-affected:0
  const focus = useCloudOverlay(s => s.focus);
  const density = useCloudOverlay(s => s.density);
  const limit = useCloudOverlay(s => s.limit);
  const detail = useCloudOverlay(s => s.detail);
  const change = (patch: Partial<Appearance>) => useCloudOverlay.setState({ style: { ...style, ...patch } });
  useLayoutEffect(() => {
    const el = box.current;
    if (!anchor || !el) return;
    const place = () => {
      const p = placePopover(anchor.getBoundingClientRect(), { w: el.offsetWidth, h: el.offsetHeight },
        { w: innerWidth, h: innerHeight });
      el.style.left = p.left + 'px';
      el.style.top = p.top + 'px';
    };
    const outside = (e: PointerEvent) => {
      if (!anchor.contains(e.target as Node) && !el.contains(e.target as Node)) close();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(); anchor.focus(); }
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('keydown', key, true);
    };
  }, [anchor, close]);
  return createPortal(<div className="astra-cloud-options" data-no-i18n ref={box} role="dialog" aria-label="点云显示设置">
    {temporary&&<details open><summary>临时配准 · 未改写文件</summary>
      {sourcesOf(input).filter(s=>temporary.matrices.has(s.id)&&temporary.matrices.get(s.id)?.preview===s.previewId).map(s=><div key={s.id}>{s.output??s.file}</div>)}
      <button onClick={()=>useCloudOverlay.setState({temporary:undefined})}>清除临时配准</button></details>}
    {survey&&<label>显示坐标
      <select aria-label="点云显示坐标" value={raw===survey?'raw':'draft'} onChange={e=>useCloudOverlay.setState({
        rawDraft:e.target.value==='raw'?survey:undefined,temporary:undefined
      })}>
        <option value="draft">模型配准</option>
        <option value="raw">文件坐标</option>
      </select>
    </label>}
    {survey&&<details><summary>配准来源与范围</summary>
      <p>当前工作模型所附的变换仅用于显示。工作区结果使用文件坐标。切换到「文件坐标」可还原显示位置。</p>
      {input.direct?.find(d=>d.id===survey)?.survey?.stations.map(row=><div key={row.source}>
        {sourcesOf(input).find(s=>s.id===row.source)?.file} · {registered?.has(row.source)?raw===survey?'未应用':'已应用':'不可用'}
        <small> {row.note}</small></div>)}
    </details>}
    <strong>点云预览</strong>
    {preview&&<span>{'resources' in preview?affected?'当前绘制':'按需加载':preview.count<scan.points?'抽样预览':'完整预览'} {('resources' in preview?streamed:preview.count).toLocaleString('zh-CN')} / {scan.points.toLocaleString('zh-CN')} 点</span>}
    {!!affected&&<span className="survey-warning">按需加载 {indexed} 份 · 固定预览 {affected-missing} 份 · 未显示 {missing} 份。可在工程树修复异常索引。</span>}
    <label>显示密度<select disabled={!indexed} value={density} onChange={e=>useCloudOverlay.setState({density:e.target.value as Density,focus:undefined})}>
      {Object.entries(densityLabels).map(([key,label])=><option key={key} value={key}>{label}</option>)}
    </select></label>
    {!!indexed&&density==='custom'&&<label>点数预算（万）<input type="range" min={50} max={1200} step={50} value={limit}
      onChange={e=>useCloudOverlay.setState({limit:customLimit(e.target.valueAsNumber)})}/><output>{limit}</output></label>}
    {!!indexed&&detail&&<span>{affected?'正常分块 · ':''}预算 {detail.budget/10000} 万 · {densityStatus(detail,streamed)}</span>}
    {(!!indexed||focus)&&<button className="ls-btn" onClick={()=>{
      useCloudOverlay.setState({focus:focus?undefined:'draw'}); close()
    }}>{focus?'取消框选细化':'框选细化'}</button>}
    <label>着色<select autoFocus value={style.color} onChange={e => change({color: e.target.value as Appearance['color']})}>
      {Object.entries(colors).map(([key, label]) => <option key={key} value={key} disabled={key === 'rgb' && !scan.hasColor}>{label}</option>)}
    </select></label>
    <label>不透明度<input type="range" aria-label="不透明度" min="10" max="100" step="5" value={style.opacity * 100}
      onChange={e => change({opacity: e.target.valueAsNumber / 100})} /><output>{Math.round(style.opacity * 100)}%</output></label>
    <label>点大小<input type="range" aria-label="点大小" min="1" max="5" step=".5" value={style.size}
      onChange={e => change({size: e.target.valueAsNumber})} /><output>{style.size} px</output></label>
    <label><input type="checkbox" checked={style.through} onChange={e => change({through: e.target.checked})}/>显示模型遮挡的点</label>
  </div>, document.body);
}
