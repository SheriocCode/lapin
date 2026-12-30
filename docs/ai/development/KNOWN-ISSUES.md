# 已知问题与上游复测

[当前交接](CURRENT.md) · [上游同步流程](PROJECTS.md#上游同步) · [开发约定](../../../AGENTS.md)

| 编号 | 现象 | 来源 | 影响 | 状态 |
| --- | --- | --- | --- | --- |
| [BUG-001](#bug-001) | 沿 Z 轴移动或复制自由高度柱后柱高改变 | 上游引擎 | 高 | 已复现，等待上游 |
| [BUG-002](#bug-002) | 操纵器旋转环呈实心，轴端颜色难分 | 上游样式，原因待验证 | 低 | 待验证 |
| [BUG-003](#bug-003) | 选柱后操纵器中心远离柱体 | 待定位 | 中 | 待复现 |
| [BUG-004](#bug-004) | 罗马尼亚语词典检查缺少 19 条文案 | 本分支 | 低 | 已复现，待本地处理 |
| [BUG-005](#bug-005) | 三维切平面再返回后丢失贴合度结果，调整阈值也需重算 | 本分支 | 中 | 已在隔离桌面复现 |

## 记录规则

- 沿用原编号，不重复建项。索引记录当前状态，正文保留影响、最小复现、实际与预期、代码位置、处理决定及复测证据。仅用合成数据，真实工程、截图、路径和日志留在本机。
- 区分上游、本分支、集成冲突和待定位。发现于某次同步前只能证明当时已存在。核对上游文件、提交和对照结果后再归因。等待上游表示本地暂缓，未对外报送或确认受理。
- 相关改动出现时记录候选提交，标记待复测。复测写明日期、上游及本地基线、测试结果、未验项。仍可复现时保留问题，环境失败时注明阻塞。达到验收条件后才标记已解决，保留修复提交和证据。复发时重开原编号。

以下首轮核对日期为 2026-12-30，上游为 `154404f51`，本地集成版本为 `d83124192`。BUG-001、BUG-004 使用该版本复测。BUG-002、BUG-003 仅核对截图和代码。

## BUG-001

**自由高度柱沿 Z 轴移动或复制后改为跟随层高。** 手动操作及 Astra 调用 `element.transform` 的 `move` 或 `copy` 并传入非零 `up` 均有风险。命令可正常返回，保存重开后错误几何仍在。批量移层时要检查实际柱底、柱顶和柱高。暂不改引擎，也不在 Astra 增加规避分支。

**如何复测**　在仓库根目录使用 Node 22.13+ 和已构建的配套引擎。先按[桌面工程指南](PROJECTS.md)构建待验版本，核对脚本首行的宿主路径。脚本沿用桌面开发槽位，可通过 `LAPIN_STUDIO_DEV` 和 `LAPIN_DEV_SLOT` 明确选择构建。

```sh
node --experimental-strip-types studio/tests/upstream/column-vertical-move.mjs
```

[独立用例](../../../studio/tests/upstream/column-vertical-move.mjs)调用无窗口引擎，在临时目录新建、保存并重开合成工程，结束时清理。无需真实助手，不属于常规 Studio 测试。退出码 `0` 表示所有场景通过，`1` 表示检测到几何偏差，`2` 表示未能完成核验。检查输出中的具体差异，不能把启动失败算作复现。

**复现数据**　层高 3000 mm，圆柱直径 510 mm。用 `element.bodies` 读取实体顶点，比较 Z 最小值和最大值。初始柱底为 0，位移量为 500 mm。

| 场景 | 预期柱高 mm | 实测柱高 mm | 结果 |
| --- | ---: | ---: | --- |
| 自由柱沿 +Z、−Z 各移动、复制一次 | 5500 | 3000 | 4 项失败，复制原件柱高未变 |
| 短自由柱沿 +Z 移动 | 2000 | 3000 | 1 项失败 |
| 自由柱沿 X 移动和复制 | 5500 | 5500 | 2 项通过 |
| 已关联上一层、顶部偏移 2500 mm 的柱沿 +Z 移动 | 5500 | 5500 | 1 项通过 |

例如第一项预期柱底和柱顶为 500、6000 mm，实测为 500、3500 mm。重开后把层高改为 4000 mm，5 个异常目标的柱高均随之变为 4000 mm。首轮结果为 3/8 通过，退出码 `1`。

**定位**　[移动参数](../../../ui/src/viewport/moveIn3d.ts)将 Z 位移传给 `up`。[CoreModule.cs](../../../engine/src/Platform/Lapin.Platform/CoreModule.cs) 调用 [ElementRise.Lift / KeysOf](../../../engine/src/Platform/Lapin.Platform/Placement.cs)（`98fb94358c`）。它按[柱类声明](../../../engine/src/Modules/Structure/Lapin.Structure/StructureModule.cs)写入此前为空的 `topOffset`。[ColumnTop.Of / Height](../../../engine/src/Modules/Structure/Lapin.Structure/ColumnTop.cs)（`1f6a16d64`）据此推断柱顶关联上一层。操纵器和 Astra 共用这一引擎路径。

**关闭条件**　8 项全部通过，确认自由柱仍独立于层高、受约束柱继续跟随楼层、复制不改变原件。另在隔离编辑器核对撤销和重做后的约束与几何。首轮未测撤销、重做及真实 Astra 调用。

## BUG-002

**旋转环填黑、轴端同色。** 在三维视图设「操纵器：始终」，选中一根柱，观察旋转环内区域和三轴端点。截图中出现深色圆盘和橙色轮廓，影响辨认与选取。

上游 `2ff8d6594` 引入操纵器，`0bc54dae8` 扩展显示模式。[Gizmo3D.tsx](../../../ui/src/viewport/Gizmo3D.tsx) 为旋转命中区声明透明描边和无填充，[theme.css](../../../ui/src/theme.css) 的 `.grip3d` 同时设置填充和描边。两处规则在上游均存在。待用 WebView 计算样式核对实际覆盖关系，暂不改样式。复测时检查环内透明、轴色可分、拖动命中正常。

## BUG-003

**操纵中心偶发偏离选中柱。** 截图中圆柱已选中，操纵中心仍在下方。尚未排除自定义中心、联动对象包围盒及几何更新时序。未证实与 BUG-001 同源。

用一根独立合成柱启用常驻操纵器，先双击中心重置，记录中心和柱体包围盒。水平移动后复查，再分别测试竖向移动、切换选择及撤销。记录哪个步骤首次产生偏离。核对 [Gizmo3D.tsx](../../../ui/src/viewport/Gizmo3D.tsx) 中的 `pivotFor`、`carriedIds`、`box` 和 [gizmoModel.ts](../../../ui/src/viewport/gizmoModel.ts) 中的 `middle`。预期未自定义时中心跟随有效选择包围盒，自定义后双击能复位。保留待复现状态。

## BUG-004

**界面文案词典检查失败。** 在仓库根目录运行以下检查。

```sh
pnpm --filter ui exec vitest run src/i18n/phrasesInCode.test.ts
```

[文案检查](../../../ui/src/i18n/phrasesInCode.test.ts)的 2 项测试中 1 项通过，1 项报告 [ro.ts](../../../ui/src/i18n/ro.ts) 缺 19 条。合并前检查点 `a1a5e01c8` 已有相同清单。以下 7 个文件均为本分支新增，上游 `154404f51` 中没有这些文件。

- `ui/src/modules/scan/production/` 下的 `AstraPlaces.tsx` 7 条、`Controller.tsx` 1 条、`displayClouds.ts` 1 条、`fieldView.ts` 4 条、`reviewFloors.ts` 1 条。
- `ui/src/modules/scan/workCopy.ts` 3 条，`ui/src/viewport/OrbitCenter.tsx` 2 条。

本地维护文案时核对翻译入口和词典覆盖，不放宽测试。两项通过且原有 19 条逐项核对后关闭。

## BUG-005

**切换视图丢失点云贴合度。** 2026-12-30 在本地 `755c90bc6`、上游 `154404f51` 的工作区，用已有 Studio dev 和隔离桌面合成工程复现。按 [桌面用例](../../../studio/tests/desktop.e2e.mjs) 第二轮打开工作模型，显示 144,000 点，对整模 2 个实体按 25 mm 计算，收起面板，点「平面图」再点「三维」。点云重载后贴合度按钮从激活变为未激活，需重新计算。切换前阈值内占比 5.5%，中位数 2345.5 mm、P95 4860.0 mm、平均值 2399.5 mm。

[AstraWorkspace](../../../ui/src/modules/scan/production/AstraWorkspace.tsx) 在离开三维时卸载点云控件，[CloudFit](../../../ui/src/modules/scan/production/CloudFit.tsx) 清理着色且丢失局部统计状态。[距离计算](../../../ui/src/modules/scan/production/surfaceDistance.ts) 只返回颜色档位，修改阈值会清空结果。应保留可校验的逐点距离。关闭条件为同输入切换及重开可恢复，改阈值、分段和颜色无需再次查询最近表面，目标几何或点序变化时拒绝误用旧结果。
