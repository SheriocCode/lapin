import childProcess, { type ChildProcessWithoutNullStreams } from 'node:child_process'
import { statSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'
import { Problem } from './policy.ts'
import { astraSettings } from './astraSettings.ts'

// Launch a native binary directly. In particular, don't pass project paths or prompts through cmd.exe.
export function findCodex(override=astraSettings().binary): string | undefined {
  const win = process.platform === 'win32'
  const name = win ? 'codex.exe' : 'codex'
  const paths = (process.env.PATH ?? '').split(delimiter).filter(p => isAbsolute(p))
  const candidates: string[] = []
  if (win) {
    const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64'
    const npm = process.env.APPDATA ? [join(process.env.APPDATA, 'npm'), ...paths] : paths
    for (const bin of new Set(npm)) {
      const pkg = join(bin, 'node_modules/@openai/codex/node_modules/@openai', 'codex-win32-' + process.arch,
        'vendor', arch + '-pc-windows-msvc')
      candidates.push(join(pkg, 'bin', name), join(pkg, 'codex', name))
    }
  }
  candidates.push(...paths.map(p => join(p, name)))
  return (override ? [override] : candidates).find(path =>
    isAbsolute(path) && (!win || /\.exe$/i.test(path)) && statSync(path, { throwIfNoEntry: false })?.isFile())
}

// A damaged local preference must not prevent an unrelated project from opening.
export const codexAvailable = () => {
  try { return !!findCodex() } catch { return false }
}

// Keep CLI login, platform, TLS and proxy settings. Never inherit Studio secrets, npm
// scripts, parent Codex session identifiers, or arbitrary Node preload options.
export function environment() {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env))
    if (/^(PATH|PATHEXT|HOME|USER|USERPROFILE|HOMEDRIVE|HOMEPATH|USERNAME|APPDATA|LOCALAPPDATA|PROGRAMDATA|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|LANG|LC_\w+|XDG_\w+|DBUS_SESSION_BUS_ADDRESS|CODEX_HOME|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|SSL_CERT_FILE|SSL_CERT_DIR|NODE_EXTRA_CA_CERTS)$/i.test(key))
      env[key] = value
  return env
}

const disabled = ['shell_tool', 'unified_exec', 'apps', 'plugins', 'hooks', 'multi_agent', 'multi_agent_v2',
  'browser_use', 'computer_use', 'code_mode', 'image_generation', 'view_image', 'memories', 'remote_plugin',
  'skill_mcp_dependency_install', 'tool_suggest', 'auth_elicitation']
const serverArgs = (project:boolean)=>['app-server', '--listen', 'stdio://', '-c', 'web_search="disabled"', '-c', 'project_doc_max_bytes=0',
  '-c', 'features.skip_host_skill_discovery=true', ...disabled.filter(key=>!project||!['shell_tool','unified_exec'].includes(key)).flatMap(key => ['-c', 'features.' + key + '=false'])]

type Pending = {
  method: string
  timer: NodeJS.Timeout
  resolve: (value: any) => void
  reject: (error: Error) => void
}

function rpcError(method: string, error: any) {
  // A server error can contain config values, credentials or request data.
  const message = String(error?.message ?? '')
  if (/unauth|not logged in|login required|401/i.test(message))
    return new Problem('请在终端运行 codex login 后重试。', 503)
  if (/429|rate limit/i.test(message)) return new Problem('Codex 请求频繁，请稍后重试。', 503)
  if (/thread.*not found|no rollout/i.test(message)) return new Problem('找不到原 Codex 会话，请新建会话。', 409)
  const code = Number.isInteger(error?.code) ? ' (' + error.code + ')' : ''
  return new Problem('Codex ' + method + ' 请求失败' + code + '，请检查 CLI 版本和登录状态。', 502)
}

export class CodexClient {
  private readonly cwd: string
  private readonly onEvent: (method: string, params: any) => void
  private readonly onTool: (params: any, attach?: (uri:string)=>void) => Promise<string>
  private readonly onExit: (error: Error) => void
  private child?: ChildProcessWithoutNullStreams
  private serial = 0
  private pending = new Map<number, Pending>()
  private mcp?: Record<string, { enabled: boolean }>
  private closed = false

  private readonly project:boolean
  constructor(cwd: string, onEvent: (method: string, params: any) => void,
    onTool: (params: any, attach?: (uri:string)=>void) => Promise<string>, onExit: (error: Error) => void,project=false) {
    this.project=project
    this.cwd = cwd
    this.onEvent = onEvent
    this.onTool = onTool
    this.onExit = onExit
  }

  private async initialize(path = findCodex(), probe = false): Promise<unknown> {
    if (this.child || this.closed) throw new Problem('不可重复启动 Codex 会话。', 409)
    if (!path) throw new Problem('找不到 Codex CLI，请安装或设置 STUDIO_CODEX_BIN。', 503)
    const args = serverArgs(this.project)
    if (probe) args.push('-c', 'analytics.enabled=false', '-c', 'check_for_update_on_startup=false')
    const child = this.child = childProcess.spawn(path, args, {
      cwd: this.cwd, env: environment(), windowsHide: true, stdio: 'pipe',
    })
    const failed = () => this.finish(new Problem('Codex 进程已断开，请检查本机安装和登录状态。', 503))
    child.once('error', failed)
    child.once('close', failed)
    child.stdin.on('error', failed)
    child.stdout.on('error', failed)
    child.stderr.on('error', failed)
    child.stderr.resume()
    createInterface({ input: child.stdout }).on('line', line => {
      if (this.closed) return
      try { this.receive(JSON.parse(line)) }
      catch { this.finish(new Problem('无法处理 Codex 会话消息。', 502)) }
    })
    try {
      const info = await this.request('initialize', {
        clientInfo: { name: 'lapin_studio', title: 'Lapin Studio', version: '0.1.0' },
        capabilities: { experimentalApi: true, requestAttestation: false },
      })
      this.send({ method: 'initialized', params: {} })
      return info
    } catch (error) {
      this.close()
      throw error
    }
  }

