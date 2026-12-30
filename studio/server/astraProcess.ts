import { randomUUID } from 'node:crypto'
import catalogue from '../../engine/src/Platform/Lapin.Protocol/catalogue.json' with {type:'json'}
import { displayText,observeFiles } from './astraEvidence.ts'
import { record } from './policy.ts'
import { batchDetail,classifyAstraFailure } from './astraFailure.ts'
import type { CloudUsage, AstraStep, AstraMessage, AstraFocus, AstraTarget } from '../../ui/src/modules/scan/production/types.ts'

export type ProcessFrame={cloudView:import('../../ui/src/modules/scan/production/types.ts').CloudViewRequest}|{step:AstraStep}|{traceId:string;ready:boolean}
export type ProcessSink=(frame:ProcessFrame)=>void
type WithoutIndex<T>=T extends unknown?Omit<T,'index'|'at'>:never
type Entry=WithoutIndex<AstraStep>
export const toolLabels:Record<string,string>={
  lapin_cloud_view:'点云视口操作',lapin_files:'查看工程目录',lapin_nodes:'读取模型构件',lapin_catalogue:'查找建模命令',
  lapin_query:'查询模型',lapin_execute:'执行模型编辑'
}

// Some edits (e.g. element.rename) return no object. Only consider a single
// input target when the native command actually declares that argument.
const targeted=new Set(catalogue.commands.filter(c=>c.args?.some(a=>a.name==='id')).map(c=>c.name))
function editTarget(command:unknown,args:unknown,result:unknown){
  const returned=record(result)?result.id:result
  if(typeof returned==='string')return returned
  if(typeof command!=='string'||!targeted.has(command)||typeof args!=='string')return
  try{
    const input:unknown=JSON.parse(args)
    if(record(input)&&input.ids===undefined)return input.id
  }catch{/* No usable target. */}
}

// Keep the actual instruction readable when Windows prepends its shell path.
function commandText(command:string){
  const body=command.replace(/^\s*["']?(?:[a-z]:[\\/][^"\r\n]*[\\/])?(?:powershell|pwsh|cmd)(?:\.exe)?["']?\s+(?:(?:-noninteractive|-noprofile|-nologo)\s+)*(?:-command|-c|\/c)\s+/i,'')
  return displayText(body,1600)
}

// One ordered list for the stream and the saved conversation. Update in place
// by slot so overlapping tools never move text to the end of the conversation.
export function capture(root:string,draft:string|undefined,emit:ProcessSink){
  const id=randomUUID(),start=Date.now(),steps:AstraStep[]=[]
  const slots=new Map<string,number>()
  const pending=new Set<number>()
  let timer:NodeJS.Timeout|undefined,closed=false,overflow=false,detailBytes=0
  const flush=()=>{
    clearTimeout(timer)
    timer=undefined
    for(const index of pending)emit({step:steps[index]})
    pending.clear()
  }
  function put(value:Entry,key?:string){
    if(closed)return
    const known=key===undefined?undefined:slots.get(key)
    if(known===undefined&&steps.length>=1500&&value.kind!=='message'&&value.kind!=='instruction'){
      if(overflow)return
      overflow=true
      value={kind:'notice',text:'过程记录过长，后续仅保留对话文字。'}
    }
    const index=known??steps.length
    if(key!==undefined)slots.set(key,index)
    steps[index]={...value,index,at:steps[index]?.at??Date.now()}
    pending.add(index)
    timer??=setTimeout(flush,70)
    return index
  }
  const files=observeFiles(root,file=>put({kind:'file',file}))
  const poll=setInterval(files.scan,3500)
  const buffers=new Map<string,string>()
  function event(method:string,p:any){
    const item=p.item,key=String(p.itemId??item?.id??'')
    if(!key)return
    if(method==='item/commandExecution/outputDelta'){
      if(typeof p.delta!=='string'||buffers.size>100&&!buffers.has(key))return
      const output=buffers.get(key)??''
      if(output.length>=4096)return
      const next=(output+p.delta).slice(0,4096)
      buffers.set(key,next)
      const row=steps[slots.get(key)??-1]
      // Only show complete lines. A split token must never leak in a partial line.
      const end=next.lastIndexOf('\n')
      if(row?.kind==='command'&&end>=0&&detailBytes<250000)
        put({...row,output:displayText(next.slice(0,end))},key)
      return
    }
    if(method!=='item/started'&&method!=='item/completed')return
    const done=method==='item/completed'
    if(item.type==='imageView'&&done&&typeof item.path==='string'){
      files.scan()
      files.viewed(item.path)
    }
    if(item.type==='fileChange'&&done)files.scan()
    if(item.type!=='commandExecution')return
    const old=steps[slots.get(key)??-1]
    const exit=typeof item.exitCode==='number'?item.exitCode:undefined
    const failed=item.status==='failed'||item.status==='declined'||exit!==undefined&&exit!==0
    const command=typeof item.command==='string'?commandText(item.command):old?.kind==='command'?old.command:'命令'
    const output=detailBytes>=250000?'已省略后续命令输出':displayText(item.aggregatedOutput||buffers.get(key)||'')
    if(done){detailBytes+=output.length+command.length;buffers.delete(key)}
    put({kind:'command',command,output,exit,duration:item.durationMs??undefined,status:done?(failed?'failed':'done'):'running'},key)
    if(done)files.scan()
  }
  let serial=0
  function tool(name:string,a:unknown){
    const key='tool-'+serial++
    const edit=name==='lapin_execute'
    const args=record(a)?a:{}
    const method=edit?args.command:args.name
    const label=typeof method==='string'?displayText(method,120):toolLabels[name]??'Lapin'
    const update=(status:'running'|'done'|'failed',result?:unknown)=>{
      const target=edit&&status==='done'?editTarget(method,args.args,result):undefined
      const detail=edit&&status==='failed'?batchDetail(result):undefined
      put({kind:'tool',edit,label,status,...(status==='failed'?{failureKind:classifyAstraFailure(result)}:{}),
        ...(detail?{batchFailure:detail}:{}),
        target:typeof target==='string'&&/^[\w$-]{1,96}$/.test(target)?target:undefined},key)
    }
    update('running')
    return update
  }
  function finish(status:NonNullable<AstraMessage['trace']>['status']){
    clearInterval(poll)
    files.scan()
    for(const row of steps)if((row.kind==='tool'||row.kind==='command')&&row.status==='running'){
      steps[row.index]={...row,status:'interrupted'}
      pending.add(row.index)
    }
    closed=true
    flush()
    return {id,start,draft,steps,status}
  }
  emit({traceId:id,ready:false})
  return {id,steps,tool,event,finish,
    notice:(text:string)=>put({kind:'notice',text}),
    message:(key:string,text:string)=>put({kind:'message',text},'text-'+key),
    instruction:(text:string,focus:Pick<AstraFocus,'view'|'viewId'|'places'>,targets:AstraTarget[])=>put({kind:'instruction',text,view:focus.view,viewId:focus.viewId,places:focus.places,targets}),
    cloud:(usage:CloudUsage)=>put({kind:'cloud',usage}),
    ready:()=>emit({traceId:id,ready:true})}
}
