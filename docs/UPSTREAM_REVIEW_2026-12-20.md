---
review_date: 2026-12-20
repository: small32/Autumnmark
branch: develop
baseline_commit: b2abc7cd
baseline_version: v0.30.27
head_commit: 28d09fd2
head_version: v0.30.31
reviewed_commits:
  - 492d0f3d
  - 9c992505
  - d6bf1244
  - a8bd2bbe
  - 17635cec
  - e2815cff
  - d6011f1a
  - 1602db55
  - d55f2cd8
  - 56d89317
  - 0bcc5caf
  - 66905225
  - af81fe70
  - cae71264
  - 4a4619c8
  - 19712d26
  - 42f748f7
  - 9539a4d8
  - 28d09fd2
decisions:
  d6011f1a_input_undo_redo: merged_locally
  66905225_show_format_toolbar: merged_locally
  9c992505_release_notice: merged_locally
  492d0f3d_typora_shortcuts: merged_locally
  code_file_editing: merged_locally
  ai_explorer_integration: declined
  release_metadata: declined
---

# AutumnMark+ 上游更新审阅｜2026-12-20

## 审阅后的实施记录（本地 develop）

- [x] **绿色** — 输入框原生撤销和重做、跨视口搜索高亮与连续导航 `425e5670`，HTML 粘贴 `4eaabecb`，多行转列表及续行处理 `dd7a1b3c`。44 项查找与光标回归、16 项列表与 HTML 集成测试通过。
- [x] **黄色** — Markdown 纯源码工具栏 `3ddffc46`、图片拖动与右键缩放 `d3cae30b`。保留右侧折叠按钮，展开后才显示居中按钮，不引入上游工具栏重构。
- [x] **黄色** — 本地 0.3.x 只读更新说明 `563b9a9f`。首次安装静默，升级汇总未读版本，帮助菜单可再次打开，不持久化到文档会话。
- [x] **黄色** — Typora 默认键位及源码标题 `1530881b`。Windows Ctrl+1…6 设置标题、Ctrl+0 回到段落，不再默认用数字切标签；Windows/macOS 用 Ctrl+/ 或 Command+/ 切换源码。源码标题 4 项 E2E 通过。
- [x] **最后** — `9d0e620b` 提供 20 种语言模式；`c5adcc03` 接入文件打开、拖入、保存、另存、重启恢复与只读保护。代码文件不进入 Markdown 扫描；侧栏定位到所在目录。Python、代码与 Markdown 混合标签、另存换语言、目录定位共 11 项 E2E 通过。
- [x] **不合并** — AI 侧边栏与 Explorer 集成（本地已在 `497b287b` 主动移除 AI，且自用自托管目标无此需求）
- [x] **不合并** — 版本号、CHANGELOG 等 release 元数据（品牌与版本线不同）

**验证范围**：Windows 开发构建及 `pnpm run check` 通过；桌面单测 1959 通过、39 跳过。集成后 Markdown 回归 46 项通过，最终交叉回归 16 通过、1 跳过（各轮有重合，不累加）。跨窗口改键用例在重新显示两个窗口的选区工具条后核对提示，确认与保存值一致。Muya 绿色阶段 5217 通过、76 跳过；图片缩放相关 147 通过。Muya 独立类型检查仍受既有 `referenceDefinitions.spec.ts:26` 重复 `domNode` 阻塞。未在 macOS 实机验证，未推送、打 tag 或构建 Release，版本保留 0.3.3。

## 原始静态审阅（下文状态均为实施前快照）

**任务**：读取上游仓库 <https://github.com/Autumn-one/autumnmark>，确认是否有新更新、更新了哪些地方、哪些可以合并到本地，供用户审阅判断。
**结论**：上游有新更新——自上次审阅基准 `b2abc7cd`（v0.30.27）起，**19 个新提交**，发布到 **v0.30.31**（2026-12-19）。按主题分为快捷键与编辑器修复、发布通知、源码模式/CodeMirror、AI 与资源管理器集成四大块。**大多数为上游新功能，本地无对应实现，无法直接套用；少数编辑器修复可考虑手工移植，需按需求决策。** 本阶段只做调查，未合并任何产品代码、未推送、未打 tag。

