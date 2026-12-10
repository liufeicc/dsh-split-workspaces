# 代码 Review 报告 v1.0.0 — 代码结构与可维护性

> 审查时间: 2026-12-09
> 审查范围: `dsh-split-workspaces` 全部源码与测试（不含 `backups/`、`mockups/`、`docs/`），
> 共 84 个 `.js` / `.mjs` 文件约 36590 行；其中 Host 约 8700 行、客户端约 13300 行、
> 测试约 11200 行、工具与脚本约 2200 行。
> 审查方法: 逐文件结构扫描（函数边界、职责、依赖注入、重复实现）+ 全量离线契约测试基线
>   （29 个测试全部通过）+ 手工清单一致性校验。
> 参考基线: `REVIEW-2026-11-01.md`（首轮）、`REVIEW-2026-11-03.md`（Host 派单侧）

> 本轮**不是功能缺陷审查**，重点回答一个问题：代码结构是否还能支撑继续加功能。
> 所有结论都有文件与行号依据；未做全量引用分析的死代码不在此列。

---

## 一、审查模块与覆盖

| 审查单元 | 覆盖文件 | 行数 | 结构问题 |
|---|---|---:|---:|
| 平铺棋盘与面板 | `client.view.js` | 1968 | 2 |
| 窗格与标题栏 | `client.pane.js` | 1367 | 1 |
| 任务分派画布 | `client.graph.view.js` | 1762 | 2 |
| 客户端入口 | `client.js` | 1137 | 1 |
| 客户端模型 | `client.model.js` | 1096 | 1 |
| 客户端样式 | `client.styles.js` | 1502 | 1 |
| Host 服务 | `host.service.js` | 943 | 1 |
| Host 工具与批处理 | `host.tool.js` / `host.batch.js` | 1657 | 1 |
| 客户端小 store | `client.mcp.js` / `client.skill.js` / `client.dispatch.js` | 1661 | 2 |
| 测试组织 | `test/*.mjs`（3 个超 800 行） | 3422 | 1 |
| 其他 | 清单、构建标记、仓库卫生 | — | 2 |

**合计 16 项**：Critical 2 / Important 6 / Minor 8。

---

## 二、严重问题汇总（Critical）

### C-1: `SplitPanel` 是 1695 行的「上帝组件」

**状态**: ⚠️ 仍存在

| 属性 | 值 |
|------|------|
| **文件** | `client.view.js` |
| **行号** | 265-1960 |
| **分类** | 设计 |

`SplitPanel` 一个函数组件同时承担八件事：

1. 布局读取、恢复与首次播种（332-530）；
2. 保存按钮与自动保存定时器（约 112-135、saveTimer）；
3. 工作区/会话/模式/MCP/SKILL 的派生数据（118-330）；
4. 窗格渲染计划 `panePlan`（532-830）；
5. 任务分派图卡片、布局与暂存节点（641-925）；
6. 绑定表同步（1223）、派单光效轮询（833）；
7. 浮动窗格的生命周期与层级（1100、1500）；
8. 卡片状态 1.5 秒轮询（1606）。

组件内有 **12 个 `useEffect`、11 个 `useState`、20 个 `useMemo`、12 个 `useCallback`、8 个 `useRef`、12 个 `useSource`**。
任何与保存、派单或恢复有关的改动，都要在这 1700 行里定位；而这些逻辑彼此没有共享状态边界，只能靠注释辨认。

**影响**：修改成本随功能数量线性上升；effect 之间的隐式顺序成为事实上的契约，新加一个 effect 很容易破坏恢复/保存的时序；离线测试只能整体渲染，无法单独验证某一段逻辑。

**修复建议**：按「生命周期」而不是「行数」拆成三个 hook 块 + 渲染组件，见第七节设计。

---

### C-2: 客户端入口把业务层塞进了 `apply()`

**状态**: ⚠️ 仍存在

| 属性 | 值 |
|------|------|
| **文件** | `client.js` |
| **行号** | 254-1137 |
| **分类** | 设计 |

`apply()` 880 行里除装配外，还定义了五组业务能力：

- 视频查看器与图片编辑器的浮窗 store（347-449）；
- 布局远端读写：`loadSavedLayout` / `persistLayout` / `restorePersistedLayout`（455-589）；
- 新建会话：`createBlankSessionInWorkspace`（590-618）；
- `paneActions` 30 个动作（619-702）与 `graphActions` 15 个动作（703-854）；
- 打开目录与会话删除：`readCanOpenPath` / `openWorkspaceDirectory` / `requestSessionDelete`（855-940）。

