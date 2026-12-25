# 代码 Review 报告 v1.0.1 — 任务分派性能与复用专项

> 审查时间: 2026-12-25
> 审查范围: 任务分派画布与派单链路（`client.graph.*`、`client.view.plan.js`、`client.view.dispatch.js`、`client.view.js` 的派单接线、`client.dispatch.js`、`client.ops.js`、`host.service.js`、`host.constants.js`、`host.lastturn.js`、`client.graph.icons.js`），约 6.5k 行。
> 审查方法: 人工逐文件审查 + 调用链/复杂度分析 + 全量离线契约测试基线（43 个测试文件全部通过，`failures=0`）。
> 参考基线: `docs/review/review_1.0.0.md`。

> 本轮聚焦**速度**与**可复用性**，同时记录审查中确认的功能缺陷；不包含样式与文案润色。

---

## 一、审查模块与覆盖

| 审查单元 | 覆盖文件 | 行数 | 发现问题 |
|---|---|---:|---:|
| 画布渲染与交互 | `client.graph.view.js` | 958 | 2 |
| 画布图标/小人 | `client.graph.icons.js` | 341 | 1 |
| 图模型/布局/存储 | `client.graph.model.js` / `client.graph.store.js` / `client.graph.reorder.js` | 1509 | 0 |
| 画布数据派生 | `client.view.plan.js` | 495 | 1 |
| 派单接线与轮询 | `client.view.dispatch.js` | 293 | 3 |
| 面板接线 | `client.view.js`（任务分派相关段） | ~420 | 3 |
| 远端同步 | `client.dispatch.js` / `client.ops.js` | 1305 | 1 |
| Host 服务 | `host.service.js` / `host.lastturn.js` / `host.constants.js` | ~1050 | 3 |

**合计 15 项**：Critical 1 / Important 6 / Minor 8。

---

## 二、严重问题汇总（Critical）

### C-1: `useDispatchWiring` 引用了作用域外的 `edgesEdited`，删除最后一条边时同步直接抛错

**状态**: ⚠️ 仍存在

| 属性 | 值 |
|------|------|
| **文件** | `client.view.dispatch.js` |
| **行号** | 53-60（解构）、209；调用处在 `client.view.js:917-921`，定义在 `client.view.js:801` |
| **分类** | BUG |

`useDispatchWiring` 的依赖解构里没有 `edgesEdited`，但同步 effect 里直接读了 `edgesEdited.current`：

```js
if (bindings.length === 0 && hostBindingCount.current > 0 && !edgesEdited.current) return;
```

`edgesEdited` 是 `SplitPanel` 里的 `useRef`，没有传进 hook，hook 模块也访问不到它。当用户删掉最后一条箭头（`bindings.length === 0` 且 Host 原本有绑定）时，前两个条件为真，第三个操作数求值就抛 `ReferenceError`，后面的 `syncBindings` 不会执行。

**影响**：删除最后一条边时 Host 上的旧绑定不会被清掉，工具仍可能向已移除的目标派单；前端只能看到一次未处理异常。

**修复建议**：调用 `useDispatchWiring` 时传入 `edgesEdited`，hook 顶部解构；同步 effect 继续用 ref 读取即可（ref 不需要进依赖数组）。补一个「Host 原有绑定 → 删除最后一条边 → 空表必须同步」的回归测试。

---

## 三、重要问题汇总（Important）

### I-1: 会话列表一变化，整条任务分派派生链和画布都会重算重渲染

**状态**: ⚠️ 仍存在

| 属性 | 值 |
|------|------|
| **文件** | `client.view.js` |
| **行号** | 151-201、718-721、756-758、784-786、926-1009、1022 |
| **分类** | 性能 |

`sessionState` 是整个会话列表快照，运行中的会话每次状态、标题、投影更新都会换新对象。它同时是以下计算/渲染的依赖：

- `sessionPreviews`：遍历 `sessionState.ids` 全量重建 Map；
- `graphCards` → `graphLayout`、`pickerGroups`、`bindings`；
- `graphBoardActions`（仅因 `titleOf` 捕获了 `sessionState` 就整体换新）；
- 传给 `GraphBoard` 的 `states`、`previews`、`actions`。

