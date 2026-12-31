import { useId, useRef, useState } from 'react'
import { RefreshCw, Settings, X } from 'lucide-react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { AstraPreferences } from './AstraPreferences'
import './astraConnection.css'

export interface AstraConnectionInfo {
  checkedAt: number
  cli: 'found' | 'missing' | 'invalid'
  source: 'auto' | 'override'
  version?: string
  service: 'ready' | 'failed' | 'timeout' | 'unknown'
  auth: 'signed-in' | 'signed-out' | 'unknown'
  method?: 'chatgpt' | 'apiKey' | 'other'
  maskedAccount?: string
  model: string
  effort: string
  engine: 'found' | 'missing' | 'unknown'
}

export interface AstraConnectionProps {
  info?: AstraConnectionInfo | null
  checking?: boolean
  failed?: boolean
  busy?: boolean
  modelSource?: 'default' | 'override' | 'settings' | 'unknown'
  home?:boolean
  mode?: 'text' | 'analysis' | 'edit' | 'rebuild' | 'unknown'
  lastTask?: { result: 'success' | 'failed' | 'stopped', at: number, reason?: string } | null
  lastSuccessAt?: number | null
  onRefresh: () => void
}

const unknown = '未确认'
const efforts = new Map(Object.entries({
  minimal:'最低', low:'低', medium:'中', high:'高', xhigh:'极高', none:'关闭',
}))

const permissions = [
  { mode:'text', label:'纯文字对话', scope:'仅讨论对话文字，不能查看工程或编辑模型。' },
  { mode:'analysis', label:'工程分析', scope:'可读取工程资料，在共享工作区运行脚本、读写文件，不编辑工作模型。' },
  { mode:'edit', label:'模型编辑', scope:'可分析工程，读取视图、选择和未保存内容，按委托修改当前工作模型。' },
  { mode:'rebuild', label:'重建模型', scope:'可分析工程和引用的点云，创建或打开工作模型并编辑。' },
] as const

function time(at?: number | null) {
  if (!at || at < 0 || !Number.isFinite(new Date(at).getTime())) return unknown
  return new Date(at).toLocaleString('zh-CN', { hour12:false })
}

function account(info?: AstraConnectionInfo | null) {
  if (info?.auth !== 'signed-in') return unknown
  const value = info.maskedAccount ?? ''
  // Only accept an already masked label. Never fall back to raw identity.
  return /^[a-zA-Z0-9]\*{3}$/.test(value) ? value : unknown
}

function diagnostic(info: AstraConnectionProps['info'], checking?: boolean, failed?: boolean) {
  if (checking) return ['正在检查本机', '请等待本机检查完成。']
  if (failed) return ['本机检查失败', '请确认 Lapin 本机服务正在运行，然后重新检查。']
  if (!info) return ['本机状态未确认', '重新检查以查看本机 Codex 状态。']
  if (info.cli === 'missing') return ['未找到 Codex CLI', '请确认本机已安装 Codex CLI，并检查启动配置。']
  if (info.cli === 'invalid') return ['CLI 验证失败', '请核对指定的程序和版本。']
  if (info.service === 'timeout') return ['本机服务超时', '请稍后重新检查，若仍超时请核对 CLI 版本。']
  if (info.service === 'failed') return ['本机服务启动失败', '请确认 CLI 支持 app-server 并允许本机启动。']
  if (info.service !== 'ready' || info.cli !== 'found') return ['本机服务未确认', '请核对本机 CLI 后重新检查。']
  if (info.auth === 'signed-out') return ['Codex 未登录', '在桌面版 Astra 设置中登录 Codex，完成后重新检查。']
  if (info.auth !== 'signed-in') return ['登录状态未确认', '请在 Codex CLI 中核对登录状态。']
  if (info.engine === 'missing') return ['未找到建模引擎', '请检查 Lapin 引擎安装。建模任务可能受影响。']
  return ['本机 Codex 已登录', '如任务失败，请核对账号额度、模型权限和网络。']
}

export function HomeAstra(){
  const [state,set]=useState<AstraConnectionPropsState>({})
  async function check(){
    if(state.checking)return
    set({checking:true})
    try{
      const info=await invoke<NonNullable<AstraConnectionPropsState['info']>>('studio_astra_connect',{login:false})
      set({info})
    }catch{set({failed:true})}
  }
  return <AstraConnection home {...state} modelSource={state.info?.modelSource} onRefresh={()=>void check()}/>
}
type AstraConnectionPropsState={info?:AstraConnectionInfo & Pick<AstraConnectionProps,'modelSource'>; checking?:boolean;failed?:boolean}

