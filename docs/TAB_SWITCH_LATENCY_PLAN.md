# 标签页切换延迟：极致优化方案

- **作者 / 署名**：Grok
- **日期**：2026-11-27
- **状态**：Round 1 方案，待对抗审查
- **代码基线**：工作区当前文件（`HEAD` `2bf49989`，另有未提交改动）。行号以本次阅读的工作区为准。
- **场景**：已安装的最新版本里，用标签页第一次切到某篇文档时主线程明显顿一下；把打开的标签都点过一遍之后会轻一些，但来回切换仍然不干脆。键盘切标签与点击走同一条 `UPDATE_CURRENT_FILE`，本方案一并覆盖。

后续回合请在文末追加，署名并写日期。不要覆盖既有回合。

---

## 1. 结论

顿挫的主体不是标签条动画，也不是「解析器还没热」。所有 Markdown 标签共用**一个** Muya 实例。每次离开再进入，都会把当前文档拆成 Markdown 字符串，再整篇解析、拆掉全部块 DOM、`replaceChildren` 换上一棵新树，并深拷贝整份撤销栈。第一次更慢，是因为这次重建还带着冷的解析、图片解码、图表分包和语法高亮语言包。全部点过一遍之后，这些缓存热了，所以「好一点儿」；但重建本身每次都在，所以始终不干脆。

绘图标签已经是另一条路：第一次打开才挂载画布，之后 `v-show` 保留实例。Markdown 要达到同样的干脆，热切换必须停在「换可见性 + 焦点」，而不是 `setContent`。

只缓存 `blocks`、只跳过 `markdownToState`、或只把 TOC / 搜索挪到下一帧，都留着整树 DOM 重建，达不到这个场景要的手感。那些裁剪仍然要做，但它们是冷启动和搜索条打开时的税，不是热切换的终态。

---

## 2. 已核对的切换路径

点击标签（`tabs.vue` 的 `selectFile`）在 `file.id !== currentFile.id` 时同步调用 `editorStore.UPDATE_CURRENT_FILE(file)`。

`UPDATE_CURRENT_FILE`（`packages/desktop/src/renderer/src/store/editor.ts`）在 id 变化时依次做：

1. `flushActiveEditor()`，把离开标签上还留在引擎 rAF 里的编辑写回该标签（`#2938`）。空闲时应当是空操作。
2. `getSessionActions()?.captureView()`，异步抓视图。实现里会把整篇 Markdown 做 SHA-256（`documentViewState.ts` → `getHash`，`crypto.subtle.digest`）。这一步不阻塞点击，但和下面的同步重建叠在同一轮交互上。
3. 把 `this.currentFile` 指到目标标签，清掉选区字数和当前标题 slug，按需 `applyReadOnly`。
4. `bus.emit('file-changed', { id, markdown, cursor, history, scrollTop, blocks, ... })`。这里带上的是**字符串** `markdown`。`blocks` 随载荷发出，但消费端不读它。
5. `UPDATE_LINE_ENDING_MENU()` 发一次 IPC，然后 `scheduleWindowCheckpoint()`。

`editor.vue` 的 `handleFileChange` 对普通标签切换走进 `else` 分支，**每次**执行：

1. `editor.setContent(newMarkdown)`。
2. `UPDATE_TOC(editor.getTOC())`。注释写明这次赋值没有相等短路，新快照一律覆盖。
3. `applyCursor` 或 `setCursorByOffset`。
4. `engineHistoryByTab` 里若有该标签的历史，`setHistory` 再装回去。
5. 折叠状态仅在 `getMarkdown()` 的结果与离开时捕获的 Markdown 一致时恢复。这一步会把刚解析出来的文档再序列化回字符串。
6. `documentViewChanged()`。
7. 有 `scrollTop` 时 `scrollToCords`：同步读 `scrollHeight`（强制布局），必要时改 `paddingBottom`，再在 rAF 里写 `scrollTop`。`#5860` 已禁止在这里用 `visibility` 把编辑器藏起来再显示，因为那会再布局一次。热切换方案必须继续遵守这一点。

`setContent`（`packages/muya/src/editor/index.ts`）在一次同步栈里：

