import { useState } from 'react'
import { SlabOptions } from './SlabOptions'
import { ArrowRight, Check, ChevronRight, Crosshair, Eye, EyeOff, ScanSearch } from 'lucide-react'
import { Modal } from './common'
import { count } from './runtime'
import type { Discovery } from './autonomy'
import type { Run } from './types'

export interface OptionControls {
  active?: string
  pending: string[]
  previewSlab?: (key:string)=>void
  stageSlab?: (key:string)=>void
  showColumns: ()=>void
  stageColumns?: ()=>void
  show: (option?:Discovery)=>void
  adopt?: (option:Discovery)=>void
  pick: (key?:string)=>void
  busy:string
}
function SurfaceMap({option}:{option:Discovery}){
  const p=option.profile
  if(!p || !p.cols || !p.rows || p.counts.length!==p.cols*p.rows)return null
  const scale=Math.log1p(Math.max(1,...p.counts))
  const x=(option.along-option.width/2-p.start)/p.stepX
  const y=p.rows-(option.head-p.bottom)/p.stepZ
  const m=option.metrics
  return <div className="ls-faceMap">
    <div className="ls-faceSummary">
    <svg viewBox={'0 0 '+p.cols*p.stepX+' '+p.rows*p.stepZ} role="img" aria-label={option.hostKey+' 墙面点云，虚线框为建议洞口'}>
      <g transform={'scale('+p.stepX+' '+p.stepZ+')'}>
      {p.counts.map((n,i)=><rect key={i} x={i%p.cols} y={p.rows-1-Math.floor(i/p.cols)} width={.92} height={.92}
        fill="currentColor" opacity={n?Math.log1p(n)/scale:0}><title>{count(n)} 个近墙点</title></rect>)}
      <rect x={x} y={y} width={option.width/p.stepX} height={(option.head-option.bottom)/p.stepZ}
        fill="none" stroke="var(--accent)" strokeDasharray="5 3" strokeWidth="1.8" vectorEffect="non-scaling-stroke"/>
      </g>
    </svg>
    <div><b>局部支持点</b>
      {[['左侧',m.leftJambPoints],['右侧',m.rightJambPoints],['上沿',m.lintelPoints],['地面',m.floorPoints]].map(([title,n])=>
        <div className="ls-line" key={String(title)}><small>{title}</small><code className="ls-push">{typeof n==='number'?count(n):'—'}</code></div>)}
    </div></div>
    <small>正投影 · 颜色越亮，近墙点越多</small>
  </div>
}

type OptionsProps={r:Run;controls:OptionControls;focus?:string}

