# 历史方案与审计

[当前交接](../development/CURRENT.md) · [桌面工程指南](../development/PROJECTS.md) · [当前架构](../README.md)

这里保留复现实验和理解旧代码所需的资料。归档中的计划、运行授权、工作目录和命令属于各自的实验条件。请勿据此操作当前工程。

| 记录 | 当时解决的问题 | 现行依据 |
| --- | --- | --- |
| [阶段 0 审计](ARCHITECTURE-AUDIT.md) | 原生能力与建模委托之间的差距 | [路线图](../../../ROADMAP.md) |
| [早期委托](DIRECT.md) · [交付恢复](DELIVERY.md) | 独立草稿、失败恢复、人工合入 | [共享工作模型](../decisions/0008-live-astra.md) |
| [原生审查](NATIVE.md) | 任务面板、稿件图、视口定位与导航 | [桌面操作](../development/PROJECTS.md) |
| [多源工程](POINT-CLOUD-PROJECTS.md) | 旧扫描组、逐份授权、清单和多站复查 | [工程文件](../development/PROJECT-FILES.md) |
| [P0 桌面审计](DESKTOP-AUDIT.md) | 独立目录接入前的启动路径和数据边界 | [桌面宿主](../decisions/0007-desktop-studio.md) |

## 已完成批次

- P0–P3 涵盖桌面审计、独立目录、离线迁移和 Windows 运行包。[迁移工具](../development/MIGRATION.md) 仍供旧资料使用。
- P4–P6 将工程入口、三维审查和文件管理移到桌面。早期按任务分目录、按稿件切换的界面已退出当前桌面流程。
- P7–P8 接入共享工作区、原生事务、对话执行记录和三维标记。后续的精确比较与历史还原见 [ADR 0009](../decisions/0009-history-and-comparison.md)。

早期交接可通过 Git 历史查阅。保留基准结论、未验项和失败反例，避免从旧测试次数推断今天的完成度。
