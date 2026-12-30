import { useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Eye, EyeOff, MoreHorizontal, SlidersHorizontal, X } from 'lucide-react';
import { useUi } from '../app/store';
import { activeStorey, useSession } from '../engine/session';
import { num } from '../engine/model';
import { openContextMenu } from '../shell/ContextMenu';
import { useSection3d } from './section3d';
import { MIN_SIZE, rotateBox, toggleSectionBoxHidden, useSectionBox, type SectionBox } from './sectionBox';
import { alignSectionBox, cutAtPlan, cutAtStorey, fitSectionBox, fitSectionBoxToSelection, setSection, toggleSectionBox, visibleBounds } from './sectionBoxTools';
import { AXES, localBounds, resizeSlice, slide, widthOf, withRange, type Axis, type Grip, type Range } from './sectionSlice';
import { useSectionGesture } from './sectionGesture';
import './sectionControls.css';

const mm = (metres: number) => Math.round(metres * 1000);
const shown = (value: number) => Number(value.toFixed(3));
function Numeric({ label, value, min, apply }: { label: string; value: number; min?: number; apply: (n: number) => void }) {
  const [text, set] = useState<string | null>(null);
  return <input aria-label={label} type="number" step="any" min={min} value={text ?? shown(value)}
    onChange={e => set(e.target.value)}
    onKeyDown={e => {
      e.stopPropagation();
      if (e.key === 'Enter') e.currentTarget.blur();
      if (e.key === 'Escape') { set(null); e.currentTarget.value = String(shown(value)); e.currentTarget.blur(); }
    }}
    onBlur={e => {
      const n = e.currentTarget.valueAsNumber;
      if (Number.isFinite(n) && n !== shown(value) && (min == null || n >= min)) apply(n);
      set(null);
    }} />;
}

function datum() {
  const level = activeStorey();
  return { name: level?.name ?? '工程原点', z: level ? num(level, 'elevation') : 0 };
}

function Fields({ box }: { box: SectionBox }) {
  const { z, name } = datum();
  const step = useSectionBox(s => s.step);
  return <div className="slice-fields" data-no-i18n>
    <div>局部 X / Y · Z 相对 {name} · mm</div>
    <div className="slice-grid">
      <span/><span>下界</span><span>上界</span><span>尺寸</span>
      {AXES.map((a, i) => {
        const k = i as Axis, base = k === 2 ? z : 0;
        const lo = box.min[k], hi = box.max[k];
        const edit = (next: SectionBox) => {
          useSectionBox.setState({ axis: k });
          setSection(next);
        };
        return <div key={a} className="slice-row">
          <b>{a}</b>
          <Numeric label={a+' 下界'} value={(lo-base)*1000} apply={n => {
            edit(withRange(box,k,Math.min(base+n/1000,hi-MIN_SIZE),hi));
          }}/>
          <Numeric label={a+' 上界'} value={(hi-base)*1000} apply={n => {
            edit(withRange(box,k,lo,Math.max(lo+MIN_SIZE,base+n/1000)));
          }}/>
          <Numeric label={a+' 尺寸'} min={50} value={widthOf(box,k)*1000} apply={n => edit(resizeSlice(box,k,n/1000))}/>
        </div>;
      })}
    </div>
    <label>绕 Z 旋转 (°)<Numeric label="绕 Z 旋转" value={(box.rot ?? 0)*180/Math.PI} apply={n => setSection(rotateBox(box,(n%360)*Math.PI/180))}/></label>
    <label>按厚度步进<input type="checkbox" checked={step === null}
      onChange={e => useSectionBox.setState({ step: e.target.checked ? null : 0.1 })}/></label>
    {step !== null && <label>步长 (mm)<Numeric label="步长" value={step*1000} min={1} apply={n => useSectionBox.setState({ step: n/1000 })}/></label>}
    <small>最小尺寸 50 mm · 调整尺寸时保持中心</small>
  </div>;
}

export function SectionProperties({ viewId }: {viewId: string}) {
  const front = useUi(s => s.view === '3d' && (s.view3dId ?? '3d') === viewId);
  const box = useSectionBox(s => s.box);
  if (!front) return null;
  return <div className="slice-properties">
    <p className="eyebrow">Section box</p>
    <div className="slice-actions">
      <button type="button" className="btn" onClick={toggleSectionBox}>{box ? '关闭剖面框' : '开启剖面框'}</button>
      {activeStorey() && <button type="button" className="btn" onClick={cutAtStorey}>按当前楼层剖切</button>}
    </div>
    {box && <Fields box={box}/>}
  </div>;
}