function ColumnOption({r,controls,open,toggle}:OptionsProps&{open:boolean;toggle:()=>void}) {
  const trial=r.audit?.columnTrial
  if(!trial)return null
  const verified=trial.status==='verified'
  const active=controls.active==='columns'
  const rows=r.audit?.columns?.filter(c=>trial.keys.includes(c.key))??[]
  const samples=rows.reduce((sum,c)=>sum+c.samples,0)
  const unmatched=rows.reduce((sum,c)=>sum+c.samples-c.assembly,0)
  const keys=[...new Set(rows.flatMap(c=>[c.key,c.opening,c.wall]).filter((v):v is string=>!!v))]
  const interventions=keys.some(k=>r.inspections?.[k]||r.changes[k]||controls.pending.includes(k))
  return <section className="ls-jambOption">
    <button type="button" className="ls-foldtitle" aria-expanded={open} onClick={active?()=>controls.show():toggle}>
      <ChevronRight size={13} className={open?'ls-down':''}/><b>{trial.keys.length} 根柱</b>疑似重复门垛
      <small className={'ls-push '+(verified?'ls-ok':'ls-warning')}>{verified?'已试算':'未通过'}</small>
    </button>
    {open&&<div className="ls-option">
      <p>建议暂不把这 {rows.length} 处门垛建成独立圆柱。近柱样本共 {count(samples)} 点，门、墙和柱端楼板可以解释 {count(samples-unmatched)} 点，余 {count(unmatched)} 点。</p>
      <div className="ls-jambTable">
        <small>圆柱</small><small>关联门</small><small title="也贴近门、墙或柱端楼板的近柱样点">重合 / 总数</small>
        {rows.map(c=><div key={c.key}>
          <button className="ls-inline" title={'对照原柱 '+c.key} onClick={()=>{controls.show();controls.pick(c.key)}}><Crosshair size={12}/>{c.key}</button>
          <button className="ls-inline" onClick={()=>controls.pick(c.opening)}>{c.opening}</button>
          <code>{count(c.assembly)} / {count(c.samples)}</code>
        </div>)}
      </div>
      <small>{trial.reason}</small>
      {!!trial.tests?.length&&<details className="ls-details">
        <summary>查看 {trial.tests.length} 次试算与撤回原因</summary>
        {trial.tests.map(t=><div key={t.number}>
          <p><b>{t.keys.join('、')}</b> · {trial.retained===t.number?'建议方案':t.status==='blocked'?'撤回':'已测试'}</p>
          <small>{t.reason}</small>
          {t.comparisons?.filter(c=>c.paired&&c.before.p95!=null&&c.after.p95!=null).map(c=>
            <div key={c.key} className="ls-line"><small>{c.key} P95</small><code className="ls-push">{(c.before.p95!*1000).toFixed(1)} → {(c.after.p95!*1000).toFixed(1)} mm</code></div>)}
        </div>)}
      </details>}
      {verified&&<>
        <div className="ls-line"><small>试算副本</small><code className="ls-push">{trial.remaining} 件 · {trial.warnings} 件待核</code></div>
        <button className="ls-btn full" aria-pressed={active} onClick={()=>active?controls.show():controls.showColumns()}>
          {active?<><EyeOff/>返回保留稿</>:<><Eye/>对照去重副本</>}</button>
        {interventions?<small>关联构件已有人工处理，请逐项核对。</small>:
          controls.stageColumns&&<button className="ls-btn full" onClick={controls.stageColumns} disabled={!!controls.busy}>
            <Check/>将 {rows.length} 项建议加入审查清单<ArrowRight/></button>}
      </>}
    </div>}
  </section>
}

