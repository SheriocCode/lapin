import { useId, useState } from 'react'
import { Eye, EyeOff, Minus, Plus } from 'lucide-react'

export type FitRules = {
  threshold: number
  stops: number[]
  colors: string[]
  visible: boolean[]
  onlyAbove: boolean
}

export type FitSummary = {
  count: number
  mean: number
  median: number
  p95: number
  bins: number[]
  within: number
}

type Props = {
  rules: FitRules
  summary?: FitSummary
  updating?: boolean
  onRulesChange: (next: FitRules) => void
}

export function FitPercent({ count, total }: { count?: number; total?: number }) {
  return <>{total && count !== undefined ? (100 * count / total).toFixed(1) + '%' : '—'}</>
}

export function FitRange({ stops, index }: { stops: number[]; index: number }) {
  if (!stops.length) return <>全部</>
  if (!index) return <>≤ {stops[0]}</>
  if (index === stops.length) return <>&gt; {stops[index - 1]}</>
  return <>({stops[index - 1]}, {stops[index]}]</>
}

type FieldProps = {
  label: string
  value: string | number
  min?: number
  max?: number
  onValid: (text: string) => void
}

// Keep partial decimals and HEX strings in the editor only. Blur restores the committed value.
export function FitField({ label, value, min = 0, max = Infinity, onValid }: FieldProps) {
  const [draft, setDraft] = useState<string>()
  const id = useId()
  const hex = typeof value === 'string'
  const valid = (s: string) => hex ? /^#[0-9a-f]{6}$/i.test(s)
    : /^(?:\d+\.?\d*|\.\d+)$/.test(s) && Number(s) > min && Number(s) < max
  const invalid = draft !== undefined && !valid(draft)
  return <>
    <input aria-label={label} aria-invalid={invalid} aria-describedby={invalid ? id : undefined}
      inputMode={hex ? 'text' : 'decimal'} spellCheck={false} value={draft ?? value}
      onBlur={() => setDraft(undefined)}
      onChange={e => {
        const s = e.target.value
        setDraft(s)
        if (valid(s)) onValid(s.toUpperCase())
      }}/>
    {invalid && <small id={id} role="alert">{hex ? '请输入 #RRGGBB 格式的颜色。'
      : '请输入大于 ' + min + (max === Infinity ? '' : ' 且小于 ' + max) + ' 的数值。'}仍使用原值。</small>}
  </>
}

function preset(name: string, threshold: number): FitRules {
  const stops = name === 'engineering' ? [15, 30, 60, 150] : [threshold]
  const colors = name === 'engineering' ? ['#26B9A5', '#93D451', '#FFD048', '#FF8838', '#F04255']
    : [name === 'check' ? '#26B9A5' : '#8995A5', '#F04255']
  return { threshold, stops, colors, visible: colors.map(() => true), onlyAbove: false }
}

export function CloudFitColorRules({ rules, summary, updating, onRulesChange }: Props) {
  const { stops, colors, visible, threshold } = rules
  const [custom, setCustom] = useState(false)
  const names = ['engineering', 'check', 'highlight']
  const current = names.find(name => {
    const p = preset(name, threshold)
    return p.stops.length === stops.length && stops.every((n, i) => n === p.stops[i])
      && colors.every((c, i) => c.toUpperCase() === p.colors[i])
  })
  const update = (patch: Partial<FitRules>) => onRulesChange({ ...rules, ...patch })
  const replace = <T,>(list: T[], index: number, value: T) => list.map((v, i) => i === index ? value : v)
  const last = stops.at(-1) ?? 0
  const next = last + Math.max(1, last || threshold)
  const full = stops.length >= 255 // Uint8 band IDs include the final unbounded interval.
  return <>
    <label>着色预设<select value={custom ? 'custom' : current ?? 'custom'} onChange={e => {
      const name = e.target.value
      setCustom(name === 'custom')
      if (name !== 'custom') onRulesChange(preset(name, threshold))
    }}>
      <option value="engineering">工程偏差</option>
      <option value="check">阈值检查</option>
      <option value="highlight">超差突出</option>
      <option value="custom">自定义</option>
    </select></label>
    <small>各档含上限，下一档从该值以上开始。显隐不影响统计。</small>
    <div className="cf-bands">
      <div className="cf-row"><span>显示</span><span>上限 mm</span><span>颜色 · HEX</span><span>占比</span></div>
      {colors.map((color, i) => {
        const name = '第 ' + (i + 1) + ' 档'
        const Icon = visible[i] ? Eye : EyeOff
        const changeColor = (c: string) => update({ colors: replace(colors, i, c.toUpperCase()) })
        return <div className="cf-row" key={i}>
          <button aria-label={'显示' + name} aria-pressed={visible[i]}
            onClick={() => update({ visible: replace(visible, i, !visible[i]) })}><Icon size={14}/></button>
          {i < stops.length ? <FitField label={name + '上限（mm）'} value={stops[i]}
            min={stops[i - 1]} max={stops[i + 1]} onValid={s => update({ stops: replace(stops, i, Number(s)) })}/>
            : <span><FitRange stops={stops} index={i}/></span>}
          <div className="cf-color">
            <input aria-label={name + '色块'} type="color" value={color} onChange={e => changeColor(e.target.value)}/>
            <FitField label={name + '颜色 HEX'} value={color} onValid={changeColor}/>
          </div>
          <span>{updating ? '更新中' : <FitPercent count={summary?.bins[i]} total={summary?.count}/>}</span>
          {i < stops.length && <button aria-label={'删除' + name} disabled={stops.length === 1}
            onClick={() => update({
              stops: stops.filter((_, j) => j !== i),
              colors: colors.filter((_, j) => j !== i),
              visible: visible.filter((_, j) => j !== i),
            })}><Minus size={14}/></button>}
        </div>
      })}
    </div>
    {full && <small role="status">已达 256 档上限，请先删除分段再添加。</small>}
    <div className="cf-actions">
      <button disabled={full || !Number.isFinite(next)} onClick={() => update({
        stops: [...stops, next], colors: [...colors, '#AC3A86'], visible: [...visible, true],
      })}><Plus size={13}/>添加分段</button>
      <button onClick={() => { setCustom(false); onRulesChange(preset('engineering', threshold)) }}>恢复默认</button>
    </div>
    <div className="cf-actions">
      <button onClick={() => update({ visible: colors.map(() => true), onlyAbove: false })}>全部显示</button>
      <label><input type="checkbox" checked={rules.onlyAbove}
        onChange={e => update({ onlyAbove: e.target.checked })}/>仅看超差（&gt; {threshold} mm）</label>
    </div>
  </>
}