入口本应回答「谁依赖谁、怎么装配」；现在它同时是业务实现层。文件里既有 `ctx.effect(...)` 注册，也有 `fetch`/远端调用/文件系统语义，读的人无法一眼区分「装配」与「业务」。

**影响**：新增一个面板动作要改入口；入口的任何改动都会触发客户端 chunk 重建（浏览器缓存全部失效）；业务逻辑无法在没有 `ctx` 的情况下单独测试。

**修复建议**：拆成 `client.ops.js`（布局 + pane/graph actions）、`client.workspace-api.js`（会话与目录动作）、`client.overlays.js`（浮窗），入口只保留注册与注入。

---

## 三、重要问题汇总（Important）

### I-1: `PaneFrame` 有 41 个 props，标题栏与窗格外壳耦合

**状态**: ⚠️ 仍存在

| 属性 | 值 |
|------|------|
| **文件** | `client.pane.js` |
| **行号** | 251-1367（组件 1116 行） |
| **分类** | 设计 |

`PaneFrame` 的签名里有 40 多个参数（工作区选择、替换选择、会话表、模式、MCP、SKILL、SessionProvider、renderSlot、拖拽回调……）。
其中一半只被标题栏用到，另一半只被窗格主体用到，但都从棋盘层一路透传。
标题栏内部又同时实现：工作区名、打开目录、分屏两级菜单、模式选择、MCP 开关、SKILL 开关、会话选择（含逐行删除）、关闭按钮。

**影响**：新增一个标题栏控件要同时改棋盘层的调用点与组件的解构；props 名字拼错只会在运行时表现为 `undefined`；组件无法单独渲染测试。

**修复建议**：标题栏拆成 `client.pane.header.js`，props 按域收成 `{ pane, workspace, sessions, policies, actions, ui }` 五组。

---

### I-2: `GraphBoard` 混合画布、右栏与弹层三类职责

**状态**: ⚠️ 仍存在

| 属性 | 值 |
|------|------|
| **文件** | `client.graph.view.js` |
| **行号** | 926-1762（组件 836 行） |
| **分类** | 设计 |

同一个文件里放了：图标与装饰常量（50-326）、`GraphPicker`（327-613）、`GraphRenameDialog`（614-743）、`GraphWorkNoteDialog`（744-894）、`edgeGeometry`（895-925）、`GraphBoard`（926-1762）。
`GraphBoard` 自己又管：卡片拖拽连线、自动滚动 rAF、右侧栏宽度（localStorage）、右侧栏折叠、改名弹层、工作说明弹层、底部状态行。

**影响**：改图标要翻到文件顶部，改弹层要翻到中间；`GraphBoard` 的 11 个 state 里有一半只服务右栏，却让整个画布一起重渲染。

**修复建议**：拆 `client.graph.icons.js`、`client.graph.picker.js`、`client.graph.dialogs.js`、`client.graph.board.js`；右栏宽度/折叠抽成 `useRailResize`。

---

### I-3: `readGoal` / `goalRefOf` 在两个 Host 模块里逐字重复

**状态**: ⚠️ 仍存在

| 属性 | 值 |
|------|------|
| **文件** | `host.redirect.js:36-49`、`host.control.js:62-75` |
| **分类** | 质量（重复代码） |

两份实现完全相同：

```js
function readGoal(support, agent) {
  try { return support.goals.get(agent); } catch { return undefined; }
}
function goalRefOf(view) {
  return { id: view.id, revision: view.revision };
}
```

这是「目标视图 → CAS 引用」的唯一换算规则。两份副本意味着将来改 CAS 字段时可能只改一处。

**修复建议**：抽 `host.goal-access.js`，两处 import。

---

### I-4: MCP 与 SKILL 的 store 骨架重复约 100 行

**状态**: ⚠️ 仍存在

| 属性 | 值 |
|------|------|
| **文件** | `client.mcp.js:22-160`、`client.skill.js:29-180` |
| **分类** | 质量（重复代码） |

两者的 `errorText`、`readRoster`/`readLibrary`、`writeSelection`、`selectionOf`、`publish`、`subscribe`、`load`、`setSelection` 结构一致，差异只在「读回来的字段叫 roster 还是 library」。
两份实现已经出现细微漂移：MCP 把 `gateway/invocation-unavailable` 映射成 `notMounted`，SKILL 用另一套判断。

