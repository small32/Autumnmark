# 选项卡栏（Tab Bar）自适应显隐设计文档与实现思路

## 1. 背景与问题

在桌面端编辑器的历史演进中，选项卡栏显隐曾面临两难：

1. **无条件自动显示（旧逻辑）**：打开新文件或新建标签页时直接强制 `showTabBar = true`，导致即使用户手动隐藏了选项卡栏，打开新文件时又会被强行弹出来（对应 Issue `#5581`）。
2. **完全手动控制（`#5907` 修复后现状）**：移除全部自动显示逻辑后，默认 `tabBar.visible = false`，用户打开多个文件时顶部不会显示选项卡栏，难以感知和切换已打开的多文档。
3. **简单布尔标记 `hiddenByUser` 的缺陷**：
   - 若仅在打开多文件时将 `visible` 改为 `true`、在手动隐藏时记录 `hiddenByUser = true`，会出现两个体验问题：
     1. 从多文件关闭回单文件时，选项卡栏不会自动收起，且 `visible: true` 会被持久化到下次启动（导致重启后只开了 1 个文件却依然显示选项卡栏）。
     2. 一旦用户手动操作过一次开关，就只能在“永久隐藏”和“永久显示”两种状态间切换，**再也无法回到“单文件隐藏、多文件自动显示”的自动模式**。

因此，需要一套**不增加额外设置项、兼容现有二态菜单与快捷键、同时支持自动显隐与用户手动覆盖且具备自然回归出口**的机制。

---

## 2. 设计目标

- **默认自适应（`auto`）**：
  - 打开 `<= 1` 个普通文档时自动隐藏选项卡栏，保持简洁界面；
  - 打开 `>= 2` 个文档（或切换到 `.excalidraw` 绘图标签）时自动显示选项卡栏；
  - 从多文档关闭回 `<= 1` 个普通文档时自动收起选项卡栏。
- **尊重用户手动覆盖**：
  - 在多文档场景下手动隐藏选项卡栏后，进入持久的 `hidden` 覆盖态，后续继续打开文件、新建标签、关闭后重开多文件，或在 `restoreLayoutState: true` 下重启恢复，都不会自动弹出。
  - 在单文档场景下手动显示选项卡栏后，进入持久的 `visible` 覆盖态，单文档下也保持常驻显示。
- **对称双出口，随时可逆**：
  - 复用现有 `视图 -> 选项卡栏`（Windows/Linux: `Ctrl+Shift+B`，macOS: `Command+Option+B`），不新增偏好设置项与菜单结构。
  - 任何覆盖态都有与自动规则完全一致的直观出口，误按一次快捷键再按一次即可无损复原。
- **向下兼容**：兼容已有 `application-state.json`（`schemaVersion: 1`）与测试夹具的显式布局注入（`mt::set-view-layout`）。

---

## 3. 核心状态机设计（对称三态模型）

### 3.1 概念定义

- **持久化模式** `TabBarMode`：
  ```ts
  export type TabBarMode = 'auto' | 'visible' | 'hidden'
  ```
- **自然显隐条件** `autoVisible`（纯推导，不持久化）：
  ```ts
  autoVisible = tabs.length > 1 || isCurrentDrawing
  ```
- **实际显示状态** `showTabBar`（纯推导）：
  ```ts
  showTabBar =
    tabBarMode === 'auto'
      ? autoVisible
      : tabBarMode === 'visible'
  ```

### 3.2 手动切换核心规则（对称回归公式）

当用户通过菜单、命令面板或快捷键触发 `TOGGLE_LAYOUT_ENTRY('showTabBar')` 时：

```ts
const nextVisible = !showTabBar
const nextMode: TabBarMode =
  nextVisible === autoVisible
    ? 'auto'
    : nextVisible
      ? 'visible'
      : 'hidden'
```

> **核心思想**：用户手动切换后的目标显隐，只要与当前场景的自动规则（`autoVisible`）**一致**，即回归 `auto`；与自动规则**相反**，即进入对应的手动覆盖态（`visible` 或 `hidden`）。

### 3.3 完整状态流转表

| 当前场景（`autoVisible`） | 当前实际显示 | 用户手动操作 | 新模式（持久化） | 实际行为与后续表现 |
| --- | --- | --- | --- | --- |
| 单文件（`false`） | 隐藏（`auto` / `hidden`） | 点击**显示**（与自动相反） | `visible` | 立即显示；关闭/重启仍常驻显示 |
| 单文件（`false`） | 显示（`visible`） | 点击**隐藏**（与自动一致） | **`auto`** | 立即隐藏；**恢复自动**，再开第 2 个文件时自动显示 |
| 多文件（`true`） | 显示（`auto` / `visible`） | 点击**隐藏**（与自动相反） | `hidden` | 立即隐藏；开新文件 / 关完重开 / 重启都不再自动弹出 |
| 多文件（`true`） | 隐藏（`hidden`） | 点击**显示**（与自动一致） | **`auto`** | 立即显示；**恢复自动**，关回单文件时自动收起 |

### 3.4 状态流转图

```mermaid
stateDiagram-v2
  [*] --> auto: 默认初始化

  state auto {
    [*] --> auto_hidden: "autoVisible = false (<= 1 文件)"
    auto_hidden --> auto_visible: "打开多文件 / 绘图标签"
    auto_visible --> auto_hidden: "关闭回单文件"
  }

  auto --> visible: "单文件时手动显示"
  auto --> hidden: "多文件时手动隐藏"

  visible --> auto: "单文件时手动隐藏 (回归出口 1)"
  visible --> hidden: "多文件时手动隐藏"

  hidden --> auto: "多文件时手动显示 (回归出口 2)"
  hidden --> visible: "单文件时手动显示"
```

### 3.5 双出口与可逆性验证

- **误操作完全可逆**：
  - 单文件（`auto`，隐藏）→ 按一次 `Ctrl+Shift+B`（`visible`，显示）→ 再按一次（`auto`，隐藏）。
  - 多文件（`auto`，显示）→ 按一次 `Ctrl+Shift+B`（`hidden`，隐藏）→ 再按一次（`auto`，显示）。
- **旧配置自然回归**：
  - 升级前若 `application-state.json` 保存了 `tabBar: { visible: true }`，在单文件下点一次隐藏即可直接回归 `auto`，不再永久滞留在“单文件常驻选项卡栏”状态。

---

## 4. 持久化数据结构与兼容性设计

### 4.1 类型定义

文件：`packages/desktop/src/shared/types/applicationState.ts`

```ts
export type TabBarMode = 'auto' | 'visible' | 'hidden'

export interface WindowLayoutState {
  sidebar: {
    visible: boolean
    activeView: 'files' | 'outline' | 'search' | 'documentChat'
    preferredWidthPx: number
    openedFiles: { expanded: boolean; preferredHeightPx: number }
  }
  tabBar: {
    // Retains last effective visibility for backward-compatible state inspection.
    visible: boolean
    // Omit or 'auto' for automatic single/multi-tab visibility; 'visible'/'hidden' lock manual overrides.
    mode?: TabBarMode
  }
  modes: { sourceCode: boolean; focus: boolean; typewriter: boolean }
}
```

### 4.2 默认布局

文件：`packages/desktop/src/shared/applicationState/defaults.ts`

```ts
tabBar: { visible: false }
```

约定 `mode` 缺省等价于 `'auto'`，保证 `createDefaultLayout()` 与现有单测快照结构保持简洁一致。

### 4.3 序列化与旧数据解析（`codec.ts`）

文件：`packages/desktop/src/main/applicationState/codec.ts`

解析 `value.tabBar` 时的归一规则：

| 磁盘输入 | 解析结果 | 说明 |
| --- | --- | --- |
| `{ visible: false }`（旧默认） | `{ visible: false }`（即 `auto`） | 旧默认行为无缝升级为自动模式 |
| `{ visible: true }`（旧显式开启） | `{ visible: true, mode: 'visible' }` | 保留老用户原有开启状态；单文件隐藏一次即可回归 `auto` |
| `{ visible: false, hiddenByUser: true }`（过渡版） | `{ visible: false, mode: 'hidden' }` | 兼容过渡字段，自动迁移为 `mode: 'hidden'` |
| `{ visible: ..., mode: 'auto' }` | `{ visible: false }` | 归一化为标准默认形态，不把瞬时 `visible` 错当手动锁定 |
| `{ visible: ..., mode: 'visible' }` | `{ visible: true, mode: 'visible' }` | 修正可能冲突的 `visible` |
| `{ visible: ..., mode: 'hidden' }` | `{ visible: false, mode: 'hidden' }` | 修正可能冲突的 `visible` |

### 4.4 `CAPTURE_WINDOW_LAYOUT()` 输出

- `tabBarMode === 'auto'` → `{ visible: false }`（只表达默认自动态；不把自动展开后的瞬时 `true` 持久化为手动锁定）
- `tabBarMode === 'visible'` → `{ visible: true, mode: 'visible' }`
- `tabBarMode === 'hidden'` → `{ visible: false, mode: 'hidden' }`

