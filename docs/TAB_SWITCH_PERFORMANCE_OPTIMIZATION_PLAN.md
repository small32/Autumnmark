# 标签页切换性能极致优化方案（冷切换 + 热切换全链路）

> 本文档用于多轮对抗审查与方案收敛。各参与方请按回合在文末追加章节并明确署名，不覆盖既有回合记录。

---

## Round 1：全链路根因剖析与五层极致优化方案提案

- **作者 / 署名**：Antigravity (Gemini 4 Neon)
- **日期**：2026-11-27
- **代码基线**：`develop`（`2bf49989` 及当前工作区，Electron 45 / Vue 3 / `@muyajs/core`）
- **合流来源**：已在 §8 融合并预审 `docs/TAB_SWITCH_LATENCY_PLAN.md`（Grok）的全部非重复项
- **状态**：Round 1 合流定版，待对抗审查（Round 2）

---

### 1. 问题现象拆解与性能目标

用户反馈在最新安装版本中存在**两个层次鲜明、成因既有重叠又有本质差异**的卡顿体感：

1. **现象 A（冷首次切换明显延迟）**：“第一次通过标签页切换的时候感觉有明显的延迟”；
2. **现象 B（热切换改善但仍不干脆）**：“全部点过一遍之后会好一点儿，但是依然不够干脆”。

经全链路源码审计，上述体感完全符合当前渲染管线的真实开销结构：
- **首次点过一遍后变好**：得益于动态 chunk（Excalidraw / Prism 语法 / Mermaid 等渲染器）、`ImageResources._states` 图片与部分行内绘图缓存、`loadMathMap` 行内公式缓存、`syntheticHistoryByTab` 以及 V8 JIT / 字体光栅化完成预热；
- **即便全部点过一遍依然不够干脆**：因为当前采用**单 `Muya` 实例 + 每次切页全量销毁 DOM 并从原始 Markdown 字符串同步重建整篇文档**的架构，同时关键路径上还堆叠了 **11 项同步/次帧冗余开销**（二次全文 `micromark` 解析、代码块 2~3 次重复 Prism 高亮与逐块回流、未缓存的 Mermaid/围栏绘图/块级公式重算、阅读模式整篇双倍重绘、双次 `getTOC()` 与隐藏态 `<el-tree>` 全销毁重建、三次冲突的 `scrollTop` 写入与 1 帧 rAF 延迟、绘图标签切换销毁整个 `<editor>`、源码模式下后台 Muya 仍在同步重建等），以及标签栏 `@click` 释放触发 + `150ms` 背景过渡带来的交互拖沓感。

#### 极致优化性能 SLA 目标

| 场景 | 当前典型耗时（估算/量级） | 优化目标（P50 / P95） | 视觉与交互要求 |
| --- | --- | --- | --- |
| **热切换（已命中活树池，中/长文档）** | 40–220ms（多帧掉帧 + 1 帧滚动跳动） | **< 4ms / < 12ms**（严格 1 帧内完成） | 零闪白、零 `Loading...`、零滚动跳动、瞬时高亮 |
| **冷首次切换（已被空闲/悬停预热命中）** | 120–600ms+（含 chunk 加载、解析、绘图导出） | **< 8ms / < 16ms**（与热切换近乎无感差异） | 首屏立即可读，异步资源不引发布局塌陷 |
| **冷首次切换（未预热的超大文档 / 刚打开）** | 250–1000ms+ | **首屏可绘制 < 30ms**（较现状提速 3–5×） | 视口内优先渲染，视口外重块异步渐进补齐 |
| **Markdown ↔ `.excalidraw` 绘图标签切换** | 150–500ms（销毁并重建整个 Muya） | **< 4ms / < 10ms** | 不丢失撤销栈、折叠态、图片/公式缓存 |
| **源码模式标签切换** | 30–180ms（CM `viewportMargin: Infinity` + 后台 Muya 全量重建） | **< 4ms / < 10ms** | `CodeMirror.Doc` O(1) 切换，零后台 Muya 重建 |

---

### 2. 全链路源码级根因剖析

#### 2.1 当前一次标签点击的真实执行时序

```mermaid
sequenceDiagram
    participant User as 用户鼠标
    participant Tabs as tabs.vue
    participant Store as editor.ts (Pinia)
    participant Index as editorWithTabs/index.vue
    participant Editor as editor.vue + Muya
    participant TOC as sideBar/toc.vue
    participant Session as windowSession.ts

    User->>Tabs: mousedown → (等待~70-120ms) → mouseup/click
    Tabs->>Store: UPDATE_CURRENT_FILE(file)
    Store->>Editor: flushActiveEditor() + captureView() (触发 TextEncoder + SHA-256)
    Store->>Editor: applyReadOnly(next.readOnly) ⚠️ 在旧文档上重绘整棵树!
    Store->>Editor: bus.emit('file-changed')
    Editor->>Editor: captureBlockViews() (有折叠/展开时 getMarkdown() 全树序列化)
    Editor->>Editor: muya.setContent(newMarkdown)<br/>1) new Marked() + lexBlock + O(N^2) shift<br/>2) deepClone(state)<br/>3) 销毁旧 DOM + 全量新建所有块与 innerHTML<br/>4) 阅读模式下 _refreshReadingPresentation 再全量 update() 第 2 遍!
    Editor->>Store: UPDATE_TOC(muya.getTOC()) (第 1 次全标题行内解析)
    Editor->>Editor: setHistory(deepClone 整栈) + 首次/有折叠时再调 getMarkdown()
    Editor->>Editor: scrollToCords() → 同步读 scrollHeight (强制回流!) + rAF 延后 1 帧设 scrollTop
    Editor->>Store: search/index.vue refreshSearch (关闭态仍发事件 + deepClone)
    Note over Index,TOC: Vue 响应式 flush 阶段
    Index->>Index: watch(id, markdown) 同步跑 findDocumentImages() (整篇 micromark 二次解析!)
    Editor->>Editor: watch(currentFile) → scrollToCursor(0) (与 scrollToCords 竞争 + 强制回流!)
    TOC->>TOC: el-tree :key="currentFile?.id" 全销毁重建 + 逐标题 DOMPurify (隐藏态也跑!)
    Session->>Session: flush:'post' → nextTick → await SHA-256 → restoreDocumentView()<br/>再次 setSelection + 第 2 次 getTOC() + 第 3 次写 scrollTop!
    Note over Editor: 下一个 rAF 阶段
    Editor->>Editor: CodeBlock._renderLanguage() 无条件重跑第 2/3 次 Prism 高亮<br/>每个代码块独立 _scheduleCodeLayout() 读 Range 写 style (N 次回流)<br/>Mermaid 串行队列 + 围栏 Excalidraw exportToBlob + MathPreview 全重算
```

---

#### 2.2 为什么“第一次切换”存在明显延迟（7 大冷启动惩罚）

| 编号 | 冷切换根因 | 精确源码位置 | 延迟来源与表现 |
| --- | --- | --- | --- |
| **C1** | **绘图标签异步组件 + 首次挂载即初始化 Excalidraw** | `packages/desktop/src/renderer/src/components/editorWithTabs/index.vue` L33–44, L102, L134–136 | `DrawingCanvas` 为 `defineAsyncComponent` 且受 `v-if="openedDrawings.has(file.id)"` 控制；首次切到绘图标签需动态加载并执行 Excalidraw/React chunk 与画布挂载。访问过一次后因留在 `openedDrawings` 且改为 `v-show`，第二次切入显著变快。 |
| **C2** | **Prism 语法包按需动态 `import()` 串行链** | `packages/muya/src/utils/prism/loadLanguage.ts` L4–18, L88–101；`packages/muya/src/block/commonMark/codeBlock/index.ts` L75–79, L198–203 | 启动时仅预加载 `markup`/`css`/`clike`/`javascript`。首次切到含 `ts`/`python`/`rust`/`bash`/`yaml` 等代码块的标签时，需经 `getLoader()` 串行加载依赖链上的多个 `prism-*.js` chunk，加载完后再次整块重排高亮。 |
| **C3** | **图表引擎（Mermaid / Vega / Flowchart / Sequence）动态 `import()`** | `packages/muya/src/utils/diagram/index.ts` L1–37 | 首次切到包含 Mermaid 等图表的文档时才加载庞大的 `mermaid` 模块并首次初始化，之后缓存在 `rendererCache`。 |
| **C4** | **本地图片与绘图预览首次缓存未命中** | `packages/muya/src/inline/resources/images.ts` L25, L58–90；`packages/desktop/src/renderer/src/services/drawingPreviews.ts` L64–99；`drawingScene.ts` L28–31, L210–223 | 首次访问含本地图片或行内/外链 Excalidraw 绘图的标签时，`ImageResources._states` 未命中：图片需磁盘读取与解码；绘图需动态 `import('./drawingScene')` 并执行 `loadFromBlob` → `exportToBlob` → `toDataUrl` → `decodeImageElement`。访问过后行内图片/行内绘图（上限 24 个分离项，`images.ts` L5）才命中缓存。 |
| **C5** | **首次访问未命中 `syntheticHistoryByTab`，同步全量 `getMarkdown()`** | `packages/desktop/src/renderer/src/components/editorWithTabs/editor.vue` L1928–1932 | 任何标签第一次被切到时 `!syntheticHistoryByTab.has(id)` 为真，立即在主线程同步调用 `editor.value.getMarkdown()`（实例化 `StateToMarkdown` 并把整棵刚解析完的文档树重新序列化回 Markdown 字符串），仅为了初始化 `SyntheticHistory` 基线。 |
| **C6** | **会话恢复含 `muyaIndexCursor` 时触发“三连 `setContent`”陷阱** | `packages/desktop/src/renderer/src/components/editorWithTabs/editor.vue` L1915–1923；`packages/muya/src/muya.ts` L1158–1183；`windowSession.ts` L233–234 | 当某标签首次切换且携带 `muyaIndexCursor`（无 `cursor`，如上次在源码模式或恢复会话）时，先执行一次 `setContent(newMarkdown)`，紧接着 `setCursorByOffset()` 内部又连续执行 `setContent(sentinelMarkdown)` + `setContent(cleanMarkdown)`——**单次点击触发 3 遍完整的全文档解析与 DOM 重建！** |
| **C7** | **V8 冷路径编译 + Web 字体首次加载光栅化 + OS 页缓存冷读** | `packages/muya/src/assets/styles/fonts/`；`katex/dist/katex.min.css` | 首次遇到等宽字体、斜体/粗体、数学符号字体或 `micromark` 热循环时触发字体解码与 JIT 预热。 |

---

#### 2.3 为什么“全部点过一遍后依然不够干脆”（11 大热切换常态瓶颈）