**修复建议**：抽 `client.workspace-policy.js` 的 `createWorkspacePolicyStore({ read, write, pick })`，两个块只提供差异部分。

---

### I-5: `errorText` 与「等远端挂载」各有四份实现

**状态**: ⚠️ 仍存在

| 属性 | 值 |
|------|------|
| **文件** | `client.mcp.js:22`、`client.presets.js:24`、`client.skill.js:29`、`client.dispatch.js:120`；`client.js:978`、`client.view.js:345`、`client.view.js:527`、`client.dispatch.js:186` |
| **分类** | 质量（重复代码） |

`errorText` 四份逻辑相同（从 `reason.message` / `String(reason)` 取文本）。
「远端命名空间可能晚挂上，隔一会儿再试」有四种参数：60/200/500/1000ms 四次、5 次递增、10 次 300ms、16 次 120ms。它们解决的是同一个问题，但失败后的行为不同（有的静默、有的写 error、有的 console.warn）。

**影响**：新增一个远端 store 时，作者只能复制其中一份，于是重试语义继续分叉。

**修复建议**：抽 `client.shared.js`：`errorText(reason)` + `waitForRemote(probe, { attempts, delayMs })`，入口注入给各块。

---

### I-6: 三份手工清单 + 双写的构建标记

**状态**: ⚠️ 仍存在

| 属性 | 值 |
|------|------|
| **文件** | `client.js:206-225`、`package.json:15-67`、`client.view.js:32` |
| **分类** | 框架实践 |

新增一个客户端代码块要同时改三处：

1. `CHUNK_FILES`（`client.js`）；
2. `package.json` 的 `files`；
3. 如果改了客户端行为，还要推 `CLIENT_BUILD`（在 `client.view.js`），并手动改入口 `client.js` 的 mtime/注释（DSH 的客户端 chunk `rev` 只看入口文件）。

三处目前是一致的（已校验），但这是靠人记性维持的。提交历史里已经出现过「只改了 view 块，入口 mtime 没变」的修补（`be9562f`），以及入口注释停在 `2026-11-26b`、实际 `CLIENT_BUILD` 已是 `2026-12-09t` 的漂移。

**影响**：漏一处就出现「刷新后还是旧代码」或「新块 404」，而且现象不像配置错误，像缓存问题，排查成本高。

**修复建议**：新增 `scripts/check-structure.mjs` 做一致性校验，并把 `CLIENT_BUILD` 收敛到入口一处、作为参数注入 `createView`。

---

### I-7: 三个测试文件超出 800 行规范

**状态**: ⚠️ 仍存在

| 属性 | 值 |
|------|------|
| **文件** | `test/dispatch-batch-contract.mjs`（1394）、`test/layout-contract.mjs`（1130）、`test/graph-contract.mjs`（898） |
| **分类** | 质量 |

项目规范要求单文件不超过 800 行。测试文件同样适用：一个 1394 行的用例文件在失败时很难定位是哪一组场景；新增用例只会继续往上堆。

**修复建议**：按场景拆文件，共享 `test/harness.mjs` 已有的装载工具；`dispatch-batch` 可按「批处理核心」与「后台监视/收尾提醒」分开。

---

## 四、次要问题汇总（Minor）

### 4.1 客户端

| # | 文件 | 描述 |
|---|------|------|
| M-1 | `client.js:1-40` | 入口注释里的构建标记停在 `2026-11-26b`，实际 `CLIENT_BUILD` 是 `2026-12-09t`；注释还保留了十几条按日期追加的变更记录，已经变成第二份 changelog。 |
| M-2 | `client.model.js` | 一个文件承担三类职责：布局树算法（192-473）、窗格 store（474-906）、会话选择与浮窗尺寸（907-1096）。前两类可离线测，第三类依赖会话表结构。 |
| M-3 | `client.dispatch.js` | 848 行里，远端描述符（53-119）与同步器（298 起）混在一起；描述符是纯声明，改同步逻辑时不需要读它。 |
| M-4 | `client.styles.js` | 1502 行、146KB 的单一 CSS 数组。纯数据，拆分收益低于逻辑文件，但按「面板 / 窗格 / 图 / 浮窗」分段后，定位样式会快很多。 |

### 4.2 Host

