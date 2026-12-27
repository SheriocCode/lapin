import { Fragment, useEffect, useRef, useState } from 'react';
import { t } from '../i18n';
import { centerIndex, nextCenterName, type Center } from './orbitPoints';
import { Bookmark, Pencil, Trash2, Crosshair, Focus, Footprints, Minus, Plus, LockKeyhole, X } from 'lucide-react';
import { Vector3 } from 'three';
import { adjustEyeHeight, exitWalk, useWalk } from './walk';
import { zoomHost } from './zoom';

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
  </>;
}

export function StationControls({ center }: { center: Center }) {
  const height = useWalk(s => s.height);
  return <span className="mode-chip walk" data-testid="station">
    <span>First person</span>
    <span className="mode-hint">Drag to look · Wheel to zoom</span>
    <button type="button" className="mode-close" title="Lower eye height" data-testid="eye-down" disabled={height <= 0.1} onClick={() => adjustEyeHeight(-1)}><Minus size={14}/></button>
    <span>Eye height</span><span data-no-i18n>{height.toFixed(1)} m</span>
    <button type="button" className="mode-close" title="Raise eye height" data-testid="eye-up" disabled={height >= 3} onClick={() => adjustEyeHeight(1)}><Plus size={14}/></button>
    <button type="button" className="toggle" onClick={center.walkHere} data-testid="walk-here">Walk from here</button>
    <button type="button" onClick={exitWalk} title="Back to the camera there was (Esc)">Back to view</button>
  </span>;
}

export function OrbitOverlay({ center }: { center: Center }) {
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
    {menu && <CenterList center={center}/>}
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
    <header><strong>Saved centers</strong><button type="button" title="Close" onClick={center.cancel}><X size={15}/></button></header>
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
        <button type="button" onClick={() => remove(null)} title="Cancel"><X size={14}/></button>
      </> : <>
        <button type="button" title="Stand here" data-testid="orbit-stand" onClick={() => {
          const target = new Vector3(...p.xyz);
          center.lock(target);
          center.stand(target);
        }}><Footprints size={14}/></button>
        {p.recent && <button type="button" title="Pin center" data-testid="orbit-pin" onClick={() => {
          center.pin(i, p.name); edit(null); setName(''); remove(null);
        }}><Bookmark size={14}/></button>}
        <button type="button" title={p.recent ? 'Rename and pin' : 'Rename'} data-testid="orbit-rename" onClick={() => { edit(i); setName(p.name); remove(null); }}><Pencil size={14}/></button>
        <button type="button" title="Delete" data-testid="orbit-delete" onClick={() => remove(i)}><Trash2 size={14}/></button>
      </>}
      </div>
    </Fragment>)}
  </div>;
}
