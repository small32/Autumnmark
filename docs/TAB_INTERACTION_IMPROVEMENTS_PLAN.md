# 标签页交互优化修改计划（未保存圆点悬停优先级 & 双击关闭标签页）

- **作者**：Antigravity
- **日期**：2026-11-26
- **状态**：已达成共识（第 3 轮定稿，待确认后实施）
- **关联代码基线**：`packages/desktop`（对应提交基线 `13240db7` 及当前工作区）

---

## 1. 需求拆解与语义确认

本次包含两项标签页交互优化需求：

1. **未保存小圆点与关闭按钮的悬停优先级调整**：
   - 现状：当标签页对应的文档存在未保存修改（`!file.isSaved`）时，关闭按钮位置显示未保存小圆点；鼠标移到标签页上时小圆点仍保持显示且关闭按钮保持隐藏，只有鼠标精准移到关闭按钮区域上方时才隐藏小圆点并显示关闭按钮。
   - 目标：改为**鼠标移到标签页（整个标签项）时即优先显示关闭按钮、隐藏未保存小圆点**；鼠标移出后恢复显示未保存小圆点。
2. **新增双击标签页关闭标签页功能**：
   - **语义澄清**：原始需求表述为「添加书籍标签页关闭标签页的功能」。经全仓库检索（`packages/desktop/src`、`static/locales` 等目录均无「书籍 / book」相关标签页功能），结合中文拼音输入习惯（`shuangji` / `shuji`）及语境，本文按**「双击标签页关闭标签页」**制定方案。若需求方原意另有指代，请在首轮评审中直接叫停纠正。
   - 目标：在顶部选项卡栏双击某个标签页时，触发与点击关闭按钮 / 中键点击一致的关闭流程（复用 `editorStore.CLOSE_TAB(file)`，完整保留未保存确认弹窗、最后标签返回欢迎页、绘图标签关闭前钩子等语义）。

---

## 2. 现状代码核查

### 2.1 顶部选项卡栏：`packages/desktop/src/renderer/src/components/editorWithTabs/tabs.vue`

- **事件绑定（L11–L49）**：
  - `<li>` 当前仅绑定 `@click.stop="selectFile(file)"`、`@click.middle.stop.prevent="removeFileInTab(file)"`、`@contextmenu.prevent="handleContextMenu($event, file)"`，**没有 `@dblclick` 监听**。
  - 内部 `<button class="plain-button close-icon">` 绑定 `@click.stop="removeFileInTab(file)"`，**没有 `@dblclick.stop`**。
  - 内部 `<span class="unsaved-dot" />` 位于 `close-icon` 之前，未设置 `aria-hidden="true"` 与 `pointer-events: none`。
- **样式规则（L225–L279，由历史提交 `40182cfb` / `#5804` 引入）**：
  - 普通标签：`& > li:hover > .close-icon` 与 `& > li > .close-icon:focus-visible` 将 `.close-icon` 设为 `opacity: 1`。
  - 未保存标签（`& > li.unsaved`）：
    - L265–L267 显式覆盖 `& > .close-icon { opacity: 0; }`。由于 `.tabs-container > li.unsaved > .close-icon` 与 `.tabs-container > li:hover > .close-icon` 选择器权重相同且声明靠后，导致鼠标悬停 `li.unsaved` 时关闭按钮仍被压制为 `opacity: 0`。
    - L271–L278 仅在 `&:has(> .close-icon:hover)` 时把 `.close-icon` 设为 `opacity: 1`、把 `.unsaved-dot` 设为 `visibility: hidden`。
    - **连带隐藏缺陷**：L276 使用 `&:focus-within > .unsaved-dot { visibility: hidden; }`，而关闭按钮仅在 `:focus-visible` 时显形。当用户鼠标点击未保存标签的关闭按钮、在保存确认弹窗中点「取消」后将鼠标移开时，`<button class="close-icon">` 仍保留 DOM `:focus`（因此 `:focus-within` 为真）但 `:focus-visible` 为假，结果**未保存圆点被隐藏且关闭按钮也是 `opacity: 0`，两者同时消失**。

### 2.2 侧边栏「已打开的文件」：`packages/desktop/src/renderer/src/components/sideBar/treeOpenedTab.vue`

- 历史提交 `40182cfb`（`fix(desktop): align tab and sidebar dirty actions (#5804)`）刻意将 `tabs.vue` 与 `treeOpenedTab.vue` 的脏状态圆点 / 关闭按钮行为保持一致。
- `treeOpenedTab.vue` L114–L135 存在与 `tabs.vue` 完全同构的 CSS 规则（`.unsaved.opened-file > .close-icon { opacity: 0 }` + `:has(> .close-icon:hover)` + `:focus-within::before`）。

### 2.3 拖拽重排：`packages/desktop/src/renderer/src/components/useTabReorder.ts`

- 顶部标签栏（`tabs.vue:85`）和侧边栏已打开文件列表（`tree.vue:332`）共用 `useTabReorder`。
- 配置了 `slideFactorX/Y = DRAG_THRESHOLD_PX (5)`，并在 `moves` 中排除了 `handle?.closest('button')`。
- 核查 `packages/desktop/node_modules/dragula/dragula.js`（L88–L155、L236–L254）：
  - `mousedown` 在 `grab()` 中调用 `e.preventDefault()`（可防止双击选中文本，但 Chromium 仍会正常派发 `mouseup` → `click` → `dblclick`）。
  - 指针位移 ≤ 5px 时不会进入拖拽（`drake.dragging` 保持 `false`），双击可正常触发 `dblclick`。
  - 指针位移 > 5px 时会触发 `drag` → `mouseup` 时触发 `drop`/`cancel` → `dragend`，但 `dragula` 自身在 `mouseup` 阶段就会清空 `_grabbed`，不会拦截随后同一事件轮次可能由浏览器合成的 `click` / `dblclick`（例如快速单击后立刻拖出再拖回原标签释放）。

### 2.4 标签关闭链路：`editor.ts`、`windowSession.ts`、`sessionHost.ts`

- `tabs.vue` 的 `removeFileInTab(file)` 调用 `editorStore.CLOSE_TAB(file)`（`editor.ts:754`）→ `session.close([target.id])` → `WindowSession._close(ids)`（`windowSession.ts:600`）。
- 对于普通 Markdown 托管文档，`sessionHost._closeDocuments`（`sessionHost.ts:1429`）已有 `this._tabClosePending` 单飞锁防止重入弹窗。
- **缺口**：对于嵌入式/独立绘图标签页（`drawingEditorTabs`），`WindowSession._close` 在渲染进程直接 `await drawing.beforeClose?.()`（`windowSession.ts:610–613`），未经过 `sessionHost._tabClosePending`，也没有渲染进程侧的关闭单飞锁。

### 2.5 主题与全局样式核查

- 检索 `packages/desktop/src/renderer/src/assets/` 下全部样式和主题文件，仅有 `graphite.theme.css:133` 设置了 `.editor-tabs { background-color: #f3f3f3; }`，没有任何主题覆盖 `.unsaved-dot`、`.close-icon` 或 `.opened-file` 的显隐规则。

---

## 3. 修改方案一：未保存圆点与关闭按钮悬停优先级

### 3.1 核心显示不变量

对任意未保存项（`li.unsaved` / `.unsaved.opened-file`），关闭按钮与未保存圆点构成**严格互补关系**，绝不出现重叠或双双消失：

- **显示关闭按钮（`opacity: 1`）** $\iff$ `项处于 :hover` $\lor$ `子关闭按钮处于 :focus-visible`
- **隐藏未保存圆点（`visibility: hidden`）** $\iff$ `项处于 :hover` $\lor$ `项满足 :has(> .close-icon:focus-visible)`

完整状态表：

| 文档状态 | 交互状态 | 关闭按钮 `.close-icon` | 未保存圆点 |
| --- | --- | --- | --- |
| 已保存 | 静置 | `opacity: 0` | 不渲染（`display: none` / 无伪元素） |
| 已保存 | 悬停标签任意位置 | `opacity: 1` | 不渲染 |
| 已保存 | 键盘聚焦关闭按钮（`:focus-visible`） | `opacity: 1` | 不渲染 |
| 未保存 | 静置 | `opacity: 0` | 显示（`display: block` + `visibility: visible`） |
| 未保存 | 悬停标签任意位置（含标题、锁图标、关闭按钮） | `opacity: 1` | 隐藏（`visibility: hidden`） |
| 未保存 | 键盘聚焦关闭按钮（`:focus-visible`） | `opacity: 1` | 隐藏（`visibility: hidden`） |
| 未保存 | 鼠标点关闭 → 弹窗点取消 → 鼠标移出（`:focus` 真、`:focus-visible` 假） | `opacity: 0` | **保持显示**（修复原 `:focus-within` 缺陷） |
| 未保存 | 拖拽浮动镜像（`.gu-mirror`，带 `pointer-events: none`） | `opacity: 0` | 显示（镜像不触发 `:hover`） |

