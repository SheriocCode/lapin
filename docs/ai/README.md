# Lapin AI 建模文档

**接手开发先读 [当前交接](development/CURRENT.md)**，产品边界见 [产品原则](../../PRODUCT.md)。[路线图](../../ROADMAP.md) 解释各阶段还缺哪些证据。[开发约定](../../AGENTS.md) 说明如何验证和交接。

## 按任务查阅

| 我要做什么 | 入口 |
| --- | --- |
| 新建、打开、保存、对照、提交，或构建 Windows 版 | [桌面工程指南](development/PROJECTS.md) |
| 定位已知问题、确认 Astra 影响、复测上游修复 | [已知问题与上游复测](development/KNOWN-ISSUES.md) |
| 找到点云、脚本、模型、交付物和版本快照 | [目录布局与校验](development/PROJECT-FILES.md) |
| 了解 Astra 如何编辑、停止、撤销、还原 | [原生编辑与验证](development/ASTRA-EDITING.md) |
| 核对批量编辑的失败步骤和服务名纠正条件 | [批量编辑与纠正](development/ASTRA-EDITING.md#批量编辑与纠正) |
| 检查 Codex 登录、模型来源和协作权限 | [Astra 连接详情与设置](development/ASTRA-PROCESS.md#连接详情与设置) |
| 飞行时标记构件、附图，查看命令和文件 | [Astra 对话过程](development/ASTRA-PROCESS.md) |
| 分辨点云显示密度与实际分析数据 | [点云精度与复核](development/POINT-CLOUD-REVIEW.md) |
| 恢复点到表面的距离，调整阈值、分段和颜色 | [贴合度分析与着色](development/POINT-CLOUD-REVIEW.md#点云贴合度) |
| 迁入旧工作区 | [离线迁移](development/MIGRATION.md) |
| 核对建模质量、实验输入与结论 | [基准记录](../../benchmarks/README.md) · [B4 交付检查](../../benchmarks/README.md#b4-交付检查) |
| 查询原生脚本入口 | [无窗口调用](../headless-run.md) |
| 了解旧网页、独立稿件、扫描组或历史审计 | [归档索引](archive/README.md) · [网页开发](../../studio/README.md) |

## 架构决策记录

| ADR | 当前适用范围 |
| --- | --- |
| [0001 整体建模与独立对照](decisions/0001-model-first.md) | 现行。整体质量与单构件指标分开验收。 |
| [0002 Codex 自主执行](decisions/0002-codex-lapin.md) | 现行。实际编辑与文件边界见 0008。 |
| [0003 复用原生引擎](decisions/0003-native-engine.md) | 现行。模型写入使用原生命令和事务。 |
| [0004 原生审查与人工确认](decisions/0004-review.md) | 部分被 0008 取代。保留工程师决定正式版本的原则。 |
| [0005 可选工作流](decisions/0005-workflows.md) | 现行。以重复实验的收益决定是否引入。 |
| [0006 独立工程目录](decisions/0006-project-directory.md) | 身份、单写和持久化原则现行。布局与会话归属已更新。 |
| [0007 桌面工程入口](decisions/0007-desktop-studio.md) | 现行。区分开发版与独立发行。 |
| [0008 共享工作区与原生事务](decisions/0008-live-astra.md) | 现行。普通修订直接作用于工作模型。 |
| [0009 版本比较与精确还原](decisions/0009-history-and-comparison.md) | 现行。区分原生字段、关系、几何联动和编辑历史。 |
| [0010 点云文件坐标](decisions/0010-cloud-coordinates.md) | 现行。持久配准写入文件，视口变换仅作临时预览。 |

## 维护方式

只在 CURRENT 保留一个下一项。指南描述当下可执行的操作。长期取舍改变时新增 ADR，并在旧记录与索引标明取代范围。退出默认流程的资料移入归档，迁移时同步更新引用。实验授权只对原委托有效。