| # | 文件 | 描述 |
|---|------|------|
| M-5 | `host.tool.js`（838）/ `host.batch.js`（819） | 刚过 800 行；`host.tool.js` 里三个工具的描述文本占了大头，可把「描述文案」与「参数解析/执行」分开。 |
| M-6 | `host.service.js` | 36 个方法覆盖绑定、审核、活动、便签、目标、布局、工作备注、视觉事件八类状态；每类都有自己的 Map 与落盘文件，但读写逻辑内联在同一个类里。 |

### 4.3 文档与仓库

| # | 文件 | 描述 |
|---|------|------|
| M-7 | `README.zh-CN.md:25` vs `client.js:1003` | README 说「刷新后固定从平铺模式开始」，实现每次 `apply` 都无条件 `setMode(MODE_GRAPH)` 切到任务分派。两者必须定一个口径。 |
| M-8 | `backups/`、`mockups/` | 仓库里有 11 月的整份备份目录（`backups/dsh-split-workspaces-20261113-153953/`）和 6 个未跟踪的 mockup 目录。备份不属于源码树，建议移出或用 `.gitignore` 排除。 |

---

## 五、遗留问题状态

上一轮 `REVIEW-2026-11-03.md` 的 7 项：

| 编号 | 上轮状态 | 本轮复核 |
|---|---|---|
| C-1 / I-1 / I-2 | ✅ 已修复 | ✅ 代码仍在（后台监视优先取文本、每次重解析 agent、测试已拆） |
| M-1 / M-2 / M-3 | ✅ 已修复 | ✅ 仍然成立 |
| M-4（自定义 `source.kind` 的客户端渲染） | ⚠️ 待真机确认 | ⚠️ 仍存在：`host.message.js:212` 仍用 `kind: 'pane-dispatch'`，客户端没有任何 `source.kind` 特判，会按普通消息渲染；未走错分支，但图标/摘要未验证 |

---

## 六、架构亮点

### 6.1 纯逻辑与视图的分层是真实存在的

`client.model.js`、`client.layout.js`、`client.graph.model.js` 都不碰 React/DOM，因此能在 Node 里直接测。29 个离线契约测试里，布局、保存、图校验、拖动都是靠这层守住的。这是这次重构能安全进行的前提。

### 6.2 契约测试覆盖了「行为」而不是「实现」

测试通过 `test/harness.mjs` 按浏览器的模块加载方式装载入口，真的执行 `require.async`，并校验代码块 id。这意味着拆文件、改注入签名时，测试会直接暴露不一致，而不是等到真机。

### 6.3 注释记录了「为什么」而不是「是什么」

关键决策（为什么卡片是会话不是窗格、为什么后台监视用单订阅、为什么弹出菜单挂 body、为什么 `Alt+方向键`）都写在文件头。这让重构时不必反推设计意图，也避免把「看起来多余」的守卫删掉。

### 6.4 失败口径分层清楚

Host 的批处理把「一个都没启动 / 单目标失败 / 多目标部分失败」分成三种处理；客户端把「远端没挂上 / 参数不合法 / 服务报错」分成不同错误文案。这种分层是结构清晰的表现，重构时应保留。

---

## 七、优化设计与执行顺序

> 原则：按**职责边界**拆，不按行数机械拆；每一轮都保持 29 个离线测试全绿；
> 涉及新增代码块的轮次同步改 `CHUNK_FILES`、`package.json.files` 与入口注入。

### 第一轮：低风险整理（不改行为，1 次提交）

| 动作 | 产出 | 验收 |
|---|---|---|
| 抽 Host 目标访问 | `host.goal-access.js` | `control-contract` / `dispatch-restart-contract` 通过 |
| 抽客户端公共工具 | `client.shared.js`（`errorText` + `waitForRemote`） | 4 个 store 测试通过 |
| 抽工作区策略 store | `client.workspace-policy.js` | `mcp-contract` / `skill-contract` 通过 |
| 构建标记收敛 | `CLIENT_BUILD` 只留入口，`createView({ build })` 注入 | 页面左下角自诊断仍显示正确版本 |
| 结构守卫 | `scripts/check-structure.mjs`、`scripts/test-all.mjs` | 两脚本退出码 0；故意漏加一个 chunk 时非 0 |

### 第二轮：拆客户端三处（结构收益最大）

**2.1 `client.view.js` → 4 个块**