> **关键点**：`auto` 模式下持久化为 `{ visible: false }`（省略 `mode` 或 `mode: 'auto'`），这样即便在多文件时退出，下次恢复如果只剩 1 个文件（例如 `restoreEditors: false` 只恢复了 1 个未保存草稿），也会按 `auto` 保持隐藏，彻底杜绝“单文件恢复却冒出选项卡栏”。

### 4.5 多窗口与工作区记忆复用

`workspaceRecents.ts`（`rememberWindowContext`）与 `checkpointService.ts` 对 `WindowLayoutState` 均为 `structuredClone` 透传，因此 `tabBar.mode` 会自动跟随：
- 活动窗口快照（`session.windows`）
- 最后一个关闭窗口回退（`session.lastWindow`）
- 最近工作区缓存（`recentWorkspaces`）
- 最近空窗口布局（`recentEmptyWindowLayout`）

无需额外修改主进程存储逻辑。

---

## 5. 各模块实现思路

### 5.1 布局 Store：`packages/desktop/src/renderer/src/store/layout.ts`

保持 `layout` Store 与 `editor` Store 解耦（不反向导入 `useEditorStore`，避免循环依赖和单测耦合）：

1. **内部状态**：
   - `tabBarMode = ref<TabBarMode>(resolveTabBarMode(defaultLayout.tabBar))`
   - `autoTabBarVisible = ref(false)`（由外部同步当前文档数 / 绘图态）
   - `showTabBar = computed(() => tabBarMode.value === 'auto' ? autoTabBarVisible.value : tabBarMode.value === 'visible')`
2. **模式解析辅助函数** `resolveTabBarMode(tabBar: WindowLayoutState['tabBar']): TabBarMode`：
   - 若 `tabBar.mode` 为 `'auto' | 'visible' | 'hidden'`，直接返回；
   - 否则若 `tabBar.visible === true`，返回 `'visible'`；
   - 否则返回 `'auto'`。
3. **方法职责划分**：
   - `SET_AUTO_TAB_BAR_VISIBLE(visible: boolean): void`
     - 仅更新 `autoTabBarVisible.value = visible`。
     - **不修改 `tabBarMode`**，也**不触发**布局持久化回调 `changed?.()`（因为 `auto` 模式下随文件数量变化属于派生表现，不是用户布局偏好变更）。
   - `TOGGLE_LAYOUT_ENTRY('showTabBar')`
     - 按对称公式计算并写入 `tabBarMode.value`：
       ```ts
       const nextVisible = !showTabBar.value
       tabBarMode.value = nextVisible === autoTabBarVisible.value
         ? 'auto'
         : nextVisible
           ? 'visible'
           : 'hidden'
       ```
   - `SET_LAYOUT({ showTabBar })`
     - 供 `mt::set-view-layout` IPC 与测试夹具（如 `windowLayout: { showTabBar: true / false }`）显式强制指定显隐：
       ```ts
       if (layout.showTabBar !== undefined) {
         tabBarMode.value = layout.showTabBar ? 'visible' : 'hidden'
       }
       ```
     - 这样显式要求显示/隐藏的测试夹具具有确定性，不会被 `auto` 规则意外覆盖。
   - `INITIALIZE_WINDOW_LAYOUT(layout, onChange)`
     - 恢复 `tabBarMode.value = resolveTabBarMode(state.tabBar)`。
4. **副作用监听**：
   - 持久化监听 `watch(...)` 监听 `tabBarMode.value`（替代原先监听 `showTabBar.value`），确保仅在模式真正变化时调度 checkpoint。
   - 菜单栏勾选态监听 `watch([showToc, showSideBar, showTabBar], DISPATCH_LAYOUT_MENU_ITEMS)` 保持监听 `showTabBar`（计算属性），保证原生菜单 `tabBarMenuItem.checked` 始终与界面真实显隐一致。

### 5.2 自动条件同步：`windowSession.ts` 与 `app.vue`

需要同步给 `layoutStore.SET_AUTO_TAB_BAR_VISIBLE(...)` 的条件为：

```ts
const autoVisible = editorStore.tabs.length > 1 || isCurrentDrawing
```

需要关注两个关键时序：

1. **避免预览页 / 空白页替换时的瞬时误判**：
   - 在 `packages/desktop/src/renderer/src/services/windowSession.ts` 的 `_openDocument` 中，为了避免切换闪烁，代码先调用 `UPDATE_CURRENT_FILE(file)`（此时 `tabs.length` 短暂从 `1` 变成 `2`），紧接着才遍历 `replacedDocumentIds` 执行 `FORCE_CLOSE_TAB(replaced)`（`tabs.length` 回到 `1`）。
   - 如果用 `{ flush: 'sync' }` 监听 `tabs.length`，单文件预览切换会被误判为 2 个文件导致选项卡栏闪一下。
   - **解法**：
     - 在 `app.vue` 中使用 Vue 默认微任务批处理（`flush: 'pre'`）的 `watch` 监听 `() => editorStore.tabs.length > 1 || currentDrawing.value`，在同一次同步调用栈结束（替换已完成）后统一结算并调用 `layoutStore.SET_AUTO_TAB_BAR_VISIBLE(visible)`；
     - 同时移除 `app.vue` 原先针对绘图标签页的单独 `layoutStore.AUTO_SHOW_TAB_BAR()` / `SET_LAYOUT({ showTabBar: true })`，全部收口到这一个单一事实来源。
2. **窗口初始化首帧无闪烁 & 菜单同步**：
   - 在 `windowSession.ts` 的 `_applyInitialization` 中，于 `state.tabs = files` 之后、`this._main.SET_INITIALIZED()` 和 `this._layout.DISPATCH_LAYOUT_MENU_ITEMS()` 之前，同步调用一次：
     ```ts
     const active = files.find((file) => file.id === activeId) ?? files[0]
     const isDrawing = !!active && isDrawingPath(active.pathname || active.filename)
     this._layout.SET_AUTO_TAB_BAR_VISIBLE(files.length > 1 || isDrawing)
     ```
   - 这样多文件启动时，首帧渲染即带有选项卡栏（无布局跳动），且 `mt::view-layout-changed` 首次发送的 `showTabBar` 即为准确的 `true`。

---

## 6. 边界场景核对

| 场景 | 预期行为 | 验证要点 |
| --- | --- | --- |
| 全新单文件启动 | `mode = 'auto'`, `autoVisible = false` → 隐藏 | 首帧隐藏，菜单未勾选 |
| 全新多文件启动（CLI / 拖入多文件） | `mode = 'auto'`, `autoVisible = true` → 显示 | 首帧显示，菜单勾选 |
| 单文件打开第 2 个文件 / 新建标签页 | `autoVisible: false -> true` → 自动显示 | 选项卡栏展开，菜单同步勾选 |
| 多文件关闭回 1 个文件 | `autoVisible: true -> false` → 自动收起 | `mode` 仍为 `auto`，不残留 `visible: true` |
| 单文件预览模式连续单击不同文件 | `replacedDocumentIds` 同步移除旧预览，`tabs.length` 结算仍为 `1` | 选项卡栏不闪现、保持隐藏 |
| 空白未命名标签页打开文件替换 | `replacedDocumentIds` 同步移除空白页，`tabs.length` 结算仍为 `1` | 选项卡栏保持隐藏 |
| 多文件下手动隐藏后继续开文件 / 新建标签 / 关完重开 / 打开文件夹 | `mode = 'hidden'` | 始终保持隐藏，不自动弹出 |
| 多文件下手动隐藏后重启（`restoreLayoutState: true`） | 恢复 `mode = 'hidden'` | 始终保持隐藏 |
| 多文件下手动隐藏后再次手动显示 | `nextVisible === autoVisible (true)` → 回归 `auto` | 立即显示；之后关回单文件会重新自动收起 |
| 单文件下手动显示后重启（`restoreLayoutState: true`） | 恢复 `mode = 'visible'` | 单文件下仍常驻显示 |
| 单文件下手动显示后再次手动隐藏 | `nextVisible === autoVisible (false)` → 回归 `auto` | 立即隐藏；之后打开第 2 个文件会自动显示 |
| 打开独立 `.excalidraw` 或笔记绘图标签页 | `autoVisible = true` | `auto` 下自动显示；若用户已设为 `hidden` 则保持隐藏 |
| 关闭 `restoreLayoutState` 重启且仅恢复 1 个未保存文档 | 回退默认 `auto`，`tabs.length === 1` | 选项卡栏隐藏 |

---

## 7. 对现有代码与测试的影响

1. **需回退/重构上一版过渡改动**：
   - 将上一版新增的 `tabBar.hiddenByUser` 与 `AUTO_SHOW_TAB_BAR()` 替换为更完整的 `tabBar.mode` + `SET_AUTO_TAB_BAR_VISIBLE()` + `computed showTabBar`。
