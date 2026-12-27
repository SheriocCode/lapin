# Lapin 双工作树开发规范

两个窗口各自打开一棵工作树。Git 共享分支与提交，工作文件和暂存区各自独立。日常同步直接读本地分支，无需推送到 GitHub。

| 目录 | 本地分支 | 主要职责 | 交接 |
| --- | --- | --- | --- |
| `lapin/` | `feat/agent-studio` | 产品集成、架构重构、原生引擎、桌面进程、工程存储、AI 和上游同步 | [核心交接](../ai/development/CURRENT.md) |
| `lapin-dev/` | `dev/parallel` | 页面、组件、主题、交互、无障碍、三维操作和相关功能 | [UI 交接](UI-CURRENT.md) |
| 无需常驻工作树 | `main` | 跟踪上游 `origin/main` | 由核心窗口处理 |

这里说的“核心主线”指 `feat/agent-studio`。目录名可以改变，实际职责按 `git branch --show-current` 判断。两个窗口都先读[仓库约定](../../AGENTS.md)。

## 第一次在 UI 窗口开始

用新窗口直接打开 `lapin-dev`。在该目录的 PowerShell 中检查分支和状态。首次检出或锁文件变化时安装各自的依赖。

```powershell
git worktree list
git status --short --branch
git branch --show-current
pnpm install --frozen-lockfile
```

日常启动在 UI 仓库根目录执行下面一段。它只改变当前终端的环境，测试目录保留供下一次使用。

```powershell
if ((git branch --show-current) -ne 'dev/parallel') { throw '请在 UI 工作树运行' }
$repo = git rev-parse --show-toplevel
Set-Location -LiteralPath $repo
$uiData = Join-Path $repo '.artifacts/ui-dev'
$env:STUDIO_PORT = '5290'
$env:LAPIN_STUDIO_HOME = Join-Path $uiData 'studio'
$env:LAPIN_SCAN_DIR = Join-Path $uiData 'scans'
$env:LAPIN_POINTCLOUD_CACHE = Join-Path $uiData 'cache'
$env:LAPIN_USER_DIR = Join-Path $uiData 'user'
$env:LAPIN_STUDIO_WORKER = $null
$env:LAPIN_TRUSTED_SCAN_SHA256 = $null
New-Item -ItemType Directory -Force -Path $env:LAPIN_SCAN_DIR | Out-Null
pnpm dev
```