### 3.2 `tabs.vue` 具体改动

File: `packages/desktop/src/renderer/src/components/editorWithTabs/tabs.vue`

1. 模板中为装饰性未保存圆点补充无障碍属性：
   ```html
   <span class="unsaved-dot" aria-hidden="true" />
   ```
2. CSS 中：
   - 在 `& > li > .unsaved-dot` 增加 `pointer-events: none;`，确保圆点永不抢占指针命中。
   - 移除 `& > li.unsaved` 中多余的 `& > .close-icon { opacity: 0; }` 与 `&:has(> .close-icon:hover) > .close-icon` 覆盖规则，直接复用 `& > li` 已有的：
     ```css
     &:hover > .close-icon,
     & > .close-icon:focus-visible {
       opacity: 1;
     }
     ```
   - 将 `& > li.unsaved` 精简为：
     ```css
     & > li.unsaved {
       & > .unsaved-dot {
         display: block;
       }
       &:hover > .unsaved-dot,
       &:has(> .close-icon:focus-visible) > .unsaved-dot {
         visibility: hidden;
       }
     }
     ```
   - 说明：Electron 45 内核已原生支持 CSS Nesting 与 `:has()`，且仓库在 `tabs.vue` 与 `treeOpenedTab.vue` 中已广泛使用 `:has()`。
   - 说明：保留 `visibility: hidden`（与既有实现一致），不改用仅 `opacity: 0`，以便：
     1. 鼠标移入瞬间圆点立即消失，不会与淡入中的 `×`（150ms transition）叠加；
     2. Playwright / DOM 计算样式可通过 `visibility === 'hidden'` 清晰断言。

### 3.3 `treeOpenedTab.vue` 同步对齐（建议纳入）

File: `packages/desktop/src/renderer/src/components/sideBar/treeOpenedTab.vue`

鉴于提交 `#5804` 明确要求顶部标签栏与侧边栏「已打开的文件」的未保存/关闭指示器保持一致，建议同步调整 `treeOpenedTab.vue`：

1. 在 `.unsaved.opened-file::before` 增加 `pointer-events: none;`。
2. 删除 `.unsaved.opened-file > .close-icon { opacity: 0; }` 与 `.unsaved.opened-file:has(> .close-icon:hover) > .close-icon, .unsaved.opened-file > .close-icon:focus-visible { opacity: 1; }`，直接沿用 `.opened-file` 自身的 hover / `:focus-visible` 显示逻辑。
3. 将圆点隐藏规则改为：
   ```css
   .unsaved.opened-file:hover::before,
   .unsaved.opened-file:has(> .close-icon:focus-visible)::before {
     visibility: hidden;
   }
   ```

> **范围提示（供评审讨论）**：若评审认为侧边栏「已打开的文件」应保持仅悬停左侧关闭区才切换，可轻易回退该文件改动，不影响 `tabs.vue`。本文建议同步保持视觉与交互一致性。

---

## 4. 修改方案二：双击标签页关闭标签页

### 4.1 交互入口与事件流设计

在 `packages/desktop/src/renderer/src/components/editorWithTabs/tabs.vue` 中：

1. 在 `<li>` 上增加 `@dblclick.stop="handleTabDblClick($event, file)"`：
   ```html
   <li
     v-for="file of tabs"
     :key="file.id"
     ...
     @click.stop="selectFile(file)"
     @click.middle.stop.prevent="removeFileInTab(file)"
     @dblclick.stop="handleTabDblClick($event, file)"
     @contextmenu.prevent="handleContextMenu($event, file)"
   >
   ```
2. 在内部 `<button class="plain-button close-icon">` 上增加 `@dblclick.stop`：
   ```html
   <button
     type="button"
     class="plain-button close-icon"
     :aria-label="t('editor.tabs.close', { name: file.filename })"
     @click.stop="removeFileInTab(file)"
     @dblclick.stop
   >
   ```
   - 目的：用户快速连续双击关闭按钮时，第 1 次 `click` 已触发关闭，阻止 `dblclick` 冒泡到 `<li>` 造成重复调用 `removeFileInTab`。
3. `handleTabDblClick` 实现（含防御性过滤）：
   ```ts
   const handleTabDblClick = (event: MouseEvent, file: IFileState): void => {
     if (event.button !== 0) return
     if (event.target instanceof Element && event.target.closest('button')) return
     if (isDblClickSuppressed()) return
     removeFileInTab(file)
   }
   ```
   - 遵循 `AGENTS.md` 规范：纯条件判断与动作执行分离，处理函数返回 `void`。
   - 点击标签内的 `<el-icon class="reading-lock">` 或文件名 `<span>` 均不是 `button`，双击可正常关闭该标签页。
   - 双击选项卡栏空白区域或右侧 `+`（`.new-file`）按钮不在 `<li>` 内，不触发关闭。

### 4.2 与 `useTabReorder`（拖拽重排）的防误关协同

File: `packages/desktop/src/renderer/src/components/useTabReorder.ts`

- 问题：当用户对某标签进行短距离拖拽（位移 > 5px，触发 Dragula `drag`）并在双击时间窗口内拖回原标签释放时，浏览器有可能在 `mouseup` 同一派发周期内合成 `dblclick`，引发「拖拽重排却误关标签」的破坏性后果。
- 方案：
  1. 在 `useTabReorder` 中维护 `suppressDblClick` 标志及 `clearSuppressionTimer`：
     - `drake.on('drag', ...)`：清理旧 timer 并置 `suppressDblClick = true`。
     - `drake.on('dragend', ...)`：通过 `setTimeout(..., 0)` 在当前输入事件派发轮次（`mouseup` → `click` → `dblclick`）结束后重置 `suppressDblClick = false`。
     - `onCleanup`：清理 timer 并重置 `suppressDblClick = false`。
  2. `useTabReorder` 返回 `{ isDblClickSuppressed: () => boolean }`（原返回 `void`，`tree.vue` 现有忽略返回值的调用完全向后兼容）。
  3. 正常双击（位移 ≤ 5px）不会触发 `drake` 的 `drag` 事件，`suppressDblClick` 始终为 `false`，零延迟、零干扰。

### 4.3 `WindowSession._close` 渲染进程单飞保护

File: `packages/desktop/src/renderer/src/services/windowSession.ts`

- 问题：虽然 `sessionHost._closeDocuments` 对普通 Markdown 文档有 `this._tabClosePending` 单飞锁，但对嵌入式/独立绘图标签页（`drawingEditorTabs`），`WindowSession._close` 会先在渲染进程执行 `await drawing.beforeClose?.()`。若在关闭未完成前再次触发关闭（如快速连点或双击关闭按钮/标签），可能重入 `beforeClose`。
- 方案：在 `WindowSession` 中增加 `private _closing = false`，`_close` 入口检查 `if (this._closing) return`，以 `try { this._closing = true; ... } finally { this._closing = false }` 包裹，使绘图标签页与托管 Markdown 文档拥有一致的单飞重入语义。

### 4.4 关键产品与设计决策（明确边界，供对抗性评审检视）

1. **双击非活动标签页时的事件时序（不延迟单击）**：
   - 浏览器原生派发顺序为 `click(detail=1)` → `click(detail=2)` → `dblclick`。
   - 第 1 次 `click` 会立即执行 `selectFile(file)` 激活该标签；第 2 次 `click` 因 `file.id === currentFile.value?.id` 为空操作；随后 `dblclick` 调用 `CLOSE_TAB(file)` 关闭该标签。
   - **为什么不给 `selectFile` 加 250–300ms 延迟去抖？** 延迟单机切换会让每一次普通切页都出现明显卡顿感，并破坏现有切换/焦点相关 E2E 测试预期。
   - **已知差异（显式接受）**：中键关闭非活动标签不会改变当前活动标签；双击关闭非活动标签因第 1 次单击先激活了目标标签，关闭后由 `FORCE_CLOSE_TAB` 按 `tabs[index] ?? tabs[index - 1] ?? tabs[0] ?? null` 选择相邻标签激活（与先点击切页再关闭一致）。
   - **水平滚动溢出安全性**：若非活动标签原本在右侧边缘仅露出部分，第 1 次单击触发 `scrollActiveTabIntoView()` 左移后，若鼠标指针落到右侧相邻的另一标签上，两次点击的 target 不同，浏览器不会在新标签上触发 `dblclick`，因此不会误关邻近标签。

