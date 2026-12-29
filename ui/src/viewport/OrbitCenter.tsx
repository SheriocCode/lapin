import { Fragment, useEffect, useRef, useState } from 'react';
import { addPhrases, t } from '../i18n';
import { Docked } from '../shell/OverlayDock';
import { centerIndex, nextCenterName, type Center } from './orbitPoints';
import { Bookmark, Pencil, Trash2, Crosshair, Focus, Navigation, Footprints, Minus, Plus, LockKeyhole, X } from 'lucide-react';
import { Vector3 } from 'three';
import { adjustEyeHeight, exitWalk, useWalk } from './walk';
import { zoomHost } from './zoom';

addPhrases('zh', { phrases: {
  "Orbit center": "旋转中心", "Orbit locked": "中心已锁定", "Wheel to change orbit distance · Click to unlock": "滚轮调整环绕距离，点击解锁",
  "Unlock orbit center": "解除旋转中心锁定",
  "Recent picks": "最近点选", "Pinned centers": "常用中心", "Pin center": "设为常用", "Rename and pin": "命名并设为常用",
  "Saved centers": "旋转中心列表", "Centers": "中心列表", "Find center": "找回中心", "Orbit this point": "环绕此点",
  "Pick a new center": "点选新中心", "Save center": "保存中心", "Center name": "给中心命名", "Look at this center": "定位到这个中心",
  "Available in this view only": "仅在当前视口中保留",
  "Free flight": "自由飞行", "Fly from the current camera": "从此处直接飞行，无需指定旋转中心",
  "Stand here": "站在这里", "First person": "第一人称", "Stand above the locked point": "以锁定点为脚下位置，平视前方",
  "Pick where to stand on the floor": "点选地面，原地环视", "Click the floor to stand here at 1.6 m": "点选地面站在这里，初始视高 1.6 米",
  "Drag to look · Wheel to zoom": "拖动环视 · 滚轮变焦", "Eye height": "视高", "Lower eye height": "降低视高", "Raise eye height": "提高视高",
  "Walk from here": "从这里漫游", "Back to view": "返回原视角",
  "Pick a model or scan point to orbit around": "指定模型或点云上的旋转中心", "Focus selection": "聚焦所选",
  "Click a model or scan point": "点选模型或点云上的位置", "No surface here. Pick again": "未命中模型或点云，请重新点选",
} });

export function OrbitButtons({ center, selected, walking = false }: { center: Center; selected: boolean; walking?: boolean }) {
  const { mode, menu, saved, outside } = center.useMode();
  const fixed = mode === 'fixed';
  const standing = mode === 'stand' || mode === 'standMiss';
  return <>
    {selected && <button type="button" className="view-zoom-btn" data-testid="orbit-focus" title="Zoom to the selection (ZS, Shift+Z)"
      onClick={() => zoomHost()?.fitSelection?.()}><Focus size={14}/><span>Focus selection</span></button>}
    <button type="button" className="view-zoom-btn" data-testid="orbit-center" aria-pressed={!standing && mode !== 'auto'}
      title={fixed ? walking ? 'Unlock orbit center' : 'Wheel to change orbit distance · Click to unlock' : 'Pick a model or scan point to orbit around'}
      onClick={() => mode === 'auto' || standing ? center.useMode.setState({ mode: 'pick' }) : center.reset()}>
      {fixed ? <LockKeyhole size={13}/> : <Crosshair size={14}/>}
      <span>{fixed ? 'Orbit locked' : 'Orbit center'}</span>{fixed && <X size={12}/>}
    </button>
    <button type="button" className="view-zoom-btn" data-testid="orbit-list" aria-expanded={menu} title="Saved centers"
      onClick={center.toggleMenu}>
      <Bookmark size={14}/><span>Centers</span>{saved.length > 0 && <span>{saved.length}</span>}
    </button>
    {fixed && outside && <button type="button" className="view-zoom-btn" data-testid="orbit-return"
      onClick={() => center.point && center.focus(center.point)}>Find center</button>}
    {walking && fixed && <button type="button" className="view-zoom-btn" data-testid="orbit-here" onClick={center.orbitHere}>Orbit this point</button>}
    {!walking && <button type="button" className="view-zoom-btn" data-testid="stand-here" aria-pressed={standing}
      title={fixed ? 'Stand above the locked point' : 'Pick where to stand on the floor'}
      onClick={() => {
        if (center.point) center.stand(center.point);
        else if (standing) center.reset();
        else center.useMode.setState({ mode: 'stand' });
      }}>
      <Footprints size={14}/><span>{fixed ? 'Stand here' : 'First person'}</span>
    </button>}
    {!walking && <button type="button" className="view-zoom-btn" data-testid="fly-here" onClick={center.flyHere} title="Fly from the current camera">
      <Navigation size={14}/><span>Free flight</span>
    </button>}
  </>;
}

export function StationControls({ center }: { center: Center }) {
  const height = useWalk(s => s.height);
  return <span className="mode-chip walk" data-testid="station">
    <span>First person</span>
    <span className="mode-hint">Drag to look · Wheel to zoom</span>
    <button type="button" className="mode-close" title="Lower eye height" aria-label="Lower eye height" data-testid="eye-down" disabled={height <= 0.1} onClick={() => adjustEyeHeight(-1)}><Minus size={14}/></button>
    <span>Eye height</span><span data-no-i18n>{height.toFixed(1)} m</span>
    <button type="button" className="mode-close" title="Raise eye height" aria-label="Raise eye height" data-testid="eye-up" disabled={height >= 3} onClick={() => adjustEyeHeight(1)}><Plus size={14}/></button>
    <button type="button" className="toggle" onClick={center.walkHere} data-testid="walk-here">Walk from here</button>
    <button type="button" onClick={exitWalk} title="Back to the camera there was (Esc)">Back to view</button>
  </span>;
}

