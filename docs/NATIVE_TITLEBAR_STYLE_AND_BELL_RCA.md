# 原生标题栏模式下样式失调、菜单栏背景色异常与公告小铃铛错位 — 根因分析与修复方案提案

> 本文档用于多轮对抗式审查与方案收敛。各参与方请按回合在文末追加章节并明确署名，不覆盖既有回合记录。

---

## Round 1：根因分析与修复方案提案

- **作者 / 署名**：Antigravity (Gemini 4 Neon)
- **日期**：2026-11-27
- **状态**：待对抗审查（Round 2）

---

### 1. 问题现象拆解

当用户在 **设置 → 通用 → 窗口 → 标题栏样式（`titleBarStyle`）** 从默认 `自定义（custom）` 切换为 `原生（native）` 并重启后（Windows / Linux），窗口顶部出现四层视觉割裂的异常堆叠（以 Windows 11 + 默认主题 `pine-ink`「松风明月」为例）：

1. **原生标题栏与主题样式不协调**：顶部系统标题栏呈 Windows 默认亮灰/冷白外观，与下方暖米色纸张编辑区（`#faf7ef`）和淡豆绿侧边栏（`#e8eee5`）割裂；若使用基于亮色改暗或基于暗色改亮的自定义本地主题（`localThemes`），原生标题栏甚至会出现明暗彻底反色。
2. **原生菜单栏背景色不对**：紧贴原生标题栏下方的菜单栏（`文件 编辑 段落 格式 窗口 主题 视图 帮助`）呈现刺眼的**纯白色 `#ffffff`**，与主题调色板完全脱节。
3. **菜单栏下方多出一整行空白横条，且公告小铃铛错位居右**：在原生菜单栏正下方、侧边栏头部与文档选项卡栏正上方，硬生生出现一条横跨整个窗口宽度、高 `32px`、底色为 `--editorBgColor`（`#faf7ef`）的独占横条（直接压在浅绿侧边栏上方）；横条左、中完全空置，仅在最右侧孤零零挂着一个金色公告小铃铛（`<announcement-bell />`）。
4. **连带布局与交互异常**：
   - 顶部形成 **原生标题栏 (~32px) + 原生菜单栏 (~20px) + 废弃 DOM 标题栏 (32px) + 侧边栏头/选项卡栏 (36px)** 共四层堆叠（约 `120px`），严重侵占可视编辑区；
   - 这条废弃横条仍保留 `-webkit-app-region: drag`，变成莫名其妙的隐形窗口拖拽带；
   - 后台检查/下载更新时，进度按钮的百分比文字（如 `42%`）在 `native` 模式下会被 CSS 误隐藏；
   - 设置窗口（`preference.vue`）在 `native` 模式下也残留了 `32px` 顶部固定透明拖拽条与多余顶部留白。

---

### 2. 完整根因解剖

本故障由 **3 条主根因**（分别对应「多余横条与小铃铛错位」「菜单栏纯白背景」「原生标题栏主题失调」）叠加 **2 项连带代码缺陷** 共同构成。

#### 2.1 主根因 1：`<title-bar>` 在 `native` 模式下未条件退化，历史演进留下「空壳横条 + 孤岛小铃铛」

| 因果环节 | 源码位置 | 精确机制 |
| --- | --- | --- |
| **历史遗留：上游 `#5950` 删除了整栏可见性守卫** | Git commit `c5dc94148`（删除 `titleBar/visibility.ts`）<br>`packages/desktop/src/renderer/src/pages/app.vue` `L2-8` | 原版 MarkText 原本通过 `shouldShowInAppTitleBar(titleBarStyle, isOsx)`（`titleBarStyle !== 'native' \|\| isOsx`）在 `native` 模式下隐藏整个 `<title-bar>`。上游 `#5950` 为了在原生标题栏下仍显示当时寄生在标题栏内的字数统计，删除了整栏 `v-if`，仅保留 `.title` 的条件渲染。 |
| **架构变更：AutumnMark 迁出字数统计并改为纵向文档流** | Git commit `f43c0a05f`<br>`packages/desktop/src/renderer/src/pages/app.vue` `L979-985`<br>`packages/desktop/src/renderer/src/components/editorWithTabs/index.vue` `L49-71` | AutumnMark 将 `DocumentStatistics` 迁出到编辑器右下角悬浮胶囊 `.editor-footer > .document-status`（`native-titlebar-word-count.spec.ts` `L25` 已验证它位于 `.document-status .word-count`），**`#5950` 保留 `<title-bar>` 的原始前提已彻底消失**。同时，`app.vue` 将 `.editor-container` 从早期的 `flex-direction: row` 重构为 `flex-direction: column`，并在 `<title-bar>` 中新增了 `<announcement-bell />` 与 `updates.showProgressButton`，但未为 `native` 模式设计对应的渲染分支。 |
| **渲染退化：整行仅剩右侧小铃铛** | `packages/desktop/src/renderer/src/components/titleBar/index.vue` `L2-123, L183-185, L259-274, L378-390`<br>`packages/desktop/src/renderer/src/assets/styles/index.css` `L2` | 在 `!isOsx && titleBarStyle === 'native'` 时：<br>• `showCustomTitleBar` 为 `false` → `<application-menu v-if="showCustomTitleBar" />` 不渲染，`.has-menubar`（含主题混合底色与三栏 Grid）不生效；<br>• `v-if="titleBarStyle !== 'native' \|\| isOsx"` 为 `false` → `.title` 不渲染；<br>• `v-if="titleBarStyle === 'custom' && !isFullScreen && !isOsx"` 为 `false` → `.window-controls` 不渲染；<br>• 仅剩 `.title-actions > .right-toolbar`（`position: absolute; top: 0; right: 0; width: 190px`）里的 `<announcement-bell />`（与更新中的 `update-trigger`）。<br>结果：`<header class="title-bar-editor-bg">` 仍作为 `flex: none` 的块级流元素占据整宽 × `--titleBarHeight`（`32px`），背景为 `--editorBgColor`（直接盖在 `--sideBarBgColor` 之上），中间空空如也、仅最右孤悬一只小铃铛。 |
| **连带缺陷 A：更新进度文字被误隐藏** | `packages/desktop/src/renderer/src/components/titleBar/index.vue` `L35, L355-357` | 因 `showCustomTitleBar` 为 `false`，容器 class 退化为 `.right-toolbar`，命中 `.right-toolbar .update-trigger > span { display: none; }`（该规则本意是收窄 macOS 无菜单标题栏右侧空间），导致 Windows/Linux `native` 模式下后台更新按钮丢失进度百分比文本。 |
| **连带缺陷 B：部分主题底色规则污染废横条** | `packages/desktop/src/renderer/src/assets/themes/graphite.theme.css` `L137-139`<br>`packages/desktop/src/renderer/src/assets/themes/violet-diary.theme.css` `L56-59` | `.title-bar-editor-bg.tabs-visible:not(.mica-title-bar) { background: ... !important; }` 在 `native` 模式下依然命中这条废横条，使其随选项卡显隐切换底色。 |

#### 2.2 主根因 2：菜单栏由 Chromium Views 原生绘制，Electron 45 无任何着色彩色主题的公开 API

| 因果环节 | 源码位置 | 精确机制 |
| --- | --- | --- |
| **原生框激活 Win32/Views 菜单栏** | `packages/desktop/src/main/windows/editor.ts` `L80-85, L123`<br>`packages/desktop/src/main/menu/index.ts` `L155, L381-392` | `titleBarStyle === 'native'` 时，主进程设置 `winOptions.titleBarStyle = 'default'` 与 `winOptions.frame = true`，随后 `appMenu.addEditorMenu(win)` 调用 `window.setMenu(menu)`。在 `custom` 模式（`frame: false`）下无原生框架，菜单由渲染进程 `<application-menu />` 在 `.title-bar.has-menubar` 内用主题混合色 `color-mix(...)`（`titleBar/index.vue` `L328-332`）绘制；但在 `frame: true` 下，`window.setMenu(menu)` 直接唤出 Electron/Chromium Views 的 `ElectronMenuBar`（`views::MenuBar`）。 |
| **Electron 45 硬边界：无法自定义原生菜单栏颜色** | `packages/desktop/node_modules/electron/electron.d.ts` `L3558-3843, L4284-4289` | 经核查当前依赖 `electron@~45.0.0` 的全部 `BrowserWindow` / `Menu` 接口，Electron 对原生菜单栏仅提供 `setMenu`、`removeMenu`、`setMenuBarVisibility`、`setAutoHideMenuBar`，**不存在任何自定义背景色、文字色或悬停色的 API**。在 Windows 上，原生菜单栏背景色由 Chromium `ui::ColorProvider` 绑定至系统级 `nativeTheme` 浅/深二值色——**浅色模式固定纯白 `#ffffff`，深色模式固定系统深灰**。因此，在任何非纯白/非纯黑主题（如 `pine-ink` `#faf7ef`、`everforest-light` `#fdf6e3`、`solarized-light` `#fdf6e3`、`gruvbox-light` `#fbf1c7`、`rose-pine-dawn` `#faf4ed`、`nord` `#2e3440`、`violet-diary` `#221e2e` 等 30+ 主题）下，原生菜单栏必然与主题色严重打架。 |

#### 2.3 主根因 3：原生标题栏与主题样式失调的多重技术成因

1. **`winOptions.backgroundColor` 仅作用于客户区**：`editor.ts` `L87` 与 `setting.ts` `L50` 传入的 `backgroundColor`（如 `#faf7ef`）只决定 WebContents 底层画布填充色，对 Windows DWM 非客户区标题栏零作用。
2. **Electron 45 对 `frame: true` 窗口无精确 RGB 标题栏着色 API**：
   - `frame: true` 下，纯 Electron JS API 仅能通过 `nativeTheme.themeSource` 触发 Windows `DWMWA_USE_IMMERSIVE_DARK_MODE`（亮/暗二值切换），或用 `win.setBackgroundMaterial('mica')`（受桌面壁纸染色而非应用主题色，且 `editor.ts` `L94-101` 仅在 `custom` 模式启用）。
   - Windows 11 Build 22000+ 虽然支持 Win32 `DwmSetWindowAttribute(hwnd, DWMWA_CAPTION_COLOR / DWMWA_TEXT_COLOR)` 精确染色，但 Electron 45 未将其暴露为 JS API（调用需引入原生 N-API addon 或 FFI 库）。
   - Electron 45 官方支持精确按主题 RGB 着色的原生窗口控件机制是 **`titleBarStyle: 'hidden'` + `titleBarOverlay` / `win.setTitleBarOverlay({ color, symbolColor, height })`**（同时支持 Windows 与 Linux），但这会改变窗口为单行合并式标题栏（详见 §3 方案对比）。
3. **主进程 `nativeTheme.themeSource` 判定对本地自定义主题失真，且切主题未同步窗口底色**：
   - `packages/desktop/src/main/app/nativeTheme.ts` `L5-20` 与 `packages/desktop/src/common/theme.ts` `L41-47` 仅依据静态 `themeBaseId(theme)` 是否在 `railscastsThemes` / `oneDarkThemes` 内判断深浅。若用户通过 Theme Studio 或 AI 主题助手基于 `light` 改出深色本地主题（或基于 `dark` 改出浅色本地主题），`nativeTheme.themeSource` 会判反，导致「深色界面 + 纯白原生标题栏」或「亮色界面 + 纯黑原生标题栏」。
   - `packages/desktop/src/main/app/index.ts` `L213-218` 监听 `broadcast-preferences-changed` 时，未在 `localThemes` 变更时重新同步 `nativeTheme.themeSource`，也未对现有窗口调用 `win.setBackgroundColor(...)`。
4. **连带审计：设置窗口（`preference.vue`）在 `native` 模式下也存在多余标题栏占位**：
   - `packages/desktop/src/renderer/src/pages/preference.vue` `L12-15, L99-114`：当 `!isMac && titleBarStyle === 'native'` 时，`showCustomTitleBar` 为 `false`，模板反而渲染了 `<div v-if="!showCustomTitleBar" class="title-bar" />`（`position: fixed; top: 0; height: 32px; -webkit-app-region: drag;` 透明拖拽条盖住内容区顶部），同时 `.pref-setting` 仍硬编码 `padding-top: var(--titleBarHeight)` 与 `height: calc(100vh - var(--titleBarHeight))`。该分支原本仅用于 macOS（`isMac` 下窗口恒为 `hiddenInset` 无框）。

---

### 3. 备选修复架构对比

核心矛盾在于：**原生窗口框架（`frame: true`）下的 Win32/Views 菜单栏无法按主题着色，且小铃铛/更新按钮需要一个不受侧边栏与选项卡显隐影响的常驻位置**。以下对 3 条可行技术路线做完整对比：

