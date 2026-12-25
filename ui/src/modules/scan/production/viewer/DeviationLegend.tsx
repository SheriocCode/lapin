import { LoaderCircle } from 'lucide-react';
import { formatLength, lengthText } from '@lapin/engine/unitsStore';
import { distanceStops } from './deviation';
import type { MeasureState } from './useDeviation';

const ramp = 'linear-gradient(90deg, ' + [
  distanceStops[0], distanceStops[1]+' 25%', distanceStops[2]+' 25%', distanceStops[3]+' 50%', distanceStops[4],
].join(',') + ')';

const count = (n: number) => n.toLocaleString('en-US');

export function DeviationLegend({ name, state, configured }: {
  name: string; state?: MeasureState; configured: boolean;
}) {
  const d = state?.result;
  return <section className="sv-deviation" aria-label="表面偏差图例" aria-live="polite">
    <div className="sv-line"><strong>{name} · 点到表面</strong><span>无符号距离 / mm</span></div>
    {state?.error ? <span role="alert">{state.error}</span> : !d
      ? <div className="sv-line"><LoaderCircle className="sv-spin" />正在计算点到三角面的距离
        <strong>{state?.progress ?? 0}%</strong></div>
      : <>
        <div className="sv-range" style={{ background: ramp }} />
        <div className="sv-ticks">{[0,1,2,4].map(k =>
          <span key={k} style={{ left: k * 25 + '%' }}>{formatLength(k*d.tolerance, 'mm')}</span>)}</div>
        <div className="sv-line sv-band"><span>距表面 ≤ {lengthText(d.radius, 'mm')}</span>
          <strong>{count(d.cloud.count)} 点</strong>
        </div>
        <div className="sv-line sv-source"><span>{configured ? '任务容差' : '显示参考值'} {lengthText(d.tolerance, 'mm')}</span>
          <span>范围内抽样 {count(d.sourceCount)} 点</span>
        </div>
        <small>{!d.cloud.count ? '筛选范围内没有样本' : '可能包含相邻物体的点'} · 非全量复测</small>
      </>}
  </section>;
}
