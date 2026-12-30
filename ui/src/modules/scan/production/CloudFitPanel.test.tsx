import { createRef } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { CloudFitPanel, type CloudFitPanelProps } from './CloudFitPanel'
import { CloudFitLegend } from './CloudFitLegend'

const rules = {
  threshold: 25, stops: [15, 30], colors: ['#123456', '#456789', '#ABCDEF'],
  visible: [true, false, true], onlyAbove: true,
}
const props: CloudFitPanelProps = {
  anchor: createRef(), total: 144000, stations: 2, selectedCount: 0, target: 'selected',
  rules, coloring: true,
  legendVisible: true, onLegendVisibleChange: vi.fn(),
  result: {
    target: '整模 · 2 个实体', status: 'saved',
    summary: { count: 1000, within: 55, bins: [20, 80, 900], mean: 200, median: 160, p95: 400 },
  },
  onTargetChange: vi.fn(), onRulesChange: vi.fn(), onColoringChange: vi.fn(),
  onCalculate: vi.fn(), onCancel: vi.fn(), onDelete: vi.fn(), onClose: vi.fn(),
}
const render = (patch: Partial<CloudFitPanelProps> = {}) =>
  renderToStaticMarkup(<CloudFitPanel {...props} {...patch}/>)

describe('CloudFitPanel', () => {
  it.each([254, 255])('limits addition at 255 upper bounds (%i configured)', count => {
    const html = render({ result: undefined, rules: {
      ...rules, stops: Array.from({ length: count }, (_, i) => i + 1),
      colors: Array(count + 1).fill('#123456'), visible: Array(count + 1).fill(true),
    } })
    const add = html.match(/<button[^>]*>[^]*?<\/button>/g)?.find(button => button.includes('添加分段'))
    expect(add).toBeDefined()
    expect(add?.includes('disabled')).toBe(count === 255)
    expect(html.includes('已达 256 档上限')).toBe(count === 255)
  })

  it('shows original IDs independently of current selection even when stale',()=>{
    const html=render({target:'original',original:['A','B'],stale:true,result:undefined})
    expect(html).toContain('value="original" selected="">沿用已算目标')
    expect(html).toContain('A、B')
    expect(html).toContain('当前选择（0）')
    expect(html).not.toContain('请在三维中选择构件')
    expect(html).toContain('重新计算')
  })

  it('allows the legend to be restored independently of coloring', () => {
    const checkbox = /<input[^>]*checked=""[^>]*\/>在视口显示图例/
    expect(render()).toMatch(checkbox)
    const hidden = render({ legendVisible: false })
    expect(hidden).not.toMatch(checkbox)
    expect(hidden).toContain('在视口显示图例')
    expect(hidden).toContain('关闭着色')
  })

  it('keeps measured scope and invariant statistics while replacing same-length bins', () => {
    const html = render({ updating: true, rules: { ...rules, threshold: 35, stops: [20, 40] } })
    expect(html).toContain('阈值内占比与距离分布更新中')
    expect(html).toContain('整模 · 2 个实体')
    expect(html).toContain('160.0 mm')
    expect(html).toContain('第 1 档上限')
    expect(html).not.toMatch(/5\.5%|8\.0%|55 点|fit-band/)
  })

  it('suppresses mismatched bin counts even without an explicit update flag', () => {
    const html = render({ rules: { ...rules, stops: [10], colors: rules.colors.slice(1), visible: [true, true] } })
    expect(html).toContain('更新中')
    expect(html).not.toMatch(/8\.0%|fit-band/)
  })

  it('distinguishes current selection from the measured target, count and independent threshold', () => {
    const html = render()
    for (const text of ['144,000 点', '请在三维中选择构件', '整模 · 2 个实体', '1,000 点',
      '5.5%', '8.0%', '已保存', '关闭着色', '删除结果', '重新计算', '距离阈值（mm）']) {
      expect(html).toContain(text)
    }
    expect(html.match(/class="fit-band"/g)).toHaveLength(3)
  })

  it('exposes actions for the running job and empty state', () => {
    expect(render({ done: 0 })).toContain('正在构建表面索引')
    const html = render({ done: 100, result: undefined })
    expect(html).toContain('100 / 144,000 点')
    expect(html).toContain('取消计算')
    expect(html).not.toContain('删除结果')
    expect(render({ result: undefined, error: '索引异常' })).toContain('索引异常')
  })

  it.each([['session', '仅本次会话'], ['stale', '已过期，请重算']] as const)('labels %s results', (status, label) => {
    expect(render({ result: { ...props.result!, status }, coloring: false })).toContain(label)
  })

  it('shows visibility and threshold filtering without removing measured bins', () => {
    const legend = (collapsed: boolean) => renderToStaticMarkup(<CloudFitLegend rules={rules}
      collapsed={collapsed} onCollapsedChange={vi.fn()} onClose={vi.fn()}/>)
    expect(legend(false).match(/隐藏/g)).toHaveLength(2)
    expect(legend(false)).toContain('&gt; 25 mm')
    expect(legend(true)).not.toContain('cf-key')
    expect(legend(true)).toContain('关闭图例')
  })
})