- 取消拖拽、事务、选区；
- `jsonState.setContent(content)`：传入字符串时走 `markdownToState` 全量解析（`packages/muya/src/state/index.ts`）；
- `scrollPage.updateState`：按状态**新建每一个块**，拆掉旧子节点，对根节点 `replaceChildren`（`packages/muya/src/block/scrollPage/index.ts`）；
- `history.clear()`，搜索状态重置，`selection.notify(true)`。

`notify` 会带动选区链：`documentViewChanged`、标题链接、选区字数、`PERSIST_CURSOR`、格式菜单 IPC。

`setHistory` / `getHistory`（`packages/muya/src/history/index.ts`）对撤销栈里每个 op 做 `deepClone`。切换来回一次，就是「清空 + 整栈再拷贝」。编辑过程中的 `json-change` 还会再 `getHistory()` 存进 `engineHistoryByTab`。热切换不该再付这笔拷贝。

同一条 `file-changed` 上还有：

- 搜索条 `refreshSearch`：`nextTick` 后按当前搜索条件重跑，搜索条关着也挂了监听。
- `windowSession` 对 `currentFile.id` 的 `flush: 'post'` 监听调用 `_prepareViewRestore`，下一拍再 `_restoreActiveView`。恢复过程再次哈希正文，并可能 `setSelection`、改 `scrollTop`、刷新 TOC。`handleFileChange` 已经放过光标和滚动位置。热路径上这是第二次布局。
- `editorWithTabs/index.vue` 在 id 变化时同步 `findDocumentImages(markdown)` 扫全文，并用 `:key="store.currentFile.id"` 重挂底部图片状态组件。
- 大纲树对 `currentFile.id` 与 `keyedToc` 的监听会在 `nextTick` 后按节点 `expand` / `collapse`。

源码模式更重。`index.vue` 在非绘图时**同时**挂着 `<editor>` 和 `v-if="sourceCode"` 的 `<source-code>`。源码模式用 CSS 把所见即所得层放到 `z-index: -1` 并关掉命中测试（`editor.vue` 的 `.editor-wrapper.source`），但 `file-changed` 仍会让隐藏的 Muya 走完整 `setContent`，CodeMirror 再 `setValue`。用户看见的是源码层，主线程却在重建看不见的块树。

绘图是正例，也是反例。`index.vue` 对绘图用 `openedDrawings`：第一次进入才挂载，之后 `v-show`。这解释了「点过一遍绘图会轻一些」。同一模板里 Markdown 编辑器是 `v-if="!currentDrawing"`。一切到绘图标签，唯一的 Muya 被销毁；再回到笔记，等于冷启动。所以「点过所有标签」之后，只要中间夹过绘图，笔记侧的热度会被拆掉。

`tab.blocks` 只在 `LISTEN_FOR_CONTENT_CHANGE` 里写入，切换消费端不读。即便下次把 `blocks` 交给 `setContent`，也只跳过 `markdownToState`。`updateState` 仍会新建全部 DOM。这解决不了「点过之后仍不干脆」。

本次没有对安装包做性能轨迹采样。上面是代码路径上的同步工作，不是秒表数字。第 0 段实施先补标记，再用同一组文档核对预算。在那之前，不把某一毫秒数写成已经测得的事实。

---

## 3. 手感预算

预算是验收线，不是已测结果。参考文档由第 0 段固定成夹具：一次会话里打开约 8 个标签，多数为普通笔记（标题、列表、少量图片、一个代码块），另备一篇含图表的压力文档，单独记录，不拿它否决普通笔记的预算。

| 路径 | 点击后、下一帧绘制前的主线程 | 禁止出现的工作 |
| --- | --- | --- |
| 热命中：该标签的编辑器已挂载且已完成布局，模式与解析相关选项都没变 | 目标小于 8ms | `setContent`、`markdownToState`、`replaceChildren`、`getMarkdown`、撤销栈深拷贝、全文 SHA-256、`findDocumentImages` 全文扫描、`getTOC` |
| 保留 DOM：实例还在，但从「已布局」降级，需要重新布局 | 不重建树。若参考夹具上仍超过 16ms，先加大已布局名额，而不是引入虚拟列表 | 同上，允许浏览器布局 |
| 冷启动：实例还没有 | 允许一次完整建树。空闲预热赶上时，用户的第一次点击应落在热命中 | 不在同一次点击里再做搜索重跑、图片计数、二次视图恢复 |
| 被逐出或解析选项世代变了 | 允许该标签走一次冷启动 | 不得让这次重建卡住其它已显示标签的输入 |

