import { join, delimiter, isAbsolute } from 'node:path'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { home, root } from './native.ts'
import { Problem } from './policy.ts'

export const codeModel=process.env.STUDIO_OPENCODE_MODEL || 'deepseek/deepseek-flash'
export function findOpenCode() {
  const win=process.platform==='win32'
  const candidates=[
    process.env.STUDIO_OPENCODE_BIN,
    ...(win && process.env.APPDATA ? [join(process.env.APPDATA,'npm/node_modules/@opencode/cli/bin/opencode.exe'),
      join(process.env.APPDATA,'npm/node_modules/opencode-windows-x64/bin/opencode.exe')] : []),
    ...(process.env.PATH||'').split(delimiter).filter(s=>s && isAbsolute(s)).map(p=>join(p,win?'opencode.exe':'opencode')),
  ]
  return candidates.find((p):p is string => !!p && isAbsolute(p) && existsSync(p))
}

type Mode = 'plan'|'review'
export function permissionConfig(dir:string, type?:Mode) {
  const permissions=[
    {action:'*',resource:'*',effect:'deny'},
    {action:'lapin_brief',resource:'*',effect:'allow'},
    ...(type==='plan'?[]:[{action:'lapin_evidence',resource:'*',effect:'allow'}]),
    ...(type==='review'?[]:[{action:'lapin_submit_plan',resource:'*',effect:'allow'}]),
    ...(type==='plan'?[]:[{action:'lapin_submit_revision',resource:'*',effect:'allow'}]),
  ]
  const assignment=type==='review'
    ? '先用 lapin_brief 读取职责，再用 lapin_evidence 查询相关编号。每个角色都必须调用 lapin_submit_revision 提交中文答复，即便是只读、仅回答问题或没有修改建议。只读时只填 comment，changes 留空数组。普通文字回复无法交给审查人。'
    : '先用 lapin_brief 读取任务，再调用 lapin_submit_plan 提交工作流建议。'
  return {snapshots:false,share:'disabled',permissions,
    agents:{'lapin-studio':{mode:'primary',description:'BIM production coordinator',permissions,
      system:assignment+'只依据本次证据。若工具退回，请按提示更正。一次提交成功后只回复 OK。禁止读取文件、执行命令、访问网络或自行批准。'}},
    mcp:{servers:{lapin:{type:'local',command:[process.execPath,join(root,'studio/opencode-tools.mjs'),dir]}}},
  }
}

type Execution = { session?:string; failure?:string }
type Client = (dir:string, message:string, timeout:number) => Promise<Execution>

// Keep only diagnostic categories. Neither model prose nor any JSON it prints
// on stdout constitutes an action, including during recovery.
function reason(text:string) {
  if (/PermissionDenied|AccessDenied|EPERM|EACCES/i.test(text)) return '进程无权访问本机 OpenCode 目录'
  if (/\b40[13]\b|invalid api key|unauthorized/i.test(text)) return '模型授权未通过'
  if (/\b402\b|insufficient|balance/i.test(text)) return '模型余额不足'
  if (/\b429\b|rate.?limit/i.test(text)) return '模型请求过于频繁，请稍后重试'
  if (/invalid config|configuration|opencode.json/i.test(text)) return '请核对 OpenCode v2 配置'
  if (/timeout|timed out/i.test(text)) return '模型请求超时'
  if (/ECONN|ENOTFOUND|network|fetch failed/i.test(text)) return '模型连接失败'
}