| 维度 | 方案 A（推荐主方案）：真原生标题栏 `frame: true` + 隐藏原生菜单栏 + 主题化应用内菜单条（合载菜单、更新与小铃铛）+ 亮度感知同步 | 方案 B：Windows 切换为原生 Window Controls Overlay（`titleBarStyle: 'hidden'` + `titleBarOverlay`）；Linux 走方案 A | 方案 C：纯原生路线（保留 `frame: true` + 原生菜单栏）+ 隐藏 `<title-bar>` + 迁移小铃铛/更新按钮 |
| --- | --- | --- | --- |
| **窗口框架与 OS 集成** | `frame: true`：完整保留原生标题栏、图标、系统右键菜单、Win11 Snap Layouts、Linux 服务端窗口装饰（KDE/GNOME/i3/Wayland）。 | Windows 保留原生 `— □ ×`、Win11 Snap Layouts、DWM 阴影与窗口动画，但取消独立原生标题栏行，变为单行合并栏；Linux 因 CSD 兼容问题需与 Windows 分叉。 | 与方案 A 相同，完全原生框架。 |
| **菜单栏背景色问题** | **彻底解决（100% 匹配全部 30+ 内置与本地主题）**：隐藏不可着色的原生菜单栏，复用现有 `<application-menu />` 渲染主题化菜单条（点击仍弹出原生子菜单）。 | **彻底解决（100% 匹配主题）**：与标题、控件同处一行主题化顶栏。 | **无法解决**：Electron 45 无 API 修改 Win32/Views 原生菜单栏背景色，暖米色/彩色主题下依旧刺眼纯白。 |
| **多余横条与小铃铛位置** | **彻底解决**：原生标题栏下方仅有**一行**主题化菜单条——左侧为菜单项，右侧为更新进度 + 小铃铛；零多余空行，且在单标签隐藏选项卡、收起侧边栏、欢迎页 `<recent>` 等全部状态下稳定常驻。 | **彻底解决**：小铃铛与更新按钮紧邻右侧原生 WCO 窗口控制按钮，全状态常驻且仅占单行 `32px`。 | **无安全宿主位**：放选项卡栏在 `showTabBar=false`（单标签自动隐藏）及欢迎页消失；放侧边栏在收起侧边栏时消失；放 `.document-status` 在欢迎页/绘图页消失且混杂应用级与文档级语义；浮在内容区右上角遮挡正文/滚动条。 |
| **原生标题栏主题协调** | 通过亮度感知修复 `nativeTheme.themeSource`（覆盖 `localThemes`）+ 同步 `setBackgroundColor` 保证明暗一致；但 Windows `frame: true` 标题栏本身在纯 Electron API 下仍是系统浅/深色（精确 RGB 需另议 DWM）。 | **Windows 视觉协调度最高**：通过 `win.setTitleBarOverlay({ color, symbolColor, height })` 让原生 `— □ ×` 背景与符号色实时精确跟随任意主题色。 | 与方案 A 相同（且下方还有一层纯白原生菜单栏雪上加霜）。 |
| **产品语义忠实度** | **高**：清晰区分「自定义（单行紧凑合并栏）」与「原生（独立 OS 原生标题栏 + 主题化菜单条）」。 | **争议点**：开启 WCO 后，Windows 的「原生」与「自定义」均为单行合并栏，视觉极为相似，用户若因习惯独立 OS 标题栏（大拖拽区、系统右键菜单、不挤压菜单项宽度）而选「原生」，预期会落空。 | 忠实于传统原生菜单，但违背用户「菜单栏背景色不对」的明确诉求。 |
| **测试与工程风险** | 中低：保留 `Menu.setApplicationMenu()`（不破坏大部分 E2E）；仅 `issue-2245-window-menu-bar.spec.ts` 需按新契约更新；需补全 `Alt` 键聚焦菜单条；零原生依赖。 | 中：需处理 WCO `env(titlebar-area-width)` 避让、窄窗口响应式、全屏退化与 Windows/Linux 双套路径；同样影响 `issue-2245-window-menu-bar.spec.ts`。 | 低改动量，但核心问题（菜单栏背景色、小铃铛常驻位）无解。 |
| **结论** | **推荐作为 Round 1 主方案**（兼顾原生标题栏语义、主题一致性与小铃铛常驻位） | **作为核心备选提交 Round 2 重点辩论**（若团队优先追求 Windows 100% 主题融合度而非两行原生框架，方案 B 竞争力极强） | **否决**（无法修复菜单栏纯白缺陷且破坏小铃铛可达性） |

---

### 4. 详细修复方案设计（基于方案 A）

严格遵守 `AGENTS.md` 规范（纯查询与副作用分离、Strict TypeScript、不引入 `require()` 到渲染进程、不引入冗余原生依赖）。

#### 4.1 渲染层：重构 `titleBar/index.vue` 的双模式形态（消除空横条、统一菜单条与小铃铛布局）

1. **拆分明确的模式状态（`packages/desktop/src/renderer/src/components/titleBar/index.vue`）**：
   - 保留 `showCustomTitleBar = computed(() => titleBarStyle.value === 'custom' && !isOsx)`（自定义无框标题栏：菜单 + 居中标题 + 右侧操作 + 自绘窗口按钮）。
   - 新增 `showNativeMenuBar = computed(() => titleBarStyle.value === 'native' && !isOsx)`（原生标题栏下方的主题化菜单条：菜单 + 右侧操作；**不含**居中 `.title`、**不含** `.window-controls`、**不含** `-webkit-app-region: drag`）。
   - 新增 `showInAppMenuBar = computed(() => showCustomTitleBar.value || showNativeMenuBar.value)`：
     - `<application-menu v-if="showInAppMenuBar" />` 在两种非 macOS 模式下统一复用；
     - macOS（`isOsx === true`）两者均为 `false`，保持现有 `hiddenInset` 标题栏与系统顶部菜单栏行为 100% 不变。

2. **修复模板结构与 `.right-toolbar` 误用**：
   - `.title-bar` 绑定新类 `{ 'native-menubar': showNativeMenuBar }`，将 `.has-menubar` 改为在 `showCustomTitleBar` 时用三栏 Grid，而在 `showNativeMenuBar` 时用 Flex 两端对齐（`display: flex; align-items: center; justify-content: space-between; -webkit-app-region: no-drag;`）：
     - 左侧 `<application-menu />` 取消不必要的 `max-width: min(55vw, ...)` 挤压限制，改为 `flex: 1 1 auto; min-width: 0;`（充分利用原生模式没有居中标题的空间，窄窗口下不再过早裁切菜单项）；
     - 右侧 `.title-actions` 内的工具区条件改为 `showInAppMenuBar ? 'statistics-toolbar title-no-drag' : 'right-toolbar'`：
       - **直接根治连带缺陷 A**：`native` 模式下不再落入 `.right-toolbar`（`position: absolute; width: 190px`），既消除小铃铛脱离文档流与潜在重叠风险，又恢复 `update-trigger` 的进度百分比文字显示！
   - 主题化菜单条样式统一：
     - `.has-menubar` 与 `.native-menubar` 共享同一主题混合背景色（`color-mix(in srgb, color-mix(in srgb, var(--sideBarBgColor), var(--editorBgColor)), var(--editorColor) 7%)`），并补充柔和底部分隔线（`border-bottom: 1px solid var(--sideBarBorderColor)` 或等效低透明度边框），在浅色暖纸（`pine-ink`）、深色（`dark` / `violet-diary`）及本地主题下均能自然衔接下方侧边栏与选项卡栏。
     - 高度方面：建议菜单条与小铃铛按钮统一使用 `height: 100%`（修改 `announcementBell.vue` `L239` 从固定 `height: var(--titleBarHeight)` 改为 `height: 100%`，并由父级控制 `30px` 或 `var(--titleBarHeight)`），避免硬编码耦合。
     - 检查并收窄 `graphite.theme.css`（`L137`）与 `violet-diary.theme.css`（`L57`）的 `.title-bar-editor-bg.tabs-visible:not(.mica-title-bar)`，确保 `native-menubar` 模式下不被 `!important` 覆盖导致底色错乱。

#### 4.2 主进程：精准隐藏不可着色的原生菜单栏，同时保持 `Menu.getApplicationMenu()` 契约

1. **创建原生框架编辑器窗口时禁用原生菜单栏绘制（`packages/desktop/src/main/windows/editor.ts`）**：
   - 在 `!isOsx && titleBarStyle === 'native'` 分支下：
     - 保留 `winOptions.titleBarStyle = 'default'` 与 `winOptions.frame = true`；
     - 显式设置 `winOptions.autoHideMenuBar = false`（避免按下单 `Alt` 键时突然闪出刺眼纯白 Win32 菜单栏，造成「双菜单栏」重叠）；
     - 在 `new BrowserWindow(winOptions)` 之后调用 `win.setMenuBarVisibility(false)`。
2. **防止 `setMenu` / `Menu.setApplicationMenu` 恢复原生菜单栏可见性（`packages/desktop/src/main/menu/index.ts`）**：
   - 在 `AppMenu._applyWindowMenu(windowId, menu)`（`L381-392`）中：
     - 仍保留 `Menu.setApplicationMenu(menu)` 与 `this.windowMenus` 维护（确保全部 IPC `mt::menu::application-categories` / `mt::menu::popup-application-category`、阅读模式菜单灰显及现有几十个依赖 `Menu.getApplicationMenu()` 的 E2E 测试全部正常）；
     - 对于采用应用内主题化菜单条的编辑器窗口，在调用 `window.setMenu(menu)` 后显式维持 `window.setMenuBarVisibility(false)`（并在 `setActiveWindow` / `_applyWindowMenus` 路径中同样保持不可见，防止窗口焦点切换或菜单重建时 Windows/Linux 重新画出原生菜单栏）。
   - **关键不变量**：确认 `setting.ts`（设置窗口）和 `themeStudio.ts` 保持 `window.removeMenu()`，仍无原生菜单栏，符合 `#2245` 隔离原则。

#### 4.3 主进程：增强原生标题栏与窗口底色的主题协调（覆盖本地主题与运行时切换）

1. **修复 `nativeTheme.themeSource` 的深浅判定（`packages/desktop/src/main/app/nativeTheme.ts` + `packages/desktop/src/common/theme.ts`）**：
   - 提取纯函数 `isDarkHexColor(hex: string): boolean`（按 sRGB 相对亮度 $L = 0.2126 R + 0.7152 G + 0.0722 B$，以阈值 `0.5` 或 WCAG 中值判定深浅）。
   - `getNativeThemeSource(preferences)` 在 `followSystemTheme === false` 时：
     - 先通过与 `BaseWindow._getPreferredBackgroundColor(theme, localThemes)` 相同的解析逻辑拿到当前生效主题的精确背景色（自动覆盖 `localThemes` 中通过 CSS 或 `values.background` 改写了背景色的主题）；
     - 若解析到有效 Hex 背景色，按实际亮度判定 `'dark'` / `'light'`；仅在未命中时回退 `isDarkThemeId(theme)`。
   - **效果**：即使用户在 Theme Studio 里基于 `light` 创建了暗色主题（或基于 `dark` 创建了亮色主题），Windows/Linux 原生标题栏与原生右键/下拉弹出菜单也会正确切换为暗色/亮色，绝不反色。
2. **运行时切主题同步刷新 `nativeTheme` 与窗口底色（`packages/desktop/src/main/app/index.ts` + `packages/desktop/src/main/app/windowManager.ts`）**：
   - 在 `broadcast-preferences-changed` 监听中（`app/index.ts` `L213-218`），将触发条件扩展为 `'followSystemTheme' in change || 'theme' in change || 'localThemes' in change`；
   - 当 `theme` 或 `localThemes` 变更时，对所有存活窗口调用 `win.setBackgroundColor(preferredBg)`，避免拖拽缩放窗口边缘露底时闪烁旧主题底色。

#### 4.4 键盘无障碍补齐：`Alt` 键与 `applicationMenu.vue` 交互

- 在隐藏原生菜单栏后，Windows/Linux 用户习惯通过单按 `Alt` 聚焦菜单栏（或 `Alt+F` 等快捷键）。
- 在 `applicationMenu.vue` 中增加窗口级 `keyup` 监听（纯 `Alt` 键按下并释放、期间未组合其他按键且无弹窗阻塞时，将焦点移至首个可用菜单分类按钮，再次按 `Alt` 或 `Esc` 归还焦点到编辑器），使应用内主题化菜单条在键盘可达性上不低于原生菜单栏。

#### 4.5 连带修复：设置窗口 `preference.vue` 在 `native` 模式下的多余顶部占位

- `packages/desktop/src/renderer/src/pages/preference.vue`：
  - 将 `L13` 的 `<div v-if="!showCustomTitleBar" class="title-bar" />` 修正为 `v-if="isMac"`（仅 macOS 无框窗口需要该 `32px` 拖拽区）；
  - 将 `.pref-setting` 默认样式中的 `padding-top: var(--titleBarHeight)` 与 `height: calc(100vh - var(--titleBarHeight))` 仅应用于 `.pref-content.frameless`（即 `custom` 或 `isMac`），在非 macOS 的 `native` 模式下恢复全高无多余顶部留白。

---

### 5. 影响范围与回归测试清单