export function Alternatives({r,controls,focus}:OptionsProps){
  const [expanded,setExpanded]=useState('')
  const [acceptConflict,setAcceptConflict]=useState(false)
  const [confirm,setConfirm]=useState<Discovery>()
  const rows=(r.audit?.discoveries??[]).filter(d=>controls.active?d.key===controls.active:!focus||focus===d.hostKey||d.relatedKeys.includes(focus))
  const trial=r.audit?.columnTrial
  const column=trial&&(controls.active?controls.active==='columns':!focus||trial.keys.includes(focus)||
    r.audit?.columns?.some(c=>trial.keys.includes(c.key)&&(c.opening===focus||c.wall===focus)))
  const slabs=<SlabOptions r={r} controls={controls} focus={focus}/>
  if(!rows.length&&!column)return slabs
  return <div className="ls-opportunities">
    <div className="ls-line"><ScanSearch size={15} className="ls-accent"/><b>{controls.active==='columns'?'门垛去重试算':controls.active?'试建洞口 · '+controls.active:'Agent 建议'}</b>
      <small className="ls-push">独立副本 · 未采纳</small></div>
    {slabs}
    {column&&<ColumnOption r={r} controls={controls} open={controls.active==='columns'||expanded==='columns'}
      toggle={()=>setExpanded(expanded==='columns'?'':'columns')}/>}
    {rows.map(d=>{
      const active=controls.active===d.key
      const open=active||expanded===d.key
      const size=(d.width*1000).toFixed()+' × '+((d.head-d.bottom)*1000).toFixed()+' mm'
      const host=d.comparisons?.find(c=>c.key===d.hostKey)
      return <section key={d.key}>
        <button type="button" className="ls-foldtitle" aria-expanded={open} onClick={()=>{
          if(active)controls.show()
          setExpanded(open?'':d.key)
        }}>
          <ChevronRight size={13} className={open?'ls-down':''}/><b>{d.hostKey}</b>疑似漏建洞口<small className="ls-push">{size}</small>
        </button>
        {open&&<div className="ls-option">
          <SurfaceMap option={d}/>
          <details className="ls-details"><summary>洞内 {d.metrics.emptyCells} / {d.metrics.totalCells} 格无连续墙面回波</summary><p>{d.summary}</p></details>
          <div className="ls-relations"><small>定位</small>{[d.hostKey,...d.relatedKeys].map(k=>
            <button key={k} className="ls-chip" onClick={()=>controls.pick(k)}><Crosshair size={12}/>{k}</button>)}</div>
          {host&&<div className="ls-line"><small>墙面 P95</small><code className="ls-push">
            {host.before.p95==null?'—':(host.before.p95*1000).toFixed(1)} → {host.after.p95==null?'—':(host.after.p95*1000).toFixed(1)} mm</code></div>}
          {d.status==='conflict'?<details className="ls-details ls-warning"><summary>单墙验收未通过 · 保留原墙</summary><p>{d.reason}</p></details>:
            <p className={d.status==='blocked'?'ls-warning':'ls-subtle'}>{d.reason}</p>}
          {d.crossCheck&&<div className="ls-counterexample">
            <b>偏差点追查</b>
            <p>到墙面距离增加至少 10 mm 的 {count(d.crossCheck.changed)} 个点中，{count(d.crossCheck.supported)} 个仍落在邻接构件容差内。</p>
            {d.crossCheck.support.map(s=><button className="ls-inline" key={s.key} onClick={()=>controls.pick(s.key)}>
              <Crosshair size={13}/>{s.key} · {count(s.count)} 点</button>)}
            <div className="ls-line"><small>整体同点 P95</small><code className="ls-push">
              {(d.crossCheck.assembly.before.p95*1000).toFixed(1)} → {(d.crossCheck.assembly.after.p95*1000).toFixed(1)} mm</code></div>
            <small>{count(d.crossCheck.assembly.count)} 点 · 宿主与未变化的邻接构件</small>
            {d.status==='conflict'&&<p>整体对照包含邻接面。请确认净空与墙脚、板面的交接。</p>}
          </div>}
          {d.hash&&<button className="ls-btn full" aria-pressed={active} onClick={()=>controls.show(active?undefined:d)}>
            {active?<><EyeOff/>返回保留稿</>:<><Eye/>对照试建洞口</>}</button>}
          {(d.status==='ready'||d.status==='conflict')&&controls.adopt&&<button className="ls-btn full" onClick={()=>{setAcceptConflict(false);setConfirm(d)}} disabled={!!controls.busy}>
            <Check/>按此方案生成修订稿<ArrowRight/></button>}
        </div>}
      </section>
    })}
    {confirm&&<Modal title="按试建方案生成修订稿" close={()=>setConfirm(undefined)}>
      <div className="ls-modalBody">
        <p>将在 {confirm.hostKey} 上增加 {confirm.key}，净宽 {Math.round(confirm.width*1000)} mm，净高 {Math.round((confirm.head-confirm.bottom)*1000)} mm。</p>
        <p>只创建无填充洞口。门窗类型、相邻构件与开口用途还需人工核实。现有构件均保留，复测后再提交一份待审草稿。</p>
        {confirm.status==='conflict'&&<label className="ls-line ls-warning"><input type="checkbox" checked={acceptConflict}
          onChange={e=>setAcceptConflict(e.target.checked)}/>我已核对墙面偏差与邻接构件证据的分歧，仅生成待审副本。</label>}
        <div className="ls-actions"><button className="ls-btn" onClick={()=>setConfirm(undefined)}>取消</button>
          <button className="ls-btn primary" disabled={!!controls.busy||confirm.status==='conflict'&&!acceptConflict} onClick={()=>{controls.adopt?.(confirm);setConfirm(undefined)}}>创建并复测</button></div>
      </div></Modal>}
  </div>
}
