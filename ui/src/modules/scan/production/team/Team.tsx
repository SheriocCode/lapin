import { useMemo, useState } from 'react'
import type { CSSProperties, FormEvent } from 'react'
import {
  Bot, Box, Check, CheckCircle2, ChevronRight, ClipboardList, Cloud, FileBox, Funnel,
  GitMerge, HardDrive, Layers3, LoaderCircle, Pencil, Plus, RotateCcw, Ruler,
  Scan, ScanLine, Search, ShieldCheck, Trash2, Workflow,
} from 'lucide-react'
import type { Agent, Run, RunStatus, Step, StudioState, ToolType } from '../types.ts'
import { tools } from '../flow/defaults.ts'
import './team.css'

interface TeamProps {
  agents: Agent[]
  runs: Run[]
  providers: StudioState['providers']
  onSave: (agent: Agent) => Promise<void>
  onRemove: (id: string) => Promise<void>
}

const builtins = new Map([
  ['lead', ClipboardList], ['survey', Scan], ['architect', Ruler], ['structure', Box], ['quality', ShieldCheck],
])
const toolIcons = {
  source: Layers3, scope: Scan, detect: ScanLine, filter: Funnel, union: GitMerge,
  build: Box, check: CheckCircle2, save: FileBox,
}
const toolIds = Object.keys(tools) as ToolType[]
const palette = ['#66e4ca', '#86baff', '#b99afa', '#f1ba79', '#ee929d', '#9fd780', '#88d7ea', '#c0c7d2']
const status: Record<RunStatus, string> = {
  queued: '排队中', running: '运行中', paused: '已暂停', review: '待审查',
  failed: '执行失败', cancelled: '已取消', merged: '已合入', rejected: '已退回', superseded:'已有修订',
}
const stepLabel: Record<Step['state'], string> = {
  pending: '待运行', running: '运行中', done: '已完成', failed: '失败', skipped: '已跳过',
}
const date = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
})
const empty: Agent = { id: '', color: palette[4], name: '', role: '', tools: [], instructions: '' }

function entriesFor(runs: Run[], id: string) {
  if (!id) return []
  return runs.flatMap(run => {
    const snapshot = run.agents.find(a => a.id === id)
    const nodes = run.graph.nodes.filter(node => node.agent === id)
    const logs = run.log.filter(entry => entry.agent === id)
    if (!nodes.length && !logs.length) return []
    const calls = nodes.filter(node => ['done', 'running', 'failed'].includes(run.steps[node.id]?.state))
    return [{ run, snapshot, nodes, calls, logs }]
  }).sort((a, b) => b.run.created - a.run.created)
}
type Entries = ReturnType<typeof entriesFor>

function Avatar({ agent }: { agent: Agent }) {
  const Icon = builtins.get(agent.id) ?? Bot
  return <span className="team-avatar" style={{ '--team-ink': agent.color } as CSSProperties}>
    <Icon size={19} strokeWidth={1.7}/>
  </span>
}