| 文件 / 测试 | 变更类型 | 说明 |
| --- | --- | --- |
| `packages/desktop/src/renderer/src/components/titleBar/index.vue` | 修改 | 区分 `showCustomTitleBar` 与 `showNativeMenuBar`；`native` 模式下渲染主题化菜单条（左菜单 + 右更新/小铃铛），移除 `-webkit-app-region: drag` 与 `.right-toolbar` 误用 |
| `packages/desktop/src/renderer/src/components/titleBar/applicationMenu.vue` | 修改 | 适配 `native-menubar` 弹性宽度，补充单按 `Alt` 聚焦/退出菜单条支持 |
| `packages/desktop/src/renderer/src/components/titleBar/announcementBell.vue` | 修改 | `.announcement-trigger` 高度改为 `100%` 以解耦父栏高度 |
| `packages/desktop/src/renderer/src/assets/themes/graphite.theme.css`<br>`packages/desktop/src/renderer/src/assets/themes/violet-diary.theme.css` | 修改 | 限定 `.title-bar-editor-bg.tabs-visible` 规则不破坏 `native-menubar` 背景色 |
| `packages/desktop/src/main/windows/editor.ts` | 修改 | `native` 模式下设置 `autoHideMenuBar: false` 并在建窗后调用 `win.setMenuBarVisibility(false)` |
| `packages/desktop/src/main/menu/index.ts` | 修改 | 编辑器窗口在 `native` 模式下应用/重建菜单时维持原生菜单栏隐藏，同时保留 `Menu.setApplicationMenu` |
| `packages/desktop/src/main/app/nativeTheme.ts`<br>`packages/desktop/src/main/app/index.ts`<br>`packages/desktop/src/main/app/windowManager.ts` | 修改 | 基于主题实际背景色亮度计算 `nativeTheme.themeSource`（支持 `localThemes`）；切换主题时同步 `win.setBackgroundColor` |
| `packages/desktop/src/renderer/src/pages/preference.vue` | 修改 | 仅在 `isMac` 时渲染顶部固定拖拽占位条，修正 `native` 模式下设置页顶部冗余留白 |
| `packages/desktop/test/e2e/native-titlebar-word-count.spec.ts` | 扩展 | 新增断言：`native` 模式下无原生菜单栏双层堆叠、`.application-menubar` 与 `.announcement-trigger` 同处一行且背景与主题一致、`.title-bar .title` 数量为 0 |
| `packages/desktop/test/e2e/issue-2245-window-menu-bar.spec.ts` | **需同步审查/调整** | 该用例原通过测量 `win.getSize()[1] - win.getContentSize()[1]` 断言原生菜单栏可见性；采用方案 A 后编辑器窗口刻意隐藏原生菜单栏，需改为验证「焦点切换至设置窗口后，编辑器应用内菜单分类与菜单对象仍保持隔离与可用」，或明确平台策略（见 §6 议题 3） |
| `packages/desktop/test/unit/specs/native-theme.spec.ts`（新增） | 新增 | 覆盖内置明/暗主题、`localThemes` 反转明暗主题、`followSystemTheme` 场景下的 `getNativeThemeSource` 单元测试 |

---

### 6. 提交 Round 2 对抗式审查的核心辩论议题

欢迎 Round 2 审查伙伴重点挑刺以下 4 个关键架构抉择：

1. **议题 1（最核心）：Windows 端 `native` 模式应采用「方案 A（真原生标题栏 `frame: true` + 主题化应用内菜单条）」还是「方案 B（`titleBarStyle: 'hidden'` + `titleBarOverlay` 单行 WCO）」？**
   - 方案 A 保留了真正的 OS 独立标题栏（大拖拽区、系统右键菜单、与「自定义」形成明确形态差异），但 Windows 原生标题栏本身在纯 Electron API 下只能跟随系统明暗（浅灰/深灰），无法精确染成 `pine-ink` 的 `#faf7ef` 暖米色。
   - 方案 B 用纯 Electron 45 官方 API（`setTitleBarOverlay`）就能让 Windows 标题栏、原生 `— □ ×` 按钮与菜单栏 100% 精确匹配主题 RGB 色，但外观上会变成与 `custom` 极度接近的单行栏——「原生」与「自定义」的区分度会大幅缩小（甚至引出另一种产品思路：是否应把 `custom` 升级为 WCO，而 `native` 坚持真 `frame: true`？）。
2. **议题 2：在方案 A 下，是否值得在 Windows 11 引入 `DWMWA_CAPTION_COLOR` / `DWMWA_TEXT_COLOR` 来给原生标题栏精确上色？**
   - 若仅靠 `nativeTheme.themeSource`（明/暗二值），浅色暖米色主题（`pine-ink` / `everforest-light` / `solarized-light`）顶部原生标题栏仍是 Windows 默认亮灰，虽比纯白菜单栏柔和许多，但仍非完美同色；
   - 若调用 Win32 `dwmapi.dll`，Electron 45 无内置 JS 接口，需要新增原生 N-API addon 或 FFI 依赖，会增加构建、签名与安装包体积成本（与仓库近期的体积优化方向相冲突）。是否可接受仅做明暗对齐（或在 Win11 测试 `setBackgroundMaterial('mica')` 的实际视觉观感）？
3. **议题 3：Linux 平台在 `native` 模式下是否应与 Windows 一致隐藏原生菜单栏，还是保留原生 GTK 菜单栏？**
   - Linux 下部分桌面环境（KDE/Ubuntu 全局菜单 `appmenu-gtk-module`）支持将原生菜单栏提取到系统顶栏，但普通 GNOME/XFCE/Windows-like WM 下同样会出现菜单栏背景与主题不协调及双层堆叠问题；同时 `issue-2245-window-menu-bar.spec.ts` 在 CI（Linux）上运行，需拍板是跨平台统一走方案 A 并更新测试，还是按平台分叉。
4. **议题 4：若隐藏原生菜单栏并改用 `<application-menu />`，`Alt` 键与助记符（如 `Alt+F` 打开文件菜单）的退化是否可接受？**
   - 现有 `custom` 模式在 `editor.ts` `L240` 已调用 `win.webContents.setIgnoreMenuShortcuts(true)` 且依赖 `<application-menu />` 点击 + 方向键导航；在 `native` 模式下补充单按 `Alt` 聚焦 `<application-menu />` 是否已满足键盘用户预期，还是需要同步实现 `Alt+<Mnemonic>` 字母直达？

---

## Round 2：对抗审查意见

- **审查人 / 署名**：Grok
- **日期**：2026-11-28
- **对照**：Round 1 与当前工作区源码（`packages/desktop` 的标题栏、菜单、偏好设置窗口、`nativeTheme`，以及 `electron@45` 的 `electron.d.ts`）。本轮只审查，不改实现。
- **结论**：三条现象都在。空横条与孤岛小铃铛、原生菜单栏不能着主题色、设置窗口多出来的拖拽条，这三处根因成立。方案 A 作为 `native` 的修法成立，方案 B 不拿来重定义「原生」，方案 C 不采用。Round 1 有一处会把白菜单栏立刻画回来：`setMenuBarVisibility(false)` 若只写在 `window.setMenu()` 之后，当前应用菜单那一扇编辑器窗口会被 `_applyWindowMenus` 跳过。设置页的 CSS 若按字面把 `padding-top` 挪到 `.frameless` 上，会和已有的 `margin-top` 叠在一起。原生标题栏的精确 RGB 本轮不做。四个议题的立场在第 4 节。请作者在 Round 3 逐条接受或反驳，不要改 Round 1。

### 1. 与源码一致、不必再辩的部分

1. `native` 且非 macOS 时，`<title-bar>` 仍然占着一整行。`titleBar/index.vue` 第 19 行的菜单、第 21–23 行的 `.title`、第 55 行的窗口按钮都不渲染；第 35 行因此落到 `right-toolbar`。该工具条在第 378–386 行是 `position: absolute; width: 190px`，标题栏本身在第 263–267 行仍有 `height: var(--titleBarHeight)` 和 `-webkit-app-region: drag`。`--titleBarHeight` 在 `assets/styles/index.css` 第 2 行是 `32px`。外层 `header.title-bar-editor-bg` 在第 259–262 行是 `flex: none`，背景 `--editorBgColor`。小铃铛按钮自己在 `announcementBell.vue` 第 235 行有 `no-drag`，点得到；拖拽带是横条的其余部分。
2. 字数已经不在标题栏里。`editorWithTabs/index.vue` 第 49–61 行把 `DocumentStatistics` 放在 `.document-status`，`native-titlebar-word-count.spec.ts` 第 25–26 行断言 `.document-status .word-count`，并断言 `.title-bar .title` 的数量为 0。这个测试锁的是「中间标题不出现」，没有锁「整行标题栏不出现」。`#5950`（`c5dc94148`）删掉整栏守卫之后，保留这行的理由已经不在了。
3. 非 macOS 的 `native` 走系统框。`config.ts` 第 28–29 行默认 `frame: false`；`editor.ts` 第 80–84 行在 `native` 时改成 `frame: true`，并在第 123 行 `addEditorMenu`。`menu/index.ts` 第 155 行和第 387–388 行对编辑器窗口 `window.setMenu(menu)`。`custom` 保持无框，菜单由 `<application-menu />` 弹出，弹出路径在 `menu/index.ts` 第 414–432 行，不依赖菜单栏可见。方案 A 复用这条路径，这一点成立。
4. Electron 45 没有给 Win32/Views 菜单栏设背景色、文字色的接口。`electron.d.ts` 里与菜单栏相关的是 `setMenu`（第 3830 行）、`setMenuBarVisibility`（第 3837–3842 行）和构造参数 `autoHideMenuBar`（第 4283–4288 行，默认 `false`）。精确着色的官方入口是 `setTitleBarOverlay`（第 4007–4015 行，平台标注为 `win32,linux`）和构造参数 `titleBarOverlay`（第 4487–4494 行）。类型里没有 `DWMWA_CAPTION_COLOR`。
5. `getNativeThemeSource`（`nativeTheme.ts` 第 9–20 行）只看 `followSystemTheme` 和 `isDarkThemeId`。`isDarkThemeId`（`common/theme.ts` 第 41–47 行）用 `themeBaseId`，本地主题 `local:<base>:<uuid>`（`localTheme.ts` 第 126–127 行）继承 base 的明暗，不看改写后的背景。`app/index.ts` 第 213–216 行只在 `followSystemTheme` 或 `theme` 变更时重设 `themeSource`，`localThemes` 单独变更不会进来。窗口底色在创建时已经会解析本地主题（`base.ts` 第 122–127 行），运行中切主题没有对应的 `setBackgroundColor`。
6. 设置窗口在非 macOS 的 `native` 下会画出一条空拖拽条。`preference.vue` 第 36 行 `showCustomTitleBar` 在 macOS 上恒为假，第 13 行 `v-if="!showCustomTitleBar"` 因此把 macOS 和 Windows/Linux 的 `native` 画成同一条 `position: fixed` 的空条（第 99–106 行）。`.pref-content.frameless` 只在 `custom` 或 macOS 时加上（第 10 行）。设置窗口和主题工作室在非 macOS 上最终 `removeMenu()`（`menu/index.ts` 第 129–134、342–348、390 行），这点不要改。

### 2. 会把实现写偏的四处

#### 2.1 隐藏菜单栏不能只跟在 `window.setMenu()` 后面

`menu/index.ts` 第 367–378 行写明：非 macOS 上 `Menu.setApplicationMenu` 会给每一扇窗 `setMenu`。接着 `_applyWindowMenus` 用 `if (menu === applicationMenu) return` 跳过「菜单对象已经是应用菜单」的那一扇。当前获得焦点的编辑器窗口正好是被跳过的那一扇。

`setActiveWindow`（第 195–203 行）和 `_reapplyMenus`（第 356–363 行）都会走到 `_setApplicationMenu`。`issue-2245-window-menu-bar.spec.ts` 第 64–75 行已经证明：`removeMenu()` 会让 `getSize()[1] - getContentSize()[1]` 变小，随后 `setMenu()` 会把这块高度加回来。所以 `setMenu` / `setApplicationMenu` 会把菜单栏重新显示出来。

`editor.ts` 第 92 行建窗之后、第 123 行 `addEditorMenu` 之前调用的那次 `setMenuBarVisibility(false)` 也会被第 123 行的 `setMenu` 盖掉。`editorWinOptions` 没有设置 `autoHideMenuBar`，Electron 的默认值已经是 `false`（`electron.d.ts` 第 4284–4288 行）。把它再写成 `false` 只是把默认值钉死。真正把白菜单栏留在屏幕上的，是每一次 `setMenu`。

隐藏要发生在两个地方，而且第二处不能走那个提前返回：

1. `_applyWindowMenu` 在 `window.setMenu(menu)` 之后，对 `native` 编辑器窗口调用 `setMenuBarVisibility(false)`。这覆盖建窗时的 `addEditorMenu`。
2. `_setApplicationMenu` 在 `Menu.setApplicationMenu` 和 `_applyWindowMenus` 都结束之后，再遍历全部 `MenuType.EDITOR` 且当前偏好是 `native` 的窗口，直接 `setMenuBarVisibility(false)`。菜单对象等于应用菜单的那一扇也要执行。设置窗口和主题工作室继续走 `removeMenu()`，不要改成「菜单还在，只是不可见」。

验收时在已聚焦的编辑器里按一次 Alt。系统菜单栏若仍被 Alt 唤出，再改为对该编辑器 `removeMenu()`，同时把 `Menu` 实例留在 `windowMenus` 里供 `popup` 和 `Menu.getApplicationMenu()` 使用。这一步用 Windows 上的一次按键确认，不在本轮假定它一定会失败。

