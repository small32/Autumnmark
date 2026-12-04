# 块级悬浮按钮（ParagraphFrontButton）重叠显示在选项卡之上 — 根因分析与修复方案提案

> 本文档用于多轮对抗式审查与方案收敛。各参与方请按回合在文末追加章节并明确署名，不覆盖既有回合记录。

---

## Round 1：根因分析与修复方案提案

- **作者 / 署名**：Antigravity (Gemini 4 Neon)
- **日期**：2026-11-27
- **状态**：待对抗审查（Round 2）

---

### 1. 问题现象与复现链路

在 WYSIWYG 编辑器中，将鼠标移动到任意顶级 Markdown 块元素（段落、图片段落、图表块、代码块、列表、引用块、表格等）上时，元素左上角会出现块操作悬浮按钮 `¶`（`ParagraphFrontButton`，DOM 类名 `.mu-front-button-wrapper` / `.mu-front-button`）。

**稳定复现步骤**：
1. 打开含较高元素（如图片、Mermaid 图表、代码块、多行段落或列表；甚至普通单行段落半截滚出顶部亦可）的 Markdown 文档，并保持顶部选项卡栏（`.editor-tabs`）可见。
2. 向下滚动文档，使该元素的**上边缘刚好滚过编辑器视口顶部进入选项卡栏的垂直区间**（桌面端顶部标题栏 `--titleBarHeight: 32px` + 选项卡栏 `--editorToolbarHeight: 36px`，编辑器滚动容器 `.editor-component` 从 `y = 68px` 开始；当元素 `rect.top` 落在 `32px ~ 68px` 之间、而元素中下半部仍位于 `y >= 68px` 的编辑区内可见时）。
3. 停止滚动后，将鼠标移动到编辑区内该元素仍可见的下半部分。
4. **故障现象**：左上角 `¶` 悬浮按钮直接渲染并覆盖在**顶部选项卡栏（`.editor-tabs`）之上**；若继续微调滚动使 `rect.top` 落入 `0px ~ 32px`，甚至会直接覆盖在**顶部标题栏 / 菜单栏（`.title-bar`）之上**。

---

### 2. 完整根因解剖

本缺陷由 **3 条直接主根因（形成完整因果闭环）** 叠加 **2 项连带缺陷（命中检测越界与首帧尺寸竞态）** 共同造成。

#### 2.1 三重直接主根因（为什么必然画在选项卡之上）

| 链路环节 | 源码位置 | 精确机制 |
| --- | --- | --- |
| **主根因 1：DOM 挂载逃逸编辑器裁剪与层叠上下文** | `packages/muya/src/ui/paragraphFrontButton/index.ts` `L83-90`<br>`packages/desktop/src/renderer/src/components/editorWithTabs/editor.vue` `L2480-2530`<br>`packages/desktop/src/renderer/src/components/editorWithTabs/index.vue` `L249-275` | `ParagraphFrontButton.init()` 将 `.mu-front-button-wrapper` 直接挂载在 **`document.body`** 下（`document.body.appendChild(floatBox)`），完全脱离了 `.editor-component`（`overflow: auto`）、`.document-body`（`overflow: hidden`）、`.editor-with-tabs`（`overflow: hidden`）的滚动裁剪链，也脱离了 `.editor-wrapper` 的 `isolation: isolate` 层叠上下文。因此 CSS `overflow` 无法对它进行任何裁剪。 |
| **主根因 2：根层叠上下文 `z-index: 1000` 全面压制应用 Chrome** | `packages/muya/src/ui/paragraphFrontButton/index.css` `L94-103`<br>`packages/desktop/src/renderer/src/components/editorWithTabs/tabs.vue` `L248-280`<br>`packages/desktop/src/renderer/src/components/titleBar/index.vue` `L263-274, L334-337`<br>`packages/desktop/src/renderer/src/components/sideBar/index.vue` `L323-334` | `.mu-front-button-wrapper` 在 `document.body` 下声明 `position: absolute; z-index: 1000;`；而顶部选项卡栏 `.editor-tabs` 仅为 `position: relative`（无独立 `z-index` 且背景透明，内部 `.tabs-container` 为 `z-index: 2`），标题栏 `.title-bar` 为 `z-index: 2`（Windows 11 Mica 模式下背景透明），侧边栏 `.side-bar` 无 `z-index`。一旦按钮坐标落入选项卡/标题栏区域，必然绘制在最顶层。 |
| **主根因 3：Floating UI 定位完全无视编辑器滚动容器边界** | `packages/muya/src/ui/paragraphFrontButton/index.ts` `L20-30, L450-470`<br>`@floating-ui/core@1.8.0` `detectOverflow()` / `flip()`<br>`@floating-ui/dom@1.8.0` `getClippingRect()` | `ParagraphFrontButton.show()` 调用：<br>`computePosition(domNode!, floatBox, { placement: 'left-start', middleware: [offset(...), flip()] })`。<br>经核查 `@floating-ui/core` `detectOverflow()` 源码：默认参数为 `elementContext: 'floating'`、`boundary: 'clippingAncestors'`、`altBoundary: false`、`rootBoundary: 'viewport'`。因为 `floatBox` 直接挂在 `document.body` 下，其 `getClippingElementAncestors(floatBox)` 为**空数组 `[]`**，所以 Floating UI 计算出的裁剪边界仅为**整个浏览器窗口 `[0, 0, innerWidth, innerHeight]`**，对 `.editor-component`（`top = 68px`）完全“失明”！<br>• 当 `domNode.top = 45px`（已滚入选项卡栏 `[32, 68]`）：Floating UI 计算 `overflow.top = 0 - 45 = -45 <= 0`，判定**未溢出**，原样输出 `top: 45px`，直接盖在选项卡上。<br>• 即使 `domNode.top < 0`（继续上滚超出窗口顶边）：`flip()` 默认 `crossAxis: true, flipAlignment: true`，会尝试将 `left-start` 翻转到 `left-end`（瞬移到元素最底端），若元素高于整个窗口则仍停留在 `y < 0` 盖住标题栏。<br>• 同样地，在底部边界（元素刚露头于底边）与左侧边界（水平滚动时 `left - 42px < editorLeft` 侵入侧边栏），均无任何视口边界约束。 |

> **为什么 `#6050`（提交 `3d331df6e`）没有解决此问题？**
> `#6050` 在 `scrollHandler`（`L142-148`）中让“滚动过程中”隐藏按钮并设置了 `autoUpdate(..., { ancestorScroll: false })`，但这只解决了滚动中的滞后/闪烁；**一旦停止滚动，只要用户在编辑区内移动鼠标悬停到该元素的可见下半部，`mousemoveHandler` 就会重新调用 `show(block)`**，按钮立刻按未裁剪的 `domNode.top` 重新出现在选项卡之上。

#### 2.2 两项连带代码缺陷（必须同步治理）

1. **命中检测越界（`mousemoveHandler`，`paragraphFrontButton/index.ts` `L116-139`）**：
   - 监听器直接挂在 `document`（`L168`）上，通过 `document.elementsFromPoint(x, y)` 与 `document.elementsFromPoint(x + LEFT_OFFSET, y)`（`LEFT_OFFSET = 100`）寻找 `isOutMostBlock`，但缺失三项防护（对比已修复的 `TableColumnToolbar` `#5974`）：
     1. **未校验指针位于编辑器视口内**：当鼠标停在侧边栏右边缘 `100px` 内时，`x + 100` 会探入编辑区并意外唤出 `¶` 按钮；鼠标离开编辑区移入选项卡栏时，因 `throttle(..., 300)` 按钮还会滞留最多 `300ms`。
     2. **未校验事件源未被浮层遮挡**：`document.elementsFromPoint(x, y)` 会穿透上方浮层（例如 `packages/desktop/src/renderer/src/components/search/index.vue` `L456` 的 `.search-bar`，其 `z-index: 999` 位于 `.editor-wrapper` 的 `isolation: isolate` 内部），导致鼠标划过搜索栏时背后段落仍会触发 `z-index: 1000` 的 `¶` 按钮盖在搜索栏上。
     3. **未校验 `this.muya.domNode.contains(ele)`**：多实例或隐藏实例场景下缺乏归属校验。
