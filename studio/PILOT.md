# Codex 与 OpenCode 自动复核工具

> **专题参考** · 本文保留早期 Studio 功能或实验记录。桌面工程的操作和授权边界见 [工程指南](../docs/ai/development/PROJECTS.md) 与 [Astra 编辑](../docs/ai/development/ASTRA-EDITING.md)。

一次会话围绕一组待核构件展开。协作模型按批次读取点云摘要，选择本地服务已经提供的修复选项，查看试修后的复测差异，再决定继续试修或交给人工。没有可信方案时可直接交接。比较结果只表示本地服务对本轮试修的判断，正式版本仍由审查人决定。

## 接入

从 `studio/server/pilot.ts` 导入 `runPilot`。第二个参数传 `'codex'` 使用 [Codex 动态工具](CODEX.md)，传 `'opencode'` 使用已有的 MCP 会话。省略时沿用旧接口的 OpenCode 行为。两者共享同一套取证、试修预算和验收规则。

```ts
const result = await runPilot({
  brief: {
    targets: [
      {key:'W001', kind:'wall', issues:['墙顶偏高'], p95Mm:60, coverage:0.9, canEdit:true},
    ],
    maxTrials:2,
    toleranceMm:30,
  },
  signal: controller.signal,
  async call(name, input) {
    if (name === 'probe') return inspectPoints(input.keys!)
    if (name === 'trial') return testOnCopy(input.optionIds!, input.reason!)
    return compareWithBaseline()
  },
}, 'codex')
```

上述三个回调代表应用自身的操作。服务端需要绑定当前项目、原稿和操作者，校验实际权限、选项有效性及几何冲突，在独立副本上试修并用相同标准复测。回调执行期间也要响应应用的取消信号。交接摘要只供阅读，不能用作执行指令。

| 工具 | 输入和返回 | 限制 |
| --- | --- | --- |
| `lapin_brief` | 返回 `brief` 中的本轮目标、问题和阈值 | 首次调用，目标数为 1–24 |
| `lapin_probe` | 输入 `keys`，返回与请求逐项对应的 `{key, points, summary, options}[]` | 每批 1–8 个不同目标，重新读取会替换该目标先前的选项 |
| `lapin_trial` | 输入 `optionIds` 和 180 字以内的中文依据 `reason`，返回本轮试修状态 | 每轮 1–6 个不同选项，所有受影响的目标都必须已取证，禁止涉及只读目标及同轮冲突 |
| `lapin_compare` | 无参数，建议返回 `{accepted, reason, metrics}` | 每次试修后必须立即比较 |
| `lapin_finish` | 输入 480 字以内的中文 `summary`，说明关键测量值、遗留问题及复核建议 | 已取证全部目标且没有待比较试修时可提交一次 |

推荐的 `options` 项为 `{id:'W001-1', label:'墙顶降低 60 mm', reason:'点云边缘稳定', strength:0.94, targets:['W001']}`。构件与选项标识只使用英文字母、数字和连字符，长度为 1–90。`targets` 列出会受影响的构件。一个目标的多项互斥方案分轮尝试，点云证据不足时返回空数组。

返回值为 `{summary, session?, trace}`。`session` 是对应服务输出的会话标识，`trace` 按顺序保留成功的工具名。具体测量值、拒绝原因和试修结果由本地回调记录。Lapin 只接受 `finish` 的交接内容，忽略普通模型回复和推理输出。

## 数据和运行边界

- 仅在允许将精简任务与证据发送到所选模型时启用。`brief` 与三个回调的 JSON 结果会交给所选服务，可能发送给远端模型并按服务设置保留。构造这些对象时应排除原始点云、模型文件、路径、密钥和内部日志。单次工具返回限 32 KiB。
- Codex 使用临时线程，工具直接经标准输入输出进入同一验证函数。执行环境为只读，关闭外部 MCP，取消时中断回合。
- OpenCode 的角色权限默认拒绝，只开放上述五个工具，禁止其他文件、命令、网络、编辑和发布工具。模型服务连接由 OpenCode 自身负责。每次启动都使用独立临时目录，配置关闭共享和快照。进程环境仅保留基础系统目录与本地化变量，使用本机 OpenCode 已有登录。
- `studio/opencode-pilot.mjs` 只处理 stdio MCP 消息。它用本次会话专属的 Windows 命名管道或 Unix 域套接字与 Node 服务通信，无 HTTP 监听端口。每个请求有独立 ID，串行处理。结束时关闭连接并清理临时目录。
- `maxTrials` 为 0–3，默认 3。最多 14 次成功调用，含无效尝试的管道请求最多 20 次。总时限 210 秒。应用取消会停止 OpenCode 进程并断开工具连接。取消、超时、工具失败或缺少交接时抛出 `Problem`，由调用方决定如何保留本地已验证的结果。

## 离线验证

在 Lapin 仓库根目录用 Node 22 运行以下命令。测试使用合成目标和真实 stdio 子进程，完全离线，无需 OpenCode 登录或真实工程。

```sh
node --experimental-strip-types --test studio/tests/pilot.test.ts studio/tests/codexPilot.test.ts studio/tests/agents.test.ts
node studio/build.mjs check
```