export function AstraConnection(props: AstraConnectionProps) {
  const { checking, failed, busy, lastTask, lastSuccessAt, modelSource, mode, onRefresh } = props
  const current = permissions.find(item=>item.mode === mode)
  const info = checking || failed ? null : props.info
  const [status, advice] = diagnostic(info, checking, failed)
  const model = info && ['gpt-6.3-astra','gpt-5','gpt-5.4','gpt-5.4-mini','gpt-5.5'].includes(info.model) ? info.model : unknown
  const effort = efforts.get(info?.effort ?? '') ?? unknown
  const version = typeof info?.version === 'string' ? info.version.match(/^(?:codex-cli )?v?(\d{1,5}\.\d{1,5}\.\d{1,5})$/)?.[1] : undefined
  const cli = info?.cli === 'found' ? info : null
  const login = cli?.service === 'ready' ? cli : null
  const method = login?.method && ({chatgpt:'ChatGPT',apiKey:'API 密钥',other:'其他'})[login.method]
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const [settings, setSettings] = useState(false)
  const [pending,setPending]=useState(false)
  const native=typeof window!=='undefined'&&isTauri()
  const titleId = useId()
  function open(full: boolean) {
    setSettings(full)
    if(props.home)onRefresh()
    dialog.current?.showModal()
    heading.current?.focus()
  }

  return <div className={props.home?'astra-connection lp-astra-home':'astra-connection'}>
    {props.home?<button className="btn" type="button" aria-haspopup="dialog" onClick={()=>open(true)}>
      <Settings size={14}/>Astra 设置</button>:<>
    <button type="button" aria-haspopup="dialog" onClick={()=>open(false)}>
        <strong aria-live="polite">{busy && '任务中 · '}{status}</strong>
      <span>{model} · 推理 {effort}</span>
    </button>
    <button type="button" aria-label="Astra 设置" aria-haspopup="dialog" onClick={()=>open(true)}>
      <Settings size={16} aria-hidden/>
    </button>
    </>}
    <dialog ref={dialog} aria-labelledby={titleId} onClose={()=>setSettings(false)} onKeyDown={event=>event.stopPropagation()}>
      <header>
        <h2 id={titleId} ref={heading} tabIndex={-1}>{settings ? 'Astra 设置' : '连接详情'}</h2>
        <button type="button" aria-label="关闭" onClick={()=>dialog.current?.close()}><X size={16} aria-hidden/></button>
      </header>
        <div className="astra-connection-body" key={String(settings)} tabIndex={0} role="region" aria-labelledby={titleId}>
        {settings && <h3>连接与账号</h3>}
        <strong role="status">{status}</strong>
        {settings&&native&&<AstraPreferences info={info} disabled={!!(busy||checking||pending)} refresh={()=>{
          if(props.home)window.dispatchEvent(new Event('studio-astra-changed'))
          onRefresh()
        }} onPending={setPending}/>}
        {settings&&native&&<h3>本机检查结果</h3>}
        <dl>
          <dt>Codex CLI</dt><dd>{info ? ({found:'已找到',invalid:'验证失败',missing:'未找到'})[info.cli] : unknown}
            {info && (info.source === 'override' ? ' · 手动指定' : info.source === 'auto' ? ' · 自动查找' : ' · 未确认')}</dd>
          <dt>版本</dt><dd>{cli && version ? version : unknown}</dd>
          <dt>app-server · stdio</dt><dd>{cli ? ({ready:'检查通过',failed:'失败',timeout:'超时',unknown})[cli.service] : unknown}</dd>
          <dt>登录</dt><dd>{login?.auth === 'signed-in' ? '已登录 · '+(method ?? unknown) : login?.auth === 'signed-out' ? '未登录' : unknown}</dd>
          <dt>账号</dt><dd>{account(login)}</dd>
          <dt>建模引擎</dt><dd>{info ? ({found:'已找到',missing:'未找到',unknown})[info.engine] : unknown}</dd>
          <dt>最近检查</dt><dd>{time(info?.checkedAt)}</dd>
          {!props.home&&<><dt>本会话上次任务</dt><dd>{lastTask ? ({success:'成功',failed:'失败',stopped:'已停止'})[lastTask.result]+' · '+time(lastTask.at) : unknown}</dd></>}
          {lastTask?.result==='failed'&&lastTask.reason&&<><dt>失败原因</dt><dd>{lastTask.reason}</dd></>}
          {!props.home&&<><dt>本会话最近成功</dt><dd>{time(lastSuccessAt ?? (lastTask?.result === 'success' ? lastTask.at : undefined))}</dd></>}
          {!settings && <><dt>当前协作模式</dt><dd>{current?.label ?? unknown}</dd></>}
        </dl>
        {busy && <p>任务进行中，结束后可重新检查。</p>}
        <p>每轮任务单独启动并关闭本机服务。检查仅在本机进行，不发送工程资料，无法确认远端可用性。</p>
        {settings && <>
          <h3>当前模型与推理</h3>
          <dl>
            <dt>模型</dt><dd>{model}</dd>
            <dt>模型来源</dt><dd>{modelSource === 'override' ? '启动配置指定' : modelSource === 'default' ? 'Lapin 默认' : modelSource==='settings'?'本机设置':unknown}</dd>
            <dt>推理强度</dt><dd>{effort}</dd>
          </dl>
          <h3>{props.home?'工程权限':'工程权限 · 当前模式'+(current ? '为'+current.label : unknown)}</h3>
          <dl className="astra-connection-modes">
            {permissions.map(item=><div key={item.mode} aria-current={item === current || undefined}>
              <dt>{item.label}</dt><dd>{item.scope}</dd>
            </div>)}
          </dl>
          <p>发送任务会使用账号额度。近期对话、引用和按需读取的工程内容可能发给 Codex。工作区文件会保留。由你保存模型和提交版本。</p>
          <h3>诊断建议</h3>
        </>}
        <p>{advice}</p>
      </div>
      <footer>
        <button type="button" disabled={checking || busy || pending} onClick={onRefresh}>
          <RefreshCw size={14} aria-hidden/>{checking ? '检查中…' : '重新检查'}
        </button>
        {!settings && <button type="button" onClick={()=>open(true)}>Astra 设置</button>}
      </footer>
    </dialog>
  </div>
}