打开 [UI 工作区](http://127.0.0.1:5290/?view=task)。第一次没有扫描记录是正常的。用合成数据或已获授权的测试副本完成验证。保存编辑并结束任务后，在本终端按 Ctrl+C。若另开终端停止服务，先设置 `$env:STUDIO_PORT = '5290'` 并核实目标，再运行 `pnpm studio:stop`。端口被占用时先查明归属。

- 核心窗口保留其原有配置，常规开发端口为 5190。UI 使用独立终端，避免把上面的变量带回核心窗口。此配置用于 [pnpm dev](../../ui/dev.mjs)，其他入口需核对各自的启动逻辑。
- [Studio 默认扫描目录](../../studio/server/native.ts)位于仓库上一级。只改端口仍可能读取同一批数据。禁止两进程共写工作区、数据库、工程文件或索引。不要从另一棵工作树搬运 `node_modules`、`.artifacts` 或凭据。
- 清除单源授权变量只影响该项直建授权。UI 验收默认使用本机数据和模拟结果，真实模型调用按当次授权执行。工程、个人路径、日志、点云和密钥留在本机。

## 分工与重叠

| 范围 | 谁主导 | 交接时说清什么 |
| --- | --- | --- |
| `engine/`、`desktop/src-tauri/`、`studio/server/`、`studio/editor/`、`studio/worker/` | 核心 | 文件格式、权限、接口、迁移及失败处理 |
| `ui/src/shell/`、主题、图标、交互文案 | UI | 入口、操作、键盘、窄窗口及视觉反馈 |
| `ui/src/modules/scan/`、`viewport/`、`app/`、`ui/src/engine/` | 双方协作 | 核心负责数据契约和状态生命周期，UI 负责呈现、输入和交互。涉及双方时记录受影响的类型、事件、文件及验证场景 |

同一文件可以在两边修改。大改前先看另一侧已提交的变化，约定谁负责公共类型或重命名。需要跨层改动时，把可独立验证的接口、实现、界面分开提交。UI 从现有服务读取工程状态，避免再维护一套项目、选中模型或版本记录。只在自己的工作树修改和提交，除非用户明确安排跨树操作。

## 同步流程

**在接收代码的窗口执行。** 发送方把准备交付的内容提交到本地即可。它可以继续保留其他未提交修改。接收方先检查已暂存和未暂存内容，提交自己的完整工作或另选干净的集成工作树。保留他人未完成的编辑。不要为同步自动清空、暂存全部或覆盖工作区。

### UI 吸收核心更新

开始大功能前、核心接口变化后或核心阶段交付时，从 UI 窗口执行。第一条计数左边为 UI 独有提交数，右边为核心独有提交数。右边为零时无需合并。

```powershell
git rev-list --left-right --count HEAD...feat/agent-studio
git log --oneline HEAD..feat/agent-studio
git diff --stat HEAD...feat/agent-studio
```

确认接收范围后执行。若只接收某个稳定节点，将分支名替换为双方确认过的提交号。

```powershell
if ((git branch --show-current) -ne 'dev/parallel' -or (git status --porcelain)) { throw '核对 UI 分支并保留本地修改' }
git merge --no-ff --no-commit feat/agent-studio
```

执行后接着按下方的[合并检查](#两个方向都要完成的合并检查)验证并提交。`--no-commit` 会让合并停在提交前。

### 核心接收 UI 成果

UI 提交已验证的功能，记录提交号和验收步骤。核心窗口检查是否夹带未完成的实验，确认接收范围后再合入。

```powershell
git log --oneline HEAD..dev/parallel
git diff --stat HEAD...dev/parallel
```

确认上方列出的提交都可集成后，在核心窗口执行下面一段，随后完成合并检查。

```powershell
if ((git branch --show-current) -ne 'feat/agent-studio' -or (git status --porcelain)) { throw '核对核心分支并保留本地修改' }
git merge --no-ff --no-commit dev/parallel
```

两条长期分支默认保留合并历史。仅取独立功能时，先核对依赖，再按约定使用 `git cherry-pick <提交号>`。共享分支避免改写已交付的历史。

### 上游更新

由核心窗口执行 `git fetch origin`，检查 `git log --oneline HEAD..origin/main`，在干净的核心分支合入 `origin/main`，验证后再由 UI 吸收核心提交。若要更新本地 `main`，只在其可快进且未被其他工作树使用时更新。直接拉取当前跟踪分支可能会取到 `sherioc` 的内容，先用 `git branch -vv` 核对。同步不包含对外推送。

### 两个方向都要完成的合并检查

1. `git status` 查看是否进入合并。若已是最新，无需创建提交。若有冲突，运行 `git diff --name-only --diff-filter=U`，按双方意图逐处处理，再用 `git add -- <已处理文件>`。从干净状态开始且确需放弃本次合并时使用 `git merge --abort`。
2. `git ls-files -u` 应为空。检查 `git diff --cached --stat`、`git diff --cached --check` 和实际差异。留意没有文本冲突的接口变更、工程切换、旧请求回写和保存行为。锁文件变化时先重新安装依赖。
3. 按受影响范围运行检查。扫描与 AI 用 `pnpm studio:check` 和 `pnpm --filter ui test src/modules/scan`。通用前端用 `pnpm typecheck` 和对应测试。服务变化补充 `pnpm studio:test`。涉及视口时实际验证切换、选择、刷新和窄窗口。注明跳过项及原因。
4. 确认合并仍在进行、测试通过且无意外文件后，执行 `git commit` 完成合并。用 `git status --short --branch` 和 `git log -1 --oneline --parents` 复核。交接记录写清基线、变化、验证、已知问题和下一步。未经要求不推送。

## 给两个 Codex 窗口的示例

**UI 窗口**　“先读工作树规范和 UI 交接。查看核心主线有哪些新提交，先列出涉及项目切换、视口和公共类型的变化，暂不合并。”

**核心窗口**　“检查 UI 分支已交付的提交，合入已确认的范围。保留核心工程生命周期，验证项目切换、编辑和保存，更新核心交接，不推送。”
