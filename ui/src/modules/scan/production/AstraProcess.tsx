import { memo,useEffect,useRef,useState } from 'react'
import { ChevronRight,Clock3,Crosshair,FileText,FolderOpen,Images,Terminal,Box,Files } from 'lucide-react'
import { studioFetch } from '../../../engine/studio'
import { PlaceList } from './AstraPlaces'
import { Markdown } from '@lapin/assistant/Markdown'
import { useSession } from '@lapin/engine/session'
import { showChanges } from '../agentState'
import { locateInWorkingModel } from '../workCopy'
import { batchFailureText,type AstraStep,type Evidence } from './types'
import { api,clock,seconds } from './runtime'
import { Modal } from './common'
import './astraProcess.css'

export function safeMessage(text:string){
  return text.replace(/!?\[([^\]\n]{1,250})\]\([^)\n]*\)/g,'$1')
}

type RefProps={project:string;file:Evidence}
async function readFile({project:id,file}:RefProps,signal?:AbortSignal){
  const response=await studioFetch('/api/engineering/evidence',{method:'POST',signal,
    headers:{'X-Lapin-Studio':'1','Content-Type':'application/json'},
    body:JSON.stringify({id,name:file.name,stamp:file.stamp})})
  if(!response.ok)throw Error((await response.json()).error||'文件不可用。')
  return response
}

// A thumbnail is requested only when visible. Opening it revalidates the
// original reference, even if the file changed since the thumbnail was loaded.
function Picture(props:RefProps){
  const ref=useRef<HTMLSpanElement>(null)
  const [src,setSrc]=useState(''),[error,setError]=useState('')
  const {project,file}=props
  useEffect(()=>{
    const controller=new AbortController()
    const signal=controller.signal
    let url=''
    const observer=new IntersectionObserver(entries=>{
      if(!entries.some(e=>e.isIntersecting))return
      observer.disconnect()
      void readFile({project,file},signal).then(r=>r.blob()).then(async blob=>{
        const bitmap=await createImageBitmap(blob)
        try{
          if(signal.aborted)return
          const canvas=document.createElement('canvas')
          const ratio=Math.min(1,320/Math.max(bitmap.width,bitmap.height))
          canvas.width=Math.max(1,bitmap.width*ratio)
          canvas.height=Math.max(1,bitmap.height*ratio)
          canvas.getContext('2d')!.drawImage(bitmap,0,0,canvas.width,canvas.height)
          canvas.toBlob(data=>{if(data&&!signal.aborted)setSrc(url=URL.createObjectURL(data))})
        }finally{bitmap.close()}
      }).catch(e=>{if(!signal.aborted)setError(e.message)})
    },{rootMargin:'100px'})
    observer.observe(ref.current!)
    return ()=>{observer.disconnect();controller.abort();if(url)URL.revokeObjectURL(url)}
  },[project,file])
  return <span className="ap-thumb" ref={ref}>{src?<img src={src} alt={file.name}/>:error||'载入图片…'}</span>
}