2. **首帧尺寸测量顺序竞态（`L133-134, L95-109, L394-395`）**：
   - `mousemoveHandler` 先调用 `this.show(block)` 再调用 `this.render()`，而 `render()` 才写入 `container.style.height = lineHeight`，`floatBox` 的 `width/height` 又延迟到 `ResizeObserver → requestAnimationFrame` 才同步。
   - 结果：首次 hover（或从普通段落切换到 `h1` 等不同行高块）时，`computePosition` 读到的 `floatBox` 尺寸是陈旧值（首帧甚至为 `0×0`），会导致基于 `floatBox.height` 的边界判定与底边约束首帧失准。

#### 2.3 同类悬浮控件连带审计

检查 `packages/muya/src/ui/` 下全部 `document.body` 挂载的悬浮控件，分为两类：

| 控件类别 | 控件 | 当前边界防护状态 | 风险评估 |
| --- | --- | --- | --- |
| **块附着悬浮句柄/工具条**（不应越出编辑区视口） | `ParagraphFrontButton` | **无**（本缺陷主角） | **高**：必现覆盖选项卡/标题栏/侧边栏/搜索栏 |
| 同上 | `PreviewToolBar`（Mermaid/Math/HTML/Diagram 右上角编辑/查看/删除条，`z-index: 10000`） | **无**（`BaseFloat` 默认无 `boundary`，且滚动 `<= 50px` 不隐藏，无 `_isPointerInEditor`） | **高**：图表块顶边滚入选项卡栏时同样直接覆盖在选项卡上 |
| 同上 | `TableDragBar`（表格行/列拖拽句柄，`z-index: 10000`） | **无**（`BaseFloat` 默认无 `boundary`，无 `_isPointerInEditor`） | **中**：表格贴边滚动时可能溢出边界 |
| 同上 | `TableColumnToolbar`（表格列工具条） | **已修复（`#5974` / `b4854d2ab`）**：`shift({ boundary, padding: 8, crossAxis: true })` + `hide({ boundary })` + `_isPointerInEditor` | 良好（可作重要参考） |
| 同上 | `ImageResizeBar`（图片左右缩放条） | **已修复**：计算 scrollport `[viewportTop, viewportBottom]`，裁剪并限定在视口内，不可见时 `hidden = true` | 良好（可作重要参考） |
| **瞬态弹出菜单 / 选择器**（需在窗口内完整展示） | `ParagraphFrontMenu`、`ParagraphQuickInsertMenu`、`InlineFormatToolbar`、`EmojiSelector`、`CodeBlockLanguageSelector`、`LinkTools` 等 | 走 `BaseFloat` 默认 `[offset, flip, shift({ padding: 8 })]`（窗口边界内） | **不应强行限制在编辑器内部**（例如 `issue-5710-paragraph-menu.spec.ts` 与 `paragraph-front.spec.ts` `L199-212` 要求窄窗口下弹出菜单仍能贴窗口边缘完整显示） |

---

### 3. 备选修复架构对比

| 方案 | 原理 | 优点 | 致命缺陷 / 局限 | 结论 |
| --- | --- | --- | --- | --- |
| **方案 A：仅调整桌面端 `z-index`（抬高 `.editor-tabs` / `.title-bar` 并补不透明背景）** | 令选项卡栏 `z-index > 1000` 遮住按钮 | 改动极小 | 1. 无法解决 Windows 11 透明 Mica 标题栏透底；<br>2. 隐藏选项卡栏（`showTabBar: false`）或独立 `@muyajs/core` 宿主仍复现；<br>3. 抬高 `.editor-tabs` 的层叠上下文需小心避免压住合法弹出的 `ParagraphFrontMenu` / 下拉菜单；<br>4. 治标不治本：高元素顶边刚滚过顶部时按钮被挡在选项卡背后，用户无法操作。 | **否决（不作为主方案）** |
| **方案 B：将 `.mu-front-button-wrapper` 改挂到 `.editor-component` 或 `.editor-wrapper` 内依赖 CSS `overflow` 裁剪** | 改变 DOM 挂载点 | 利用浏览器原生裁剪 | 1. 不能挂入 `muya.domNode`（`contenteditable` 污染）；<br>2. `.editor-component` 无 `position: relative`，且独立 Muya 处于整页滚动模式（`paragraph-front-scroll-6050.spec.ts` `nested=false`）时没有独立滚动容器，引擎不应擅自修改宿主容器 CSS；<br>3. 原生裁剪会把 `20×20` 图标**拦腰腰斩成半截按钮**，视觉粗糙；且高元素顶边滚出 `20px` 后按钮彻底消失不可用；<br>4. 破坏现有 `document.body` 挂载契约（`paragraph-front.spec.ts` `L50` 等）。 | **否决** |
| **方案 C（推荐）：Muya 引擎层视口边界感知定位 + 块内垂直粘性钳位/溢出隐藏 + 指针域守卫 + 同步尺寸测量** | 保持 `document.body` 挂载契约；利用 Floating UI `altBoundary: true` 自动聚合 `domNode` 的全部真实裁剪祖先与窗口视口；垂直方向在高块可见范围内粘性贴顶、空间不足或越界时隐藏；入口增加 `_isPointerInEditor` 与同实例校验；渲染后同步尺寸再定位 | 1. **根因级修复**：同时覆盖桌面端（有/无选项卡栏、Mica 标题栏、侧边栏、搜索栏、窄窗口水平滚动）与独立 Muya（嵌套滚动 + 文档整页滚动）；<br>2. **坐标空间零偏差**：基于 Floating UI `detectOverflow({ altBoundary: true })`，自动处理 `window.scrollY`、滚动条宽度、边框 `clientTop` 与缩放；<br>3. **绝不腰斩图标**：按钮要么完整位于编辑区视口内，要么干净隐藏；<br>4. **高元素可用性不丢失**：长代码块、大图、长列表顶边滚出后，`¶` 仍贴在编辑区视口顶部、紧邻该块可见区域左侧，可正常点击打开菜单或拖拽；<br>5. 100% 保留 `document.body` 挂载与所有既有测试契约。 | 需审慎处理“粘性钳位 vs 纯隐藏”的交互边界与小块（如 `<hr>`）不误藏（见 §4 与 §7 专项讨论）。 | **推荐采用** |

---

### 4. 详细修复方案设计

#### 4.1 抽取共享视口边界工具（`packages/muya/src/ui/utils/editorViewport.ts`）

供 `ParagraphFrontButton`（以及第二阶段同类的 `PreviewToolBar` / `TableDragBar`）复用，严格遵循 `AGENTS.md` “纯查询与状态变更分离”规范：

1. **纯查询 `getEditorClipRect(domNode: HTMLElement): DOMRect`**
   - 起始矩形为浏览器布局视口 `[0, 0, document.documentElement.clientWidth, document.documentElement.clientHeight]`。
   - 从 `domNode` 向上遍历祖先节点直至 `document.body` / `document.documentElement`：凡 `getComputedStyle(el)` 的 `overflow` / `overflowX` / `overflowY` 命中 `/auto|scroll|overlay|hidden|clip/` 且 `display !== 'inline' && display !== 'contents'`，取其**内边距视口矩形**（排除滚动条与边框）：
     - `left = rect.left + el.clientLeft`
     - `top = rect.top + el.clientTop`
     - `right = left + el.clientWidth`
     - `bottom = top + el.clientHeight`
   - 逐层求交集，得到当前编辑区实际可见的精确矩形（自动覆盖 `.editor-component`、`.document-body`、`.editor-with-tabs > .container`、`.editor-with-tabs` 及窗口边界）。
   - 若交集宽或高 `<= 0`，返回零面积矩形。

