# 工程文件与工作模型

[工程目录决策](../decisions/0006-project-directory.md) · [Astra 编辑边界](../decisions/0008-live-astra.md) · [桌面操作](PROJECTS.md)

## 工程布局

Windows dev 已采用下列布局。用户可以从每个分区标题打开实际文件夹。一个工程管理一组相关点云。工程入口和数据库使用同一个工程 ID，文件位置相对于工程根目录记录。

```text
工程名/
  project.lapinproj
  Sources/
    PointClouds/
    Images/
    Drawings/
  Workspace/
  Models/
    工程名.lapin
  Deliverables/
  .lapin/
    project.db
    projects/
    versions/
      v1.lapin
```

- 文件登记、原始点云和 Astra 引用使用相同的来源编号。新增文件按摘要去重。原文件消失且在工程点云目录内发现相同格式、相同内容的文件时，刷新可重新关联。已登记文件内容发生变化时保留旧摘要，避免旧记录错误地指向另一份数据。
- 同一工程中的分析、建模和后续修改都在 `Workspace/` 运行。这里可以直接存放脚本和结果，也可自行建子目录。工程树只列出实际文件。升级程序不再把旧任务产物和分析记录复制进工作区。工作区文件不参与模型撤销。
- 工作模型关联 `Models/` 下的文件。编辑期间读取当前编辑器，包括未保存的变化。接入或生成新模型时保留已有文件，同名追加编号。人工提交时保留工作路径，将版本冻结到 `.lapin/versions/`。当前更改、历史对照和单独还原使用同一版本基线。不会把脚本、点云或交付副本加入模型版本。
- 交付操作复制磁盘上的已保存内容，不自动保存内存中的修改。请先保存需要交付的模型。工作区点云可直接显示。仅通过[明确替换和恢复](POINT-CLOUD-REVIEW.md#明确替换和恢复)才会在属性面板中改写工程点云并更新摘要。没有向外部服务上传或发送交付文件。

## 离线升级与校验

先关闭工程。使用仓库中的 `studio/migrateProjectFiles.mjs`，通过 Node 的 `--experimental-strip-types` 运行。参数依次为 `prepare`、工程库绝对路径、同级全新备份目录、逐个列出的工程名。显式指定要处理的直接子目录，跳过归档。预检取得独占锁，逐文件复制并校验，对副本升级后重读数据库，生成 verified.json。没有成功生成清单时不要发布。

在原生引擎可用时运行 `studio/verifyProjectFiles.mjs`，参数为备份目录下的 stage 和 verified.json 两个绝对路径。按原参数把 prepare 改为 apply，程序重验原件和副本，每个工程独立切换，原件移至 originals。已切换的工程再次执行会跳过。完成后以工程库和 verified.json 复核。中断后先检查 originals、stage 和工程库，保留所有副本。需要恢复时先单独保全升级后编辑，再把对应原件整体恢复到空路径，配合升级前的程序使用。