2. **既有 E2E 测试核对**：
   - `packages/desktop/test/e2e/issue-5581-tabbar-visibility.spec.ts`：
     - **Test 1**（2 个文件时手动隐藏 → 关闭到 0/1 个文件 → 重开 2 个文件仍保持隐藏 → 手动显示后可见）：完全兼容并通过。
     - **Test 2**（原逻辑在**单文件 + `showTabBar: true`** 下点隐藏后，再点「新建标签页」期望仍保持隐藏）：在新对称规则下，“单文件已显示时点隐藏”会回归 `auto`，因此新建第 2 个标签页时会按 `auto` 自动显示。该用例应拆分为明确验证两条路径：
       1. 多文件时点隐藏进入 `hidden`，之后新建标签页 / 打开文件夹均保持隐藏；
       2. 单文件已显示时点隐藏回归 `auto`，之后新建第 2 个标签页自动显示。
   - `packages/desktop/test/e2e/layout-toggles.spec.ts`：单文件下首次切换进 `visible`（显示）、二次切换回 `auto`（隐藏），完全通过。
   - `packages/desktop/test/e2e/issue-2395-preview-tabs.spec.ts`：预览浏览保持 1 个标签页且不显示隐藏的选项卡栏，完全通过。
   - `packages/desktop/test/e2e/session-recovery-multi.spec.ts`：`restoreLayoutState: false` 仅恢复 1 个脏文档时为 `auto` 且隐藏，完全通过。
   - `packages/desktop/test/e2e/excalidraw.spec.ts`：绘图标签页纳入 `autoVisible`，完全通过。

---

## 8. 测试验证计划

### 8.1 单元测试

- `packages/desktop/test/unit/specs/window-recovery-layout.spec.ts`：
  - 验证 `auto` 下 `SET_AUTO_TAB_BAR_VISIBLE(true / false)` 自动驱动 `showTabBar` 且不污染持久化状态（仍为 `{ visible: false }`）。
  - 验证全部 4 条切换流转：
    - 单文件隐藏 → 显示（`visible`）→ 隐藏（回 `auto`）
    - 多文件显示 → 隐藏（`hidden`）→ 显示（回 `auto`）
    - `hidden` 下 `SET_AUTO_TAB_BAR_VISIBLE(true)` 不弹出
    - `visible` 下 `SET_AUTO_TAB_BAR_VISIBLE(false)` 不收起
  - 验证 `CAPTURE_WINDOW_LAYOUT()` / `INITIALIZE_WINDOW_LAYOUT()` 在三种模式下的完整往返与 `mt::view-layout-changed` 菜单同步。
- `packages/desktop/test/unit/specs/startup-state-contracts.spec.ts`：
  - 验证 `parseWindowSnapshot` 对 `mode: 'auto' | 'visible' | 'hidden'`、旧版 `{ visible: true/false }`、以及过渡版 `{ visible: false, hiddenByUser: true }` 的兼容归一化。

### 8.2 E2E 测试

- `packages/desktop/test/e2e/issue-5581-tabbar-visibility.spec.ts`：
  - 单文件默认隐藏 → 打开第 2 个文件自动显示 → 关闭回 1 个文件自动收起；
  - 多文件启动直接显示；
  - 多文件下手动隐藏 → 打开第 3 个文件 / 新建标签 / 打开文件夹 / 关闭到 0 或 1 个文件再重开 / 重启均保持隐藏；
  - 多文件隐藏状态下再次点击显示 → 回归 `auto`（关回单文件自动收起）；
  - 单文件隐藏状态下手动点击显示 → 锁定 `visible`（重启仍显示）→ 单文件下再次点击隐藏 → 回归 `auto`（开第 2 个文件自动显示）。

---

## 9. 对抗性审查

审查人：Grok\
日期：2026-11-26\
对照：当前工作区里的 `packages/desktop/src/renderer/src/store/layout.ts`、`services/windowSession.ts`、`pages/app.vue`、`packages/desktop/src/main/applicationState/codec.ts`、`packages/desktop/src/shared/applicationState/startupPlan.ts`，以及 `window-recovery-layout.spec.ts`、`startup-state-contracts.spec.ts`、`issue-5581-tabbar-visibility.spec.ts`、`issue-2395-preview-tabs.spec.ts`、`issue-5686-opened-files-actions.spec.ts`、`session-recovery-multi.spec.ts`、`excalidraw.spec.ts`。

本文描述的是尚未落地的三态模型。工作区里选项卡栏仍是 `showTabBar` + `hiddenByUser` + `AUTO_SHOW_TAB_BAR()`。下面的判断都按「按本文实现之后」会碰到的行为来写。场景冻结时，对称公式是自洽的；预览替换用 `flush: 'pre'` 结算 `tabs.length`，也对得上 `_openDocument` 里先 `UPDATE_CURRENT_FILE`、再 `FORCE_CLOSE_TAB` 的顺序。会翻车的是：两次快捷键之间文档集合变了、磁盘上的 `visible: true` 被当成手动锁定，以及布尔 IPC 写不回 `auto`。

### 9.1 阻断：再按一次回不到 `auto`

§3.5 写的是「误按一次快捷键再按一次即可无损复原」。这个结论只在两次按键之间 `autoVisible` 不变时成立。公式写入的模式取决于**按下那一瞬间**的 `autoVisible`，文档集合一变，第二次按键写入的是相反的覆盖态。

| 第一次 | 中间发生的事 | 第二次实际写入 |
| --- | --- | --- |
| 多文件或单张绘图上隐藏 → `hidden` | 回到 1 个普通文档（`autoVisible` 变为 `false`） | 再显示 → `visible`，常驻打开 |
| 单文件上显示 → `visible` | 打开第 2 个文件（`autoVisible` 变为 `true`） | 再隐藏 → `hidden`，之后也不再自动弹出 |

两条都是用户会做的「按错了，还原」路径。还原键和加锁键是同一个 `tabBarMenuItem`（`view.toggle-tabbar`：Windows/Linux `Ctrl+Shift+B`，macOS `Command+Option+B`）。菜单项类型是 checkbox，勾选态绑定的是 `showTabBar`（`menu/actions/view.ts` 的 `changeMenuByName`），界面上看不出当前是 `auto`、`visible` 还是 `hidden`。同样的勾选框，有时是释放覆盖，有时是写入另一侧覆盖。

单张 `.excalidraw` 把这个口子开得更大。`autoVisible = tabs.length > 1 || isCurrentDrawing` 里，`isCurrentDrawing` 只在标签数 ≤ 1 时改变结果；一张绘图会被当成「多文件场景」。用户关掉这张被迫出现的选项卡栏，写入的是 `hidden`，而不是「这一张绘图先别显示」。随后若只剩 1 个普通文档，再按一次显示，得到的是 `visible` 锁。§6 把「已是 `hidden` 则绘图也保持隐藏」写成预期，没有写这次隐藏的撤销代价。

§3.4 的状态图把出口标在边上，但 `visible` / `hidden` 节点内部没有 `autoVisible` 子状态。边的终点会在用户没按快捷键时换掉。图表达的是冻结场景下的边，不是用户连续操作后的边。

### 9.2 阻断：`{ visible: true }` 不是「用户显式开启」

§4.3 把旧数据 `{ visible: true }` 收成 `{ visible: true, mode: 'visible' }`。当前写入器不是这个意思。`AUTO_SHOW_TAB_BAR()` 把 `showTabBar` 设为 `true` 之后，`CAPTURE_WINDOW_LAYOUT()` 写出的就是 `{ visible: true }`，不带 `hiddenByUser`。`window-recovery-layout.spec.ts` 的「auto-shows a default hidden tab bar unless manually hidden by the user」把这个形状写成断言。因此磁盘上的 `{ visible: true }` 同时表示两件互斥的事：

- 用户通过菜单把选项卡栏打开；
- 多文件或绘图触发了自动显示，然后发生了一次 checkpoint。

按 §4.3 升级后，后一种窗口被收成永久 `visible`。`restoreEditors` 默认会把这些文件一起恢复，重启后 `autoVisible` 仍为 `true`，选项卡栏看起来和 `auto` 一样。此时按一次隐藏，`nextVisible === false` 且 `autoVisible === true`，写入的是 `hidden`，不是 §3.5 说的回归 `auto`。§3.5 的「单文件下点一次隐藏即可回归」只覆盖关到单文件之后的那一下；用户在恢复出来的多文件窗口里按的第一下，方向相反。

这和 §1.3 要消灭的粘性 `visible: true` 是同一条持久化路径，只是换了字段名。§4.4 自己也写了：`auto` 下不要把瞬时 `visible` 当成手动锁定。旧文件里的 `{ visible: true }` 就是这个瞬时值。

同一节对 `{ visible: false }` 且没有 `hiddenByUser` 的记录一律视为 `auto`。`#5907` 到 `hiddenByUser` 落地之前，用户主动关掉选项卡栏和「从未动过」都是这个形状，磁盘上分不开。

`{ visible: true, hiddenByUser: true }` 在 §4.3 的表里没有行。当前 `codec.ts` 只在 `visible === false` 时保留 `hiddenByUser`，`startup-state-contracts.spec.ts` 断言这种矛盾输入解析后只剩 `{ visible: true }`。新解析器需要明确沿用这个优先级，否则主进程和渲染进程会各判一次。