多员工并行运行时，会话列表变化频率很高；即使卡片成员、边和布局都没变，也会反复重算布局并让 `GraphBoard` 的 `memo` 失效，整块画布重渲染。

**影响**：任务分派画布是常驻视图时，后台会话越活跃，画布 CPU 占用越高；悬停/拖拽/输入与后台更新叠加时可能掉帧。

**修复建议**：
1. 把 `graphLayout` 的输入收敛为「卡片 key + workspaceKey + staged + edges + 顺序」，不要把包含 title/running 的 `graphCards` 整个传进去；
2. 把 `titleOf` 改成通过 ref 读取最新索引，或拆到独立的动作对象，避免 `graphBoardActions` 因 `sessionState` 重建；
3. `sessionPreviews` 只对当前画布卡片/目标 id 计算，并复用未变化会话的 preview 对象引用；
4. 画布卡片做成 `memo(GraphCard)`，让单个会话更新只影响对应卡片。

---

### I-2: `readStates` 每次轮询都在多层嵌套扫描绑定表与审核表

**状态**: ⚠️ 仍存在

| 属性 | 值 |
|------|------|
| **文件** | `host.service.js` |
| **行号** | 481-558，重点 513-555 |
| **分类** | 性能 |

客户端每 1.5 秒调用一次 `readStates`。Host 对每个会话 id 都会：

- 遍历全部 `this.reviews` 统计 `reviewOwned` / `reviewWaiting`；
- goal complete 时再遍历全部 `this.bindings` 找反向归属；
- 再遍历自己的 targets，并对每个 target 重新 `agents.get` + `goals.get` + `classifyGoal`。

当前卡片数量下开销可接受，但上限是 200 个 id；会话和绑定增长后，复杂度接近 `O(N × (R + B × T))`，每 1.5 秒重复一次。

**影响**：卡片多、绑定多时 Host 主线程周期性占用上升，可能拖慢其他请求。

**修复建议**：一次调用内先建索引——`reviewsByOwner`、`reviewsByTarget`、`ownersByTarget`、`goalBySessionId`（惰性缓存 `agents.get`/`goals.get`/`classifyGoal`），循环里只做 O(1) 查询；`reviewOwned` 直接复用已缓存的 target 状态。

---

### I-3: 冷会话首次悬停会完整读取并回放整个会话日志

**状态**: ⚠️ 仍存在

| 属性 | 值 |
|------|------|
| **文件** | `host.service.js` |
| **行号** | 702-741（`readLatestTurn`） |
| **分类** | 性能 |

活跃会话走 `session/event` 监听缓存，速度很好；但缓存没有命中时，`readLatestTurn` 调用 `sessionQuery.observeSession(sessionId, { projectionMode: 'none' })`。对冷会话来说，`observeSession` 会读取并校验完整会话日志；历史很长的会话可能读几 MB～几十 MB，并把完整 observation 放进 sessionQuery 的冷缓存。

**影响**：第一次悬停某个冷会话时可能明显延迟；同时 Host 内存短时上升，和自动加速回收内存的目标相冲突。

**修复建议**：冷会话优先从持久化尾部读取最后一个 turn 的事件，或维护一份「最近一轮问答」的小型持久化快照；只有在尾部读不到时才回退 `observeSession`，并加并发上限/超时。客户端已有的「秒显预览、后台补全文」顺序保持不变。

---

### I-4: 悬停问答缓存放在 `SplitPanel`，一次 hover 补全文会让整个面板重渲染

**状态**: ⚠️ 仍存在

| 属性 | 值 |
|------|------|
| **文件** | `client.view.js` / `client.graph.view.js` |
| **行号** | `client.view.js:145-234`、`926-1022`；`client.graph.view.js:391-560` |
| **分类** | 框架实践 |

`fullTurns`、加载中 Set、`sessionPreviews`、`requestFullTurn` 都在 1154 行的 `SplitPanel` 里。`setFullTurns` 会重渲染整个 `SplitPanel`，并因为 `previews`、`actions` 变化让 `GraphBoard` 的 `memo` 失效；而 hover 只是画布局部交互，不应触发面板级更新。与此同时 `graphBoardActions` 的注释明确要求「动作对象必须稳定」，但依赖里包含 `sessionState`、`toggleTalker`、`requestFullTurn`，实际上每次会话更新都会换新对象。