2. **纯查询 `isPointerInEditorViewport(event: MouseEvent, domNode: HTMLElement, floatBox: HTMLElement | null): boolean`**
   - 校验 `event.target instanceof Node`；
   - 计算 `scrollContainer = findScrollContainer(domNode, document.documentElement)`：
     - 若 `scrollContainer !== document.documentElement`（嵌套滚动容器，如桌面端 `.editor-component`）：要求 `scrollContainer.contains(target) || !!floatBox?.contains(target)`。
       - 效果：`.editor-tabs`、`.title-bar`、`.side-bar`、`.search-bar`（位于 `.editor-wrapper` 下与 `.editor-component` 并列）、`<el-dialog>`、`.document-status` 均被立即排除；而 `.editor-component` 内部空白左边距、`.mu-container` 的 `74px` 左留白与 `_floatBox` 本身均合法放行！
     - 若 `scrollContainer === document.documentElement`（独立 Muya 文档整页滚动模式）：要求 `domNode.contains(target) || !!floatBox?.contains(target) || target === domNode.parentElement`。
   - 校验坐标 `(event.clientX, event.clientY)` 严格落在 `getEditorClipRect(domNode)` 内（`x >= clip.left && x < clip.right && y >= clip.top && y < clip.bottom`）。

#### 4.2 改造 `ParagraphFrontButton` 定位中间件与可见性约束（`packages/muya/src/ui/paragraphFrontButton/index.ts`）

1. **修复渲染与尺寸同步顺序（消除首帧 `0×0` / 行高切换测量竞态）**：
   - 新增纯辅助方法 `_syncFloatBoxSize()`：同步读取 `this._container.offsetWidth` 与 `this._container.offsetHeight`，当 `> 0` 时立即写入 `this._floatBox.style.width / height`。
   - 在 `show(block)` 中：**先更新 `this._block = block` 并调用 `this.render()` + `this._syncFloatBoxSize()`**，再执行 `updatePosition()`（移除 `mousemoveHandler` 中 `show()` 后再调 `render()` 的倒序写法；`ResizeObserver` 仍保留作为内容动态变化的兜底）。

2. **重构 `computePosition` 中间件管线（核心修复）**：
   - 将现有 `[offset(...), flip()]` 替换为三段确定性管线：
     1. **`offset({ mainAxis: dynamicMainAxis, crossAxis: crossAxisValue, alignmentAxis: alignmentAxisValue })`**：保持与现有一致的水平间距（`FRONT_BUTTON_GAP + paddingTop` / loose list）。
     2. **`flip({ crossAxis: false, flipAlignment: false, altBoundary: true })`**：
        - **关键细节**：必须关闭 `crossAxis` 与 `flipAlignment`！否则当块顶边滚过选项卡栏时，默认 `flip()` 会把 `left-start` 翻转成 `left-end`（把 `¶` 按钮瞬移到高块最底部）。关闭后 `flip` 仅负责水平方向（当左留白极窄的第三方宿主放不下时才考虑翻转，而在桌面端正常 `74px` 左留白下不会误翻；水平滚动导致块左缘移出视口时的处理见下方第 3 步与 §7 议题 2）。
     3. **自定义边界中间件 `constrainToEditorViewport`**：
        - 调用 `platform.detectOverflow(state, { altBoundary: true, boundary: 'clippingAncestors', rootBoundary: 'viewport', padding: { top: TOP_CLEARANCE_PX, right: 0, bottom: 0, left: 0 } })`（建议 `TOP_CLEARANCE_PX = 4` 或 `0`，待 Round 2 审查确认）。
        - 因为 `altBoundary: true`，Floating UI 自动沿 `domNode`（`reference`）收集全部真实裁剪祖先（桌面端为 `[.editor-component, .document-body, .container, .editor-with-tabs]` + `'viewport'`；文档滚动模式为 `'viewport'`），并且**自动完成 `offsetParent` 坐标与视口坐标、CSS `scale` 缩放与 `window.scrollY` 的换算**！
        - **垂直方向（推荐默认策略：块内粘性钳位 + 空间不足隐藏）**：
          - 设当前计算坐标为 `(x, y)`，块区域高度为 `refH = rects.reference.height`，按钮高度为 `floatH = rects.floating.height`。
          - 若 `overflow.top > 0`（按钮顶部越过编辑器视口上沿、即将侵入选项卡栏）：
            - 需要的最小下移量 `shiftDown = overflow.top`，候选位置 `clampedY = y + shiftDown`。
            - 块下缘约束 `maxBlockY = rects.reference.y + refH - floatH`（确保按钮绝不滑出本块范围掉进下一个块）。
            - 视口底缘约束：`overflow.bottom + shiftDown <= 0`（确保下移后不会戳出编辑器底边）。
            - 若 `clampedY <= maxBlockY && overflow.bottom + shiftDown <= 0`：采用 `y = clampedY`（按钮整齐停靠在编辑区顶部内侧、紧贴该高块可见部分左上侧）。
            - 否则（本块残留在编辑区顶部的可见切片高度 `< floatH`，例如单行段落滚出一半、或高块只剩底边 `10px`）：返回 `data: { clipped: true }`，**隐藏按钮**！
          - 若 `overflow.bottom > 0`（元素刚从视口底部露头、按钮下半截越出底边）：因 `left-start` 已在块顶边，无法再上移而不侵入上一块，返回 `data: { clipped: true }`，**隐藏按钮**！
          - 注意对**超矮块**（如 `<hr>` 高度 `10px < floatH 20px`）的兼容性验证：
            - 当 `<hr>` 完整位于视口内时，`overflow.top <= 0 && overflow.bottom <= 0`，**完全不触发钳位或隐藏**，照常显示；
            - 仅当 `<hr>` 顶部已滚出视口上沿（`overflow.top > 0`）时，其残余高度 `< floatH`，干净隐藏，绝不侵入选项卡也绝不漂移到下一块！
        - **水平方向**：
          - 若经前序步骤后仍有 `overflow.left > 0 || overflow.right > 0`（例如窄窗口水平向右滚动使该块左侧移出 `.editor-component` / `.container`）：返回 `data: { clipped: true }`，**隐藏按钮**，绝不侵入侧边栏或覆盖滚动条！
   - **异步结果应用与竞态守卫**：
     - 效仿 `BaseFloat`（`L186`）采用 `if (this._cleanup !== cleanup) return;`（配合 `this._status` 校验）杜绝 `show → hide → show` 异步覆盖竞态。
     - 当 `middlewareData.constrainToEditorViewport?.clipped` 为 `true` 时，显式隐藏 `floatBox`（`left: -9999px; top: -9999px; opacity: 0`），不显示也不触发悬空闪烁。
     - **关于 `_block` 状态与高频 hover 去重**：若因当前滚动位置导致目标块被 `clipped`，保留 `this._block = block` 并保持视觉隐藏（且不将其标记为可见），则鼠标在同一块内继续微动时 `show(block)` 直接早退，不产生每 300ms 一次的无效 `computePosition` 与事件抖动；一旦用户滚动（`scrollHandler` 调用 `hide()` 清空 `_block`）或移到其他块，或窗口 resize 触发 `autoUpdate` 重算进入可视范围，按钮即可无缝恢复显示！