function Usage({ entries }: { entries: Entries }) {
  const [query, setQuery] = useState('')
  const [tool, setTool] = useState('')
  const search = query.trim().toLowerCase()
  const visible = entries.filter(({ run, nodes, snapshot }) =>
    (!tool || nodes.some(n => n.type === tool)) &&
    [run.title, run.planner, snapshot?.name, ...nodes.map(n => n.label)].some(s => s?.toLowerCase().includes(search)))
  const usage = new Map<ToolType, number>()
  for (const { calls } of entries) {
    for (const node of calls) usage.set(node.type, (usage.get(node.type) ?? 0) + 1)
  }
  return <div className="team-usage">
    <div className="team-usage-heading">
      <strong>工具调用</strong>
      <span>按执行节点计数，含运行中、已完成和失败的节点。</span>
    </div>
    <div className="team-breakdown">
      {toolIds.map(key => <button type="button" aria-pressed={tool === key} key={key}
        onClick={() => setTool(tool === key ? '' : key)} title="按工具筛选任务">
        {tools[key].label}<b>{usage.get(key) || 0}</b>
      </button>)}
    </div>
    <div className="team-history-heading">
      <strong>{tool ? tools[tool as ToolType].label : '全部任务'} <span>({visible.length})</span></strong>
      {tool && <button type="button" onClick={() => setTool('')}>清除筛选</button>}
      <label><Search size={14}/><input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="搜索任务或节点" aria-label="搜索任务或节点"/></label>
    </div>
    {!visible.length && <div className="team-empty">
      <Workflow size={25}/>
      {entries.length ? '没有匹配的任务' : '该角色还没有运行记录'}
    </div>}
    {visible.map(({ run, snapshot, calls, nodes, logs }) =>
      <details key={run.id} className="team-record">
        <summary>
          <ChevronRight size={15}/>
          <div className="team-record-title">
            <strong title={run.title}>{run.title}</strong>
            <span>{date.format(run.created)} · {run.planner}</span>
          </div>
          <span>{calls.length} 次调用</span>
          <span className={`team-status team-status-${run.status}`}>{status[run.status]}</span>
        </summary>
        <div className="team-record-content">
          {snapshot && <div className="team-snapshot">
            <Avatar agent={snapshot}/>
            <div><strong>{snapshot.name}</strong><span>{snapshot.role}</span></div>
            <span>运行时快照</span>
          </div>}
          {snapshot?.instructions && <p>{snapshot.instructions}</p>}
          {snapshot && <p>当时的权限 · {snapshot.tools.map(t => tools[t].label).join('、')}</p>}
          {nodes.map(n => {
            const step = run.steps[n.id]
            const event = logs.find(l => l.node === n.id)
            return <div className="team-event" key={n.id}>
              <span>{n.label}</span>
              <div>{event?.text || step?.message || '—'}{event?.detail && <small>{event.detail}</small>}</div>
              <span>{step ? stepLabel[step.state] : '未记录'}
                {step?.ms !== undefined && <small>{step.ms.toLocaleString()} ms</small>}
              </span>
            </div>
          })}
          {logs.filter(l => !l.node || !nodes.some(n => n.id === l.node)).map((log, i) =>
            <p key={i}>{log.text}{log.detail && <small>{log.detail}</small>}</p>)}
        </div>
      </details>
    )}
  </div>
}