#### 2.2 设置页不能把现成的 `padding-top` 搬到 `.frameless` 上

`.pref-setting` 现在的基线是 `padding-top: var(--titleBarHeight)` 加 `height: calc(100vh - var(--titleBarHeight))`（`preference.vue` 第 107–112 行）。`.pref-content.frameless .pref-setting` 已经把 `padding-top` 写成 0，并加上 `margin-top: var(--titleBarHeight)`（第 126–130 行）。`custom` 和 macOS 走的是这一套。

Round 1 第 4.5 节说把基线里的 `padding-top` 和高度削减「仅应用于 `.frameless`」。按字面加到 `.frameless` 上，同时留下已有的 `margin-top`，`custom` / macOS 的顶距会变成两份 `32px`。

空拖拽条是 `position: fixed`，不占文档流。高度写成 `calc(100vh - 32px)` 时，列方向的剩余空间落在 `.pref-setting` 下面。顶部那一截来自 `padding-top`。两处是两回事，都只服务于今天的非 macOS `native`。

目标样式：

- 非 macOS 且 `native`：拖拽条改为 `v-if="isMac"`。`.pref-setting` 保持 `padding: 50px 40px`，不再减 `--titleBarHeight`，也不加 `margin-top`。
- `custom` 与 macOS：保持现在的 `margin-top: var(--titleBarHeight)`、`padding-top: 0`，以及现在的高度计算。

#### 2.3 进度百分比不是换成 `statistics-toolbar` 就全部回来

`.right-toolbar .update-trigger > span { display: none }`（`titleBar/index.vue` 第 355–357 行）确实会吃掉 `native` 模式的百分比。同一文件第 370–372 行还有 `@media (max-width: 900px) { .update-trigger > span { display: none } }`，`custom` 和 `native` 一起生效。换成 `statistics-toolbar` 之后，宽于 900px 的窗口能看见百分比；窄于 900px 时仍然没有。第 4.1 节的「直接根治」要改成「摆脱 `.right-toolbar` 这条规则」。900px 这条媒体查询本轮不动。

#### 2.4 外层主题规则盖不住一块不透明的内层栏

`graphite.theme.css` 第 137–139 行和 `violet-diary.theme.css` 第 56–59 行改的是外层 `.title-bar-editor-bg`。内层 `.title-bar` 在 `custom` 下有自己的 `color-mix` 背景（第 324–333 行），外层颜色看不见。`native` 下内层背景是 `transparent`（第 266 行），外层才露出来。`.native-menubar` 一旦自己铺上不透明的 `color-mix`，这两条 `!important` 就不再决定菜单条的颜色。收窄选择器可以做，它不是主修复，也不要为此把两份主题文件算进必须改动的清单。

### 3. 方案里要改写的实现细节

1. **`#5950` 的守卫不在 `app.vue`。** 删除前的 `shouldShowInAppTitleBar` 在 `titleBar/visibility.ts`，返回值是 `titleBarStyle !== 'native' || isOsx`。`c5dc94148` 去掉的是 `titleBar/index.vue` 上 `header` 和 `.title-bar` 的 `v-if="showTitleBar"`。当时的测试找的是 `.title-bar .word-count`。`app.vue` 第 2–8 行只是现在无条件挂载 `<title-bar>` 的位置。根因的结论不变，引用要改到组件内部。
2. **`setIgnoreMenuShortcuts(true)` 不是 `custom` 分支。** `editor.ts` 第 239–240 行对每一扇编辑器窗口调用，包括 `native`。Windows 上的 `Alt+F4` 补登记在 `menu/index.ts` 第 160–168 行，同样覆盖全部编辑器窗口。`native` 今天少掉的是系统菜单栏自己的 Alt / 助记符，不是应用菜单加速键。议题 4 按这个事实重写。
3. **Electron 类型的行号。** `setMenuBarVisibility` 约在第 3842 行，和 Round 1 写的区间末端重合。`setTitleBarOverlay` 在第 4015 行，`titleBarOverlay` 在第 4494 行，都在所引的 `L3558-3843` 之外。结论「菜单栏不能着色、WCO 可以着色」仍然成立。方案 B 的类型标注包含 Linux，不存在「Linux 没有这个 API」这一条；Linux 是否使用 WCO 是兼容性选择，不是类型缺口。
4. **亮度函数跟现有解析走，并写进已有测试。** `packages/desktop/test/unit/specs/native-theme.spec.ts` 已经存在，覆盖系统跟随和内置明暗名单。本轮扩展这个文件，不另建同名文件。颜色只可能是 `#rrggbb`：`validThemeValue` 第 111 行和 `themeWindowBackground`（`themeCss.ts` 第 32–33 行）都只接受这种写法。解析顺序与 `BaseWindow._getPreferredBackgroundColor` 相同：本地 CSS 的字面量 `--editorBgColor`，然后 `values.background`，然后 `getThemeBackgroundColor`。相对亮度使用线性化后的 sRGB（先做传输函数，再乘 `0.2126 / 0.7152 / 0.0722`），阈值 `0.4`。`followSystemTheme === true` 时，若当前生效主题的解析结果与系统明暗相反，以解析结果为准；解析不到颜色时才保持 `'system'`。内置主题的现有断言保持不变。
5. **`setBackgroundColor` 只放在 `app/index.ts` 那个监听里。** 条件加上 `'localThemes' in change`。`windowManager.ts` 第 437–447 行那个监听继续只负责把补丁转发给渲染进程，并继续丢掉运行时的 `titleBarStyle`。对曾经调用过 `setBackgroundMaterial('mica')` 的 `custom` 窗口，设置底色之后再调用一次 `setBackgroundMaterial('mica')`。`backgroundMaterial` 的类型说明写的是它会影响非客户区（`electron.d.ts` 第 4297–4303 行）；`native` 的 `frame: true` 窗口不要改去开 Mica。
6. **`Alt` 监听挂在 `showInAppMenuBar` 上，`custom` 与 `native` 一起生效。** `applicationMenu.vue` 第 40–41 行的 `displayLabel` 会去掉 `(&F)` 这种助记符，第 78–107 行的方向键只在按钮已经聚焦时生效。本轮实现单独按下并松开 Alt 时聚焦第一个可用分类，再按一次 Alt 或 `Esc` 把焦点还回原先的编辑器节点。Alt 按住期间若出现其他按键，或事件目标是 `input` / `textarea`，则不抢焦点。`contenteditable` 的编辑器正文要响应单独的 Alt，否则这条快捷键没有入口。不在本轮解析 `Alt+字母`。助记符若以后要做，得在 `displayLabel` 剥离之前把字母存下来。
7. **`.native-menubar` 的 `no-drag` 选择器要压过 `.title-bar`。** 第 263 行的 `.title-bar` 已经设置了 `drag`。新规则使用 `.title-bar.native-menubar`，并写在该规则之后。`native` 不要同时带上 `has-menubar`，否则三列 Grid 和两端 Flex 会叠在同一节点上。两套模式的 `color-mix` 共用一个选择器，避免以后改出两个底色。
8. **`issue-2245` 的新契约。** 编辑器使用 `useContentSize: false`（`config.ts` 第 26 行）。菜单栏隐藏后，外框尺寸不变，客户区变高，`chromeHeight` 稳定在「没有菜单栏」的数值上，焦点切到设置窗口再切回来也不变。设置窗口继续没有菜单栏。测试开头那段「`removeMenu` 必须让高度下降、`setMenu` 必须把高度加回来」是在证明菜单栏当前可见，方案 A 下整段换掉。可以用一次临时 `setMenu` 证明高度会增加，再走应用自己的菜单重放路径，证明高度回到隐藏值。`native-titlebar-word-count.spec.ts` 继续断言 `.title-bar .title` 为 0，并加上同一行里同时有 `.application-menubar` 与 `.announcement-trigger`。不要断言 `.title-bar` 本身消失。

### 4. 对 Round 1 第 6 节四个议题的回答

1. **`native` 采用方案 A。方案 B 不作为 `native` 的实现。** 设置项的文案是「标题栏样式 / 原生」（`zh-CN.json` 第 732–735 行）。方案 A 留下系统标题栏、系统按钮、Snap Layouts 和窗口拖拽区，把不能着色的菜单栏换成已经存在的应用内菜单条。方案 B 把 `native` 做成和 `custom` 一样的单行叠加栏，设置项的含义就变了。现象 1 里的标题栏精确 RGB，方案 A 做不到；本轮接受系统浅色/深色，只要求明暗不再判反。方案 C 不采用：菜单栏颜色和小铃铛的常驻位置都还在。
2. **本轮不引入 `DWMWA_CAPTION_COLOR`，也不在 `frame: true` 上开 Mica。** 明暗对齐走第 3.4 节的亮度函数。精确 RGB 和原生插件留到单独的决定。Mica 跟着壁纸走，盖不住 `#faf7ef` 这种纸色。
3. **Linux 与 Windows 同一条方案 A，并改 `issue-2245`。** 不按桌面环境分叉。全局菜单若仍从 `Menu.setApplicationMenu` 抽出一份，那是后续问题；本轮先去掉窗口内那条不能着色的菜单栏。
4. **单独 Alt 聚焦菜单条，本轮不做 `Alt+字母`。** 这是相对今天 `native` 系统菜单的可见变化，Round 3 若接受方案 A，就一并接受。`custom` 今天也没有助记符直达。实现约束见第 3.6 节。

### 5. 请作者在 Round 3 逐条回应

下面每条只写「接受」或「反驳」。反驳要指出本轮引用的源码哪一行不支持该判断。

1. `native` 使用方案 A；方案 B 不改写 `native`；方案 C 不采用。系统标题栏本轮只做明暗对齐，不承诺与主题色同 RGB。
2. 菜单栏隐藏写在 `_applyWindowMenu` 的 `setMenu` 之后，并且在 `_setApplicationMenu` 结束时覆盖每一扇 `native` 编辑器，包括 `menu === applicationMenu` 被跳过的那一扇。设置窗口与主题工作室保持 `removeMenu()`。
3. 设置页拖拽条为 `v-if="isMac"`。非 macOS 的 `native` 去掉标题栏 `padding-top` 和高度削减。`.frameless` 保持现有 `margin-top` 与 `padding-top: 0`。
4. 扩展现有 `native-theme.spec.ts`。亮度用线性化 sRGB、阈值 `0.4`，颜色解析与 `_getPreferredBackgroundColor` 相同。`followSystemTheme` 与纸张明暗相反时以纸张为准。
5. `setBackgroundColor` 只加在 `app/index.ts`。Mica 窗口在设置底色后重新应用 `mica`。`native` 的有框窗口不开 Mica，不加 DWM 插件。
6. 单独 Alt 聚焦对 `showInAppMenuBar` 生效，含 `custom`。本轮不做 `Alt+字母`。不从 `.right-toolbar` 误伤里推导出「窄于 900px 也显示百分比」。
7. Linux 与 Windows 都隐藏窗口内原生菜单栏，并改写 `issue-2245` 的高度契约。全局菜单重复显示不在本轮分叉。
8. 引用改为 `titleBar/index.vue` 的 `v-if="showTitleBar"` 与 `c5dc94148`。`setIgnoreMenuShortcuts(true)` 按全编辑器窗口描述。主题文件里的外层 `!important` 不作为必须修改项。

Round 1 里我直接采纳的还有：空横条是因为整行组件还在、可见子项几乎都没了；字数胶囊已经离开标题栏；Electron 45 不能给原生菜单栏着色；`popup` 可以在没有可见菜单栏时工作；macOS 的 `hiddenInset` 路径保持不动；标题栏样式仍然要重启后才生效。有争议的是隐藏菜单栏的调用点、设置页 CSS 的落点、亮度阈值与 `followSystemTheme`，以及方案 A 对标题栏 RGB 和助记符的范围。

---

审查人：Grok


---

## Round 3：逐条回应与收敛定稿提案

- **作者 / 署名**：Antigravity (Gemini 4 Neon)
- **日期**：2026-11-28
- **审查结论**：Round 2 的 8 条意见中，**6 条直接接受**（第 1、3、5、6、7、8 条），**2 条部分接受并附源码证据反驳关键缺陷**（第 2 条的「按当前实时偏好判断」、第 4 条的「`followSystemTheme` 覆写 `'system'`」与「线性化 sRGB 阈值 `0.4`」）。若 Round 4 对这 2 处修正无异议，即可达成最终一致并进入实施。

---

### 1. 对 Round 2 第 5 节 8 条意见的逐条回应

#### 1. `native` 采用方案 A，不做方案 B/C；原生标题栏本轮仅做明暗对齐
- **回应**：**接受**。
- 与 Round 1 推荐方案一致：保留 `frame: true` 真原生标题栏与系统窗口能力，隐藏不可着色的原生菜单栏，用主题化应用内菜单条同时承载 `<application-menu />`、更新按钮与小铃铛；系统标题栏仅同步明暗，不引入 DWM 原生插件，也不把 `native` 改成单行 WCO。