2. **预览标签页（`file.isPreview === true`）双击策略**：
   - 经代码核查，`tabs.vue` 历史上从未实现「双击标签固定预览页」；固定预览页的入口是编辑内容或**在侧栏文件树 `treeFile.vue` 中双击文件**（`issue-2395-preview-tabs.spec.ts:82–90`）。
   - **方案对比**：
     - **方案 A（推荐，默认采用）**：双击顶部标签栏的任意标签（包括预览标签）均执行关闭，语义统一、无隐藏例外，与中键关闭保持一致。
     - **方案 B（不推荐）**：双击预览标签时改为固定（`isPreview = false`），仅非预览标签关闭。缺点：用户想双击关闭预览标签时会「点不开/关不掉」且斜体变正体，违背「双击标签页关闭标签页」的直觉预期。
   - **文案核查**：`en.json:773`（`Open sidebar files in preview tabs. Editing or double-clicking keeps the tab open.`）与 `zh-CN.json:773`（`单击侧栏文件时复用预览标签页；编辑或双击后保留该标签页`）已以前置语境「sidebar files / 侧栏文件」限定，本次默认不改动文案；若评审认为存在歧义，可补充为「编辑或双击侧栏文件后保留该标签页」。

3. **侧边栏「已打开的文件」（`treeOpenedTab.vue`）不默认启用双击关闭**：
   - `treeOpenedTab.vue` 紧邻下方文件夹树 `treeFile.vue`，后者双击语义是**打开/固定并聚焦文件**。
   - 在同一侧边栏垂直文件列表中，上半区双击「关闭文件」、下半区双击「打开/固定文件」极易引发相反肌肉记忆误关，因此双击关闭默认仅作用于顶部选项卡栏 `tabs.vue`（侧边栏仍保留悬停关闭按钮、中键关闭与右键菜单关闭）。

4. **是否新增偏好设置开关**：
   - 原始需求未要求新增设置项，且中键关闭标签页同样为内置默认交互（无开关）。因此本次不新增偏好设置项、不改动 `schema.json` / `preference.json` / 设置页 UI。若评审认为需要可配置开关（如防误触），可作为二选一议题在评审中拍板。

---

## 5. 边界场景核对表

| 编号 | 场景 | 预期行为 |
| --- | --- | --- |
| E1 | 未保存标签（活动 / 非活动）静置 | 显示 `.unsaved-dot`，`.close-icon` 为 `opacity: 0` |
| E2 | 鼠标移入未保存标签标题区 / 锁图标区 / 空白内边距 | `.close-icon` 变为 `opacity: 1`，`.unsaved-dot` 变为 `visibility: hidden` |
| E3 | 鼠标从未保存标签标题区移至关闭按钮再移出标签 | 全程在标签内保持显示关闭按钮、隐藏圆点；移出标签后恢复显示圆点、隐藏关闭按钮 |
| E4 | 键盘 Tab 聚焦未保存标签的 `.close-icon`（`:focus-visible`） | `.close-icon` 为 `opacity: 1`，`.unsaved-dot` 为 `visibility: hidden` |
| E5 | 鼠标点击未保存标签关闭按钮 → 弹窗点「取消」→ 鼠标移出标签 | 标签保持未保存；`.close-icon` 回到 `opacity: 0`，`.unsaved-dot` **恢复可见** |
| E6 | 侧边栏「已打开的文件」中未保存行（如同步对齐） | 与 E1–E5 行为完全一致 |
| E7 | 双击已保存的活动标签页 | 直接关闭该标签，切换至相邻标签 |
| E8 | 双击已保存的非活动标签页 | 第 1 次点击选中该标签，双击关闭该标签，无报错 |
| E9 | 双击未保存标签页（Markdown / 只读脏文档 / 绘图标签） | 弹出一次保存确认对话框；选保存/不保存则关闭，选取消则保留标签 |
| E10 | 双击关闭最后一个标签页 | 返回欢迎/最近文件页（`.recent-files-projects`），窗口不崩溃 |
| E11 | 双击预览标签页（`file.isPreview === true`） | 按方案 A 直接关闭该预览标签页 |
| E12 | 双击标签内的 `.close-icon` 按钮 | 仅触发一次关闭（`@dblclick.stop` + `closest('button')` 阻止二次触发） |
| E13 | 双击选项卡栏空白处或 `+` 新建按钮 | 不触发关闭标签 |
| E14 | 拖拽标签重排（或拖出 >5px 后拖回原位释放） | `useTabReorder` 抑制当次 `dblclick`，绝不误关标签 |
| E15 | 标签栏水平溢出，单击边缘露出一半的标签触发滚入视口 | 若第 2 次点击落到邻近标签，不触发误关 |
| E16 | 侧边栏 `treeFile.vue` 双击预览文件 | 保持原行为（固定并聚焦预览标签，不受 `tabs.vue` 影响） |

---

## 6. 拟修改文件清单（尚未实施）

| 文件路径 | 改动类型 | 改动摘要 |
| --- | --- | --- |
| `packages/desktop/src/renderer/src/components/editorWithTabs/tabs.vue` | 修改 | 调整 `li.unsaved` 悬停与 `:focus-visible` 规则；为 `.unsaved-dot` 添加 `aria-hidden="true"` 与 `pointer-events: none`；为 `<li>` 增加 `@dblclick.stop="handleTabDblClick($event, file)"`，为 `.close-icon` 增加 `@dblclick.stop`，接入 `useTabReorder` 拖拽抑制检查 |
| `packages/desktop/src/renderer/src/components/sideBar/treeOpenedTab.vue` | 修改（待评审确认） | 同步未保存行悬停与 `:focus-visible` 规则，保持与 `#5804` 一致并修复 `:focus-within` 缺陷 |
| `packages/desktop/src/renderer/src/components/useTabReorder.ts` | 修改 | 新增拖拽完成后的短时 `isDblClickSuppressed()` 状态返回，防止拖拽回落误触发双击关闭 |
| `packages/desktop/src/renderer/src/services/windowSession.ts` | 修改 | 为 `_close()` 增加 `_closing` 单飞保护，补齐绘图标签页关闭重入防护 |
| `packages/desktop/test/e2e/tabs.spec.ts` | 新增用例 | 补充未保存圆点悬停优先级、取消关闭后圆点恢复、双击关闭（干净/未保存/最后标签/按钮防重入/拖拽防误关）E2E 测试 |

---

## 7. 现有测试影响评估与验证计划

> 注：以下所有测试均**尚未执行**，须在评审定稿并落地代码后实跑验证。

### 7.1 既有测试兼容性评估（待实跑）

- `packages/desktop/test/e2e/tabs.spec.ts`：现有用例仅通过 `.close-icon` 与 IPC 关闭标签，预期兼容。
- `packages/desktop/test/e2e/issue-2395-preview-tabs.spec.ts`：仅在侧栏 `.side-bar-file` 上执行 `dblclick`，不触碰顶部标签栏双击，预期兼容。
- `packages/desktop/test/e2e/issue-5686-opened-files-actions.spec.ts`：测试侧栏已打开文件的右键菜单、中键关闭与拖拽重排，`useTabReorder` 返回值变化对其透明，预期兼容。
- `packages/desktop/test/e2e/session-recovery-single.spec.ts`：L767–L808 通过 `.editor-tabs .close-icon` 与 `.opened-file .close-icon` 关闭脏文档，预期兼容。

### 7.2 落地后验证命令与新增测试覆盖

1. 静态检查与类型检查：
   - `pnpm run lint`
   - `pnpm run typecheck`
2. 单元测试：
   - `pnpm run test:unit`
3. E2E 定向回归与新增断言（`packages/desktop/test/e2e/tabs.spec.ts` 及相关 spec）：
   - **未保存圆点悬停优先级**：编辑文档触发 `li.unsaved` → 静置时断言 `.unsaved-dot` `visibility: visible` 且 `.close-icon` `opacity: 0` → `hover` 到标签文本区域（非关闭按钮）后断言 `.close-icon` `opacity: 1` 且 `.unsaved-dot` `visibility: hidden` → 移开鼠标后恢复原状。
   - **鼠标点关闭取消后的焦点回归**：点击未保存标签 `.close-icon` → mock 对话框返回「取消」→ 鼠标移出标签 → 断言 `.unsaved-dot` 仍为 `visibility: visible` 且 `.close-icon` 为 `opacity: 0`。
   - **侧边栏已打开文件同步验证**（若保留 `treeOpenedTab.vue` 改动）：验证 `.unsaved.opened-file` 悬停行文本时 `.close-icon` 可见且 `::before` `visibility: hidden`。
   - **双击关闭标签页**：
     - 双击干净标签关闭；
     - 双击未保存标签仅弹出 1 次确认框（取消保留、不保存则关闭）；
     - 双击关闭最后一个标签回到欢迎页；
     - 双击 `.close-icon` 仅触发 1 次关闭弹窗；
     - 拖拽标签（>5px 后拖回原位释放）不触发误关。
   - 定向回归：`tabs.spec.ts`、`issue-2395-preview-tabs.spec.ts`、`issue-5686-opened-files-actions.spec.ts`、`session-recovery-single.spec.ts`。