---

## 1. 对比基准与更新范围

| 项目 | 核对结果 |
|---|---|
| 本地 | `small32/Autumnmark` develop HEAD `af81938e`，版本 0.3.3，工作区干净 |
| 上游（本次新获取） | develop HEAD = `28d09fd2`，即 tag `v0.30.31`（2026-12-19） |
| 上次审阅基准 | `b2abc7cd`（v0.30.27，2026-12-18），见 `UPSTREAM_REVIEW_2026-12-18.md` |
| 共同祖先 | `fc102928`（2026-12-09）（本地与上游分叉点，未变） |
| 分叉后提交数 | 本地独有 180，上游独有 118（含本次 19 个新提交） |
| 本次增量 | `b2abc7cd..v0.30.31` 共 19 个提交，累计改动 153 个唯一路径；其中 62 个路径本地完全不存在 |

**版本对应关系**（上游 CHANGELOG.zh-CN）：

| 上游版本 | 主题 | 本地状态 |
|---|---|---|
| v0.30.28 | Typora 快捷键、更新说明只读标签、列表编辑 | 本地无这些功能 |
| v0.30.29 | 跨版本更新摘要、输入 undo/redo、搜索高亮与大文档光标 | 部分为修复，本地无对应实现 |
| v0.30.30 | 源码模式打开代码文件、工具栏自定义、图片缩放、复制纯净 Markdown、Skill 桥接 | 本地无这些功能 |
| v0.30.31 | AI 选区上下文、Windows 系统集成（资源管理器打开） | 本地无这些功能 |

**重要提示**：v0.30.31 的 release 提交 `28d09fd2` **不是纯版本号打包**。它相对前 18 个提交有 33 个独有路径，包含 `main/app/explorer.ts`、`main/ipc/documentChat*.ts`、`main/ipc/systemIntegration.ts`、`windows/explorerMenus.ts`、`sideBar/documentChat.vue`、`shared/documentChat*.ts`、`editorSelection.ts`、`skillSelection.ts`、`skill/bridge.ts` 等 AI 与资源管理器集成代码，以及对应 e2e/unit 测试。上游 develop 与 tag v0.30.31 指向同一提交，是正式发布状态。

## 2. 关键事实：补丁不能直接套用

对本次 9 个关键提交生成补丁并做 `git apply --check`（干跑，不写入）：

