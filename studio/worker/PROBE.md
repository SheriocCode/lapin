# 构件局部取证

`probe` 在当前 Lapin 模型上划定局部测区，读取原生点云索引，返回实测剖面、可解释的试修候选和需要人工核对的冲突。它不会修改工程、切换点云、改变容差、删除构件或保存文件。测量值和候选参数都以米为单位，中文摘要中的小尺寸用毫米显示。

## 调用

在同一个 Worker 进程中，先执行 `open → detect → build`，或用 `open` 打开独立的 `editable` 草稿并提供 `priorKeys`。后者的键是原生构件 ID，值是审查编号。需要试修时按 `repair` 的要求加上 `refine: true`。输入草稿和输出目录中的 `draft.lapin` 必须是两个文件。

```json
{"op":"probe","keys":["W006","D003","C008"],"tolerance":0.03}
```

`keys` 必须非空，按首次出现的顺序去重。未知编号会拒绝整次请求。容差范围为 0.001–0.5 m，省略时使用工程的 `scan.options`。可以在原生试修后再次请求，截面始终跟随当前几何。调用不依赖 `cloud.bin`、`region.bin` 或上一次复测结果。

输出沿用 Worker 的逐行 JSON 协议。进度行有 `progress` 和 `message`，成功行的 `result.observations` 为数组。

| 字段 | 含义 |
| --- | --- |
| `key`、`kind` | 审查编号、当前工程中的构件类别 |
| `points` | 扩展局部棱柱内，经过原生链接裁切的实际点数。包括周边环境，不能等同于归属该构件的复测点数 |
| `box` | 局部棱柱的世界坐标外包框，顺序为 `[xmin,ymin,zmin,xmax,ymax,zmax]` |
| `summary` | 中文取证摘要和限制 |
| `metrics` | 当前证据可支持的数字、布尔量和短字符串。缺失的指标表示没有足够依据 |
| `profile` | `{axis,start,step,counts}`，最多 80 个桶。第 i 桶左边界为 `start + i * step`，图表由细分统计合并得到 |
| `options` | `{label,reason,edits,strength}` 候选组成的数组。证据不足时为空。强度在 0–1 之间，仅供排序，不能视为通过率 |

`edits` 以审查编号为键，可交给 `repair` 在隔离副本上试算。例如一次双面墙取证可能得到如下试算请求。

```json
{"op":"repair","edits":{"W006":{"thickness":0.24,"shift":0.02}}}
```

## 取点和证据

Studio 链接采用米制、Z 向上、原点对原点。打开已有草稿会校验源文件索引键和恒等定位。探测以当前构件为中心，读取所有与局部外包框相交的 `PointStore` 节点，包括父节点，逐点以索引的原始步长解码坐标。随后按局部轴向和链接裁切过滤，不做预览抽样。原任务框只用于统计 `outsideTask`。探测允许向框外查证，不会自动扩大建模授权范围。若模型已有链接裁切，`linkCropped` 为真，探测不会绕过该裁切。

细分直方图定位峰带，再取峰带中原始坐标的均值。平面支撑用二维 8×8 网格复核，每格至少两次命中。仅一处密集反射不会被直接判为连续面。各剖面只统计对应范围的点，因此 `counts` 的总和通常小于 `points`。

### 墙

- `lateral` 是相对墙体截面中心的有符号横距。墙轴从起点指向终点，局部左侧为正。两端各向外扩查 430 mm，上下各扩查 850 mm。统计墙面时排除已建洞口及边缘，避免将扇面误认成墙背面。
- `leftPeak`、`rightPeak` 与 `pairedStrips` 记录两侧峰位及同段墙身共同观测的数量。原本仅观测一面的直墙，还需在至少四条沿墙带及四条高度带上重复观测到两面，才允许用整墙面距提出试修。`pairedRows` 记录共同观测的高度带数。单面观测会保留厚度不确定性。弧墙只展示中点切向局部截面。
- `shift` 是沿左法线的增量。试修单面墙改变厚度时，原生修订会保持原测量面，再应用增量。双面墙以截面中心为基准。`base`、`top` 是绝对标高。
- 端部探测比较邻近水平面内外各 50–300 mm 的贴面点数，记录 `topPlane`、`topInside`、`topOutside` 等。吊顶、收口与结构顶可能不同，所有标高候选仍要复测。端点以外还有贴面点时只提示延伸风险。

### 门窗和洞口

`frame` 是相对宿主墙中心的扇面横距，遵循原生门窗框的正向。普通门窗向墙右侧为正，翻转后随框翻转。探测分别检查门扇中部、两侧框肩及洞壁的八段深度支撑。`measuredRecess` 为近侧墙面至扇面的距离。单面观测的门扇即使比当前墙厚更深，也无法证明外墙背面的位置。

模型阶差取自 `Joinery.Boxes` 的实体扇面和框边。若两侧框肩均有跨高度支撑，比较实测 `frameStep` 与模型 `modelFrameStep`。以阶差之差为 Δ，试配框深 `frameDepth + 2Δ` 和随朝向带符号变化的框偏移，保持近侧框边 `nearFrameEdge` 不动。此处检验的是相对阶差，背面仍待核对。无框门窗、裸洞口及证据不足的截面不自动改型。

#### 独立复核洞壁、洞顶与墙背