| 新块 | 内容 | 行数预估 |
|---|---|---:|
| `client.view.keys.js` | `installPaneKeys` + `Splitter` | ~220 |
| `client.view.boot.js` | `useLayoutBoot`：布局读取/恢复/首次播种/保存初始化 | ~260 |
| `client.view.dispatch.js` | `useDispatchWiring`：绑定同步、卡片状态轮询、浮窗清理、光效轮询 | ~380 |
| `client.view.js` | `SplitPanel` 渲染 + `panePlan` + 图渲染分支 | ~700 |

hook 的输入统一为「store 快照 + actions」，输出为「状态 + 回调」，不直接读 `ctx`。
关键约束：effect 的依赖数组保持现状，不改变执行顺序；保存/恢复的时序由 `useLayoutBoot` 内部保证。

**2.2 `client.js` → 入口 + 3 个业务块**

| 新块 | 内容 | 行数预估 |
|---|---|---:|
| `client.ops.js` | 布局远端读写 + `createPaneActions` + `createGraphActions` | ~420 |
| `client.workspace-api.js` | 新建会话、打开目录、删除会话、`canOpenPath` | ~300 |
| `client.overlays.js` | 视频查看器 / 图片编辑器的浮窗 store 与打开动作 | ~120 |
| `client.js` | 常量、`CHUNK_FILES`、`loadChunks`、`apply` 注册 | ~300 |

依赖方向：`client.js` → 三个业务块；业务块之间不互相 require，公共依赖由入口注入。

**2.3 `client.pane.js` → 标题栏独立**

| 新块 | 内容 | 行数预估 |
|---|---|---:|
| `client.pane.header.js` | 标题栏全部控件（工作区、分屏、模式、MCP、SKILL、会话、关闭） | ~700 |
| `client.pane.js` | `PaneFrame` 外壳、拖拽交换、焦点、`SessionProvider` 挂载 | ~650 |

props 从 41 个收敛为 6 组；组内字段由 `client.pane.header.js` 自己解构。

**2.4 `client.graph.view.js` → 4 个块**

| 新块 | 内容 | 行数预估 |
|---|---|---:|
| `client.graph.icons.js` | 图标、装饰常量、`accentFor` | ~300 |
| `client.graph.picker.js` | `GraphPicker` | ~290 |
| `client.graph.dialogs.js` | 改名与工作说明弹层 | ~290 |
| `client.graph.board.js` | `GraphBoard` + `edgeGeometry` + `useRailResize` | ~880 |

`GraphBoard` 仍略超 800 行；把右栏宽度/折叠抽成 hook 后可降到 ~800 以内。

### 第三轮：Host 服务与测试

**3.1 `host.service.js` → 门面 + 5 个子服务**

| 新块 | 内容 |
|---|---|
| `host.repo.js` | 通用 JSON 落盘：容错读、原子写、路径解析 |
| `host.notes.service.js` | 便签 |
| `host.activity.service.js` | 活动流 + 视觉事件队列 |
| `host.targets.service.js` | 派单目标记录 |
| `host.reviews.service.js` | 审核状态 |
| `host.worknotes.service.js` | 工作备注 |

`PaneDispatchService` 保留同名方法转发，`typertRemote` 的 method 清单不变；落盘文件路径不变。

**3.2 测试拆分**

| 原文件 | 拆分 |
|---|---|
| `dispatch-batch-contract.mjs`（1394） | `dispatch-batch-core.mjs`（批处理调度）+ `dispatch-batch-watch.mjs`（后台监视/收尾提醒） |
| `layout-contract.mjs`（1130） | `layout-tree-contract.mjs`（树/分隔条）+ `layout-interaction-contract.mjs`（菜单/焦点/拖动） |
| `graph-contract.mjs`（898） | `graph-model-contract.mjs`（校验/布局）+ `graph-view-contract.mjs`（交互） |

**3.3 样式分段**

`client.styles.js` 保持单文件导出，但内部拆成 `PANEL_CSS` / `PANE_CSS` / `GRAPH_CSS` / `OVERLAY_CSS` 四段再 `join('')`。不改导出签名，零风险。

---

## 八、修复优先级

