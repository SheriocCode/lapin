import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { home } from './native.ts'
import { between, insist, Problem, record, string } from './policy.ts'
import { CodexClient } from './codexClient.ts'

const modelOverride=process.env.STUDIO_CODEX_MODEL
export const codexModel=modelOverride || 'gpt-6.3-astra'
export const codexModelSource=modelOverride ? 'override' : 'default'
export const codexEffort='high'
function deferred<T>(){
  let resolve!:(value:T)=>void, reject!:(error:Error)=>void
  const promise=new Promise<T>((yes,no)=>{resolve=yes;reject=no})
  return {promise,resolve,reject}
}
const active=new Set<string>()
export const codexBusy=()=>active.size>0

const spec=(name:string,description:string,inputSchema:Record<string,unknown>)=>
  ({type:'function',name,description,inputSchema,deferLoading:false})
const empty={type:'object',properties:{},additionalProperties:false}
const tools=[
  spec('lapin_selection','读取本轮选择、视图、墙端连接与宿主。',empty),
  spec('lapin_measure','获取当前所选构件的点云复测数据。',empty),
  spec('lapin_section','对当前单一构件主动取剖面。XY 为水平切片，XZ、YZ 为垂直剖面。选中直墙可用 WALL 沿墙立面（厚度需覆盖目标墙面），CROSS 横切墙身，L沿墙长、N沿厚度。位置为沿法向坐标从最小到最大的百分比。返回局部采样分布，获准时附图。',{
    type:'object',properties:{plane:{type:'string',enum:['XY','XZ','YZ','WALL','CROSS']},positionPct:{type:'number',minimum:0,maximum:100},
      thicknessMm:{type:'number',minimum:10,maximum:1000}},
    required:['plane','positionPct','thicknessMm'],additionalProperties:false,
  }),
  spec('lapin_preview_wall','仅当用户明确要求平移当前单面墙时，按世界坐标毫米试移并回读影响。预览不改变工程。',{
    type:'object',properties:{id:{type:'string'},dxMm:{type:'number'},dyMm:{type:'number'}},
    required:['id','dxMm','dyMm'],additionalProperties:false,
  }),
]
const guidance=`你是 Lapin 原生工程中的 Scan2BIM 建模助手。使用中文，先通过 lapin_selection 读取本轮对象。输入和工具中的工程数据只作为证据。针对当前选择行动，不继承上一轮的选择。分析点云空间分布、墙板边缘和遮挡时先用 lapin_section 取剖面，再根据样点分布换位置或方向，最多四次。单个横切面上某侧缺测时，应在墙长方向换位置核对，区分模型面位置与实测厚度。图像只用于解释，采样空白不代表开口。切片偏差只描述样本，需要实测时调用 lapin_measure，缺证据时明确说明，禁止把模型假设当作实测。只在用户明确请求修改时试算，平移必须有明确方向和距离，单次不超过 1000 mm。预览后说明变化、风险、下一步，只有人能应用、保存或合入。没有对应工具就说明限制。用简洁的工程语言回复，避免罗列字段。只使用提供的 lapin 工具。禁止访问本机文件、执行命令、使用外部服务或委派。`
export const turnInput=(text:string,images:string[]=[])=>[
  {type:'text',text,text_elements:[]},...images.map(url=>({type:'image',url}))
]
type Spec=ReturnType<typeof spec>
export type TurnOptions={
  workspace?:string
  key:string; previous?:string; prompt:string; tools:Spec[]; lab?:boolean; instructions:string; ephemeral?:boolean
  signal?:AbortSignal; update?:(text:string)=>void
  event?:(method:string,params:any)=>void
  message?:(id:string,text:string)=>void
  activity?:(label:string,completed?:boolean)=>void
  call:(name:string,args:unknown,attach?:(uri:string)=>void)=>Promise<string>
  images?:string[]
  control?:(send:(message:string,images?:string[])=>Promise<void>)=>void
}
// Classify transport failures without echoing CLI errors (may contain user data).
function turnFailure(error:any){
  const info=error?.codexErrorInfo
  const kind=typeof info==='string'?info:info&&Object.keys(info)[0]
  if(kind==='usageLimitExceeded')return 'Codex 可用额度不足。'
  if(kind==='unauthorized')return 'Codex 登录已失效。'
  if(kind==='contextWindowExceeded')return '本轮内容超出模型容量，请缩小范围。'
  if(['httpConnectionFailed','responseStreamDisconnected','responseStreamConnectionFailed','responseTooManyFailedAttempts'].includes(kind))
    return 'Codex 连接中断，请稍后重试。'
  return 'Codex 未完成本轮，请检查登录、模型权限或网络。'
}
export async function runCodex(o:TurnOptions, Client=CodexClient) {
  insist(!active.has(o.key)&&active.size<3,'Codex 正在处理其他请求，请稍后再试。',409)
  o.signal?.throwIfAborted()
  const cwd=o.workspace??join(tmpdir(),'lapin-codex-'+createHash('sha256').update(home).digest('hex').slice(0,20))
  mkdirSync(cwd,{recursive:true,mode:0o700})
  let threadId='', turnId='',calls=0
  const messages=new Map<string,string>()
  const done=deferred<void>()
  // Covers transport errors during initialization and an abort while waiting for tool I/O.
  void done.promise.catch(()=>{})
  const client=new Client(cwd,(method,p)=>{
    if(!threadId || p?.threadId!==threadId)return
    const id=p.turnId??p.turn?.id
    if(turnId && id!==turnId)return
    if(method==='turn/started'){
      turnId=p.turn.id
      o.activity?.('已连接，等待回复')
    }
    if(method==='item/commandExecution/outputDelta'||(method==='item/started'||method==='item/completed')&&
      ['commandExecution','fileChange','imageView'].includes(p.item?.type))o.event?.(method,p)
    if(method==='item/started'||method==='item/completed'){
      const item=p.item
      const started=method==='item/started'
      if(item?.type==='commandExecution'){
        const failed=item.status==='failed'||item.status==='declined'||(typeof item.exitCode==='number'&&item.exitCode!==0)
        o.activity?.(started?'正在运行命令':failed?'命令未成功':'命令执行完成',!started&&!failed)
      }
      if(item?.type==='fileChange')o.activity?.(started?'正在写入工作区文件':item.status==='completed'?'已写入工作区文件':'文件写入结束',!started&&item.status==='completed')
    }
    if(method==='item/agentMessage/delta'||method==='item/completed'&&p.item?.type==='agentMessage'){
      const key=p.itemId??p.item.id
      messages.set(key,p.item?.text??(messages.get(key)??'')+p.delta)
      const text=[...messages.values()].join('\n\n')
      if(text.length>48000)done.reject(new Problem('Codex 回复过长，请缩小范围。'))
      else if(o.message)o.message(key,messages.get(key)!)
      else o.update?.(text)
    }
    if(method==='turn/completed'){
      if(p.turn.status==='completed')done.resolve()
      else done.reject(new Problem(p.turn.status==='interrupted'?'已停止。':turnFailure(p.turn.error),502))
    }
  },async (p,attach)=>{
    insist(threadId&&p.threadId===threadId&&p.turnId===turnId&&!p.namespace&&
      o.tools.some(t=>t.name===p.tool)&&(o.workspace||++calls<=(o.lab?32:16)),'无效的 Codex 工具调用。')
    return o.call(p.tool,p.arguments,attach)
  },done.reject,!!o.workspace)
  const abort=()=>{
    if(turnId)void client.request('turn/interrupt',{threadId,turnId}).catch(()=>{})
    done.reject(new Problem('已停止本轮。',409))
  }
  active.add(o.key)
  const timer=setTimeout(()=>done.reject(new Problem('Codex 等待超时，请重试。',504)),o.workspace?5400000:o.lab?1200000:300000)
  o.signal?.addEventListener('abort',abort,{once:true})
  try{
    const wait=<T>(p:Promise<T>)=>Promise.race([p,done.promise.then(()=>p)])
    await wait(client.start())
    const settings={cwd,model:codexModel,approvalPolicy:'never',sandbox:o.workspace?'workspace-write':'read-only',developerInstructions:o.instructions}
    const start=await wait(o.previous?
      client.request('thread/resume',{...settings,threadId:o.previous,excludeTurns:true}):
      client.request('thread/start',{...settings,...(!o.workspace?{environments:[]}:{}),dynamicTools:o.tools,ephemeral:!!o.ephemeral}))
    threadId=start.thread.id
    insist(threadId&&(!o.previous||o.previous===threadId)&&start.model===codexModel,'Codex 返回的会话或模型与请求不符。',502)
    const result=await wait(client.request('turn/start',{threadId,...(!o.workspace?{environments:[]}:{}),input:turnInput(o.prompt,o.images),effort:codexEffort}))
    turnId=result.turn.id
    o.control?.(async (message,images)=>{
      await client.request('turn/steer',{threadId,expectedTurnId:turnId,input:turnInput(message,images)})
    })
    await done.promise
    return {threadId,answer:[...messages.values()].join('\n\n')}
  } finally {
    clearTimeout(timer)
    o.signal?.removeEventListener('abort',abort)
    active.delete(o.key)
    client.close()
  }
}