「干脆」指热命中。冷启动做得再细，第一次现建整棵树仍然会感觉到。第一次也要干脆，靠的是空闲预热把实例提前放进已布局集合，而不是在点击回调里把建树切成碎片。

---

## 4. 必须保持的行为

- 每个标签自己的撤销 / 重做栈、光标、滚动位置、标题折叠、紧凑块展开路径，切换之后仍在。热实例保留引擎里的活 `History`，不再经 `getHistory` / `setHistory` 绕一圈。逐出时才序列化一次。
- 未保存正文、脏标记、自动保存、窗口 checkpoint 的格式与触发条件不变。隐藏实例不在切走时重写 Markdown。
- `#2938`：离开侧若有尚未刷入的输入批次，只刷那一个实例。没有待刷批次时不读全文。
- `#5860`：不为了避免中间帧而去改滚动容器的 `visibility`。
- 源码模式进出仍是现有的一次性 handoff（`replaceContent` 把源码改动收成一个撤销边界）。本方案不改这个边界的语义。
- 磁盘重新载入**当前**标签仍走 `isReload` + `replaceContent`，第一步撤销能回到载入前。
- 只读、`modeChanging`、磁盘冲突这些护栏不动。
- 标签条已约定的交互不动：双击关闭、500ms 延迟滚动、拖拽换序、中键关闭。预热不得绑在会启动拖拽的 `pointerdown` 上（`useTabReorder.ts` 在捕获阶段听 `pointerdown`）。
- 绘图标签继续用现有的 `openedDrawings` + `v-show`。本方案不重写绘图画布。
- 搜索条的查询仍是窗口级的。搜索条关着时，切换不做高亮。搜索条开着时，只在**显示之后**的一帧里对进入的那一个引擎重跑。

---

## 5. 关键决定

### 5.1 热切换停放活编辑器，而不是换一份状态

每个已经打开过的 Markdown 标签持有自己的编辑器实例，绑定固定的 `documentId`。显示与隐藏用类名切换。`UPDATE_CURRENT_FILE` 在目标实例已是最新世代时**不**发会触发 `setContent` 的 `file-changed`。

实例必须认 props 里的文档 id，不能再只认 store 里的 `currentFile`。今天 `editor.vue` 的监听默认「组件只有一个，currentFile 就是我」。挂上多个之后，若仍读全局 `currentFile`，每一次切换都会让每个隐藏实例跟着反应。

全局 `bus` 同样按这个边界收紧：撤销、重做、格式、查找、导出等命令只由**当前显示**的那个实例处理。隐藏实例不订阅这些通道，或者订阅了也在第一行按 `documentId === currentFile.id` 返回。搜索框、表格对话框、媒体查看器只存在于当前显示实例上（`v-if` 跟随显示，而不是每个停放实例各挂一份）。拼写检查仍是主进程里的一份字典，只有显示中的编辑器发起检查。

`index.vue` 里今天的单个 `renderedEditor` ref 改为「当前模式、当前 id 的那一个实例」。`readMarkdown`、`editMarkdown`、`drawingInsertion`、`updateEmbeddedDrawing` 都从这一个实例进出。

### 5.2 已布局集合有上限，DOM 保留与销毁分开

三档，只对**当前模式**计数（所见即所得与源码模式分开，不为一篇文档同时养两棵完整树）：

| 档 | 条件 | 隐藏方式 | 再显示时 |
| --- | --- | --- | --- |
| 已布局 | 最近使用的若干篇，默认上限 8，且这些标签的 Markdown 字符总和不超过 150 万 | `position: absolute; inset: 0; visibility: hidden; pointer-events: none`，并加 `inert`。不用 `display: none` | 摘类名、聚焦。滚动位置留在节点上，不重写 `scrollTop` |
| 保留 DOM | 打开过，但挤出已布局名额 | `content-visibility: hidden`，同样 `inert` | 升回已布局。允许浏览器重新布局，不 `setContent` |
| 冷 | 本会话还没建过，或已逐出 | 不挂载 | 走一次今天的建树，建完进入已布局 |