**影响**：悬停补全文、切换说话状态、后台会话更新都会放大为整面板与整画布渲染。

**修复建议**：
1. 把悬停预览的缓存/请求/状态抽到独立 hook 或 `client.graph.preview.js`，状态只放在 `GraphBoard`（或一个 `GraphHoverPreview` 子组件）里；
2. `SplitPanel` 只保留稳定的读取入口与 `previews` 的外部 store，不因一次 hover 重渲染；
3. 把 `graphBoardActions` 的稳定部分和会话相关部分拆开，或通过 ref 读取动态数据。

---

### I-5: 画布卡片和小人图标没有按卡片隔离渲染，`GraphBoard` 已超过 800 行

**状态**: ⚠️ 仍存在

| 属性 | 值 |
|------|------|
| **文件** | `client.graph.view.js` / `client.graph.icons.js` |
| **行号** | `client.graph.view.js:391-560`、`client.graph.icons.js:113-175` |
| **分类** | 设计 |

`GraphBoard` 现在 958 行，同时承担画布、卡片、悬停预览、说话开关、右栏、弹层。`cards = cardList.map(...)` 在每次渲染时为每张卡片重新创建元素和十几个内联回调；`agentGlyph(css)` 每次也会重新构造 20 多个 SVG 节点（人物、砖块、汗滴、Z）。卡片没有独立 memo，任何一个 prop 变化就会重做全部卡片。

**影响**：卡片数量增加或会话更新频繁时，React 需要对比/重建大量 SVG 节点；也增加了后续加功能的回归面。

**修复建议**：拆出 `GraphCard`（接收单张 card + 稳定 actions）和 `GraphHoverPreview`；`agentGlyph` 可按 `css` 缓存 SVG 元素或包成 `memo`；把非卡片职责（右栏、弹层）移出 `GraphBoard`。这也符合 800 行文件规范。

---

### I-6: 远端调用与轮询有大量重复骨架，可以收敛成公共工具

**状态**: ⚠️ 仍存在

| 属性 | 值 |
|------|------|
| **文件** | `client.dispatch.js` / `client.ops.js` / `client.view.dispatch.js` |
| **行号** | `client.dispatch.js:226-250`、`client.ops.js:204-250`、`client.view.dispatch.js:117-190, 260-286` |
| **分类** | 设计 |

现在存在多套「等远端挂载 → 调方法 → 拆 `{ok,value}` → 返回失败原因」的包装：`client.dispatch.js` 的 `callDirect`，`client.ops.js` 里 `readLatestTurn` / `loadTalkers` / `setTalker` 各自手写，`readDispatchVisual` / `readDispatchStates` 又是另外两套；轮询也分别手写了 `setTimeout`、失败计数、`visibilityState` 和清理逻辑。

**影响**：新增一个任务分派 RPC 需要复制一遍错误处理和等待语义，容易出现「一个方法吞错、另一个方法打印」的不一致；轮询行为难以统一优化。

**修复建议**：抽出共享的 `callPaneRemote(method, request)`（含 `waitForService` 和统一失败结构）和一个简单的 `usePolling(fn, interval, deps)`；`client.dispatch.js` 保留纯业务逻辑，只负责请求与结果归一化。

---

## 四、次要问题汇总（Minor）

### 4.1 客户端（4 项）

| # | 文件 | 描述 |
|---|------|------|
| M-1 | `client.view.dispatch.js:202` | `edgesResolvable` 只用于 `void edgesResolvable`，是死参数，同时还在 effect 依赖里；应直接删除。 |
| M-2 | `client.view.js:151-201` | `sessionPreviews` 遍历整个 `sessionState.ids`，而不是只看画布上的卡片；会话多时白算。 |
| M-3 | `client.view.dispatch.js:270-277` | 每 1.5 秒对 `cardStates` 做 `JSON.stringify` 前后比较；状态很大时序列化本身有成本，可换成浅比较或版本号。 |
| M-4 | `client.view.js:145`、`client.view.js:227-229` | `fullTurns` 没有淘汰上限；Host 的 `this.turns` 也只限条数不限字符量。建议客户端 LRU（如 50 条）和 Host 字节预算。 |