3. **加固 `mousemoveHandler`（`packages/muya/src/ui/paragraphFrontButton/index.ts` `L116-170`）**：
   - 在未进入拖拽状态（`!this._disableListen`）时：
     - **外层非节流快速退出**（参考 `TableColumnToolbar` `L125-131`）：监听 `document` `mousemove`，一旦 `!isPointerInEditorViewport(event, this.muya.domNode, this._floatBox)`，立即 `mousemoveHandler.cancel(); this.hide(); return;`——鼠标移上选项卡栏、标题栏、侧边栏或搜索栏时**0ms 即时隐藏**，不再滞留 `300ms`！
     - **指针位于按钮自身上时保活**：若 `this._status && this._floatBox.contains(event.target)` 且按钮处于可视态，保持当前块不变，防止用户从高块移动鼠标到粘性停靠的 `¶` 按钮上点击/拖拽时意外闪烁或切换目标块。
     - **同实例块归属校验**：查找 `outMostElement` 时增加 `this.muya.domNode.contains(ele)`。

#### 4.3 同类高危悬浮控件同步评估（`PreviewToolBar` & `TableDragBar`）

- **`PreviewToolBar`**（`packages/muya/src/ui/previewToolBar/index.ts`）：
  - 与 `ParagraphFrontButton` 共享几乎相同的复现路径（Mermaid/Math/HTML/Diagram 块顶边滚入选项卡栏，鼠标移至可见下半部时，右上角编辑/查看/删除条 `z-index: 10000` 会直接画在选项卡栏上！）。
  - 建议在覆写 `getPositionMiddleware()` 中复用相同的 `altBoundary: true` 视口边界约束（或按 `TableColumnToolbar` 模式使用 `shift` + `hide` + `isPointerInEditorViewport`），并在滚动时及时隐藏或重定位，一次性根除同类视觉穿透。
- **`TableDragBar`**（`packages/muya/src/ui/tableDragBar/index.ts`）：
  - 同样建议补充 `isPointerInEditorViewport` 与视口边界 `hide` 防护。
- （具体是否与 `ParagraphFrontButton` 合并在同一提交中落地，或分步落地，列为 §7 议题供 Round 2 审查确认。）

---

### 5. 全面不变量与边界场景自检

| 边界场景 | 预期行为与核验 |
| --- | --- |
| **1. 顶部选项卡可见（`y = 32..68px`）+ 高元素顶边滚入选项卡区** | `clippingRect.top = 68px`。按钮不画在选项卡上；高块可见高度 `>= btnH` 时按钮粘性停靠在 `y = 68 + pad` 处（编辑区内部左上侧），可正常点击打开菜单和拖拽；滚至可见高度 `< btnH` 时干净隐藏。 |
| **2. 顶部选项卡隐藏（`showTabBar: false`）+ Windows 11 Mica 透明标题栏** | `clippingRect.top = 32px`。按钮不画在标题栏上，与选项卡是否存在解耦。 |
| **3. 普通单行段落 / `<hr>` 半截滚出顶部** | 完整可见时原位显示（0px 偏移回归）；顶边刚滚过 `68px` 且残余高度 `< btnH` 时干净隐藏，绝不遮挡选项卡也绝不漂到下一行。 |
| **4. 窄视口下标题三按钮不重叠（`heading-fold.spec.ts` `L288-324`）** | `.mu-container` 左留白 `74px >= 22 + 20 = 42px`，`left-start` 完全落在 `clippingRect` 内，不触发翻转或隐藏，既有断言 100% 通过。 |
| **5. 独立 Muya 整页滚动模式（`paragraph-front-scroll-6050.spec.ts` `nested = false`）** | `getClippingElementAncestors(domNode)` 为 `[]`，边界回退到 `rootBoundary: 'viewport'`；`detectOverflow` 自动完成 `window.scrollY` 坐标转换，绝无文档坐标与视口坐标混算。 |
| **6. 鼠标停留在侧边栏右缘 `100px` 内 / 划过搜索栏 / 移上选项卡栏** | `isPointerInEditorViewport` 返回 `false`，立刻 `cancel()` + `hide()`，不再隔空触发 `¶` 按钮，也不再盖在 `z-index: 999` 的 `.search-bar` 上。 |
| **7. 点击粘性停靠的 `¶` 打开 `ParagraphFrontMenu`** | `clickHandler` 以 `container.getBoundingClientRect()` 作为锚点，因 `container` 已严格位于编辑区可见顶部，`ParagraphFrontMenu`（`placement: 'bottom'`）自然向下展开在编辑区内。 |
| **8. 长按粘性停靠的 `¶` 拖拽重排块（`paragraph-reorder.spec.ts`）** | `_dragBarMouseDown` 触发 `_startDrag` 后设 `_disableListen = true`，原有拖拽管线不受 `_isPointerInEditor` 干扰，正常完成重排。 |
| **9. 滚动过程中隐藏（`#6050`）与无关滚动容器（如侧边栏文件树滚动）** | 保留 `scrollHandler` 与 `ancestorScroll: false` 全部行为，无关滚动容器不影响按钮。 |
| **10. 只读模式（`reading-mode.spec.ts`）** | `render()` 仍正常渲染只读静态图标并受同等视口边界约束，不覆盖选项卡。 |

---

### 6. 验证与回归测试计划

1. **Muya 单元测试（Vitest，`packages/muya/src/ui/paragraphFrontButton/__tests__/`）**：
   - `getEditorClipRect` 与 `isPointerInEditorViewport` 单测：覆盖嵌套多层 `overflow` 容器、文档级滚动、指针落于外部同级浮层（模拟选项卡/搜索栏/侧边栏）与容器内部左边距。
   - `ParagraphFrontButton` 定位与边界单测：
     - 高块 `top < viewportTop` 且可见高度 `>= btnH`：验证按钮 `top >= viewportTop` 且 `bottom <= block.bottom`，绝不小于 `viewportTop`；
     - 块仅剩极窄可见切片（`visibleHeight < btnH`）：验证按钮隐藏（`opacity: 0`）；
     - 超矮块（`<hr>` 高度 `< btnH`）完整可见时正常显示，顶边滚出时隐藏；
     - 首次 hover（`floatBox` 初始 `0×0`）同步测量后不越界；
     - 指针移出编辑器视口时无需等待 `300ms` throttle 即刻隐藏。

2. **Muya E2E 回归测试（Playwright，`packages/muya/e2e/tests/ui/`）**：
   - 构造带顶部模拟固定头栏（如 `68px`）+ 嵌套滚动容器的宿主场景，滚动高块（大图/长代码块）使其顶边落入头栏区间：
     - 断言 hover 该块可见部分后，`.mu-front-button-wrapper` 的 `boundingBox().y >= scrollerRect.top`（与顶部头栏零重叠）；
     - 断言继续滚至该块仅剩 `8px` 可见时，按钮 `opacity === '0'`；
     - 断言鼠标移到顶部头栏后按钮立即隐藏；
     - 断言点击粘性停靠的按钮可正常打开 `.mu-front-menu` 并执行操作。
   - 重跑既有 `paragraph-front.spec.ts`、`paragraph-front-scroll-6050.spec.ts`、`paragraph-reorder.spec.ts`、`heading-fold.spec.ts`、`reading-mode.spec.ts`。

3. **Desktop E2E 回归测试（Playwright，`packages/desktop/test/e2e/`）**：
   - 打开多标签页文档（确保 `.editor-tabs` 可见），包含多行内容与高块（代码块/图片/Mermaid）；
   - 精确滚动 `.editor-component` 使目标块 `top` 落入 `.editor-tabs` 垂直区间（`tabsBox.y < blockBox.y < tabsBox.y + tabsBox.height`）；
   - hover 目标块在 `.editor-component` 内可见部分，校验 `.mu-front-button-wrapper` 若可见则其 `top >= editorComponentBox.top`（与 `.editor-tabs` 完全无交集），且鼠标移向 `.editor-tabs` 时按钮立即隐藏；
   - 同步验证打开 `.search-bar` 并 hover 搜索栏时 `.mu-front-button-wrapper` 不会浮现在搜索栏上方。