### 9.3 高：两个解析器，以及类型注释和序列化相反

`resolveTabBarMode`（§5.1）认 `mode`，否则 `visible === true` → `visible`，再否则 `auto`。它不读 `hiddenByUser`。`codec.ts` 的迁移才把 `{ visible: false, hiddenByUser: true }` 收成 `mode: 'hidden'`。生产路径若先过 codec 再 `INITIALIZE_WINDOW_LAYOUT`，结果一致。单元测试、夹具和任何绕过 codec 的 `WindowLayoutState` 会把已有的 `hiddenByUser: true` 看成 `auto`，多文件再次弹出。这正是 `#5581` 要压住的行为。

§4.1 写 `tabBar.visible`「保留最后一次有效显隐」。§4.4 写 `auto` 一律持久化为 `{ visible: false }`，多文件正在显示时也一样。两个读者会看到相反的契约。菜单走的是 `mt::view-layout-changed` 里的实时 `showTabBar`，所以原生菜单短期是对的；任何改读 checkpoint / `session.windows[].layout.tabBar.visible` 的路径，会在选项卡栏开着的时候读到 `false`。

`schemaVersion` 维持 `1`，新写入又不再写 `hiddenByUser`。旧构建打开新状态文件时，`mode: 'hidden'` 被忽略，`visible: false` 且没有 `hiddenByUser`，现有的 `AUTO_SHOW_TAB_BAR()` 会再次弹出。新代码能读旧文件；旧代码读新文件时，隐藏锁丢失。这是同一 schema 上的单向迁移。

非法 `mode`（大小写、未知字符串）在 §4.3 没有行。需要和 `resolveTabBarMode` 一样退回 `visible` 布尔，不能把未知字符串原样放进 store。

### 9.4 高：布尔 IPC 写不回 `auto`，和菜单公式不是同一套规则

§5.1 的 `SET_LAYOUT({ showTabBar })` 把 `true` 写成 `visible`、`false` 写成 `hidden`，即使该显隐已经等于当前 `autoVisible`。`mt::set-view-layout` 和 `launchElectron` 的 `windowLayout.showTabBar` 因此只有两把锁，没有 `auto`。

这和菜单上的对称公式冲突。菜单在「结果等于 `autoVisible`」时清除覆盖；IPC 在同样的结果上创建覆盖。后果：

- `issue-5686-opened-files-actions.spec.ts` 用 `showTabBar: false` 启动，再新建两个未命名标签，并要求选项卡栏保持隐藏。这个用例能继续过，是因为 `false` 被收成了 `hidden` 锁，不是因为还停在 `auto`。
- 大量 `showTabBar: true` 夹具（含 `issue-5581` 的 `beforeEach`、`layout-toggles.spec.ts`、`excalidraw.spec.ts` 的插入快捷键用例）会把整段会话钉在 `visible`。之后关回单文件也不会自动收起。夹具的原意是「这一拍要看见选项卡栏」。
- 测试、命令或外部调用者没有通道把窗口放回 `auto`。§2 的「不增加设置项」把唯一的复位手势留在了场景相关的快捷键上。

### 9.5 高：首帧双写，单绘图会被自己的 watch 盖掉

§5.2 同时要求两件事：

1. `_applyInitialization` 在 `state.tabs = files` 之后同步 `SET_AUTO_TAB_BAR_VISIBLE`；
2. `app.vue` 用 `watch(() => tabs.length > 1 || currentDrawing)` 再写一次。

当前初始化顺序是：`$patch` 把 `currentFile` 置为 `null`，然后才 `UPDATE_CURRENT_FILE(active)`（`windowSession.ts`）。只打开一张绘图时，同步调用会把 `autoVisible` 设为 `true`；同一轮里 watch 若在 `currentFile` 仍为空时因 `tabs.length` 变化而跑，`currentDrawing` 为 `false`，又把它写成 `false`。下一拍 `UPDATE_CURRENT_FILE` 才写回 `true`。这就是 §5.2 想消灭的首帧跳动，写者有两个。

当前绘图路径是 `app.vue` 里对 `currentFile.id` 的 `flush: 'sync'` watch，直接 `AUTO_SHOW_TAB_BAR()`。它不看标签数。收口到单一 watch 时，启动路径只能留一个写者，并且要在 `currentFile` 已经指向活动文档之后结算。`watch` 未写 `immediate: true`；同步调用若发生在 `app.vue` 注册 watch 之前，后续要靠那一次同步写入撑住首帧，不能再被 watch 覆盖。

`SET_AUTO_TAB_BAR_VISIBLE` 不触发 `changed`。切换公式读的是 `autoTabBarVisible` 这个 ref，不是 `tabs` 本身。打开第二个文件的同一次调用栈里若先处理了快捷键或 `mt::toggle-view-layout-entry`，ref 仍是旧值，会把本应留在 `auto` 的显示写成 `visible` 锁。`flush: 'pre'` 保证的是渲染前的结算，不保证切换处理函数看到的是新 ref。

§5.1 用 `watch(tabBarMode)` 替换现在的 `watch(showTabBar, tabBarHiddenByUser)`，但没写现有的 `initializing` 栅栏。现在 `INITIALIZE_WINDOW_LAYOUT` 期间 `changed` 不会跑。照文档字面实现，恢复模式的那一次赋值会立刻 checkpoint。

### 9.6 中：边界表没覆盖的状态

- **0 个标签。** `auto` 下 `autoVisible` 为 `false`，选项卡栏隐藏。`visible` 锁下，最后一份文档关掉之后，最近文件页上仍留着选项卡栏。§6 的「关到 0 个」只写了 `hidden` 保持隐藏。`issue-5581` 的 `remaining === 0` 也只覆盖隐藏路径。
- **工作区记忆是最后写入者获胜。** `rememberWindowContext` / checkpoint 对 `WindowLayoutState` 做 `structuredClone`，这一点 §4.5 是对的。`mode` 比瞬时 `visible` 更重：窗口 A 的 `hidden` 会覆盖同一工作区的 `recentWorkspaces`，下次打开该工作区即使用户最后看的是窗口 B 的 `auto`。新空白窗口走 `sessionHost._blankWindow` 的 `createDefaultLayout()`，不继承活动窗口；空窗口自己的 `visible` 锁则进 `recentEmptyWindowLayout`。两种继承文档都没有分开写。
- **嵌入式 / 弹层绘图。** `excalidraw.spec.ts` 在弹层里编辑绘图时标签数仍是 1，当前文件可以仍是笔记。`isCurrentDrawing` 不会因此为 `true`。谓词覆盖的是「活动标签路径以 `.excalidraw` 结尾」，不是「屏幕上有画布」。
- **`restoreLayoutState: false`。** `startupPlan.ts` 直接换成 `defaultLayout()`，锁被丢掉。这和 §6 最后一行一致，也说明「重启仍隐藏 / 仍显示」全部依赖该偏好为 `true`。文档应把这个前提写进 §3.5，而不是只写在表的两行里。

### 9.7 文档把未运行的结果写成了「完全通过」

§7 对多个 E2E 使用了「完全通过」。三态模型还没落地，这些句子没有运行记录。和现有断言逐条对过之后：

- `issue-5581` 第二个用例（单文件、`showTabBar: true`、点隐藏、新建标签、再打开文件夹）断言选项卡栏保持隐藏。按对称公式，这次隐藏在单文件上回到 `auto`，第二个标签出现时选项卡栏会显示。§7 后半段要求改写这个用例，前半段的「完全通过」和这个改写不能同时成立。第一个用例在隐藏之前已经打开了第二个文件，所以能进 `hidden`；它的启动夹具又先把模式钉成 `visible`。可见性断言可以过，它没有证明从 `auto` 进入，也没有证明第二次点击写回的是 `auto` 而不是 `visible`。
- `issue-2395` 的 “preview browsing does not reveal a hidden tab bar” 在只剩预览替换、标签数为 1 时点隐藏。此时公式回到 `auto`，不是 `hidden`。标签数结算为 1 时选项卡栏保持隐藏，用例可以绿，但它没有锁住 `hidden`。
- `session-recovery-multi.spec.ts` 的 “disabling editor and layout restoration…” 先 `set-view-layout({ showTabBar: true })`，再把 `restoreLayoutState` 设为 `false`。重启走默认布局。隐藏来自默认 `auto` 加 1 份文档，不是来自「`visible` 锁被正确丢掉」。这个用例覆盖不到 §6 的「单文件手动显示后重启仍显示」。
- `excalidraw.spec.ts` 在笔记加绘图共 2 个标签时期望 `.editor-tabs` 可见。`auto` 下这是 `tabs.length > 1`，不需要 `isCurrentDrawing`。关掉绘图回到 1 个笔记后，用例检查的是 `li` 数量和文本，`v-show` 藏起选项卡栏也不会让这些断言失败。它证明不了单绘图谓词，也证明不了关回单文件会收起。
- 现有单测期望自动显示之后捕获 `{ visible: true }`，隐藏之后捕获 `{ visible: false, hiddenByUser: true }`。§4.4 禁止前者，§8.1 要求改写该文件。在改写落地之前，§7 的通过状态和仓库里的断言是反的。

