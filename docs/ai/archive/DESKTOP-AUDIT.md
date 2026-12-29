# P0 · 桌面端和数据资产审计

> **历史记录** · 保留当时的实现、验证条件和失败案例。旧入口、操作顺序和授权只适用于记录当时。今天使用 [桌面工程](../development/PROJECTS.md)，开发请读 [当前交接](../development/CURRENT.md)。

基线为 `ff5fef57c`。本次逐项追踪源码和现有测试，没有扫描用户磁盘、读取凭据、启动 AI、迁移真实项目或验证安装包。下文的相对路径均从仓库根目录起算。新工程的约束见 [P1 设计](../decisions/0006-project-directory.md)。

## 三条启动路径

| 入口 | 进程、连接和关闭 | 持久化归属 |
| --- | --- | --- |
| `pnpm dev:desktop` / 发布版 | [开发脚本](../../../scripts/dev.mjs) 在开发时提供引擎 URL 和 5180 页面。[Tauri 2](../../../desktop/src-tauri/tauri.conf.json) 在发布时加载 ui/dist。[Rust 宿主](../../../desktop/src-tauri/src/lib.rs) 解析产品和模块，传入用户目录、自动端口及父进程号，管理 .NET Host、日志、更新和文件关联 | app_data_dir 的设置、恢复日志和远端配置，app_local_data_dir 的本机资源。打开的是原生模型。没有自动拉起这条分支的 Studio API |
| `pnpm dev` | [ui/dev.mjs](../../../ui/dev.mjs) 将 Vite、Studio API 和事件流放在同一回环端口，默认 5190。按端口隔离编译目录，启用 VITE_LAPIN_AGENTS。共享一个原生编辑进程 | 开发端口隔离不能隔离工程数据。默认 home 与静态 Studio 相同 |
| `pnpm studio` | [启动器](../../../studio/launch.mjs) 探测已有服务，必要时构建和启动后台进程。[服务](../../../studio/server/main.ts) 提供构建后的 UI、HTTP 和 SSE。[桥接层](../../../studio/editor/bridge.ts) 启动并核实引擎，停止前检查活动任务和编辑器 | 默认工作区、服务日志和配置来自启动环境。探测到同端口服务不能证明打开的是目标工程 |

三条路径共享 React、Three.js 和原生文件协议。浏览器内运行的 worker 引擎另走字节读写，当前扫描协作功能显式排除它。Tauri 已有的原生能力需要保留。后续桌面集成需明确谁启动和停止编辑器，避免 Rust 与 Studio 同时拥有文档。退出前必须覆盖未保存编辑、忙碌任务、异常断电恢复和进程失联。

## 数据流和处置

| 资产 | 当前写入者和位置 | 恢复、风险与目标 |
| --- | --- | --- |
| 手工模型、内嵌版本、问题附件 | [files.ts](../../../ui/src/engine/files.ts) 调用 project.open/save。[ProjectFiles](../../../engine/src/Platform/Lapin.Protocol/EngineDispatcher.cs) 读写包，包内有[原生版本](../../versions.md) | 单份 .lapin 可以独立使用。外链、渲染链接及外部文件需另查。保留原生保存、撤销和恢复语义 |
| 扫描项目、文件映射、任务、清单、审核决定、草稿关系 | [Store](../../../studio/server/store.ts) 把多个项目放在一个 workspace.json，写 .new、刷新后替换。每次进度也触发 persist。启动把中断任务标失败 | 文件替换不等于多个进程间互斥。丢失工作区索引会丢失关系。禁止把 .artifacts 当可随意清理的构建产物 |
| 原始资料 | [native.ts](../../../studio/server/native.ts) 定义 home、dataDir 和 cloudCache。discover 扫描配置目录或相邻测试目录，注册绝对路径。网页上传在 imports/随机编号 下落盘。解除关联保留 detached | 路径、大小及时间戳的指纹随移动改变。内容摘要用于确认同一输入。新工程禁止隐式扫描，受管文件跟随目录，已有外链由 P2 单独盘点 |
| 点云派生物 | [索引](../../../studio/server/scanTiles.ts)、.NET Worker 和 Store。cloud.bin 在扫描目录，分块在 LAPIN_POINTCLOUD_CACHE 或 home/cache | 预览可重建，索引依赖源文件位置。重开需检查来源变动，不能把缓存当原件。清缓存之前先区分仍被历史引用的证据 |
| 可编辑副本和交付 | projects/编号/direct/委托 下的 base、draft、working，runs 下旧工作流，versions 下整稿合入。见 [审查](../../../studio/server/directReview.ts)、[恢复](../../../studio/server/directRecovery.ts) | 交付原稿、基线、人工修改、已发布快照有不同用途。文件和元数据分开写入。现有合入核对摘要和基线，不能把目录中多出的文件自动列为已批准 |
| 视口和上下文 | [项目切换](../../../ui/src/modules/scan/production/projectSession.ts)、[副本识别](../../../ui/src/modules/scan/workCopy.ts)、[旋转中心](../../../ui/src/viewport/orbitPoints.ts)。URL、localStorage、内存和文件路径共同决定当前状态 | localStorage 按来源隔离，换端口或 WebView 不能自动继承。工作副本依赖 projects/…/direct 路径。项目身份必须独立于浏览器、点云和当前模型。个人最近项可重置，长期工程视点需另行明确保存 |
| 快速问答、运行记录 | [codex.ts](../../../studio/server/codex.ts) 的 home/codex 保存按 scope 区分的对话及线程，另有 [OpenCode](../../../studio/server/opencode.ts) 本机工作目录。旧 Run 也可能有 session | 私人会话、提供商登录、日志与工程审查分域。不能将整个 home 当成可分享工程包 |
| AI 直建、修订 | [direct.ts](../../../studio/server/direct.ts)、[准备输入](../../../studio/server/directWorkspace.ts) 和 多源委托（审计时的 `multiCommission.ts`）。单源可能把完整原始扫描和修订基线复制到系统临时目录，workspace.txt 指向它。多源清单、核验副本、内存授权和统计图实验分别处理 | 选区不代表文件读取边界。命令执行环境与模型收到的信息不同。临时会话不保证临时文件清理。继续遵守[授权边界](DIRECT.md)，现有实现未证明 Windows 强制拒读。迁移不得带走授权或复用旧线程 |
| 软件、用户设置、缓存 | 安装包、.artifacts 编译槽、Tauri app_data_dir、Studio home/user 和浏览器最近文件各自独立 | 卸载和清理策略尚未统一。应用设置、凭据、可重建缓存均不应成为打开工程的必要条件 |

## 按失败后果排优先级

1. **工程身份和可恢复性**。当前 Project 是 ScanSource 的扩展，无扫描时不能表达空工程。复制 .lapin 保留原生包内历史，无法单独恢复 Studio 的委托、清单和审批。P1 用空工程、原生保存、多扫描、关闭、移动、空白用户环境重开对照。
2. **写入归属**。一个端口对应一个编辑器，多个端口可能读写同一个 JSON。P1 对独立工程拒绝第二写者，异常格式停止打开，禁止回落到其他工作区。目录移动须在关闭后进行。
3. **数据边界**。新工程不继承自动发现、跨工程映射和运行授权。P2 先生成只读迁移清单，核对稀疏版本、旧任务、断链、历史原件、已解除引用和重名，不将旧目录整体复制。
4. **安装与长期维护**。P3 验证 Tauri 生命周期、WebView、单实例、原生文件对话框和更新。后续再做项目中心、空间管理、AI 日志保留策略、强隔离、共享与交付。P1 的本机目录尚不等于经过脱敏的交付包。