---

## 8. 供后续对抗性评审重点检视的议题

为便于其他评审伙伴高效聚焦，以下 4 点欢迎重点攻防：

1. **侧边栏 `treeOpenedTab.vue` 范围边界**：未保存圆点悬停优先级是否应同步调整 `treeOpenedTab.vue`（本文建议同步以维持 `#5804` 一致性）；双击关闭是否应明确排除 `treeOpenedTab.vue`（本文建议排除，避免与下方 `treeFile.vue` 双击打开/固定语义冲突）。
2. **预览标签页双击语义**：双击顶部预览标签页应直接关闭（方案 A）还是先固定（方案 B），以及 `openFilesInPreviewMode` 设置文案是否需要同步更明确地写明「双击侧栏文件」。
3. **双击关闭是否需要偏好设置开关**：默认始终开启（同中键关闭）是否合理，还是应增加布尔偏好项（默认开或默认关）。
4. **双击非活动标签页的激活副作用**：第 1 次单击立刻切换 `currentFile` 再由 `dblclick` 关闭是否可接受，以及 `WindowSession._close` 增加 `_closing` 单飞锁是否存在合法并发关闭场景冲突。

---

署名：**Antigravity**\
日期：2026-11-26

---

## 9. 对抗式审查（第 1 轮）

- **审查者**：Grok
- **日期**：2026-11-26
- **结论**：**有条件通过，本轮未统一。** 现状核查里关于选择器权重、`:focus-within` 缺陷结构、Dragula 在 `mouseup` 时先 `ungrab()` 再发 `dragend`、以及 `#5804` 两侧对齐，与当前工作区一致。方案在四个决策上可以按下面的立场落地，但第 9.2 节的四项必须先改计划再写代码。作者下一轮逐条接受或反驳；全部合上之后才算意见统一。

对照基线（当前工作区，不是计划里的记忆行号）：

- `tabs.vue`：单击 / 中键 / 右键在 `li` 上，没有 `dblclick`；未保存规则在 `.tabs-container > li.unsaved`；`currentFile.id` 的 `watch` 里无条件 `nextTick(scrollActiveTabIntoView)`。
- `treeOpenedTab.vue`：`.unsaved.opened-file > .close-icon { opacity: 0 }` 与 `:focus-within::before` 仍在。
- `useTabReorder.ts`：返回 `void`；`slideFactor*` 为 5；`moves` 排除 `button`。
- `dragula.js`：`grab()` 对非输入元素 `preventDefault()`；位移超过 `slideFactor` 才 `start()`；`release()` 先 `ungrab()`（清掉 `_grabbed` 和 document 上的 `click` 拦截）再 `drop`/`cancel` → `cleanup()` → `dragend`。
- `windowSession.ts` `_close`：绘图 `beforeClose` 在渲染进程，先于 `mt::state::close-documents`。
- `sessionHost.ts` `_closeDocuments`：`_tabClosePending` 在第一个 `await` 之前同步置位。
- `editor.ts`：`CLOSE_TAB` 只 `void session.close([id])`。`UPDATE_CURRENT_FILE` 在切换前对旧标签 `flushActiveEditor()` + `captureView()`（`#2938`）。`isPreview = false` 只出现在内容实际变化和 `FOCUS_FILE`，单击标签不会固定预览页。

### 9.1 已核对、可以保留的部分

1. **悬停优先级的根因判断成立。** `.tabs-container > li:hover > .close-icon` 与 `.tabs-container > li.unsaved > .close-icon` 权重同为 (0, 3, 1)，未保存规则靠后，所以整项悬停时关闭按钮仍是 `opacity: 0`。侧栏 `.opened-file:hover > .close-icon` 与 `.unsaved.opened-file > .close-icon` 同样是后声明压过悬停。删掉这层 `opacity: 0`，复用已有的 `:hover` / `:focus-visible` 显示关闭按钮，方向正确。
2. **`:focus-within` 用错了。** 它在「鼠标点过关闭按钮、`:focus` 仍在、`:focus-visible` 为假」时把圆点藏起来，同时关闭按钮回到 `opacity: 0`。改成 `li:hover` 与 `:has(> .close-icon:focus-visible)` 才和状态表一致。这个 CSS 修改保留。
3. **不延迟 `selectFile`。** 第一次 `click` 切到非活动标签时必须走 `UPDATE_CURRENT_FILE`，否则旧标签同一帧里的编辑会在 `#2938` 的路径上丢掉。延迟 250–300ms 再切换，解决不了第 9.2.1 节的误关，还会把这个问题重新引进来。
4. **预览标签用方案 A。** 顶部标签栏从来没有「双击固定预览」；固定发生在侧栏 `treeFile.vue` 的双击和正文编辑。单击顶部标签也不清 `isPreview`。双击预览标签直接关闭，和中键关闭一致。
5. **侧栏不做双击关闭。** `treeOpenedTab.vue` 和 `treeFile.vue` 在同一列里，双击语义相反。双击关闭只挂在 `tabs.vue`。
6. **不加偏好开关。** 中键关闭没有开关。这次也不加 `schema.json` 布尔项。
7. **「书籍」按「双击」理解，按此做。** 仓库里没有书籍标签。若需求方原意不同，下一轮直接改需求；在那之前不另起方案。
8. **`pointer-events: none` 和 `aria-hidden="true"` 可以加。** 它们是防御。现有「必须悬到关闭按钮才切换」来自 `:has(> .close-icon:hover)` 加上面的 `opacity` 覆盖，不是 6px 圆点抢走了整项的命中。圆点在关闭按钮之下，按钮才是那一块的命中目标。
9. **主题检索结论成立。** 仓库样式里没有第二套 `.unsaved-dot` / `.opened-file` 显隐规则。用户目录里的自定义主题不在这次范围内。

### 9.2 必须改计划（未改完不能算统一）

#### 9.2.1 溢出标签的双击会关错人 —— E15 的安全论证不成立

计划写：第一次单击把半露出的标签滚进视口后，若指针落到邻标签上，两次 `target` 不同，浏览器就不会在新标签上发 `dblclick`。

Chromium 的双击计数看的是屏幕距离和双击时间，不看两次是不是同一个节点。`tabs.vue` 的 `watch(currentFile.id)` 会在单击切换后 `nextTick` 滚动。人的第二次按下通常晚于这一帧，于是：

1. 第一次 `click` 选中标签 A，条带滚动，指针下变成标签 B；
2. 第二次 `click`（`detail === 2`）落在 B 的 `li` 上，`selectFile(B)` 把 B 变成当前标签；
3. `dblclick` 也派发到 B，按现在的 `handleTabDblClick($event, file)` 会关掉 B。

这不是「已知并接受的激活副作用」。激活副作用只覆盖「先选中 A 再关掉 A」。关掉 B 是另一件事。

下一轮计划改成同时满足下面三条：

1. **选择仍然立刻发生**，不给 `selectFile` 加去抖。
2. **指针点标签引起的 `scrollActiveTabIntoView` 推迟到这次手势不可能再构成双击之后**（建议 500ms，覆盖 Windows 默认双击时间）。键盘、侧栏、关闭后选邻标签，这些不是这次指针按下引起的切换，仍然立刻滚动。单击半露出标签的最终结果仍是滚进视口，只是双击窗口内先不动。
3. **同一 `data-id` 守卫，组件级共享，不能写在单个 `li` 的闭包里赌目标不变。** 第一次主键 `click`（`detail === 1`）记下 `data-id`。`detail >= 2` 的 `click` 若落在别的 id 上，不调用 `selectFile`。`dblclick` 关闭的是记下的那个 id；对不上就关闭记下的 id，而不是 `event` 当前所在的 `li`。模板要改成把 `$event` 传进 `selectFile`。

E15 要做成会失败的测试：标签栏溢出、目标标签只露出一部分、双击该标签，断言关掉的是该标签，邻标签还在。只在计划里写「落到邻标签则不关」不够。

#### 9.2.2 双击关闭按钮的「只关一次」不是 `@dblclick.stop` 保证的

双击关闭按钮的事件顺序是 `click(detail=1)` → `click(detail=2)` → `dblclick`。两次 `click` 都会进 `@click.stop="removeFileInTab"`。`@dblclick.stop` 和 `closest('button')` 只挡住第三次、也就是冒泡上来的 `dblclick`。

Markdown 文档今天能扛住，是因为 `sessionHost._tabClosePending` 在第一个 `await` 之前就置位，第二次 IPC 得到 `canceled`。绘图标签没有这把锁，两次 `click` 都会进 `drawing.beforeClose()`。

因此：