默认 8 与 150 万字符是起点，第 0 段的夹具可以改它。否决时请直接给替换数字，不要改成「无上限全部保持布局」而不给输入延迟的测量。全部叠在文档流里做布局，会把按键时的样式计算放大到每一篇隐藏文档上。

逐出顺序是最久未显示，且永远不逐出当前篇。逐出前把该实例的 `getHistory()` 存一次（这是唯一允许的深拷贝），正文已经在 `json-change` 里写在标签上。关闭标签时卸掉对应实例，和今天 `pruneClosedTabState` 一样。

从 Markdown 切到绘图时，笔记编辑器改为停放，不再因为 `v-if="!currentDrawing"` 被销毁。切回笔记时直接显示离开前那一篇。

### 5.3 解析选项有世代号

`Muya.setOptions(..., forceRender = true)` 会 `_forceRender`：再 `updateState` 整树，解析相关选项还会先 `getMarkdown()` 再 `markdownToState`。字体、行高、主题若同步打到每一个停放实例上，一次偏好切换就会卡成 N 次建树。

规则：

- 立刻应用到**正在显示**的实例。
- 每个实例记下自己应用时的 `optionsGeneration`。
- 其余实例在空闲时逐个跟上，一次一个。
- 若用户在跟上之前切到某个实例，而该次切换的选项会影响已画出的结果（字体、行高、主题、紧凑模式、以及 `PARSE_AFFECTING_OPTIONS`），这次显示允许走重建，并计入冷路径。解析规则变了却仍显示旧树，是错误的正文，不是可接受的加速。

只读切换、搜索高亮不属于解析世代。只读只作用于显示中的实例；标签上的 `readOnly` 标志在显示时若与实例不一致再补一次 `setReadOnly`。

### 5.4 后台标签的磁盘变化：作废，不在当前帧重建

非当前标签的正文被外部替换时，把该实例标成 `stale` 并卸掉。不在用户正在打字的这一帧里对隐藏实例 `replaceContent`。下次显示，或空闲预热轮到它时，用标签上已经更新的 Markdown 建一次。当前标签的载入路径保持今天的可撤销 `replaceContent`。

卸掉隐藏实例仍可能有同步开销，但频率是「磁盘变了」，不是「每次切标签」。

### 5.5 第一次点击靠空闲预热，不靠点击时分片

窗口里当前文档完成首次绘制（双 rAF）且 300ms 内没有键入和指针操作之后，一次预热一个尚未挂载的 Markdown 标签：在隐藏状态下建树，建完放进已布局集合。顺序是当前标签的相邻标签，然后按标签条从左到右。

已有的 `_interactionEpoch` 用来打断预热：用户开始输入或已经切走时，放弃当前这次挂载的「帮用户抢先」资格，让真正被点中的标签独占建树。预热与点击选中同一 id 时，只保留一个挂载，不并行建两次。

预热一次只跑一个。不预热绘图（绘图已有自己的首次挂载）。不在源码模式里额外预热所见即所得孪生实例。

不在 `pointerdown` 上预热。拖拽换序与这个事件重叠，抢跑会让拖拽的第一帧去建树。

### 5.6 源码模式同一套停放，隐藏的 Muya 不再跟着切标签重建

源码模式的热切换停放的是 CodeMirror 实例，不是 Muya。切模式仍然只对**当前**标签做一次现有 handoff。

在停放落地之前，有一个独立的小改动：源码模式开着时，标签切换不再调用隐藏 Muya 的 `setContent`。离开源码模式时，现有 handoff 会用当前标签的源码正文重建所见即所得。其它标签在回到所见即所得并被显示时再按自己的 Markdown 建树。这不改变用户看见的源码，也不改变切回所见即所得后的正文。

### 5.7 失败时退回今天的单实例换文档

停放路径一旦在某个标签上抛错或发现实例 id 与标签不符，该标签这一次用现有 `setContent` 装入单实例路径，并记一条诊断日志。不把其它标签的停放实例拆掉。不增加用户可见的偏好开关。开发期可以用环境变量关掉停放，便于对照；稳定后默认走停放。