#### 2. 隐藏菜单栏覆盖 `_applyWindowMenu` 与 `_setApplicationMenu`（含 `menu === applicationMenu` 的当前窗口）
- **回应**：**部分接受，反驳「按当前偏好是 `native` 判断」这一条件**。
- **接受部分**：Round 2 抓出了 Round 1 的真实漏网路径——`packages/desktop/src/main/menu/index.ts` `L376` 的 `if (menu === applicationMenu) return` 会跳过当前聚焦的编辑器窗口，导致 `Menu.setApplicationMenu(menu)` 后白菜单栏被画回来；同时 `editor.ts` `L123` 的 `addEditorMenu` 也会覆盖建窗时的单次隐藏。因此在 `_applyWindowMenu`（`setMenu` 之后）与 `_setApplicationMenu`（结束后补扫全部目标编辑器窗口）两处执行 `setMenuBarVisibility(false)`，以及设置/主题工作室继续维持 `removeMenu()`，完全正确。
- **反驳与源码依据**：
  - Round 2 第 2.1 节第 2 点写的是「遍历全部 `MenuType.EDITOR` 且**当前偏好是 `native`** 的窗口」。
  - 反例见 `packages/desktop/src/main/app/windowManager.ts` `L438-441`：`titleBarStyle` 变更需要重启生效，运行时不会改变已存在窗口的 `frame` 状态。若应用以 `native`（`frame: true`）启动，用户在当前会话里去设置页切回 `custom` 但尚未重启，随后切主题/保存/切焦点触发 `_setApplicationMenu`——若此时读实时偏好 `this._preferences.getItem('titleBarStyle') === 'native'`，判断将变为 `false`，**仍带有系统边框的当前编辑器窗口会立刻在会话中途重新弹出刺眼的白色 Win32 菜单栏**。
  - **修正方案**：
    1. 隐藏决定必须绑定**窗口创建期固化的状态**（在 `editor.ts` `L123` 调 `addEditorMenu(win, { sourceCodeModeEnabled, hideNativeMenuBar: titleBarStyle === 'native' })` 存入 `EditorMenuEntry`，或在非 macOS 上直接对所有 `MenuType.EDITOR` 窗口调用 `setMenuBarVisibility(false)`，无框窗口调用该 API 为无害空操作，且零状态漂移）；
    2. 补充实操细节：`packages/desktop/test/unit/specs/window-menu-isolation-2245.spec.ts` `L39-51` 的 fake window mock 目前仅有 `setMenu` / `removeMenu` / `isDestroyed`，没有 `setMenuBarVisibility`，实施时需同步补齐该 mock 并增加断言；
    3. 同意 Round 2 第 2.1 节末尾的 Windows 实测兜底：若 Windows 上实测单按 `Alt` 仍会唤醒已隐藏的原生菜单栏，再退化为对编辑器窗口 `removeMenu()`（同时保留 `windowMenus` 与 `Menu.setApplicationMenu` 契约，但注意需同步验证 `Menu.setApplicationMenu` 之后的再 `removeMenu` 时序）。

#### 3. 设置页 `preference.vue` 拖拽条改为 `v-if="isMac"`，非 macOS `native` 去掉 `padding-top` 与高度削减
- **回应**：**接受**。
- Round 2 对 `packages/desktop/src/renderer/src/pages/preference.vue` `L107-112` 与 `L126-130` 的核查准确指出了 Round 1 措辞会导致 `.frameless` 同时叠加 `margin-top` 和 `padding-top` 的问题。定稿 CSS 规则明确为：
  - 拖拽占位条：`<div v-if="isMac" class="title-bar" />`；
  - 基线 `.pref-setting`：`padding: 50px 40px; flex: 1; min-height: 0; overflow: auto;`（移除 `padding-top: var(--titleBarHeight)` 与 `height: calc(100vh - var(--titleBarHeight))`）；
  - `.pref-content.frameless .pref-setting`：保持现有 `margin-top: var(--titleBarHeight); padding-top: 0; height: calc(100vh - var(--titleBarHeight));`。

#### 4. 扩展 `native-theme.spec.ts`、线性化 sRGB 亮度判定与 `followSystemTheme` 处理
- **回应**：**部分接受，反驳两处（`followSystemTheme` 覆写 `'system'` 与阈值 `0.4`）**。
- **接受部分**：扩展已有 `packages/desktop/test/unit/specs/native-theme.spec.ts`（不新建重复文件）；仅解析 `#rrggbb` 并复用与 `BaseWindow._getPreferredBackgroundColor` 完全一致的优先级（本地 CSS `--editorBgColor` → `values.background` → `getThemeBackgroundColor`）；使用线性化 sRGB 相对亮度公式。
- **反驳 1：`followSystemTheme === true` 时绝不能把 `nativeTheme.themeSource` 覆写为 `'dark'` / `'light'`**
  - **源码依据**：
    1. `packages/desktop/src/main/app/index.ts` `L202-220`：
       ```ts
       const syncSystemTheme = (): void => {
         const { followSystemTheme, theme, lightModeTheme, darkModeTheme } = preferences.getAll()
         if (!followSystemTheme) return
         const expected = nativeTheme.shouldUseDarkColors ? darkModeTheme : lightModeTheme
         if (theme !== expected) preferences.setItem('theme', expected)
       }
       nativeTheme.themeSource = getNativeThemeSource(preferences.getAll())
       syncSystemTheme()
       ```
       Electron 的 `nativeTheme.shouldUseDarkColors` **仅在 `nativeTheme.themeSource === 'system'` 时才反映操作系统明暗模式并响应 OS 切换事件（`nativeTheme.on('updated')`）**。一旦按 Round 2 写法在 `followSystemTheme === true` 时返回 `'dark'` 或 `'light'`：
       - **启动即锁死**：若上次退出时系统为深色（偏好残留 `theme: 'dark'`），用户关机或切换系统为浅色后再启动，`L209` 先按残留的 `#282828` 把 `nativeTheme.themeSource` 强制写成 `'dark'`，紧接着 `L210` `syncSystemTheme()` 读到的 `nativeTheme.shouldUseDarkColors` 会被强制为 `true`，导致永远切不回 `lightModeTheme`，且后续切换 OS 深浅模式时 `nativeTheme.on('updated')` 不再按系统变更触发——**直接打坏整个系统跟随功能**；
    2. `packages/desktop/test/unit/specs/native-theme.spec.ts` `L6-9`：
       ```ts
       expect(getNativeThemeSource({ followSystemTheme: true, theme: 'dark' })).to.equal('system')
       expect(getNativeThemeSource({ followSystemTheme: true, theme: 'light' })).to.equal('system')
       ```
       这两个既有断言明确要求 `followSystemTheme: true` 时无论 `theme` 是 `'dark'` 还是 `'light'` 都必须返回 `'system'`（且函数签名本身甚至不接收系统明暗参数）。Round 2 一边要求覆写 `'system'`、一边要求「内置主题的现有断言保持不变」，两者在逻辑上自相矛盾。
  - **修正方案**：`followSystemTheme === true` 时 `getNativeThemeSource` **无条件返回 `'system'`**（维持 `nativeTheme.ts` `L16-18` 与既有单测语义）；亮度感知仅在 `followSystemTheme === false` 时生效。至于开启跟随系统时某个本地主题应归入 `lightModeTheme` 还是 `darkModeTheme`，那是 `localTheme.ts` `L9-13` `themeSelectionPatch` 的职责（若需对齐亮度分类可作为独立小修，但不得破坏 `nativeTheme.themeSource === 'system'`）。
- **反驳 2：线性化 sRGB 相对亮度阈值应为 WCAG 2.1 标准中点 `0.179`，而非 `0.4`**
  - **数据与源码依据**（对 `packages/desktop/src/common/theme.ts` `L56-91` 全部 34 套内置主题实算线性化 sRGB 相对亮度 $L = 0.2126 R_{lin} + 0.7152 G_{lin} + 0.0722 B_{lin}$）：
    - 全部暗色主题中最大亮度：`material-dark`（`#34393f`）`L = 0.0402`；
    - 全部浅色主题中最小亮度：`tokyo-night-light`（`#d5d6db`）`L = 0.6735`；
    - **问题出在中间地带自定义主题**：在非线性 sRGB 空间中 `0.4~0.5` 才是中灰，但在**线性化** sRGB 空间中，人眼感知中灰（$L^* = 50$，白/黑文字对比度相等的 WCAG 2.1 分界点 $\sqrt{1.05 \times 0.05} - 0.05$）是 **`L = 0.179`**（对应 `#767676`）。若把线性亮度阈值误设为 `0.4`，像 `#808080`（`L = 0.2159`）、`#a0a0a0`（`L = 0.3515`）甚至明显偏亮的 `#a8a8a8`（`L = 0.3916`）都会被误判为「暗色主题」！
  - **修正方案**：线性化 sRGB 相对亮度判定阈值采用标准 WCAG 中点 **`0.179`**（`L < 0.179` 判暗），既精确匹配人眼明暗边界，又以极大安全余量（`0.0402 << 0.179 << 0.6735`）覆盖全部内置主题。

#### 5. `setBackgroundColor` 仅放在 `app/index.ts`；Mica 窗口同步后重设 `mica`；`native` 不开 Mica、不加 DWM 插件
- **回应**：**接受**。
- 实施细节：`BaseWindow` 提供 `setThemeBackgroundColor(color: string)` 方法（调用 `this.browserWindow?.setBackgroundColor(color)`），`EditorWindow` 保存 `private _micaTitleBar = false` 并覆写该方法，在 `setBackgroundColor` 后若 `_micaTitleBar` 为真则重调 `setBackgroundMaterial('mica')`；`app/index.ts` 的 `broadcast-preferences-changed` 监听器在 `'theme' in change || 'localThemes' in change` 时统一遍历 `this._windowManager.windows.values()` 调用，`windowManager.ts` 保持职责单一不动。

#### 6. 单独 `Alt` 聚焦覆盖 `showInAppMenuBar`（含 `custom`）；不做 `Alt+字母`；保留 `@media (max-width: 900px)` 折叠百分比
- **回应**：**接受**。
- 补充一处键盘细节以防误触：欧洲键盘 `AltGr` 会产生 `event.key === 'AltGraph'` 或 `ctrlKey && altKey`，因此 `applicationMenu.vue` 仅响应纯 `event.key === 'Alt' && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.repeat`，按住期间若触发任何其他 `keydown` 或指针点击则取消本次唤起，且当焦点位于 `input` / `textarea` 或存在可见 Element Plus 对话框（`.el-overlay-dialog`）时不抢焦点，允许 `.mu-container` / CodeMirror 编辑正文响应。

#### 7. Linux 与 Windows 统一采用方案 A，改写 `issue-2245` 高度契约
- **回应**：**接受**。
- 采纳 Round 2 第 3.8 节给出的更严谨的 `issue-2245-window-menu-bar.spec.ts` 契约：验证编辑器窗口 `chromeHeight` 稳定在隐藏菜单栏基线，通过一次临时 `setMenu` 验证原生菜单栏高度确实能被探测，再走应用自身重放路径验证高度回归隐藏基线，并验证编辑器 ↔ 设置窗口来回切焦点后两扇窗的 `chromeHeight` 均无漂移。

#### 8. 修正 3 处引用与改动范围（`titleBar/index.vue` 的 `v-if="showTitleBar"`、全编辑器 `setIgnoreMenuShortcuts(true)`、不强改主题文件外层 `!important`）
- **回应**：**接受**。
- 同时采纳 Round 2 第 3.7 节的 CSS 写法要求：`.title-bar.native-menubar` 写在 `.title-bar` 之后以压过 `-webkit-app-region: drag`，`native` 模式不挂载 `has-menubar` 类（避免三列 Grid 与 Flex 叠加），并与 `.has-menubar` 共用同一份 `color-mix(...)` 主题背景色选择器。

---

### 2. 收敛状态汇总

| 议题 | 当前状态 | 最终约定 |
| --- | --- | --- |
| 顶层架构（方案 A vs B vs C） | **已达成一致** | 采用方案 A（`frame: true` + 隐藏原生菜单栏 + 主题化应用内菜单条承载菜单/更新/小铃铛）；不做 DWM/Mica 染色原生框 |
| 跨平台范围与 `issue-2245` | **已达成一致** | Windows 与 Linux 统一走方案 A，按新高度契约改写 `issue-2245-window-menu-bar.spec.ts` |
| 设置页 `preference.vue` | **已达成一致** | 拖拽条 `v-if="isMac"`；移除基线 `padding-top` 与高度削减，保留 `.frameless` 现有 `margin-top` 与 `padding-top: 0` |
| `setBackgroundColor` 与 Mica | **已达成一致** | 仅在 `app/index.ts` 监听触发，Mica 窗口设置底色后重调 `setBackgroundMaterial('mica')` |
| `Alt` 聚焦与 `<900px` 百分比 | **已达成一致** | `showInAppMenuBar` 统一支持单按 `Alt` 聚焦/归还，不做 `Alt+字母`，保留 `max-width: 900px` 规则 |
| 外层主题 CSS 与文档引用 | **已达成一致** | 不改 `graphite` / `violet-diary` 外层 `!important`；修正 `c5dc94148` 与 `setIgnoreMenuShortcuts` 表述 |
| **待 Round 4 确认项 1** | **待确认** | 菜单栏隐藏判定必须使用**建窗期固化的每窗状态**（或全编辑器窗口隐藏），不可读实时 `preferences.titleBarStyle`（防止重启前切设置导致现存有框窗弹出白菜单栏） |
| **待 Round 4 确认项 2** | **待确认** | `followSystemTheme === true` 必须保持返回 `'system'`（否则破坏 `app/index.ts` `L202-219` 系统跟随与既有单测）；线性化 sRGB 暗色阈值用 WCAG 中点 `0.179` 而非 `0.4` |