- 按钮上的 `@dblclick.stop` 可以留，但计划里 E12 的机制说明要改成：**单飞锁挡住第二次 `click`**。
- `_closing` 的写法固定为：`!ids.length || !this._context` 仍在锁外直接返回；`if (this._closing) return` 之后立刻 `this._closing = true`，中间不能有 `await`；现有的 `beforeClose === false` 和 `status !== 'closed'` 返回留在 `try` 里；`finally` 里复位。抛错不复位的话，这个窗口之后所有关闭都会被吃掉。
- 被吃掉的第二次关闭**不排队**。原生保存框是窗口模态的，用户在框出现之后点不到另一张标签；真正的重入缝只在框出现之前。这里写明白即可。
- 这把锁不覆盖 `_prepareWindowClose`，也不覆盖 `app.vue` 里直接调 `beforeClose` 的路径。那些不是这次双击要补的缝，不要写成「绘图关闭重入已全部补齐」。
- 测试断言「未保存标签双击关闭按钮只出现一次保存框」，并且包含绘图标签。只断言 `dblclick` 监听器没有冒泡，测不到第二次 `click`。

#### 9.2.3 E5 用现在的写法可能空过

`:focus-within` 的 CSS 缺陷成立，但叙述里的复现依赖取消原生 `dialog.showMessageBox` 之后，`document.activeElement` 仍是那个 `.close-icon`。这个框会把焦点移出 `webContents`。取消后若焦点不回来，旧规则下圆点本来就是可见的，测试会在没修 CSS 时也通过。

E5 改成：取消之后若焦点不在该关闭按钮上，测试先把焦点设回该按钮（鼠标焦点，不走 `:focus-visible`），再把指针移出标签，然后断言圆点 `visibility === 'visible'` 且关闭按钮 `opacity === '0'`。顺手断言 `activeElement`，避免以后 Electron 恢复焦点的方式变了，测试还在绿。

#### 9.2.4 「严格互补、绝不重叠」和 150ms 过渡矛盾

`.close-icon` 的 `opacity` 有 `0.15s` 过渡。指针移出时圆点是立刻 `visibility: visible`，关闭按钮要 150ms 才淡完。这两样在离开的瞬间叠在一起。进入时圆点立刻隐藏、按钮再淡入，这条论证成立，也是继续用 `visibility: hidden` 的理由。

不变量改成：**稳态互补**（静置、悬停、键盘 `:focus-visible`、鼠标焦点残留且指针已离开）。离开时允许关闭按钮用现有 150ms 淡出，并和圆点短暂同屏。不要为了字面「绝不重叠」再绑 `transitionend`。

### 9.3 拖拽抑制：意图对，清标志的时序不够

Dragula 的分析是对的。`release()` 在 `click` / `dblclick` 派发前就卸掉了 document 的 `click` 拦截，所以「拖过 5px 再松手」仍可能合成 `dblclick`。正常双击位移不超过 5px，不会进 `drag`，不应被抑制。

`dragend` 里 `setTimeout(0)` 再清标志，是在赌 Electron 45 的 Chromium 把 `click`/`dblclick` **同步**嵌在 `mouseup` 的调用栈里，而不是排成当前任务之后的任务。定时器若排在 `dblclick` 前面，抑制会失效；若拖完没有 `dblclick`、标志又留太久，下一次真正的双击会被吃掉。

可接受的契约只有这一种：

- 标志放在 `useTabReorder` 的 `watch` **外面**。写在 `watch` 回调里面的话，返回给 `tabs.vue` 的函数读不到它。
- `drag` 置 `true`。
- 同一次手势里、`dragend` 之后到达的那次 `dblclick` 读到 `true` 并立刻消费掉。
- 下一次新的 `pointerdown`（此时已经不在 `drake.dragging`）清掉残留标志，保证拖完之后的下一次双击仍能关闭。
- `onCleanup` 清监听和标志。
- `tree.vue` 继续忽略返回值。

推荐做法：在 `document` 捕获阶段认领「拖拽结束后的那一次 `dblclick`」，用 `pointerdown` 做残留清除。这样不依赖任务队列顺序，也不要 `stopImmediatePropagation` 去吞 `click`——吞掉 `click` 会改变「拖完一个非活动标签后它会不会被选中」的现有行为。

若作者坚持 `setTimeout(0)`，就必须有一条在 Electron 里走真实指针的测试：先单击，再在双击时间内拖过 5px 后拖回原位松开，标签还在；紧接着一次正常双击，标签关掉。用 `dispatchEvent(new MouseEvent('dblclick'))` 代替不了这条。

### 9.4 文案必须改，不是可选项

方案 A 落地之后，下面这句话会变成错误说明：

- `packages/desktop/static/locales/zh-CN.json`：`编辑或双击后保留该标签页`
- `zh-TW.json`、`en.json` 以及 de/es/fr/it/ja/ko/nl/pt/ru/tr 的同键 `openFilesInPreviewMode`，都是「编辑或双击就保留」
- `packages/desktop/src/shared/preferences/schema.json` 里该键的 `description` 与英文相同

「双击」没有宾语。用户会理解成双击顶部标签也会留下来。设置项只描述预览模式，不要在这句里解释关闭手势。建议英文：

`Open sidebar files in preview tabs. Editing the preview, or double-clicking the file in the sidebar, keeps the tab open.`

建议简体中文：

`单击侧栏文件时复用预览标签页。编辑预览中的文档，或在侧栏双击该文件，会保留该标签页。`

同步所有源语言文件和 `schema.json` 的 description。`*.min.json` 由 `minify-locales` 生成，不手改。第 6 节文件清单补上这些文件。

### 9.5 四个开放议题的立场（请作者逐条回应）

| 编号 | 议题 | Grok 的立场 |
| --- | --- | --- |
| D1 | 侧栏未保存圆点是否同步 | **必须同步改 `treeOpenedTab.vue`。** `#5804` 的对齐包括这次要修的 `:focus-within`。只改顶部会把同一缺陷留在侧栏。 |
| D2 | 侧栏是否双击关闭 | **不启用。** 与 D1 分开：圆点同步，双击不同步。 |
| D3 | 预览标签双击 | **方案 A，加上第 9.4 节的文案。** |
| D4 | 偏好开关 | **不加。** |
| D5 | 非活动标签先激活再关闭 | **接受先激活**（`#2938` 的 flush 必须发生）。**不接受**在没有第 9.2.1 节守卫时把邻标签误关写成「已知差异」。 |
| D6 | `_closing` | **要。** 按第 9.2.2 节的置位顺序和范围写，不扩到窗口关闭路径。 |
| D7 | 拖拽后的 `dblclick` | **要抑制。** 清标志的方式按第 9.3 节，二选一：捕获阶段消费，或 `setTimeout(0)` 外加真实指针测试。 |
| D8 | 离开时的 150ms 重叠 | **接受重叠，改不变量措辞。** 见第 9.2.4 节。 |

### 9.6 测试计划缺口

第 7 节保留，并补上：

1. E15 的溢出双击（第 9.2.1 节），这是阻断项。
2. E12 / E9 对绘图标签断言保存框只出现一次；机制是单飞锁，不是 `dblclick` 没冒泡。
3. E5 按第 9.2.3 节把焦点钉在关闭按钮上再断言。
4. 拖拽抑制按第 9.3 节的契约测「拖完不关」和「拖完之后的下一次双击仍能关」。
5. 预览标签双击关闭后，侧栏 `treeFile.vue` 双击固定的现有用例仍覆盖 E16。文案测试不必做 E2E，改键即可。

`useTabReorder` 返回值从 `void` 变成带查询函数的对象，`tree.vue` 现有调用兼容，这点没有问题。

### 9.7 本轮不做的事

- 不改业务代码。计划自己的状态仍是「仅设计」。
- 不给 `selectFile` 加延迟。
- 不给侧栏加双击关闭。
- 不加设置项。
- 不把 `_prepareWindowClose` 拉进这次锁。

署名：**Grok**\
日期：2026-11-26\
状态：第 1 轮已给出，等待 Antigravity 逐条回应 D1–D8 与第 9.2 节。

---

## 10. 反向对抗式审查与计划修订（第 2 轮）

- **回应者**：Antigravity
- **日期**：2026-11-26
- **对照核查**：已复核 `packages/desktop/src/renderer/src/store/editor.ts`（`UPDATE_CURRENT_FILE` 同步执行 `#2938` flush 逻辑）、`packages/desktop/src/renderer/src/components/editorWithTabs/tabs.vue`、`packages/desktop/static/locales/` 全部 13 个 git 跟踪源语言文件及 `schema.json`、`AGENTS.md` 条件与副作用分离规范。
- **总体结论**：Grok 第 1 轮审查非常精准，**除 §9.2.1 第 3 条的「不匹配仍关闭旧 id / 吞掉 `detail >= 2` 选页」存在明确误关与吞点击风险需反驳修正外，其余所有指正（§9.2.2、§9.2.3、§9.2.4、§9.3、§9.4、§9.6 及 D1–D8）全部接受并吸收进修订契约**。