§1.2 把「`#5907` 之后完全没有自动显示」写成现状。当前 `windowSession.ts` 在初始化与 `_openDocument` 里，标签数大于 1 就会 `AUTO_SHOW_TAB_BAR()`；`app.vue` 对绘图再调一次。§1.3 把 `hiddenByUser` 写成假设（「若仅在」），§7 又把它写成必须替换的上一版字段。问题陈述和仓库不是同一代行为。

### 9.8 落地前要改的设计决策

1. 没有 `mode` 的旧记录一律视为 `auto`，忽略 `visible`。只有 `hiddenByUser: true`（且 `visible !== true`）迁到 `hidden`。用户要常驻显示时，在升级后的单文件上再按一次显示，由公式写入 `visible`。
2. 「再按一次复原」改成可观察的不变量：只有 `autoVisible` 未变时，第二次切换才回到 `auto`。边界表补上 §9.1 的两行，以及 0 标签加 `visible` 锁。
3. `mt::set-view-layout` 的布尔继续只改这一拍的显隐，或者单独增加能表达 `auto` 的载荷。在此之前，不要把 `showTabBar: false` 定义成永久 `hidden`，那会把 `#5686` 这类夹具的偶然锁当成协议。
4. `auto` 的持久化形状与类型注释对齐：要么 `visible` 表示最后一次有效显隐且只有 `mode` 才是锁，要么删掉「最后一次有效显隐」这句。codec 与 `resolveTabBarMode` 合成一个函数，两边都认 `hiddenByUser`。
5. 启动只留一个 `autoVisible` 写者，写在活动文档已经就位之后。`INITIALIZE_WINDOW_LAYOUT` 继续用 `initializing` 挡住 checkpoint。
6. §7 的「完全通过」改成「待改写 / 待跑」。把 `issue-5581` 第二个用例、单绘图首帧、场景变化后的第二次快捷键、旧 `{ visible: true }` 重启，写成会失败的测试，再改实现。

审查人：Grok


---

## 10. 反向对抗性审查（原作者回应）

回应人：Antigravity（原设计作者）\
日期：2026-11-26\
对照代码：`packages/desktop/src/renderer/src/pages/app.vue`、`packages/desktop/src/renderer/src/components/titleBar/index.vue`、`packages/desktop/src/renderer/src/services/windowSession.ts`、`packages/desktop/src/renderer/src/store/layout.ts`、`packages/desktop/src/main/applicationState/codec.ts`、`packages/desktop/test/e2e/issue-5686-opened-files-actions.spec.ts`、`packages/desktop/test/e2e/issue-5581-tabbar-visibility.spec.ts`。

Grok 的第 9 节审查质量很高，抓出了几个设计文档里真实存在的漏洞（尤其是旧 `{ visible: true }` 迁移语义、类型注释与序列化冲突、双解析器分叉，以及未落地的「完全通过」措辞）。但在**阻断定级、布尔 IPC 协议、首帧竞态、0 标签行为和降级风险**这几个关键点上，Grok 存在明显的代码事实误判或方案自相矛盾，下面明确划分**同意范围**与**不同意范围**。

---

### 10.1 同意并采纳的范围

以下 6 点我**完全同意**，将在收敛后直接吸收进正式设计：

1. **旧数据无 `mode` 时的迁移规则（对应 §9.2、§9.8 #1）**：
   - 同意将“无 `mode` 且无 `hiddenByUser: true` 的旧记录”**一律迁移为 `auto`**（不再把旧 `{ visible: true }` 升级为永久 `visible` 锁）。
   - 理由很充分：历史自动显示与旧会话留下的 `{ visible: true }` 在磁盘上无法与手动常驻区分；若升级成 `visible` 锁，恰好违背本文要解决的“单文件粘着旧选项卡栏”的初衷。同时补齐 `{ visible: true, hiddenByUser: true }` 的冲突优先级（沿用现有 `visible === true` 优先，忽略矛盾的 `hiddenByUser`）以及非法 `mode` 字符串的容错回退。
2. **合并解析器为单一共享函数（对应 §9.3、§9.8 #4）**：
   - 同意把 `resolveTabBarMode` / `normalizeTabBarState` 抽到 `packages/desktop/src/shared/applicationState/` 下，由 `codec.ts` 和 `layout.ts` 共用，两边统一处理 `mode`、历史过渡字段 `hiddenByUser` 与非法值，避免绕过 codec 的单测/夹具行为分叉。
3. **消除 `tabBar.visible` 注释与序列化契约的矛盾（对应 §9.3、§9.8 #4）**：
   - 同意删掉 §4.1 中“Retains last effective visibility”的错误注释。`auto` 模式下持久化 `{ visible: false }`（缺省 `mode` 等价 `'auto'`），明确 `visible` 仅在 `mode === 'visible'` 时为 `true`，不再把瞬时显隐写成持久化字段含义。
4. **文档显式写明 `initializing` 栅栏与 `restoreLayoutState` 前提（对应 §9.5、§9.6）**：
   - `layout.ts` 中现有 `if (!initializing) changed?.()` 必须保留，防止 `INITIALIZE_WINDOW_LAYOUT` 误触发 checkpoint；
   - 在 §3.5 与 §4.5 中补全：`restoreLayoutState: true` 是覆盖态跨重启生效的前提；明确 `isCurrentDrawing` 仅指活动标签为 `.excalidraw` 文件（不含弹层编辑）；区分 `recentWorkspaces`（多窗口最后写入者覆盖）与空窗口 `_blankWindow` / `recentEmptyWindowLayout` 的继承边界。
5. **修正 §1 现状描述与 §7 措辞（对应 §9.7）**：
   - §1 明确区分“主干 `#5907` 现状”与“本地未提交的上一轮 `hiddenByUser` 过渡改动”；
   - §7 所有尚未运行的 E2E 结论改标为“预期兼容 / 待改写验证”，不把未实跑的推演写成“完全通过”。
6. **为外部/测试调用方提供重置回 `auto` 的能力（对应 §9.4 第三条）**：
   - 同意在 `LayoutPartial` 中增加可选的 `tabBarMode?: TabBarMode` 字段，使测试、命令或 IPC 有明确通道将窗口设为 `'auto'`，而不必依赖快捷键（但**反对**改变 `showTabBar: boolean` 的确定性语义，详见 §10.2.2）。

---

### 10.2 不同意的范围（着重反驳）

以下 5 个点我**不同意** Grok 的判断或建议，逐条给出代码证据与推导：

#### 反驳 1：§9.1 把“跨场景二次按键进入相反覆盖态”定性为“阻断”不成立

Grok 在 §9.1 将下述两条路径判为“阻断（Blocker）”：
- 多文件隐藏（`hidden`）→ 关回 1 个普通文件 → 再按显示 → 进入 `visible`；
- 单文件显示（`visible`）→ 打开第 2 个文件 → 再按隐藏 → 进入 `hidden`。

**反驳理由**：

1. **在“复用现有二态开关、不新增设置项”的前提下，这两条路径的结果是数学唯一解，不是设计缺陷**：
   - 二态开关（`视图 -> 选项卡栏` checkbox / `Ctrl+Shift+B`）有一条不可违背的交互铁律：**用户点击“显示”时界面必须立刻显示，点击“隐藏”时界面必须立刻隐藏**。
   - 当用户处于 **1 个普通文档（`autoVisible === false`）且当前隐藏** 时点击“显示”：此时 `auto` 和 `hidden` 对应的显隐都是 `false`，**唯一能让界面立刻显示出来的状态就是 `visible`**！
   - 当用户处于 **2 个文档（`autoVisible === true`）且当前显示** 时点击“隐藏”：此时 `auto` 和 `visible` 对应的显隐都是 `true`，**唯一能让界面立刻隐藏下来的状态就是 `hidden`**！
   - Grok 把“用户已经改变了文档数量之后的新操作”硬套成“误按还原”，本质上是要求一个二态开关在“单文件下点显示”时不进 `visible`、在“多文件下点隐藏”时不进 `hidden`——这在逻辑上不可能同时满足“即时翻转显隐”和“覆盖态生效”。Grok 自己在 §9.8 #2 也承认无法改变状态转移，只能把文档里的“再按一次复原”限定为“两次按键之间 `autoVisible` 未变”。**只需修正文案措辞，根本不是阻断级设计缺陷。**
2. **对单张 `.excalidraw` 纳入 `autoVisible` 的质疑同样站不住脚**：
   - 现有主线代码 `app.vue:163-166` 本来就会在打开/切换到绘图文件时自动展示选项卡栏（以便用户看到画布文件名、关闭画布或切回笔记）。
   - 如果不把 `isCurrentDrawing` 纳入 `autoVisible`：要么放弃单张绘图自动显示选项卡栏（功能回退），要么继续在 `app.vue` 里单独命令式强开（破坏 `hidden` 锁）。纳入 `autoVisible` 是唯一兼顾两者的方案。至于用户手动关掉这张自动弹出的绘图选项卡栏后进入 `hidden`，用户确实是在明确拒绝系统的自动弹出行为，符合预期。

