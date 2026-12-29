# 从点云到独立候选稿的脚本实验

> **专题参考** · 本文保留早期 Studio 功能或实验记录。桌面工程的操作和授权边界见 [工程指南](../docs/ai/development/PROJECTS.md) 与 [Astra 编辑](../docs/ai/development/ASTRA-EDITING.md)。

> 这里记录已有的局部楼板实验。整层建模按 [独立直建对照](../benchmarks/B1.md) 评估。未接通的原型见 [现状审计](../docs/ai/archive/ARCHITECTURE-AUDIT.md)。

## 使用位置

本页记录独立楼板实验与离线报告。原工作流内的楼板实验面板已撤除。工程内操作见[版本图与原生工程](../docs/ai/archive/NATIVE.md#版本图与原生工程)。

实验的输入为已生成草稿且有区域采样的任务。已锁定或经过人工检查的楼板保留原结论，只能查看关联记录。首次运行应使用未锁定的原始任务，可以指定同一项目、同一构件、相同测量范围的另一版作为参照。参照本身不会被修改。CLI 支持在历史原稿上建立独立试验。候选不会改变项目内的当前稿、工作副本或正式版本。

## 开发环境

仓库根目录用 Git Bash。新依赖为根工作区的 quickjs-emscripten，版本由锁文件固定。开发服务会编译 StudioDev 引擎。命令行实验使用 Release worker，需要单独构建一次。服务端代码更新后，先保存工程并结束运行中的任务，再重启开发服务。

```bash
pnpm install --frozen-lockfile
codex login status
pnpm studio:build
pnpm dev
```

也可以用原生 Node 命令直接运行。以下 RUN、KEY、REF 和 LAB 分别表示任务 ID、构件编号、可选参考任务 ID 和上次打印的实验目录。没有参照时删掉整组 `--reference "$REF"`。运行时使用已登录账户额度。回放模式不连接模型。

```bash
node --experimental-strip-types studio/lab.ts --run "$RUN" --key "$KEY" --reference "$REF" --allow-local-metrics
node --experimental-strip-types studio/lab.ts --run "$RUN" --key "$KEY" --reference "$REF" --replay "$LAB"
node --experimental-strip-types studio/lab.ts --run "$RUN" --key "$KEY" --reference "$REF" --refine "$LAB" --allow-local-metrics
```

回放和续做都从源草稿重新生成副本，核对原稿、区域点集和网格摘要，再依次执行留存代码。状态、轮廓、同点结果或原生测量指标不同会停止。原来已超时且没有产出轮廓的步骤仅保留失败记录，避免不同机器负载改变后续状态。脚本中如用随机算法应自带固定种子。续做在回放后创建新的临时 Codex 会话，将已试算的局部几何、测量反馈和受影响邻件的局部尺寸提供给模型，再独立试验。

## 计算接口

[labAgent.ts](server/labAgent.ts) 复用 Codex CLI 的推理和工具循环。算法由模型编写，几何提交和原文件保护由宿主管理。一次实验最多接受 12 段脚本，整个模型会话限时 20 分钟。需要更长的探索时可从上次实验续做。

[labScript.ts](server/labScript.ts) 为每段代码启动独立 Worker 和 [QuickJS WebAssembly 解释器](server/labWorker.mjs)。脚本是同步 JavaScript 函数体。没有 Node、模块加载器、网络、shell、外部 MCP、文件系统或原生对象句柄。解释器内存 128 MiB，栈 512 KiB，执行限时 10 秒，外层另有超时中止。代码及输出各最多 64 KiB。每次传入点数组的独立副本。限制针对运行资源和写入权限，未预设拟合算法。

| 输入 | 含义 |
| --- | --- |
| `points` | Float32Array，每三个数为一个局部 XYZ，单位米。最多 70 万个区域采样点，包含邻件和杂物 |
| `input.box` | 选区的最小 XYZ 和最大 XYZ。原点在框的水平中心、楼板模型顶面，方向与工程坐标轴一致 |
| `input.outline`、`input.reference` | 原外轮廓和可选参考轮廓，顶点为局部 XY，不重复首点 |
| `input.walls` | 邻墙起终点 XY 与模型厚度，均为局部米制数据 |
| `input.thickness`、`input.assumed`、`input.tolerance` | 板厚、是否假定、原任务容差 |
| `input.trials`、`input.state` | 当前可用的方案编号、状态、轮廓和上次脚本主动留在本地的 JSON 状态 |

例如可先统计板面附近每 5 mm 的高程分布，接下来再根据分布选取拟合带宽。

```js
const bins = Array(40).fill(0)
for (let i = 2; i < points.length; i += 3) {
  const k = Math.floor((points[i] + 0.1) / 0.005)
  if (k >= 0 && k < bins.length) bins[k]++
}
return { stats: { zBins: bins }, state: { bins } }
```

返回 `outline` 时由 [slabLab.ts](server/slabLab.ts) 还原世界坐标，调用 [原生操作](worker/SlabRegularization.cs) 和 [独立试算](server/slabs.ts)。脚本接口接受 4 至 256 个顶点，坐标须在选区水平外扩 1 m 内。支持非正交候选。板厚、顶标高、内洞口和构件身份由原生工程保留。脚本无法保存、发布或修改其他构件。现阶段只支持平直楼板的外轮廓，不支持斜板、曲边和新建内洞。

## 验收与权衡

1. 每个方案从同一原稿开始。原生事务拒绝自交、过短边、面积变化超过 4% 或对称差超过原面积 10% 的轮廓。检查内洞合法性并回读更新结果。
2. 用原始点云和原工作流容差复测整个工程，保存并重新打开 Lapin 与 IFC，检查构件身份、类别、宿主以及非目标网格。其他构件发生几何联动时拒绝候选。
3. [固定点对照](server/paired.ts) 只根据原稿有限三角面筛点，距离半径为两倍容差并限制在 50 至 100 mm。新旧面用同一批点。均差增加超过 1 mm、P95 增加超过 2 mm 或容差内比例下降超过 1 个百分点时拒绝。原生指标另按 [quality.ts](server/quality.ts) 逐件检查，例如覆盖率下降超过 1.5 个百分点、支持点减少超过 5% 或新增问题。目标自身须达到工作流 P95 和覆盖率要求。
4. 至少两份不同轮廓有同点测量后，模型可以选择一份通过校验的候选。规整形状本身可以是修订目标，允许给出某项指标轻微下降的方案。通过只表示可交审。检查稀疏边界、墙脚、外伸、局部缺口、选区截断和单面板厚假设后由人判断。
5. 脚本看过区域采样。同点对照消除了换点造成的偏差，但这批点不是独立的盲测集。原生覆盖率与固定点距离含义不同，必须同时呈现。

## 数据与产物

每次新建 `LAPIN_STUDIO_HOME/experiments/<uuid>/`，默认位于被忽略的 `.artifacts/studio`。不要将实验目录提交给 Git。目录含几何、脚本、审查结论和工程文件，应按项目级敏感数据保存。

- `source.json` 和 `lab.json` 记录来源、原点、输入摘要、脚本、轮廓、指标和选择。每一步另存 `step-N.js` 与可用的 `stats-N.json`，脚本依赖函数体上下文，请通过回放命令运行。
- `trial-N/` 保存原生尝试，包括失败记录。不要把失败目录中的中间文件当成交付稿。
- `review.html` 为可离线打开的审查页。内嵌板顶上下 30 mm 的采样密度栅格、几何和脚本文本，浏览器不会运行实验脚本。红点代表越过测量框的角点。
- `candidate.lapin` 和 `candidate.ifc` 只在成功选择候选时生成。打开原生文件前建议先另存一份编辑用副本，方便原样回放。
- 单次授权向模型提供局部轮廓、邻件几何尺寸、区域分布统计和复测结果。脚本的 `state`、原始采样数组、LAZ、工程文件及宿主路径不作为模型输入。统计反馈限制为 32 个命名字段、合计 256 个数，仅接受有限标量和一维数列。格式和数量校验不能证明任意数列都具有统计含义。只在允许发送局部派生数据的工程上开启。模型消息由 CLI 处理，按账户的数据设置管理。

## 回归

```bash
pnpm studio:check
node --experimental-strip-types --test studio/tests/labScript.test.ts studio/tests/slabOutline.test.ts
node --experimental-strip-types --test studio/tests/labFlow.e2e.mjs studio/tests/labReport.e2e.mjs
```

合成测试覆盖隔离、超时、输入副本、外轮廓事务、复测、只读审查和真实浏览器下载路径。真实模型与现场数据由操作者单独授权，避免普通测试接触工程文件和消耗模型额度。