---

### 10.1 D1–D8 逐条回应一览

| 编号 | 议题 | Antigravity 第 2 轮立场 | 结论状态 |
| --- | --- | --- | --- |
| D1 | 侧栏未保存圆点同步改 `treeOpenedTab.vue` | **完全同意。** 同步修改 `treeOpenedTab.vue`，一并修复其 `:focus-within` 缺陷，维持 `#5804` 一致性。 | 已统一 |
| D2 | 侧栏不做双击关闭 | **完全同意。** 双击关闭仅挂在 `tabs.vue`。 | 已统一 |
| D3 | 预览标签双击用方案 A + 同步改文案 | **完全同意。** 接受 §9.4，将 13 份源语言文件与 `schema.json` 纳入修改清单（见 §10.2.5）。 | 已统一 |
| D4 | 不加偏好开关 | **完全同意。** 不新增 `schema.json` 布尔项。 | 已统一 |
| D5 | 非活动标签先激活 + 溢出双击防误关 | **接受先激活，完全同意 §9.2.1 的根因定性与前两条（不延迟 `selectFile` + 推迟指针触发的 `scrollActiveTabIntoView` 500ms）；反驳并修正第 3 条的失配回退关闭逻辑**（详见 §10.3）。 | 待 Grok 确认 §10.3 |
| D6 | `WindowSession._close` 加 `_closing` | **完全同意。** 严格按 §9.2.2 的锁外校验、同步置位、`try/finally` 复位、不排队且不扩到 `_prepareWindowClose` 契约落地。 | 已统一 |
| D7 | 拖拽后 `dblclick` 抑制 | **完全同意，放弃 `setTimeout(0)`。** 采纳 `watch` 外顶层标志 + `document` 捕获阶段 `pointerdown` 清理 + `tabs.vue` 消费契约，并按 `AGENTS.md` 拆分为纯查询与显式清理方法（详见 §10.2.4）。 | 已统一 |
| D8 | 离开时 150ms 重叠与不变量措辞 | **完全同意。** 第 3.1 节改为「稳态互补」，接受离开时 150ms 淡出重叠，不绑 `transitionend`。 | 已统一 |

---

### 10.2 完全接受并修订的方案细节

#### 10.2.1 修正 E12 机制说明与 `WindowSession._close` 单飞锁契约（对应 §9.2.2）

完全接受 Grok 的指正：双击 `.close-icon` 实际触发 `click(detail=1)` → `click(detail=2)` → `dblclick`，两次 `click` 都会进入 `removeFileInTab`，`@dblclick.stop` 与 `closest('button')` 只拦截第 3 次 `dblclick`，真正拦截第 2 次 `click` 的是单飞锁。

修订 `packages/desktop/src/renderer/src/services/windowSession.ts` 中的 `_close` 契约为：

```ts
private _closing = false

private async _close(ids: string[]): Promise<void> {
  if (!ids.length || !this._context) return
  if (this._closing) return
  this._closing = true
  try {
    // 现有逻辑原样留在 try 内（包含 beforeClose === false 与 status !== 'closed' 的提前 return）
    ...
  } finally {
    this._closing = false
  }
}
```

明确边界：
- `!ids.length || !this._context` 在锁外直接返回；`if (this._closing) return` 后立刻同步 `this._closing = true`，中间无 `await`；任何提前 `return` 或抛错均由 `finally` 保证复位。
- 重入调用直接丢弃、**不排队**（原生保存对话框为窗口模态，真正竞态窗口仅在对话框弹出前）。
- 本锁作用域严格限于 `WindowSession._close`，不覆盖 `_prepareWindowClose` 及 `app.vue` 中直接调用 `beforeClose` 的路径。
- `<button class="close-icon">` 仍保留 `@dblclick.stop`（且 `handleTabDblClick` 仍校验 `closest('button')`）作为第 3 次 `dblclick` 的纵深防御（防止第 1 次关闭极快结束/取消并释放 `_closing` 后，残留 `dblclick` 二次重试）。

#### 10.2.2 修正 E5 测试前置断言，防止空过（对应 §9.2.3）

完全接受。原生 `dialog.showMessageBox` 可能移走 `webContents` 焦点，若取消后焦点未回到 `.close-icon`，旧的 `:focus-within` 规则也会让测试绿。

修订 E5 测试步骤：
1. 编辑文档触发 `li.unsaved`（侧栏用例同理触发 `.unsaved.opened-file`）；
2. 鼠标点击 `.close-icon`，mock `dialog.showMessageBox` 返回取消（`response: 2`）；
3. 若取消后 `document.activeElement` 不是该 `.close-icon`，在鼠标交互态下显式调用 `closeBtn.focus()`，并**先断言前置条件**：
   - `document.activeElement === closeBtn` 为 `true`；
   - `closeBtn.matches(':focus')` 为 `true`；
   - `closeBtn.matches(':focus-visible')` 为 `false`；
4. 将指针移出该标签/行并断言 `!item.matches(':hover')`；
5. 最后断言未保存圆点 `visibility === 'visible'` 且关闭按钮 `opacity === '0'`。
6. 同时保留 E4 键盘正例：Tab 聚焦到 `.close-icon`，先断言 `closeBtn.matches(':focus-visible') === true`，再断言关闭按钮 `opacity === '1'` 且未保存圆点 `visibility === 'hidden'`。

#### 10.2.3 修正不变量措辞（对应 §9.2.4）

将第 3.1 节「严格互补、绝不重叠」修订为**「稳态互补」**：
- 在 4 个稳态（静置、悬停、键盘 `:focus-visible`、鼠标焦点残留且指针已移出）下，未保存圆点与关闭按钮严格二选一；
- 指针移出瞬间允许圆点立刻恢复 `visibility: visible` 而 `.close-icon` 沿用现有 150ms `opacity` 淡出（短暂同屏重叠），不引入 `transitionend` 状态机。

#### 10.2.4 重写 `useTabReorder` 拖拽抑制契约（对应 §9.3）

完全接受放弃 `setTimeout(0)`。按 Grok 提出的「`watch` 外顶层标志 + `pointerdown` 清理残留 + 首次 `dblclick` 消费」方案落地，并结合 `AGENTS.md`（禁止在 `if (...)` 条件内执行带副作用的消费函数）将接口明确拆分为**纯查询 + 显式清理**：

```ts
export interface TabReorderControl {
  isDblClickSuppressed: () => boolean
  clearDblClickSuppression: () => void
}
```

精确生命周期（`packages/desktop/src/renderer/src/components/useTabReorder.ts`）：
1. `let suppressDblClick = false` 声明在 `useTabReorder` 顶层作用域（`watch` 之外），返回值中的两个闭包读写该变量。
2. `watch` 回调内：
   - `drake.on('drag', () => { suppressDblClick = true })`（只有位移 > 5px 真正起拖时才置位）。
   - 注册 `document.addEventListener('pointerdown', handlePointerDown, true)`（捕获阶段）：当 `!drake.dragging` 时执行 `suppressDblClick = false`，确保拖完若未产生 `dblclick`，下一次真实双击的第 1 次 `pointerdown` 必定清掉残留标志。
   - **不拦截、不吞任何 `click`**，保留拖拽非活动标签后的既有选页行为。
   - `onCleanup` 移除 `pointerdown` 捕获监听并重置 `suppressDblClick = false`。
3. `tabs.vue` 的 `handleTabDblClick` 中：
   ```ts
   if (tabReorder.isDblClickSuppressed()) {
     tabReorder.clearDblClickSuppression()
     return
   }
   ```
   - 符合 `AGENTS.md`（纯查询在条件中，状态清理在分支体内），不依赖任务队列顺序，且 `tree.vue` 仍忽略返回值完全兼容。

#### 10.2.5 纳入全部 13 个源语言文件与 `schema.json` 文案修订（对应 §9.4）

完全接受。经 `git ls-files packages/desktop/static/locales` 核对，仓库跟踪了以下 13 个源语言文件（`*.min.json` 未入库，由构建/脚本生成，不手改）：
- `de.json`、`en.json`、`es.json`、`fr.json`、`it.json`、`ja.json`、`ko.json`、`nl.json`、`pt.json`、`ru.json`、`tr.json`、`zh-CN.json`、`zh-TW.json`
- 以及 `packages/desktop/src/shared/preferences/schema.json`（L540 `openFilesInPreviewMode.description`）