const launch:Client = async (dir,message,timeout) => {
  const executable=findOpenCode()
  if (!executable) throw new Problem('找不到 OpenCode v2，请检查 STUDIO_OPENCODE_BIN。',503)
  const env={...process.env}
  for(const k of Object.keys(env)) if(k.startsWith('STUDIO_') || k.startsWith('LAPIN_')) delete env[k]
  const child=spawn(executable,['run','--standalone','--archived','--format','json','--agent','lapin-studio',
    '--model',codeModel,message],{cwd:dir,windowsHide:true,env,stdio:['ignore','pipe','pipe']})
  let session:string|undefined
  let failure:string|undefined
  const events=createInterface({input:child.stdout})
  events.on('line',line=>{
    try {
      const event=JSON.parse(line)
      const id=event.sessionID??event.sessionId
      if (typeof id==='string' && /^ses_[a-zA-Z0-9_-]+$/.test(id)) session=id
      if (event.type==='error') failure=reason(JSON.stringify(event.error??''))??'模型服务返回错误'
    } catch { /* Ignore UI output, never treat it as a proposal. */ }
  })
  child.stderr.on('data',block=>{failure??=reason(String(block))})
  const timer=setTimeout(()=>{failure='模型请求超时';child.kill('SIGKILL')},timeout)
  try {
    await new Promise<void>((ok,fail)=>{
      child.once('error',()=>fail(new Problem('无法启动 OpenCode，请核对本机安装。',503)))
      child.once('close',code=>{
        if (code!==0) failure??='本机进程异常退出'
        ok()
      })
    })
  } finally {clearTimeout(timer); events.close()}
  return {session,failure}
}

type Event = {name:string; ok:boolean; reason?:string}
function audit(dir:string):Event[] {
  const file=join(dir,'events.jsonl')
  if (!existsSync(file)) return []
  try {
    return readFileSync(file,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line))
  } catch { throw new Problem('OpenCode 工具记录不完整，请重试。',502) }
}

// One role, one frozen evidence scope, at most one recovery attempt within
// the original deadline. The retry gets its own MCP state and must re-read.
export async function consult(type:Mode, context:Record<string,unknown>, client:Client=launch) {
  const request=JSON.stringify({type,context})
  const until=Date.now()+150000
  const trace:string[]=[]
  for (let attempt=0; ;attempt++) {
    const dir=join(home,'consultations',randomUUID())
    mkdirSync(dir,{recursive:true,mode:0o700})
    writeFileSync(join(dir,'request.json'),request,{mode:0o600})
    writeFileSync(join(dir,'opencode.json'),JSON.stringify(permissionConfig(dir,type)))
    const message=type==='plan'?'Call lapin_brief first. Use lapin_submit_plan to submit the requested proposal.':
      (attempt?'上次已取证但缺少提交。请重新调用工具，务必完成最后一步。':'')+
      '依次调用 lapin_brief、lapin_evidence、lapin_submit_revision。'+
      (context.canPropose?'没有修改建议时用空数组。':'你只负责答复。用 {"comment":"中文答复","changes":[]} 提交，不能提出修改。')
    const {session,failure}=await client(dir,message,Math.max(1,until-Date.now()))
    const events=audit(dir)
    trace.push(...events.map(e=>e.name))
    const done=(name:string)=>events.some(e=>e.name===name&&e.ok)
    const target=type==='plan'?'submit_plan':'submit_revision'
    const file=join(dir,'proposal.json')
    if (existsSync(file)) {
      if (!done('brief') || !done(target) || (type==='review' && !done('evidence')))
        throw new Problem('提交缺少完整的工具核验记录，请重试。',502)
      try { return {...JSON.parse(readFileSync(file,'utf8')),trace,session} }
      catch { throw new Problem('本地提交记录不完整，请重试。',502) }
    }
    if (failure) throw new Problem('OpenCode · '+failure+'。',502)
    const rejected=events.findLast(e=>e.ok===false)
    if (rejected) throw new Problem('会话工具未通过校验。'+(rejected.reason||'请核对所选构件后重试。'),502)
    if (!done('brief')) throw new Problem('OpenCode 未读取任务，请检查本机工具连接。',502)
    if (type==='plan') throw new Problem('OpenCode 已读取任务，但未提交规划，请重试或改用本地规则。',502)
    if (!done('evidence')) throw new Problem('该角色未读取构件复测依据，请重新选择构件后重试。',502)
    if (attempt===0 && until-Date.now()>=15000 && !done(target)) continue
    throw new Problem((attempt?'已自动重试一次。':'')+'该角色已取证但未提交答复，请仅重试该角色。',502)
  }
}