### 4.2 质量与清理（2 项）

| # | 文件 | 描述 |
|---|------|------|
| M-5 | `client.dicts.js:144,286,448,587` | 卡片原生 `title` 已移除，`graph.stagedHint` / `graph.openFloatingHint` 已无引用，可清理。 |
| M-6 | `client.graph.view.js:391` 与 `client.view.plan.js:262-263` | 未命名卡片的 `pane.untitled` 兜底逻辑重复；可由 plan 统一产出 label，画布不再兜底。 |

### 4.3 性能与文件规范（2 项）

| # | 文件 | 描述 |
|---|------|------|
| M-7 | `client.view.js`（1154 行）、`client.graph.view.js`（958 行）、`host.service.js`（922 行） | 三个文件超过 800 行规范；本次悬停预览与完整问答又继续加在上面。应按职责拆分。 |
| M-8 | `client.view.dispatch.js:117-190` | 300ms 的视觉事件轮询在任务分派模式下也会持续跑；画布模式下通常没有可命中的 pane DOM，可确认是否应按 `mode`/`floatingPanes` 门控，或至少做空闲退避。 |

---

## 五、遗留问题状态（相对 review_1.0.0.md）

| 编号 | 旧问题 | 当前状态 |
|------|--------|----------|
| C-1 | `SplitPanel` 上帝组件 | ⚠️ 仍存在；已从 1968 行降到 1154 行，但任务分派、保存、恢复、悬停缓存仍混在一起 |
| I-2 | `GraphBoard` 混合职责 | ⚠️ 仍存在；现为 958 行，且新增悬停预览/说话开关职责 |
| I-5 | `errorText` / 等远端挂载重复 | ⚠️ 仍存在；本轮 I-6 是同一问题在任务分派链路的新表现 |

---

## 六、架构亮点

### 6.1 预览先秒显、再补全文的两段式设计

`turnOutline` 投影给出 50/120 字本地预览，`readLatestTurn` 在后台补全文并缓存；悬停首帧不等 RPC，同时又有全文。这是本轮最值得保留的取舍。

### 6.2 活跃会话事件缓存与冷会话回退分离

`index.js` 的 `session/event` 监听只折叠最新问答，不需要 UI 轮询；`host.lastturn.js` 是纯函数，容易离线测试和复用。

### 6.3 画布模型与视图分层继续成立

`client.graph.model.js` / `store.js` / `view.plan.js` 负责纯计算，React 组件只消费结果；新加 `/reorder`、`layout` 等逻辑仍然可以脱离 DOM 测试。

### 6.4 悬停浮层的事件与滚动边界处理

固定定位 + 320ms 离开宽限 + 展开期间接管 `wheel`，解决了悬浮层被裁切、滚轮穿透画布的问题；逻辑集中在一处，后续可整体抽成 `GraphHoverPreview`。

---

## 七、修复优先级排序

| 优先级 | 编号 | 问题 | 建议动作 |
|--------|------|------|----------|
| **P0 立即修复** | C-1 | `edgesEdited` 未传入 hook | 补参数 + 回归测试；否则最后一条边删不掉 |
| **P2 常规修复** | I-1 | 会话更新驱动整条画布派生链 | 收敛 memo 依赖 + 卡片 memo |
| **P2 常规修复** | I-2 | `readStates` 嵌套扫描 | 一次调用内建索引 |
| **P2 常规修复** | I-3 | 冷会话读完整日志 | 尾部读取/持久化小快照 + 并发限制 |
| **P2 常规修复** | I-4 | hover 更新升级为整面板渲染 | 预览缓存下沉到画布/独立 hook |
| **P2 常规修复** | I-5 | `GraphBoard` 过大且卡片未 memo | 拆 `GraphCard` / `GraphHoverPreview` |
| **P2 常规修复** | I-6 | 远端包装与轮询重复 | 抽公共 remote caller / polling hook |
| **P3 择机处理** | M-1 ~ M-8 | 死参数、全量扫描、序列化比较、缓存上限、死文案、重复兜底、超长文件、轮询门控 | 随下一次重构顺手处理 |

