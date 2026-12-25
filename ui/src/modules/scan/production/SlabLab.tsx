import { useEffect, useRef, useState } from 'react'
import { ExternalLink, FlaskConical } from 'lucide-react'
import { api, dateTime } from './runtime'
import { stream } from './codexSession'
import type { Run } from './types'

type Report={id:string;selected?:number;steps:number;time:number;reference:boolean}
export function SlabLab({run,slab,model,disabled}:{run:Run;slab:string;model?:string;disabled:boolean}){
  const [reports,setReports]=useState<Report[]>([])
  const [consent,setConsent]=useState(false)
  const [active,setActive]=useState(false)
  const [log,setLog]=useState<string[]>([])
  const [error,setError]=useState('')
  const [revision,setRevision]=useState(0)
  const controller=useRef<AbortController>()
  const locked=run.inspections?.[slab]||run.audit?.locked?.includes(slab)||run.status!=='review'||run.manual
  useEffect(()=>{
    const c=new AbortController()
    void api<Report[]>('experiments/list',{run:run.id,key:slab},c.signal)
      .then(list=>{if(!c.signal.aborted)setReports(list)})
      .catch(()=>{if(!c.signal.aborted)setError('无法读取实验记录，请确认已重启服务。')})
    return ()=>c.abort()
  },[run.id,slab,revision])
  useEffect(()=>()=>controller.current?.abort(),[])
  async function start(){
    if(!consent||disabled||locked||controller.current||!model)return
    const c=controller.current=new AbortController()
    setConsent(false);setActive(true);setLog(['等待首段脚本…']);setError('')
    try{
      await stream({run:run.id,key:slab,hash:run.draftHash,allowLocalMetrics:true},c.signal,async e=>{
        if(e.step)setLog(prev=>[...prev.filter(x=>!x.startsWith('等待')),e.step!])
        const r=e.result
        if(r)setLog(prev=>[...prev,r.status==='analysis'?'已提取统计':(r.status==='ready'?'可审查':'未通过')+
          (r.p95==null?'':' · P95 '+(r.p95*1000).toFixed(1)+' mm')+(r.coverage==null?'':' · 覆盖率 '+(r.coverage*100).toFixed(1)+'%')])
      },'experiments/start')
    }catch(e){setError(c.signal.aborted?'已停止实验，原稿保留。':(e as Error).message)}
    finally{controller.current=undefined;setActive(false);setRevision(n=>n+1)}
  }
  return <details className="ls-lab">
    <summary><FlaskConical size={14}/> {slab} · 楼板脚本实验 {reports.length>0&&' · '+reports.length+' 份记录'}</summary>
    <div className="ls-stack">
      {reports.map(r=><a className="ls-btn" key={r.id} href={'/api/experiments/'+r.id+'/review.html'} target="_blank" rel="noreferrer">
        <ExternalLink size={14}/> {r.selected?'审查候选 '+r.selected:'查看实验'} · {dateTime(r.time)}{r.reference?' · 本稿作参照':''}
      </a>)}
      {locked?<small>当前稿件已锁定或已有修订，可查看关联实验。</small>:<>
        <small>让 {model||'Codex'} 编写脚本，分析局部点云、生成多版外轮廓并复测。结果另存为独立副本。切换选择或关闭面板会中止。</small>
        {!active&&<label><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/> 本次允许发送局部轮廓、尺寸、点云分布统计和复测指标</label>}
        {active?<button className="ls-btn" onClick={()=>controller.current?.abort()}>停止实验</button>:
          <button className="ls-btn" disabled={!model||!consent||disabled} onClick={start}>开始独立试算</button>}
      </>}
      {log.map((v,i)=><small key={i}>{v}</small>)}
      {error&&<small className="ls-warning">{error}</small>}
    </div>
  </details>
}
