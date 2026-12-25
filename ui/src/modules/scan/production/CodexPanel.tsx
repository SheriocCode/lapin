import { useEffect, useRef, useState } from 'react'
import { ArrowUp, Layers, Bot, Check, Crosshair, LoaderCircle, Plus, Square, X } from 'lucide-react'
import { useUi } from '@lapin/app/store'
import { useSession } from '@lapin/engine/session'
import { Markdown } from '@lapin/assistant/Markdown'
import { applyWallMove, clearWallPreview } from '../codexWall'
import { currentWorkCopy } from '../workCopy'
import { useCodexDock } from '../agentState'
import { api } from './runtime'
import { compareWallScan, bindTools, labels, stream, type Context, type Line, type Trial } from './codexSession'
import { sectionReader } from './sectionSource'
import type { SectionEvidence, Slice } from './sectionEvidence'
import { SlabLab } from './SlabLab'
import { LocalSection, SectionCard } from './SectionCard'
import './codex.css'

const message=(e:unknown)=>e instanceof Error?e.message:'本次操作无法完成。'
async function digest(id:string){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(id))
  return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('')
}

export function CodexPanel(props:Context){
  const path=useSession(s=>s.doc?.path)
  const projectId=useSession(s=>s.doc?.path?undefined:[...s.nodes.values()].find(n=>n.type==='IfcProject')?.id)
  const [scratch]=useState(()=>crypto.randomUUID())
  const identity=props.page?'scan/'+(props.project?.id??scratch):'file/'+(path||projectId||scratch)
  return <Session key={identity} {...props} identity={identity}/>
}
function Session(ctx:Context & {identity:string}){
  const [scope,setScope]=useState('')
  const [lines,setLines]=useState<Line[]>([])
  const [text,setText]=useState('')
  const [answer,setAnswer]=useState('')
  const [steps,setSteps]=useState<string[]>([])
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [channel,setChannel]=useState('')
  const [fresh,setFresh]=useState(false)
  const [trial,setTrial]=useState<Trial>()
  const [slab,setSlab]=useState('')
  const [allowImages,setAllowImages]=useState(false)
  const [local,setLocal]=useState(false)
  const [images,setImages]=useState<SectionEvidence[]>([])
  const [applying,setApplying]=useState(false)
  const end=useRef<HTMLDivElement>(null)
  const composer=useRef<HTMLTextAreaElement>(null)
  const controller=useRef<AbortController>()
  const version=useSession(s=>s.version)
  const selected=useUi(s=>s.selected)
  const view=useUi(s=>s.view)
  const storey=useUi(s=>s.storeyId)
  const viewId=useUi(s=>s.view3dId)
  const node=useSession(s=>s.nodes.get(selected[0]))
  const native=!ctx.page
  const focus=native?selected.length===1?(node?.type??'构件')+' · '+selected[0]:selected.length?'已选 '+selected.length+' 项':'未选择构件':
    ctx.selected||ctx.project?.name||'未选择项目'
  const target=native?[view,viewId,storey,version,...selected].join('/'):
    [ctx.page,ctx.run?.id,ctx.run?.draftHash,ctx.run?.samples,ctx.project?.scan?.samples,ctx.selected,ctx.comparing,...ctx.box].join('/')
  useEffect(()=>{
    let alive=true
    void digest(ctx.identity).then(async id=>{
      if(!alive)return
      const result=await api<{lines:Line[]}>('codex/history',{scope:id})
      if(alive){setScope(id);setLines(result.lines)}
    }).catch(e=>{if(alive)setError(message(e))})
    return ()=>{alive=false}
  },[ctx.identity])
  useEffect(()=>{
    setTrial(undefined);setSlab('');setImages([]);setAllowImages(false)
    return ()=>{controller.current?.abort();clearWallPreview()}
  },[target])
  useEffect(()=>{
    end.current?.scrollIntoView({block:'nearest'})
  },[lines,answer,steps,busy,trial,error,images])
  function clear(){
    setTrial(undefined);setSlab('');clearWallPreview()
  }
  function reset(){
    clear();setImages([]);setAllowImages(false);setLines([]);setFresh(true);setText('');setSteps([]);setError('');setAnswer('')
  }
  function discuss({plane,positionPct,thicknessMm}:Slice){
    const q='请用 lapin_section 核查 '+plane+' 剖面，位置 '+positionPct+'%，切片厚度 '+thicknessMm+' mm。'
    const next=[text.trim(),q].filter(Boolean).join('\n')
    if(next.length>6000){setError('指令过长，未添加剖面参数。');return}
    setText(next)
    composer.current?.focus()
  }
  async function send(){
    const prompt=text.trim()
    if(!prompt||!scope||!ctx.model||ctx.comparing||applying)return
    if(busy){
      if(channel){
        try{await api('codex/steer',{channel,text:prompt});setText('')}
        catch(e){setError(message(e))}
      }
      return
    }
    if(controller.current)return
    const abort=controller.current=new AbortController()
    const signal=abort.signal
    clear();setLocal(false);setImages([]);setBusy(true);setAnswer('');setText('');setSteps([]);setError('')
    setLines(prev=>[...prev,{role:'user',text:prompt}])
    const invoke=bindTools(ctx,move=>{if(!signal.aborted)setTrial(move)},key=>{if(!signal.aborted)setSlab(key)})
    const readSection=sectionReader(ctx,signal)
    let last=''
    try{
      await stream({prompt,scope,allowRemote:true,allowSectionImages:allowImages,fresh},signal,async e=>{
        if(signal.aborted)return
        if(e.channel)setChannel(e.channel)
        if(e.text){last=e.text;setAnswer(e.text)}
        if(e.steered)setLines(prev=>[...prev,{role:'user',text:e.steered!}])
        if(e.tool&&e.ticket){
          setSteps(prev=>[...prev,labels[e.tool!]||'核对工具请求'])
          let result:string,image:string|undefined
          try{
            if(e.tool==='lapin_section'&&e.section){
              const item=await readSection(e.section)
              if(allowImages&&item.image.length<=350000)image=item.image
              result=JSON.stringify({...item.summary,imageAttached:!!image})
              if(!signal.aborted)setImages(prev=>[...prev,{...item,sent:!!image}])
            }else{
              const value=await invoke(e.tool,e.move)
              result=typeof value==='string'?value:JSON.stringify(value)
            }
          }catch(ex){
            setError(message(ex))
            result='Lapin 未完成此操作。请向用户说明无法确认结果。'
          }
          if(!signal.aborted)await api('codex/result',{channel:e.channel,ticket:e.ticket,result,image})
        }
      })
      setLines(prev=>[...prev,{role:'assistant',text:last}]);setFresh(false)
    }catch(e){
      clear()
      setError(signal.aborted?'本轮已停止。':message(e))
      if(!signal.aborted)setText(current=>current||prompt)
    }finally{
      controller.current=undefined;setChannel('');setAnswer('');setBusy(false);setAllowImages(false)
    }
  }
  async function apply(){
    if(!trial||busy||applying)return
    setApplying(true);setError('')
    try{
      const result=await applyWallMove(trial.before,trial.dxMm,trial.dyMm)
      const summary=await compareWallScan(trial)
      setLines(prev=>[...prev,{role:'local',text:result+summary}])
    }catch(e){setError(message(e))}
    finally{setApplying(false);clear()}
  }
  // Keep the final answer below the evidence when streaming finishes.
  const last=lines.at(-1)
  const completed=!busy&&last?.role==='assistant'&&images.length>0?last:undefined
  const enabled=!!text.trim()&&!!scope&&!!ctx.model&&(!busy||!!channel)&&!ctx.comparing&&!applying
  return <section className="ls-panel ls-codex" aria-label="Codex 建模助手">
    <header className="ls-panelHead"><Bot size={16}/>Codex
      <small className="ls-ell">{ctx.model?ctx.model+' · High':'未检测到 CLI'}</small>
      <button className="ls-icon ls-push" title="新会话" aria-label="新会话" disabled={busy||applying} onClick={reset}><Plus size={16}/></button>
    </header>
    <div className="ls-scroll ls-codex-log">
      {ctx.page&&ctx.run&&ctx.selected&&!ctx.comparing&&ctx.run.elements.some(e=>e.key===ctx.selected&&e.kind==='slab')&&
        <SlabLab key={target} run={ctx.run} slab={ctx.selected} model={ctx.model} disabled={busy}/>}
      {local&&!ctx.comparing&&<LocalSection key={target} ctx={ctx} discuss={discuss}/>}
      {!local&&!lines.length&&<div className="ls-stack">
        <h3>{native?'从当前选择开始':ctx.run?'核查这份草稿':'规划点云建模'}</h3>
        <p className="ls-muted">{native?'在平面或三维视图中选择构件。可以先查墙端和门窗关系，再试移一面直墙。':ctx.run?'在视口选中构件，查看复测依据。楼板可在独立副本试算规整轮廓。':'在任务规划中输入建模范围和要求，由 Codex 生成可编辑的工作流。这里可以讨论当前范围。'}</p>
        {(native?['查看多向剖面，结合复测分析偏差','检查所选构件的点云偏差','列出这面墙的连接和门窗','沿世界 Y 轴正向试移 50 mm']:ctx.run?['对照多向剖面核查所选构件','核对所选构件的测量证据','试算规整选中楼板的板边，比较偏差']:['从不同高度查看点云剖面，分析建模前需要确认的条件']).map(q=>
          <button className="ls-btn" key={q} onClick={()=>setText(q)}>{q}</button>)}
      </div>}
      {lines.map((line,i)=>line===completed?null:<div key={i} className={'ls-codex-'+line.role}>
        {line.role==='assistant'?<Markdown text={line.text}/>:line.text}
      </div>)}
      {!!steps.length&&<div className="ls-subtle">{steps.join(' → ')}</div>}
      {busy&&<div role="status" className="ls-line ls-muted"><LoaderCircle size={14} className="ls-spin"/>{channel?'正在处理，可补充要求':'正在连接 Codex…'}</div>}
      {images.map((item,i)=><SectionCard item={item} key={i}/>)}
      {(answer||completed)&&<div className="ls-codex-assistant"><Markdown text={answer||completed?.text||''}/></div>}
      {error&&<div role="alert" className="ls-errorText">{error}</div>}
      {trial&&<div className="ls-codex-trial">
        <b title={trial.id}>平移所选墙体</b>
        <code>ΔX {trial.dxMm} mm · ΔY {trial.dyMm} mm</code>
        <p>{trial.note}</p>
        {trial.scan&&<small>已取得基线。应用后将自动复测并对照。</small>}
        <small>{view==='3d'?'青色为试移位置，琥珀色框标出影响范围。':''}应用到{currentWorkCopy()?'工作副本':'当前工程'}，可撤销，不自动保存。</small>
        <div className="ls-line">
          <button className="ls-btn primary" disabled={busy||applying} onClick={apply}><Check size={14}/>应用平移</button>
          <button className="ls-btn" disabled={busy||applying} onClick={clear}><X size={14}/>放弃</button>
        </div>
      </div>}
      {slab&&<button className="ls-btn primary" disabled={busy} onClick={()=>{ctx.controls.previewSlab?.(slab);useCodexDock.setState({open:false})}}>对照 {slab} 试算结果</button>}
      {ctx.page&&ctx.run?.draftHash&&ctx.selected&&!ctx.comparing&&<button className="ls-btn" disabled={busy} onClick={ctx.edit}>在工作副本中定位 {ctx.selected}</button>}
      <div ref={end}/>
    </div>
    <div className="ls-composeZone">
      <div className="ls-line ls-section-tools">
        <button className="ls-inline" disabled={busy||ctx.comparing} aria-pressed={local} onClick={()=>{setLocal(!local);end.current?.parentElement?.scrollTo(0,0)}}><Layers size={14}/>{local?'收起剖面':'本机剖面'}</button>
        <label className="ls-line ls-push"><input type="checkbox" disabled={busy||!ctx.model||ctx.comparing}
          checked={allowImages} onChange={e=>setAllowImages(e.target.checked)}/>本轮允许发送剖面图</label>
      </div>
      {!ctx.model?<p className="ls-warning">请安装 Codex CLI，运行 codex login 后重新启动服务。</p>:
       ctx.comparing?<p className="ls-warning">请先返回保留稿，再核查构件。</p>:
       <small>Codex 可读取指令、选择、几何和采样摘要。{allowImages?'可另取最多 4 张剖面图，随会话保留。':'原始文件留在本机，默认不发送新图。'}</small>}
      <div className="ls-composer">
        <div className="ls-line ls-subtle"><Crosshair size={13}/><span className="ls-ell" title={focus}>{focus}</span></div>
        <textarea ref={composer} rows={3} maxLength={busy?4000:6000} aria-label="给 Codex 的指令" value={text} onChange={e=>setText(e.target.value)}
          placeholder={busy?'补充要求…':'描述要检查或修改的内容…'}
          onKeyDown={e=>{if(!e.nativeEvent.isComposing&&e.key==='Enter'&&!e.shiftKey){e.preventDefault();if(enabled)void send()}}}/>
        <div className="ls-line"><small>Shift + Enter 换行</small><span className="ls-push"/>
          {busy&&<button className="ls-btn" onClick={()=>controller.current?.abort()}><Square size={11}/>停止</button>}
          <button className="ls-send" aria-label={busy?'补充要求':'发送给 Codex'} disabled={!enabled} onClick={send}><ArrowUp size={16}/></button>
        </div>
      </div>
    </div>
  </section>
}