function Attachment(props:RefProps){
  const {file,project}=props
  const [media,setMedia]=useState<{src?:string;text?:string}>()
  const [error,setError]=useState('')
  const request=useRef<AbortController|undefined>(undefined)
  useEffect(()=>()=>request.current?.abort(),[])
  useEffect(()=>()=>{if(media?.src)URL.revokeObjectURL(media.src)},[media])
  async function reveal(){
    setError('')
    try{await api('engineering/reveal',{id:project,name:file.name})}
    catch(e){setError((e as Error).message)}
  }
  async function open(){
    if(file.format==='file')return reveal()
    request.current?.abort()
    const controller=request.current=new AbortController()
    setError('')
    try{
      const r=await readFile(props,controller.signal)
      if(file.format==='image'){
        const blob=await r.blob()
        if(!controller.signal.aborted)setMedia({src:URL.createObjectURL(blob)})
      }else setMedia({text:await r.text()})
    }catch(e){if(!controller.signal.aborted)setError((e as Error).message)}
  }
  const name=file.name.replace(/^Workspace\//,'')
  const removed=file.action==='deleted'
  return <div className="ap-attachment">
    <button onClick={open} disabled={removed} title={file.name} aria-label={'查看 '+name}>
      {file.format==='image'&&!removed?<Picture {...props}/>:<FileText size={14}/>}
      <span className="ls-ell">{name}</span>
    </button>
    {!removed&&<button title="在文件夹中定位" aria-label={'定位 '+name} onClick={reveal}><FolderOpen size={14}/></button>}
    {error&&<small role="alert">{error}</small>}
    {media&&<Modal title={name} close={()=>setMedia(undefined)} wide>
      {media.src?<img className="ap-full" src={media.src} alt={name}/>:<pre className="ap-text">{media.text}</pre>}
    </Modal>}
  </div>
}

type Props={project:string;survey:string;draft?:string;steps:AstraStep[];rolledBack?:boolean}
function group(row:AstraStep){
  if(row.kind==='file')return row.file.action+(row.file.format==='image'?'Image':'File')
  if(row.kind==='tool'&&row.edit)return 'edit'
  if(row.kind==='command'||row.kind==='tool')return row.kind
  return String(row.index)
}

function Operations({items,project,survey,draft,rolledBack}:Omit<Props,'steps'>&{items:AstraStep[]}){
  const first=items[0]
  const [toggle,setExpanded]=useState<boolean>()
  const expanded=toggle??items.some(row=>row.kind==='tool'&&row.status==='failed'&&row.batchFailure)
  const image=first.kind==='file'&&first.file.format==='image'&&first.file.action!=='deleted'
  const edit=first.kind==='tool'&&first.edit
  const pending=items.some(row=>'status' in row&&row.status==='running')
  const errors=items.filter(row=>'status' in row&&['failed','interrupted'].includes(row.status)).length
  const Icon=image?Images:first.kind==='file'?Files:first.kind==='command'?Terminal:Box
  const count=items.length
  const label=first.kind==='file'?({created:'生成',modified:'更新',deleted:'移除',viewed:'已查看'}[first.file.action]+' '+count+(image?' 张图片':' 个文件')):
    first.kind==='command'?count+' 条命令':edit?count+' 次模型编辑':count+' 次工程查询'
  return <div className="ap-group">
    <button className="ap-summary" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
      <Icon size={14}/><span>{label}{pending?' · 进行中':''}{errors?' · '+errors+' 项未完成':''}{edit&&rolledBack?' · 未提交':''}</span>
      <ChevronRight size={13}/><time>{clock(first.at)}</time>
    </button>
    {(expanded||image)&&<div className={image?'ap-images':'ap-body'}>
      {(expanded?items:items.slice(0,2)).map(row=>{
        if(row.kind==='file')return <Attachment key={row.index+row.file.stamp} project={project} file={row.file}/>
        if(row.kind==='command')return <div key={row.index} className="ap-command">
          <header><time>{clock(row.at)}</time><span>{row.status==='running'?'运行中':row.status==='interrupted'?'已中断':
            row.exit!==undefined?'退出码 '+row.exit:row.status==='done'?'完成':'失败'}</span>
            {row.duration!==undefined&&<span>{seconds(row.duration)}</span>}</header>
          <pre>{row.command}</pre>{row.output&&<pre className="ap-output">{row.output}</pre>}
        </div>
        if(row.kind==='tool')return <Tool key={row.index} row={row} draft={draft} survey={survey}/>
        return null
      })}
      {image&&!expanded&&count>2&&<button className="ap-more" onClick={()=>setExpanded(true)}>另有 {count-2} 张</button>}
    </div>}
  </div>
}

function Tool({row,draft,survey}:{row:Extract<AstraStep,{kind:'tool'}>;draft?:string;survey:string}){
  const node=useSession(s=>row.target?s.nodes.get(row.target):undefined)
  return <div className="ap-tool">
    <span>{row.label}</span>
    {row.status!=='done'&&<small>{row.status==='running'?'执行中':'未完成'}</small>}
    {row.edit&&row.status==='failed'&&row.batchFailure&&<small>{batchFailureText(row.batchFailure,row.failureKind??'unknown')}</small>}
    {row.target&&<button disabled={!node||!draft} title={row.target} onClick={()=>locateInWorkingModel(survey,draft!,row.target!)}>
      <Crosshair size={13}/>{draft&&node?(node.name||node.type):'构件 '+row.target}</button>}
  </div>
}

export const AstraProcess=memo(function AstraProcess({steps,...props}:Props){
  const groups:AstraStep[][]=[]
  for(const step of steps){
    const last=groups.at(-1)
    if(last&&group(last[0])===group(step))last.push(step)
    else groups.push([step])
  }
  return <div className="ap-trace">{groups.map(items=>{
    const row=items[0]
    if(row.kind==='message')return <Markdown key={row.index} text={safeMessage(row.text)}/>
    if(row.kind==='instruction'){
      const names=row.targets?.filter(t=>!row.places?.some(p=>p.selection.includes(t.id))).map(t=>t.name||t.type||t.id)
      return <div key={row.index} className="astra-user">
        {!!names?.length&&<small className="ap-selection" title={names.join('、')}>
          <Crosshair size={13}/><span className="ls-ell">{names[0]}</span>{names.length>1&&'等 '+names.length+' 项'}
        </small>}
        <PlaceList items={row.places} active={!!props.draft}/>
        <span>{row.text}</span>
      </div>
    }
    if(row.kind==='cloud'){
      const {source,total,report}=row.usage
      const count=(n?:number|null)=>n==null?'未知':n.toLocaleString('zh-CN')+' 点'
      const methods={raw:'原始密度',crop:'局部裁剪',voxel:'体素抽样',stride:'间隔抽样',other:'其他处理',unknown:'方式未知'}
      return <details key={row.index} className="ap-cloud">
        <summary>{report?report.stage+' · '+methods[report.method]+' · 使用 '+count(report.usedPoints):'引用点云 · '+source.split('/').pop()}</summary>
        <div>登记原件　{source}</div>
        <div>原件总数　{count(total)}</div>
        {report?<><strong>Astra 报告</strong>
          <div>实际输入　{report.input}</div>
          <div>处理范围　{report.region}</div>
          <div>采样说明　{report.sampling}</div>
          <div>读取 {count(report.readPoints)} · 使用 {count(report.usedPoints)}</div>
        </>:<div>引用仅提供文件位置，读取情况以分析报告为准。</div>}
      </details>
    }
    if(row.kind==='notice')return <small key={row.index}>{row.text}</small>
    return <Operations key={row.index} {...props} items={items}/>
  })}</div>
})

export function TurnFooter({duration,edits,active}:{duration:number;edits:number;active:boolean}){
  return <div className="ap-footer">
    <Clock3 size={12}/>{seconds(duration)}
    {edits>0&&<span>{edits} 次编辑 · 整轮撤销</span>}
    {edits>0&&active&&<button onClick={showChanges}>查看当前更改</button>}
  </div>
}