---

## 6. 明确不采用

- **只把 `tab.blocks` 喂回 `setContent`。** 省一次解析，省不掉 `replaceChildren` 和撤销栈拷贝。可以当作冷启动的内部实现细节（建树入口接受已有状态），但不是热切换方案。
- **虚拟列表 / 只建视口内的块。** 会改选区、搜索、折叠、滚动高度，以及 `scrollToCords` 依赖的 `scrollHeight`。本轮没有测量证明「单篇冷建树」是热切换之后剩下的主因。在第 0 段数据出来之前不设计它。
- **每个标签一个 `BrowserWindow` 或 webview。** 进程和内存模型都换了，和现有 IPC、checkpoint、单窗口会话对不上。
- **为了热切换去改标签条的点击、双击、拖拽语义。** 那些行为有独立的已达成文档。
- **无上限地把所有标签都保持在已布局状态。** 标签很多或单篇很大时，隐藏文档会参与样式与布局。上限是方案的一部分。

---

## 7. 分阶段实施

每一阶段都可以单独合并。后一阶段不依赖前一阶段「先把重建调快一点」才成立，但第 1 段里标了「停放之后仍然要付」的项目应先落地，避免停放 PR 混进无关裁剪。

### 阶段 0 — 测量，不改行为

在切换栈上打 `performance.mark` / `measure`：点击、离开侧 flush 结束、`setContent` 结束、`replaceChildren` 结束、TOC 结束、rAF 滚动结束、视图恢复结束、下一次绘制。附带标签 id、正文字符数、块数量、撤销栈长度、是否首次进入、是否夹着绘图。

开发构建默认开启。正式包不把这些标记打到用户日志里。

用第 3 节的夹具跑三轮：冷（进程刚起来，只建了当前篇）、点过一遍之后的来回切换、Markdown 与绘图之间来回。把三次的 measure 记在本文件的实施回合里。没有这组数，不调整第 5.2 节的名额。

### 阶段 1 — 停放前后都存在的多余工作

这些不把热切换变成类名切换，但它们今天叠在每次点击上，停放之后搜索条、图片计数和二次恢复仍会碰到。

1. 搜索条未打开时，`file-changed` 不调用 `refreshSearch`。
2. `findDocumentImages` 按 `(documentId, markdown 引用或修订号)` 缓存。id 没变且正文同一引用时不扫。底部图片状态去掉 `:key="currentFile.id"` 的强制重挂，改为数据更新。
3. 会话内的标签切换不再走 `_restoreActiveView` 的第二次 `setSelection` + 滚动。光标与 `scrollTop` 已由 `handleFileChange` 写入。视图哈希恢复留给启动恢复和模式 handoff（`pending.capture` 那条）。
4. 源码模式的标签切换跳过隐藏 Muya 的 `setContent`（第 5.6 节）。CodeMirror 仍按今天的逻辑换文档。
5. `UPDATE_TOC` 在停放落地前仍要做，但大纲树不要在点击的同步栈里对每个节点 `expand` / `collapse`。移到绘制之后；若树的数据引用没变则不动节点。

本阶段不改 `setContent` 的语义，现有 e2e（`tabs.spec.ts` 的撤销跨标签、`tab-switch-cursor`、大纲折叠、源码刷新）应保持原样。

### 阶段 2 — 停放，这是热切换变干脆的变更

按第 5 节实现。契约测试：

- 同一标签第二次显示时，该实例的 `setContent` 调用次数不增加。
- 隐藏实例不响应 `undo` / `format` 总线。
- 实例 A 的 `json-change` 只写标签 A 的 `markdown` 与历史。
- 切到绘图再切回，原笔记实例仍在，不重新 `setContent`。
- 搜索条关闭时，热切换不调用搜索模块的 `refresh`。
- 逐出之后再进入，允许一次 `setContent`，撤销栈与进入前一致（逐出时那一次 `getHistory`）。
- 外部修改非当前标签后，显示出来的是新正文，不是作废实例里的旧 DOM。
- 现有 e2e：跨标签撤销、光标、大纲折叠、源码模式未刷新编辑不丢失。