---

## 八、按分类统计

| 分类 | Critical | Important | Minor | 合计 |
|------|:--------:|:---------:|:-----:|:----:|
| BUG | 1 | 0 | 0 | **1** |
| 性能 | 0 | 3 | 4 | **7** |
| 框架实践 | 0 | 1 | 0 | **1** |
| 设计 | 0 | 2 | 0 | **2** |
| 死代码 | 0 | 0 | 2 | **2** |
| 质量 | 0 | 0 | 2 | **2** |
| **合计** | **1** | **6** | **8** | **15** |

---

## 九、结论

任务分派的核心模型分层、预览两段式、远端契约测试都比较扎实；当前最急的是 **C-1 的 `edgesEdited` 作用域 bug**，它会让「删除最后一条边」这条真实路径静默失效，应优先修掉并补测试。

性能上，单次画布逻辑并不慢，问题主要是**更新粒度过粗**：
1. 会话列表每次变化都驱动整条画布派生链和 `GraphBoard` 重渲染（I-1、I-4、I-5）；
2. Host 的 `readStates` 在固定 1.5s 轮询里重复嵌套扫描（I-2）；
3. 冷会话补全文时读取完整日志（I-3）。

建议顺序：先修 C-1（低风险、高收益），再做 I-1/I-4 的渲染粒度优化，最后做 I-2/I-3 的 Host 侧热点和 I-6 的公共工具抽取。每步都用现有 43 个契约测试 + 新增回归用例兜底。

---

## 十、修复进度（2026-12-25）

| 编号 | 状态 | 处理说明 |
|------|------|----------|
| C-1 | ✅ 已修复 | `edgesEdited` 传入 `useDispatchWiring`；新增删除最后一条边的回归测试 |
| I-1 | 🔄 部分修复 | 卡片对象复用、布局签名复用、预览对象复用、卡片状态逐项复用、`graphBoardActions` 改用 ref 读取动态索引；会话更新仍会重建 `graphCards/sessionPreviews` 数组/Map |
| I-2 | ✅ 已修复 | `readStates` 改为单次建索引；拆到 `host.service.states.js` |
| I-3 | 🔄 部分修复 | 增加并发上限 2、8 秒超时与 Host 字符预算；冷会话首次读取仍受平台接口限制需读完整日志 |
| I-4 | ✅ 已修复 | 悬停缓存/补全文/滚轮状态全部移入 `client.graph.hover.js` 的 hook；`SplitPanel` 不再因 hover 重渲染；动作对象改 ref 取动态值 |
| I-5 | ✅ 已修复 | 拆出 `client.graph.card.js`（`memo`）与 `client.graph.hover.js`；`agentGlyph` / `talkIcon` 缓存；`client.graph.view.js` 降到 655 行 |
| I-6 | ⏸ 暂不处理 | 远端包装/轮询仍有重复；本轮已先保证行为稳定，后续统一抽公共 caller |
| M-1 | ✅ 已修复 | 删除 `edgesResolvable` 死参数与依赖 |
| M-2 | ✅ 已修复 | `sessionPreviews` 只遍历 `graphCards`，并复用未变化的 preview 对象 |
| M-3 | ✅ 已修复 | 用逐卡片合并替代 `JSON.stringify` 比较，同时复用未变化状态对象 |
| M-4 | ✅ 已修复 | Host `turns` 增加 200 万字符预算；客户端 `fullTurns` 上限 50 条 |
| M-5 | ✅ 已修复 | 删除无引用的 `graph.stagedHint` / `graph.openFloatingHint` 文案 |
| M-6 | ⏸ 暂不处理 | 未命名 label 兜底仍保留两份（低风险） |
| M-7 | 🔄 部分修复 | `host.service.js` 768 行、`client.graph.view.js` 655 行已达标；`client.view.js` 仍 1137 行，后续单独拆生命周期 hook |
| M-8 | ✅ 已修复 | 任务分派模式且无浮窗时暂停 300ms 视觉事件轮询 |

验证：43 个离线契约测试全部通过，`failures=0`；新增了「删除最后一条边必须同步空绑定」回归用例。
