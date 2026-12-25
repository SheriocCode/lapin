import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { DatumMark } from '@lapin/viewport/DatumMark';
import { lengthText } from '@lapin/engine/unitsStore';
import { UcsIcon } from '@lapin/viewport/UcsIcon';
import {
  AlertTriangle, ArrowDownToLine, Axis3D, Box as BoxIcon, BoxSelect, Check, ChevronsUpDown, Cloud,
  Focus, Gauge, Grid2X2, Hand, Layers3, LoaderCircle, Minus, MousePointer2, Orbit, Plus, RotateCcw,
  Ruler, Scan, ScanLine, SlidersHorizontal, X,
} from 'lucide-react';
import type { Box, MeshElement, ViewerProps } from '../types';
import { matchingPreview, useLabView } from '../labView';
import { edgeLength } from './labEdges';
import { LabEdges } from './EdgeOverlay';
import { colors, decodeCloud, heightRange, pointsInside, ramp, suggestedCut, type Cloud as Data, type Display, type Mode, type Scope } from './cloud';
import type { Tool } from './guides';
import { hasSurface } from './deviation';
import { DeviationLegend } from './DeviationLegend';
import { useDeviation } from './useDeviation';
import { classes, swatches } from './models';
import { boxKey, validBox, type View, type XY } from './projection';
import { Stage } from './Stage';
import './viewer.css';

type Popup = 'display' | 'cut' | 'views' | null;
type Active = { scope: Scope; mode: Mode; tool: Tool };
type CloudRead = { url: string; data?: Data; error?: string };
const viewNames: Record<View, string> = { iso: '轴测', plan: '俯视', front: '正视', side: '右视' };
const modeLabels: Record<Mode, string> = { cloud: '点云', overlay: '叠加', model: '模型' };
const errorText = (e: unknown) => e instanceof Error ? e.message : '数据读取失败';

async function resource(url: string, signal: AbortSignal) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error('读取失败（' + response.status + '）');
  return response;
}

function useCloud(stage: React.RefObject<Stage>, scope: Scope, url: string, repeat: number) {
  const [read, setRead] = useState<CloudRead>({ url: '' });
  useEffect(() => {
    const scene = stage.current;
    if (!scene) return;
    scene.setPoints(scope);
    if (!url) return;
    const abort = new AbortController();
    const { signal } = abort;
    setRead({ url });
    resource(url, signal).then(response => response.arrayBuffer()).then(data => {
      if (signal.aborted) return;
      const cloud = decodeCloud(data);
      scene.setPoints(scope, cloud);
      setRead({ url, data: cloud });
    }).catch(e => { if (!signal.aborted) setRead({ url, error: errorText(e) }); });
    return () => abort.abort();
  }, [stage, scope, url, repeat]);
  return read.url === url ? read : { url };
}

export default function Viewer(props: ViewerProps) {
  if (!validBox(props.bounds) || !validBox(props.box))
    return <div className="sv-root"><div className="sv-status" role="alert">点云范围无效，请检查数据</div></div>;
  return <Workspace key={props.resetKey + '/' + boxKey(props.bounds)} {...props} />;
}