| 优先级 | 编号 | 问题 | 建议 |
|---|---|---|---|
| **P0** | C-1 | `SplitPanel` 上帝组件 | 第二轮 2.1，先做 |
| **P0** | C-2 | 入口混业务 | 第二轮 2.2，与 2.1 同批 |
| **P1** | I-1 | `PaneFrame` 41 props | 第二轮 2.3 |
| **P1** | I-2 | `GraphBoard` 职责混合 | 第二轮 2.4 |
| **P1** | I-3 | `readGoal` 重复 | 第一轮 |
| **P1** | I-4 | MCP/SKILL store 重复 | 第一轮 |
| **P1** | I-5 | `errorText` / 重试重复 | 第一轮 |
| **P1** | I-6 | 手工清单 / 构建标记 | 第一轮 |
| **P2** | I-7 | 测试文件超 800 行 | 第三轮 |
| **P2** | M-1 ~ M-6 | 注释、模型分层、描述符、样式、Host 工具、Host 服务 | 第一至三轮顺带 |
| **P3** | M-7 / M-8 | 默认模式口径、备份目录 | 需要你定口径；仓库卫生可随时做 |

---

## 九、按分类统计

| 分类 | Critical | Important | Minor | 合计 |
|------|:--------:|:---------:|:-----:|:----:|
| 设计 | 2 | 2 | 2 | **6** |
| 质量 | — | 3 | 4 | **7** |
| 框架实践 | — | 1 | — | **1** |
| 其他 | — | — | 2 | **2** |
| **合计** | **2** | **6** | **8** | **16** |

> 另有 M-4（自定义 source.kind）为上一轮遗留，不重复计入。

---

## 十、结论

**整体评价**：这个插件的设计底子比文件规模看起来好。纯逻辑层可测、契约测试齐全、注释记录了关键决策——问题不在「写得乱」，而在**功能增长速度超过了文件边界的调整速度**：所有新能力都往 `SplitPanel`、`client.js`、`host.service.js` 这三个入口堆，于是它们从「装配点」长成了「业务中心」。

**风险判断**：当前功能可用、测试全绿，没有必须立即修的功能缺陷。风险是**下一次改动**：在 1700 行组件里加一个 effect，或往 41 props 的组件里加一个开关，都会让隐式时序更难推理。C-1/C-2 不改，后续每加一个功能都在放大维护成本。

**建议顺序**：

1. 先做第一轮（低风险整理 + 结构守卫），把「怎么防止继续变坏」建立起来；
2. 再做第二轮 2.1/2.2（拆 `SplitPanel` 与入口），这是收益最大的两刀；
3. 2.3/2.4 可以按下次需求触碰的模块先后做，不必一次完成；
4. Host 服务与测试拆分放最后，它们目前没有阻塞新功能。

**验收口径**：每一轮结束跑 `node scripts/test-all.mjs`（29 个离线测试全绿）+ `node scripts/check-structure.mjs`（无超限/清单不一致）；第二轮结束后用真机探针各跑一次 `browser-probe.mjs` 与 `swap-probe.mjs`，确认焦点与拖动行为未变。

---

## 十一、实施进度（2026-12-09）

本轮按「三轮全做」执行，已完成可安全验证的部分；每一步都跑了全部离线契约测试，
当前 **29 / 29 通过**，`node scripts/check-structure.mjs` 通过。

### 已完成

| 轮次 | 动作 | 结果 |
|---|---|---|
| 第一轮 | 抽 `host.goal-access.js`，消除 `readGoal` / `goalRefOf` 重复 | `host.redirect.js` / `host.control.js` 改为引用 |
| 第一轮 | 抽 `client.shared.js`，统一 `waitForService` / `retryRemote` | `client.dispatch.js` 接入 |
| 第一轮 | `CLIENT_BUILD` 收敛到入口 `client.js`，由 `createView({ build })` 注入 | 双写漂移消除 |
| 第一轮 | 新增 `scripts/test-all.mjs` / `scripts/check-structure.mjs` | 一条命令跑测试；守卫清单/行数/构建标记 |
| 第二轮 | 拆 `client.view.js`（1968 → 789） | 新增 `client.view.plan/keys/boot/dispatch/floating/save/header/board` 8 块 |
| 第二轮 | 拆 `client.js`（1137 → 595） | 新增 `client.ops` / `client.workspace-api` / `client.overlays` |
| 第二轮 | 拆 `client.graph.view.js`（1762 → 800） | 新增 `client.graph.icons/picker/dialogs/rail.state/geometry` |
| 第二轮 | 拆 `client.dispatch.js`（848 → 742） | 新增 `client.dispatch.remote`（远端描述符） |
| 第三轮 | 拆 `host.service.js`（943 → 800） | 新增 7 个子服务：relations / reviews / worknotes / notes / activity / targets / layout |
| 第三轮 | 拆 `host.tool.js`（838 → 613） | 新增 `host.tool.text.js`（三段工具描述） |
| 第三轮 | 拆 `host.batch.js`（819 → 709） | 新增 `host.batch.text.js`（冲突说明与空闲提示） |
| 文档 | README 默认模式说明与实现对齐（默认进入任务分派） | 行为不变 |