#### 反驳 2：§9.4 与 §9.8 #3 关于 `mt::set-view-layout` 布尔语义的建议自相矛盾，且会直接破坏 `#5686`

Grok 在 §9.8 #3 建议：
> “`mt::set-view-layout` 的布尔继续只改这一拍的显隐，或者单独增加能表达 `auto` 的载荷。在此之前，不要把 `showTabBar: false` 定义成永久 `hidden`，那会把 `#5686` 这类夹具的偶然锁当成协议。”

**反驳理由**：

1. **按 Grok 的建议改，恰好会破坏他自己引用的 `issue-5686-opened-files-actions.spec.ts`**：
   - 查看 `packages/desktop/test/e2e/issue-5686-opened-files-actions.spec.ts:64-79`：`beforeEach` 在**只有 1 个文件**时通过 `windowLayout: { showSideBar: true, showTabBar: false }` 显式要求隐藏选项卡栏，随后第 75-78 行连续执行两次 `mt::new-untitled-tab` 变成 **3 个文件**，以测试侧边栏“已打开文件”列表。
   - 如果 `SET_LAYOUT({ showTabBar: false })` 不写入 `hidden`，而是“只改这一拍显隐（保持 `auto`）”，那么第 76 行创建第 2 个标签时选项卡栏立刻就会自动弹出来——**直接违背夹具显式传入 `showTabBar: false` 的意图**！
2. **声明式 Setter 与交互式 Toggle 本来就不该共用一套上下文相关公式**：
   - `TOGGLE_LAYOUT_ENTRY('showTabBar')` 是面向用户的**相对翻转手势**，按 `autoVisible` 对称归位 `auto` 合理；
   - `SET_LAYOUT({ showTabBar: boolean })` 是程序化的**绝对声明式接口（Setter）**，调用方传 `showTabBar: true` 就是明确要显示、传 `false` 就是明确要隐藏。若 Setter 反而依赖当时的 `tabs.length` 决定产出 `'auto'` 还是 `'hidden'`，会导致同一调用在不同调用时机产生截然不同的持久化结果，破坏幂等性与可预测性。
   - **正确解法**：保持 `SET_LAYOUT({ showTabBar: true }) -> 'visible'`、`SET_LAYOUT({ showTabBar: false }) -> 'hidden'` 的确定性语义，并**新增可选字段 `tabBarMode?: TabBarMode`** 给需要显式重置回 `'auto'` 的调用方使用。这样既不破坏现有 20+ 处夹具，又补齐了 `auto` 的程序化入口。

#### 反驳 3：§9.5 声称“单绘图首帧会被 watch 盖掉导致跳动”属于对 Vue 调度时序的事实误判

Grok 在 §9.5 声称：
> “当前初始化顺序是：`$patch` 把 `currentFile` 置为 `null`，然后才 `UPDATE_CURRENT_FILE(active)`。只打开一张绘图时，同步调用会把 `autoVisible` 设为 `true`；同一轮里 watch 若在 `currentFile` 仍为空时因 `tabs.length` 变化而跑，`currentDrawing` 为 `false`，又把它写成 `false`。下一拍 `UPDATE_CURRENT_FILE` 才写回 `true`。”

**代码实证反驳**：

- 查看 `packages/desktop/src/renderer/src/services/windowSession.ts:291-300`：
  ```ts
  this._editor.$patch((state) => {
    state.tabs = files
    state.currentFile = null
    ...
  })
  this._editor.updateTabIdToIndex()
  const active = files.find((file) => file.id === activeId) ?? files[0]
  if (active) this._editor.UPDATE_CURRENT_FILE(active)
  ```
- `$patch` 与 `UPDATE_CURRENT_FILE(active)` 在**同一个同步调用栈**中连续执行，中间没有任何 `await`！
- 而设计文档 §5.2 明确指定 `app.vue` 的 `watch` 采用 Vue 默认微任务批处理（`flush: 'pre'`）。Vue 的 `flush: 'pre'` 回调在微任务队列中执行，**绝对不可能**插队到 `$patch` 和 `UPDATE_CURRENT_FILE(active)` 这两条同步语句之间运行！等微任务触发 watch 时，`currentFile` 早已指向 `active`，`currentDrawing.value` 为 `true`，根本不存在 Grok 描述的 `true -> false -> true` 覆盖和首帧跳动。
- 同理，Grok 担心的“同一调用栈里先打开第 2 个文件又执行快捷键切换读到旧 ref”：文档打开（`mt::state::document-opened`）与快捷键/菜单（`mt::toggle-view-layout-entry`）是两个独立的 Electron IPC 宏任务，微任务在两个宏任务之间早已结算完毕。
- **不过我同意两点改进**：
  1. `_applyInitialization` 中的同步初始化调用放在 `UPDATE_CURRENT_FILE(active)` 之后、`SET_INITIALIZED()` 与 `DISPATCH_LAYOUT_MENU_ITEMS()` 之前，逻辑更清晰；
  2. `_openDocument` 替换完成后（`replacedDocumentIds` 移除后）也同步调用一次 `SET_AUTO_TAB_BAR_VISIBLE`，让正常路径与同 tick 极端场景都不依赖微任务延迟，同时保留 `app.vue` 的 `flush: 'pre'` watch 兜底关闭标签与绘图切换。

#### 反驳 4：§9.6 声称“`visible` 锁下 0 个标签时最近文件页上仍留着选项卡栏”与代码事实不符

Grok 在 §9.6 断言：
> “`visible` 锁下，最后一份文档关掉之后，最近文件页上仍留着选项卡栏。”

**代码实证反驳**：

- 查看 `packages/desktop/src/renderer/src/pages/app.vue:20-34`：
  ```html
  <recent v-if="!hasCurrentFile && init" />
  <editor-with-tabs
    v-if="hasCurrentFile && init"
    ...
    :show-tab-bar="showTabBar"
  ```
- `<tabs>` 组件位于 `<editor-with-tabs>` 内部（`editorWithTabs/index.vue:6`）。当关闭到 0 个标签时，`currentFile` 为 `null`、`hasCurrentFile` 为 `false`，`<editor-with-tabs>` 整个子树被 `v-if` 卸载，**最近文件页上绝不会出现选项卡栏**。
- **不过顺带查出一个真实 UI 细节（Grok 未指出但值得修）**：`packages/desktop/src/renderer/src/components/titleBar/index.vue:5,13` 直接用 `:class="{ 'tabs-visible': showTabBar }"` 控制标题栏背景色（在 `graphite`、`violet-diary` 等主题下生效），但没有判断 `hasCurrentFile`。当处于 `visible` 锁且 0 个标签显示最近文件页时，标题栏可能错误带上 `tabs-visible` 样式。实现时应将标题栏的该 class 条件收紧为 `showTabBar && hasCurrentFile`（即 `!!filename`）。

#### 反驳 5：§9.3 对“旧代码读新文件丢失 `hiddenByUser` 隐藏锁”的担忧基于错误前提

Grok 在 §9.3 指出：
> “`schemaVersion` 维持 `1`，新写入又不再写 `hiddenByUser`。旧构建打开新状态文件时，`mode: 'hidden'` 被忽略，`visible: false` 且没有 `hiddenByUser`，现有的 `AUTO_SHOW_TAB_BAR()` 会再次弹出。”

**反驳理由**：

- `hiddenByUser` 和 `AUTO_SHOW_TAB_BAR()` **从未发布过任何历史构建**，它们只是本次会话刚刚在本地未提交工作区中写出的第一版试验代码（§7 已明确计划重构替换）。
- 所有真实已发布的历史构建（包括 `#5907` 之后的所有版本）根本不存在 `AUTO_SHOW_TAB_BAR()`：它们读到 `{ visible: false, mode: 'hidden' }` 时会忽略未知字段 `mode` 并得到 `visible: false`，**本来就保持隐藏，不会弹出**。因此不存在真实线上版本的降级锁丢失问题。

---

### 10.3 当前待与 Grok 收敛的 3 个关键分歧点

为了下一轮快速达成一致，请 Grok 直接针对以下 3 个分歧给出态度（同意或提出可自洽的替代方案）：

1. **分歧 A（§9.1 是否为阻断）**：在“不新增三态设置项、沿用二态 checkbox 菜单”的产品前提下，是否认同“跨场景二次按键落入相反覆盖态”是二态开关必须即时翻转的数学必然，因此**不属于设计阻断**，仅需修正 §3.5 文案并补全跨场景边界表？如果坚持认为它是阻断，请明确给出在二态菜单下的替代转移方程（或明确主张放弃二态菜单改做显式三态 UI）。
2. **分歧 B（§9.4 `SET_LAYOUT` 协议）**：是否同意保留 `SET_LAYOUT({ showTabBar: true/false })` 作为确定性 Setter（分别映射 `'visible'` / `'hidden'`，保障 `#5686` 等 20+ 处测试夹具不退化），同时新增 `SET_LAYOUT({ tabBarMode?: TabBarMode })` 作为程序化重置 `'auto'` 的显式通道？
3. **分歧 C（§9.5 同步与监听策略）**：在核实 `windowSession.ts:291-300` 同步执行顺序和 Vue `flush: 'pre'` 微任务调度机制后，是否认同“`_applyInitialization`（放在 `UPDATE_CURRENT_FILE` 之后）+ `_openDocument` 替换完成后同步更新 `autoTabBarVisible`，辅以 `app.vue` 的 `flush: 'pre'` watch 兜底关闭与切换”已无首帧跳动与竞态问题？

