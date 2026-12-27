# Lapin AI 建模开发入口

**接手先读 [产品原则](../../PRODUCT.md) 和 [当前交接](development/CURRENT.md)。** 需要判断一项工作现在该不该做，查 [路线图](../../ROADMAP.md) 和 [评测规则](../../benchmarks/README.md)。开发与交接约定见 [AGENTS.md](../../AGENTS.md)。

| 需要回答的问题 | 依据 |
| --- | --- |
| 学海楼实验实际做到了什么？ | [B0 历史证据](../../benchmarks/B0.md) |
| 独立直建的对照是什么？ | [B1 单层直建](../../benchmarks/B1.md) |
| 如何从 Lapin 发起同等委托？ | [直建使用和边界](development/DIRECT.md) · [B2 接入实测](../../benchmarks/B2.md) |
| 怎样管理多份扫描、恢复文件和核验委托清单？ | [点云项目与多源工程](development/POINT-CLOUD-PROJECTS.md) |
| 怎样在原生工程中与 Astra 协作？ | [原生工作区设计、实现与验证](development/NATIVE.md) |
| 交付失败如何恢复，后续手工修改如何进入正式版？ | [本机核验、续改与审查合入](development/DELIVERY.md) |
| 怎样核对局部修订与原有构件的变化？ | [大厅两侧梯间复核 B2R](../../benchmarks/B2R.md) |
| 学海楼多站稿件的输入、位置和审查依据是什么？ | [多站建模与独立复测](../../benchmarks/MULTI.md) |
| 原生选择发起的真实修订能否交付？ | [主入口协作与恢复 B3](../../benchmarks/B3.md) |
| 哪些代码可用，哪些尚未接通？ | [现状审计](development/ARCHITECTURE-AUDIT.md) |
| 如何从脚本调用已有 Lapin 引擎？ | [原生无窗口入口](../headless-run.md) |

## 已接受的设计决定

1. [整体建模与独立对照](decisions/0001-model-first.md)
2. [Codex 自主执行与 Lapin 工程边界](decisions/0002-codex-lapin.md)
3. [复用原生建模能力与工程环境](decisions/0003-native-engine.md)
4. [原生协作、版本和人工合入](decisions/0004-review.md)
5. [验证收益后再提炼流程和角色](decisions/0005-workflows.md)

这些决定记录方向和取舍，实现程度以审计与实际复验为准。方向改变时追加记录，注明取代哪一条及其依据。当前任务只在 CURRENT 维护一份。

[Studio 使用说明](../../studio/README.md)、[Codex 接入](../../studio/CODEX.md)、[脚本实验](../../studio/SCRIPT_LAB.md) 和 [自动复测](../../studio/AUTONOMY.md) 用于查既有功能与限制。其中的后续设想按上述路线图重新判断。