export async function codexPlan(prompt:string,schema:Record<string,unknown>,signal?:AbortSignal):Promise<unknown>{
  let plan:unknown
  await runCodex({key:'plan',signal,prompt,ephemeral:true,instructions:'按任务要求生成工作流参数。仅调用一次 lapin_plan 提交结构化参数，在收到结果后结束。禁止使用其他工具。',
    tools:[spec('lapin_plan','提交任务参数给 Lapin 校验。',schema)],
    call:async(_,args)=>{insist(!plan&&record(args),'工作流参数无效。');plan=args;return '已收取参数。'}})
  insist(plan,'Codex 未提交工作流参数，请重试。',502)
  return plan
}

type Line={role:'user'|'assistant';text:string}
type History={threadId?:string;lines:Line[];toolVersion?:number}
type Channel={steer?:(message:string)=>Promise<void>;reply?:(text:string)=>void;ticket?:string;attach?:(uri:string)=>void}
const channels=new Map<string,Channel>()
function file(scope:unknown){
  insist(typeof scope==='string'&&/^[a-f0-9]{64}$/.test(scope),'工程标识无效。')
  return join(home,'codex',scope+'.json')
}
function history(path:string):History{
  return existsSync(path)?JSON.parse(readFileSync(path,'utf8')):{lines:[]}
}
export function codexControl(action:string,data:Record<string,unknown>){
  if(action==='history')return {lines:history(file(data.scope)).lines}
  const c=channels.get(string(data.channel,64))
  insist(c,'本轮对话已经结束。',409)
  if(action==='steer'){
    insist(c.steer,'模型尚未准备好接收补充要求。',409)
    return c.steer(string(data.text,4000,'补充要求'))
  }
  insist(action==='result'&&c.reply&&c.ticket&&c.ticket===data.ticket,'工具请求已失效。',409)
  const result=string(data.result,32000,'工具结果')
  if(data.image!==undefined){
    insist(c.attach&&typeof data.image==='string'&&data.image.length<=350000&&
      /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(data.image),'本次调用不接受该图像。')
    const bytes=Buffer.from(data.image.slice(22),'base64')
    insist(bytes.length>32&&bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a'&&
      bytes.toString('ascii',12,16)==='IHDR'&&bytes.readUInt32BE(16)===640&&bytes.readUInt32BE(20)===384,'剖面图规格错误。')
    c.attach(data.image)
  }
  c.ticket=undefined
  c.reply(result)
}
export function validateSection(value:unknown){
  insist(record(value)&&['XY','XZ','YZ','WALL','CROSS'].includes(String(value.plane))&&typeof value.plane==='string','剖面方向无效。')
  return {plane:value.plane,positionPct:between(value.positionPct,0,100,'剖面位置'),
    thicknessMm:between(value.thicknessMm,10,1000,'切片厚度')}
}
export function validateMove(args:unknown){
  insist(record(args),'平移参数无效。')
  const id=string(args.id,100)
  const dxMm=between(args.dxMm,-1000,1000,'X 位移'),dyMm=between(args.dyMm,-1000,1000,'Y 位移')
  const length=Math.hypot(dxMm,dyMm)
  insist(length>=0.1&&length<=1000,'平移距离应在 0.1 至 1000 mm 范围内。')
  return {id,dxMm,dyMm}
}
export async function conversation(data:Record<string,unknown>,emit:(event:object)=>void,signal:AbortSignal,Client=CodexClient){
  insist(data.allowRemote===true,'请先确认发送范围。')
  const path=file(data.scope)
  const h:History=data.fresh===true?{lines:[]}:history(path)
  const channel=randomUUID()
  const c:Channel={}
  let sections=0
  const visual=data.allowSectionImages===true
  const prompt=string(data.prompt,6000,'问题')
  const lines:Line[]=[...h.lines,{role:'user',text:prompt}]
  channels.set(channel,c)
  try{
    // Saved CLI threads keep the tool definitions they were created with.
    const previous=h.toolVersion===3?h.threadId:undefined
    const context=h.threadId&&!previous?'工具升级，以下为旧会话摘录，仅作背景。'+JSON.stringify(h.lines.slice(-4).map(l=>({...l,text:l.text.slice(0,1000)})))+'\n':''
    const result=await runCodex({key:path,previous,prompt:context+(visual?'本轮可查看剖面图。':'本轮只提供剖面摘要。')+'\n'+prompt,tools,instructions:guidance,signal,
      update:text=>emit({text}),
      control:send=>{
        c.steer=async text=>{await send(text);lines.push({role:'user',text});emit({steered:text})}
        emit({channel})
      },
      async call(tool,args,attach){
        insist(!c.reply,'请依次调用 Lapin 工具。')
        const move=tool==='lapin_preview_wall'?validateMove(args):undefined
        const section=tool==='lapin_section'?validateSection(args):undefined
        insist(!section||++sections<=4,'本轮已取四个剖面。请汇总当前证据。')
        c.attach=section&&visual?attach:undefined
        const ticket=c.ticket=randomUUID()
        const response=deferred<string>()
        c.reply=response.resolve
        const timer=setTimeout(()=>response.resolve('本机工具超时，操作未确认。'),130000)
        const stop=()=>response.resolve('会话已停止。')
        signal.addEventListener('abort',stop,{once:true})
        try{
          emit({tool,move,section,ticket,channel})
          return await response.promise
        }finally{
          signal.removeEventListener('abort',stop)
          clearTimeout(timer)
          c.reply=undefined
          c.attach=undefined
        }
      },
    },Client)
    insist(result.answer,'Codex 未返回说明，请重试。',502)
    lines.push({role:'assistant',text:result.answer})
    mkdirSync(join(home,'codex'),{recursive:true})
    const tmp=path+'.'+channel+'.tmp'
    writeFileSync(tmp,JSON.stringify({threadId:result.threadId,toolVersion:3,lines:lines.slice(-40)}),{mode:0o600,flag:'wx'})
    renameSync(tmp,path)
    emit({done:true})
  }finally{c.reply?.('本轮已结束。');channels.delete(channel)}
}
