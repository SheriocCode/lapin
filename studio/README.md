# 在 Lapin 里完成 Scan2BIM

> 本文介绍已有功能。开发前请查阅 [当前阶段与已知限制](../docs/ai/development/CURRENT.md) 和 [产品原则](../PRODUCT.md)。

左侧管理工程、楼层和点云，中央三维视口核对模型与标记现场，右侧用 Astra 修订、查看版本图或按选区提问。详见[原生工程操作](../docs/ai/development/NATIVE.md)。

## 日常开发

使用 Node.js 22.13 或更新的 LTS、pnpm 10 和 .NET 10 SDK。在 **lapin 仓库根目录**运行。Windows Git Bash 可先执行 `cd /e/Desktop/BIM/LapinBIM/lapin`。本机优先使用仓库旁的 `../tools/dotnet`，其他环境使用 PATH 中的 SDK。

```bash
pnpm install --frozen-lockfile   # 首次检出或锁文件变化时
pnpm dev
```

等待终端打印 [Lapin 和 Agent 工作区](http://127.0.0.1:5190/?view=task)。[开发入口](../ui/dev.mjs) 使用 Vite 中间件，同一端口处理 React Fast Refresh、CSS 热更新、Agent API、点云上传与进度事件。原生编辑器通过独立的本机 WebSocket 与页面通信。开发服务前台运行，按 Ctrl+C 可停止服务，或从另一 Git Bash 终端执行 `pnpm studio:stop`。Windows 上 pnpm 可能询问 `Terminate batch job (Y/N)?`，确认退出时输入 `Y`。停止服务会丢弃未保存的模型编辑，不会自动覆盖磁盘文件。运行中的任务仍需先结束或取消。

| 修改位置 | 如何查看结果 |
| --- | --- |
| `ui/src` 的组件和样式 | 保存后检查已打开的页面。可热替换的 React 组件保留状态。改变模块导出、入口、配置等可能触发整页刷新 |
| `studio/server`、`studio/editor` 的 Node 代码 | 重启 `pnpm dev`，避免在任务执行中替换服务 |
| C# 引擎和 Worker | 重启 `pnpm dev`。首次单独构建 StudioDev，后续启动由 .NET 增量构建。编辑界面不会触发 C# 编译 |

开发版使用 `.artifacts/dev-engine` 与 StudioDev 二进制，启动不需要静态 UI 包。开发和静态版默认共享 `.artifacts/studio` 下的项目与审查历史。两者切换先停再启。并行测试请同时隔离端口和数据目录，例如 `STUDIO_PORT=15191 LAPIN_STUDIO_HOME=.artifacts/scratch LAPIN_SCAN_DIR=.artifacts/scratch/scans pnpm dev`。不要让两个进程同时写入同一工作区。

在另一个终端执行 `node studio/tests/hmr.mjs` 可用本机 Chromium 验证组件状态、样式和服务连接。非默认端口须在该终端也指定 `STUDIO_PORT`。仅调试上游模块时用 `pnpm dev:core`，桌面版用 `pnpm dev:desktop`。

## 后台运行静态版

```bash
pnpm studio:build
pnpm studio
```

- [打开点云任务](http://127.0.0.1:5190/?view=task) 后可以切换到平面、三维等普通工作视图。[打开 Lapin 开始页](http://127.0.0.1:5190/) 可以先打开普通工程。首次启动会为没有偏好设置的用户预选简体中文与石墨主题。
- `node studio/launch.mjs status` 查询状态。运行 `pnpm studio:stop` 停止服务。未保存的文档不会阻止停服，未保存的编辑会丢失。运行中的任务仍会阻止停服。
- 仅在更新静态版时需要停止服务，重新运行 `pnpm studio:build` 和 `pnpm studio`。启动新服务时若缺少构建产物，会完整构建。若仅本机原生 Worker 源文件较新，则重新编译该进程。此配置使用标准入口 `ui/src/main.tsx`，通过 `VITE_LAPIN_AGENTS=1` 挂载 [scan 模块](../ui/src/modules/scan/index.tsx)。普通上游构建保持原来的启动逻辑。当前已验证运行方式是本机浏览器加原生 .NET 引擎，未打包为 Tauri 安装程序。

## 从点云开始

1. 点左上项目名或 Scan2BIM 的「点云项目」，在同一目录里搜索、切换或新建工程。项目名旁的文件夹管理资料，加号追加扫描。左侧「楼层与点云」控制显示范围。切换工程后先核对三维上方的项目和稿号。
2. 通过「新建任务」描述工程目标，检查实际使用的资料与授权范围。也可以在打开已保存的 Lapin 文件后选择「接入工程」，以独立副本开始审查。
3. 在三维中切换楼层和站点，标记问题。选中构件后按 Shift+Z 聚焦。检查局部时可点底部「旋转中心」再点模型或点云，滚轮调整环绕距离，点「中心已锁定」释放。进室内可点「第一人称」再点地面，已锁定地面时直接点「站在这里」。拖动环视、滚轮变焦，Esc 返回。点选的旋转中心自动进入「中心列表」的「最近点选」，保留最近 10 个。点击书签或为位置命名即可设为常用。漫游时也能重新选点，点「环绕此点」可切换到外部旋转。详见[室内查看与环绕距离](../docs/ai/development/NATIVE.md#室内查看与环绕距离)。漏建处先叠加点云，点「标记点云」并选取可见扫描点，核对位置后保存意见。点右侧的现场意见返回原处。需要局部取证时选择构件，在 Astra 中点「提问」进入「本机剖面」。默认只发送文字和工具摘要，额外图片需单独授权。详见[问答和试移](CODEX.md)。
4. 打开右侧「版本」。点稿件进入审查，点详情查看任务，点「对比」以所选版本为基准对照当前工程。独立接入稿单独显示，连线只表示真实来源。当前稿的长报告在 Astra「委托与交付」里。打开详情不会替换正在编辑的文件。支持修订时可把未发送的问题转为修订要求，确认前不会启动委托。
5. 保存修改后可另存为待审稿，或在 Astra 中发起修订。原稿、工作副本和正式版本分别保留。人工确认合入后，从版本图下载对应的 Lapin 文件。详见[交付与恢复](../docs/ai/development/DELIVERY.md)。

## 模型和数据边界

Codex 使用现有 CLI 登录，默认模型为 `gpt-6.3-astra`。可用 `STUDIO_CODEX_MODEL` 配置已获权限的模型，用 `STUDIO_CODEX_BIN` 指定可执行文件的绝对路径。Windows 下指向实际的 codex.exe。更改后重启服务。

委托建模与快速问答有各自的授权范围。真实建模消耗当前账号额度，提交前检查资料和运行环境，见[直建边界](../docs/ai/development/DIRECT.md)。旧节点作业及角色不在工程界面中加载，实验材料保存在本机。

- 服务仅监听 `127.0.0.1`，默认端口为 5190，可通过 `STUDIO_PORT` 更改。引擎使用独立的本机动态端口。单机审查记录不提供多人身份认证，不要将端口转发到公网。
- 实际任务和版本默认位于 `.artifacts/studio`。备份时保留 `workspace.json`、`codex`、`projects`、`imports` 和外部原始点云。请勿把这整个目录当成可随意删除的编译缓存。可在首次使用前用 `LAPIN_STUDIO_HOME` 指定数据目录，`LAPIN_POINTCLOUD_CACHE` 指定索引缓存。建模数据、工具调用记录与模型权重均不入 Git。
- [原生进程和复测规则](worker/README.md) 说明了识别与重叠检查的假设。梁柱为几何候选，单面墙厚为假设，局部 P95 合格不能排除位置、遮挡或重复几何问题。当前没有自动判定完整楼层可交付的规则。

## 开发验证

```bash
pnpm studio:check
pnpm studio:test
pnpm studio:e2e
pnpm --filter ui typecheck
pnpm --filter ui exec vitest run src/modules/scan src/viewport/sectionBox src/viewport/navigate3d src/app/interface src/assistant src/i18n/i18n.test.ts
```

浏览器用例复用本机 Chromium 或 Playwright 的无头 Chromium。可设置 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` 指定可执行程序。用例为每项创建临时点云、独立工程与随机端口，审批测试只在临时房间生成正式版本。默认测试使用合成数据。现场复测所需的私有点云、工程和报告请保存在本地。