  // A separate client with no workspace, tools, config/read or thread lifecycle.
  static async inspect(path: string, cwd: string, timeoutMs: number) {
    const client = new CodexClient(cwd, () => {}, async () => { throw new Error() }, () => {})
    const timer = setTimeout(() => client.finish(new Problem('Codex 检查超时。', 504)), timeoutMs)
    try {
      const info = await client.initialize(path, true)
      if (!info || typeof info !== 'object' || !('userAgent' in info) ||
          typeof info.userAgent !== 'string' || !info.userAgent.trim()) return
      const account = await client.request<unknown>('account/read', { refreshToken: false })
        .catch(error => {
          // An RPC rejection cannot establish login state. A dropped or timed
          // out transport still invalidates the service check itself.
          if (client.closed) throw error
          return undefined
        })
      return { userAgent: info.userAgent, account }
    } finally {
      clearTimeout(timer)
      client.close()
      const child = client.child
      if (child?.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }
  }

  async start(binary?:string): Promise<void> {
    await this.initialize(findCodex(binary))
    try {
      // Codex merges tables, so an empty mcp_servers would still start the user's
      // global servers. Disable each configured server in this thread only.
      const { config } = await this.request('config/read', { cwd: this.cwd, includeLayers: false })
      this.mcp = Object.fromEntries(Object.keys(config.mcp_servers ?? {}).map(key => [key, { enabled: false }]))
    } catch (error) {
      this.close()
      throw error
    }
  }

  async request<T = any>(method: string, params: any): Promise<T> {
    if (!this.child || this.closed) throw new Problem('Codex 未连接。', 503)
    if (method === 'thread/start' || method === 'thread/resume') {
      if (!this.mcp) throw new Problem('Codex 尚未初始化。', 503)
      params = { ...params, cwd: this.cwd, sandbox: this.project?'workspace-write':'read-only', approvalPolicy: 'never',
        config: { mcp_servers: this.mcp, ...(this.project?{windows:{sandbox:'elevated'}}:{}) }, ...(!this.project&&method === 'thread/start' ? { environments: [] } : {}) }
    } else if (method === 'turn/start') {
      params = { ...params, ...(!this.project?{environments:[]}:{ }), approvalPolicy: 'never',
        sandboxPolicy: this.project?{type:'workspaceWrite',writableRoots:[this.cwd],networkAccess:false,
          excludeTmpdirEnvVar:true,excludeSlashTmp:true}:{ type: 'readOnly', networkAccess: false } }
    }
    const id = ++this.serial
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => this.finish(new Problem('Codex ' + method + ' 响应超时。', 504)), 45000)
      this.pending.set(id, { method, timer, resolve, reject })
      this.send({ id, method, params })
    })
  }

  private send(frame: unknown) {
    if (!this.closed) this.child?.stdin.write(JSON.stringify(frame) + '\n')
  }

  private receive(msg: any) {
    if (typeof msg.method === 'string') {
      if (msg.id == null) this.onEvent(msg.method, msg.params)
      else void this.respond(msg.id, msg.method, msg.params)
      return
    }
    const pending = this.pending.get(msg.id)
    if (!pending) return
    clearTimeout(pending.timer)
    this.pending.delete(msg.id)
    if (msg.error) pending.reject(rpcError(pending.method, msg.error))
    else pending.resolve(msg.result)
  }

  private async respond(id: string | number, method: string, params: any) {
    let result
    if (method === 'item/tool/call') {
      try {
        let imageUrl:string|undefined
        const text = await this.onTool(params, uri => { imageUrl=uri })
        result = { success:true, contentItems:[{type:'inputText',text}, ...(imageUrl?[{type:'inputImage',imageUrl}]:[])] }
      } catch (e) {
        const text = e instanceof Problem ? e.message : 'Lapin 工具调用失败，请核对参数。'
        result = { success: false, contentItems: [{ type: 'inputText', text }] }
      }
    } else if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval')
      result = { decision: 'decline' }
    else if (method === 'item/permissions/requestApproval') result = { permissions: {}, scope: 'turn' }
    else if (method === 'applyPatchApproval' || method === 'execCommandApproval') result = { decision: 'abort' }
    else if (method === 'mcpServer/elicitation/request') result = { action: 'decline', content: null, _meta: null }
    else return this.send({ id, error: { code: -32601, message: 'Unsupported request' } })
    this.send({ id, result })
  }

  private finish(failure?: Error) {
    if (this.closed) return
    this.closed = true
    for (const { timer, reject } of this.pending.values()) {
      clearTimeout(timer)
      reject(failure ?? new Problem('Codex 会话已关闭。', 409))
    }
    this.pending.clear()
    const child = this.child
    if (child && child.exitCode === null && child.signalCode === null) {
      child.stdin.end()
      const timer = setTimeout(() => child.kill('SIGKILL'), 2000).unref()
      child.once('close', () => clearTimeout(timer))
    }
    if (failure) this.onExit(failure)
  }

  close(): void { this.finish() }
}
