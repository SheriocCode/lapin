import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { FitRange } from './CloudFitColorRules'
import type { DistanceRules as FitRules } from './distanceRules'
import './cloudFit.css'

type Props = {
  rules: FitRules
  collapsed: boolean
  onCollapsedChange: (collapsed: boolean) => void
  onClose: () => void
}

// Place inside the positioned viewport, outside the canvas and toolbar.
export function CloudFitLegend({ rules, collapsed, onCollapsedChange, onClose }: Props) {
  const Chevron = collapsed ? ChevronDown : ChevronUp
  return <aside className="cf-legend" aria-label="贴合度图例" data-no-i18n
    onKeyDown={e => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose() }
    }}>
    <header className="cf-line">
      <button aria-expanded={!collapsed} onClick={() => onCollapsedChange(!collapsed)}>
        <Chevron size={13}/>距离 · mm
      </button>
      <button aria-label="关闭图例" onClick={onClose}><X size={13}/></button>
    </header>
    {!collapsed && <>
      {rules.onlyAbove && <small>仅 &gt; {rules.threshold} mm</small>}
      {rules.colors.map((color, i) => {
        const hidden = !rules.visible[i] || (rules.onlyAbove && rules.stops[i] <= rules.threshold)
        return <div key={i} className="cf-key" data-hidden={hidden}>
          <i style={{ background: color }}/><FitRange stops={rules.stops} index={i}/>
          {hidden && <small>隐藏</small>}
        </div>
      })}
    </>}
  </aside>
}
