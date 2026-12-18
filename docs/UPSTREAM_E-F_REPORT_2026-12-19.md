# AutumnMark+ 上游 E/F 项调查报告｜2026-12-19

**范围**：承接 [UPSTREAM_REVIEW_2026-12-18.md](UPSTREAM_REVIEW_2026-12-18.md) 第 4 节（E 项编辑器修复）与第 6 节（F 项大型功能），逐项复现并给出立项分析。
**基准**：本地 develop HEAD=`2464b84c`，版本 0.3.2；上游 Autumn-one/autumnmark 提交对象已在本地对象库（`git show` 可直接查看）。
**方法**：全程只读调查（4 个独立调查子代理 + 根代理抽查复核）；未修改任何产品代码、未推送、未打 tag。运行时验证使用本地 `out/` 构建与仓库外临时脚本/临时 user-data-dir。关键论据均经根代理二次抽查确认（见各项"复核"标注）。

**结论速览**：E 项 12 个子项中，**2 项已运行时复现的真实缺陷**（折叠代码块滚轮、语言高亮大小写），**1 项静态确认防护缺失待实测**（阅读光标安全），**1 项轻微问题可独立移植**（切片换行对齐），**1 项诊断缺口**（渲染错误日志），其余为不适用或已被本地覆盖。F 项给出十项推荐排序，最高优先级为廉价的 CI 失败注解与自包含的 PPTX 导出拆分。

---

## 一、E 项复现报告

| # | 子项 | 上游提交 | 结论 | 证据级别 |
|---|---|---|---|---|
| 1 | 合并单元格滚动条 | `7377ed1c`（依赖 `747f443c`） | **不适用** | 静态（能力链整体缺失） |
| 2 | 菜单首次切换 | `ace13311` | **不适用** | 静态（机制整体缺失） |
| 3 | 折叠代码块滚轮 | `7cf128ee` | **存在，已运行时复现** | 运行时 A/B + 静态 |
| 4 | 语言高亮大小写 | `ff0d7089` | **存在，已运行时复现** | 运行时 A/B + 静态 |
| 5 | 阅读光标安全 | `34eb909a` | **存在同类问题，待实测** | 静态（防护缺失确定，表现待确认） |
| 6 | 切片换行对齐 | `0d094a45`（前半） | **存在轻微问题，可独立移植** | 静态 |
| 7 | 字符级锚点 | `0d094a45`（后半） | **不适用** | 静态（本地为页级锚点） |
| 8 | 键盘选择测试 | `bcb0905a` | **不适用** | 静态（被测场景本地不存在） |
| 9 | macOS 标题栏遮挡/拖拽区 | `255d5298` | **已覆盖**（本地方案不同但等效） | 静态 |
| 10 | macOS 窄窗口遮挡 | `255d5298` | **需 macOS 实测** | 静态推理 |
| 11 | 渲染错误日志 | `b5841e6d` | **存在**（诊断缺口，非用户可见缺陷） | 静态 |
| 12 | DMG 交接/更新 | `b5841e6d` | **不适用**（本地为原地更新模型） | 静态 |

### 1. 合并单元格滚动条 `7377ed1c` — 不适用

- 上游修复依赖合并单元格能力（`747f443c`，v0.30.11）：`tableMerges.ts`、`tableLayout.ts` 的 `merge="A1:C1"` 指令解析、`ITableState.merges`、`renderMerges` 等。
- 本地复核确认：`packages/muya/src/block/gfm/table/table.ts` 仅 61 行，无 `renderMerges`/colgroup/colspan 处理；`tableLayout.ts` 的 FIELD 正则只支持 `col-widths|row-min-heights`；全仓库 grep `colspan|rowspan` 仅命中 HTML 粘贴规范化（`utils/paste.ts:25` 移除 colspan）与对应测试，与合并能力无关；`git log -S 'tableMerges'`/`'renderMerges'` 均为空。
- 因此 `7377ed1c` 无的放矢：其 `mu-table-cell-last-column` 类在本地永远不会被添加。**若将来决定采用合并单元格能力**，需从 `747f443c`（74 文件的 release 提交，捆绑 live contents 等）拆出整条能力链，届时 `7377ed1c` 随之一并移植。