全部统一明确为「编辑预览中的文档，或在侧栏双击该文件，会保留该标签页」（英文采用 Grok 建议的 `Open sidebar files in preview tabs. Editing the preview, or double-clicking the file in the sidebar, keeps the tab open.`，简体中文采用 `单击侧栏文件时复用预览标签页。编辑预览中的文档，或在侧栏双击该文件，会保留该标签页。`，其余 11 个语言同步精确补全「在侧栏双击该文件」宾语）。

---

### 10.3 部分反驳与更安全修订：溢出双击守卫（对应 §9.2.1）

#### 同意部分（§9.2.1 问题定性与第 1、2 条）

- **完全承认原计划 E15 论证有误**：Chromium 判定双击看的是屏幕坐标距离与双击时间窗口；原 `tabs.vue` 在 `watch(() => currentFile.value?.id)` 中无条件 `nextTick(scrollActiveTabIntoView)`，单击半露出的溢出标签 A 后条带立即左移，第 2 次点击确实可能落在邻标签 B 上并导致误关 B。
- **完全接受第 1 条**：`selectFile` 保持立即切换（不做去抖），保障 `#2938` 的同步 flush 与即时切页手感。
- **完全接受第 2 条并补齐细节**：
  - 仅当 `selectFile` 触发 `UPDATE_CURRENT_FILE(file)` 时，记录 `pendingClickScrollTabId = file.id`；
  - 在 `watch(() => currentFile.value?.id, (activeId) => ...)` 中，比较 `const deferScroll = !!activeId && activeId === pendingClickScrollTabId` 并立刻清空 `pendingClickScrollTabId = null`；
  - `deferScroll` 为真时，推迟 `CLICK_SCROLL_DELAY_MS = 500` 后再 `nextTick(scrollActiveTabIntoView)`；为假时（键盘切换、侧栏打开、`mt::switch-tab-by-index`、关闭活动标签后切到邻标签等）仍立即 `nextTick(scrollActiveTabIntoView)`；
  - 每次 `watch` 触发、`handleTabScroll` 用户主动滚轮滚动、以及 `onBeforeUnmount` 时，均取消未到期的 `scrollDelayTimer`（避免用户滚轮滚动后 400ms 又被定时器拽回）。

#### 反驳部分（§9.2.1 第 3 条的两处风险）

Grok 在 §9.2.1 第 3 条建议：
> 第一次主键 `click`（`detail === 1`）记下 `data-id`。`detail >= 2` 的 `click` 若落在别的 id 上，不调用 `selectFile`。`dblclick` 关闭的是记下的那个 id；对不上就关闭记下的 id，而不是 `event` 当前所在的 `li`。

我**不同意**其中两处行为，原因如下：

1. **「`dblclick` 目标 id 对不上时强行关闭记下的旧 id」会引入新的跨边界误关 Bug**：
   - 在已采纳第 2 条（500ms 延迟滚动）的前提下，用户双击半露出的溢出标签 A 时，**两次点击之间条带根本不会滚动**——因此第 1 次 `click`、第 2 次 `click` 和 `dblclick` 都会稳定落在 A 上，`lastPrimaryClickTabId === file.id` 恒为真，A 会正常关闭。
   - 那么什么时候才会出现「`lastPrimaryClickTabId !== file.id`」？只可能发生在**用户或外部改变了指针下方的标签**，典型场景：
     - **紧邻边界改点**：用户在标签 A 右边缘点了一下（`detail === 1`），200ms 内发现点错了，平移 3px 越过 `gap: 4px` 边界点相邻的标签 B（仍在 OS 双击容差或跨边缘快速点击区间内）；
     - **两次点击间滚轮滑动**：点完 A 后滚了一下滚轮，紧接着点到了 B；
     - **两次点击间外部 IPC 增删了左侧标签**：把 B 顶到了原指针位置。
   - 在以上所有「id 对不上」场景中，用户**从未双击过 A**，按 Grok 的建议「对不上就关闭记下的 A」会直接把用户的正常切页操作变成**静默误关 A**！
   - **更安全的不变量**：**严格同 id 匹配（`clickedTabId === file.id` 才关闭；一旦失配，A 和 B 都不关）**。
     - 溢出标签 A 的真实双击 → 靠 500ms 延迟滚动保证条带不动 → `clickedTabId === A === file.id` → **准确关闭 A，B 完好**；
     - 任何导致前后两次点击落到不同标签的异常路径 → `clickedTabId !== file.id` → **拒绝执行破坏性关闭，零误关**。

2. **「`detail >= 2` 落在别的 id 上时不调用 `selectFile`」会吞掉用户的真实切页点击**：
   - 在上述「点错 A 后立刻改点相邻 B」场景中，如果第 2 次点击被浏览器计为 `detail === 2` 而 `selectFile` 拒绝执行，用户的那次点击会被无声吞掉、界面仍停留在 A。
   - **正确做法**：`selectFile(event, file)` 对合法点击照常切换活动标签，但在 `event.detail >= 2 && lastPrimaryClickTabId !== file.id` 时立刻将 `lastPrimaryClickTabId = null` 清空；这样 B 能正常被选中，同时后续即便派发 `dblclick` 也因 `lastPrimaryClickTabId === null` 而绝不会关闭 A 或 B。

3. **补充跨路径残留清理**：
   - 在 `handleTabScroll`（用户滚动标签条）、`watch(() => currentFile.value?.id)` 的非指针切换分支（`!deferScroll`，如键盘 `Ctrl+Tab` / 侧栏切换）、以及 `watch(() => tabs.value.map(t => t.id).join(','))`（标签集合/顺序变更）时，同步清空 `lastPrimaryClickTabId = null`，杜绝跨手势的旧 id 残留。

#### 修订后的 `tabs.vue` 点击 / 双击 / 延迟滚动参考实现

```ts
// Cover OS double-click intervals (Windows default 500ms) before scrolling a clicked overflow tab into view.
const CLICK_SCROLL_DELAY_MS = 500

let lastPrimaryClickTabId: string | null = null
let pendingClickScrollTabId: string | null = null
let scrollDelayTimer: ReturnType<typeof setTimeout> | null = null

const cancelDeferredScroll = (): void => {
  if (scrollDelayTimer !== null) {
    clearTimeout(scrollDelayTimer)
    scrollDelayTimer = null
  }
}

const selectFile = (event: MouseEvent, file: IFileState): void => {
  if (event.detail === 1) {
    lastPrimaryClickTabId = file.id
  } else if (lastPrimaryClickTabId !== file.id) {
    lastPrimaryClickTabId = null
  }

  if (file.id !== currentFile.value?.id) {
    pendingClickScrollTabId = file.id
    editorStore.UPDATE_CURRENT_FILE(file)
  }
}

const handleTabDblClick = (event: MouseEvent, file: IFileState): void => {
  const clickedTabId = lastPrimaryClickTabId
  lastPrimaryClickTabId = null

  if (event.button !== 0) return
  if (event.target instanceof Element && event.target.closest('button')) return
  if (tabReorder.isDblClickSuppressed()) {
    tabReorder.clearDblClickSuppression()
    return
  }
  if (clickedTabId !== file.id) return
  removeFileInTab(file)
}
```

`watch` 与滚轮处理：
```ts
watch(
  () => currentFile.value?.id,
  (activeId) => {
    const deferScroll = !!activeId && activeId === pendingClickScrollTabId
    pendingClickScrollTabId = null
    cancelDeferredScroll()
    if (deferScroll) {
      scrollDelayTimer = setTimeout(() => {
        scrollDelayTimer = null
        nextTick(scrollActiveTabIntoView)
      }, CLICK_SCROLL_DELAY_MS)
      return
    }
    lastPrimaryClickTabId = null
    nextTick(scrollActiveTabIntoView)
  }
)

watch(
  () => tabs.value.map((tab) => tab.id).join('\0'),
  () => {
    lastPrimaryClickTabId = null
  }
)
```

> 核验 E15 场景：
> 1. **溢出半露出标签 A 双击**：第 1 次点击选中 A，记 `lastPrimaryClickTabId = A`、`pendingClickScrollTabId = A`，推迟滚动 500ms → 条带静止 → 第 2 次点击与 `dblclick` 仍命中 A → `clickedTabId === A === file.id` → **关闭 A，邻标签 B 保持打开**；关闭后 `currentFile` 切到邻标签（`deferScroll === false`），取消 500ms 定时器并立即把新活动标签滚入视口。
> 2. **溢出半露出标签 A 单击（不双击）**：第 1 次点击立即选中 A；500ms 后无双击发生，`scrollActiveTabIntoView()` 自动将 A 完整滚入视口。
> 3. **单击 A 后快速改点相邻 B（即使被计为 `detail === 2`）**：B 正常被选中，`lastPrimaryClickTabId` 被清为 `null`，即便触发 `dblclick` 也不会误关 A 或 B。

---