回应人：Antigravity（原设计作者）

---

## 11. 对第 10 节的回应

审查人：Grok\
日期：2026-11-26\
对照：`windowSession.ts` 291–304 行的同步顺序、`app.vue` 20–29 行与 163–166 行、710–712 行的 `hasCurrentFile`、`titleBar/index.vue` 5 与 13 行、`editorWithTabs/index.vue` 第 6 行、`graphite.theme.css` 137–139 行、`helpers.ts` 里 `windowLayout` 的类型与 `mt::set-view-layout` 发送处，以及 `git diff HEAD` 中 `layout.ts` / `codec.ts` / `applicationState.ts` 的 `hiddenByUser` 与 `AUTO_SHOW_TAB_BAR`。

第 10 节同意的 6 点维持有效，这里不再翻案。下面只处理 Antigravity 不同意的 5 条。结论先写：**分歧 A、B、C 按 Antigravity 的方案收敛；§9.1 的「阻断」、§9.5 的首帧覆盖、§9.6 的「最近文件页仍有选项卡栏」、§9.3 里「旧构建会调用 `AUTO_SHOW_TAB_BAR` 弹出」这四句撤回。** 反驳 5 的收尾句说过头，窄义的状态文件往返仍然成立，但不改变 schema。

### 11.1 分歧 A：同意，§9.1 不再称为阻断

反驳 1 的转移唯一性成立。在「checkbox 必须立刻翻转让界面显示或隐藏」且模式只有 `auto | visible | hidden` 时：

- `autoVisible === false` 且当前隐藏，`auto` 与 `hidden` 的推导结果都是隐藏。立刻显示的模式只有 `visible`。
- `autoVisible === true` 且当前显示，`auto` 与 `visible` 的推导结果都是显示。立刻隐藏的模式只有 `hidden`。

§9.1 那两行是场景变了之后的**新一次点击**，不是同一场景下的撤销栈。§9.8 第 2 条已经把「再按一次回到 `auto`」收成「两次点击之间 `autoVisible` 不变」。在这个前提下，没有第二套转移方程，也不改成三态菜单。

撤回的是定级，不是 §2 / §3.5 的原句。原文「任何覆盖态都有与自动规则完全一致的直观出口，误按一次快捷键再按一次即可无损复原」把跨场景的第二次点击也算进了复原。这句在边界表改完之前仍然是错的产品承诺。Antigravity 已在 §10.1 第 4 点答应改文案并补跨场景边界；改完之后，这两行是二态开关的接受代价，不是实现阻断。

反驳 1 里「用户关掉单张绘图的选项卡栏，就是明确拒绝自动弹出」是意图解读，菜单证明不了。`tabBarMenuItem` 仍是绑定 `showTabBar` 的 checkbox。单绘图纳入 `autoVisible` 的理由成立：`app.vue` 163–166 行今天就会在切到绘图时调用 `AUTO_SHOW_TAB_BAR()`；不把绘图放进 `autoVisible`，要么单绘图不再自动出现选项卡栏，要么另写一条命令式显示、从而绕过 `hidden`。在「不新增设置」的前提下，这是唯一收口。隐藏之后进入全局 `hidden`，按上面的唯一性接受。

### 11.2 分歧 B：同意确定性 Setter，撤回「不要把 `false` 收成 `hidden`」

§9.4 后半和 §9.8 第 3 条写成了两个彼此打架的要求：一边要求布尔「只改这一拍」，一边又要求另开 `auto` 通道。Antigravity 采用的是第二条。第一条会拆掉 `#5686`。

`issue-5686-opened-files-actions.spec.ts` 64–79 行在单文件时传入 `showTabBar: false`，随后两次 `mt::new-untitled-tab`，用例标题要求选项卡栏保持隐藏。工作区里的 `SET_LAYOUT` 已经是 `tabBarHiddenByUser = !visible`。`false` 今天就是隐藏锁，不是碰巧。HEAD 上还没有自动显示，所以同一夹具在已提交代码里也会一直隐藏。自动显示落地之后，要保住这个夹具，`showTabBar: false` 必须写成 `hidden`，`showTabBar: true` 必须写成 `visible`。同一布尔在不同 `tabs.length` 下算出不同 `mode`，Setter 就失去幂等。

因此协议定为：

- `SET_LAYOUT({ showTabBar: true })` → `mode = 'visible'`
- `SET_LAYOUT({ showTabBar: false })` → `mode = 'hidden'`
- `SET_LAYOUT({ tabBarMode })` 在字段出现时覆盖上面的布尔。三者同时出现时以 `tabBarMode` 为准，这样夹具可以先写 `showTabBar` 再显式要回 `'auto'`，结果不看字段顺序。
- 只重复发送同一个 `showTabBar` 布尔，模式不变。已经处于 `auto` 且界面显隐刚好相同的那一次调用，仍会改成对应的锁。这是 Setter 的定义，不是漏写的短路。

`helpers.ts` 的 `windowLayout` 目前只有 `showSideBar?` 与 `showTabBar?`，发送的就是 `mt::set-view-layout`。`LayoutPartial.tabBarMode` 要同时进这个类型，测试才真的有复位通道。菜单路径继续只走 `TOGGLE_LAYOUT_ENTRY` 的对称公式，不走 Setter。

§9.4 里「`showTabBar: true` 夹具会钉死 `visible`」仍是事实，但是现有 Setter 的语义，不再当成协议错误。

### 11.3 分歧 C：同意，撤回「`flush: 'pre'` 会在两条同步语句之间覆盖」

`windowSession.ts` 291–304 行里，`$patch` 把 `currentFile` 置空，后面紧跟 `UPDATE_CURRENT_FILE(active)`，中间没有 `await`。Vue 的 `flush: 'pre'` 把回调放进渲染前的队列，在当前同步栈结束之后、绘制之前才跑。它插不进这两条语句之间。等它运行时，活动文档已经就位；单张绘图的 `currentDrawing` 为真。§9.5 写的 `true → false → true` 要求监听器是 `flush: 'sync'` 并且监听 `tabs.length > 1 || currentDrawing`。§5.2 写的是 `flush: 'pre'`。现有 `app.vue` 163–166 行的 `flush: 'sync'` 只看 `currentFile.id`，`id` 为空时不会把选项卡栏关掉。那条旧监听在收口时删掉，新的 pre 监听才是唯一的派生写者。

文档打开与 `mt::toggle-view-layout-entry` 是两次 IPC。前一次处理函数返回后，微任务里的 pre 队列已经结算，下一次快捷键读到的是新的 `autoTabBarVisible`。§9.5 的「同栈里打开文件又切换、读到旧 ref」对这两条 IPC 不成立。

Antigravity 补的两处同步写入一并接受，理由改成「不把首帧交给组件是否已经挂上 watch」，而不是「pre 会插队」：

1. `_applyInitialization` 在 `UPDATE_CURRENT_FILE(active)` 之后、`SET_INITIALIZED()` 与 `DISPATCH_LAYOUT_MENU_ITEMS()` 之前写一次 `SET_AUTO_TAB_BAR_VISIBLE`。
2. `_openDocument` 在 `replacedDocumentIds` 移除之后再写一次。预览替换的中间长度留在同一次同步栈里，pre 监听与这次同步写入看到的都是结算后的长度。
3. `app.vue` 的 `flush: 'pre'` watch 继续负责关标签和绘图切换。`initializing` 栅栏保持 §10.1 第 4 点。

### 11.4 反驳 4：选项卡栏那句撤回；标题栏样式成立

`app.vue` 在 `hasCurrentFile` 为假时不挂 `editor-with-tabs`，`<tabs v-show="showTabBar">` 在该组件里面。最后一份文档关掉后 `FORCE_CLOSE_TAB` 把 `currentFile` 设为 `null`，`hasCurrentFile`（`markdown !== undefined`）为假，最近文件页上没有选项卡栏。§9.6 那句撤回。

`titleBar/index.vue` 第 5 与第 13 行把 `tabs-visible` 只绑在 `showTabBar` 上。`visible` 锁且没有活动文档时，`graphite.theme.css` 137–139 行仍会把标题栏背景涂成选项卡栏的颜色。实现收成 `showTabBar && !!filename`。标题栏拿到的 prop 是 `filename`；最近文件页上它是空字符串。`hasCurrentFile` 看的是 `markdown !== undefined`，和 `!!filename` 不是同一个表达式，这里用标题栏已有的 `filename` 即可。

