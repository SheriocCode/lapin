import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { astraSettings, publicModel } from './astraSettings.ts'
import { CodexClient, environment, findCodex } from './codexClient.ts'
import childProcess from 'node:child_process'
import { localEngine } from './directWorkspace.ts'
import { Problem, record } from './policy.ts'

type Connection = {
  checkedAt: number
  cli: 'found' | 'missing' | 'invalid'
  source: 'auto' | 'override'
  version?: string
  service: 'ready' | 'failed' | 'timeout' | 'unknown'
  auth: 'signed-in' | 'signed-out' | 'unknown'
  method?: 'chatgpt' | 'apiKey' | 'other'
  maskedAccount?: string
  model: string
  modelSource: 'default' | 'override' | 'settings'
  effort: string
  engine: 'found' | 'missing' | 'unknown'
}

function maskEmail(email: unknown) {
  if (typeof email !== 'string' || email.length > 254 || !/^[A-Za-z0-9]/.test(email)) return
  const [local, domain, extra] = email.split('@')
  if (!domain || extra !== undefined || local.length > 64 ||
      !local.split('.').every(part => /^[A-Za-z0-9_+%-]+$/.test(part))) return
  const labels = domain.split('.')
  if (labels.length < 2 || !labels.every(label => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label)) ||
      !/^[A-Za-z]{2,63}$/.test(labels[labels.length - 1])) return
  return email[0] + '***'
}

function readAccount(result: unknown, status: Connection) {
  if (!record(result)) return
  const account = result.account
  if (account === null && result.requiresOpenaiAuth === true) status.auth = 'signed-out'
  if (!record(account)) return
  if (account.type === 'chatgpt' || account.type === 'apiKey') {
    status.auth = 'signed-in'
    status.method = account.type
    const masked = account.type === 'chatgpt' && maskEmail(account.email)
    if (masked) status.maskedAccount = masked
  }
}

async function inspect(timeoutMs: number, config:ReturnType<typeof astraSettings>) {
  const override = !!config.binary
  const status: Connection = {
    checkedAt: 0, source: override ? 'override' : 'auto', cli: override ? 'invalid' : 'missing',
    service: 'unknown', auth: 'unknown', engine: 'unknown', effort: config.effort,
    modelSource: config.source,
    // Custom model identifiers can contain secrets even after a familiar prefix.
    model: publicModel(config.model),
  }
  try { status.engine = localEngine() ? 'found' : 'missing' }
  catch { /* Discovery failure does not imply the engine is missing. */ }

  let cwd: string | undefined
  try {
    const path = findCodex(config.binary)
    if (!path) return status
    status.cli = 'found'
    cwd = await mkdtemp(join(tmpdir(), 'lapin-connection-'))
    const reply = await CodexClient.inspect(path, cwd, timeoutMs)
    if (!reply) {
      status.service = 'failed'
      return status
    }
    status.service = 'ready'
    // Never forward the entire user agent, account, or error message.
    const version = /^(?:lapin_studio|codex_cli_rs|codex-cli)\/(\d{1,4}\.\d{1,4}\.\d{1,4})(?=\s|$)/.exec(reply.userAgent)
    if (version) status.version = version[1]
    readAccount(reply.account, status)
  } catch (error) {
    if (status.cli === 'found')
      status.service = error instanceof Problem && error.status === 504 ? 'timeout' : 'failed'
  } finally {
    if (cwd) await rm(cwd, { recursive: true, force: true, maxRetries: 4 }).catch(() => {})
    status.checkedAt = Date.now()
  }
  return status
}

export function createConnectionCheck(timeoutMs = 5000) {
  let cached: Connection | undefined
  let pending: Promise<Connection> | undefined
  let key=''
  return (refresh: boolean) => {
    const config=astraSettings()
    const next=JSON.stringify(config)
    if(next!==key){cached=undefined;pending=undefined;key=next}
    if (pending) return pending
    if (!refresh && cached && Date.now() - cached.checkedAt < 15000) return Promise.resolve(cached)
    const request = inspect(timeoutMs,config).then(result => {
      if(pending===request)cached=result
      return result
    }).finally(() => { if(pending===request)pending = undefined })
    pending=request
    return pending
  }
}

// Called only by the explicit native login action. The CLI owns browser auth,
// tokens and callbacks. No terminal output or project context reaches the UI.
export async function desktopLogin(timeout=180000){
  const path=findCodex()
  if(!path)throw new Problem('找不到 Codex CLI。',503)
  const cwd=await mkdtemp(join(tmpdir(),'lapin-login-'))
  try{
    await new Promise<void>((resolve,reject)=>{
      const failed=()=>reject(new Problem('未完成 Codex 登录。',503))
      const child=childProcess.spawn(path,['login'],{cwd,env:environment(),windowsHide:true,stdio:'ignore',timeout})
      child.once('error',failed)
      child.once('close',code=>code===0?resolve():failed())
    })
  }finally{await rm(cwd,{recursive:true,force:true,maxRetries:4}).catch(()=>{})}
}
