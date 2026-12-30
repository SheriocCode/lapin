import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { codexEffort, codexModel } from './codex.ts'
import { CodexClient, findCodex } from './codexClient.ts'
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
  model: string
  effort: string
  engine: 'found' | 'missing' | 'unknown'
}

function readAccount(result: unknown, status: Connection) {
  if (!record(result)) return
  const account = result.account
  if (account === null && result.requiresOpenaiAuth === true) status.auth = 'signed-out'
  if (!record(account)) return
  if (account.type === 'chatgpt' || account.type === 'apiKey') {
    status.auth = 'signed-in'
    status.method = account.type
  }
}

async function inspect(timeoutMs: number) {
  const override = !!process.env.STUDIO_CODEX_BIN
  const status: Connection = {
    checkedAt: 0, source: override ? 'override' : 'auto', cli: override ? 'invalid' : 'missing',
    service: 'unknown', auth: 'unknown', engine: 'unknown', effort: codexEffort,
    model: /^(?:gpt-|codex-|o[1-9])[a-z0-9.-]{0,48}$/.test(codexModel) ? codexModel : 'unknown',
  }
  try { status.engine = localEngine() ? 'found' : 'missing' }
  catch { /* Discovery failure does not imply the engine is missing. */ }

  let cwd: string | undefined
  try {
    const path = findCodex()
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
  return (refresh: boolean) => {
    if (pending) return pending
    if (!refresh && cached && Date.now() - cached.checkedAt < 15000) return Promise.resolve(cached)
    pending = inspect(timeoutMs).then(result => cached = result).finally(() => { pending = undefined })
    return pending
  }
}