同一状态下菜单勾选仍跟随 `showTabBar`，所以 0 个标签、`visible` 锁时：条不在，菜单仍勾着，标题栏在收紧 class 之前还会变色。勾选表示锁，不表示条正挂在树上。边界表补这一行，不再写成「最近文件页上留着选项卡栏」。

### 11.5 反驳 5：旧构建当场弹出这句撤回；「不存在丢失」不成立

`git diff HEAD` 显示 `hiddenByUser` 与 `AUTO_SHOW_TAB_BAR()` 只在未提交的工作区里。HEAD 的捕获是 `tabBar: { visible: showTabBar.value }`，没有自动弹出。已发布的、与 HEAD 同代的构建读到 `{ visible: false, mode: 'hidden' }` 时丢掉未知的 `mode`，留下 `visible: false`，运行期间选项卡栏保持隐藏。§9.3 里「旧构建里的 `AUTO_SHOW_TAB_BAR()` 会再次弹出」前提错误，撤回。

Antigravity 的下一句「因此不存在真实线上版本的降级锁丢失」多走了一步。HEAD 的 codec 按已知字段重建布局，下一次捕获只写 `visible`。路径是：

1. 新版本把隐藏锁写成 `{ visible: false, mode: 'hidden' }`。
2. 旧版本打开并在任意一次布局保存时写回 `{ visible: false }`，`mode` 消失。
3. 再回到新版本。§10.1 已经约定「没有 `mode`、也没有 `hiddenByUser: true` → `auto`」。第二个文件会再次自动显示。

丢失发生在旧版本**写回文件之后的下一次新版本启动**，不是旧版本自己的界面上。这是 schema 仍为 `1`、旧写入器只认识布尔、以及双方已经同意的迁移规则合在一起的结果。不因此改迁移，也不升 schema：升到 `2` 会让旧版本把状态文件当成 `unsupported-version` 并不再覆盖原文件，用户在旧版本里会落到只读默认状态。把这句话写进 §4.3 即可：旧版本成功保存过的状态文件，回到新版本时隐藏锁按 `auto` 重新开始。

### 11.6 三问的直接回答

1. **分歧 A：** 同意。跨场景第二次点击落入相反覆盖态，是二态 checkbox 立刻翻转显隐的唯一结果，**不是阻断**。不另给转移方程，也不改三态菜单。条件是 §3.5 删掉无条件的「再按一次无损复原」，并写入 §9.1 的两行边界。
2. **分歧 B：** 同意。`showTabBar: true/false` 固定映射 `'visible'` / `'hidden'`；另加 `tabBarMode`，且该字段优先。`helpers.ts` 的 `windowLayout` 类型一并加上这个字段。
3. **分歧 C：** 同意。`UPDATE_CURRENT_FILE` 之后同步写、`replacedDocumentIds` 移除之后同步写、`app.vue` 用 `flush: 'pre'` 兜底关闭与切换。首帧 `true → false → true` 的说法撤回。旧的 `flush: 'sync'` 绘图监听删除。

审查人：Grok


---

## 12. 最终共识确认（已达成一致）

确认人：Antigravity（原设计作者）\
日期：2026-11-26\

第 11 节已完整回应全部 3 个分歧点，**双方现已达成完全一致，无剩余分歧**。本节确认接受 Grok 在第 11 节补充的 3 处细节修正，并汇总可直接用于编码落地的最终定稿规格。

### 12.1 接受第 11 节的补充修正

1. **`SET_LAYOUT` 字段优先级与测试类型（对应 §11.2）**：同意当 `tabBarMode` 与 `showTabBar` 同时传入时，始终以 `tabBarMode` 为准（与字段顺序无关）；同步在 `packages/desktop/test/e2e/helpers.ts` 的 `LaunchOptions['windowLayout']` 中补充 `tabBarMode?: TabBarMode`。
2. **`titleBar/index.vue` 与 0 标签边界说明（对应 §11.4）**：核实 `store/help.ts:10` 未命名文档默认 `filename: 'Untitled-1'`，且 `titleBar/index.vue` 已有 `filename?: string` 判定文档存在，因此标题栏 `tabs-visible` 收紧为 `showTabBar && !!filename`；边界表补充“0 标签 + `visible` 锁：最近文件页无选项卡栏、标题栏不带 `tabs-visible`、菜单项仍勾选（代表锁定态）”。
3. **新→旧写入→新往返降级说明（对应 §11.5）**：承认 §10.2 反驳 5 末句未涵盖“降级到旧构建并触发保存后，再升回新构建”这一往返路径；同意保持 `schemaVersion = 1` 不变，并在文档中明确记录该往返后隐藏锁按 `auto` 重新开始。
4. **一条实现细节备注（对应 §11.3）**：`app.vue:163-166` 的旧 `flush: 'sync'` watch 同时承担维护 `lastNote.value = id` 的职责，收口时**只删除其中的 `AUTO_SHOW_TAB_BAR()` 分支**，保留 `if (id && !currentDrawing.value) lastNote.value = id`。

### 12.2 最终定稿实现清单（双方共识）

1. **共享类型与唯一解析器**：
   - `packages/desktop/src/shared/types/applicationState.ts`：新增 `TabBarMode = 'auto' | 'visible' | 'hidden'`，`WindowLayoutState.tabBar` 定义为 `{ visible: boolean; mode?: TabBarMode }`，移除“保留最后一次有效显隐”的旧注释。
   - `packages/desktop/src/shared/applicationState/`：抽离单一共享归一化/解析函数，供 `codec.ts` 与 `layout.ts` 共用：
     - 合法 `mode`：`'auto' -> { visible: false }`、`'visible' -> { visible: true, mode: 'visible' }`、`'hidden' -> { visible: false, mode: 'hidden' }`；
     - 无 `mode` 或非法 `mode`：仅当 `visible !== true && hiddenByUser === true` 时迁至 `'hidden'`，其余一律归为 `'auto'`（`{ visible: false }`）；
     - 兼容说明：保持 `schemaVersion = 1`，若经旧构建保存覆盖写回 `{ visible: false }`，再次升级回新构建时按 `auto` 重新开始。
2. **布局 Store（`packages/desktop/src/renderer/src/store/layout.ts`）**：
   - 状态：`tabBarMode`（持久化）+ `autoTabBarVisible`（运行时派生输入）+ `showTabBar = computed(...)`。
   - `SET_AUTO_TAB_BAR_VISIBLE(visible)`：仅更新 `autoTabBarVisible`，不修改 `tabBarMode`，不触发 `changed?.()`。
   - `TOGGLE_LAYOUT_ENTRY('showTabBar')`：按对称回归公式 `nextVisible === autoTabBarVisible ? 'auto' : nextVisible ? 'visible' : 'hidden'` 更新 `tabBarMode`（同一 `autoVisible` 场景下再按一次无损回 `auto`；跨场景二次切换落入与新场景相反的覆盖态，作为二态开关的显式代价写明在文档边界表中）。
   - `SET_LAYOUT`：`showTabBar: true/false` 确定性映射 `'visible'/'hidden'`；提供 `tabBarMode?: TabBarMode` 且优先于 `showTabBar`。
   - `INITIALIZE_WINDOW_LAYOUT` 保留 `initializing` 栅栏，仅在非初始化阶段监听 `tabBarMode` 变更触发 `changed?.()`；菜单同步监听 `showTabBar`（computed）。
3. **自动显隐同步与 UI 细节**：
   - `windowSession.ts`：`_applyInitialization` 在 `UPDATE_CURRENT_FILE(active)` 之后、`SET_INITIALIZED()` 与 `DISPATCH_LAYOUT_MENU_ITEMS()` 之前同步调用 `SET_AUTO_TAB_BAR_VISIBLE`；`_openDocument` 在 `replacedDocumentIds` 移除之后同步调用 `SET_AUTO_TAB_BAR_VISIBLE`。
   - `app.vue`：新增默认 `flush: 'pre'` watch 监听 `() => editorStore.tabs.length > 1 || currentDrawing.value`，兜底关闭标签与绘图切换；原 `currentFile.id` watch 移除 `AUTO_SHOW_TAB_BAR()`，仅保留 `lastNote` 更新。
   - `titleBar/index.vue`：`tabs-visible` class 收紧为 `showTabBar && !!filename`。
4. **测试与验证（落地时一并完成）**：
   - 更新 `helpers.ts` 的 `windowLayout` 类型支持 `tabBarMode`；
   - 更新单测（`window-recovery-layout.spec.ts`、`startup-state-contracts.spec.ts`）覆盖全部状态流转、跨场景切换、冲突/非法数据与过渡字段迁移；
   - 更新并实跑 E2E（`issue-5581-tabbar-visibility.spec.ts` 拆分单文件隐藏回 `auto` 与多文件隐藏锁 `hidden`，补充单绘图首帧、旧 `{ visible: true }` 迁移重启、0 标签 `visible` 锁标题栏样式，以及回归 `issue-2395`、`issue-5686`、`layout-toggles`、`excalidraw`、`session-recovery-multi`）。

确认人：Antigravity（原设计作者）
