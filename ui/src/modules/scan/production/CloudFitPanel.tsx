import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { X } from 'lucide-react'
import { placePopover } from '@lapin/shell/framePickerState'
import { CloudFitColorRules, FitField, FitPercent, FitRange } from './CloudFitColorRules'
import type { DistanceRules as FitRules, DistanceSummary as FitSummary } from './distanceRules'
import type { TargetMode } from './cloudFitSession'
import './cloudFit.css'

export type CloudFitPanelProps = {
  anchor: RefObject<HTMLButtonElement>
  total: number
  stations: number
  temporary?: boolean
  selectedCount: number
  target: TargetMode
  original?: string[] | null
  onTargetChange: (target: TargetMode) => void
  rules: FitRules
  onRulesChange: (rules: FitRules) => void
  result?: { target: string; summary: FitSummary; status: 'saved' | 'session' | 'stale' }
  /** Set with a new threshold or stops until the summary matches those rules. */
  updating?: boolean
  stale?: boolean
  checking?: boolean
  legendVisible: boolean
  onLegendVisibleChange: (visible: boolean) => void
  done?: number
  error?: string
  reason?: string
  coloring: boolean
  onColoringChange: (enabled: boolean) => void
  onCalculate: () => void
  onCancel: () => void
  onDelete: () => void
  onClose: () => void
  onPlace?: (bounds?:DOMRectReadOnly) => void
}

const number = (n: number) => n.toLocaleString('zh-CN')
const usePanelLayout = typeof window === 'undefined' ? useEffect : useLayoutEffect
const status = { saved: '已保存', session: '仅本次会话', stale: '已过期，请重算' }

function Statistics({ result, rules, updating }: {
  result: NonNullable<CloudFitPanelProps['result']>
  rules: FitRules
  updating: boolean
}) {
  const { summary: s } = result
  return <section aria-label="距离统计">
    <div className="cf-line"><span>已算范围</span><strong>{result.target}</strong></div>
    <div className="cf-line"><span>{number(s.count)} 点</span>
      <span role="status" className={result.status === 'stale' ? 'cf-warning' : ''}>{status[result.status]}</span>
    </div>
    {updating ? <div role="status">阈值内占比与距离分布更新中…</div> : <div className="cf-line">
      <b><FitPercent count={s.within} total={s.count}/></b>
      <span>≤ {rules.threshold} mm · {number(s.within)} 点</span>
    </div>}
    <div className="cf-stats">
      {([['中位数', s.median], ['P95', s.p95], ['平均值', s.mean]] as const).map(([name, n]) =>
        <div key={name}><small>{name}</small><div>{s.count ? n.toFixed(1) : '—'} mm</div></div>)}
    </div>
    {!updating && <small>距离分布（mm）</small>}
    {!updating && s.bins.map((n, i) => <div className="fit-band" key={i} title={number(n) + ' 点'}>
      <i style={{ background: rules.colors[i] }}/><span><FitRange stops={rules.stops} index={i}/></span>
      <div><div style={{ width: (s.count ? 100 * n / s.count : 0) + '%', background: rules.colors[i] }}/></div>
      <span><FitPercent count={n} total={s.count}/></span>
    </div>)}
  </section>
}