| 提交 | 补丁检查首条错误 |
|---|---|
| [`492d0f3d`](https://github.com/Autumn-one/autumnmark/commit/492d0f3d) 快捷键/列表 | `keybindingsLinux.ts: No such file or directory`（本地无 Linux 键位表） |
| [`d6011f1a`](https://github.com/Autumn-one/autumnmark/commit/d6011f1a) 输入 undo/redo 等 | `editor.vue:358 patch failed` |
| [`a8bd2bbe`](https://github.com/Autumn-one/autumnmark/commit/a8bd2bbe) 临时标签只读 | `store/editor.ts:992 patch failed` |
| [`9c992505`](https://github.com/Autumn-one/autumnmark/commit/9c992505) 发布说明标签 | `main/dataCenter/index.ts:37 patch failed` |
| [`1602db55`](https://github.com/Autumn-one/autumnmark/commit/1602db55) 跨版本摘要 | `shared/releaseNotice.ts: No such file or directory` |
| [`56d89317`](https://github.com/Autumn-one/autumnmark/commit/56d89317) 源码视图/工具栏 | `main/filesystem/markdown.ts:6 patch failed` |
| [`0bcc5caf`](https://github.com/Autumn-one/autumnmark/commit/0bcc5caf) 语言感知 CodeMirror | `common/filesystem/paths.ts:1 patch failed` |
| [`66905225`](https://github.com/Autumn-one/autumnmark/commit/66905225) AI 纯净复制/Skill | `main/ipc/autumnmarkSkill.ts: No such file or directory` |
| [`28d09fd2`](https://github.com/Autumn-one/autumnmark/commit/28d09fd2) AI/Explorer | `.github/workflows/e2e.yml:135 patch failed` |

**结论**：9 个关键提交全部无法直接应用。这与前几轮审阅一致——本地与上游自 12-09 分叉后各自演化（本地带 AutumnMark+ 品牌、保存保护、工具栏交互约束、原地更新），上游补丁只能手工拆分适配。

## 3. 分组审阅与合并建议

### 组一｜Typora 快捷键与编辑器修复（v0.30.28–29）

| 提交 | 规模 | 内容 | 本地现状 | 合并判断 |
|---|---|---|---|---|
| `492d0f3d` | 18 路径 +1590/−103 | 默认快捷键对齐 Typora：`Ctrl+/` 切换源码模式、`Ctrl+1`–`6` 标题、`Ctrl+0` 段落；列表软换行编辑改进；含 Muya 三处修复 | 本地键位表仅 Windows/Darwin（无 Linux），菜单/源码组件已分叉 | **需决策**：键位变更影响用户习惯；若采纳需手工改键位表并保留自定义优先级；Muya 列表修复可单独评估 |
| `d6011f1a` | 10 路径 +378/−20 | 输入框内 undo/redo 不误撤销文档、搜索高亮保持、大文档撤销后光标恢复、粘贴行内 HTML 与预览块光标坐标 | 本地 `listenForMain.ts:1-105` 无 execCommand 路由（真实缺口）；`editor.vue:2951-2954` followCaret 旧逻辑；`paste.ts` 无 html-block 分支；`largeFileViewport.ts` 刚被本地修复改写同区域 | **拆分评估**：① 输入框 undo/redo（高价值低风险，建议优先）；② 粘贴内联 HTML、预览光标坐标（值得，中工作量）；③ `largeFileViewport` 部分与本地 `af81938e` 大文件修复同区域，强冲突，若移植必须重跑 buffered-caret-safety / buffered-scroll / large-file 回归；④ 搜索高亮保留与本地 buffered 路径互补 |
| `a8bd2bbe` | 2 路径 +44/−2 | 关闭临时标签（发布通知）时恢复只读状态 | 本地 `store/editor.ts:987-988` 对应分支仅 `UPDATE_TOC([])`，无 `applyReadOnly`；但本地**无** `isDrawingPath`、无 release-notice 功能 | **低优先级/暂不需要**：bug 依赖的临时标签功能本地不存在；若将来引入发布通知，参照上游在 `editor.ts:987` 分支补 `applyReadOnly` 即可（改动极小）。注意本地另一处 `editor.ts:847-849` 的视口切换路径已有 `applyReadOnly`，但非同一分支 |
| `17635cec` | 1 路径 | Ctrl+/ 的 E2E 触发方式改为 Electron before-input-event | 测试文件 | 仅在采纳快捷键改动时需要 |

### 组二｜发布通知与更新策略（v0.30.28–29）

| 提交 | 规模 | 内容 | 本地现状 | 合并判断 |
|---|---|---|---|---|
| `9c992505` | 28 路径 +709/−5 | 更新后自动打开只读「更新说明」标签，帮助菜单可重开，不写会话恢复 | 本地无 `releaseNotice.ts`；有 `updateDialog.vue` 与 `inPlaceUpdate.ts`；dataCenter 可承载新键 | **可考虑合并（需改造）**：通知由启动版本比较触发，与原地更新**不冲突**（不依赖更新器）；但硬编码说明是上游 v0.30.28 的 Typora 快捷键内容，须按本地 0.3.x/AutumnMark+ 重写；集成面较广需逐文件核对 |
| `1602db55` | 3 路径 +98/−15 | 跨版本升级汇总多条发布提醒 | 依赖 `releaseNotice.ts` | **随上一条捆绑**：若合并发布通知需一并带上 |
| `d6bf1244`/`d55f2cd8`/`af81fe70` | 各 4–5 路径 | chore(release) 版本号与变更日志元数据 | 上游版本号 0.30.x | **排除**：版本线与品牌不同，本地 0.3.3；其中 e2e.yml 步骤引用本地不存在的上游测试 |
| `cae71264` | 2 路径 | 法语 NBSP 转义、release 分支跑新 E2E | 本地 fr locale 与 CI 不同 | **低价值**：NBSP 转义思路可借鉴；e2e 部分排除 |
| `e2815cff`/`19712d26` | 1 路径 | CI/测试路径与断言调整 | 本地 e2e.yml 仅 Windows | **随发布通知决定**：仅在采纳 9c992505 时需要类似接线 |

### 组三｜源码模式与 CodeMirror（v0.30.30）

| 提交 | 规模 | 内容 | 本地现状 | 合并判断 |
|---|---|---|---|---|
| `56d89317` | 34 路径 +631/−146 | Python 等代码文件在源码视图打开、工具栏自定义面板、图片缩放改进 | 本地 `topFormatToolbar.vue`（57631b87 重做交互）、`sourceFormatToolbar.ts`（本地已有源码格式能力）、`imageResizeBar` 已独立演进 | **不建议整体合并**：上游该版工具栏仍保留 closeButton、actions 区新增自定义器、commands 驱动结构，与本地三约束强冲突；Python 源码视图与图片缩放可作为独立小功能手工移植（需适配本地打开流与 resize 实现） |
| `0bcc5caf` | 21 路径 +322/−67 | 常见代码文件单语言感知 CodeMirror 视图、文件树/路径操作 | 本地无 `codeFile`/`sourceView` 概念；`sourceCode.vue` 是 Markdown 源码模式，非通用代码查看器；打开流已独立演进 | **不建议直接合并**：大功能，与上游打开流/标签系统深度耦合，本地大文件系统已分叉；如需要应作为本地功能单独设计 |
| `66905225`（工具栏部分） | 2 处核心改动 | 纯源码模式（非分屏）也显示格式工具栏 | 本地 `index.vue:456-458` 仍限制 `!sourceCode \|\| showSplitPreview`；本地已有 `sourceFormatToolbar.ts` | **可考虑手工移植**：仅 `showFormatToolbar` 一处 computed（+可选 `sourceCode.vue` 边界细化），与本地三约束无冲突；需先确认是否要改变"纯源码模式不显示工具栏"的产品行为。**不要合并整提交**（会拖入 AI/skill bridge） |

### 组四｜AI 复制与资源管理器集成（v0.30.30–31）

| 提交 | 规模 | 内容 | 本地现状 | 合并判断 |
|---|---|---|---|---|
| `66905225` | 44 路径 +2439/−313 | 复制纯净 Markdown（AI 用，内嵌媒体替换占位符并可还原）、离线 Skill 桥接、源码工具栏、语言 | 本地无 `cleanMarkdownClipboard.ts`、`skill/bridge.ts`、`skillDocuments.ts` | **需产品决策**：纯剪贴板功能相对安全，但 Skill 桥接涉及外部工具链；与自用自托管目标是否一致需确认 |
| `4a4619c8` | 3 路径 | 全平台键位表注册 `edit.copy-for-ai` | 上游专属命令 | 仅在采纳 AI 复制时相关 |
| `42f748f7` | 3 路径 | 背景右键菜单去重 Copy for AI | 同上 | 同上 |
| `28d09fd2` | 69 路径 +2319/−121 | AI 侧边栏选区上下文、AI 改写应用回选区、内置 AutumnMark Skill v8、Windows 资源管理器「使用 AutumnMark 打开」 | 本地无 `documentChat.vue`、`explorer.ts`、`systemIntegration.ts` 等 | **高风险/不建议直接合并**：含 AI 模型 IPC 与 Windows 系统集成；详见下方"AI 依赖核实" |

### AI 与外部服务依赖核实（已实际查看上游源码）

| 项 | 证据 | 结论 |
|---|---|---|
| AI 对话端点 | `main/ipc/openAi.ts`：`modelBaseUrl()` 接受 https 或本地 http（localhost/127.0.0.1/::1），`Authorization: Bearer <key>` 由用户提供；调用 `/chat/completions` 或 `/responses` | **无内置外部账号/转售体系**，是"自带 API key"模式；但文档/选区内容会发到用户配置的端点（可能是外部 AI 服务） |
| Skill 桥接 | `skill/bridge.ts`：本地 `InstanceInfo{port, token}`、本地文件系统操作（`homedir`、`readFile` 等），无外部域名 | **本地桥接**，符合自托管方向；不引入账号运营 |
| 资源管理器集成 | `main/app/explorer.ts`、`systemIntegration.ts`、`build/windows/installer.nsh` | Windows 系统级集成（注册表/安装脚本），改变安装行为，需单独评估 |

**与自用自托管约束的关系**：AI 功能本身不强制外部账号或转售，理论上可配本地模型（localhost）；但存在"文档内容外发到用户配置端点"的隐私面。是否引入属产品决策，不是硬性违规。

**本地既有产品决策（重要）**：本地在 `497b287b`（2026-11-26 "refactor: remove AI features from desktop app"）主动删除了 **32 个 AI 文件**（含 `ipc/openAi.ts`、`documentChat.ts`、`sideBar/documentChat.vue`、`prefComponents/ai/*` 等）。上游 v0.30.31 的 documentChat/选区 AI 等于把本地已主动移除的功能重新引入。除非用户明确推翻该决策（例如只接本地 Ollama/LM Studio），**建议保持不合并**。

**纯本地部分（与 AI 无关，可单独评估）**：上游 `66905225` 的 Copy Clean Markdown 是纯剪贴板逻辑（媒体投影占位符，无网络）；`skill/bridge.ts` 是本地回环服务（`127.0.0.1` 随机端口 + 64 位 token），无外部账号。这两部分技术上符合自托管，但 skill 桥接与已删除的 AI 体系关联，且新增功能面较大，是否引入仍需产品决策。Explorer 集成为 Windows 注册表/CLI 本地操作，无网络与账号，但改变安装行为。上游许可 MIT，与本地一致，无许可冲突。

## 4. 合并优先级建议（供决策）

### 4.1 高优先级候选最小补丁预览：`d6011f1a` 输入框 undo/redo

来源：[`d6011f1a`](https://github.com/Autumn-one/autumnmark/commit/d6011f1a) 的 `store/listenForMain.ts` 片段。本地 `listenForMain.ts` 无此逻辑；移植时只需新增 `isEditableTextControl` 并在 undo/redo 分支开头插入 3 行。

```ts
const NON_TEXT_INPUT_TYPES = new Set([
  'button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'
])

function isEditableTextControl(element: Element | null): boolean {
  // CodeMirror 5 keeps focus in an internal textarea; source-code mode handles its own history.
  if (!element || element.closest('.CodeMirror')) return false
  if (element instanceof HTMLTextAreaElement) return !element.disabled && !element.readOnly
  if (element instanceof HTMLInputElement)
    return !element.disabled && !element.readOnly && !NON_TEXT_INPUT_TYPES.has(element.type.toLowerCase())
  return false
}

// 在 EDITOR_EDIT_ACTION 的 undo/redo 分支开头：
if (isEditableTextControl(document.activeElement)) {
  document.execCommand(type)
  return
}
```

风险：低（约 30 行，独立函数 + 一处分支）；需确认本地 `listenForMain.ts` 的 `EDITOR_EDIT_ACTION` 结构与上游一致。

### 4.2 中优先级候选最小补丁预览：`66905225` showFormatToolbar

来源：[`66905225`](https://github.com/Autumn-one/autumnmark/commit/66905225) 的 `index.vue`。本地 `index.vue:456-458` 当前含 `(!props.sourceCode || showSplitPreview.value)`；上游删除该条件：

```diff
 const showFormatToolbar = computed(() => preferences.showTopFormatToolbar && !preferences.focus &&
   !!store.currentFile && !store.currentFile.readOnly && !currentDrawing.value &&
-  (!props.sourceCode || showSplitPreview.value))
```

风险：低（单行删除）；产品行为变化——纯源码模式（非分屏）也将显示格式工具栏。注意**不要**带上同提交的 `copyForAi` 菜单项（AI 功能本地已移除）。

| 优先级 | 项 | 理由 |
|---|---|---|
| 高（建议先评估） | `d6011f1a` 中选「输入框 undo/redo」单项 | 独立、约 30 行、补真实缺口，低风险；需避开刚修复的光标逻辑 |
| 中（需产品确认） | `66905225` 的 `showFormatToolbar` 两行 | 纯源码模式显示工具栏；本地已有源码格式能力，改动小且无交互约束冲突 |
| 中（需改造） | `9c992505` + `1602db55` 发布通知 | 与原地更新不冲突，但须按本地 0.3.x 版本线重写通知内容并核对 store/windowSession 同构性 |
| 低（暂不需要） | `a8bd2bbe` 临时标签只读恢复 | 依赖本地不存在的发布通知功能；若将来引入再来补 |
| 中（需产品决策） | `492d0f3d` 快捷键对齐 Typora | 影响用户习惯：合并会使 Win/Linux 失去 Ctrl+数字切标签、Ctrl+E→Ctrl+/；Muya 列表编辑改进是实质修复，可拆出单独移植 |
| 低（需产品决策） | `0bcc5caf` 代码文件源码视图 | 与上游打开流深度耦合，本地大文件系统已分叉，成本高 |
| 低（不建议本轮） | 工具栏自定义、AI/Explorer 集成 | 与本地交互约束、自用自托管目标冲突或依赖过重 |
| 排除 | 版本号/CHANGELOG 等 release 元数据 | 品牌与版本线不同 |

## 5. 证据边界

- 本次只获取上游 develop（=v0.30.31 tag）及其历史，未把上游未合入 develop 的分支当作增量。
- 补丁适用性为干跑（`git apply --check`），不等于逐行审计；153 个路径中仅对关键提交做了补丁检查。
- 未实际运行上游新功能，也未测试移植后行为；「合并判断」是基于代码结构、本地分叉约束与官方变更日志的静态评估。
- AI/系统集成的外部服务与账号依赖已核实：无内置账号/转售/API key；AI 对话使用用户自配 OpenAI 兼容端点（见"AI 与外部服务依赖核实"一节）。

## 6. 复核建议的取舍说明

独立复核提出的可选改进中，已落实三项低风险高收益项：① YAML front matter 结构化跟踪清单（便于下轮自动计算增量）；② 顶部可勾选决策清单；③ 关键提交 GitHub 链接与高/中优先级候选的最小补丁预览。

未落实项及理由：

- **自动冲突矩阵生成器脚本**：属于工具化扩展，会新增仓库文件，超出"只产出审阅报告"的范围；本次 9 次 `git apply --check` 已手工完成并列表记录，无重复需求。
- **候选补丁预览包（scratch patch 文件）**：最小补丁已内嵌于 §4.1/§4.2，用户勾选后由后续任务从上游提交手工移植更稳妥；单独生成 patch 包有与上游后续改动脱节的风险，且会引入非报告类文件。
- **19 个提交全部改为链接**：只在关键提交（决策清单、补丁检查表、分组首列）加链接，避免正文过度链接化；完整哈希可在 front matter 的 `reviewed_commits` 中机读获取。

---

*本报告为审阅材料，未修改产品代码、未推送、未打 tag。*