### 2. 菜单首次切换 `ace13311` — 不适用

- 上游 bug 源于"原生分类菜单打开期间主进程每 32ms 轮询 `screen.getCursorScreenPoint()`，光标悬停相邻分类按钮即切换"机制；修复改用 `switching` 标志要求真实指针移动后才切换。
- 本地复核确认：该机制整体不存在——`main/menu/index.ts` 无 `getCursorScreenPoint`/`setInterval`/`menu-will-show`/`closePopup`（grep 零命中）；`shared/types/menu.ts` 无 `CategoryPopupPosition`；`applicationMenu.vue` 打开期间 `openIndex !== null` 直接 return，无切换循环。本地分类间唯一"切换"是菜单未开时的显式键盘焦点移动（设计行为）。
- `9fc5d2f9`（仅 titleBar macOS 样式）与 `6a335176`（仅 tabs 拖拽/中键关闭）均未触及 ace13311 的 4 个文件，不构成覆盖也不相关。**该 bug 本地无法复现，无需移植**；若将来移植上游"悬停切换分类"功能，ace13311 必须随该功能一并移植（属功能移植项目）。

### 3. 折叠代码块滚轮 `7cf128ee` — 存在，已运行时复现 ⭐

**复现脚本**（仓库外，可复跑）：`C:\Users\Small32\AppData\Local\Temp\am-audit-e2-repro.cjs`。83KB 文档（2400 行 ```text 代码块 + 代码后标题/段落），compactMode:true、compactCodeMaxLines:12：

- 初始：`virtualDocument=true`、代码块 `mu-compact-limited` 折叠为 12 行、`scrollHeight=768=clientHeight`。
- **8×240px 滚轮后：scrollTop=0、scrollHeight 不变、"After code" 标题不在 DOM、代码切片不变**——滚轮事件确已送达（wheel 日志 target=`mu-container`、`defaultPrevented=false`），但文档零推进。**滚轮被折叠代码块困住**。
- 对照组（compactMode:false）：代码块不折叠（scrollHeight=2018>768），20 次滚轮后切片正常推进（ITEM_0001→ITEM_0186）。**问题特定于折叠紧凑状态**。

**机理**：本地滚动逻辑停留在共同祖先 `fc102928` 版本（`largeFileViewport.ts:2480-2487` 与祖先逐字相同）。forward 滚动时 `crossesPage=false` → `keepsAnchor=true` → goTo 以原锚点重渲染同一切片 → 每个滚轮事件重复此循环，无进展。上游修复正是让此情形落到围栏整块边界（blockEnd/blockStart）并加 `_progress(anchor)` 兜底。

**触发条件本地存在**：compactMode 默认开（`preferences.ts:230`）、compactCodeMaxLines 默认 12；视口把长围栏裁剪后由 muya `CompactBlocks` 折叠为 12 行加 `.mu-compact-limited`（`compactBlocks.ts:143-175`）。

**架构差异（移植关键）**：本地 `probeLargeMarkdown` 有 64KB 门槛（`sessionHost.ts:248` 传 `LARGE_FILE_PAGE_BYTES`），**只有 ≥64KB 文件进入缓冲视口**——上游 400 行 E2E 用例的文档在本地根本不走该路径，移植测试文档必须 ≥64KB。本地 `limitFencedViewportRows`（`largeFileText.ts:329-392`）是另一套实现，code 范围有 `body:{start,end}` 但**无 blockStart/blockEnd**（根代理已复核 :385-388）；onScroll/goTo 无 `cappedCode`/`stalled`/`fromCappedCode` 结构（上游分叉后整条滚动链 `3f521535`→`f277ed5f`→…→`7cf128ee` 本地全无）。

**移植要点**：不能 cherry-pick，需在本地 fc102928 时代滚动逻辑上重实现其本质：① `largeFileText.ts` 暴露整块边界（本地 `body` 与上游 blockStart/blockEnd 语义接近，差一个闭合围栏行）；② `largeFileViewport.ts` onScroll 加入折叠紧凑围栏检测（查询 `.mu-compact-limited:not(.mu-compact-expanded)`），命中滚动极限时落到围栏边界而非重锚同一切片，最小改法是给 `keepsAnchor` 加 `!cappedCode` 项；③ 须叠加在 `b970b984` 的 goTo 守卫之上（无直接重叠）。

**用户视角复现步骤**：新建 ≥64KB Markdown（如 2400 行代码块 + 代码后段落）→ 紧凑模式开（默认）打开 → 代码块折叠后向下滚滚轮 → 视图不动、代码后内容不出现；关闭紧凑模式后滚轮可正常通过。

### 4. 语言高亮大小写 `ff0d7089` — 存在，已运行时复现 ⭐

**复现脚本**（仓库外，可复跑）：`C:\Users\Small32\AppData\Local\Temp\am-audit-e2-lang.cjs`。运行时 A/B（本地 out/ 构建）：

- `~~~C`（大写）→ **0 token**（无高亮）；`~~~c`（小写）→ 10 token（3 keyword）。
- `~~~JavaScript` → **0 token**；`~~~javascript` → 4 token。

**根因**：`getHighlightHtml.ts:35-49`（根代理已复核）的 `highlight()` 用 `codeFenceLanguage(info)` 原样取语言、`Prism.languages[lang]` 大小写敏感查表（键全小写），**无小写化、无别名解析**。编辑路径同链：`codeBlock/index.ts` `renderedGrammarFor` → `loadLanguage.ts:84` `lang in components.languages` 大小写敏感 → `C`/`JavaScript` 判 `noexist`，语法永不加载；`codeBlockContent/index.ts` `_lang` 与 `loadedLanguages.has()` 门槛同样大小写敏感。预览/导出共用同一 `codeFenceLanguage` 链（`markdownToHtml.ts:194` → getHighlightHtml；HTML/PDF 导出同走 markdownToHtml）。经验证本地 prismjs：`Prism.languages.JavaScript`=undefined，`js`/`javascript` 存在。

**影响**：用户键入大写或混合大小写语言标签（`~~~C`、`~~~JavaScript`）时，WYSIWYG、预览、导出 HTML/PDF 均无语法高亮；源文件保留用户大小写（正确行为）。

**移植要点**：改动小且局部，4 个文件——① `codeFenceAnnotations.ts` 新增 `codeHighlightLanguage = codeFenceLanguage(info).toLowerCase()`（本地该文件无分叉）；② `codeBlock/index.ts` 三处换用；③ `codeBlockContent/index.ts` `_lang` 换用；④ `getHighlightHtml.ts` `highlight()` 换用 + 引入 `transformAliasToOrigin` 做别名解析。本地 getHighlightHtml.ts 与上游有分叉（preserveCodeTabs 等），补丁不直接适用，只需手改 `highlight()` 函数体与一行 import。上游两个测试文件本地存在且为 pre-fix 状态，可适配移植（E2E 大写 C 用例可直接用）。**附带观察**（上游未修）：`DIAGRAM_TYPE.includes(lang)`（getHighlightHtml.ts:40）与 paragraphContent 图表检测同样大小写敏感，如需彻底一致可一并评估，超出 ff0d7089 范围。

### 5. 阅读光标安全 `34eb909a` — 存在同类问题，待实测

- 上游修复：大文件滚动换片后若未恢复真实光标，判定"光标被逐出"（旧光标节点离开 DOM 后 contenteditable 会在 block 0 合成光标），隐藏合成光标并在 keydown/beforeinput/paste 拦截；`editor.vue` 约 12 处入口加 `hasPassiveLocalCaret` 守卫，`PERSIST_CURSOR` 加条件**防止合成的 block-0 光标覆盖已持久化的阅读位置**。
- 本地复核：`largeFileViewport.ts`（3395 行）**完全没有** `_scrolledCaretEvicted`/`hasPassiveScrolledCaret`/`_syncOffscreenCaret`/`_hideCaret` 机制；keydown（:3115-3155）/beforeInput（:2817-2828）无逐出防护；`editor.vue` 无 `hasPassiveLocalCaret`，`selection-change` 无条件 `PERSIST_CURSOR`（:2965-2970）。本地已有阅读位置基础机制 `captureScrollPosition`（:1718-1732），缺的是光标安全部分。
- **防护缺失是确定的**（静态），但上游修复依赖本地没有的中间重构（`_scrollSelection`、`_hideCaret` 等），本地滚动期间编辑器焦点行为可能不同——**是否必然复现需 Windows 实测**。
- **复现方法**（Windows 即可，大文件模式与平台无关）：构造 >64KB Markdown（数千行中文长段落）→ 打开后点击某段落使编辑器获焦 → 滚轮/拖动滚动条连续下滚使光标所在块离开挂载窗口多片 → 观察：① 字数统计/光标位置是否跳到文档开头；② 切换标签再切回光标是否丢失到 block 0；③ 滚动后直接键入是否插入到错误位置。任一成立即复现。
- **移植要点**：不能 cherry-pick。手工适配：在本地换片完成处（:2240-2289 附近）引入逐出判定，暴露只读守卫给 editor.vue，在 selection-change（PERSIST_CURSOR 与 followCaret 两处）、scrollToCursor、keydown、beforeInput 加守卫。可分两步：先只做守卫与键盘拦截（省略光标隐藏），降低风险。

### 6. 切片换行对齐 `0d094a45`（前半） — 存在轻微问题，可独立移植

- 上游：切片起点优先对齐到**换行符**（256 字符内），其次才对齐空格（48 字符内），使换行段落在切片间切换时首行折行稳定。
- 本地复核（`largeFileText.ts:280-281`）：`limitParagraphViewport` 与上游修复前一致，**只有 `previousSpace`，无 `previousBreak` 换行对齐**。CJK 长段落无空格，切片起点可落在行中间，折行位置在换片时不稳定，可能引起可见跳动/锚点漂移。
- **移植要点**：5 行改动可独立移植——本地该函数与上游修复前逐行一致（仅因文件其他位置 diverged 导致整文件 patch check 失败），按函数手工替换即可，无冲突逻辑。

### 7. 字符级锚点 `0d094a45`（后半） — 不适用

- 上游字符锚点（`character: true`、`paragraphReadingPoint`）属于上游后续提交（如 `33ad0c0a`）能力，本地锚点是**页级锚点**（`{page, offset, inset}`，`_captureAnchor` :1743-1780），从未引入字符级锚点，无对应缺陷面。

### 8. 键盘选择测试 `bcb0905a` — 不适用

- 纯测试改动（+3/−1），所测的跨片键盘选择场景来自上游 `67c1fc14`，本地不存在（无 `_scrollSelection`）。价值仅在于：将来若移植第 5 项并补测试，断言需允许 Chromium 原生滚动造成的几行偏差。

### 9. macOS 标题栏遮挡/拖拽区 `255d5298` — 已覆盖

- 本地 `9fc5d2f9` 用 `.title-bar.isOsx .title-actions { display: contents; }`（titleBar/index.vue:327-330）解决同类"遮挡 Files/Outline 点击"问题并加 e2e；macOS 下 `showInAppMenuBar` 为 false，title-actions 内只有 right-toolbar，`display:contents` 后 confines 在 32px 标题栏内，不会形成"整高第二行"拦截工作区。
- 本地 `6a335176` 已给 `.editor-tabs` 加 `-webkit-app-region: no-drag; app-region: no-drag`（tabs.vue:268-271），与上游 tabs 改动等效（本地还多标准 `app-region` 与中键关闭改造）。
- 注意：这两笔只覆盖点击/拖拽区，**不覆盖**裁剪与日志项（见 10、11）。

### 10. macOS 窄窗口遮挡 `255d5298` — 需 macOS 实测

- 本地无 `.title-bar.isOsx { overflow: hidden; }`。当前 macOS 布局各元素都在 32px 栏内（`.title` 自身 overflow:hidden+ellipsis），垂直方向大概率无溢出可裁，缺失该规则风险低。
- 但**窄窗口有实际差异**：本地 `.right-toolbar` 固定 `width:190px`、绝对定位且自身未设 no-drag（继承标题栏 drag 区），标题 `margin-inline:90px` 居中。窗口较窄时 190px 工具栏会覆盖居中的文件名区域——文件名点击重命名（`@click="rename"` :45-50）可能被工具栏截获，且该区域是拖拽区。上游把 right-toolbar 改 `static; width:auto` 并给容器 no-drag 正是缩小占用面。
- **验证方法**：把窗口缩到约 400px 以下，观察文件名是否被右侧区域遮挡/点击是否变成拖窗。本地 `isOsx` 来自 `@/util` 的 `isMac`，不像上游 e2e 可由 boot-info 伪造，**Windows 上无法模拟，只能真实 macOS 验证**。
- 多行标签场景：本地标签行在标题栏之下且整行 no-drag，标题栏裁剪问题不影响多行标签，此子项已覆盖（6a335176）。

### 11. 渲染错误日志 `b5841e6d` — 存在（诊断缺口）

- 本地复核（`exceptionHandler.ts:44`）：仍只在 `type === 'main'` 时写日志；渲染进程错误经 IPC 上报后只弹对话框或在抑制对话框时被丢弃，**不进 main.log**。本地无 `rendererError.ts`、无 `portableUpdates.ts`；`windows/editor.ts` 无 unresponsive/preload-error 日志。渲染端上报链路本身存在（bootstrap.ts:66-86）。
- 属可诊断性改进，**移植优先级低于功能项**。移植点：exceptionHandler 的 `logOnly`+全类型落日志、ipc.ts 通道签名、editor.ts 窗口日志、bootstrap/rendererError.ts。冲突点：本地 ipc.ts 与上游已 diverged，通道签名改动需同步所有发送方（bootstrap.ts:78）。

### 12. DMG 交接/更新 `b5841e6d` — 不适用

- 本地更新策略是原地更新（`inPlaceUpdate.ts`：GitHub API 查最新 release → 下载 zip → SHA256SUMS.txt 校验 → 解压 staging → `build/update/apply-update.ps1/.sh` 替换重启），**无** electron-updater、无 portableUpdates.ts、无 DMG 流程。上游 b5841e6d 的 portable DMG 验证+交接是**不同更新模型**。审阅文档第 6 节已定调"与本地原地更新策略不同，默认不引入"。
- 若未来改变 macOS 安装体验才需评估，且必须 macOS 实测（下载、退出保护、Gatekeeper/quarantine、替换删除时序）。b5841e6d 的非更新器部分（标题栏裁剪、错误日志）可剥离单独评估（见 10、11）。

---

## 二、F 项立项分析

### 组 1｜媒体与保存（`351661f8`、`9db5ca49`、`4aebdbd7`、`7bdcab56`）

- **范围**：去重后 173 路径。新增紧凑嵌入编码 `main/filesystem/compactImage/*`（自定义 Unicode-16 BMP 字母表、SHA-256 校验、raw/deflate/b/c 压缩、768KB 帧、PNG 块重建）、`imageStream.ts`、`imageStorage.ts`、`diskImage.ts`、ripgrep 拆三文件、`searchMediaProjection.ts` 等；渲染端搜索服务重构。
- **与本地区分**：本地既有批处理（`services/batchMedia.ts` 共 128 行（含空行） + `batchMediaDialog.vue` + IPC）把链接媒体转为**标准 base64 data URI 内嵌**；本地图片设置已有 embed + 相对文件两种目的地。上游新增的是**全新紧凑存储格式** + 暂存引用 + 8MB 附件目录，本地无 `compactImage/`、`imageStorage.ts`、`imageStream.ts`、`shared/diskImage.ts`。
- **数据兼容风险（高）**：紧凑格式是 Markdown 内非标准文本编码，GitHub/VS Code/Obsidian 无法渲染；一旦转换即变成 AutumnMark 专属。异常中断可能留下暂存引用或半成品附件（本地 `b970b984` 恢复机制覆盖草稿，不覆盖媒体暂存）。
- **依赖**：四笔顺序依赖，全部构建在上游 sessionHost/大文件缓冲保存架构上，该架构与本地已分叉（本地刚重做草稿恢复与内容指纹保存保护）。
- **工作量：大**。**冲突点**：本地 batchMedia/batchMediaDialog 与上游演化版差异大；本地保存保护与上游 conversion-aware 保存流程叠加需重新验证；ripgrep 结构冲突。
- **优先级：低（暂缓）**。风险与工作量最大、直接触碰刚 Stabilize 的保存/恢复链路，本地已覆盖"内嵌+相对文件"。若产品决定要紧凑单文件内嵌作为差异化，建议分阶段：先只做目的地 UI（相对/托管）移植到本地 batchMedia，紧凑格式与增量保存最后做。

### 组 2｜PPTX 导出（从 `e35fc1bb` 拆出）

- **范围**：原提交 83 文件混三件事（PPTX 导出 + 双语更新说明 + 单元格对齐）。只取 PPTX 需拆出：`pptxgenjs ^4.0.1` 依赖与 lock、`pptxExport.ts`(1074)/`pptxSlides.ts`(936)、`shared/types/pptxExport.ts`、ipc.ts 仅 pptxOptions 部分、menu actions/templates、config.ts、命令三件套、exportSettings 两文件、`util/exportPptx.ts`(140)、`pptx-export.spec.ts`(321)、导出对话框 locale 键。**剔除**：全部 updateReleaseNotes/updates/updateAdvertisement/release.yml/CHANGELOG、全部 muya 对齐文件与 muya locale、版本号 bump。
- **注意**：`pdfEditorTheme.css`/`exportStyle.css`/`inlineSyntax.css` 逐 hunk 归属未逐一核对（可能混属对齐或更新说明），拆分时需逐 hunk 确认；`top-format-toolbar.spec.ts` 属对齐部分。
- **依赖（本地适配点）**：本地已有 `renderDiagramForExport` ✓、`exportSettings/` ✓（含 A 项修复）、`util/diagramExport.ts` ✓、marked ✓；**缺** `services/drawingPreviews.ts`（上游用 `expandDrawingPreviews` 处理 Excalidraw 预览）——需适配或先不支持绘图预览进 PPTX。
- **数据兼容风险：低**（纯导出，不改存储格式）。新运行时依赖 pptxgenjs 需过 `validateLicenses`/`thirdPartyChecker` 与 pnpm allowBuilds。
- **工作量：中**。**冲突点**：本地 exportSettings 刚被 A 项修改，对话框 UI 需合并；菜单/命令系统本地略有差异，风险低。
- **优先级：中**。用户可感知、自包含、数据风险低；前提是产品确认需要 PPTX 导出并完成许可证核查。

### 组 3｜界面功能（6 项）

**本地交互约束已核实**（对照 `topFormatToolbar.vue`，本地 57631b87 重做）：收起态最右为下拉箭头 ✓；居中按钮仅展开后可见 ✓；展开后**无关闭按钮** ✓。上游同文件**有** closeButton、箭头居中、无居中按钮——直接移植会破坏本地约束，必须手工合流。

| 提交 | 内容 | 规模 | 工作量 | 优先级 | 要点 |
|---|---|---|---|---|---|
| `493ad03e` | 工具栏脚注 + 记忆展开 + 菜单/快捷键 | 45 文件 | 中 | **中** | 价值明确；必须手工合流保留本地工具栏三约束；footnote 默认 false→true 是独立决策；菜单部分与 E-2 ace13311 重叠需协调 |
| `fda51ca6` | 插表 + 工具栏脚注入口 | 24 文件 | 小~中 | **中低** | 本地已有插表（editor.vue `ag-insert-table-dialog` 已核实），增量是"工具栏入口+对话框组件化"；可与 493ad03e 同文件合流 |
| `ae922871` | 交互式 HTML 导出 | 26 文件 | 中 | **中低** | 导出专用低风险；**githubAlerts 默认 false→true**（本地默认 false 已核实 preference.json:78）是独立产品决策；本地导出链路需重做 preserveTabGroups |
| `079f1053` | 标签恢复（#53）+ 更新广告 | 30 文件 | 小（标签部分） | **低** | 本地 largeFileViewport 差异大，**是否已含 #53 修复需先复现**；广告按文档剔除 |
| `b3c8dd85` | 折叠目录 | 19 文件 | 大（带底座）/中（渲染端重做） | **低** | 关键依赖 `747f443c` 创建的 `tableOfContents.ts`（本地完全没有）；要么先移植底座（连带合并单元格），要么在本地渲染端 TOC 重做（UX 不同）；先决策是否需要编辑器内 live TOC |
| `11a87a82` | 双侧栏 | 41 文件 | 大 | **低** | 冲突最高：本地侧栏独有功能（virtualOutline、useTreeDragDrop、trashKey/renameKey 等）需在新 pane 架构重建；布局持久化形状变化需迁移；恢复链路刚重做。纯产品决策驱动 |

### 组 4｜更新器（`3e80c476`、`3a3c37b0`、`b5841e6d`）

- **范围**：上游是 electron-updater + portableUpdates + macOS DMG 打开交接（DMG 校验和模式、`openMacUpdate` 重验 SHA-256 后打开 DMG 用户手动拖入 Applications、24h 过期清理）。
- **与本地根本冲突**：本地是原地更新（下载 zip → 校验 → staging → 脚本替换重启），**无** electron-updater/portableUpdates/DMG 流程。移植等于二选一：整体引入上游更新栈，或把"DMG 校验+交接"思路重写到 inPlaceUpdate 内。
- **发布管线差异**：本地 mac 改为本地 Mac 构建后上传（远程 macOS 构建暂缓），本地 releaseAssetName 期望 mac **zip**；上游期望 **DMG**。本地 mac 更新链路当前是否可用**未验证**。
- **数据兼容风险：中**（影响 release 管线，不改用户文档）。**工作量**：大（引入上游栈）/中（思路并入 inPlaceUpdate）。
- **优先级：低**。需先决定"是否改变安装体验"（文档 §6 原话）；本地原地更新是有意选择。b5841e6d 的标题栏/错误日志部分可剥离后单独评估（见 E-10、E-11）。

### 组 5｜测试与 CI（`4f1e0b46`、`0adefb62`）

- `4f1e0b46`（1 文件 +6/−3）：给 Playwright 加 `--reporter=list,github`（失败以 annotation 呈现）。本地 e2e.yml 结构不同（仅 windows-latest，无 release/ 分支 job），可移植的只有 reporter 概念。**工作量小，优先级中**（廉价、提升发布诊断能力，与 §5 排查取消注解诉求契合），非终端用户功能。
- `0adefb62`（2 文件 +2）：给 dual-sidebar/window-recovery-outline 测试加 `vi.mock('electron-log/renderer')` 隔离日志。dual-sidebar.spec.ts 本地不存在；window-recovery-outline.spec.ts 本地存在且无该 mock，是否产生噪音**需运行验证**。实质是侧栏代码配套，仅当移植侧栏时才相关。**工作量极小，优先级低（条件性）**。

### 总体推荐排序

| 序 | 项 | 工作量 | 优先级 | 理由 |
|---|---|---|---|---|
| 1 | `4f1e0b46` CI 失败注解（仅取 `--reporter=list,github`） | 小 | 中 | 最廉价改进，提升发布/E2E 诊断，与 §5 诉求一致 |
| 2 | `e35fc1bb` 只拆 PPTX 导出 | 中 | 中 | 自包含、数据风险低；需产品确认 + pptxgenjs 许可核查 + 绘图预览适配 |
| 3 | `493ad03e` + `fda51ca6` 合流（脚注动作、记忆展开、工具栏插表入口） | 中 | 中 | 价值明确；必须手工合流保留本地工具栏三约束；footnote 默认翻转单独决策 |
| 4 | `ae922871` 交互式 HTML 导出 | 中 | 中低 | 导出专用低风险；githubAlerts 默认翻转是独立产品决策 |
| 5 | `079f1053` 非广告部分（#53 标签恢复） | 小 | 低 | 先本地复现再定；可能已覆盖；广告剔除 |
| 6 | `b3c8dd85` 折叠目录 | 大/中 | 低 | 依赖 747f443c 底座（本地无）；先决策是否需要 live TOC |
| 7 | `11a87a82` 双侧栏 | 大 | 低 | 冲突最高；纯产品决策驱动 |
| 8 | 组 4 更新器 DMG | 大/中 | 低 | 与原地更新根本冲突；先决定是否改变安装体验 |
| 9 | 组 1 媒体与保存（紧凑格式） | 大 | 低（暂缓） | 风险/工作量最大，触碰刚修复的保存/恢复；如立项建议分阶段 |
| 10 | `0adefb62` | 极小 | 低 | 仅在移植侧栏测试后才需要 |

**E 项中建议优先处理的真实缺陷**：折叠代码块滚轮（E-3，已复现，影响默认开启的紧凑模式）与语言高亮大小写（E-4，已复现，改动小且局部）。两者都值得移植；阅读光标安全（E-5）建议先按复现方法实测确认表现再决定。

---

## 三、不确定点清单

1. **E-5 阅读光标安全**：防护缺失确定，但是否必然复现需 Windows 实测（复现方法见上）。
2. **E-10 macOS 窄窗口遮挡**：纯静态推理，需真实 macOS 验证（Windows 无法伪造 macOS 布局）。
3. **F-组1**：紧凑格式在外部编辑器的实际降级效果未验证；上游增量保存与本地 `b970b984` 指纹保存的交互未测试。
4. **F-组2**：`e35fc1bb` 中 pdfEditorTheme.css/exportStyle.css/inlineSyntax.css 逐 hunk 归属未逐一核对。
5. **F-组3 `079f1053`**：本地 largeFileViewport 是否已含 #53 修复需复现。
6. **F-组4**：本地 mac 更新资产链路（zip vs dmg、远程 mac 构建暂缓）现状未验证。
7. **F-组5 `0adefb62`**：本地 window-recovery-outline 测试是否有 electron-log/renderer 噪音未验证。

## 四、修复进展（2026-12-19）

以下为调查基准 `2464b84c` 之后的本地修复，前文保留修复前证据。

- E-3：折叠代码块按整块边界切换视口，避免下一轮回到上一切片。83 KB 样本连续 8 次滚轮后仍能看到后续标题；非紧凑模式以切片编号推进判断，不要求短时间滚完 2400 行。
- E-4：高亮查询统一小写并解析别名，保留原文大小写。编辑器复测 `C`/`c` 均为 10 个 token，`JavaScript`/`javascript` 均为 4 个。
- E-5：Windows 已复现。原光标所在段落滚出挂载范围后，输入 `QQQ` 再退格会把新切片首段改为 `QQLine10048`。已拦截失效光标上的编辑与位置持久化，回归测试验证重新点击后可以输入。
- E-6、E-11：长段落优先按附近换行对齐且保留目标位置；主进程记录已上报的渲染错误，即使不弹窗。两项均已补单测。
- E-10 尚需真实 macOS 验证；F 项仅为立项建议，本次未引入。

## 五、调查时的待决策清单（前两项已执行）

1. **E 项真实缺陷是否移植**：折叠代码块滚轮（E-3）与语言高亮（E-4）已复现，是否立项修复？（两者均不能 cherry-pick，需手工适配；E-4 改动小、E-3 涉及滚动逻辑重实现。）
2. **E-5 是否先实测**：是否要我按复现方法在 Windows 实测阅读光标安全问题的表现，再决定移植？
3. **F 项立项选择**：推荐排序前 3 项（CI 注解、PPTX 拆分、工具栏脚注+插表合流）是否立项？其中 PPTX 与交互式 HTML 需产品确认需求；githubAlerts/footnote 默认值翻转是独立产品决策。
4. **E-10 macOS 窄窗口**：是否在你下次用 Mac 构建时顺带验证（窗口缩到 ~400px 看文件名是否被遮挡）？

---

*调查全程只读，未修改产品代码、未推送、未打 tag。运行时验证脚本位于仓库外 `%TEMP%`（am-audit-e2-repro.cjs、am-audit-e2-lang.cjs），可保留复跑。本地 develop 与 origin 同步于 `2464b84c`。*