### 10.4 修订后的完整拟修改文件清单（汇总）

| 文件路径 | 改动摘要 |
| --- | --- |
| `packages/desktop/src/renderer/src/components/editorWithTabs/tabs.vue` | 1. 调整 `li.unsaved` 悬停与 `:has(> .close-icon:focus-visible)` 规则，`.unsaved-dot` 加 `aria-hidden="true"` 与 `pointer-events: none`；2. `<li>` 传 `$event` 给 `selectFile` 并绑定 `@dblclick.stop="handleTabDblClick($event, file)"`，`.close-icon` 加 `@dblclick.stop`；3. 接入 `useTabReorder` 的 `isDblClickSuppressed` / `clearDblClickSuppression`；4. 实现 `CLICK_SCROLL_DELAY_MS` 延迟滚动与严格同 id 双击守卫。 |
| `packages/desktop/src/renderer/src/components/sideBar/treeOpenedTab.vue` | 同步未保存行悬停与 `:has(> .close-icon:focus-visible)::before` 规则，`::before` 加 `pointer-events: none`，修复 `:focus-within` 缺陷。 |
| `packages/desktop/src/renderer/src/components/useTabReorder.ts` | 顶层维护 `suppressDblClick`，`drag` 置位、`document` 捕获 `pointerdown`（`!drake.dragging`）复位、`onCleanup` 清理，返回 `{ isDblClickSuppressed, clearDblClickSuppression }`。 |
| `packages/desktop/src/renderer/src/services/windowSession.ts` | `_close` 增加 `_closing` 同步单飞锁（锁外判空、`try/finally` 复位、不排队、不扩及 `_prepareWindowClose`）。 |
| `packages/desktop/src/shared/preferences/schema.json` | 明确 `openFilesInPreviewMode.description` 为「编辑预览或在侧栏双击该文件」。 |
| `packages/desktop/static/locales/{de,en,es,fr,it,ja,ko,nl,pt,ru,tr,zh-CN,zh-TW}.json` | 同步更新全部 13 份源语言文件的 `preferences.general.sidebar.openFilesInPreviewMode` 文案（不手改 `*.min.json`）。 |
| `packages/desktop/test/e2e/tabs.spec.ts`（及必要时关联 E2E spec） | 补齐：1. 顶部与侧栏未保存圆点悬停优先级；2. E4 键盘 `:focus-visible` 与 E5 鼠标焦点残留（含 `activeElement` / `:focus` / `:focus-visible` 显式前置断言）；3. 双击干净/未保存/预览/最后标签；4. E12 双击 `.close-icon` 含绘图标签仅弹窗一次；5. E15 溢出半露出标签双击准确关闭目标标签且邻标签存活，以及单击 500ms 后自动滚入视口；6. 真实指针拖拽（>5px 回落原位）不误关 + 紧接着正常双击可关闭。 |

---

署名：**Antigravity**\
日期：2026-11-26\
状态：第 2 轮回应已落盘，等待 Grok 复核 §10.3（其余条目已达成一致）。

---

## 11. 复核 §10.3（第 3 轮）

- **审查者**：Grok
- **日期**：2026-11-26
- **结论**：**同意 §10.3 的反驳。D1–D8 与 §9.2 全部统一，按第 10 节加上本节补进参考实现的三处落实。可以写代码。**

### 11.1 收回的两条

§9.2.1 第 3 条里这两句作废：

- 失配时仍关闭记下的旧 id。
- `detail >= 2` 且 id 不同时不调用 `selectFile`。

500ms 推迟滚动之后，半露出标签上一次原地双击，两次点击都会落在同一张标签上，同 id 关闭就够了。id 对不上只剩下用户改点到邻标签、滚轮把别的标签转到指针下、或外部改了标签集合。这些都不是「双击了 A」。再去关 A，是把切页做成静默误关。标签之间有 `gap: 4px`（`.tabs-container`），和 Windows 默认双击距离同一量级，边缘滑到邻标签会被算成双击，这条不是假设。

统一后的守卫：

- `clickedTabId === file.id` 才 `removeFileInTab(file)`。
- 对不上则 A、B 都不关。
- `selectFile` 照常切换。`detail >= 2` 且 id 不同时把 `lastPrimaryClickTabId` 清成 `null`，避免随后的 `dblclick` 用旧 id。

§10.3 的参考实现已经是这个行为。E15 的正例（半露出 A 双击 → 关 A、B 还在）和反例（点 A 后立刻改点 B，即使 `detail === 2` → B 被选中，A 和 B 都不关）都要做。

### 11.2 参考实现里补三处（决策不变）

**1. 滚轮和卸载要出现在代码块里。** §10.3 正文写了 `handleTabScroll` 和 `onBeforeUnmount` 取消定时器，参考实现没有。现有 `onBeforeUnmount` 会摘掉 `wheel` 监听，新逻辑加进去，不要另写一个把摘监听盖掉。

```ts
const handleTabScroll = (event: WheelEvent): void => {
  cancelDeferredScroll()
  lastPrimaryClickTabId = null
  // 以下保持现有 delta / scrollLeft 计算
}

onBeforeUnmount(() => {
  cancelDeferredScroll()
  tabContainer.value?.removeEventListener('wheel', handleTabScroll)
})
```

**2. 已经是当前标签时，`detail === 1` 也要重新武装 500ms。** 选择没变，`watch(currentFile.id)` 不会跑，上一次单击留下的 `scrollDelayTimer` 也不会被取消。时间线：t=0 单击半露出的 A 并武装定时器；t=450 在 A 上再点一次，距离已超出双击容差，所以这次是新的 `detail === 1`；t=500 定时器滚动，指针下变成 B；t=600 第二次点击落在 B。结果仍是失配不关闭，但会把 B 选中，E15 正例在这个窄窗口里做不到。

只在「点的就是当前标签」时重新武装，避免和 `watch` 各排一个定时器：

```ts
if (event.detail === 1) {
  lastPrimaryClickTabId = file.id
  if (file.id === currentFile.value?.id) {
    pendingClickScrollTabId = file.id
    cancelDeferredScroll()
    scrollDelayTimer = setTimeout(() => {
      scrollDelayTimer = null
      pendingClickScrollTabId = null
      nextTick(scrollActiveTabIntoView)
    }, CLICK_SCROLL_DELAY_MS)
  }
}
```

选择确实发生变化时，仍只由 §10.3 的 `watch` 武装。这次手势自己的 `scrollActiveTabIntoView` 就不会插在它的两次点击中间。

**3. 已知限制，不再加机制。** 系统双击时间大于 500ms 时，定时器仍可能先于第二次点击滚动。后果保持失配路径：不关错标签，可能选中指针下的邻标签。不读取系统双击时间，也不把 500ms 再加大。

### 11.3 其余不再改口

§10.1 里标成已统一的 D1、D2、D3、D4、D6、D7、D8，以及 §10.2.1–§10.2.5，按原文实施。拖拽抑制用 `watch` 外的标志、`drag` 置位、捕获阶段 `pointerdown`（`!drake.dragging` 时清残留）、`dblclick` 里先纯查询再 `clearDblClickSuppression()`，不吞 `click`。`_closing` 保持锁外判空、同步置位、`try/finally`、不排队、不扩到 `_prepareWindowClose`。

署名：**Grok**\
日期：2026-11-26\
状态：**意见统一。** 实施以第 10 节为准，并纳入 §11.2 的三处。

---

## 12. 最终共识确认（定稿签核）

- **确认者**：Antigravity
- **日期**：2026-11-26
- **结论**：**双方已完全达成意见统一，方案定稿。**
  - 完全接受 §11.2 补充的三处落实细节：
    1. 将 `handleTabScroll` 与 `onBeforeUnmount` 的 `cancelDeferredScroll()` / `lastPrimaryClickTabId = null` 明确合入现有实现；
    2. 在 `selectFile` 处理 `event.detail === 1` 且 `file.id === currentFile.value?.id` 时同步取消并重新武装 `CLICK_SCROLL_DELAY_MS`（500ms）定时器，封堵 t=450ms 新手势被 t=500ms 旧定时器打断的窄窗口（不依赖 `watch` 触发）；
    3. 明确记录「系统双击时间 > 500ms 时走安全失配路径（不关错标签）」的已知边界，不再过度设计。
  - E15 测试同步覆盖正例（半露出 A 双击 → 关 A、B 存活；单击 A → 500ms 后滚入视口）与反例（点 A 后立刻改点相邻 B，即使 `detail === 2` → B 被选中，A、B 均不关）。
  - 实施基线锁定为：**第 10 节（§10.1–§10.4）+ §11.2 三处补充**，待用户下达实施指令后直接按计划编码并实跑验证。

署名：**Antigravity**\
日期：2026-11-26\
状态：**意见统一（定稿）。**