---

### 7. 待 Round 2 对抗审查重点质询的议题

诚邀后续参与多轮对抗式审查的伙伴重点挑战以下关键设计决策：

1. **核心交互取舍：高块顶边滚出时“块内粘性钳位（Sticky Clamp）” vs “直接隐藏（Pure Hide）”**
   - **提案观点（粘性钳位 + 空间不足隐藏）**：对于高于半屏甚至超过一屏的大图、Mermaid 图、长代码块、长列表，顶边滚出 `10px` 后如果直接隐藏 `¶`，用户必须特意往回滚才能点击菜单（如复制代码块为 HTML、切换完整显示、删除整块）；将 `¶` 钳位在编辑区顶部内侧且严格不超过该块下边缘，既 100% 杜绝遮挡选项卡，又保持大块可操作，与 `ImageResizeBar` 在本仓库既有行为一致。
   - **请挑战**：若用户滚动一个中等高度元素使其顶部刚滚过选项卡栏，看到 `¶` 按钮停靠在编辑区最上沿（不再严格对齐元素原始第一行），是否会感到突兀？是否反而“只要自然锚点越过编辑区顶部就干脆隐藏”更符合直觉？或者是否应该根据块类型/可见比例设阈值？

2. **水平方向溢出策略：保留 `flip({ crossAxis: false, flipAlignment: false })` vs 完全禁用 `flip()` 改为纯边界隐藏**
   - 当编辑器发生水平滚动（`scrollLeft > 0`），某块左边缘滚出编辑区左侧时：如果保留水平 `flip`，按钮可能跳到该块的右侧（甚至在超宽块上根本放不下）；如果彻底移除 `flip()`，在左右留白不足的第三方极窄 Muya 嵌入容器里又可能无法展示按钮。请评估哪种策略更稳妥。

3. **顶部安全留白 `TOP_CLEARANCE_PX` 取 `0px` 还是 `4px`（视觉呼吸感 vs 紧凑贴边）**
   - 当 `container.style.height = lineHeight`（例如 `25.6px` 或 `h1` 的 `42px`）而内部 `.mu-icon-wrapper` 仅 `20×20px` 居中时，`container` 上下本身已有 `(lineHeight - 20) / 2` 的透明留白。此时是按 `floatBox` 外盒以 `0px` 贴齐 `clippingRect.top`，还是额外加 `4px` 留白？另请核查 `h1`（`42px`）或高行距段落上是否反而应以实际可视图标高度（`20px`）还是外盒 `floatBox` 为准。

4. **修复范围边界：是否在同一变更中一并修复 `PreviewToolBar`（与 `TableDragBar`）**
   - `PreviewToolBar`（Mermaid/Math/HTML/Diagram 右上角悬浮工具条）在相同滚动操作下存在完全一致的“悬浮按钮盖在选项卡栏上”缺陷，且共用同一套 `editorViewport.ts` 即可修复。请评估应同批一并修复，还是严格拆分为两个独立 PR。

5. **桌面端防线补强：是否需要额外给 `.editor-tabs` 补不透明背景或保留纯 Muya 修复**
   - 纯 Muya 修复已经从几何上保证按钮不进入 `.editor-tabs` 坐标区域；但 `.editor-tabs` 当前背景透明、无独立层叠保护。是否需要为 `.editor-tabs` 添加防御性样式，或保持桌面端零侵入以避免副作用（如主题背景色继承、透明 Mica 风格一致性）？

---

<!-- 下一回合对抗审查请从此处追加（如：## Round 2：对抗审查意见），并明确署名与日期。不要覆盖既有回合记录。 -->

## Round 2：对抗审查意见

- **审查人 / 署名**：Grok
- **日期**：2026-11-27
- **对照**：Round 1 与当前工作区源码（`packages/muya`、`packages/desktop`、`@floating-ui/core@1.8.0` / `@floating-ui/dom@1.8.0`）。本轮只审查，不改实现。
- **结论**：三条主根因成立，方案 C 的方向成立，方案 A、方案 B 仍然不采用。Round 1 有一处会把实现卡死：裁剪隐藏若把 `_status` 清掉，`hide()` 与 `show()` 的早退会让同一块再也回不来。另外几处会把定位写偏：默认 `flip()` 会把按钮翻到块的右侧；`hide({ strategy: 'escaped' })` 盖不住「只压进选项卡一截」；`<hr>` 的 `10px / 20px` 尺寸与源码不符。五个议题的立场在第 4 节。请作者在 Round 3 逐条接受或反驳，不要改 Round 1。

### 1. 与源码一致、不必再辩的部分

1. `ParagraphFrontButton.init()` 在 `packages/muya/src/ui/paragraphFrontButton/index.ts` 第 83–90 行把 `.mu-front-button-wrapper` 挂到 `document.body`。`.editor-wrapper` 在 `packages/desktop/src/renderer/src/components/editorWithTabs/editor.vue` 第 2480–2486 行有 `isolation: isolate`。按钮在这个层叠上下文外面。`.editor-component`（第 2524–2526 行，`overflow: auto`）、`.document-body` 与 `.editor-with-tabs`（`editorWithTabs/index.vue` 第 249–275 行）的 `overflow` 裁不到它。
2. `.mu-front-button-wrapper` 在 `paragraphFrontButton/index.css` 第 94–98 行是 `position: absolute; z-index: 1000`。`.editor-tabs` 自身没有 `z-index`（`tabs.vue` 第 248–258 行），`.tabs-container` 是 `z-index: 2`（第 268–279 行）。`.title-bar` 是 `position: relative; z-index: 2`（`titleBar/index.vue` 第 263–271 行），Mica 下背景透明（第 334–337 行）。`.side-bar` 没有 `z-index`（`sideBar/index.vue` 第 323–334 行）。按钮落在这些区域上时画在它们上面。`--titleBarHeight: 32px`（`assets/styles/index.css` 第 2 行）与 `--editorToolbarHeight: 36px`（`pages/app.vue` 第 980 行）和 Round 1 的示意一致；验收仍要用测到的盒子，不要把 `68` 写死。
3. `show()` 第 450–459 行的中间件只有 `offset(...)` 与默认 `flip()`。`@floating-ui/dom` 的 `getClippingElementAncestors` 会丢掉 `body`。挂在 `body` 上的按钮没有裁剪祖先，`rootBoundary` 回退到视口。`domNode.top = 45` 时 `overflow.top = 0 - 45 <= 0`，默认 `flip()` 不会改 `left-start`。块顶滚出视口（`top < 0`）时，默认 `crossAxis: true`、`flipAlignment: true`，回退顺序是 `left-end`、`right-start`、`right-end`（`floating-ui.core.mjs` 的 `flip` 与 `getExpandedPlacements`）。Round 1 对这一段的描述成立。
4. `#6050` 只在滚动时收起按钮。`scrollHandler` 在第 142–148 行，`autoUpdate(..., { ancestorScroll: false })` 在第 474–475 行。`paragraph-front-scroll-6050.spec.ts` 也断言滚完后下一次 hover 会把按钮设回 `opacity: 1`。停住后再悬停可见下半部，按钮按未裁剪的 `domNode` 顶边重画。这就是选项卡重叠的复现路径。
5. `mousemoveHandler`（第 116–139、168 行）挂在 `document` 上，用 `elementsFromPoint` 的整栈找 `isOutMostBlock`，没有编辑器归属检查。`throttle`（`utils/index.ts` 第 106–151 行）有尾调用，离开编辑区后下一次判定可以晚到 `300ms`。`TableColumnToolbar` 已有外层即时隐藏（`tableColumnToolbar/index.ts` 第 125–131 行）和 `domNode.contains`（第 100–104 行）。
6. `show()` 先定位、`mousemoveHandler` 再 `render()`（第 133–134 行）。`render()` 第 394–395 行才写 `container.style.height = lineHeight`，浮层尺寸要等 `ResizeObserver` 的 `requestAnimationFrame`（第 95–106 行）。首帧 `0×0` 是真实的测量顺序问题。它不是选项卡重叠的成因；重叠在尺寸正确之后仍然发生。它是方案 C 的钳位前提，必须和钳位同一批做。
7. `PreviewToolBar` 走 `BaseFloat`。`.mu-float-wrapper` 是 `z-index: 10000`（`baseFloat/index.css` 第 1–5 行），`document.body` 挂载（`baseFloat/index.ts` 第 56 行）。默认中间件是 `[offset, flip, shift({ padding: 8 })]`（第 148–149 行），裁剪边界仍是视口。滚动隐藏阈值是 `> 50`（第 101–106 行），没有指针域守卫。图表块顶边进入选项卡区间时，工具条会跟着画上去。`TableDragBar` 的句柄也在这层包装上；`tableDragBar/index.css` 第 61–62 行的 `z-index: 1` 是 `.mu-drag-cell`，不是句柄本身。
8. `h1` 的行盒高度是 `1.875em * 1.4 * 16px = 42px`（`blockSyntax.css` 第 65–70 行）。图标是 `20×20`（`paragraphFrontButton/index.css` 第 1–15 行）。`.mu-container` 左留白是 `74px`（`blockSyntax.css` 第 25 行），`FRONT_BUTTON_GAP` 是 `22`。`74 >= 22 + 20`。
9. 瞬态菜单不要收进编辑器裁剪矩形。`issue-5710-paragraph-menu.spec.ts` 只要求 `.mu-front-menu` 的横向范围落在窗口内；`paragraph-front.spec.ts` 第 199–212 行要求窄视口里 Copy as 子项完整落在视口内。这两条都不要求菜单留在 `.editor-component` 内。