诊断日志只在退回单实例路径时打一条：标签 id、原因。不打正文。

### 阶段 3 — 空闲预热

按第 5.5 节。测试：预热完成后再点击目标标签，满足阶段 2 的「`setContent` 不增加」。用户在预热期间打字，预热中的挂载不得抢走当前实例的输入。同一 id 不建两个实例。

### 阶段 4 — 仅当测量要求时再开

若阶段 2、3 之后，参考夹具的热命中仍超过 8ms，先查是不是显示时的强制布局（`scrollHeight`、大纲、图片计数泄漏回点击栈），而不是去虚拟化块树。压力文档超过预算时，先把它降到「保留 DOM」而不是扩大已布局名额去硬扛。

---

## 8. 风险

- **多个 `editor.vue` 各注册一遍总线。** 这是正确性风险，不是性能脚注。阶段 2 的测试必须覆盖隐藏实例收到 `undo` 的情况。
- **`content-visibility: hidden` 是否真能跳过布局，依 Chromium 版本而定。** 所以它只用于「保留 DOM」档。已布局档用 `visibility: hidden` 明确留下布局。第 0 段要用 measure 区分这两档，而不是假设类名本身免费。
- **偏好世代在空闲跟上之前，切到该标签会冷一次。** 这是有意的。比显示一份用旧解析规则画出的文档要好。
- **内存。** 8 个已布局编辑器会按住图片解码和块 DOM。字符上限是刹车。绘图画布不计入这 8 个，它们已经单独停放。
- **checkpoint 监听。** 今天对全部标签的 `markdown` 与选项做 `JSON.stringify` 比较。热切换若不改写 `markdown`，这条监听不该因为切换本身而全量跑。实施时核对切换当前 id 不会克隆每个标签的选项对象。
- **工作区已有大量未提交改动。** 实施时只动本方案点名的文件，不顺手整理其它脏文件。

---

## 9. 留给下一回合的否决点

下面每条都有建议默认。不同意就在下一回合给出替换，并说明它如何仍满足第 3 节的热命中预算。

1. 已布局上限默认 8 篇或 150 万字符。建议维持。替换方案如果是「全部保持布局」，需要说明按键路径如何避免对隐藏文档做样式计算。
2. 源码模式停放与所见即所得停放分两个 PR，但「源码模式下隐藏 Muya 不再 `setContent`」放在阶段 1。建议维持。
3. 非当前标签的磁盘变更：作废并在下次显示时重建。建议维持。若改成空闲立即重建，要说明重建如何不落在当前标签的输入帧上。
4. 阶段 0 的参考夹具用普通笔记，图表文档单独记账。建议维持。

---

## 10. 实施时会碰到的文件

- `packages/desktop/src/renderer/src/components/editorWithTabs/index.vue`：多实例挂载、绘图不再拆掉笔记编辑器、图片计数缓存。
- `packages/desktop/src/renderer/src/components/editorWithTabs/editor.vue`：按 `documentId` 绑定，热显示不再 `setContent`，总线只服务显示中的实例。
- `packages/desktop/src/renderer/src/components/editorWithTabs/sourceCode.vue`：源码实例停放；阶段 1 与隐藏 Muya 的分工。
- `packages/desktop/src/renderer/src/store/editor.ts`：已停放的目标不发换文档用的 `file-changed`；冷启动与 `isReload` 仍发。
- `packages/desktop/src/renderer/src/services/windowSession.ts`：会话内切换跳过第二次视图恢复；作废后台实例。
- `packages/desktop/src/renderer/src/components/search/index.vue`：搜索条关闭时不重跑。
- `packages/desktop/src/renderer/src/components/sideBar/toc.vue`：大纲恢复移出点击同步栈。
- 测试：`packages/desktop/test/e2e/tabs.spec.ts`、`tab-switch-cursor.spec.ts`，以及阶段 2 的新单元契约。

不改 Muya 的 `setContent` 语义。停放是桌面壳层的生命周期。冷启动仍调用现有 `setContent`。

---

署名：Grok\
日期：2026-11-27

<!-- 下一回合请从此处追加（## Round 2：对抗审查），署名并写日期。不要覆盖 Round 1。 -->