export function OrbitOverlay({ center, walking }: { center: Center; walking: boolean }) {
  const { mode, menu } = center.useMode();
  const picking = mode !== 'auto' && mode !== 'fixed';
  useEffect(() => {
    if (!picking && !menu) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); center.cancel(); }
    };
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [center, picking, menu]);
  return <>
    <span hidden ref={el => { center.marker = el; }} className="orbit-reticle" data-testid="orbit-reticle" aria-hidden="true"/>
    {menu && <Docked at={walking ? 'bc' : 'br'} order={6}><CenterList center={center}/></Docked>}
    {picking && <div className="orbit-pick" data-overlay="orbit-pick" data-testid="orbit-pick"
      onContextMenu={e => { e.preventDefault(); center.cancel(); }}
      onClick={e => center.choose(e.clientX, e.clientY, t('Orbit center'))}>
      <button type="button" className="view-zoom-btn" onClick={e => { e.stopPropagation(); center.cancel(); }}>
        {mode === 'miss' || mode === 'standMiss' ? 'No surface here. Pick again' :
          mode === 'stand' ? 'Click the floor to stand here at 1.6 m' : 'Click a model or scan point'} <X size={14}/>
      </button>
    </div>}
  </>;
}

function CenterList({ center }: { center: Center }) {
  const { saved, temporary } = center.useMode();
  const box = useRef<HTMLDivElement>(null);
  const [editing, edit] = useState<number | null>(null);
  const [name, setName] = useState('');
  const [confirm, remove] = useState<number | null>(null);
  const point = center.point;
  const current = centerIndex(saved, point);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      const el = event.target as Element;
      if (!box.current?.contains(el) && !el.closest('[data-testid="orbit-list"]')) center.cancel();
    };
    window.addEventListener('pointerdown', outside, true);
    return () => window.removeEventListener('pointerdown', outside, true);
  }, [center]);
  const saving = editing === null;
  const index = editing ?? current;
  const save = () => {
    const label = name.trim() || nextCenterName(saved, t('Orbit center'));
    if (editing !== null) {
      center.pin(editing, label);
    } else if (point && current < 0) {
      center.save([{ name: label, xyz: [point.x, point.y, point.z] }, ...saved]);
    }
    setName(''); edit(null); remove(null);
  };
  return <div className="orbit-list" data-overlay="orbit-list" ref={box} role="dialog" aria-label="Saved centers">
    <header><strong>Saved centers</strong><button type="button" title="Close" aria-label="Close" onClick={center.cancel}><X size={15}/></button></header>
    <button type="button" data-testid="orbit-repick" onClick={() => center.useMode.setState({ mode: 'pick', menu: false })}><Crosshair size={14}/>Pick a new center</button>
    {(!saving || (point && current < 0)) && <form onSubmit={e => { e.preventDefault(); save(); }}>
      <input key={index} data-testid="orbit-name" maxLength={48} value={name} onChange={e => setName(e.target.value)}
        placeholder={t('Center name')} aria-label="Center name" autoFocus={!saving}/>
      <button type="submit" data-testid="orbit-save" disabled={!saving && !name.trim()}><Bookmark size={14}/>{saving ? 'Save center' : saved[index]?.recent ? 'Rename and pin' : 'Rename'}</button>
    </form>}
    {temporary && <small>Available in this view only</small>}
    {saved.map((p,i) => <Fragment key={i}>
      {(i === 0 || !!saved[i-1].recent !== !!p.recent) && <small className="orbit-group">
        {p.recent ? 'Recent picks' : 'Pinned centers'}
      </small>}
      <div className="orbit-row" data-current={i === current} data-recent={!!p.recent}>
      <button type="button" data-testid="orbit-recall" title="Look at this center" onClick={() => {
        const target = new Vector3(...p.xyz);
        center.lock(target);
        center.focus(target);
      }}><Crosshair size={14}/><span data-no-i18n>{p.name}</span></button>
      {confirm === i ? <>
        <button type="button" onClick={() => { center.save(saved.filter((_,j) => i !== j)); remove(null); edit(null); setName(''); }}>Delete</button>
        <button type="button" onClick={() => remove(null)} title="Cancel" aria-label="Cancel"><X size={14}/></button>
      </> : <>
        <button type="button" title="Stand here" aria-label="Stand here" data-testid="orbit-stand" onClick={() => {
          const target = new Vector3(...p.xyz);
          center.lock(target);
          center.stand(target);
        }}><Footprints size={14}/></button>
        {p.recent && <button type="button" title="Pin center" aria-label="Pin center" data-testid="orbit-pin" onClick={() => {
          center.pin(i, p.name); edit(null); setName(''); remove(null);
        }}><Bookmark size={14}/></button>}
        <button type="button" title={p.recent ? 'Rename and pin' : 'Rename'} aria-label={p.recent ? 'Rename and pin' : 'Rename'} data-testid="orbit-rename" onClick={() => { edit(i); setName(p.name); remove(null); }}><Pencil size={14}/></button>
        <button type="button" title="Delete" aria-label="Delete" data-testid="orbit-delete" onClick={() => remove(i)}><Trash2 size={14}/></button>
      </>}
      </div>
    </Fragment>)}
  </div>;
}