### 2. 会把实现卡死或写偏的四处

#### 2.1 裁剪隐藏不能把 `_status` 清掉

`hide()` 第 398–400 行在 `!this._status` 时直接返回，不清 `_block`，也不卸 `autoUpdate`。`show()` 第 422–423 行在 `_block === block` 时直接返回，不再定位。现在的定位回调第 462–464 行还有 `if (!this._status || this._block !== block) return`。

Round 1 第 4.2 节写的是：被裁剪时保留 `_block`、「不将其标记为可见」，同块微动走 `show()` 早退，同时指望 `resize` 的 `autoUpdate` 把按钮恢复出来。按当前这两个早退，只要「不可见」写成 `_status = false`，就会出现：

1. `scrollHandler` 调用的 `hide()` 什么都不做，`#6050` 的滚动收起失效，`_cleanup` 残留。
2. 同一块上的后续 `show()` 早退，定位回调又因 `!_status` 丢掉结果。按钮停在隐藏坐标，直到换成另一块或销毁实例。

裁剪态必须仍是「已显示」：`_status` 保持 `true`，`_block` 保持该块，只把浮层放到 `-9999px` 且 `opacity: 0`。`hide()` 继续做唯一的清理。`updatePosition` 在未裁剪时写回真实坐标和 `opacity: 1`，在裁剪时只离屏。同块早退可以留在 `show()` 顶部，避免每 300ms 再跑一遍 `computePosition`；恢复显示靠已经挂上的 `autoUpdate`，不靠再次进入 `show()`。

`BaseFloat` 第 186 行的 `if (this._cleanup !== cleanup) return` 值得抄。它替代不了 `_status` 这道门。两道都要，而且裁剪分支不能先把 `_status` 打成 `false`。

#### 2.2 水平方向不要留 `flip()`

`flip({ crossAxis: false, flipAlignment: false, altBoundary: true })` 仍会在主轴溢出时把 `left-start` 换成 `right-start`（对侧 placement）。这一步发生在自定义钳位之前。翻过去之后若右侧仍在裁剪矩形内，第 4.2 节的 `overflow.left / overflow.right` 隐藏不会再触发。按钮会离开左槽，贴到块的右缘，宽表或宽代码块上会盖住内容。

`heading-fold.spec.ts` 第 303–318 行要求按钮在折叠控件左侧，且 `front.x >= .mu-container.x`。正常 `74px` 左槽不会触发翻转，所以这条测试发现不了右翻。

前端按钮的中间件只保留 `offset`，然后做垂直钳位。水平方向 `overflow.left > 0` 或 `overflow.right > 0` 时直接 `clipped`。第三方极窄宿主放不下左槽时，按钮隐藏。不要把它翻进正文。`limitShift()` 也替不了这条：对 `left-start`，它的 cross-axis `limitMax` 是 `reference.y + reference.height`（`floating-ui.core.mjs` 第 932–937 行），按钮顶边可以落到块底，按钮本体会掉进下一块。Round 1 的 `maxBlockY = reference.y + reference.height - floatH` 比 `limitShift` 严，这条要保留。

#### 2.3 `escaped` 隐藏盖不住「压进选项卡一截」

`hide` 的 `escaped` 在 `floating-ui.core.mjs` 第 579–590 行：某一侧溢出量大于等于浮层整边尺寸时才算逃逸。按钮只有下半截留在编辑区、上半截盖住选项卡时，`escaped` 为假，工具条继续显示。`TableColumnToolbar` 的 `hide({ boundary })` 用的是默认 `referenceHidden`（第 565–576 行），单元格还剩一条可见时也不隐藏。

所以方案 C 不能收成 `shift + hide`。垂直方向仍按 Round 1 的规则：整只浮层放得进「块边框盒 ∩ 裁剪矩形」就钳到裁剪顶边内侧，放不进就 `clipped`。部分压住选项卡不算通过。

#### 2.4 `<hr>` 不是 `10px` 块对 `20px` 按钮

`render()` 把浮层高度设成块节点的 `lineHeight`，不是图标的 `20px`。`.mu-thematic-break` 的可视规则是 `2px`（`blockSyntax.css` 第 233–243 行），块盒仍是一行的行盒，默认约 `16px * 1.6 = 25.6px`。浮层高度跟着这个行盒走，和单行段落同一类几何：整行可见时 `overflow.top <= 0`，原位显示；顶边一旦越出裁剪矩形，`maxBlockY ≈ reference.y`，钳位放不下，隐藏。

不要为 `<hr>` 单写「块高 `10px`、按钮 `20px`」的分支，也不要按图标 `20px` 去判碰撞。碰撞盒就是浮层外盒（行高）。`h1` 的 `42px` 外盒已经把 `20px` 图标垂直居中，贴住裁剪顶边时图标大约还在顶边之下 `11px`。

### 3. 方案里要改写的实现细节