// Mount in a body portal while open. The trigger remains in the viewport toolbar.
export function CloudFitPanel(p: CloudFitPanelProps) {
  const { anchor, rules, result, done, onClose, onPlace } = p
  const updating = !!p.updating || (!!result && result.summary.bins.length !== rules.colors.length)
  const busy = done !== undefined
  const reason = p.reason || (p.target === 'selected' && !p.selectedCount ? '请在三维中选择构件。'
    : !p.total ? '没有可计算的点。' : '')
  const panel = useRef<HTMLDivElement>(null)
  const [tab, setTab] = useState(0)
  const id = useId()
  usePanelLayout(() => {
    panel.current?.querySelector<HTMLElement>('[aria-selected=true]')?.focus()
  }, [])
  usePanelLayout(() => {
    const el = panel.current, button = anchor.current
    if (!el || !button) return
    const place = () => {
      const at = placePopover(button.getBoundingClientRect(), { w: el.offsetWidth, h: el.offsetHeight },
        { w: innerWidth, h: innerHeight })
      el.style.left = at.left + 'px'
      el.style.top = at.top + 'px'
      onPlace?.(el.getBoundingClientRect())
    }
    const outside = (e: PointerEvent) => {
      if (!el.contains(e.target as Node) && !button.contains(e.target as Node)) onClose()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
        button.focus()
      }
    }
    const observer = new ResizeObserver(place)
    observer.observe(el)
    place()
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('keydown', key, true)
    window.addEventListener('resize', place)
    return () => {
      observer.disconnect()
      onPlace?.()
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('resize', place)
    }
  }, [anchor, onClose, onPlace])

  return <div ref={panel} className="astra-cloud-options cf-panel" data-no-i18n role="dialog" aria-label="点云贴合度">
    <header className="cf-line">
      <strong>点到表面的距离 · C2M</strong>
      <button aria-label="关闭贴合度面板" onClick={() => { onClose(); anchor.current?.focus() }}><X size={15}/></button>
    </header>
    <div role="tablist" aria-label="贴合度设置">
      {['分析', '着色'].map((name, i) =>
        <button key={name} role="tab" id={id + i} aria-controls={id + 'body' + i} aria-selected={tab === i}
          tabIndex={tab === i ? 0 : -1} onClick={() => setTab(i)} onKeyDown={e => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
            e.preventDefault()
            const next = e.key === 'Home' ? 0 : e.key === 'End' ? 1 : 1 - i
            setTab(next)
            panel.current?.querySelectorAll<HTMLButtonElement>('[role=tab]')[next].focus()
          }}>{name}</button>)}
    </div>
    <fieldset disabled={busy || p.checking} style={{border:0,padding:0,margin:0,minWidth:0}}>
    <div role="tabpanel" id={id + 'body0'} aria-labelledby={id + 0} hidden={tab !== 0}>
      <small>{p.stations} 份已显示点云 · {number(p.total)} 点{p.temporary && ' · 临时配准'}</small>
      <label>对照目标<select value={p.target} disabled={busy}
        onChange={e => p.onTargetChange(e.target.value as TargetMode)}>
        {p.original !== undefined && <option value="original">沿用已算目标</option>}
        <option value="all">整个模型</option><option value="selected">当前选择（{p.selectedCount}）</option>
      </select></label>
      {p.target === 'original' && (p.original
        ? <details><summary>已算构件（{p.original.length}）</summary><small>{p.original.join('、')}</small></details>
        : <small>已算目标为整个模型</small>)}
      <label className="cf-limit">距离阈值（mm）<FitField label="距离阈值（mm）" value={rules.threshold}
        onValid={s => p.onRulesChange({ ...rules, threshold: Number(s) })}/></label>
      {result && <Statistics result={result} rules={rules} updating={updating}/>}
      <details><summary>统计说明</summary>
        <small>统计已显示点云的全部索引点到最近目标表面的无符号距离。缩放、剖切、模型显隐和分档显隐不改变统计范围。家具、杂物和目标以外的点也计入，比例不能判断模型完整性。阈值和分段可独立修改。</small>
      </details>
      {!busy && reason && <small>{reason}</small>}
    </div>
    <div role="tabpanel" id={id + 'body1'} aria-labelledby={id + 1} hidden={tab !== 1}>
      {result && <div className="cf-line"><span>已算范围</span><strong>{result.target}</strong></div>}
      <CloudFitColorRules rules={rules} onRulesChange={p.onRulesChange} summary={result?.summary} updating={updating}/>
      <div className="cf-actions">
        <label><input type="checkbox" checked={p.legendVisible}
          onChange={e => p.onLegendVisibleChange(e.target.checked)}/>在视口显示图例</label>
      </div>
    </div>
    </fieldset>
    {p.error && <div role="alert">{p.error}</div>}
    {busy && <>
      <progress aria-label="计算进度" value={done} max={p.total || 1}/>
      <span role="status">{done ? number(done) + ' / ' + number(p.total) + ' 点' : '正在构建表面索引…'}</span>
    </>}
    <footer className="cf-actions">
      {busy ? <button onClick={p.onCancel}>取消计算</button>
        : tab === 0 && <button className="cf-primary" disabled={!!reason || updating || p.checking} onClick={p.onCalculate}>
          {result || p.stale ? '重新计算' : '计算距离并着色'}
        </button>}
      {result && <>
        <button disabled={busy || p.checking || result.status === 'stale' && !p.coloring} onClick={() => p.onColoringChange(!p.coloring)}>
          {p.coloring ? '关闭着色' : '开启着色'}
        </button>
      </>}
      {(result || p.stale) && <button className="cf-warning" disabled={busy || p.checking} onClick={p.onDelete}>删除结果</button>}
    </footer>
  </div>
}
