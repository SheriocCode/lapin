import { useState } from 'react'
import { SectionMap } from './ColumnSection'
import { Check, Crosshair, ListChecks } from 'lucide-react'
import { Modal } from './common'
import { percent } from './runtime'
import type { Change, Run } from './types'
import type { Observation } from './autonomy'

function columnExplanation(o:Observation) {
  const m=o.metrics
  const reasons:string[]=[]
  if(m.jambRisk&&m.relatedOpening)reasons.push('靠近 '+m.relatedOpening+' 洞边，顶面高差 '+Math.round(Math.abs(Number(m.headGap))*1000)+' mm')
  if(m.cornerRisk)reasons.push('折角支持 '+percent(Number(m.planeSupport))+'，圆面支持 '+percent(Number(m.roundSupport)))
  if(m.solidRisk)reasons.push('柱芯内有 '+m.corePoints+' 个点，柱脚内 '+m.footInteriorSectors+' / 12 个扇区出现地面回波')
  return reasons.length?reasons.join('。'):o.summary
}

type Revisions=Record<string,Change>
export function ColumnChoice({r,pick,changes,stage,close}:{r:Run;pick:(key:string)=>void;changes:Revisions;stage:(v:Revisions)=>void;close:()=>void}) {
  const [selected,setSelected]=useState<string[]>([])
  const rows=(r.audit?.observations??[]).filter(o=>o.kind==='column'&&o.metrics.columnContradiction===true)
  const editable=rows.filter(o=>!r.changes[o.key] && !changes[o.key] && !r.inspections?.[o.key] && !r.audit?.locked.includes(o.key))
  const chosen=editable.filter(o=>selected.includes(o.key))
  function apply(){
    const updated={...changes}
    for(const o of chosen)updated[o.key]={omit:true,comment:('人工选择暂不建模。'+columnExplanation(o)).slice(0,500)}
    stage(updated)
    close()
  }
  return <Modal title="核对疑似误识别的柱" close={close}>
    <div className="ls-modalBody">
      <p>勾选要从下一份草稿暂时排除的柱。仅加入审查清单，原稿保持完整。已核对、有批注或已有改动的构件不参与本次操作。</p>
      <div className="ls-columnChoices">
        {rows.map(o=>{
          const disabled=!editable.includes(o)
          return <div className="ls-columnChoice" key={o.key}>
            <label>
              <input type="checkbox" aria-label={'暂不建模 '+o.key} disabled={disabled} checked={!disabled&&selected.includes(o.key)}
                onChange={e=>setSelected(e.target.checked?[...selected,o.key]:selected.filter(k=>k!==o.key))}/>
              {o.metrics.section&&<SectionMap section={o.metrics.section} floor={o.metrics.solidRisk===true&&!!o.metrics.section.floorDensity}/>}
              <div><span className="ls-line"><b>{o.key}</b><small>{disabled?'已有人工处理':o.metrics.jambRisk?'可能是门垛':o.metrics.solidRisk?'柱身内有回波':'更接近折角'}</small></span>
                <p>{columnExplanation(o)}</p></div>
            </label>
            <button className="ls-icon" title={'定位 '+o.key} onClick={()=>{close();pick(o.key)}}><Crosshair size={15}/></button>
          </div>
        })}
      </div>
      <div className="ls-line"><ListChecks size={15}/><small>已选 {chosen.length} / {editable.length} 根可处理的柱</small></div>
      <div className="ls-actions"><button className="ls-btn" onClick={close}>取消</button>
        <button className="ls-btn primary" disabled={!chosen.length} onClick={apply}><Check/>加入审查清单</button></div>
    </div>
  </Modal>
}