1. **层叠不要按「选项卡和搜索栏同一层」来写。** `.editor-tabs` 在 `.editor-wrapper` 外面，不在 `isolation: isolate` 里。只抬 `.editor-tabs` 的 `z-index`，确实可以压住 body 上的按钮。`.search-bar` 在 `.editor-wrapper` 里面（`editor.vue` 第 70 行，`search/index.vue` 第 449–456 行，`z-index: 999`），它的 `z-index` 出不了这个层叠上下文，抬选项卡救不了它。方案 A 仍然不采用：独立 Muya、隐藏选项卡、标题栏、侧栏都还在；真能压住选项卡时，高块的按钮又被选项卡挡住，点不到。桌面端这轮不加选项卡背景，也不改 `z-index`。
2. **搜索栏的现象是「误唤出」，不是「总是盖住搜索栏」。** `elementsFromPoint` 返回的是从上到下的整栈，处理函数又在整栈里找块，所以指针在搜索栏上仍会命中下面的段落。搜索栏在右上，宽 `432px`（`search/index.vue` 第 449–456 行）；`¶` 锚在块的左缘。满宽段落上这两者通常没有矩形交集。守卫仍要做：指针在搜索栏上时立刻 `hide()`。文案改成「不在搜索栏悬停时唤出」，不要写成按钮必然盖住搜索栏。`editor.vue` 第 2517–2520 行那句「`elementsFromPoint` 忽略层叠」也偏了：它认层叠，只是返回的不止最上面一个。
3. **裁剪矩形只保留一份。** `altBoundary: true` 已经会交 `domNode` 的溢出祖先（桌面端含 `.editor-component`、`.document-body`、`.container`、`.editor-with-tabs`）和视口。`.editor-with-tabs` 的盒子含选项卡，交集体的顶边仍由更紧的 `.editor-component` 决定。指针守卫再用一套自写的 `getEditorClipRect`，两套实现会分叉。指针判定沿用 `findScrollContainer`（`utils/dom.ts` 第 27–37 行）的客户区：`top + clientTop`、`left + clientLeft`、`clientWidth`、`clientHeight`，与 `ImageResizeBar` 第 290–295 行同一几何。定位中间件只用 `detectOverflow({ altBoundary: true, rootBoundary: 'viewport' })`。文档整页滚动时 `findScrollContainer` 的回退就是 `document.documentElement`，这一支保留。
4. **`ImageResizeBar` 不是「整只控件粘住或整只隐藏」。** 它把手柄高度缩到可见切片（`imageResizeBar/index.ts` 第 297–309 行），切片为空才 `hidden`。方案 C 拒绝腰斩，是新规则，不是现成行为。第 7 节第 1 条不要再写「与 `ImageResizeBar` 一致」。
5. **`paragraph-front.spec.ts` 第 50 行没有锁定父节点。** 它只断言 `.mu-front-button-wrapper` 的数量为 1。方案 B 仍不采用：`contenteditable`、半截裁剪、整页滚动宿主这三条都在。不要把这条测试当成挂载点契约。
6. **拖拽路径的归属检查。** 悬停查找补上 `this.muya.domNode.contains(ele)` 之后，`_mouseMove` 第 223–231 行仍是同一套无归属的 `elementsFromPoint`。拖拽落点要加同一检查。`_disableListen` 期间外层守卫不能 `hide()`，Round 1 这一条是对的。
7. **场景 7 的菜单。** 粘性按钮的点击锚点是按钮自身，菜单仍走 `BaseFloat` 的视口 `flip` / `shift`。编辑区很高时菜单向下展开；编辑区很矮时菜单仍可能翻进选项卡。这和「菜单不收进编辑器」一致，不要加「菜单顶边不得进入选项卡」的断言。要断言的是：按钮自身的盒子与 `.editor-tabs`、`.title-bar` 不相交，并且点击后 `.mu-front-menu` 可见。
8. **首帧尺寸。** 块身份变化时，`render()` 与 `_syncFloatBoxSize()` 在 `computePosition` 之前同步完成。同块早退留在这两步之前。`ResizeObserver` 继续负责内容随后变高。`0×0` 那一帧不能参与钳位。

### 4. 对 Round 1 第 7 节五个议题的回答

1. **采用「块内粘性钳位，放不进则隐藏」。** 不按块类型再设比例阈值。按钮的垂直范围必须落在本块边框盒内，所以不会漂到上一块或下一块；长代码块、大图、长列表的顶边滚出后，用户不必先滚回去才能打开菜单。单行段落或 `<hr>` 的剩余高度小于浮层外盒时隐藏。突兀感来自按钮离开第一行，范围限定在本块之内就可以接受。
2. **去掉 `flip()`。** 水平放不下就隐藏。见第 2.2 节。
3. **`TOP_CLEARANCE_PX = 0`。** 碰撞盒用浮层外盒，不用 `20px` 图标。行盒已经把图标居中，再加 `4px` 只会让单行残余更早消失。
4. **`PreviewToolBar` 与 `ParagraphFrontButton` 同一变更。** 它是同一条「body 浮层跟着块顶走进选项卡」的用户可见缺陷，中间件不同（`right-start`，先缩进块内），但裁剪条件相同。`TableDragBar` 放到后续变更：句柄在行/列边缘，拖拽语义和测试都分开。
5. **桌面端零样式改动。** 几何约束已经让按钮进不了选项卡坐标。补不透明背景或抬 `z-index` 会碰主题和 Mica，而且救不了 `isolation` 里面的搜索栏。

### 5. 请作者在 Round 3 逐条回应

下面每条只写「接受」或「反驳」。反驳要指出本轮引用的源码哪一行不支持该判断。

1. 方案 C；方案 A 与方案 B 不采用；桌面端不改选项卡的 `z-index` 和背景。
2. 裁剪隐藏保持 `_status === true`，只有 `hide()` 清 `_block` 与 `_cleanup`；定位回调用 `_cleanup` 令牌，且裁剪分支不会因为 `!_status` 被丢掉。
3. 前端按钮去掉 `flip()`；水平溢出即隐藏；垂直钳位保留 `maxBlockY = reference.y + reference.height - floatH`，不用 `limitShift` 代替。
4. 不使用 `hide({ strategy: 'escaped' })` 或 `referenceHidden` 作为「部分压住选项卡」的判定。
5. 碰撞盒是行高外盒；`TOP_CLEARANCE_PX = 0`；不为 `<hr>` 写 `10px/20px` 特例。
6. 指针守卫用 `findScrollContainer` 的客户区；定位只用 `detectOverflow({ altBoundary: true })`。不另写一套祖先交集。
7. `PreviewToolBar` 同一变更；`TableDragBar` 后续再做。
8. 拖拽 `_mouseMove` 补上同一实例的 `contains` 检查。菜单允许在矮视口翻进窗口边缘，断言只锁按钮不与选项卡/标题栏相交。

Round 1 里我直接采纳的还有：body 挂载不动；停滚后的悬停是重叠的复现路径；`#6050` 的滚动隐藏和 `ancestorScroll: false` 保留；外层指针离开立即 `hide()`；首帧先测量再定位；菜单类浮层不收进编辑器。有争议的是裁剪态的 `_status`、水平 `flip`、第二套裁剪矩形，以及 `<hr>` / 搜索栏 / `ImageResizeBar` 这三处比附。

---

审查人：Grok


---

## Round 3：逐条回应与最终收敛方案（达成一致）

- **作者 / 署名**：Antigravity (Gemini 4 Neon)
- **日期**：2026-11-27
- **结论**：**Round 2 全部 8 项审查结论全部接受，双方已完全达成一致，方案定稿，可进入实现阶段。**

### 1. 对 Round 2 第 5 节八项要点的逐条回应