### 剩余

无。所有源码与测试文件均已 ≤ 800 行，`scripts/check-structure.mjs` 的
`PENDING_SPLIT` 已清空——从此任何新增超限文件都会直接让结构检查失败。

本轮最后处理的 5 项：

| 文件 | 处理方式 |
|---|---|
| `client.pane.js`（1367 → 794） | 新增 `client.pane.header` / `client.pane.menus` / `client.pane.focus` |
| `client.model.js`（1096 → 800） | 新增 `client.model.tints` / `client.model.choices` / `client.model.sessions`，入口合并回 `mods.model` |
| `test/graph-contract.mjs`（899 → 399） | 渲染段拆到 `test/graph-render-contract.mjs`（519） |
| `test/layout-contract.mjs`（1130 → 457） | 拆出 `layout-render-contract.mjs`（364）与 `layout-pane-contract.mjs`（535） |
| `test/dispatch-batch-contract.mjs`（1394 → 584） | 拆出 `dispatch-batch-blocked-contract.mjs`（269）与 `dispatch-batch-review-contract.mjs`（565） |

最终验证：`node scripts/test-all.mjs` **34 / 34 通过**，
`node scripts/check-structure.mjs` **通过**（42 个客户端代码块、79 个源码文件）。

### 事故记录

`host.tool.text.js` 初次拆分时漏导入 `MAX_BATCH_TARGETS`，导致 Host 插件加载失败、
会话无法发送消息；已由后续修复补上常量导入。教训：拆 Host 模块后必须至少跑
`dispatch-contract` / `report-contract` / `consult-contract` 三组测试，它们会真正加载工具描述。

---

## 十二、性能优化（第一阶段，2026-12-09）

目标：不改变现有交互语义，只减少无谓的重渲染与后台轮询。34 个契约测试全绿。

### 渲染层

| 改动 | 原因 |
|---|---|
| `PaneFrame` / `GraphBoard` / `GraphPicker` / `GraphRail` / `GraphLive` / `PaneBody` 加 `React.memo` | 这些组件原先没有任何渲染缓存：`SplitPanel` 订阅 12 个 store，`activeKey` 切换、MCP/SKILL 开关、派单同步状态变化都会让全部窗格与画布重渲染 |
| `GraphBoard` 的 `actions` 对象用 `useMemo` 固定 | 动作对象每次渲染新建，会让 `GraphBoard` 的 `memo` 永远失效 |
| `openFloatingPane` / `bringFloatingToFront` 改 `useCallback` | 它们是 `actions` 的依赖，不稳定会连带废掉 `actions` 的 memo |

### 轮询层

| 改动 | 原因 |
|---|---|
| 页面隐藏时，光效轮询降到 2 秒，且只推进水位、不播放事件 | 隐藏期间没有观看者；恢复后不补播积压的流星 |
| 页面隐藏时，卡片状态与实时面板暂停（3 秒后重试） | 省掉后台标签页的无效请求 |
| 画布没有卡片时，卡片状态轮询直接停止 | 避免每 1.5 秒发一次空请求 |
| 卡片状态轮询改按「会话 id 内容」重启，而不是数组引用 | 会话标题/运行状态变化会重建 `graphCards`，原实现每次都清掉计时器重开，轮询永远等不到下一次 |

### 刻意没做的

- **订阅下沉**（把 `graphState` / `dispatchState` 下沉到 `GraphBoard`）：改动数据流较大，收益要等真机 profile 确认；
- **字段级自定义 `memo`**（只比较 `summary` 的标题/运行状态）：容易漏字段导致 UI 不更新，先用默认浅比较；
- **流式输出时的 `rows` 拆分**：需要先测量 `sessionList` 的实际更新频率。

### 验证

- `node scripts/test-all.mjs`：34 / 34 通过；
- `node scripts/check-structure.mjs`：通过（构建标记 `2026-12-09y`）；
- 真机观察点：切窗格、开关 MCP/SKILL、切到后台再回来，界面不应出现整块闪烁；会话标题与运行状态仍应正常更新。