export function SectionControls({ box }: { box: SectionBox }) {
  const axis = useSectionBox(s => s.axis), hidden = useSectionBox(s => s.hidden);
  const step = useSectionBox(s => s.step);
  const [open, show] = useState(false);
  const { start, active } = useSectionGesture();
  const rail = useRef<HTMLDivElement>(null);
  const { name, z } = datum();
  const base = axis === 2 ? z : 0;
  const width = widthOf(box, axis);
  const render = useSession(s => s.render);
  // Never walk the scene on every pointer move. Freeze the ruler at gesture start.
  const orientation = box.rot;
  const committed = useSectionBox(s => s.dragging ? null : s.box);
  const scene = useMemo(() => visibleBounds(0, 0), [render, axis, committed]);
  const extent = scene && localBounds(scene.min, scene.max, orientation ?? 0);
  const lower = Math.min(extent?.min[axis] ?? box.min[axis], box.min[axis]);
  const upper = Math.max(extent?.max[axis] ?? box.max[axis], box.max[axis]);
  const fixed = useRef<Range>([lower, upper]);
  const span: Range = active ? fixed.current : [lower, upper];
  const length = span[1]-span[0];
  const pct = (v: number) => (100*(v-span[0])/length)+'%';
  const changeAxis = (k: Axis) => useSectionBox.setState({ axis: k });
  const advance = (d: number) => setSection(slide(box,axis,'move',d*(step ?? width),span));
  const control = (grip: Grip) => ({
    onPointerDown(e: React.PointerEvent) {
      const w = rail.current!.getBoundingClientRect().width;
      const x = e.clientX;
      fixed.current = span;
      start(e,grip,p => slide(box,axis,grip,Math.round((p.clientX-x)*length*1000/w)/1000,span));
    },
    onKeyDown(e: React.KeyboardEvent) {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault(); e.stopPropagation();
      setSection(slide(box,axis,grip,(e.shiftKey ? 0.1 : 0.001)*(e.key === 'ArrowLeft' ? -1 : 1),span));
    },
  });
  const more = (e: React.MouseEvent) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const drawing = useSection3d.getState().caps === 'drawing';
    openContextMenu(rect.left,rect.top,[
      { label:'100 mm 薄片', onSelect:()=>setSection(resizeSlice(box,axis,0.1,span)) },
      { label:'适合全部可见数据', onSelect:fitSectionBox },
      { label:'适合所选构件', onSelect:fitSectionBoxToSelection },
      { label:'按当前楼层剖切', disabled:!activeStorey(), onSelect:cutAtStorey },
      { label:'按平面剖切', disabled:!activeStorey(), onSelect:()=>void cutAtPlan() },
      { label:'对齐所选构件', onSelect:alignSectionBox },
      { label:drawing?'使用材质填充':'使用剖面填充图案', onSelect:()=>useSection3d.setState({caps:drawing?'material':'drawing'}) },
    ]);
  };
  return <div className="slice-bar" data-section-box data-no-i18n>
    {open && <div className="slice-popup"><Fields box={box}/></div>}
    <div className="slice-tools">
      <strong>剖面框</strong>
      {AXES.map((a,i)=><button key={a} type="button" aria-pressed={i===axis} onClick={()=>changeAxis(i as Axis)}>{a}</button>)}
      <span className="slice-width" title={axis===2?'相对 '+name:'剖面框局部坐标'}>{AXES[axis]} 厚 {mm(width)} mm</span>
      <button type="button" title="前一片" disabled={box.min[axis]<=span[0]} onClick={()=>advance(-1)}><ChevronLeft/></button>
      <button type="button" title="后一片" disabled={box.max[axis]>=span[1]} onClick={()=>advance(1)}><ChevronRight/></button>
      <button type="button" title={hidden?'显示框':'隐藏框'} onClick={toggleSectionBoxHidden}>{hidden?<EyeOff/>:<Eye/>}</button>
      <button type="button" title="精确设置" aria-expanded={open} onClick={()=>show(!open)}><SlidersHorizontal/></button>
      <button type="button" title="剖切选项" onClick={more}><MoreHorizontal/></button>
      <button type="button" title="关闭剖面框" onClick={()=>setSection(null)}><X/></button>
    </div>
    <div className="slice-track" ref={rail}>
      <button type="button" className="slice-band" aria-label="平移切片" title="固定厚度移动" {...control('move')}
        style={{left:pct(box.min[axis]),width:100*width/length+'%'}}/>
      {(['min','max'] as const).map((grip,i)=><button key={grip} type="button" className={'slice-grip '+grip}
        aria-label={i?'上界':'下界'} title={axis===2?'相对 '+name+' (mm)':'局部 '+AXES[axis]+' (mm)'}
        style={{left:pct(box[grip][axis])}} {...control(grip)}>{mm(box[grip][axis]-base)}</button>)}
    </div>
  </div>;
}