function Workspace(props: ViewerProps) {
  const { bounds, box, onSelect, onBox, cloudUrl, regionUrl, meshUrl, issues, excluded, selected, focus, hasColor } = props;
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const grid = useRef<HTMLCanvasElement>(null);
  const fallback = useRef<HTMLCanvasElement>(null);
  const hud = useRef<HTMLCanvasElement>(null);
  const edgeGroup = useRef<SVGGElement>(null);
  const stage = useRef<Stage | null>(null);
  const [active, setActive] = useState<Active>({ scope: 'region', mode: props.initialMode ?? 'overlay', tool: 'orbit' });
  const { mode: requestedMode, scope, tool } = active;
  const toolActive = tool === 'box' || tool === 'ruler';
  const backup = useRef<Active>(active);
  const [popup, setPopup] = useState<Popup>(null);
  const [zoom, setZoom] = useState(100);
  const [datum, setDatum] = useState<XY>();
  const [plan, setPlan] = useState(false);
  const [solo, setSolo] = useState<string>();
  const [compare, setCompare] = useState<string>();
  const [retained, setRetained] = useState<MeshElement[]>([]);
  const lab = useLabView(s => matchingPreview(s.preview, meshUrl, selected));
  const edge = useLabView(s => lab ? s.edge : undefined);
  const [edgeHover, setEdgeHover] = useState<{ index: number; at: XY }>();
  const elements = lab?.candidateMesh ?? retained;
  const [hover, setHover] = useState<{ key: string; at: XY; distance?: number }>();
  const [software, setSoftware] = useState(false);
  const [failure, setFailure] = useState('');
  const [meshError, setMeshError] = useState('');
  const [repeat, setRepeat] = useState(0);
  const [meshLoaded, setMeshLoaded] = useState('');
  const [color, setColor] = useState<Display['color']>('height');
  const [size, setSize] = useState(1.6);
  const [opacity, setOpacity] = useState<{ overlay: number; cloud: number }>({ overlay: 0.50, cloud: 0.94 });
  const [showIssues, setShowIssues] = useState(true);
  const [showGrid, setShowGrid] = useState(true);
  const [cut, setCut] = useState<{ extent: string; value: number | null; auto?: boolean }>();
  const hasModel = !!meshUrl && !!elements.length;
  const hasExisting = elements.some(e => e.previous);
  const hasDraft = elements.some(e => !e.previous);
  const isolated = selected && selected === solo && scope === 'region' && hasModel && !toolActive ? selected : undefined;
  const target = hasModel && selected ? elements.find(e => e.key === selected) : undefined;
  const comparable = hasSurface(target);
  const comparing = !!isolated && isolated === compare && comparable;
  const mode = !hasModel ? 'cloud' : comparing ? 'overlay' : requestedMode;
  const source = useCloud(stage, 'all', cloudUrl, repeat);
  const region = useCloud(stage, 'region', regionUrl ?? '', repeat);
  const preview = scope === 'region' ? region.data ?? source.data : source.data;
  const extentKey = boxKey(box);
  const measurement = useDeviation(preview, comparing ? target : undefined, extentKey, props.tolerance);
  const deviation = measurement?.result;
  const extent = scope === 'region' ? box : bounds;
  const volume = scope + ':' + boxKey(extent);
  const ceiling = cut?.extent === volume && !isolated ? cut.value : null;
  const edges = lab && lab.outline.length >= 3 && !toolActive && (ceiling == null || lab.top <= ceiling) ? lab : undefined;
  const hoveringEdge = edges?.picking && edgeHover && edges.outline[edgeHover.index] ? edgeHover : undefined;
  const pointOpacity = opacity[mode === 'overlay' ? 'overlay' : 'cloud'];
  const ceilingCut = (value: number | null) => setCut({ extent: volume, value });
  const display: Display = {
    mode, scope, color: deviation ? 'rgb' : color, size: deviation ? Math.max(2.1, size) : size,
    opacity: deviation ? 1 : pointOpacity, ceiling, showIssues, grid: showGrid, isolated, deviation,
  };
  const latest = useRef({ onBox, onSelect, bounds, box, display });
  useLayoutEffect(() => { latest.current = { onBox, onSelect, bounds, box, display }; });

  const leaveTool = useCallback((newBox?: Box) => {
    if (newBox) latest.current.onBox?.(newBox);
    setActive({ ...backup.current, scope: newBox ? 'region' : backup.current.scope });
  }, []);

  useLayoutEffect(() => {
    const p = latest.current;
    let scene: Stage;
    try {
      scene = new Stage(canvas.current!, grid.current!, hud.current!, fallback.current!, p.bounds, p.box, p.display, {
        select: key => latest.current.onSelect?.(key),
        apply: b => leaveTool(b),
        hover: (key, at, distance) => setHover(key && at ? { key, at, distance } : undefined),
        zoom: setZoom,
        context: setSoftware,
        datum: setDatum,
        plan: setPlan,
        labEdge: (preview, index) => {
          const state = useLabView.getState();
          if (preview === state.preview) state.pick(index);
        },
        edgeHover: (index, at) => setEdgeHover(index !== undefined && at ? { index, at } : undefined),
      });
    } catch (e) { setFailure(errorText(e)); return; }
    stage.current = scene;
    return () => { stage.current = null; scene.dispose(); };
  }, [leaveTool]);

  useEffect(() => {
    const scene = stage.current;
    if (!scene) return;
    const controller = new AbortController();
    const { signal } = controller;
    setMeshError('');
    setMeshLoaded('');
    if (!meshUrl) {
      setRetained([]);
      return;
    }
    resource(meshUrl, signal).then(response => response.json()).then((data: { elements: MeshElement[] }) => {
      if (signal.aborted) return;
      if (!Array.isArray(data.elements)) throw new Error('无法识别构件网格');
      setRetained(data.elements);
      setMeshLoaded(meshUrl);
    }).catch(e => {
      if (!signal.aborted) {
        setMeshError(errorText(e));
        setRetained([]);
      }
    });
    return () => controller.abort();
  }, [meshUrl, repeat]);

  // Reuse the active stage, camera and loaded clouds across every comparison.
  useLayoutEffect(() => {
    try { stage.current?.setMesh(elements); }
    catch (e) { setMeshError(errorText(e)); }
  }, [elements]);

  useLayoutEffect(() => {
    stage.current?.setLab(edges, edgeGroup.current);
  }, [edges]);

  const issuesKey = JSON.stringify(issues), excludedKey = JSON.stringify(excluded);
  useLayoutEffect(() => {
    const propsNow = latest.current;
    stage.current?.update(propsNow.box, propsNow.display, {
      selected, issues: new Set(JSON.parse(issuesKey)), excluded: new Set(JSON.parse(excludedKey)),
    }, tool);
  }, [selected, issuesKey, excludedKey, tool, mode, scope, color, size, pointOpacity, ceiling, showIssues, showGrid, extentKey, isolated, deviation]);

  useEffect(() => {
    if (scope !== 'region' || !preview) return;
    const value = suggestedCut(preview, latest.current.box);
    setCut(prev => prev?.extent === volume && (!prev.auto || prev.value === value)
      ? prev : { extent: volume, value, auto: true });
  }, [scope, volume, preview]);

  const regionPoints = useMemo(() => {
    if (!preview || scope !== 'region') return undefined;
    return pointsInside(preview, extentKey.split(',').map(Number) as Box);
  }, [extentKey, scope, preview]);

  useEffect(() => {
    if (solo && solo !== selected) { setSolo(undefined); setCompare(undefined); }
    if (selected && cut?.auto && cut.value !== null && hasModel) {
      const b = stage.current?.models.bodies.get(selected)?.box;
      if (b && b[2] > cut.value) setCut({ extent: volume, value: null });
    }
  }, [selected, solo, cut, hasModel, volume]);

  const focusKey = focus?.key, focusSeq = focus?.seq;
  useEffect(() => {
    if (!focusKey || !hasModel) return;
    setActive(prev => ({ scope: 'region', mode: prev.mode === 'cloud' ? 'overlay' : prev.mode, tool: 'orbit' }));
    const frame = requestAnimationFrame(() => stage.current?.focus(focusKey));
    return () => cancelAnimationFrame(frame);
  }, [focusSeq, focusKey, hasModel]);

  useEffect(() => {
    if (tool === 'box' && !onBox) leaveTool();
  }, [onBox, tool, leaveTool]);

  const togglePopup = (key: Popup) => setPopup(prev => prev === key ? null : key);
  const isolate = (withDeviation = false) => {
    setPopup(null);
    if (withDeviation && isolated && comparable) {
      setCompare(comparing ? undefined : selected);
      return;
    }
    setCompare(withDeviation && comparable ? selected : undefined);
    if (!selected || isolated) {
      setSolo(undefined);
      requestAnimationFrame(() => stage.current?.home());
    } else {
      setSolo(selected);
      setActive({ scope: 'region', mode: 'overlay', tool: 'orbit' });
      requestAnimationFrame(() => stage.current?.focus(selected));
    }
  };
  const setTool = (next: Tool) => {
    setPopup(null);
    if (next === tool && toolActive) return leaveTool();
    if (next === 'box' || next === 'ruler') {
      if (!toolActive) backup.current = active;
      setActive(next === 'box' ? { tool: 'box', scope: 'all', mode: 'cloud' } : { ...backup.current, tool: 'ruler' });
    } else setActive({ ...(toolActive ? backup.current : active), tool: next });
    canvas.current?.focus({ preventScroll: true });
  };
  const orient = (view: View) => {
    setPopup(null);
    stage.current?.home(view);
    canvas.current?.focus({ preventScroll: true });
  };
  const escape = () => {
    if (popup) setPopup(null);
    else if (toolActive) leaveTool();
    else if (lab && edge !== undefined) useLabView.getState().pick();
    else if (comparing) setCompare(undefined);
    else if (isolated) isolate();
    else onSelect?.();
  };
  const keydown = (e: KeyboardEvent<HTMLDivElement>) => {
    const key = e.key?.toLowerCase();
    // Inside a read-only review, typing and edit shortcuts must not reach the
    // active CAD selection behind the viewport. Keep shell shortcuts such as Save.
    if (e.metaKey || e.ctrlKey || e.altKey) {
      if (['x', 'v', 'z', 'y', 'delete', 'backspace'].includes(key) || key?.startsWith('arrow')) e.stopPropagation();
      return;
    }
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); escape(); return; }
    if (e.target !== canvas.current) return;
    if (key === '=' || key === '+') stage.current?.zoom(1.32);
    else if (key === '-') stage.current?.zoom(1/1.32);
    else if (toolActive) return;
    else if (key === '1') orient('plan');
    else if (key === '2') orient('iso');
    else if (key === '3') orient('front');
    else if (key === 'f') { if (selected) stage.current?.focus(selected); else stage.current?.home(); }
    else if (key === 'i' && selected) isolate();
    else if (key === 'd' && selected && comparable) isolate(true);
    else if (key === 'r') setTool('ruler');
    else if (key === 'b' && onBox) setTool('box');
    else return;
    e.preventDefault();
  };
  const error = failure || meshError || (source.error && !preview ? source.error : region.error && scope === 'region' ? '高清点云：' + region.error : '');
  const loading = meshUrl && !meshError && meshLoaded !== meshUrl ? '正在载入构件'
    : !preview && mode !== 'model' ? '正在载入点云'
    : regionUrl && !region.data && scope === 'region' && mode !== 'model' ? '正在载入高清点云' : '';
  const hovered = hover && elements.find(e => e.key === hover.key);
  const range = preview ? heightRange(extent, preview) : [extent[2], extent[5]];
  const changeScope = () => {
    setPopup(null);
    setSolo(undefined);
    setCompare(undefined);
    setActive({ ...active, scope: scope === 'all' ? 'region' : 'all' });
  };
  return <div className="sv-root" ref={root} onKeyDown={keydown} data-tool={tool} data-hover={!!hovered || !!hoveringEdge}
    data-picking={!!edges?.picking} data-lab={lab && (lab.candidateMesh ? 'candidate' : 'retained')}
    onPointerDown={e => { if (popup && !(e.target as Element).closest('.sv-pop,.sv-trigger')) setPopup(null); }}>
    <canvas ref={grid} className="sv-layer sv-grid" aria-hidden="true" />
    <canvas ref={fallback} className="sv-layer" aria-hidden="true" />
    <canvas ref={canvas} tabIndex={0} className="sv-layer sv-canvas" style={{ opacity: software ? 0 : 1 }}
      aria-keyshortcuts="1 2 3 F I D R Escape"
      aria-label="三维视口，拖动旋转，右键平移，滚轮缩放，双击聚焦构件" />
    <canvas ref={hud} className="sv-layer sv-guides" aria-hidden="true" />
    {edges && <LabEdges group={edgeGroup} preview={edges} selected={edge} hover={hoveringEdge?.index}/>}
    {plan && <svg className="sv-plan-axes" viewBox="0 0 64 64" aria-hidden="true">
      <UcsIcon frame={{ origin: { x: 0, y: 0 }, angle: 0 }} toScreen={({ x, y }) => ({ x: 12+x, y: 52-y })} size={32} />
    </svg>}
    {datum && <svg className="sv-datum" aria-hidden="true"><DatumMark at={datum}/></svg>}
    <div className="sv-top">
      {hasModel ? <div className="sv-control sv-tabs" role="group" aria-label="显示模式">
        {(['cloud', 'overlay', 'model'] as const).map(k => <button key={k} type="button" aria-pressed={mode === k}
          disabled={tool === 'box'} title={modeLabels[k]} onClick={() => { setCompare(undefined); setActive({ ...active, mode: k }); }}>
          {k === 'model' ? <BoxIcon /> : k === 'cloud' ? <Cloud /> : <Layers3 />}<span>{modeLabels[k]}</span>
        </button>)}
      </div> : <div className="sv-control sv-caption"><Cloud />点云</div>}
      <div className="sv-control sv-options">
        <button type="button" aria-label={scope === 'all' ? '查看任务范围' : '查看全局点云'} disabled={toolActive}
          onClick={changeScope} title={scope === 'all' ? '定位到任务范围' : '查看全局范围'}>
          {scope === 'all' ? <Focus /> : <Scan />}<span>{scope === 'all' ? '任务范围' : '全局'}</span>
        </button>
        {onBox && <button type="button" aria-pressed={tool === 'box'} onClick={() => setTool('box')} title="在俯视图中框选任务范围 (B)" aria-label="框选范围">
          <BoxSelect /><span>框选</span>
        </button>}
        <i />
        <button type="button" className="sv-trigger" aria-expanded={popup === 'views'} disabled={toolActive}
          onClick={() => togglePopup('views')} title="切换视角" aria-label="视角"><Axis3D /><ChevronsUpDown size={11}/></button>
        <button type="button" className="sv-trigger" aria-expanded={popup === 'display'} title="显示设置" aria-label="显示设置" onClick={() => togglePopup('display')}><SlidersHorizontal /></button>
      </div>
    </div>

    <div className="sv-side sv-control" role="group" aria-label="视口工具">
      <button type="button" aria-pressed={tool === 'orbit'} onClick={() => setTool('orbit')} title="旋转 · 点击选择" aria-label="旋转">{hasModel ? <MousePointer2 /> : <Orbit />}</button>
      <button type="button" aria-pressed={tool === 'pan'} onClick={() => setTool('pan')} title="平移 · 右键拖动" aria-label="平移"><Hand /></button>
      <button type="button" aria-pressed={tool === 'ruler'} onClick={() => setTool('ruler')} title="俯视测距 (R)" aria-label="俯视测距"><Ruler /></button>
      <button type="button" className="sv-trigger" aria-pressed={ceiling !== null} disabled={!!isolated} aria-expanded={popup === 'cut'} onClick={() => togglePopup('cut')} title="水平剖切" aria-label="水平剖切"><ScanLine /></button>
      <i />
      <button type="button" onClick={() => stage.current?.zoom(1.35)} title="放大 (+)" aria-label="放大"><Plus /></button>
      <button type="button" onClick={() => stage.current?.zoom(1/1.35)} title="缩小 (-)" aria-label="缩小"><Minus /></button>
      <button type="button" onClick={() => stage.current?.home(toolActive ? 'plan' : 'iso')} title={'复位视图 · ' + zoom + '%'} aria-label="复位视图"><RotateCcw /></button>
    </div>

    {comparing && selected && <DeviationLegend name={selected} state={measurement}
      configured={!!props.tolerance && Number.isFinite(props.tolerance) && props.tolerance > 0}/>}
    {popup === 'views' && <div className="sv-pop sv-views">
      {(Object.keys(viewNames) as View[]).map((key, i) => <button key={key} type="button" aria-label={viewNames[key]} onClick={() => orient(key)}>
        {i === 0 ? <BoxIcon/> : i === 1 ? <ArrowDownToLine/> : <Axis3D/>}{viewNames[key]}<kbd>{['2', '1', '3', ''][i]}</kbd></button>)}
    </div>}
    {popup === 'display' && <div className="sv-pop sv-display">
      <div className="sv-line sv-pop-title">显示设置<button type="button" onClick={() => setPopup(null)} aria-label="关闭设置"><X/></button></div>
      {mode !== 'model' && !comparing && <>
        <div className="sv-line">点云着色</div>
        <div className="sv-palette">{(Object.keys(colors) as Display['color'][]).filter(c => c !== 'rgb' || hasColor).map(c =>
          <button type="button" key={c} aria-pressed={c === color} onClick={() => setColor(c)}>{colors[c]}</button>)}</div>
        {color === 'height' && <div className="sv-ramp">
          <div style={{ background: 'linear-gradient(90deg, ' + ramp.join(',') + ')' }}/>
          <div className="sv-line"><span>{range[0].toFixed(2)} m</span><span>{range[1].toFixed(2)} m</span></div>
        </div>}
        <label>点大小<output>{size.toFixed(1)} px</output><input type="range" min="1" max="5" step="0.1" value={size} onChange={e => setSize(+e.target.value)} /></label>
        <label>点云不透明度<output>{Math.round(pointOpacity * 100)}%</output><input type="range" min="0.05" max="1" step="0.01" value={pointOpacity} onChange={e => setOpacity({ ...opacity, [mode]: +e.target.value })} /></label>
      </>}
      <button type="button" className="sv-check" onClick={() => setShowGrid(!showGrid)} aria-pressed={showGrid}><Grid2X2/>地面网格{showGrid && <Check />}</button>
      {comparing && <label>点大小<output>{Math.max(2.1,size).toFixed(1)} px</output><input type="range" min="2.1" max="5" step="0.1" value={Math.max(2.1,size)} onChange={e => setSize(+e.target.value)} /></label>}
      {hasModel && mode !== 'cloud' && !comparing && <button type="button" className="sv-check" onClick={() => setShowIssues(!showIssues)} aria-pressed={showIssues}><AlertTriangle/>标注待复核构件{showIssues && <Check/>}</button>}
      {preview && <div className="sv-stat">{scope === 'region' ? '范围内采样' : '全局采样'}<span>{(regionPoints ?? preview.count).toLocaleString('en-US')} 点</span></div>}
    </div>}
    {popup === 'cut' && <div className="sv-pop sv-cut">
      <div className="sv-line sv-pop-title">水平剖切<button type="button" onClick={() => setPopup(null)} aria-label="关闭剖切设置"><X/></button></div>
      <label>截面标高<output>{ceiling == null ? '不限' : ceiling.toFixed(2) + ' m'}</output>
        <input type="range" min={extent[2]} max={extent[5]} step="0.01" value={ceiling ?? extent[5]} onChange={e => ceilingCut(+e.target.value)} /></label>
      <p>{cut?.auto && ceiling != null ? '已自动剖开顶面。' : ''}隐藏截面以上的点和构件，建模范围保持不变。</p>
      <div className="sv-palette"><button type="button" onClick={() => ceilingCut((extent[2]+extent[5])/2)}>剖至中部</button>
        <button type="button" onClick={() => ceilingCut(null)}>取消剖切</button></div>
    </div>}

    {toolActive ? <div className="sv-context sv-note">
      {tool === 'box' ? '拖框设定 XY 范围，保留标高' : '拖动测量水平距离'}
      <button type="button" onClick={() => leaveTool()}>{tool === 'box' ? '取消' : '完成'}</button>
    </div> : <div className="sv-context sv-tags" data-selected={!!target}>
      {software && <span>线框预览</span>}
      {target && scope === 'region' && <>
        <button type="button" onClick={() => isolate()} aria-pressed={!!isolated} title="独显构件和相邻点云 (I)"><Focus/>{isolated ? '退出独显' : '独显'}</button>
        <button type="button" onClick={() => isolate(true)} aria-pressed={comparing} disabled={!comparable}
          title={comparable ? '查看抽样点到构件三角面的最短距离 (D)' : '此构件没有可测量的实体表面'}>
          <Gauge/>表面偏差
        </button>
      </>}
      {lab ? <>
        <span className="sv-lab-status">{lab.candidateMesh ? '候选模型' : '当前稿'}</span>
        {edges?.original?.length ? <span><i className="sv-lab-dash"/>原稿</span> : null}
        {edges && <span className="sv-lab-status"><i className="sv-lab-line"/>
          {edge !== undefined && edges.outline[edge] ? '边 '+(edge + 1)+' · '+lengthText(edgeLength(edges,edge),'mm') :
            edges.picking ? '点选板边' : '试算轮廓'}
        </span>}
      </> : <>
        {mode !== 'cloud' && !isolated && hasExisting && <span><i style={{ background: swatches.existing }}/>已有</span>}
        {mode !== 'cloud' && !isolated && hasDraft && <span><i style={{ background: swatches.new }}/>新增</span>}
        {mode !== 'cloud' && !isolated && showIssues && issues.length > 0 && <span><i style={{ background: swatches.issue }}/>待复核</span>}
        {mode !== 'cloud' && !isolated && excluded.length > 0 && <span><i style={{ background: swatches.excluded }}/>已排除</span>}
      </>}
      {ceiling != null && <button type="button" className="sv-trigger" onClick={() => togglePopup('cut')} title="调整水平剖切"><ScanLine />Z {ceiling.toFixed(2)} m</button>}
    </div>}
    {hoveringEdge && edges && <div className="sv-tooltip" data-testid="lab-edge-tooltip" style={{
      left:'clamp(0px,'+hoveringEdge.at.x+'px,100% - 210px)', top:'min('+hoveringEdge.at.y+'px,100% - 50px)',
    }}>边 {hoveringEdge.index + 1}<strong>{lengthText(edgeLength(edges,hoveringEdge.index),'mm')}</strong></div>}
    {hover && hovered && !edges?.picking && <div className="sv-tooltip" style={{
      left: 'clamp(0px,'+hover.at.x+'px,100% - 272px)', top: 'min('+hover.at.y+'px,100% - 50px)',
    }}>
      {classes[hovered.kind] ?? hovered.kind} · {hovered.key}
      {hover.distance != null && <strong>样本距表面 {lengthText(hover.distance,'mm')}</strong>}
    </div>}
    {!error && !loading && regionPoints === 0 && mode === 'cloud' && <div className="sv-status" role="status">
      范围内没有预览点<button type="button" onClick={changeScope}>查看全局</button>
    </div>}
    {(error || loading) && <div className="sv-status" role="status">
      {error ? <AlertTriangle /> : <LoaderCircle className="sv-spin" />}
      {error || loading}
      {!!error && !failure && <button type="button" onClick={() => setRepeat(n => n + 1)}>重试</button>}
    </div>}
  </div>;
}