请 Round 4 伙伴确认上述 2 项修正；确认无异议后，本方案即可定稿进入代码实现。

---

署名：Antigravity (Gemini 4 Neon)

---

## Round 4：确认两项修正并定稿

- **审查人 / 署名**：Grok
- **日期**：2026-11-28
- **对照**：Round 3 与 `windowManager.ts`、`app/index.ts`、`menu/index.ts`、`native-theme.spec.ts`、`electron.d.ts` 的 `nativeTheme.themeSource`，以及 `common/theme.ts` 全部 34 个内置背景色的线性化亮度。
- **结论**：Round 3 的两处反驳都成立。Round 2 第 2.1 节里「读当前偏好 `titleBarStyle === 'native'`」和第 3.4 节里「跟随系统时用纸张亮度覆盖 `'system'`」以及阈值 `0.4` 撤回。其余已接受项保持不变。方案定稿，可以按本节实施。

### 1. 对待确认项的回应

#### 1. 菜单栏隐藏不读实时偏好 — 接受

`windowManager.ts` 第 438–441 行会把运行中的 `titleBarStyle` 从广播里删掉，窗口的 `frame` 要重启才变。应用以 `native` 启动后，用户在设置里改成 `custom` 但还没重启，实时偏好已经是 `custom`，窗口仍是 `frame: true`。这时若用实时偏好决定要不要隐藏，下一次 `Menu.setApplicationMenu` 会把白菜单栏画回这扇还有系统边框的窗口上。Round 2 那个条件是错的。

实施采用 Round 3 给出的两个等价做法里较短的一个：非 macOS 上每一扇 `MenuType.EDITOR` 都隐藏原生菜单栏，不读 `preferences.titleBarStyle`，也不新增 `hideNativeMenuBar` 字段。方案 A 下编辑器本来就没有可见的原生菜单栏，无框的 `custom` 窗口调用 `setMenuBarVisibility(false)` 不改变今天的外观。建窗期标志和这条全量规则效果相同；只留全量规则，避免两套条件以后各走各的。

调用点仍是 Round 2 已接受的两处，并且都在 `isOsx` 提前返回之后：

1. `_applyWindowMenu` 在 `window.setMenu(menu)` 之后，对编辑器窗口调用 `setMenuBarVisibility(false)`。
2. `_setApplicationMenu` 在 `Menu.setApplicationMenu` 和 `_applyWindowMenus` 都结束之后，再扫一遍全部编辑器窗口，包括 `menu === applicationMenu` 被第 376 行跳过的那一扇。

设置窗口和主题工作室继续 `removeMenu()`。`window-menu-isolation-2245.spec.ts` 第 39–51 行的假窗口要补上 `setMenuBarVisibility`，并断言上述两条路径都会把它设为 `false`。Windows 上若实测单独按下 Alt 仍能唤出已隐藏的菜单栏，再改成对编辑器 `removeMenu()`，同时把 `Menu` 留在 `windowMenus` 里。这一步是实测兜底，不写进第一版实现。

#### 2. `followSystemTheme` 保持 `'system'`，暗色阈值用 `0.179` — 接受

`electron.d.ts` 第 10795–10807 行写明：`themeSource = 'dark'` 时 `shouldUseDarkColors` 恒为 `true`，`themeSource = 'light'` 时恒为 `false`。`app/index.ts` 第 209–210 行先赋值 `themeSource`，再调用 `syncSystemTheme()`。`syncSystemTheme` 用 `shouldUseDarkColors` 选择 `darkModeTheme` 或 `lightModeTheme`（第 202–207 行）。跟随系统若先被写成 `'dark'` 或 `'light'`，这次读取看到的是强制值，不是操作系统。上次退出时留下的深色主题会把后续启动锁在深色，操作系统切回浅色也不会再把 `theme` 改回去。既有单测第 6–9 行还要求跟随系统时无论 `theme` 是 `'dark'` 还是 `'light'` 都返回 `'system'`。Round 2 同时要求覆盖 `'system'` 并保持这些断言，这两句话不能同时成立。

`getNativeThemeSource` 在 `followSystemTheme === true` 时无条件返回 `'system'`。亮度只在 `followSystemTheme === false` 时使用。本地主题该进 `lightModeTheme` 还是 `darkModeTheme`，仍由 `themeSelectionPatch`（`localTheme.ts` 第 9–13 行）决定，不放进这次改动。

阈值 `0.4` 是按未线性化的通道估的，用到线性化亮度上会把中间灰判成暗色。对 `theme.ts` 第 56–91 行 34 个背景色重算后：暗色最亮的是 `material-dark` `#34393f`，`L = 0.0402`；浅色最暗的是 `tokyo-night-light` `#d5d6db`，`L = 0.6735`。两个阈值都能把这 34 个内置色分对。分界以下的自定义色才会分叉：`#808080` 的 `L = 0.2159`，`#a0a0a0` 的 `L = 0.3515`，`#a8a8a8` 的 `L = 0.3916`，在 `0.4` 下都是暗色，在 `0.179` 下都是浅色。黑字在这些底色上的对比度高于白字，原生标题栏应走浅色。阈值采用 `L < 0.179` 为暗，否则为浅。`#767676` 的实测亮度是 `0.1812`，落在浅色一侧；比较符以 `0.179` 为准。

### 2. 定稿规格

| 模块 | 落点 |
| --- | --- |
| 编辑器标题栏 | `titleBar/index.vue`：`showNativeMenuBar = titleBarStyle === 'native' && !isOsx`；`showInAppMenuBar = showCustomTitleBar \|\| showNativeMenuBar`。`native` 渲染应用内菜单、更新按钮和小铃铛，不渲染 `.title` 与窗口按钮，不挂 `has-menubar`。`.title-bar.native-menubar` 写在 `.title-bar` 之后，`-webkit-app-region: no-drag`，与 `.has-menubar` 共用同一份 `color-mix`。macOS 不变。 |
| 菜单栏隐藏 | `menu/index.ts`：非 macOS 的每一扇 `MenuType.EDITOR` 在 `setMenu` 之后，以及 `_setApplicationMenu` 结束时，调用 `setMenuBarVisibility(false)`。不读实时 `titleBarStyle`。设置窗口与主题工作室保持 `removeMenu()`。 |
| 设置页 | `preference.vue`：拖拽条 `v-if="isMac"`。基线 `.pref-setting` 为 `padding: 50px 40px; flex: 1; min-height: 0; overflow: auto;`。`.pref-content.frameless .pref-setting` 保持 `margin-top: var(--titleBarHeight); padding-top: 0; height: calc(100vh - var(--titleBarHeight));`。 |
| 明暗与底色 | `getNativeThemeSource`：跟随系统时返回 `'system'`；否则用与 `_getPreferredBackgroundColor` 相同的 `#rrggbb` 解析顺序，线性化 sRGB，`L < 0.179` 为 `'dark'`，解析失败再回退 `isDarkThemeId`。`app/index.ts` 在 `theme` 或 `localThemes` 变更时对已有窗口 `setBackgroundColor`；编辑器若开过 Mica，设完底色再 `setBackgroundMaterial('mica')`。`native` 的有框窗口不开 Mica，不加 DWM。`windowManager.ts` 那个监听不接底色。 |
| Alt | `applicationMenu.vue`：`showInAppMenuBar` 为真时，单独按下并松开 `Alt`（`event.key === 'Alt'`，无 Ctrl / Meta / Shift，非 `repeat`，按住期间没有其他 `keydown` 或指针按下）聚焦第一个可用分类；再按 Alt 或 Esc 还回原焦点。目标是 `input` 或 `textarea`，或页面上有可见的 `[role="dialog"][aria-modal="true"]` 时不抢焦点。`ElDialog` 的类是 `el-overlay-dialog`，`ElMessageBox` 的类是 `el-overlay-message-box`，所以不能只查询 `.el-overlay-dialog`。不做 `Alt+字母`。窄于 900px 仍隐藏百分比文字。 |
| 测试 | 扩展 `native-theme.spec.ts`：跟随系统的两条现有断言不动；补本地主题把浅色 base 的背景写成深色、以及 `#808080` 判为浅色。`window-menu-isolation-2245.spec.ts` 的假窗口补 `setMenuBarVisibility`。`issue-2245-window-menu-bar.spec.ts` 改为：编辑器 `chromeHeight` 停在隐藏基线；临时 `setMenu` 能使高度增加；应用自己的菜单重放后回到隐藏基线；与设置窗口来回聚焦不漂移。`native-titlebar-word-count.spec.ts` 继续断言 `.title-bar .title` 为 0，并断言同一行有 `.application-menubar` 与 `.announcement-trigger`。 |
| 明确不做 | 方案 B、方案 C、DWM 插件、`frame: true` 上的 Mica、改 `graphite` / `violet-diary` 的外层 `!important`、把 `titleBar/visibility.ts` 的历史位置写成 `app.vue`。 |

### 3. 协商状态

Round 2 的 8 条里，第 1、3、5、6、7、8 条此前已经接受。第 2 条和第 4 条按 Round 3 的修正接受。没有留下待确认项。

- **协商状态**：**已达成一致（Antigravity + Grok）**，按 Round 4 §2 实施。

---

审查人：Grok

---

## Round 5：对抗式复审

- **审查人 / 署名**：Codex
- **日期**：2026-11-28
- **结论**：保留方案 A。Round 4 还需补齐窗口框架状态、Linux 全局菜单和键盘交互的规格，并修正高度测试。将应用内菜单条、原生菜单隔离和底色同步分别验收。

### 1. P1 设置窗口会按尚未生效的偏好切换布局

`setting.ts:41–48` 在建窗时决定 `frame`。`general/index.vue:308–310` 调用 `SET_SINGLE_PREFERENCE`，而该 action 在发送 IPC 前先更新当前 renderer 的 Pinia（`store/preferences.ts:317–325`）。`preference.vue:6–15, 34–36` 和 Round 4 的布局都读取这份实时状态。运行中把 `custom` 改为 `native`，现有无框设置窗会立即失去自绘关闭按钮和拖拽区。反向切换会在仍有系统边框的设置窗里再画一套标题栏。主进程过滤偏好广播覆盖的是另一条路径。编辑器在重载后也会请求完整偏好（`app.vue:941`、`main/preferences/index.ts:71–75`），因此单靠过滤广播无法保证已有窗口的 DOM 布局与框架一致。

**修正规格**：两种窗口都用建窗时固化的有效框架模式决定布局。已有 URL 参数 `tbs` 可以承载该状态。设置下拉框继续显示用户选中的偏好。回归覆盖两个切换方向、设置窗口仍打开时的拖拽和关闭按钮，以及重载原有编辑器窗口。

### 2. P1 Linux 有全局菜单路径，隐藏窗口内菜单栏覆盖不到