对有框门窗，若宿主原本只测到一侧且能定位近侧墙面，就沿原生直墙扩查。以实测近面为深度零点，沿墙轴从起点到终点依次称左、右洞边。框肩、扇面、洞壁进深与墙背位置分别记录。原有 `leftDepthBands` 和 `rightDepthBands` 仍是紧贴模型边线的窄带统计。下列复核另行查找实测边线，避免洞边偏离模型后误判点云缺失。

| 指标 | 判读 |
| --- | --- |
| `leftReturnOffset`、`rightReturnOffset`、`headReturnOffset` | 在距近面 20–120 mm 的区域，从模型洞边沿墙轴向两侧各查 100 mm。洞顶按相同范围上下查找。记录实测平面相对模型边线的偏移，正值朝洞外或向上。 |
| `leftReturnReach`、`rightReturnReach`、`headReturnReach` | 从 20 mm 处起沿上述平面向背面逐段跟踪，最远 600 mm。每 20 mm 段至少 10 点，前后半段各至少 3 点，沿高度或宽度的八格里至少四格有重复回波。遇缺段就停。报告最后连续段的平均深度，只代表可追踪范围，不能据此判定墙厚。 |
| `matchingReturns` | 与实测框肩相符的独立连续带数量。比较半径按复测容差取值，最小 20 mm，最大 30 mm。至少两处相符才继续试配框深与框位。 |
| `flankStart`、`leftFlankLength`、`rightFlankLength` | 在洞口两侧 120–1800 mm，剔除其他洞口、墙端干扰和墙外区域。墙端留量为两倍复测容差，最小 50 mm，最大 120 mm。 |
| `rearSearchMin`、`rearSearchMax`、`leftRearPoints`、`rightRearPoints` | 距实测近面的搜索深度和两侧墙身内的原始点数。仅查洞高 10%–90%。200 mm 厚的模型墙按 60–600 mm 搜索。 |
| `rearOutsideTolerance`、`rearOutsideEnds`、`rearOtherOpenings` | 搜索点中偏离模型背面超出容差的点数，以及预先排除的墙端及其外侧、其他洞口干扰点数。离散点本身无法证明存在另一面。 |
| `rearConfirmed`、`leftRearDepth`、`rightRearDepth` | 两侧墙身各需至少 180 mm 可用长度，近面与背面在各自的二维网格里均形成连续峰带。共同观测至少覆盖两列和四行。仅符合时给出对应面距。两侧面距差在复测容差内时才确认，比较半径最小 12 mm，最大 30 mm。墙厚试修仍由整墙剖面独立决定。 |
| `modelWallBackDepth`、`modelFarFrameDepth`、`modelFrameExtension` | 当前模型背面和远框边距实测近面的深度，以及按模型尺寸计算的外伸量。均为几何推算，不能替代背面实测。 |

### 柱

`height` 统计贴近柱侧面的点。柱身划为八个高度段、二十四个角扇区，记录跨高度稳定支撑。圆柱还使用 `ColumnEvidence` 在交错高度段上独立拟合和验证直角折面，对比 `planeSupport` 与 `roundSupport`，检查柱脚和柱芯内点。局部圆弧可能来自转角、门框或管线。

`relatedOpening` 指向相邻的开口或填充构件。`jambGap` 为柱心沿墙轴至最近洞端的距离，`headGap` 为柱顶减洞顶，`revealDepth` 描述柱心相对墙面的进深。柱心到洞端不超过半径加 25 mm，进深落在墙厚上下各 25 mm 余量内，且洞顶高差不超过 50 mm 时，记录 `jambRisk`。这是一项几何冲突提示，不能据此认定该柱就是门垛。

柱顶与邻近水平面有明显间隔时，沿高度每 100 mm 检查原有扇区的延续。`supportedExtensionBands` 和 `extensionBands` 给出支撑段数与总段数。墙面延续、顶板反射或仅有局部圆弧均不足以授权延长。可疑柱只标记 `possibleFalsePositive`，不会提交删除选项。

### 板和梁

`height` 是绝对 Z。板按轮廓内的上下表面重复网格判断双面共现。单面支持可用于保留原厚度试调标高，无法反推结构板厚。梁仅报告梁底附近水平峰带。局部异常或邻域无点时保留人工审查。

## 复测和回撤

每组候选都应在独立副本上执行 `repair → check → save`，按需再次 `probe`。原生复测、固定试修前邻域的同点集比较、构件标识与关联构件保护由上层任务控制器负责。任何局部峰值、诊断或试修都不能替代人工合入。

例如试降墙顶后，若原生复测的 P95 略有降低，但固定点集的平均偏差超过退化上限，应回撤并检查墙体是否穿过吊顶。

## 独立回归

在仓库根目录用已还原依赖的 .NET 10 SDK 和 Node.js 运行。下例将 Worker 输出重定向到独立测试目录。

```powershell
dotnet build studio/worker/Studio.Worker.csproj -c Release --no-restore -o .artifacts/probe-dev
$env:LAPIN_TEST_PROBE_DLL = (Resolve-Path .artifacts/probe-dev/Studio.Worker.dll).Path
node --experimental-strip-types --test studio/tests/nativeProbe.test.ts studio/tests/nativeReturns.test.ts
```

合成房间测试覆盖建模后取证、无预览文件取证、重复打开、纠正 45 mm 轴移、墙顶截短和输入草稿保护。测试使用临时工程，现场数据请单独在本地验证。