export default function Team({ agents, runs, providers, onSave, onRemove }: TeamProps) {
  const [selected, setSelected] = useState(agents[0]?.id ?? '')
  const [drafts, setDrafts] = useState<Record<string, Agent>>({})
  const [tab, setTab] = useState<'profile' | 'usage'>('profile')
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [feedback, setFeedback] = useState<{ error?: boolean; text: string }>()
  const [created, setCreated] = useState<{ before: string[]; name: string }>()
  const archive = useMemo(() => {
    const ids = new Set(agents.map(a => a.id))
    const removed = new Map<string, Agent>()
    for (const run of runs) for (const a of run.agents) {
      if (!ids.has(a.id) && !removed.has(a.id) &&
        (run.graph.nodes.some(node => node.agent === a.id) || run.log.some(entry => entry.agent === a.id))) {
        removed.set(a.id, a)
      }
    }
    return [...removed.values()]
  }, [agents, runs])

  const fresh = created && agents.find(a => !created.before.includes(a.id) && a.name === created.name)
  const id = fresh?.id ?? selected
  const archived = archive.find(a => a.id === id)
  const base = agents.find(a => a.id === id) ?? archived ?? empty
  const draft = drafts[id] ?? base
  const entries = useMemo(() => entriesFor(runs, id), [runs, id])
  const callCount = entries.reduce((sum, entry) => sum + entry.calls.length, 0)
  const dirty = !id || JSON.stringify(draft) !== JSON.stringify(base)
  const problem = !draft.name.trim() ? '请输入角色名称' : !draft.role.trim() ? '请填写职责'
    : !draft.tools.length ? '请至少授权一种工具' : ''
  const newRole = Object.hasOwn(drafts, '')
  const viewingHistory = !!archived || (tab === 'usage' && !!id)

  function select(next: string) {
    setSelected(next)
    setCreated(undefined)
    setFeedback(undefined)
    setConfirm(false)
    setTab('profile')
  }
  function update(patch: Partial<Agent>) {
    setDrafts(prev => ({ ...prev, [id]: { ...draft, ...patch } }))
    setFeedback(undefined)
    setConfirm(false)
  }
  function discard() {
    setDrafts(prev => {
      const next = { ...prev }
      delete next[id]
      return next
    })
    setConfirm(false)
    setFeedback(undefined)
  }
  async function save(event: FormEvent) {
    event.preventDefault()
    if (!dirty || busy || problem || archived) return
    setBusy(true)
    const payload = { ...draft, name: draft.name.trim(), role: draft.role.trim(), instructions: draft.instructions?.trim() }
    try {
      await onSave(payload)
      discard()
      if (!id) setCreated({ before: agents.map(a => a.id), name: payload.name })
      setFeedback({ text: id ? '角色已保存' : '角色已创建' })
    } catch (e) {
      setFeedback({ error: true, text: e instanceof Error ? e.message : '保存失败' })
    } finally {
      setBusy(false)
    }
  }
  async function remove() {
    if (!id || builtins.has(id) || busy || !confirm) return
    setBusy(true)
    try {
      await onRemove(id)
      discard()
      select(agents.find(a => a.id !== id)?.id ?? '')
    } catch (e) {
      setFeedback({ error: true, text: e instanceof Error ? e.message : '删除失败' })
    } finally {
      setBusy(false)
    }
  }

  function rosterItem(agent: Agent, isArchived = false) {
    const data = drafts[agent.id] ?? agent
    return <button key={agent.id} type="button" className="team-member"
      aria-current={agent.id === id} onClick={() => select(agent.id)} disabled={busy}>
      <Avatar agent={data}/>
      <span>
        <strong>{data.name || '新角色'}</strong>
        <small>{isArchived ? '已移除' : data.role || '尚未配置'}</small>
      </span>
      {drafts[agent.id] && JSON.stringify(data) !== JSON.stringify(agent) && <i title="未保存的修改"/>}
    </button>
  }

  return <div className="team-page">
    <div className="team-wrap">
      <header className="team-heading">
        <h1>团队与权限</h1>
        <button type="button" className="team-primary" disabled={busy || (!id && newRole)} onClick={() => {
          select('')
          setDrafts(prev => ({ ...prev, '': prev[''] ?? empty }))
        }}><Plus size={16}/>{newRole ? '继续创建角色' : '新增角色'}</button>
      </header>
      <div className="team-layout">
        <aside className="team-sidebar">
          <section>
            <h2>项目角色 <span>{agents.length}</span></h2>
            <nav aria-label="项目角色">
              {agents.map(a => rosterItem(a))}
              {newRole && rosterItem(empty)}
            </nav>
            {!!archive.length && <details className="team-archive">
              <summary>历史角色 ({archive.length})</summary>
              {archive.map(a => rosterItem(a, true))}
            </details>}
          </section>
          {!!providers.length && <section className="team-providers">
            <h2>可用规划引擎</h2>
            {providers.map(p => <div key={p.id} className="team-provider">
              {p.local ? <HardDrive size={15}/> : <Cloud size={15}/>}
              <span>{p.name}<small title={p.model}>{p.model}</small></span>
              <span>{p.local ? '本机' : '远程'}</span>
            </div>)}
          </section>}
        </aside>
        <div className="team-detail">
          <div className="team-profile">
            <Avatar agent={draft}/>
            <div className="team-identity">
              <h2>{draft.name || '新角色'}</h2>
              <span>{archived ? '历史角色' : builtins.has(id) ? '内置角色' : '自定义角色'}</span>
            </div>
            {!!id && <div className="team-totals">
              <div><b>{entries.length}</b>任务</div>
              <div><b>{callCount}</b>工具调用</div>
            </div>}
          </div>
          {!archived && !!id && <div className="team-tabs">
            <button type="button" aria-pressed={tab === 'profile'} onClick={() => setTab('profile')}>角色设置</button>
            <button type="button" aria-pressed={tab === 'usage'} onClick={() => setTab('usage')}>运行记录</button>
          </div>}

          {viewingHistory ? <Usage key={id} entries={entries}/> :
            <form key={id} onSubmit={save} className="team-form">
              <fieldset disabled={busy}>
                <div className="team-fields">
                  <label>角色名称
                    <input autoComplete="off" required maxLength={18} value={draft.name} placeholder="例如，结构建模师"
                      onChange={e => update({ name: e.target.value })}/>
                  </label>
                  <label>职责
                    <input autoComplete="off" required maxLength={50} value={draft.role} placeholder="描述负责的工作"
                      onChange={e => update({ role: e.target.value })}/>
                  </label>
                </div>
                <div className="team-colors">
                  <span>身份颜色</span>
                  {palette.map(color => <button type="button" key={color} title={color} aria-label={`身份颜色 ${color}`}
                    aria-pressed={draft.color.toLowerCase() === color} style={{ backgroundColor: color }}
                    onClick={() => update({ color })}>{draft.color.toLowerCase() === color && <Check size={13} strokeWidth={2.6}/>}</button>)}
                  <label title="自定义颜色" style={palette.includes(draft.color.toLowerCase()) ? {} : { background: draft.color }}>
                    <Pencil size={12}/><input type="color" aria-label="自定义颜色" value={draft.color} onChange={e => update({ color: e.target.value })}/>
                  </label>
                </div>
                <div className="team-policy">
                  <strong>工具权限</strong><span>{draft.tools.length} / {toolIds.length}</span>
                </div>
                <div className="team-permissions">
                  {toolIds.map(type => {
                    const Icon = toolIcons[type]
                    const enabled = draft.tools.includes(type)
                    return <button type="button" key={type} aria-pressed={enabled} title={tools[type].info}
                      onClick={() => update({ tools: enabled ? draft.tools.filter(t => t !== type) : [...draft.tools, type] })}>
                      <Icon size={15}/>{tools[type].label}<span>{enabled && <Check size={12} strokeWidth={3}/>}</span>
                    </button>
                  })}
                </div>
                <label className="team-instructions">
                  <span>{id === 'lead' ? '规划指令' : '角色规范'}<small>{draft.instructions?.length ?? 0} / 500</small></span>
                  <textarea value={draft.instructions ?? ''} maxLength={500} rows={3} placeholder="简述工作要求和边界"
                    onChange={e => update({ instructions: e.target.value })}/>
                  <small>{id === 'lead' ? '使用模型规划时随任务发送。本地规则不调用模型。' : '参与会审时会随问题发送。自动建模使用已授权的节点与参数。'}</small>
                </label>
              </fieldset>
              <div className="team-actions">
                {!!id && !builtins.has(id) && !confirm && <button type="button" className="team-remove" disabled={busy}
                  onClick={() => setConfirm(true)}><Trash2 size={14}/>删除角色</button>}
                {confirm && <div className="team-confirm">
                  <span>删除「{base.name}」？已有运行记录会保留。</span>
                  <button type="button" onClick={() => setConfirm(false)} disabled={busy}>取消</button>
                  <button type="button" className="team-remove" onClick={remove} disabled={busy}>确认删除</button>
                </div>}
                {feedback && <span className={feedback.error ? 'team-error' : 'team-saved'} role="status">{feedback.text}</span>}
                {!confirm && <>
                  <button type="button" className="team-reset" disabled={busy || !dirty} onClick={() => {
                    discard()
                    if (!id) select(agents[0]?.id ?? '')
                  }}><RotateCcw size={13}/>{id ? '还原' : '取消'}</button>
                  <button type="submit" className="team-primary" disabled={!!problem || !dirty || busy} title={problem}>
                    {busy ? <LoaderCircle size={14}/> : <Check size={14}/>}{id ? '保存更改' : '创建角色'}
                  </button>
                </>}
              </div>
              {dirty && !draft.tools.length && <p className="team-caution">请至少选择一种可调用的工具。</p>}
            </form>}
        </div>
      </div>
    </div>
  </div>
}