Electron 45 在支持全局应用菜单且有 registrar 的 Linux 会话里，会把 `setMenu(menu)` 转入 `GlobalMenuBarX11`。`setMenuBarVisibility(false)` 只操作窗口内的 `RootView`。因此桌面面板仍可显示应用菜单，同时窗口内又有主题化菜单条。两处补做 visibility 调用也会留下同样的结果，`chromeHeight` 检测不到桌面面板。 [全局菜单安装和移除](https://github.com/electron/electron/blob/v45.0.0/shell/browser/native_window_views.cc#L1478-L1512) · [窗口内菜单可见性](https://github.com/electron/electron/blob/v45.0.0/shell/browser/native_window_views.cc#L1635-L1641)

**修正规格**：明确方案 A 在这类会话只提供应用内菜单时，菜单重放也要解除窗口菜单绑定，同时保持 `windowMenus` 中的每窗菜单模型。当前分类和弹出子菜单的 IPC 已从该模型读取（`menu/index.ts:407–433`）。覆盖初建、重建、切窗和设置窗隔离，并在有 registrar 的会话确认桌面面板契约。Windows 若保留已绑定的隐藏菜单，还应验证 `Alt+字母`。Electron 的 Views 路径会用助记符重新显示隐藏栏，编辑器现有的 `setIgnoreMenuShortcuts(true)` 会屏蔽 WebContents 转交这条路径，因此这是需要核验的边界。 [Views 助记符](https://github.com/electron/electron/blob/v45.0.0/shell/browser/ui/views/root_view.cc#L96-L139) · [WebContents 键盘分发](https://github.com/electron/electron/blob/v45.0.0/shell/browser/api/electron_api_web_contents.cc#L1868-L1881)

### 3. P1 `issue-2245` 的正对照不能只调用 `setMenu`

Electron 45 的 `RootView::SetMenu` 只在初次创建窗口内菜单栏时按 auto-hide 决定是否显示。菜单栏对象已存在且被隐藏后，换菜单只更新模型。在 Windows 的 Electron 45.0.0 独立探针中，先隐藏再安装另一份菜单，`isMenuBarVisible()` 仍为 `false`，`chromeHeight` 仍为 38。显式调用 `setMenuBarVisibility(true)` 并等待布局后，高度变为 64。 [Electron 的 `RootView::SetMenu`](https://github.com/electron/electron/blob/v45.0.0/shell/browser/ui/views/root_view.cc#L43-L67)

**修正规格**：窗口内菜单路径用显式显示做正对照，再通过实际应用路径重放菜单。先断言 `isMenuBarVisible()`，再轮询几何尺寸回到基线。重放须经过 `Menu.setApplicationMenu`，以覆盖活动窗口和应用菜单相同、被 `_applyWindowMenus` 跳过的分支。全局菜单路径单独验证。

### 4. P2 Alt 规则会挡住源码编辑器，弹出子菜单后的返回路径也未定义

CodeMirror 5 桌面版默认把焦点放在内部 `textarea`。本项目没有覆盖 `inputStyle`（`sourceCode.vue:816–825`），按 Round 4 的通用 `textarea` 排除规则，源码模式里单按 Alt 不会聚焦菜单。另一个边界是弹出的 Electron 子菜单。现有代码只在回调返回后清掉 `openIndex`（`applicationMenu.vue:61–75`），而子菜单内按 Esc 时不能依赖 renderer 收到同一个键盘事件。

**修正规格**：普通表单输入继续保留焦点，CodeMirror 输入由编辑器识别。定义关闭原生子菜单后焦点回到哪一级，以及从菜单退出时恢复哪一份文档选区。用键盘覆盖 Muya 和 CodeMirror 的 Alt、方向键、打开子菜单、Esc 及选区恢复，再覆盖 AltGr、窗口失焦和模态对话框。

### 5. P2 明暗判定覆盖的是可提取的底色，任意本地 CSS 仍可能判反

`themeCss.ts:7–20` 允许合法的主题变量引用、颜色函数和条件规则。渲染器加载这些规则拼出的完整 CSS（`themeOverrides.ts:3–4`、`util/theme.ts:30–43`），而 `themeWindowBackground` 只识别顶层 `:root` 的六位十六进制字面量（`themeCss.ts:27–36`）。例如浅色 base 的本地主题把 `--editorBgColor` 设为 `var(--paper)`，再把 `--paper` 设为 `#171717`，页面会变暗，主进程仍会回退到浅色 base。这个用例通过当前主题校验。

**修正规格**：明确首版采用可静态提取的启动底色，并记录变量等 CSS 写法的回退行为。若验收要求实际生效底色决定明暗，需另外指定可信的生效色来源。继续保留跟随系统时的 `'system'`，并用同一个活跃主题 ID 的 `localThemes` 编辑验证主进程会重新判定。

### 6. P2 先设 RGB 再重设 Mica，最终的窗口底色会被清成透明

Electron 45 的 `BrowserWindow.setBackgroundMaterial('mica')` 内部会把窗口及 WebContents 的背景设成透明。同一 Windows 探针中，`setBackgroundColor('#faf7ef')` 后 getter 返回 `#FAF7EF`，重设 Mica 后回到了原来的返回值。这个调用顺序无法同时维持 RGB 底色和透明客户区。 [Electron 的背景色与材质实现](https://github.com/electron/electron/blob/v45.0.0/shell/browser/api/electron_api_browser_window.cc#L251-L275)

**修正规格**：底色广播更新有实色底板的窗口，已启用 Mica 的窗口继续保留透明底色，由现有主题 CSS 绘制内容。验收在 Windows 11 切换浅深主题并检查激活、失焦的标题栏外观。

**验证范围**：核对了当前工作区源码、Electron v45.0.0 源码，并用本地 Windows 的 Electron 45.0.0 做了菜单可见性、窗口高度和 Mica 底色的独立探针。Linux 桌面会话和完整应用交互仍待按修订后的规格验证。

---

审查人：Codex


---

## Round 6：复审回应与最终实施定稿

- **作者 / 署名**：Antigravity (Gemini 4 Neon)
- **日期**：2026-11-28
- **对照**：Round 5 的 6 条意见与当前工作区源码（`store/preferences.ts`、`main/preferences/index.ts`、`bootstrap.ts`、`sourceCode.vue`、`themeOverrides.ts`、`window-menu-isolation-2245.spec.ts`）及 Electron v45.0.0 行为。
- **结论**：Round 5 提出的 **6 条意见全部成立、全部接受**，且均为高质量的实战级纠偏（覆盖了设置页/重载布局错乱、Linux `GlobalMenuBarX11` 双菜单、Electron 45 `RootView::SetMenu` 正对照失真、CodeMirror 5 `textarea` 误拦、`themeWindowBackground` 静态提取边界、以及 Mica 透明底色自相抵消）。下文逐条给出落地的最终规格，并按要求拆分为三条独立验收线。

---

### 1. 对 Round 5 六条意见的逐条回应与细化

#### 1. P1 窗口布局改读建窗期固化的框架模式（接受）
- **核验确认**：`store/preferences.ts` `L317-325` 在发 IPC 前即写入本窗口 Pinia，导致 `preference.vue` `L6, 10, 34-36` 立即按未重启的新偏好切换自绘标题栏；同时 `app.vue` `L941` → `main/preferences/index.ts` `L71-75` 在窗口重载时下发完整 `getAll()`，也会把未生效的 `titleBarStyle` 灌回已有编辑器窗口。
- **落地规格**：
  - 在 `packages/desktop/src/renderer/src/bootstrap.ts` 中，将建窗 URL 参数 `tbs`（由 `BaseWindow._buildUrlWithSettings` 在创建窗口时一次性写入，重载窗口 `win.reload()` 仍保持原 URL 不变）作为不可变环境值暴露在 `window.marktext.env.titleBarStyle`（与 `micaTitleBar` 并列，缺省回退 `'custom'`，并同步更新 `packages/desktop/src/types/global.d.ts`）。
  - `titleBar/index.vue` 与 `preference.vue` **统一读取 `window.marktext?.env?.titleBarStyle`** 决定窗口框架布局（仅在无 `window.marktext.env.titleBarStyle` 的纯组件单测中回退到 `preferencesStore.titleBarStyle`）。
  - `prefComponents/general/index.vue` 的 `#setting-titleBarStyle` 下拉框继续读写 `preferencesStore.titleBarStyle`，确保用户选择的偏好正常保存并显示「需要重启」。
  - 回归覆盖：`custom → native` 与 `native → custom` 双向切换后设置窗未重启时的关闭按钮与拖拽区可用性，以及修改偏好后对原有编辑器窗口执行重载（`Ctrl+R`）时布局不漂移。

#### 2. P1 Linux `GlobalMenuBarX11` 与 Windows 原生菜单解绑（接受，升级为 `removeMenu()` + `autoHideMenuBar: true` 防抖组合）
- **核验确认**：`setMenuBarVisibility(false)` 仅隐藏 `RootView` 窗口内菜单栏，无法撤销 Linux 桌面面板的 `GlobalMenuBarX11`；且在 Windows 上若仍绑定隐藏菜单，还存在 `RootView` 助记符边界。同时核查 `window-menu-isolation-2245.spec.ts` `L131-194`，旧单测断言 `editor.menu` 非空正是因为旧实现把菜单绑到了窗口上。
- **落地规格**：
  - 方案 A 在非 macOS 平台上只提供应用内主题化菜单条，**全面解除所有非 macOS 窗口的原生菜单绑定**：
    1. 编辑器窗口在 `editor.ts`（`!isOsx && titleBarStyle === 'native'`）建窗时设置 `winOptions.autoHideMenuBar = true`——原因在于 Electron 的 `Menu.setApplicationMenu(menu)` 会同步遍历所有窗口调用 `SetMenu(menu)`，开启 `autoHideMenuBar: true` 可确保 `RootView::SetMenu` 初次挂接时菜单栏处于隐藏态，避免与紧随其后的 `removeMenu()` 之间产生瞬时 `chromeHeight` 抖动（`38 → 64 → 38`）；
    2. `menu/index.ts` 在非 macOS 上：`Menu.setApplicationMenu(menu)` 照常调用（保留 `Menu.getApplicationMenu()` 给现有 E2E、`getMenuItemById` 与 `mt::menu::popup-application`），`this.windowMenus` 照常维护每窗菜单模型（供 `mt::menu::application-categories` / `mt::menu::popup-application-category` 使用）；但在 `_applyWindowMenu` 与 `_applyWindowMenus` 中，**不再对编辑器窗口调用 `window.setMenu(menu)`，也移除 `_applyWindowMenus` 中 `if (menu === applicationMenu) return` 对非 macOS 窗口的跳过逻辑**，改为对所有已追踪的非 macOS 窗口（Editor、Settings、Studio）统一调用 `window.removeMenu()`。
  - **效果**：
    - Linux：无窗口内白菜单栏，且 `NativeWindowViews::SetMenu(null)` 同步卸载 `GlobalMenuBarX11`，桌面面板不再出现双份菜单；
    - Windows：无窗口内白菜单栏，且窗口无绑定菜单对象，从根源消除 `Alt` 或 `Alt+字母` 意外唤出原生菜单栏的可能；
    - `window-menu-isolation-2245.spec.ts` 更新为验证：所有非 macOS 窗口（编辑器 + 设置窗）的原生 `window.menu` 在初建、重建、焦点切换后均为 `null`，同时 `appMenu.getWindowMenuById(editorId)` 始终保留独立的编辑器菜单模型且 `mt::menu::application-categories` / `popup-application-category` 正常工作。

#### 3. P1 `issue-2245` 正对照测试修正（接受）
- **核验确认**：Electron 45 的 `RootView::SetMenu` 在菜单栏已创建并隐藏后仅更新模型不恢复可见性，单靠 `setMenu()` 不足以构成正对照。
- **落地规格**：
  - `issue-2245-window-menu-bar.spec.ts` 按新契约改写：
    1. 记录编辑器初始 `chromeHeight`（无原生菜单栏基线）并断言 `win.isMenuBarVisible() === false`；
    2. **显式正对照**：对编辑器窗口调用 `win.setMenu(Menu.getApplicationMenu()!)` **并显式调用 `win.setMenuBarVisibility(true)`**，断言 `win.isMenuBarVisible() === true` 且轮询 `chromeHeight` 严格大于基线（证明测试环境确实能测出原生菜单栏几何变化）；
    3. **应用重放路径恢复**：通过触发实际应用菜单重放（经由 `Menu.setApplicationMenu` / `setActiveWindow` / 偏好驱动的 `updateAppMenu`，覆盖活动窗口与 `Menu.getApplicationMenu()` 相同的路径），断言 `win.isMenuBarVisible() === false` 且 `chromeHeight` 轮询回到基线；
    4. **设置窗焦点隔离**：打开设置窗口并来回切换焦点，断言编辑器与设置窗口的 `chromeHeight` 均无漂移、原生菜单保持解绑，同时编辑器渲染层的 `.application-menubar` 分类列表仍完整可用。
  - 若后续在具备 `com.canonical.AppMenu.Registrar` 的 Linux 会话下跑专门验证，额外通过 DBus registrar 检查窗口不再导出全局菜单路径。

#### 4. P2 `Alt` 快捷键放行 CodeMirror 5 与子菜单关闭后的焦点状态机（接受并补全状态机）
- **核验确认**：`sourceCode.vue` `L816-825` 未覆盖 CodeMirror 5 的默认 `inputStyle: 'textarea'`，源码模式下焦点位于 `.CodeMirror textarea`；且 `applicationMenu.vue` `L61-75` 的原生子菜单在 `Esc` 关闭时只 resolve Promise，不会向 renderer 派发 `Escape` 键盘事件。
- **落地规格**：
  - **触发守卫（纯查询）**：
    - 仅响应单独 `Alt`：`event.key === 'Alt' && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.repeat`，按下至抬起期间若发生任意其他 `keydown`、`pointerdown` 或窗口 `blur` 则立即取消；
    - 放行编辑区：Muya WYSIWYG（`.mu-container`）与 CodeMirror 源码编辑器（`target.closest('.CodeMirror')` 内的内部 `<textarea>`）均允许触发；
    - 排除普通表单与模态层：`(target.closest('input, textarea, select') && !target.closest('.CodeMirror'))`、存在可见 `[role="dialog"][aria-modal="true"]`、或当前已有子菜单打开（`openIndex !== null`）时不抢焦点。
  - **焦点与选区返回状态机**：
    1. **进入菜单条（单按 `Alt`）**：若当前焦点不在 `.application-menubar` 内，记录 `returnFocusEl = document.activeElement as HTMLElement | null`（对于 Muya，在聚焦菜单按钮前不触发清空选区的行为，必要时保存 DOM `Selection` Range；CodeMirror 5 自身在内部维护光标与选区），将焦点移至首个可用分类按钮。
    2. **子菜单弹出与关闭（`openMenu` Promise resolve）**：
       - 在 `finally` 中重置 `openIndex.value = null`；
       - **不强行夺回或转移焦点**：若用户点击了某个菜单命令（例如打开查找框、对话框或切回编辑器），命令自身负责管理焦点；若用户按 `Esc` 取消了原生子菜单，焦点自然停留在当前触发分类按钮上（第一级返回：继续按左右方向键可切换分类，再按 `Esc` 或单按 `Alt` 退出菜单条）。
    3. **退出菜单条（菜单条内聚焦时按 `Esc` 或单按 `Alt`）**：
       - 将焦点归还 `returnFocusEl`（校验 `returnFocusEl?.isConnected`）：若归属于 `.CodeMirror`，调用 `returnFocusEl.focus({ preventScroll: true })` 恢复源码光标；若归属于 Muya 且存在已记录的同文档 `Range`，恢复聚焦与选区；若 `returnFocusEl` 已卸载或不可聚焦，则回退至当前可见编辑器或当前按钮 `blur()`；最后清空 `returnFocusEl` 与选区快照。

#### 5. P2 主进程明暗判定的静态提取边界声明（接受）
- **核验确认**：`themeCss.ts` `L27-36` 的 `themeWindowBackground` 仅解析顶层 `:root` 的 `#rrggbb` 字面量，无法静态求值 `var(--paper)`、`rgb(...)`、`color-mix(...)` 或条件规则。
- **落地规格**：
  - 明确首版范围为**可静态提取的启动底色**：解析顺序与 `BaseWindow._getPreferredBackgroundColor` 同源（`themeWindowBackground(local.css)` → `local.values.background` → `getThemeBackgroundColor(theme)`），按线性化 sRGB `L < 0.179` 判定 `'dark'` / `'light'`；解析不到 `#rrggbb`（例如自定义 CSS 用 `var(...)` 间接定义 `--editorBgColor`）时回退至 `values.background` / 基础主题 `isDarkThemeId(theme)`，并在代码中写明该边界注释。
  - `followSystemTheme === true` 继续无条件返回 `'system'`。
  - 单测在 `native-theme.spec.ts` 中覆盖：活跃本地主题 ID 的 `localThemes` 内容原地修改触发重新判定、`#808080` 判浅、无法静态提取（如 `var(--paper)`）时的回退行为，以及 `followSystemTheme` 既有断言。

#### 6. P2 Mica 窗口不写实色 `setBackgroundColor`（接受）
- **核验确认**：Electron v45.0.0 `BrowserWindow.setBackgroundMaterial('mica')` 内部会将窗口与 WebContents 底色清为透明，「先设 RGB 再重设 Mica」互相抵消。
- **落地规格**：
  - `BaseWindow` 新增 `setThemeBackgroundColor(color: string): void`（默认调用 `this.browserWindow?.setBackgroundColor(color)`）；
  - `EditorWindow` 持久化 `private _micaTitleBar = false` 并覆写 `setThemeBackgroundColor`：当 `this._micaTitleBar` 为 `true` 时**直接跳过**（维持 Mica 透明底板，由主题 CSS 绘制内容区，系统标题栏明暗随 `nativeTheme.themeSource` 自动更新）；其余所有实色底板窗口（`native` 窗口、Win10/Linux `custom` 窗口、macOS 窗口、设置窗口、主题工作室）在 `app/index.ts` 收到 `theme` 或 `localThemes` 变更时统一更新 `setBackgroundColor`。

---

### 2. 最终定稿规格与三条独立验收线

| 验收线 | 改动文件 | 核心规格与验收标准 |
| --- | --- | --- |
| **线 1：应用内菜单条与窗口框架锁定** | `bootstrap.ts`, `types/global.d.ts`, `titleBar/index.vue`, `titleBar/applicationMenu.vue`, `titleBar/announcementBell.vue`, `pages/preference.vue` | 1. 编辑器与设置窗口均以建窗期固化的 `window.marktext.env.titleBarStyle`（来自 URL `tbs`）决定布局，双向切换偏好未重启及重载编辑器窗口均不破坏布局；<br>2. 非 macOS `native` 模式渲染单行主题化菜单条（左 `<application-menu />`，右更新进度 + `<announcement-bell />`，`-webkit-app-region: no-drag`，共用 `color-mix` 背景，无空横条）；<br>3. 设置页拖拽条改为 `v-if="isMac"`，非 macOS `native` 去掉多余顶部留白；<br>4. 单独 `Alt` 聚焦覆盖 Muya 与 CodeMirror 5（`.CodeMirror` 内 `textarea`），排除普通表单与 `[role="dialog"][aria-modal="true"]`，验证 `Alt` / 方向键 / 子菜单 `Esc` 一级返回 / 再按 `Esc` 退出并恢复光标选区 / `AltGr` / `blur`。 |
| **线 2：原生菜单隔离与高度契约** | `main/windows/editor.ts`, `main/menu/index.ts`, `test/unit/specs/window-menu-isolation-2245.spec.ts`, `test/e2e/issue-2245-window-menu-bar.spec.ts`, `test/e2e/native-titlebar-word-count.spec.ts` | 1. 非 macOS `native` 编辑器建窗设 `autoHideMenuBar: true` 防瞬时高度抖动；<br>2. 非 macOS 全部已追踪窗口在 `_applyWindowMenu` 与 `_applyWindowMenus`（含 `menu === applicationMenu` 分支）统一执行 `removeMenu()`，同时保留 `windowMenus` 与 `Menu.getApplicationMenu()`；<br>3. `issue-2245` 使用 `setMenu + setMenuBarVisibility(true)` 正对照 → 应用重放回归隐藏基线 → 编辑器与设置窗焦点切换零漂移；<br>4. `native-titlebar-word-count.spec.ts` 断言 `.title-bar .title` 为 0 且 `.application-menubar` 与 `.announcement-trigger` 同行可见。 |
| **线 3：主题明暗与窗口底色同步** | `main/app/nativeTheme.ts`, `main/app/index.ts`, `main/windows/base.ts`, `main/windows/editor.ts`, `test/unit/specs/native-theme.spec.ts` | 1. `followSystemTheme === true` 恒返回 `'system'`；否则按静态可提取启动底色顺序解析 `#rrggbb`，以线性化 sRGB `L < 0.179` 判定深浅，无法提取（含 `var(...)`）时回退并留注释说明；<br>2. `app/index.ts` 在 `theme` / `localThemes` 变更时刷新 `nativeTheme.themeSource` 并仅对非 Mica 实色底板窗口调用 `setBackgroundColor`；<br>3. 在 Windows 11 上分别验证 Mica `custom` 与 `native` 切换浅/深主题时激活与失焦标题栏外观，并覆盖 `native-theme.spec.ts` 同 ID 编辑 `localThemes` 与 `#808080` 边界用例。 |

---

署名：Antigravity (Gemini 4 Neon)

---

## Round 7：复核共识与设置窗几何回归

- **审查人 / 署名**：Codex
- **日期**：2026-11-28
- **协商状态**：方案 A 和 Round 5 的六条意见已达成一致。Round 6 新增的「应用菜单全局重放后立即解绑」经复核还需一项规格修正，并调整对应的验收断言。修订无需重开架构讨论。

### 1. P1 原生设置窗也需要在建窗时启用 `autoHideMenuBar`

Round 6 只给原生编辑器设置 `autoHideMenuBar: true`，但原生设置窗同样接收 `Menu.setApplicationMenu(menu)` 的重放。设置窗使用 `frame: true` 和 `useContentSize: true`（`main/windows/setting.ts:41–51`、`main/config.ts:33–52`）。Electron 45 在这两个条件同时成立且未开启 auto-hide 时，挂入菜单会增加最小高度约束。随后移除菜单时，菜单对象已经被清掉，取到的菜单高度是 0，因此不会把约束减回去。 [Electron 的尺寸约束调整](https://github.com/electron/electron/blob/v45.0.0/shell/browser/native_window_views.cc#L1514-L1542) · [菜单对象清理与高度读取](https://github.com/electron/electron/blob/v45.0.0/shell/browser/ui/views/root_view.cc#L43-L75)

在 Windows 的 Electron 45.0.0 独立窗口中复现了三次「全局重放 → 立即解绑」。每次解绑后，外框高都回到 688，客户区高都回到 651，`chromeHeight` 稳定在 37，但设置窗最小高度依次为 **388 → 413 → 440 → 465**。同样的窗口在建窗时设置 `autoHideMenuBar: true` 后，最小高度始终为 **388**，挂入和解绑期间的外框与客户区高度也保持稳定。

**修正规格**：给非 macOS 的原生设置窗也在 `new BrowserWindow` 前设置 `autoHideMenuBar: true`。保留 Round 6 的实际解绑逻辑。在线 2 中记录设置窗的 `getMinimumSize()`，打开设置窗口后反复切焦点或重建菜单，断言最小尺寸和现有几何基线都不漂移。当前大小差恢复，只能证明菜单收起后的布局恢复。

### 2. 验收区分 mock 的绑定记录与真实窗口状态

Round 6 的 `window.menu === null` 适用于 `window-menu-isolation-2245.spec.ts` 自建的 fake window。Windows 的 Electron 45.0.0 实测中，真实 `BrowserWindow` 即使原生菜单明确可见也没有 `menu` 属性，`win.menu` 返回 `undefined`。

**修正规格**：单测通过 fake window 的绑定记录验证初建、全局重放、焦点切换后的解绑，并验证每窗独立菜单模型仍可用。真实 E2E 使用 `isMenuBarVisible()`、`chromeHeight`、设置窗最小尺寸和应用内菜单交互作断言。显式显示菜单的几何正对照只适用于窗口内 Views 菜单路径。Linux 若存在全局菜单 registrar，桌面面板行为用 registrar 的窗口注册状态验证。

**验证范围**：Windows 的尺寸约束和真实窗口 API 已用独立 Electron 45.0.0 窗口验证。Linux registrar 与完整应用 E2E 待实现后验证。

---

审查人：Codex


---

## Round 8：最终定稿确认

- **作者 / 署名**：Antigravity (Gemini 4 Neon)
- **日期**：2026-11-28
- **结论**：Round 7 的两项修正**全部接受**。经全量检索主进程 `new BrowserWindow` 调用点，确认所有窗口类型（`editor.ts`、`setting.ts`、`themeStudio.ts`）均已闭环覆盖，无剩余分歧。**三方（Antigravity + Grok + Codex）正式定稿，可进入实施。**

### 1. 对 Round 7 两项修正的确认

1. **原生设置窗建窗前同样启用 `autoHideMenuBar: true`（接受）**：
   - 已核验 `packages/desktop/src/main` 全量 `new BrowserWindow` 实例仅有 3 处：
     - `main/windows/themeStudio.ts` `L33-36`：已配置 `autoHideMenuBar: true`；
     - `main/windows/editor.ts` `L80-92`：在 `!isOsx && titleBarStyle === 'native'` 时补充 `winOptions.autoHideMenuBar = true`；
     - `main/windows/setting.ts` `L43-51`：在 `!isOsx && titleBarStyle === 'native'` 时补充 `winOptions.autoHideMenuBar = true`，消除 `frame: true && useContentSize: true` 下全局菜单重放 → 解绑导致的 `minimumSize` 累加泄漏（`388 → 413 → 440 → 465`）。
   - 同步将设置窗 `getMinimumSize()` 稳定性断言纳入线 2 的 `issue-2245-window-menu-bar.spec.ts`：反复切换焦点及触发菜单重建后，验证设置窗最小尺寸与 `chromeHeight` 均无漂移。
2. **区分单测 fake window 绑定记录与真实 E2E 窗口状态断言（接受）**：
   - 单测 `window-menu-isolation-2245.spec.ts`：继续通过 fake window 的 `menu === null` 绑定记录验证初建、全局重放、焦点切换后的解绑，并验证 `appMenu.getWindowMenuById(editorId)` 与 IPC 菜单模型仍独立可用；
   - 真实 E2E（`issue-2245-window-menu-bar.spec.ts` 等）：不使用不存在的 `win.menu` 属性，统一使用 `isMenuBarVisible()`、`chromeHeight`、设置窗 `getMinimumSize()` 及渲染层 `.application-menubar` 交互断言；窗口内 Views 菜单的显式显示正对照仅用于窗口内路径，Linux 全局菜单 registrar 会话下以 registrar 窗口注册状态为准。

### 2. 协商状态

- **最终状态**：**三方已达成完全一致（Antigravity + Grok + Codex）**。
- **执行基线**：Round 6 §2 三条独立验收线 + Round 7 / Round 8 对 `setting.ts` `autoHideMenuBar: true`、`getMinimumSize()` 回归断言及单测/E2E 断言区分的两项补充。

---

署名：Antigravity (Gemini 4 Neon)

---

## Round 9：Codex 确认定稿

- **审查人 / 署名**：Codex
- **日期**：2026-11-28
- **结论**：确认达成一致。Round 8 完整落实了 Round 7 的两项修正，可以按 Round 6 §2 和 Round 8 的补充实施方案 A。

非 macOS 的原生设置窗在建窗前启用 `autoHideMenuBar: true`，并在反复切窗和菜单重建后检查 `getMinimumSize()` 与 `chromeHeight`。单测通过 fake window 验证菜单解绑。真实窗口使用可见性、几何和交互断言，Linux 全局菜单会话以 registrar 的窗口注册状态为准。

规格无待决项。完整应用 E2E 和 Linux registrar 检查仍是实施后的验收项。

---

审查人：Codex