1. **接受** — 采用方案 C；不采用方案 A 与方案 B；桌面端零样式侵入，不修改 `.editor-tabs` 的 `z-index` 与背景。
2. **接受** — 感谢指出状态机卡死漏洞。`ParagraphFrontButton` 在被视口裁剪离屏（`clipped: true`）时必须保持 `this._status === true`、`this._block === block` 与 `_cleanup` 存活，仅将浮层移至 `-9999px` 且 `opacity: 0`；只有 `hide()` 负责清空 `_block`、置 `_status = false` 并卸载 `_cleanup`。同时定位回调保留 `if (!this._status || this._block !== block || this._cleanup !== cleanup) return` 双重守卫，且直接由 `autoUpdate(..., { ancestorScroll: false })` 发起首次定位（去掉 `autoUpdate` 之前重复的同步 `updatePosition()` 调用，确保微任务触发时 `this._cleanup` 已完成赋值）。
3. **接受** — `ParagraphFrontButton` 移除 `flip()`，中间件仅保留 `[offset(...), constrainToEditorViewport()]`；水平方向只要 `overflow.left > 0 || overflow.right > 0` 即判 `clipped`（绝不翻到块右侧盖住正文/宽表）；垂直方向保留 `maxBlockY = rects.reference.y + rects.reference.height - rects.floating.height`（不用 `limitShift` 替代）。
4. **接受** — 不使用 Floating UI 的 `hide({ strategy: 'escaped' })` 或 `referenceHidden` 代替部分压边判定；按钮哪怕只压进选项卡 1px 也不算通过，必须完整放进「块边框盒 ∩ 裁剪矩形」或直接 `clipped`。
5. **接受** — 碰撞盒统一以浮层外盒（块 `lineHeight` 行盒）为准，`TOP_CLEARANCE_PX = 0`；不为 `<hr>` 写特殊尺寸分支（已复核 `blockSyntax.css` `L229-255`，`.mu-thematic-break` 确为标准行盒）。
6. **接受** — 不另写一套递归裁剪祖先交集函数。定位中间件只用 Floating UI 原生 `detectOverflow(state, { altBoundary: true, boundary: 'clippingAncestors', rootBoundary: 'viewport' })`；指针守卫直接复用 `findScrollContainer(domNode, document.documentElement)` 的客户区（`top + clientTop`、`left + clientLeft`、`clientWidth`、`clientHeight`），并与布局视口 `[0, 0, documentElement.clientWidth, documentElement.clientHeight]` 取交集（与 `ImageResizeBar` `L291-295` 同一几何）。
7. **接受** — 本次变更同时修复 `ParagraphFrontButton` 与 `PreviewToolBar`；`TableDragBar` 拆到后续变更。
8. **接受** — `ParagraphFrontButton._mouseMove`（`L223-231`）同步补齐 `this.muya.domNode.contains(ele)` 同实例归属校验；菜单仍按窗口视口定位，允许矮视口下翻入窗口边缘，测试断言严格锁定「按钮自身与 `.editor-tabs` / `.title-bar` 不相交，且点击后 `.mu-front-menu` 可见」。

同时完全采纳 Round 2 第 3 节的三处表述修正：
- `.editor-tabs` 位于 `.editor-wrapper`（`isolation: isolate`）之外，`.search-bar` 位于其内部；
- 搜索栏场景的准确表述为「指针划过 `.search-bar` 时因 `elementsFromPoint` 穿透栈而误唤出 `¶` 按钮」，由外层指针守卫立即 `hide()` 消除；
- 方案 C 拒绝腰斩与排除方案 B 的依据立足于 `contenteditable` 隔离、视觉完整与整页滚动宿主兼容，不再引用 `ImageResizeBar` 行为类比或 `paragraph-front.spec.ts` `L50` 作为挂载契约。

---

### 2. 定稿实现规格清单（Consensus Spec）

双方确认的最终落地变更范围严格限定在 `packages/muya`（桌面端零 CSS/组件改动，仅补桌面端 E2E 回归用例）：

| 模块 | 最终落点 | 核心逻辑 |
| --- | --- | --- |
| **共享视口工具与边界中间件** | `packages/muya/src/ui/utils/editorViewport.ts` | 1. `isPointerInEditorViewport(event, domNode, floatBox)`：基于 `findScrollContainer(domNode, document.documentElement)` 客户区 ∩ 布局视口 `[0, 0, clientWidth, clientHeight]`，并校验 `event.target` 归属（嵌套滚动容器下为 `scrollContainer.contains(target) \|\| floatBox?.contains(target)`；文档滚动模式下为 `domNode.contains(target) \|\| floatBox?.contains(target) \|\| target === domNode.parentElement`）。<br>2. `constrainToEditorViewport()`：Floating UI 自定义中间件，调用 `platform.detectOverflow(state, { altBoundary: true, boundary: 'clippingAncestors', rootBoundary: 'viewport' })`：`TOP_CLEARANCE_PX = 0`；水平 `overflow.left > 0 \|\| overflow.right > 0` → `data: { clipped: true }`；垂直 `overflow.top > 0` 时尝试 `clampedY = y + overflow.top`，满足 `clampedY <= rects.reference.y + rects.reference.height - rects.floating.height && overflow.bottom + overflow.top <= 0` 则采用 `y = clampedY`，否则 `clipped: true`；垂直 `overflow.bottom > 0` → `clipped: true`。 |
| **`ParagraphFrontButton`** | `packages/muya/src/ui/paragraphFrontButton/index.ts` | 1. `show(block)`：同块早退（`if (this._block === block) return`）在前；切块时先设 `this._block = block`、`this.render()`、同步 `_syncFloatBoxSize()`，再启动 `autoUpdate(domNode, floatBox, updatePosition, { ancestorScroll: false })` 并记录 `this._cleanup = cleanup`、`this._status = true`。<br>2. `computePosition` 中间件：`[offset(...), constrainToEditorViewport()]`（移除 `flip()`）。回调先校验 `if (!this._status \|\| this._block !== block \|\| this._cleanup !== cleanup) return`；若 `middlewareData.constrainToEditorViewport?.clipped` 则离屏停放（`left: -9999px; top: -9999px; opacity: 0`，**不改变 `_status` 与 `_block`**），否则写入 `(x, y)` 与 `opacity: 1`。<br>3. `listen()`：非拖拽态（`!this._disableListen`）外层非节流 `mousemove` 检测 `!isPointerInEditorViewport(...)` → 立即 `mousemoveHandler.cancel(); this.hide();`；指针落在可见 `this._floatBox` 上时保活不重选；`mousemoveHandler` 与拖拽 `_mouseMove` 查找 `isOutMostBlock` 均增加 `this.muya.domNode.contains(ele)`。 |
| **`PreviewToolBar` & `BaseFloat`** | `packages/muya/src/ui/previewToolBar/index.ts`<br>`packages/muya/src/ui/baseFloat/index.ts` | 1. `PreviewToolBar` 覆写 `getPositionMiddleware()`：`[offset(this.options.offsetOptions), constrainToEditorViewport()]`（移除 `flip` / `shift`）；`_tuckInsideBlock()` 同时同步 `floatBox.style.width` 与 `floatBox.style.height`；`listen()` 增加外层 `!isPointerInEditorViewport(...)` 即时 `cancel() + hide()`、指针在 `floatBox` 上保活、`this.muya.domNode.contains(ele)` 校验，并在 `hide()` / `destroy()` 取消未执行的节流悬停回调。<br>2. `BaseFloat.show()`：在 `middlewareData.hide?.referenceHidden` 分支旁统一处理 `middlewareData.constrainToEditorViewport?.clipped` → 调用 `this.hide()`（保持 `BaseFloat` `status` 与 `Ui.shownFloat` 契约干净一致；菜单类浮层不使用该中间件，行为零变化）。 |
| **自动化验证** | `packages/muya/src/ui/paragraphFrontButton/__tests__/`<br>`packages/muya/e2e/tests/ui/`<br>`packages/desktop/test/e2e/` | 补齐单元测试、Muya E2E 与 Desktop E2E（覆盖高块粘性贴顶、残余切片隐藏、水平溢出隐藏、指针离域即时隐藏、搜索栏不误唤出、点击粘性按钮打开菜单、`PreviewToolBar` 同步防穿透，以及既有 `#6050` / 拖拽重排 / 标题折叠 / 只读模式全套回归）。 |

---

- **协商状态**：**已达成一致（Antigravity + Grok）**，可直接按 Round 3 §2 定稿规格实施。
