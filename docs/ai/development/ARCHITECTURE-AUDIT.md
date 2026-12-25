# 阶段 0 · 现状与取舍

审计对象是本机检查点 `634514b9d`，相对 `1a2556817` 含 90 个文件的变化。依据为源代码、离线测试、历史委托和交付记录。没有启动新模型会话或重新核验真实工程。下列决定针对下一阶段投入，未删除或禁用任何现有功能。

## 最重要的落差

历史委托让 Astra 面对整层或整栋点云，自己决定怎样构建建筑。当前 Studio 的主要入口分别接收工作流参数、当前选择或已有板轮廓。三者能解决局部问题，尚未证明能独立从整层点云生成原生建筑。**能否利用现有引擎直接完成任务仍是一个待测问题。** 进一步扩展局部接口很难回答它。

| 入口 | 从代码可以确认的能力 | 对完整委托的限制 |
| --- | --- | --- |
| [规划](../../../studio/server/planner.ts) → [执行](../../../studio/server/run.ts) → [自动复核](../../../studio/server/autonomy.ts) | 从参数和节点图生成草稿，调查、修复和留存复核记录 | 规划入口提交结构化参数，可选动作依赖现有节点和后端实现。走完节点不能证明整体建筑成立 |
| [对话客户端](../../../studio/server/codexClient.ts) → [Codex](../../../studio/server/codex.ts) | 会话绑定项目和本轮工具调用。可读选择、测量、取剖面、预览移墙和试算楼板 | 该客户端显式关掉 shell 等工具，设置只读和空执行环境。常规对话最多 16 次调用，实验分支 32 次。此入口不等同于独立 Codex 工程会话 |
| [脚本入口](../../../studio/server/labService.ts) → [楼板实验](../../../studio/server/slabLab.ts) → [实验会话](../../../studio/server/labAgent.ts) | 可写脚本探索区域采样，试算轮廓、比较候选、检查原件摘要 | 需要待审草稿与楼板，最多 70 万区域样本，单轮至多 12 次脚本。默认 JS，目标、输出和反馈由宿主规定。无法用此结果代表整层建模 |
| [计算原型](../../../studio/server/engineeringLab.ts) → [工程动作](../../../studio/server/engineeringModel.ts) → [语言调度](../../../studio/server/labCode.ts) | 有墙、柱、门窗的有限参数修订与校验，另有 [C# 入口](../../../studio/engineering/Program.cs) | 缺少 `engineeringScript.ts`。服务仍从 prepareLab 进入默认 JS。现有代码和参数单测无法证明 Python、C# 工作区已可用 |
| [实验面板](../../../ui/src/modules/scan/production/SlabLab.tsx) 与 [视口](../../../ui/src/modules/scan/production/viewer/Viewer.tsx) | 面板启动实验并打开外部报告。视口已有候选状态、边拾取与绘制代码 | 面板没有把实验方案送入 [预览状态](../../../ui/src/modules/scan/production/labView.ts) 并将选择传回服务形成闭环。不能宣称可指边后持续修改 |
| [原生宿主](../../../engine/src/Host/Lapin.Host/HeadlessRun.cs) 与 [协议](../../headless-run.md) | 现有工程或新建工程上，可通过查询、命令和另存完成批处理。历史转换证明脚本曾利用此路径 | 命令和模块取决于版本。进程返回 0 仍应检查每个步骤。历史转换有 RVT 和源码输入，尚未验证在当前版本从点云直建 |

## 一个反例如何改变优先级

S001 的局部实验将长边拆成更多折段来改善同点集误差。历史审查表里，既有简化稿和最终候选的原生 P95 相同，后者边数为前者三倍。同点平均距离的改善不足 1 mm。楼板厚度仍是类型假设，板底缺乏证据。该试验能证明脚本可迭代，尚不能证明哪个轮廓更符合建筑。它也没有独立盲测。

下次先把候选放回整层平面和上下文，核对墙线、门槛、洞口、柱脚、遮挡和相邻楼梯。直边能解释证据时，新增折点需要工程依据。确有进退时保留真实形状。无法判断时保留草稿和可定位的问题。S001 归入 B3 回归，不能替代 B1。

## 代码处置

| 处置 | 对象 | 原因和下一动作 |
| --- | --- | --- |
| 保留 Keep | Lapin 文件与命令、原生编辑器、点云与选择、[项目存储和审批](../../../studio/server/store.ts)、开发热更新 | 已有工程生命周期可用。下次先验证标准引擎入口，保留人工合入 |
| 提取 Extract | [同点集比较](../../../studio/server/paired.ts)、[质量检查](../../../studio/server/quality.ts)、[原生核查](../../../studio/worker/Quality.cs)、上下文校验、草稿隔离 | 这些能力可作为独立验收手段。先验证复用价值，暂不搬代码或统一接口 |
| 冻结 Freeze | 工作流扩充、多角色会审、额外模型路由、专属板边实验、多语言宿主和未接通的界面分支 | 留作对照与兼容。若 B1 或 B2 揭示相应缺口再单独评估 |
| 候选退出 Retire | 把固定节点作为所有委托前提、为每类构件复制专用代理、把外部 HTML 作为主要交接方式 | 新路径通过真实对照、旧项目可读取且有替代方式后再评估迁移。当前不删除 |

## 可重复检查与局限

从仓库根目录执行。下表针对暂停时的版本。

| 命令 | 本次结果 | 不能证明的内容 |
| --- | --- | --- |
| `node studio/build.mjs check` | 失败。`studio/server/labCode.ts:15` 报 TS2307，动态导入目标缺失 | 未证明整套 Studio 能构建 |
| `node --experimental-strip-types --test studio/tests/codexSession.test.ts studio/tests/labPolicy.test.ts studio/tests/engineeringModel.test.ts` | 9 项通过 | 覆盖会话边界、反馈校验和动作参数，未调用真实模型或运行多语言脚本 |
| `pnpm --dir ui exec vitest run src/modules/scan/production/viewer/labEdges.test.ts` | 2 项通过 | 仅覆盖边选择逻辑和状态匹配，未走真实界面闭环 |

优先分开两条工作。产品下一步按 [B1](../../../benchmarks/B1.md) 使用现有原生引擎独立评测。工程恢复时单独处理缺失导入，先查清中断现场和调用关系，保留已有改动。不要用空实现、忽略类型或宣称支持未验证语言来消除报错。