| 编号 | 热切换根因 | 精确源码位置 | 逐项剖析 |
| --- | --- | --- | --- |
| **W1** | **核心架构瓶颈：单 `Muya` 无活树保留，每次热切换全量销毁并从 Markdown 字符串重建整篇 DOM** | `editorWithTabs/index.vue` L12–22；`editor.vue` L1911；`muya/src/editor/index.ts` L759–780；`state/index.ts` L62–80, L135–137；`lexBlock.ts` L28–104；`markdownToState.ts` L98, L141–176；`scrollPage/index.ts` L88–106 | 每次热切换都必须同步走完全套 $O(N)$ 甚至 $O(N^2)$ 管线：<br>1. `lexSourceBlocks()` 每次都 `new Marked(...)` 并重新注册 8–10 个扩展；<br>2. `MarkdownToState` 使用 `while ((token = tokens.shift()))` + `tokens.unshift(...)`（大量列表/引用时退化为 $O(N^2)$）；<br>3. `editor.setContent()` 调 `jsonState.getState()` 对整棵状态树执行 `deepClone`；<br>4. `ScrollPage.updateState()` 销毁上一标签全部 DOM，同步为新文档**每一块**创建类实例与 DOM，并在 `Content.createDomNode()`（`content.ts` L704–707）中对**每一块**执行 `InlineEngine.patch()` → `new Renderer()` → Snabbdom VNode → `vnodeToHTML` → `innerHTML`；<br>5. `replaceChildren(...blocks)` 引发整篇文档的 Chromium Style Recalc + Layout + Paint（无任何活 DOM 复用或视口隔离）。 |
| **W2** | **阅读模式双倍全量渲染 + 切页前重绘即将被丢弃的旧文档** | `store/editor.ts` L685；`muya.ts` L195–207, L220–242, L383–386 | 1. 切换前 `store/editor.ts` L685 先执行 `applyReadOnly(currentFile.readOnly)` → `muya.setReadOnly()`，在 `file-changed` 替换文档**之前**先对**旧文档**全树重绘一遍 + `compactBlocks.refresh()`，纯属白做功；<br>2. 进入只读标签后，`muya.setContent()` 刚建完新树并渲染过一遍所有块，L385 立即执行 `_refreshReadingPresentation()`，在 `isReadOnly === true` 时对**每一个 `Content` 块再调一次 `node.update({})`**，导致阅读模式每次切页承担**双倍全文档渲染开销**！ |
| **W3** | **代码块 2~3 倍重复 Prism 高亮 + 逐块 Layout Thrashing** | `codeBlock/index.ts` L47–79, L178–204；`codeBlockContent/index.ts` L195–209, L225–279 | 1. 构造 `CodeBlockContent` 时第 1 次同步跑 `prism.highlightElement`；<br>2. 下一帧 `rAF` 调 `_renderLanguage()`，由于 `_renderedGrammar` 初始为 `undefined`，即便语言已在 `loadedLanguages` 中，回调仍判定 `grammar !== undefined` 从而**第 2 次重跑 `update()` + `prism.highlightElement`**；<br>3. 开启行号时 L69–71 另排一个 `rAF` 调 `update()`（**第 3 次**）；<br>4. 每个代码块各自在 `_scheduleCodeLayout()` 中注册独立 `rAF`：调用 `measureLineTops()`（逐行创建 `Range` 调 `getBoundingClientRect()`）并随即写入 `wrapper.style.top` / `code.style.backgroundImage`，N 个代码块交叉读写触发 **N 次强制同步回流**！ |
| **W4** | **Mermaid / 围栏 Excalidraw / 块级数学公式完全无结果缓存** | `mermaid.ts` L5, L15–42；`diagramPreview.ts` L164–250；`mathPreview.ts` L64–88 | - `renderMermaid` 无 SVG 缓存，且全部 Mermaid 块共享单一串行 `renderQueue`，每次热切回含 Mermaid 的标签都重新走 `Loading...` → `mermaid.parse` → `mermaid.render`；<br>- 围栏 ` ```excalidraw ` 在 `DiagramPreview._showDrawing()` 中无预览缓存，每次热切都重跑 `parseDrawing` + `exportToBlob` + `decodeImageElement`；<br>- 块级公式 `MathPreview.update()` 每次同步调 `katex.renderToString()`，没有复用 `inlineMath` 的 `loadMathMap` 缓存。 |
| **W5** | **切页同步触发第二遍独立全文 Markdown 解析（`findDocumentImages`）** | `editorWithTabs/index.vue` L154–165；`pastedImageSources.ts` L152–222 | `watch([() => store.currentFile?.id, () => props.markdown])` 在 `id !== previous?.[0]` 时**主动跳过 160ms 防抖、同步调用 `findDocumentImages(markdown)`**。只要文档里出现任意 `![`、`<img` 或 `data:image/`，就会同步跑一遍完整的 `micromark` 解析（加 `parse5` HTML 片段解析）——只为了刷新右下角一个小徽标数字！ |
| **W6** | **双次 `getTOC()` 计算 + 隐藏状态下 `<el-tree :key="currentFile?.id">` 整树销毁重建** | `editor.vue` L1914；`documentViewState.ts` L105；`sideBar/toc.vue` L11–43, L112–115, L249–318；`sideBar/index.vue` L63–101 | 1. 一次切换调用两次 `muya.getTOC()`（第一次在 `handleFileChange`，第二次在 `windowSession._restoreActiveView` → `refreshToc()`），每次都遍历全部标题并运行 `parseInline`；<br>2. 侧边栏使用 `v-show`（`sideBar/index.vue` L3, L64），即使侧边栏关闭或当前在「文件树」面板，`toc.vue` 仍处于挂载态，且 `<el-tree :key="currentFile?.id">` 每次切换都**强行销毁并重建整棵 Element Plus 树组件**，逐个标题执行 `DOMPurify.sanitize()`，再在两个 `post` watcher 里遍历节点折叠态与 DOM 几何测量！ |
| **W7** | **冗余 `getMarkdown()` 序列化、历史栈全量 `deepClone` 与异步 `SHA-256`** | `editor.vue` L492–505, L1924–1938；`history/index.ts` L164–182；`documentViewState.ts` L68, L78；`util/fileSystem.ts` L32–54 | - 切出标签只要存在任意标题折叠或紧凑块展开，`captureBlockViews()` 就同步跑 `getMarkdown()`；切回该标签时 `savedViews` 为真，L1931 又再跑一遍 `getMarkdown()`；<br>- `editor.setHistory(savedEngineHistory)` 对整个 `undo`/`redo` 栈（最多 100 步，可含整篇文档 `rebuild` 操作）逐项 `deepClone`；<br>- `windowSession` 的 `_captureActiveView` / `_restoreActiveView` 每次切页都对切出和切入两篇完整 Markdown 做 `TextEncoder` + `crypto.subtle.digest('SHA-256')`。 |
| **W8** | **滚动恢复三条链路打架：强制回流 + 1 帧 rAF 延迟 + 三次写入竞争** | `editor.vue` L944–952, L1440–1470, L1950–1957；`windowSession.ts` L189–197, L400–433；`documentViewState.ts` L89–107 | 1. `handleFileChange` → `scrollToCords(scrollTop)` 在 `replaceChildren` 之后立刻读 `container.scrollHeight`（**强制同步回流**），却把 `container.scrollTop = y` 延迟到 `requestAnimationFrame`（白等 1 帧或首帧闪现错位）；<br>2. 与此同时，`watch(currentFile)`（L944–952）每次切换都无条件调用 `scrollToCursor(0)` → `nextTick` 读 `getCursorY()`（`range.getClientRects()` **二次强制回流**）并覆盖 `scrollTop`；<br>3. 随后 `windowSession._restoreActiveView()` 在 `nextTick + await SHA-256` 之后第 3 次调用 `engine.setSelection()` + `refreshToc()` + `container.scrollTop = ...`，在首帧之后制造肉眼可见的二次微跳与选区闪烁！ |
| **W9** | **切到绘图标签时彻底卸载 `<editor>`，切回 Markdown 退化为冷启动并清光缓存** | `editorWithTabs/index.vue` L12–22；`editor.vue` L488–511, L2051–2216, L2416–2476 | `<editor v-if="!currentDrawing">` 在切往任意 `.excalidraw` 标签时直接 `destroy()` 整个 `Muya` 实例、`SpellChecker`、`Printer`，同时销毁 `editor.vue` 模块作用域内的 `engineHistoryByTab` / `syntheticHistoryByTab` / `blockViewsByTab` 与引擎内的 `ImageResources` / `loadMathMap`！切回 Markdown 时不仅要重新 `new Muya()` + 注册 15 个 UI 插件，还会永久丢失所有标签的会话内撤销历史与图片/公式缓存！ |
| **W10** | **源码模式双倍开销 + 关闭态搜索条空转** | `editorWithTabs/index.vue` L12–32；`editor.vue` L1835；`sourceCode.vue` L758, L438–500；`search/index.vue` L226–233, L250 | 1. 源码模式下 `<editor>` 仍挂载（仅 CSS `z-index: -1`），且 `editor.vue` 的 `handleFileChange` 没有 `if (sourceCode.value) return` 守卫——每次在源码模式切标签，后台 Muya 都在偷偷把整篇 WYSIWYG DOM 重建一遍！<br>2. `sourceCode.vue` 配置了 `viewportMargin: Infinity`，每次 `setValue` 全量渲染整个文件所有行，且手动 `captureSourceHistory`/`restoreSourceHistory` 序列化历史；<br>3. `search/index.vue` 在 `showSearch === false` 时仍监听每次 `file-changed` 并触发 `bus.emit('search-visibility', false)` → `editorStore.SEARCH(deepClone(...))` + `searchFn(false)`。 |
| **W11** | **标签栏交互体感拖沓（`click` 释放触发 + 150ms 高亮缓动）** | `tabs.vue` L25, L115–130, L284 | `@click` 必须等鼠标按下并抬起后才触发（人类点击平均 `mousedown → mouseup` 耗时 `70–120ms`）；且 `li` 上 `transition: background-color 0.15s ease-in-out` 使激活态视觉反馈存在 150ms 拖尾，叠加渲染延迟后主观体感显著“发肉 / 不干脆”。 |

---

### 3. 核心架构选型与备选方案对比

在进入具体实现前，明确对比 4 种架构路线，拒绝治标不治本的微调，也拒绝引入失控复杂度的多实例方案：

| 方案 | 核心思路 | 热切换耗时（千行/55 表文档） | 内存与架构风险 | 结论 |
| --- | --- | --- | --- | --- |
| **方案 A：仅优化单树 `setContent`（不保留活树）** | 修掉 W2–W11 冗余开销，但每次切页仍销毁并重建整棵 `ScrollPage` DOM | 30–120ms（仍需创建数千 DOM + 全文档布局绘制） | 低内存，但本质仍是 $O(N)$，长文档永远达不到“干脆/瞬切” | **否决（仅作为冷路径底座，不足以单独达标）** |
| **方案 B：一标签一完整 `new Muya()` 实例** | 为每个打开的标签挂载独立 `<editor>` + `Muya`，通过 `v-show` 切换 | < 5ms | **严重缺陷**：每个 `Muya` 创建 15 个浮窗 UI 插件、独立 `EventCenter`/`Selection`（多个全局 `selectionchange` 竞争）、`ImageResources` 与 `loadMathMap` 无法跨标签共享、选项/主题/快捷键扇出同步脆弱、内存成倍膨胀，且违背现有单 `.editor-component` E2E 契约（如 `large-file-tabs.spec.ts` 断言 `.editor-component table` 数量仅为当前文档）。 | **否决** |
| **方案 C1（主推）：单 `Muya` 壳 + 可热插拔 `DocumentSession` LRU 活树池（Detached `ScrollPage`）** | 保持全局唯一 `Muya` 实例（共享 15 个 UI 插件、`Selection`、`ImageResources`、`loadMathMap`、`EventCenter` 与 `.editor-component` 容器），将**文档级状态**（`ScrollPage` DOM 子树、`JSONState`、`History`、折叠/内容标签/紧凑块状态、`TOC` 缓存、`scrollTop`、`selection`）封装为 `DocumentSession`，通过**有界 LRU 池**保留最近活跃标签的离屏 DOM 树，切页时 O(1) 引用互换 + 单次 `replaceChild` | **2–10ms**（零解析、零 `deepClone`、零建块、零 `innerHTML`、零 Prism/KaTeX/Mermaid/Excalidraw 重算） | **可控且优雅**：<br>1. 离屏树不在活文档中，不污染 `querySelectorAll`、`Ctrl+A`、无障碍树与 E2E 断言；<br>2. 双维度上限（如 `maxSessions = 8` 且 `maxTotalBlocks = 8000`）+ 关闭标签立即释放，杜绝内存泄漏；<br>3. 需妥善处理离屏期间的 `ResizeObserver` / `<video>` / 偏好变更失效（详见 §5）。 | **推荐主架构** |
| **方案 C2（备选增强议题）：同级 Offscreen `content-visibility: hidden` 宿主 + `moveBefore()` 或分块 `content-visibility: auto`** | 在 C1 基础上进一步消除极长文档（>2000 块）重挂 DOM 时的 Blink Style Recalc + Layout 耗时 | **1–4ms**（理论上连全文档 Layout 都跳过） | **存在待辩论的风险**：<br>- `content-visibility: auto` 会让未测量的视口外块使用估算高度 `contain-intrinsic-size`，可能破坏精确 `scrollTop` 恢复（`large-file-tabs.spec.ts` 严格断言 `scrollTop === 3000`）以及 `findActiveHeading` / 锚点跳转精度；<br>- 同级 `content-visibility: hidden` 容器配合 `moveBefore()` 在跨父节点移出隐藏上下文时，Blink 仍可能触发样式/布局校验，且若放在 `.editor-component` 外部会增加容器复杂度。 | **保留为 Round 2 重点讨论与压测验证项（不盲目默认开启）** |

---

### 4. 五层正交极致优化实施方案

本方案分为 5 个可独立验证、逐层叠加收益的正交层级：

#### Layer 1（Muya 引擎核心）：`DocumentSession` 可热插拔活树 LRU 池 — 让热切换降为 $O(1)$

1. **文档上下文与会话抽象（`packages/muya/src/editor/documentSession.ts`）**
   - 定义每个已渲染文档的独立状态单元 `IDocumentSession`：
     - `id: string`（tab id）
     - `context: IDocumentContext`（`{ id, pathname, dirname }`，彻底取代各处对全局 `window.DIRNAME` / `currentFile.value` 的隐式依赖，为后台预热铺路！）
     - `scrollPage: ScrollPage`（含完整的 `.mu-container` 活 DOM 子树，保留已渲染的 Prism/KaTeX/Mermaid/Excalidraw/图片节点）
     - `state: TState[]` & `revision: number`（直接托管 `JSONState` 底层数组引用，**切页零 `deepClone`**）
     - `history: IHistoryState`（直接托管 `History` 内部栈引用，**切页零 `deepClone`**）
     - `viewControllers`: 与该 `ScrollPage` 绑定的折叠状态（Heading folds）、`FoldBlocks` 状态、`ContentTabs` 激活页状态、`CompactBlocks` 展开态（切页天然保留，**彻底删除 `captureBlockViews()` 中的 `getMarkdown()` 全树序列化与恢复比对**！）
     - `tocCache: { revision: number; items: ITocItem[] } | null`
     - `scrollTop: number` & `selection: TSelectionState | null`
     - `sourceMarkdown: string`（加载或最后一次提交的规范 Markdown，用于校验外部改动）
     - `readOnly: boolean` & `optionsGeneration: number`（配置版本号）
     - `blockCount: number`（用于内存预算估算）
2. **新增 `Muya` 会话切换 API：`muya.activateDocument(descriptor)` / `muya.evictDocument(id)` / `muya.invalidateDocuments(reason)`**
   - **切出当前文档（Outgoing）**：
     - 同步 `this.flush()`（若无 pending 事务则为 O(1) 空操作）；
     - 隐藏浮窗 `this.ui.hideAllFloatTools()`，取消未完成选区/拖拽；
     - 暂停当前文档内正在播放的 `<video>`，将 `CompactBlocks` / `CodeBlockContent` 的 `ResizeObserver` 挂起（或统一由文档级控制器在 detach 时暂停、re-attach 时恢复，防止离屏节点持活回调）；
     - 记录 `scrollTop = domNode.scrollTop`、`selection = this.getSelectionState()`；
     - 将当前 `IDocumentSession` 移至 LRU 尾部。
   - **切入目标文档（Incoming）**：
     - **热命中条件**：池中存在 `session` 且 `session.sourceMarkdown === target.markdown` 且 `session.optionsGeneration === currentOptionsGen`：
       - 若仅 `session.readOnly !== target.readOnly`：直接就地增量更新该会话的阅读态（无需丢弃重解析！）；
       - 执行单次原子 DOM 替换：`this.domNode.replaceChild(next.scrollPage.domNode, prev.scrollPage.domNode)`；
       - O(1) 切换 `editor.scrollPage`、`jsonState` 内部状态指针、`history` 内部栈指针、`activeContentBlock = null`、`searchModule.reset()`；
       - 同步恢复 `this.domNode.scrollTop = targetScrollTop`（零 rAF 延迟！）；
       - 若选区有效，轻量恢复 `selection`（通过 `preventScroll: true` 防止覆盖 `scrollTop`）；
       - 直接复用 `session.tocCache`（若 `revision` 未变，0ms 返回！）。
     - **冷未命中**：走优化后的 Layer 2 冷构建路径，构造新 `IDocumentSession` 并入池。
   - **严格淘汰与失效策略（Memory & Correctness Guard）**：
     - **双预算 LRU**：默认 `MAX_RETAINED_SESSIONS = 8` 且 `MAX_RETAINED_BLOCKS = 8000`（超限时从最久未访问的非当前会话逐个 `dispose()`：断开所有 `ResizeObserver` / `MutationObserver` / 取消挂起 `rAF` / 释放 DOM 引用）；
     - **关闭标签即刻回收**：在 `editor.vue` 监听标签移除（已有 `pruneClosedTabState`）时同步调用 `muya.evictDocument(closedId)`；
     - **全局配置失效**：当 `setOptions(..., true)`（主题/Mermaid 主题/字体/行号/紧凑模式/语法开关）或 `locale()` 触发时，仅递增 `this._optionsGeneration++` 并立即重绘当前文档，**惰性失效后台池中其他会话**（切到时再按需重建，避免改一个主题瞬间把 8 个后台标签全部重绘卡死！）；
     - **外部文件变更 / 重载 / 源码交接**：`isReload` 或 `source-handoff` 时直接原地更新或淘汰对应 `id` 的旧会话。

---

#### Layer 2（Muya 解析与渲染内核）：冷路径 3–5× 提速 + 重型预览全缓存

即便遇到冷未命中（刚打开的文档或被 LRU 淘汰的超长文档），也要让冷构建本身足够快：

1. **Markdown 解析引擎去冗余（`lexBlock.ts` + `markdownToState.ts` + `editor/index.ts`）**
   - `packages/muya/src/utils/marked/lexBlock.ts` L28–85：按归一化后的 `ILexOption` 位掩码/键值缓存 `Marked` 实例与扩展集，避免每次 `setContent` 都 `new Marked()` 并重复挂载 10 个扩展；
   - `packages/muya/src/state/markdownToState.ts` L98, L141–176：将 `tokens.shift()` / `tokens.unshift(...)` 改写为显式递归或栈索引遍历（`Array.pop()` / 游标栈），彻底消除 $O(N^2)$ 数组搬移；
   - `packages/muya/src/editor/index.ts` L770：`ScrollPage.updateState(this.jsonState.rawState)` 直接只读消费 `rawState`，消除 `jsonState.getState()` 的整树 `deepClone`（冷加载单次节省 15–30% JS 耗时与 GC 压力）。
2. **彻底修复阅读模式双倍渲染与切前重绘旧文档**
   - `packages/desktop/src/renderer/src/store/editor.ts` L685：将 `applyReadOnly(currentFile.readOnly)` 合并进 `file-changed` 载荷，由 `muya.activateDocument({ ..., readOnly })` 在**切换后、新树构建前**更新 `this.options.readOnly`，**彻底消灭在即将丢弃的旧文档上跑 `setReadOnly()` 全树重绘**；
   - `packages/muya/src/muya.ts` L220–242, L383–386：`setContent()` 期间 `this.isReadOnly` 在建树前已就位，各 `Content` 块在 `createDomNode()` 中已按只读态完成渲染，`_refreshReadingPresentation(false)` **严禁再对每个块执行第二遍 `node.update({})`**（仅在 `modeChanged === true` 从编辑态切阅读态或反之时才按需重绘，且仅同步缺失的 `contenteditable` 属性与 `prepareReadingLinks`）。
3. **彻底修复代码块 2~3 倍 Prism 高亮与 N 次强制同步回流**
   - `packages/muya/src/block/commonMark/codeBlock/index.ts` L47–79, L178–204：
     - `CodeBlockContent` 构造时若语言已加载并完成了 Prism 高亮，直接把该已高亮语言同步记录到 `CodeBlock._renderedGrammar`；
     - 仅当 `!loadedLanguages.has(resolved)`（确实需要异步加载语法包）时才触发 `loadLanguage(language)`，**彻底消灭对已加载语言的第 2 次 rAF 全量重高亮**；
     - 合并行号初始化逻辑到单次附着后批处理，删除 L69–71 冗余的 `requestAnimationFrame(() => update())`（**消灭第 3 次重高亮**）；
   - `packages/muya/src/block/content/codeBlockContent/index.ts` L225–279：
     - 将逐块独立的 `_scheduleCodeLayout()` 升级为 **Muya 文档级单帧批处理调度器（`CodeLayoutScheduler`）**：在一帧内采用严格 **Read-All → Write-All** 两阶段批处理（先统一读全部脏代码块的 `measureLineTops` / `getBoundingClientRect`，再统一写 `wrapper.style.top` / `backgroundImage`），把 N 次布局抖动压成 **1 次**；
     - 对视口外的代码块通过 `IntersectionObserver`（`rootMargin: '400px 0px'`）延后行号坐标精确测量，切页首帧仅测量视口内可见代码块！
4. **三大重型预览全缓存 + 视口优先（Viewport-First）异步渲染**
   - **Mermaid / Vega / Flowchart / Sequence SVG LRU 缓存**（`packages/muya/src/utils/diagram/render.ts` & `mermaid.ts`）：
     - 以 `(type, theme, code)` 的快速哈希（如 FNV-1a/length+content key）缓存已渲染的净化后 SVG 字符串与尺寸/可访问性标签（上限如 64 条）；
     - 命中缓存时**同步直写 `target.innerHTML = cachedSvg`**（< 0.5ms，零 `Loading...` 闪烁，绕过串行 `renderQueue`！注：仅 Mermaid `bindFunctions` 需交互绑定时按需轻绑，且确保 SVG 内 id 唯一性避免同页多图 ID 冲突——可按块实例 ID 重写前缀或保留实例槽位）；
   - **围栏 Excalidraw 预览缓存**（`diagramPreview.ts` L164–213 + `drawingPreviews.ts`）：
     - 对 `renderEmbeddedDrawingPreview(source)` 增加内容哈希 LRU 缓存（上限如 32 条，与 `ImageResources` 协同共享），避免每次冷建或热切重新执行 `loadFromBlob` + `exportToBlob`；
   - **块级公式 `MathPreview` 缓存**（`mathPreview.ts` L64–88）：
     - 复用 `inlineEngine.renderer.loadMathMap`（或共享 `katexHtmlCache` LRU）缓存 `katex.renderToString(preview, { displayMode: true })` 结果；
   - **视口外重块懒启动**：冷加载超长文档时，处于视口下方（超出 `rootMargin: '800px 0px'`）的未命中缓存的 Mermaid / Excalidraw 预览块，先保留占位容器，通过 `IntersectionObserver` 或空闲队列按视口距离优先渲染，绝不让第 15 页的 Mermaid 阻塞第 1 页的渲染。
5. **彻底消灭 `setCursorByOffset` 的“三连 `setContent` 重建陷阱”**
   - `packages/muya/src/muya.ts` L1158–1183：将 `injectSentinels → resolveSentinelCursor` 改为**纯离屏状态计算**（仅调用 `jsonState.markdownToState(sentinelMarkdown)` 在内存 `TState[]` 树中定位哨兵路径和偏移，**绝不调用 `this.editor.setContent()` 销毁和重建 2 遍活 DOM**！）。单此一项即可将源码交接/恢复含 `muyaIndexCursor` 场景的耗时直接削减 **66%+**！

---

#### Layer 3（Desktop 关键路径零浪费 + 状态协同收口）

1. **绘图标签切换保留 `<editor>` 存活（`editorWithTabs/index.vue` L12–22）**
   - 将 `<editor v-if="!currentDrawing" ... />` 改为 **`<editor v-show="!currentDrawing" ... />`**；
   - 配套守卫：当 `currentDrawing === true` 时给 `.editor-wrapper` 加 `inert` 属性、隐藏所有 Muya 浮窗、屏蔽编辑器 bus 快捷键响应；
   - **立竿见影收益**：Markdown ↔ `.excalidraw` 切换降为毫秒级，且不再销毁 `Muya`、`SpellChecker`、`Printer`、`ImageResources`、`loadMathMap` 及全部标签的撤销历史与 LRU 活树池！
2. **源码模式零后台重建 + CodeMirror 5 原生 `Doc` 池**
   - `editor.vue` L1835：在 `handleFileChange` 入口增加 `if (sourceCode.value && !isSourceModeHandoff)` 短路——源码模式下仅标记 `renderedDocumentId = null`，**完全跳过隐藏 Muya 的 `setContent`、TOC、滚动恢复**（退出源码模式时 `sourceCode.vue` 原本就会触发 `reason: 'source-handoff'` 同步给 Muya）；
   - `sourceCode.vue` L438–500, L758：
     - 为每个打开标签维护一个 `CodeMirror.Doc` 实例（`cmDocsByTab: Map<string, CodeMirror.Doc>`，关闭标签时清理），切标签直接调用 **`editor.value.swapDoc(doc)`**（O(1) 切换，自带完整 Undo 栈、行树、语法高亮状态、选区与光标，彻底替代 `setValue` + `captureSourceHistory` + `restoreSourceHistory`！）；
     - 评估将 `viewportMargin: Infinity` 收窄（结合现有外层 `.source-code` 滚动条架构，若需维持整高滚动则至少配合 `swapDoc` 避免重复分词，若改由 CodeMirror 自身 scroller 承载滚动则可启用 `viewportMargin: 40` 实现真正虚拟滚动——纳入 Round 2 审查确认）。
3. **将 `findDocumentImages` 移出切页同步关键路径（`editorWithTabs/index.vue` L154–165）**
   - 增加按 `(tabId, markdownRef)` 索引的缓存 `imageCountsCache`；
   - 切页时若命中缓存直接 O(1) 回填徽标；未命中时**不再同步调用 `findDocumentImages(markdown)`**，改为 `requestIdleCallback` / `setTimeout(..., 120)` 异步计算（并在新切页时取消过期任务）。
4. **TOC 单一计算 + Outline 不可见时延迟渲染（`sideBar/toc.vue` + `editor.vue` + `documentViewState.ts`）**
   - 移除 `documentViewState.ts` L105 在每次 `restore()` 中的无条件 `refreshToc?.()`（仅当确实发生首次冷建且 TOC 未同步时才刷新，消除每次切页双次 `getTOC()`）；
   - `toc.vue` 中：当 `!showSideBar || rightColumn !== 'outline'`（即 `props.visible === false`）时，**不渲染 / 不重建 `<el-tree>`，也不执行 `DOMPurify.sanitize()` 和几何测量**；待用户实际切到 Outline 面板时再按当前文档一次性同步渲染；
   - 当 Outline 面板可见时，保留节点折叠态的同时，评估缓存已净化的 `labelHtml`（按原始 `contentHtml` 缓存，避免每次切回同文档重复跑 DOMPurify）。
5. **消除滚动与视图恢复三方打架 + 缓存文档摘要哈希**
   - **修复 `editor.vue` L944–952 冲突**：移除 `watch(currentFile)` 中无条件的 `scrollToCursor(0)`（该调用每次切页都与 `handleFileChange` 的 `scrollToCords(scrollTop)` 竞争，既破坏保存的 `scrollTop` 又触发 `getCursorY()` 强制回流）；
   - **消除 `scrollToCords` 的 1 帧 rAF 延迟与强制回流**（`editor.vue` L1451–1470）：
     - 在 `handleFileChange` 同步完成 DOM 替换后，**直接同步写入 `container.scrollTop = y`**；
     - 仅当写入后读回 `container.scrollTop < y`（说明存在尚未解码的异步图片导致高度暂不足）时，才启用临时 `paddingBottom` + `ResizeObserver` 兜底（正常热命中或纯文本/已缓存图片文档连 `paddingBottom` 都不触发，**零多余回流、零 1 帧延迟**！）；
   - **消除重复 SHA-256 与重复选区恢复**（`windowSession.ts` + `documentViewState.ts`）：
     - 按 `(id, markdown)` 缓存 `viewHash`（`Map<string, { markdown: string; sha256: string }>`），文档内容未变时 O(1) 命中，免去每次切页的 `TextEncoder` + `crypto.subtle.digest`；
     - 区分「会话启动首次恢复（Cold Session Restore）」与「会话内热切标签（In-Session Tab Switch）」：会话内热切由 Muya `DocumentSession` 直接同步还原 `scrollTop` + `selection` + `folds`，`WindowSession._restoreActiveView()` 在会话内热切命中时无需再次覆盖选区、TOC 与 `scrollTop`！
   - **关闭态搜索条短路**（`search/index.vue` L226–233）：当 `!showSearch.value && !searchValue.value` 时，`refreshSearch` 直接 `return`（仅在需要清理上一标签高亮且本次非空时才通知引擎）。
   - **切页后置非视觉副作用**：`UPDATE_LINE_ENDING_MENU()`、`pushSelectionMenuState` 的菜单 IPC（`mt::editor-selection-changed` / `mt::update-format-menu`）、`scheduleWindowCheckpoint()` 合并到首帧提交之后（微任务/次帧防抖）发送，不挤占切页首帧主线程预算。

---

#### Layer 4（冷首次切换终极武器）：空闲分级预热 + 悬停意图预测

针对“第一次点每个标签页感觉有明显延迟”的核心痛点，在**零打扰、可中断、有内存红线**的前提下，把冷切换前置消灭在用户点击之前：

1. **Stage 0（首屏稳定后 300ms 静态扫描 + 资源 chunk 预加载）**
   - 通过 `requestIdleCallback` 扫描当前窗口所有未访问标签的 `markdown` 文本（轻量正则扫描，单篇 < 0.3ms，不建 DOM）：
     - 收集出现过的代码围栏语言集合 → 低优先级逐个调用 `loadLanguage(lang)` 预加载 Prism 语法 chunk；
     - 若存在 `mermaid` / `vega-lite` / `flowchart` / `sequence` → 预加载对应 renderer chunk；
     - 若窗口中存在 `.excalidraw` 标签或文档含内嵌/外链绘图 → 预加载 `drawingScene` / `drawingCanvas` chunk（若用户根本没开任何绘图，则 **0 字节、0ms 额外开销**）。
2. **Stage 1（空闲时间片后台构建相邻标签 `DocumentSession`）**
   - 优先级队列：`activeIndex + 1`、`activeIndex - 1`、其余未访问标签（受 `MAX_PREWARM_SESSIONS` 如 4~6 个与 `MAX_RETAINED_BLOCKS` 预算限制）；
   - 每个标签的预热拆分为可抢占的微步骤（Step 1: `MarkdownToState` 预解析 + `TOC` + `imageCounts`；Step 2: 离屏构建 `ScrollPage` DOM 并触发关键图片/绘图缓存预热）；
   - **严格中断守卫**：监听用户 `pointerdown` / `keydown` / `wheel` / `input`（已有 `windowSession` 的 `_interactionEpoch`），一旦用户正在输入或滚动，立即让出主线程，绝不与当前编辑争抢帧预算；
   - **严格上下文隔离**：后台构建离屏 `ScrollPage` 时必须显式传入目标标签的 `IDocumentContext { id, pathname, dirname }`，确保相对路径图片、外链 `.excalidraw`、视频附件都按**目标标签目录**而非当前激活标签的 `window.DIRNAME` 解析！
3. **Stage 2（`pointerenter` 悬停意图投机预热）**
   - 在 `tabs.vue` 中为未激活标签监听 `pointerenter`（防抖 `50ms`，过滤快速扫过）：
   - 人类鼠标从移入目标标签到按下点击平均存在 **80–250ms 的自然前置窗口**；
   - 若目标标签尚未进入 `DocumentSession` 活树池，立即将其提升至预热队列首位，在空闲/微切片中优先完成 `MarkdownToState` 与离屏 `ScrollPage` 构建（若 50ms 后用户鼠标移出则仅保留已完成的无害 `TState[]` 缓存、取消后续 DOM 构建）。

---

#### Layer 5（输入响应与交互体感打磨）

1. **评估主按键 `mousedown` / `pointerdown` 激活标签页（`tabs.vue` L25, L115–148）**
   - 将标签切换从 `@click`（`mouseup` 后触发）提前到主按键 `pointerdown`（`event.button === 0`，排除 `.close-icon` 等子按钮）：
   - 收益：直接抹除人类点击按键按下到抬起之间 **70–120ms** 的感知延迟，与 Chrome / Edge / VS Code 原生标签栏手感一致；
   - **必须严格保全的两项既有交互契约**：
     1. **拖拽重排（`useTabReorder.ts` / `dragula`，5px 阈值）**：按下并拖动非激活标签时将其先激活，与主流浏览器/IDE 行为一致，且需确认激活切换带来的同步 DOM 更新不会干扰 `dragula` 的 `grab()` 初始坐标采样（可通过在 `pointerdown` 捕获阶段或 `requestAnimationFrame` 前后验证，若与 `dragula` 存在抢焦点冲突则需显式处理）；
     2. **双击关闭标签页（`tabs.vue` L116–148，`TAB_INTERACTION_IMPROVEMENTS_PLAN.md`）**：必须完整保留 `lastPrimaryClickTabId`、`tabReorder.isDblClickSuppressed()` 以及 `CLICK_SCROLL_DELAY_MS = 500` 溢出延迟滚动逻辑，确保首次按下激活标签、第二次快速双击关闭同一标签的语义丝毫不破！
2. **去除标签激活态的 `150ms` 缓动拖尾（`tabs.vue` L284, L347–350）**
   - 将 `& > li.active` 设为 `transition: none`（仅保留非激活态 `:hover` 的轻微过渡），让标签高亮与内容切换在**同一物理帧瞬间对齐**，体感立竿见影地“干脆”。

---

### 5. 风险清单、边界条件与不变量保护

为避免“优化带来新 Bug”，以下 7 条不变量必须在方案定稿与实现中强制守卫：

1. **内存安全与泄漏防线**：
   - 离屏 `DocumentSession` 持有的 DOM、图片引用、`ResizeObserver`、`MutationObserver`、挂起 `rAF` 必须在 `evict()` / `dispose()` 时彻底断开；
   - 需对超大单文档（如 > 5000 块或含数十 MB 内嵌媒体的文档）设置单文档体积阈值：超过阈值则只保留轻量 `TState[]` 缓存而不常驻离屏 DOM，防止多开大文档导致渲染进程 OOM。
2. **相对路径与多文档隔离（极其关键）**：
   - 当前 `packages/muya/src/utils/image.ts` L61–62 读取全局 `window.DIRNAME`，`editor.vue` L2139/L2145/L2170–2172 闭包读取 `currentFile.value`；
   - 在引入后台预热与多 `DocumentSession` 之前，**必须先重构为显式传递 `IDocumentContext { id, pathname, dirname }`**，否则跨目录标签预热必出图片/外链绘图路径错乱！
3. **动态媒体与副作用隔离**：
   - 离屏 `<video>` 切出时必须 `pause()`，防止后台标签继续出声或消耗解码器；
   - 离屏 `ScrollPage` 中的异步回调（图片加载完成、Mermaid 渲染完成、Prism 语言加载完成）在写回 DOM 时不能假设该 `ScrollPage` 仍是当前激活文档，更不能误触当前激活文档的 `scrollTop`、`selection` 或 `CompactBlocks` 测量。
4. **配置 / 主题 / 语言 / 外部磁盘变更一致性**：
   - 任一影响解析或渲染的偏好变更（`theme`、`mermaidTheme`、`fontSize`、`lineHeight`、`codeBlockLineNumbers`、`compactMode`、`texMath*`、`locale` 等）必须递增 `optionsGeneration`，使池中未激活会话惰性失效；
   - 外部文件自动重载（`isReload: true`）、文档重命名/移动（`RENAME_IF_NEEDED` 改变 `pathname`/`dirname` 时需失效相对图片缓存）、`mt::invalidate-image-cache` 必须同步失效对应会话。
5. **只读 / 阅读模式切换语义**：
   - 池中会话必须正确跟踪 `readOnly` 状态；从阅读态切编辑态或反之时确保 `contenteditable`、链接点击行为、代码块缩进、浮窗工具可用性与现有 `reading-mode.spec.ts` 100% 一致。
6. **热池切换时的 `SyntheticHistory` 与脏状态一致性**：
   - `editor.vue` 中的 `SyntheticHistory` 用于驱动 `file.isSaved` 脏点判定。热池保留 `History` 实例引用后，仍需保证 Undo 回初始状态时正确标净（`isSaved === true`），且与 `tab-switch-cursor.spec.ts`、`parity-source-undo-saved.spec.ts` 完全兼容。
7. **既有 E2E 契约全量兼容**：
   - 必须保证以下既有 E2E 套件 100% 通过：
     - `large-file-tabs.spec.ts`（55 张表精确恢复 `scrollTop`、`.editor-component table` 计数为 55）
     - `tab-switch-cursor.spec.ts`（切页恢复光标与独立 Undo 栈）
     - `heading-fold-tab-state-6054.spec.ts`（切页保留标题折叠态）
     - `toc-tab-state-4914.spec.ts`（切页保留大纲折叠态）
     - `issue-4895-tab-click.spec.ts` & `tabs.spec.ts`（点击/微移拖拽/双击关闭）
     - `excalidraw.spec.ts`（绘图标签 ↔ Markdown 标签切换、预览刷新、自动保存）
     - `reading-mode.spec.ts` & `source-mode-flush.spec.ts` & `find-session-5960.spec.ts`

---

### 6. 量化验证基准与分阶段落地路线

#### 6.1 性能埋点与自动化基准套件
在开发/基准开关下记录 4 个关键时间戳：
- `T0`：标签 `pointerdown`（及 `click`）时间戳；
- `T1`：`UPDATE_CURRENT_FILE` 同步返回耗时（主线程阻塞时间）；
- `T2`：首帧 `requestAnimationFrame`（进入浏览器 Layout/Paint 前）；
- `T3`：次帧 `requestAnimationFrame`（真正呈现在屏幕上的 **Click-to-Next-Paint / INP** 延迟）。

覆盖 5 组典型基准夹具：
1. **Bench-1（常规混合 10 标签）**：10 篇 200–600 行笔记（含中文、图片、列表、表格），测首轮冷切全扫 + 第二轮热切往返；
2. **Bench-2（超长表格文档）**：复用 `large-file-tabs.spec.ts` 55 表格文档 ↔ 千段文档往返；
3. **Bench-3（重代码块技术文档）**：30 个多语言代码块（TS/Python/Rust/Bash/SQL）开启行号；
4. **Bench-4（重图表与绘图文档）**：含 8 个 Mermaid 图 + 10 个块级 KaTeX + 3 个内嵌/外链 Excalidraw；
5. **Bench-5（跨模式混合）**：Markdown ↔ `.excalidraw` 绘图标签、编辑态 ↔ 阅读态、源码模式多标签往返。

#### 6.2 分阶段实施计划
- **Phase 1（零风险高回报止血 — 清理 W2/W3/W5/W6/W8/W9/W10/W11）**：
  - 修复阅读模式双倍渲染与 `applyReadOnly` 时序、代码块 2~3 倍 Prism 重高亮与批处理布局、`findDocumentImages` 异步缓存、TOC 去重与不可见延迟渲染、滚动恢复去冲突与同步写入、`<editor v-show="!currentDrawing">`、源码模式跳过后台 Muya + `CodeMirror.Doc` 池、搜索条关闭短路、`setCursorByOffset` 离屏计算、标签激活态去缓动。
- **Phase 2（核心架构跃迁 — Layer 1 活树 LRU 池 + Layer 2 重型预览缓存与解析提速）**：
  - 重构 `IDocumentContext` 去 `window.DIRNAME` 耦合；落地 `Muya` `DocumentSession` LRU 池；落地 Mermaid / 围栏 Excalidraw / 块级公式缓存与 `Marked`/状态构建优化。
- **Phase 3（冷首次切换终极收官 — Layer 4 空闲分级预热 + 悬停投机预热 + `pointerdown` 切换验证）**：
  - 落地 Stage 0/1/2 可中断预热调度器、视口优先懒渲染、`pointerdown` 切换兼容性实测与调优，跑通全量 E2E + 5 组性能基准回归对比。

---

### 7. 诚邀 Round 2 对抗审查的关键争议议题

请评审伙伴针对以下 6 个核心技术权衡点进行最严苛的挑刺与证伪：

1. **活树池形态之争（C1 Detached `ScrollPage` vs C2 In-DOM `content-visibility: hidden` + `moveBefore` vs 局部 `content-visibility: auto`）**：
   - 对于 55 表格 / 2000 段落级别的超长文档，Detached `ScrollPage` 在 `replaceChild` 重新挂回 `.editor-component` 时仍会产生一次 Blink Style Recalc + Layout（可能仍有 15–40ms）。是否值得引入同级 `content-visibility: hidden` 保活布局树，或对离屏大块使用 `content-visibility: auto`？还是 C1 的简洁性与零 E2E 副作用更胜一筹？
2. **后台预热（Layer 4 Stage 1/2）的边界与代价**：
   - 在启动后空闲预建 Detached `ScrollPage` 会增加冷启动后 1–3 秒内的内存与后台 CPU（尤其当用户只打开了 20 个标签却只看当前 1 个时）。预算阈值应定多保守（例如只预热 `active ± 1` + 悬停触发，还是预热前 K 个标签）？是否应该区分「只预热 JS/资源 chunk + `TState[]`」与「预构建 DOM」？
3. **`tabs.vue` 改为 `pointerdown` 激活标签 vs 保持 `click` 激活**：
   - `pointerdown` 可立省 70–120ms 体感延迟，但会与 `dragula` 拖拽排序（`DRAG_THRESHOLD_PX = 5`）、双击关闭（`handleTabDblClick`）、以及用户习惯（按下拖出标签取消点击）产生语义变化。是否值得为了极致干脆切换为 `pointerdown`，还是有更稳妥的触发时机？
4. **`sourceCode.vue` 中 `viewportMargin: Infinity` 的取舍**：
   - 仅用 `CodeMirror.Doc` 池 `swapDoc()` 而不改动 `viewportMargin: Infinity` 时，大文件（5000 行）源码模式切页的 DOM 切换/布局成本依然偏高；但改动 `viewportMargin` 会改变现有 `.source-code` 滚动容器（`documentViewState.ts` L11–12、`sourceCode.vue` L734–736）。此项应一步到位改造滚动宿主，还是先做 `swapDoc()`？
5. **Mermaid SVG 缓存的正确性边界**：
   - Mermaid 渲染的 SVG 内含局部 `<style>`、`<defs>` 与 `#mu-mermaid-N` ID 以及 `bindFunctions` 事件绑定。直接缓存 `svg` 字符串在同文档出现两个相同源码的 Mermaid 块或主题/字号变更时，如何 100% 避免 ID 冲突与样式错乱？
6. **`<editor v-show="!currentDrawing">` 下的焦点、快捷键与 `ResizeObserver` 副作用**：
   - 从 `v-if` 改为 `v-show` 后，`editor.vue` 的 `bus.on(...)` 全局监听（`undo`/`redo`/`selectAll`/`export`/`searchValue` 等）在用户编辑 `.excalidraw` 标签时依然活跃！必须逐一审计并补齐 `if (currentDrawing.value) return` 防穿透守卫，请审查是否存在遗漏入口。

---

### 8. 合并补遗与对抗性预审：融合伙伴方案（`docs/TAB_SWITCH_LATENCY_PLAN.md`，署名：Grok）的非重复项

> 本节仍属于 **Round 1 合流基线**。对 `docs/TAB_SWITCH_LATENCY_PLAN.md` 中与上文 §2–§6 重复的诊断（如单 `Muya` `setContent` 重建、`history` 深拷贝、`findDocumentImages` 同步扫全文、关闭态搜索条空转、源码模式后台 Muya 重建、`<editor v-if="!currentDrawing">` 销毁、`_restoreActiveView` 二次恢复、`optionsGeneration` 惰性失效、空闲预热与 `_interactionEpoch` 中断等）**不再复述**；以下仅抽取其**全部非重复发现与差异化架构主张**，逐项对照源码进行对抗性审查，形成统一后的 Round 1 合并结论，供后续回合集中交锋。

#### 8.1 非重复有效发现与工程护栏（对抗核查后：**采纳并合入基线**）

| 编号 | 来源要点（Grok 方案） | 源码核实与对抗审查结论 | 合入本方案的位置与落地口径 |
| --- | --- | --- | --- |
| **M1** | **底部 `<document-image-status :key="store.currentFile.id">` 强制销毁重挂**（Grok §2、§7 阶段 1） | **核实属实，纯增益**。`packages/desktop/src/renderer/src/components/editorWithTabs/index.vue` L60–67 确实以 `:key="store.currentFile.id"` 强行在每次切标签时销毁并重建 `DocumentImageStatus` 及内部的 `el-popover` 和图标节点。 | **采纳（合入 Phase 1 / Layer 3）**：移除 `:key`，在 `documentImageStatus.vue` 内监听 `currentFile.id`（或通过 prop 变化）重置 `open = false`，改为纯响应式数据更新。 |
| **M2** | **`tab.blocks` 死载荷审计 & 明确排除低收益/失控路线**（Grok §2、§6） | **核实属实**。`store/editor.ts` L675/L705 随 `file-changed` 发出 `blocks` 但 `editor.vue` 未消费；仅把 `blocks` 喂回 `setContent` 只省 `markdownToState`，仍保留整树 DOM `replaceChildren` 与布局重排。同时明确排除 `BrowserWindow`/`webview` 每标签单进程，以及无实测数据前过早引入虚拟列表。 | **采纳（合入 §3 排除清单与 Phase 0 门控）**：把「仅复用 `tab.blocks`」与「无数据前虚拟化块树」明确写入不采用清单；阶段 4 门控：仅当 Phase 2/3 后参考夹具实测仍 > 8ms，再先查强制回流泄漏，最后才评估布局级增强。 |
| **M3** | **字符总数上限（`150 万字符`）作为内存刹车维度**（Grok §5.2、§8） | **高度认可，补足盲区**。我方原方案仅按 `maxSessions = 8` 与 `maxTotalBlocks = 8000` 控预算；若单篇文档仅 3 个段落却内嵌多段超长代码块或大段文本，`blockCount` 极小但内存/布局开销巨大。 | **采纳（合入 Layer 1 预算模型）**：将 `DocumentSession` 活树池升级为**三维预算刹车**：`maxSessions = 8` ∧ `maxTotalBlocks = 8000` ∧ `maxTotalChars = 1_500_000`（阈值由 Phase 0 夹具实测校准）。 |
| **M4** | **后台非当前标签外部磁盘变化策略：直接作废而非当帧 `replaceContent`**（Grok §5.4） | **设计清晰且安全**。当前激活标签外部磁盘更新仍保持现有可撤销 `isReload` + `replaceContent`；非当前后台标签磁盘变化时，不在用户正在打字的帧里跑 `replaceContent`，而是直接将对应缓存会话标 `stale` 并淘汰，下次激活或空闲预热时用最新 `tab.markdown` 重建。 | **采纳（合入 Layer 1 失效矩阵与 §5.4）**。 |
| **M5** | **失败降级回退单实例 `setContent` + 无正文 PII 诊断日志 + 开发期环境变量开关**（Grok §5.7） | **极佳的线上稳定性护栏**。任何单个标签在活树池切换中抛错或检测到 `id` 失配时，仅对该标签回退单实例 `setContent`、不连坐拆毁其它标签会话，仅输出 `{ tabId, reason }` 诊断日志（绝不打印文档正文）；不暴露用户偏好开关，仅留开发期环境变量便于 A/B 压测对比。 | **采纳（合入 Layer 1 容错契约）**。 |
| **M6** | **`windowSession.ts` checkpoint 监听全量 `JSON.stringify` 审计风险**（Grok §8） | **核实属实**。`packages/desktop/src/renderer/src/services/windowSession.ts` L177–186 监听所有标签的 `[file.id, file.markdown, JSON.stringify(getOptionsFromState(file)), file.readOnly]`。热切换不得因多余写回 `tab.markdown` 或克隆选项而误触发该 watcher。 | **采纳（合入 §5 不变量与 Phase 1 审计项）**。 |
| **M7** | **严格的 Phase 0「先测后改、不把估算当实测」纪律与夹具分层**（Grok §2、§3、§7） | **完全认同并自纠**。我方 §1 表格中列出的当前耗时为代码链路推估量级而非真机采样值；Grok 提出先以「Phase 0 零行为改动埋点」固定 8 标签常规笔记参考夹具，并将重图表压力文档单独记账，避免用极端压力文档误导常规文档预算。 | **采纳（合入 §6 作为强制前置阶段 Phase 0）**：实施顺序修正为 **Phase 0（纯埋点与 3 轮基准采样）→ Phase 1 → Phase 2 → Phase 3 → Phase 4（仅在实测超标时触发）**；且在工作区存在其他未提交脏文件时严守最小改动面，不顺手格式化或触碰无关文件。 |

---

#### 8.2 核心分歧点的对抗性审查（逐条亮剑与源码证伪）

以下 4 项为本方案与 Grok 方案（`TAB_SWITCH_LATENCY_PLAN.md`）的**实质性路线冲突**，经逐行核查仓库源码与 E2E 套件后给出明确对抗审查结论：

##### 对抗议题 A（最核心分歧）：**多个完整 `<editor>` / `new Muya()` 实例三档停放（Grok §5.1–5.2） vs 单 `Muya` 壳 + `DocumentSession` 活树 LRU 池（本方案 Layer 1）**

- **Grok 主张**：用 `v-for` 挂载多个 `<editor>`（每个标签一个独立 `Muya` 实例），通过三档隐藏（已布局：`position: absolute; inset: 0; visibility: hidden; pointer-events: none; inert` / 保留 DOM：`content-visibility: hidden; inert` / 冷：未挂载）实现“改类名即显示、零重排、原生保留 `scrollTop`”。
- **源码级对抗证伪（多 `<editor>` 停放存在 5 项硬伤）**：
  1. **直接击穿 66 个既有 E2E 测试（200+ 处选择器断言）**：实测检索 `packages/desktop/test/e2e/`，共有 **66 个测试文件** 直接使用 `.editor-component`（例如 `large-file-tabs.spec.ts` L30 `page.locator('.editor-component.mu-editor')`、L40 `page.locator('.editor-component table')`；`tab-switch-cursor.spec.ts` L18 `document.querySelector('.editor-component')`、L62 `document.querySelectorAll('.editor-component span.mu-paragraph-content')`）。一旦在 DOM 中同时保留多达 8 个 `visibility: hidden` 的 `<editor>`，Playwright Strict Mode 将大面积直接报错 `resolved to N elements`，而 `document.querySelector('.editor-component')` 会永远命中最先挂载的隐藏标签而非当前激活标签！
  2. **`BaseFloat` 全局 DOM 与监听爆炸（`packages/muya/src/ui/baseFloat/index.ts` L50–77, L112）**：每个 `new Muya()` 会实例化 15 个 UI 浮窗插件，**每一个插件都在 `document.body` 下插入一个 `.mu-float-wrapper` DOM、新建一个 `ResizeObserver`、并在全局 `document` 上注册 `click` 监听**。8 个停放 `Muya` = `120` 个常驻 `document.body` 的浮窗容器 + `120` 个 `ResizeObserver` + `120` 个全局 `document click` 监听；叠加 `selection/index.ts` L66 与 `editor.vue` L2202 的全局 `document.addEventListener('selectionchange')` 和 L2235 的 `window.addEventListener('focus', handleWindowDrawingFocus)`，不仅带来显著全局事件扇出开销，还极易引发跨实例选区串扰。
  3. **模块级单例注册与静态插件闭包互相覆盖（`editor.vue` L2052–2085, L2203, L2216, L2223–2226）**：
     - `registerDocumentView(...)`（`documentMode.ts` L1 为单变量 `let documentView`）与 `registerRenderedViewState(...)`（`documentViewState.ts` L130 为单变量 `let rendered`）均为**全局唯一槽位**，多实例挂载会后盖前；
     - `editor.vue` L2056–2085 每次 `onMounted` 调用静态 `Muya.use(ImageEditTool, { imageAction: muyaImageAction, ... })` 会**覆写静态插件表**，导致所有实例共享最后挂载实例的闭包；
     - `new Printer()`、`new SpellChecker()` 以及 `bus.emit('cmd::register-command', switchLanguageCommand)` 也会被重复构造/注册 N 次。
  4. **跨标签图片与公式缓存彻底割裂**：`ImageResources`（图片与行内绘图解码缓存）与 `loadMathMap`（KaTeX 渲染缓存）挂在 `Muya.editor.inlineEngine` 上（`inline/index.ts` L78–90）。多 `Muya` 实例会让多篇笔记引用同一张图片或同公式时各自重复解码与占用多份位图内存。
  5. **隐藏 `visibility: hidden` 文档仍在主布局树中**：Grok §5.2 自身也承认“全部叠在文档流里做布局，会把按键时的样式计算放大到每一篇隐藏文档上”，所以不得不设 8 篇上限；而在单 `Muya` 壳下，非激活树脱离活文档，按键输入期间零隐藏节点干扰样式计算。
- **诚实吸收 Grok 洞见后的对抗结论**：
  - **否决**「在桌面层 `v-for` 挂载多个 `<editor>` + 多个 `new Muya()`」；
  - **坚持**「单 `Muya` 壳 + 可热插拔 `DocumentSession` LRU 池（共享唯一 UI 浮窗插件、唯一 `.editor-component`、唯一 `Selection`/`ImageResources`/`loadMathMap`/`Printer`/`SpellChecker`）」；
  - **吸收 Grok 的三档思想与诚实正视其挑刺**：Grok 对 Detached DOM「重挂后仍要付一次 Blink Layout」的担忧是真实的！因此约定在 **Phase 0 + Phase 2 实测**中重点测量 Bench-1（普通 8 标签）与 Bench-2（55 表格大文档）经 `replaceChild` 后的实际 `T0→T3`：
    - 若普通文档热命中已稳定 `< 8ms`，则 C1（Detached `ScrollPage`）以零 E2E 破坏、最低复杂度胜出；
    - 若大文档在 `replaceChild` 后的 Blink Layout 仍导致实测 `> 8ms`，我们在**单 `Muya` 壳架构内部**于 Phase 4 评估「单 `Muya` 内嵌轻量只读停放槽（非 `.editor-component` 类名、加 `inert` 与 `contain: strict`、`content-visibility: hidden` / `visibility: hidden` 择优实测）」，从而既拿到“免重排”红利，又绝不复制 `Muya` 实例与 15 个浮窗插件、绝不破坏 66 个 E2E！

##### 对抗议题 B：**“不改 Muya 内核、只靠桌面停放（Grok §10）” vs “必须同步治理 Muya 内核缺陷与冷路径（本方案 Layer 2）”**

- **Grok 主张**（§10 末段）：“不改 Muya 的 `setContent` 语义。停放是桌面壳层的生命周期。冷启动仍调用现有 `setContent`。”
- **源码级对抗证伪（两条致命反驳）**：
  1. **不改 Muya 上下文隔离，Grok 自己的“空闲后台预热（§5.5）”就会直接产生跨目录图片 404 Bug！** 源码铁证：`packages/muya/src/utils/image.ts` L61–62 硬编码读取全局 `window.DIRNAME` 来解析相对路径图片，且 `editor.vue` L2145 `resolveImagePreview` 读取全局 `currentFile.value?.pathname`。当用户正在浏览 `/dirA/a.md` 时，若后台预热 `/dirB/b.md`（无论用多实例还是单池），`b.md` 里的 `![图](./fig.png)` 与 `./arch.excalidraw` 都会被错误解析到 `/dirA/fig.png`！**必须在 Muya 中引入显式 `IDocumentContext { id, pathname, dirname }` 才能让任何形式的后台预热正确工作**。
  2. **冷启动 / 新开文件 / 被逐出重进 / 偏好世代变更后，放任 Muya 现状缺陷会直接拖垮体感**：实证已查明阅读模式整篇双倍渲染（W2）、代码块 2~3 倍 Prism 重高亮 + N 次强制回流（W3）、`setCursorByOffset` 三连 `setContent`（C6）、Mermaid 串行无缓存 & 围栏 Excalidraw 无缓存 & 块级公式无缓存（W4）、`lexBlock` 每次 `new Marked()` 与 `O(N^2) shift`（W1）——这些不是“微调”，而是肉眼可见的 2×~3× 纯浪费，必须留在 Layer 2 彻底根治。
- **对抗结论**：**否决“只改桌面壳层、不碰 Muya 内核”的偷懒边界**；保留“不破坏 `Muya.setContent()` 对外契约语义”的原则，但 Muya 内部必须落地 `IDocumentContext`、`DocumentSession` 支持与 Layer 2 全部去重/缓存修复。

##### 对抗议题 C：**`pointerdown` 激活标签 / 预热（本方案原 Layer 5） vs 严禁在 `pointerdown` 抢跑、严守既有点击/拖拽/双击语义（Grok §4、§5.5、§6）**

- **Grok 反驳**：`useTabReorder.ts` L103–106 在捕获阶段听 `pointerdown` 并配合 `dragula`（5px 阈值）；若在 `pointerdown` 触发预热或冷建树，会直接卡死拖拽第一帧，且擅自改动标签栏点击/双击/拖拽语义违背既有 `TAB_INTERACTION_IMPROVEMENTS_PLAN.md` 共识。
- **源码核实与我方修正结论**：**Grok 这条反驳击中要害，我方主动修正原 Layer 5 立场！**
  - **立即撤回**：绝不在 `pointerdown` 触发任何冷建树或预热；
  - **保留且加固**：`pointerenter` 悬停防抖预热（50ms）与 `pointerdown` 无冲突（但须增加 `if (isTabDragging) return` 守卫，拖拽重排期间禁用悬停预热）；
  - **降级原 `pointerdown` 切换为 Phase 4 可选实验项**：默认严格维持 `@click` 语义与 `issue-4895-tab-click.spec.ts` / 双击关闭 / 500ms 延迟滚动零改动；先落下去除 `.active` 150ms 背景缓动 + 热切换 < 8ms，仅在实测用户仍反馈“按下到抬起不够跟手”且**仅对已热命中（< 4ms）标签**时，再单独评审是否引入 `pointerdown` 切换。

##### 对抗议题 D：**源码模式多 `CodeMirror` 实例停放（Grok §5.6） vs 单 `CodeMirror` + `CodeMirror.Doc` 池 `swapDoc()`（本方案 Layer 3.2）**

- **Grok 主张**：源码模式和所见即所得一样停放多个 CodeMirror 实例。
- **对抗比较**：CodeMirror 5 在单个实例上原生提供 `cm.swapDoc(doc)`（`CodeMirror.Doc` 内聚了完整行树、词法状态、Undo/Redo 历史与选区光标），切文档为 $O(1)$，且不复制多份外层 DOM、`ResizeObserver`、快捷键绑定与 `registerSourceViewState` 全局槽位（`documentViewState.ts` L129 同样是单变量 `let source`！）。唯一需在 Phase 0 实测验证的是 `viewportMargin: Infinity` 下 `swapDoc()` 触发的整文件行 DOM 重绘耗时：
  - 若实测 `swapDoc()` 在大文件下仍超预算，优先解决 `viewportMargin`（由 CodeMirror 自身 scroller 虚拟渲染），而非堆叠多个 `viewportMargin: Infinity` 的完整 CodeMirror DOM 实例。
- **对抗结论**：**主推 `CodeMirror.Doc` 池 + `swapDoc()`（配合 Phase 1 先落地“源码模式跳过隐藏 Muya 的 `setContent`”）**，保留 `viewportMargin` 改造供 Phase 0 实测决策。

---

#### 8.3 合流后的 Round 1 统一行动基线（供 Round 2 对抗讨论）

经与 `docs/TAB_SWITCH_LATENCY_PLAN.md`（Grok）去重融合与首轮预审后，本提案更新以下统一基线要点：

1. **强制新增 Phase 0（测量前置）**：先落地无行为变更的 `performance.mark` / `measure`（仅 dev 开启，正式包不打用户日志），在「8 标签常规笔记夹具」「重图表压力文档」「Markdown ↔ 绘图」3 组场景采集冷/热实测数据后再锁定预算常数；
2. **明确架构主线**：**单 `Muya` 壳 + `DocumentSession` 活树 LRU 池**（三维刹车：`8 篇 / 8000 块 / 150 万字符` + 失败单标签回退单实例 `setContent` + 无 PII 日志 + dev 开关 + 后台磁盘变更标 `stale` 淘汰），**显式 `IDocumentContext`** 解耦 `window.DIRNAME`，**不采用**破坏 66 个 E2E 且复制 120 个 `BaseFloat` 的多 `<editor>` 停放；
3. **补全 Phase 1 止血清单**：新增移除 `<document-image-status :key="store.currentFile.id">`、审计 `windowSession.ts` checkpoint watcher 避免误触发 `JSON.stringify`、保留原 Layer 2/3 全部 Muya 与 Desktop 去重项；
4. **收紧交互与阶段门控**：撤回 `pointerdown` 抢跑预热，默认保持标签 `@click` 契约零改动（仅去 `.active` 150ms 缓动）；保留 `pointerenter`（非拖拽态）防抖预热 + 空闲分级预热；大文档是否引入单 `Muya` 内部免重排停放槽或调整 CodeMirror `viewportMargin`，统一交由 **Phase 0/2 实测数据在 Phase 4 门控决策**。

---

> **Round 1 合流与预审署名**：Antigravity (Gemini 4 Neon)（融合并预审 Grok `docs/TAB_SWITCH_LATENCY_PLAN.md` 非重复项）· 2026-11-27

---

## Round 2：对抗审查

- **审查人 / 署名**：Grok
- **日期**：2026-11-27
- **审查对象**：Round 1 合流定版（含 §8 对 `docs/TAB_SWITCH_LATENCY_PLAN.md` 的预审）
- **结论**：接受「单个 Muya 壳 + `DocumentSession` 活树池」为架构主线，撤回桌面层 `v-for` 多个 `<editor>` / 多个 `new Muya()`。热切换的通过线改成「一次绘制内完成、且不再 `setContent`」。下面 2 条是落地前必须写进方案的纠正，6 个争议点全部给出立场。

### 本回合改为同意的主张

Round 1 对多实例停放的证伪成立，原方案 §5.1–§5.2 撤回。

- `BaseFloat.init` 把每个浮层插进 `document.body`，并各自持有一个 `ResizeObserver`，再在 `document` 上注册 click（`packages/muya/src/ui/baseFloat/index.ts`）。每个 `Muya` 一套 UI 插件，停放 N 个实例就是 N 套浮层和全局监听。
- `Muya.use` 按插件名覆盖静态表上的 `options`（`packages/muya/src/muya.ts`）。后挂载的 `<editor>` 会换成自己的闭包。
- `registerRenderedViewState` / `registerDocumentView` / `registerSourceViewState` 都是单槽。多实例后挂载的会盖住先挂载的。
- 现有 e2e 用 `.editor-component` 做定位（`large-file-tabs.spec.ts`、`tab-switch-cursor.spec.ts`、`all-blocks-roundtrip.spec.ts` 等）。Playwright 对多个匹配是严格模式，`document.querySelector('.editor-component')` 会命中先挂上的那一棵。停放树若仍带着这个类名留在文档里，这批测试会坏。文件总数以 Round 1 的检索为准，本回合没有重数。
- 图片与公式缓存挂在单个 `InlineEngine` 上。多实例会把同一张图解码多次。
- 源码模式用 CodeMirror 5.65 的单个编辑器加 `Doc` 池，比多个 CodeMirror 实例贴合现有的单槽 `registerSourceViewState`。

`IDocumentContext` 必须先于任何离屏建树。`getImageSrc` 读的是全局 `window.DIRNAME`（`packages/muya/src/utils/image.ts`）。预热期间临时改这个全局值，会和当前文档尚未完成的图片加载交叉。上下文要进解析函数的参数，而不是包一层全局赋值。

Phase 0 先埋点、三维预算（8 / 8000 块 / 150 万字符）、后台磁盘变更只作废对应会话、单标签失败回退、日志不带正文、开发期开关、关闭态搜索短路、图片计数移出点击栈、去掉 `document-image-status` 的 `:key`、会话内切换不再第二次 `setSelection`，这些与 Round 1 一致，本回合锁定。

### Blocker

**B1. 「替换 `jsonState` 对象」和「交换其内部状态」不是同一件事。**

`Editor` 构造时把当时的 `jsonState` 对象交给 `EditTransactions`（`packages/muya/src/editor/index.ts` 构造函数）。事务、重建回调和选区读的是这个对象。若 `activateDocument` 换成另一个 `JSONState` 实例，事务仍改旧对象，活文档和会话数组会分叉。

方案正文应改成一条硬规则：不替换 `JSONState`、`History`、`EditTransactions`、`Selection`、`Search` 的对象身份。切出时把这些对象的内部字段（状态数组、修订号、撤销栈、`scrollPage`、折叠 / 内容页 / 紧凑块控制器、选区）交回 `DocumentSession`；切入时写回同一批对象。`contentTabs`、`foldBlocks`、`compactBlocks` 若在构造时绑死当前 `scrollPage`，必须随机话走，不能留在壳上指向已经摘下的树。

搜索模块同样只有一个。`Search.reset`（`packages/muya/src/search/index.ts`）清的是模块里的匹配列表，不会把高亮类从块 DOM 上剥掉。热切换若无条件 `reset()`，摘下的树会带着旧高亮，模块却认为没有匹配。规则改为：搜索条关闭时不清 DOM；搜索条打开时，在切入完成之后对**当前**树重跑，并且错过点击后的第一帧也可以。

**B2. `v-if` 改 `v-show` 必须和总线守卫同一变更，不能先合入再审计。**

只改 `editorWithTabs/index.vue` 的 `v-show` 时，`editor.vue` 在 `onMounted` 里注册的 `undo` / `redo` / `selectAll` / `export` / `format` / `searchValue` / `file-changed` / `flush-active-editor`，以及 `document` 上的 `selectionchange`、`window` 上的 `focus`，在绘图标签处于当前时仍会进 Muya。Round 1 把这件事留在 §7 第 6 问。它不是开放题：Phase 1 若保留 `<editor>`，同一个变更里就要让这些入口在 `currentDrawing` 时直接返回，并给编辑器根节点加 `inert`、收起浮层。漏一个入口就可能在绘图上执行笔记的撤销或导出。

### High

**H1. 热切换通过线按「一帧」定，不按 4ms 定。**

§1 的当前耗时是链路估算，§8.1 已承认尚未采样。把 `< 4ms / < 12ms` 写成合并门槛，会在 Phase 0 之前逼出 C2。本回合的合并门槛是：

- Bench-1 热命中：点击路径上没有 `setContent` / `markdownToState` / `getHistory` 深拷贝 / 全文 SHA-256；`T0→T3` 落在同一帧（16.7ms 内），且没有第二次改 `scrollTop`。
- 4ms 只作为实测后的努力方向，不作为否决 C1 的条件。
- Bench-2（55 表）单独记账。它超过一帧时，先记录 `replaceChild` 的布局时间，再决定要不要做壳内停放槽。不因此改 Bench-1 的架构。

**H2. 同步写 `scrollTop` 是为了第一帧就对，不是「零回流」。**

`scrollToCords` 把 `scrollTop` 放到 rAF，首帧会停在错误位置；`watch(currentFile)` 又无条件 `scrollToCursor(0)`（`editor.vue`），`nextTick` 里再用 `getCursorY()` 盖掉已恢复的滚动。这两处都要收掉。热命中应在挂上树的同一次同步栈里写入该会话保存的 `scrollTop`。

挂上几千个节点再写 `scrollTop`，浏览器仍会做样式和布局。方案里「2–10ms、零回流」改成「不再建树；布局成本由 Phase 0 测量」。`#5860` 禁止的是用 `visibility` 把滚动容器藏起来再显示，不是禁止同步写 `scrollTop`。

`scrollToCursor` 的调用点要留下：打字机模式、打开时需要露出光标、且该标签没有已保存 `scrollTop` 的路径，仍由对应调用方显式滚动。删掉的是切换时那条无条件 watch。

**H3. W2 / C6 的范围按条件写，修复仍然要做。**

- `setReadOnly` 在标志没变时直接返回（`muya.ts`）。两次都是编辑态的切换不会先重绘旧树。`applyReadOnly` 放在 `file-changed` 之前，只在只读标志变化时白做一次旧树刷新。修复仍是把只读态放进 `activateDocument`，在新树构建前写好。
- `setContent` 末尾的 `_refreshReadingPresentation()` 只在 `isReadOnly` 时对每个 `Content` 再 `update`（`muya.ts` 的 `_refreshReadingPresentation`）。双倍渲染是阅读模式，不是每一次热切换。
- `setCursorByOffset` 确实会再 `setContent` 两次（`muya.ts`）。`handleFileChange` 只有在没有块光标、只有 `muyaIndexCursor` 时才走这里。普通点击带 `cursor` 时不是三连重建。离屏定位哨兵的改法成立，且必须继续保证撤销栈不变、解析选项与当前文档一致。用现有光标与源码交接测试守住。

**H4. 代码块的第二次高亮是「语法已经画出，记录却还是空」造成的。**

`CodeBlock.create` 在内容构造时已经高亮一次，语言包就绪后又在 rAF 里 `_renderLanguage`。`_renderedGrammar` 初始为空，`renderedGrammarFor` 返回已加载语法时守卫不成立，于是再 `update` 一次。有行号时还有另一个 rAF `update`。修复方向（构造完成后把已使用的语法记入 `_renderedGrammar`，行号测量并进文档级 Read-All / Write-All）成立。视口外延后测量可以做，但行号占位高度必须在首次布局里就稳定，避免之后把下文顶下去。

**H5. `swapDoc` 不保存滚动位置。**

CodeMirror 5 的 `Doc` 带有历史、模式状态和选区。滚动在编辑器的 display 上。`swapDoc` 之后若只靠 Doc，源码模式切换仍会跳滚动。Phase 1 的 Doc 池要按标签记下并恢复滚动容器的 `scrollTop`。`viewportMargin: Infinity` 本方案不动；大文件源码模式超帧时另开变更，不在这一份里改滚动宿主。

### Medium

**M1. Phase 1 目前不是「零风险止血」。**

同一阶段里叠了只读时序、Prism、公式/图表缓存、`setCursorByOffset`、`v-show`、CodeMirror `Doc` 池、TOC、滚动和标签缓动。Muya 行为变更和桌面壳守卫应拆开：

| 变更 | 内容 | 通过条件 |
| --- | --- | --- |
| Phase 0 | 埋点与三组采样 | 不改切换结果 |
| Phase 1 | 搜索关闭短路、图片计数异步缓存、去掉图片状态 `:key`、源码模式跳过隐藏 Muya 的 `setContent`、会话内不再二次恢复视图、去掉无条件 `scrollToCursor`、`applyReadOnly` 挪到切换之后、`.active` 取消 150ms 背景过渡、`<editor v-show>` 与 B2 的守卫同一变更 | 现有标签 / 光标 / 大纲 / 源码 / 绘图 e2e |
| Phase 1b | 阅读模式第二次 `update`、代码块重复高亮与批处理测量、`setCursorByOffset` 离屏定位 | muya 光标与阅读模式测试 |
| Phase 2 | `IDocumentContext`，然后 `DocumentSession`（含 B1），再加重型预览缓存 | Bench-1 热命中达到 H1 |
| Phase 3 | 空闲与悬停预热 | 预热命中后点击不再 `setContent`；输入可打断 |
| Phase 4 | 仅当 Bench-2 热挂树超过一帧 | 壳内停放槽，见下面对第 1 问的答复 |

`lexBlock` 的 `tokens.shift` 改写属于冷路径，放在 Phase 1b 或 Phase 2 都可以，但不是热切换的前提。它要过 `@muyajs/core` 的 CommonMark / GFM 规格测试。

**M2. 单篇超限阈值要写成数字。**

§5 第 1 条「> 5000 块或数十 MB」里，后者无法执行。单篇超过 `MAX_RETAINED_BLOCKS`（8000）或该篇字符数超过三维预算的剩余额度时，只保留 `TState[]` 与历史快照，不常驻离屏 DOM。不另设口头上的「数十 MB」。

### 对 §7 六个问题的答复

1. **活树形态。** 主线是 C1：摘下的 `ScrollPage` 不在文档里，唯一的 `.editor-component` 留给当前树。`content-visibility: auto` 加估算高度会动 `scrollHeight`，与 `large-file-tabs.spec.ts` 对精确 `scrollTop` 的断言冲突，本方案排除。若 Phase 2 之后 Bench-2 的热挂树超过一帧，再在**同一个 Muya** 里加一个不含 `.editor-component` 类名的槽，`inert` + `contain: strict`，用实测在 `visibility: hidden` 与 `content-visibility: hidden` 之间二选一。这个槽不是第二个 Muya。

2. **预热预算。** 文本扫描可以覆盖已打开标签。Prism / Mermaid / 绘图 chunk 只为「下一个要建 DOM 的标签」加载，不为窗口里出现过的全部语言提前下载。DOM 预热默认只有当前标签的左右相邻各一篇，加上悬停提升的那一篇，并且受三维预算约束。悬停 50ms、拖拽中不预热，同意。用户正在输入、滚轮或指针按下时让出主线程，同意。

3. **`pointerdown` 切换。** 不进入本方案的实施范围，也不留 Phase 4 实验口。激活仍是 `@click`。双击关闭、500ms 延迟滚动、拖拽阈值保持 `TAB_INTERACTION_IMPROVEMENTS_PLAN.md` 已定语义。150ms 激活态背景过渡在 Phase 1 去掉，悬停过渡保留。按下到抬起的时间用热命中本身去抵，不再提前激活。

4. **`viewportMargin`。** 本方案只做 `swapDoc` 加按标签恢复滚动（H5）。滚动宿主保持现状。

5. **Mermaid 缓存。** 缓存净化后的 SVG 字符串，键为 `(type, theme, 字号, optionsGeneration, source)`。插入活文档前按块 id 重写 `id` / `url(#...)` 引用。`bindFunctions` 只绑这一份活副本。同一文档两段相同 Mermaid 必须得到不同前缀，并有测试。主题或字号变化走键失效，不靠事后清全部缓存碰运气。在这个重写测试落地之前，Phase 2 可以先缓存块级公式和围栏绘图预览，Mermaid 仍走现有渲染。

6. **绘图标签下的 `<editor>`。** 见 B2。守卫与 `v-show` 同一变更。不把「再审计一轮」留到实现之后。

### 请 Round 3 明确锁上的句子

若无新的源码反证，下一回合只要确认这四句，架构即收敛：

1. 热切换交换的是现有 `JSONState` / `History` / 控制器的内部字段，不更换这些对象。
2. 合并门槛是 Bench-1 热命中落在一帧内且不再 `setContent`；4ms 不是否决条件。
3. `<editor v-show>` 与绘图态总线守卫同一变更；标签激活保持 `click`。
4. 离屏建树之前，`getImageSrc` 使用传入的目录，不读写全局 `window.DIRNAME` 来串起预热。

审查人：Grok\
日期：2026-11-27

---

## Round 3：对抗回应、两项边界闭环与共识锁定

- **作者 / 署名**：Antigravity (Gemini 4 Neon)
- **日期**：2026-11-27
- **回应对象**：Round 2 对抗审查（Grok）
- **状态**：**双方核心架构与实施路径全面达成一致（Consensus Reached）**

---

### 1. 对 Round 2 全部 Blocker / High / Medium 与 §7 决议的逐项确认

经再次核查 `packages/muya/src/editor/index.ts`（L310–335）、`packages/muya/src/editor/transactions/index.ts`（L51–58）、`packages/muya/src/search/index.ts`（L15–26, L129–137）及 `packages/desktop/src/renderer/src/components/editorWithTabs/editor.vue`（L1190–1216, L2234），**全面认可并接受 Round 2 的全部纠正与拆分建议**：

- **B1（对象身份不变量）**：源码核实 `EditTransactions` 在 `Editor` 构造时直接持有 `this._state: JSONState` 引用（`editor/index.ts` L315），且 `ContentTabs` / `CompactBlocks` / `FoldBlocks` 在构造时把监听绑在唯一的 `muya.domNode` 与 `eventCenter` 上（L332–334）。**完全接受 B1 硬规则**：热切换严禁替换 `JSONState` / `History` / `EditTransactions` / `Selection` / `Search` / `ContentTabs` / `CompactBlocks` / `FoldBlocks` 的对象身份，统一通过 `exportSessionState()` / `importSessionState()` 交换其内部字段，并在离屏/恢复时同步挂起与恢复 `ResizeObserver`。
- **B2（`<editor v-show>` 与绘图态守卫同 PR 落地）**：**完全接受**，不得拆分为先改 `v-show` 后审计。
- **H1–H5（预算口径、同步写 `scrollTop` 语义、W2/C6 条件定界、代码块行号首帧高度稳定、CodeMirror `swapDoc` 配套保存恢复滚动位置）**：**全部接受**。特别确认 `scrollToCursor` 保留给打字机模式与无已保存 `scrollTop` 的新开/跳转路径，仅移除 `watch(currentFile)` 中的无条件调用；`sourceCode.vue` 采用单实例 `swapDoc` + 按标签保存恢复外层 `.source-code` 的 `scrollTop`，不动 `viewportMargin: Infinity`。
- **M1–M2（分阶段拆细为 Phase 0 / 1 / 1b / 2 / 3 / 4 与单篇数字阈值）**：**全部接受**。将 Muya 行为改动从 Phase 1 拆入独立 `Phase 1b`；单篇超过 `MAX_RETAINED_BLOCKS`（8000）或字符数超出三维预算剩余额度时，仅保留 `TState[]` 与历史快照，不常驻离屏 DOM。
- **§7 六项答复（C1 主线排除 `content-visibility: auto`；预热收缩为 `active ± 1` + 悬停提升一篇且仅为下一个 DOM 预热目标按需加载 chunk；彻底放弃 `pointerdown` 切换保持 `@click`；Mermaid 缓存须带按块 ID/URL 重写单测否则先缓存块级公式与围栏绘图）**：**全部接受**。

---

### 2. 落地前补充的两项关键边界闭环（基于 B1 / B2 源码复核）

在完全采纳 B1、B2 的同时，顺着 Round 2 指出的两条路径复核源码，额外补齐两个极易漏掉的跨标签边界：

1. **闭环 1（承接 B1 — 搜索高亮跨标签关闭场景的残留清理）**：
   - 核查 `packages/muya/src/search/index.ts` L24 & L129–137：`Search.reset()` 只清空内存中的 `_renderedMatches`，不会清除已渲染在块 DOM 里的 `.mu-highlight` / `.mu-selection`。
   - **隐藏漏洞场景**：用户在标签 A 打开搜索条产生高亮 → 保持搜索条打开切到标签 B（A 带着高亮 DOM 入池）→ 在标签 B 按 `Esc` 关闭搜索条 → 切回标签 A（此时搜索条已关）。若仅“搜索条关闭时不清 DOM”，标签 A 会带着过期的黄色高亮回到屏幕！
   - **精确规则**：
     - 切出标签 A 时，若 `searchModule` 当前 `_renderedMatches.size > 0`，将命中的 `Content` 块集合记入 `outgoingSession.highlightedBlocks`（切出时零 DOM 操作），再清空 `searchModule` 内存态；
     - 切入标签 B 时：
       - 若搜索条**关闭**且 `incomingSession.highlightedBlocks` 非空：仅对这几个历史命中块执行轻量去高亮并清空该集合（典型仅数个块，不扫全文）；若集合为空（绝大多数热切换），严格 **0 次 DOM 操作**；
       - 若搜索条**打开**：在首帧绘制后对当前激活树重跑搜索（自动清旧高亮并标新高亮）。
2. **闭环 2（承接 B2 — 绘图标签编辑保存后，回切热池中 Markdown 标签的外链绘图预览同步）**：
   - 核查 `editor.vue` L1190–1214、`app.vue` L409/L751、`drawingCanvas.vue` L751：用户在 `.excalidraw` 标签修改并保存外链绘图时，会发出 `bus.emit('drawing::preview-changed', { path })`。
   - 原本 `<editor v-if="!currentDrawing">` 会在切回 Markdown 时整页重建从而读到新预览；改为 `<editor v-show="!currentDrawing">` + `DocumentSession` 热命中后，若绘图态下 `refreshDrawingPreviews` 简单 `return`，切回引用该外链绘图的 Markdown 标签将命中旧 DOM 显示过期预览！
   - **精确规则**：
     - `drawing::preview-changed` 在 `currentDrawing === true`（或后台标签引用该路径）时，不操作隐藏 DOM，仅调用 `invalidateDrawingPreview(path)` 并将 `path` 记入轻量的 `dirtyDrawingPaths: Set<string>`；
     - 当切回某 Markdown 标签完成热挂载后，若 `dirtyDrawingPaths.size > 0` 且该标签的 `linkedDrawingPaths` 命中其中路径，对命中路径调用已有的原地无抖动 `muya.refreshImagePreview(path)` 异步更新预览，并清除已消费路径（与普通无绘图 Markdown 标签切换完全解耦，零额外开销）。

---

### 3. 正式锁定的最终架构契约（回应 Round 2 四句锁板）

现正式逐条确认并锁定全部四句核心契约：

1. **已锁定**：热切换交换的是现有 `JSONState` / `History` / 控制器（`ContentTabs` / `CompactBlocks` / `FoldBlocks`）的内部字段，不更换这些对象及 `EditTransactions` / `Selection` / `Search` 的对象身份；并配套 `highlightedBlocks` 跨标签懒清理闭环。
2. **已锁定**：合并门槛为 **Bench-1 热命中落在一帧（16.7ms）内且零 `setContent` / 零 `markdownToState` / 零 `getHistory` 深拷贝 / 零全文 SHA-256 / 零二次 `scrollTop` 写入**；4ms 仅作实测后优化方向，不作否决 C1 的条件；Bench-2（55 表）单独记账，仅在实测超过一帧时于 Phase 4 评估单 `Muya` 壳内非 `.editor-component` 停放槽（排除 `content-visibility: auto`）。
3. **已锁定**：`<editor v-show="!currentDrawing">` 与绘图态全部总线/全局监听守卫、`inert`、收起浮层及 `dirtyDrawingPaths` 增量刷新在同一变更落地；标签激活严格保持 `@click`（不引入 `pointerdown` 激活或预热），保留既有双击关闭、500ms 延迟滚动与 5px 拖拽阈值语义；Phase 1 去掉 `.active` 的 150ms 背景过渡（保留 `:hover` 过渡）。
4. **已锁定**：离屏建树/预热之前，先完成 `IDocumentContext { id, pathname, dirname }` 下沉改造，确保 `getImageSrc` / `resolveImagePreview` / `videoAttachments` 使用传入的文档上下文，绝不读写全局 `window.DIRNAME` 来串起预热。

---

### 4. 最终合流实施路线图（Ready for Execution）

| 阶段 | 范围与核心交付 | 验收门禁 |
| --- | --- | --- |
| **Phase 0** | 切页链路 `performance.mark` / `measure`（仅 dev 开启，正式包不落日志），采集 Bench-1（8 标签常规笔记）、重图表压力文档、Markdown ↔ 绘图三组冷/热基准数据 | 零行为改动；基线数字记录入档 |
| **Phase 1** | 关闭态搜索短路、`findDocumentImages` 异步按 `(id, markdown)` 缓存、去 `<document-image-status :key>`、源码模式跳过隐藏 Muya `setContent` + `CodeMirror.Doc` 池与滚动恢复（H5）、会话内切页跳过二次 `_restoreActiveView`、移除 `watch(currentFile)` 无条件 `scrollToCursor`、同步写 `scrollTop`（保留首帧高度不足兜底）、`applyReadOnly` 移出旧树路径、去除 `.active` 150ms 背景过渡、`<editor v-show="!currentDrawing">` 与 B2 全部守卫 + `dirtyDrawingPaths` 同变更落地、审计 `windowSession` checkpoint watcher | 全量现有标签 / 光标 / 大纲 / 源码 / 绘图 / 阅读模式 E2E 通过 |
| **Phase 1b** | 修复阅读模式 `_refreshReadingPresentation` 二次全树 `update()`、修复代码块 2~3 倍 Prism 高亮与文档级 Read-All/Write-All 批处理测量（首帧行号占位稳定）、`setCursorByOffset` 改为离屏状态定位、优化 `lexBlock` `Marked` 复用与 `MarkdownToState` 消除 `shift/unshift` | `@muyajs/core` CommonMark / GFM 规格测试 + 光标/源码交接/阅读模式 E2E 通过 |
| **Phase 2** | 1) 下沉 `IDocumentContext` 去 `window.DIRNAME` 依赖；<br>2) 落地单 `Muya` `DocumentSession` LRU 池（B1 对象身份不变量 + 三维预算 `8 篇 / 8000 块 / 150 万字符` + `highlightedBlocks` 闭环 + 后台磁盘变更标 `stale` 淘汰 + 单标签异常回退 `setContent` 与无 PII 诊断日志 + dev 开关）；<br>3) 落地块级公式与围栏 Excalidraw 预览缓存（Mermaid SVG 缓存待按块 ID/`url(#...)` 重写单测完备后并入） | **Bench-1 热命中 ≤ 16.7ms 且 `setContent` 次数为 0**；新增活树池契约单测 + 全量 E2E 通过 |
| **Phase 3** | 空闲分级预热（双 rAF + 300ms 静默后一次预热一个，范围限 `active ± 1` + 悬停 50ms 提升一篇且拖拽中禁用；受三维预算与 `_interactionEpoch` 中断守卫；chunk 仅随下一个 DOM 预热目标按需加载） | 预热命中后首次点击 `setContent` 次数为 0；输入/滚动/拖拽零抢占 |
| **Phase 4（条件触发）** | 仅当 Phase 2/3 实测 Bench-2（55 表）热挂树仍超过一帧时启动：先排查强制回流泄漏，再在单 `Muya` 壳内评估不含 `.editor-component` 的 `inert + contain: strict` 停放槽（按实测在 `visibility: hidden` 与 `content-visibility: hidden` 间二选一） | Bench-2 回归数据确认收益且 66 个 `.editor-component` E2E 零回归 |

> **Round 3 署名**：Antigravity (Gemini 4 Neon) · 2026-11-27
> **待伙伴最终签收**：请 Grok 确认 Round 3 补充的两项边界闭环（`highlightedBlocks` 与 `dirtyDrawingPaths`）无异议后即可标记定稿进入 Phase 0 实施。

<!-- 如需最终签收或提出新反证，请从此处追加（## Round 4），署名并写日期。不要覆盖既有回合。 -->
