# 大文件分块大小定标与自适应滚动渲染设计方案

- **日期**：2026-11-29
- **代码基线**：`develop`（Electron 45 / Vue 3 / `@muyajs/core`）
- **状态**：设计定稿，待实测定标与分阶段实施
- **涉及核心模块**：
  - 共享常量与类型：`packages/desktop/src/shared/largeFile.ts`
  - 主进程分页 I/O：`packages/desktop/src/main/filesystem/largeFile.ts`、`packages/desktop/src/main/applicationState/sessionHost.ts`
  - 渲染进程视口调度：`packages/desktop/src/renderer/src/components/editorWithTabs/largeFileViewport.ts`
  - 滚动条与容器宿主：`packages/desktop/src/renderer/src/components/editorWithTabs/index.vue`、`editor.vue`、`sourceCode.vue`
  - 后台解析 Worker：`packages/desktop/src/renderer/src/services/markdownParserWorker.ts`、`markdownParser.worker.ts`

---

## 1. 背景与核心目标

当前大文件编辑模式（触发阈值 `LARGE_MARKDOWN_BYTES = 16 MB`）采用**磁盘固定页 + 渲染进程 3 页滑动窗口**的架构，在真实使用中暴露出两个核心问题：

1. **渲染窗口偏重**：当前单页 `LARGE_FILE_PAGE_BYTES = 64 KB`，每次窗口渲染 3 页（约 **192 KB**）。该值属于经验设定，未经真机曲线定标；在块密度高或富语法场景下，单次窗口切换与窗口内编辑均存在明显掉帧风险。
2. **滚动条拖动策略僵硬**：当前 `seek()` 采用固定 `55ms` 防抖，且不区分“目标是否已在当前窗口”以及“渲染器能否跟上拖动”，导致两个极端体验都不够理想——不太长的文档拖动时画面一直冻结到松手才跳变，极长文档拖动时又缺乏清晰的追赶/加载反馈。

本方案围绕以下两个目标做具象化设计：
- **目标 A（科学定标分块大小）**：建立可复现的实测基准，在真实 Electron + Muya 渲染管线上绘制“分块大小 → 上屏/编辑耗时”曲线，将分块大小定在**性能出现明显下降拐点之前**的安全节点。
- **目标 B（背压驱动的自适应滚动渲染）**：不依赖脆弱的“慢拖/快拖速度阈值”，而是以**渲染管线能否跟上最新滚动目标**作为客观判据——来得及就实时展示完整拖动过程，只有长到/重到来不及渲染（持续被新目标打断追不上）时，才切入轻量 Loading 并在停稳/松手后精准落点。

---

## 2. 现状全链路源码剖析

### 2.1 当前一次滚动条拖动的真实链路

```
用户拖动 .large-file-scrollbar (index.vue: 8,000,000px 虚拟滚动轨道)
  └─ @scroll.passive → scrollLargeFile()
       └─ 计算 progress = bar.scrollTop / max
            └─ largeViewport.seek(progress)                    [largeFileViewport.ts:129]
                 ├─ this._epoch++
                 ├─ clearTimeout(this._seekTimer)              ⚠️ 持续拖动期间不断重置
                 └─ setTimeout(..., 55)                        ⚠️ 只要一直在拖，永远不触发渲染
                      └─ goTo(index, ..., fromScrollbar=true)  [largeFileViewport.ts:273]
                           ├─ 1. 读 center 页 IPC (open→stat→read→stat→close)
                           ├─ 2. 并行读 center-1 / center+1 IPC (再开关文件 2 次)
                           ├─ 3. 主线程同步 parseMarkdownWithSourceOffsets(192KB)  ⚠️ 阻塞主线程
                           ├─ 4. 主线程同步 muya.setContent(state) + getTOC()      ⚠️ 阻塞主线程
                           ├─ 5. 主线程同步 editor.getMarkdown() (全窗反序列化)     ⚠️ 纯浏览也白做
                           ├─ 6. _locate() + _reveal() 强制 getBoundingClientRect() ⚠️ 强制同步布局
                           └─ 7. 浏览器 Style + Layout + Paint 上屏
```

### 2.2 制约体验的 4 个结构性瓶颈

| 瓶颈 | 位置 | 实际影响 |
| --- | --- | --- |
| **3 页 ≈ 192 KB 窗口偏大** | `shared/largeFile.ts:6`、`largeFileViewport.ts:285-286` | 块数量过多时，`parse + setContent + Layout/Paint` 轻松超过 50–150ms，且拖累窗口内打字帧率。 |
| **主线程同步解析 + 冗余全量反序列化** | `largeFileViewport.ts:325-327` | `parseMarkdownWithSourceOffsets` 跑在主线程（而项目已有 `MarkdownParserWorker` 支持 `projection: 'preview'`）；`editor.getMarkdown()` 在纯滚动浏览时毫无必要。 |
| **3 页独立 IPC 开关文件** | `main/filesystem/largeFile.ts:121-136` | 每次 `goTo()` 触发 3 次 IPC、3 次 `open/stat/read/stat/close`，放大了 I/O 与进程通信尾延迟。 |
| **一刀切 55ms 防抖 + 无窗内快路径** | `largeFileViewport.ts:129-141` | 即使目标仍在当前已渲染的 3 页内，也会被防抖冻结并触发全窗重建；且一旦开始 `setContent`，无法感知是否已被新滚动甩开。 |

---

## 3. 方案第一部分：分块大小实测与性能拐点（Knee Point）定标

### 3.1 为什么不能凭感觉定字节数，也不能只测 JS 耗时

在 Muya 中，渲染与编辑开销由以下三者共同决定：
$$\text{TotalFrameCost} = T_{\text{IPC}} + T_{\text{Parse}} + T_{\text{MuyaMount}} + T_{\text{Layout\&Paint}}$$

1. **块密度差异极大**：同样 32 KB，长散文可能只有 60 个块，而密集短列表/标题可能超过 1,200 个块，两者 DOM 节点数和 Snabbdom/Muya 建树成本相差 10 倍以上。
2. **仅测 JS 函数返回时间会失真**：`muya.setContent(state)` 返回时，浏览器尚未完成 Recalculate Style、Layout、Paint 与合成；尽管 Muya 已对视口外块启用 `content-visibility: auto`（`ViewportLayoutBuffer`），但视口内及预缓冲区的首次排版依然计入主线程掉帧时间。

因此必须**在真实 Electron 窗口中测量端到端“真实上屏帧耗时”与“稳态编辑输入延迟”**。

### 3.2 基准测试矩阵设计

依托项目现有的 Playwright Electron 测试环境（`packages/desktop/playwright.config.ts`），编写可控基准测试脚本（用于本地实测定标）：

#### 1) 自变量梯度
- **单页字节数 `LARGE_FILE_PAGE_BYTES`**：`8 KB`、`12 KB`、`16 KB`、`24 KB`、`32 KB`、`48 KB`、`64 KB`
- **窗口页数**：以当前 **3 页滑动窗口（`[center-1, center, center+1]`）** 为主基线（对应总窗口 `24 KB ~ 192 KB`），同步对比观察 **2 页窗口** 在跨页临界处的衔接行为（3 页天然保证了居中页上下各有 1 页无缝缓冲，避免用户恰好停在页界线附近来回滚时反复触发翻页，因此优先调优单页大小而非轻易缩减窗口页数）。

#### 2) 4 类代表性文档样本（每类生成 ≥ 20 MB 测试文件）

| 样本类型 | 内容特征 | 压力侧重点 |
| --- | --- | --- |
| **A. 普通中英文散文** | 段落 120–300 字，穿插少量二级/三级标题 | 代表大多数长篇写作/小说/文档的常态 |
| **B. 高密度短块文档** | 大量短列表项（`- item ...`）、待办项、短标题、单行段落 | **单位字节 Block 数量最高**，最考验建树、DOM 挂载与 `_locate` |
| **C. 富语法重负载文档** | 交替包含 20–50 行代码块（JS/TS/Python）、10×6 GFM 表格、行内/块级 KaTeX 公式、引用块 | 测试词法高亮、表格布局与公式排版开销 |
| **D. 极端长行文档** | 少量超长单行（2 KB–8 KB/行），含密集行内强调/链接 | 测试行内 Lexer 与折行排版退化 |

#### 3) 采集指标（每档位预热 3 次后采样 20 次，记录 P50 / P95 / Max）

| 指标 | 测量方法 | 关注目的 |
| --- | --- | --- |
| `ipcReadMs` | 主进程批量读页 vs 3 次单页 IPC 耗时 | 量化 I/O 合并收益 |
| `parseMs` | `parseMarkdownWithSourceOffsets` 耗时（主线程 vs Worker 往返） | 验证 Worker 化收益与序列化成本 |
| `mountMs` | `muya.setContent(state)` 同步执行耗时 | 衡量 Muya Block 树与 DOM 创建开销 |
| `serializeMs` | `editor.getMarkdown()` 耗时 | 量化摘除热路径反序列化的收益 |
| `paintMs` | 从开始 `setContent` 到**双 `requestAnimationFrame`** 回调触发的总耗时（配合 `PerformanceObserver` 采集 `longtask` / `long-animation-frame`） | **核心指标**：真实端到端主线程冻结与上屏延迟 |
| `typingP95Ms` | 窗口挂载完成后，在窗口中部连续输入 50 个字符 + 10 次回车，记录每键 `keydown → paint` 的 P95 耗时 | 保证编辑流畅度不被窗口尺寸拖累 |
| `wheelSwapCount` | 以恒定速度向下滚轮滚动 10,000 px 触发 `goTo()` 的次数 | 防止单页过小导致频繁翻页抖动 |

### 3.3 性能拐点与最终分块节点的判定标准

将实测数据绘制为 `单页大小 → paintMs (P95)` 与 `单页大小 → typingP95Ms` 曲线，按**下限 + 上限双约束**拍板：

1. **下限约束（避免过度碎片化）**：
   - 在典型 1080p / 2K 编辑器视口高度（800–1200 px）下，单页渲染后的高度应至少覆盖 **2~3 个视口**，使得普通滚轮阅读不会每滚 1 屏就触发一次窗口重建。
   - 按每屏约 3–6 KB 普通 Markdown 估算，单页下限通常不应低于 **16 KB**。
2. **上限约束（严格落在性能拐点之前）**：
   - 以 **样本 B（高密度短块）** 和 **样本 C（富语法重负载）** 的 P95 为保守锚点：
     - **绿线（60fps 级别）**：`paintMs ≤ 16.6 ms`
     - **黄线（30fps 流畅底线 / 无明显卡顿）**：`paintMs ≤ 33 ms`
     - **红线（明确卡顿 / 浏览器 Long Task）**：`paintMs ≥ 50 ms` 或曲线斜率出现明显拐折（如单位 KB 耗时突增 > 30%，通常由 GC 停顿或大面积样式重算触发）。
   - 取满足 **`paintMs (P95) ≤ 33 ms`（尽量贴近 16–25 ms）且位于斜率陡增拐点之前、同时 `typingP95Ms ≤ 16 ms`** 的最大标准档位（例如 `16 KB`、`24 KB` 或 `32 KB`，对应 3 页总窗口 `48 KB`、`72 KB` 或 `96 KB`）。
3. **固定字节步长的架构保留与草稿兼容**：
   - `main/filesystem/largeFile.ts` 的 `readPageBytes()` 依赖 `index * LARGE_FILE_PAGE_BYTES` 做 `O(1)` 随机寻址，无需为数百 MB 文件构建全量行索引。因此**继续保持固定字节分页步长**是最优工程权衡。
   - **重要兼容性防坑**：`LargeFileDraft`（`packages/desktop/src/shared/largeFile.ts:28`）按页号 `index` 保存未保存草稿。若调整 `LARGE_FILE_PAGE_BYTES`，升级前已存在的旧草稿会对应旧页号。必须在 `LargeFileDraft` 中新增可选字段 `pageBytes?: number`（写入时始终记录当前 `LARGE_FILE_PAGE_BYTES`，恢复/保存校验 `parseDraft` 时若 `draft.pageBytes !== LARGE_FILE_PAGE_BYTES` 则拒绝错位合并并提示重新打开），彻底避免跨版本静默数据错位。

---

## 4. 方案第二部分：拖动滚动条自适应渲染与 Loading 架构

### 4.1 为什么采用“渲染背压驱动”，而不是“拖动速度阈值”

如果按“拖动速度 > X px/s 判定为快速拖动”来切换 Loading：
- **误判 1**：20 MB 文档快速拖 500 px 可能根本没离开当前窗口，或只需 20 ms 就能渲染完，硬弹 Loading 反而破坏连贯性；
- **误判 2**：500 MB 文档或低配机器/重语法区域，哪怕慢速拖动每秒也跨越几十页，渲染器其实已经跟不上，硬不弹 Loading 只会导致主线程被连续 `setContent` 塞死、滚动条本身卡顿。

因此，真正本质的界定标准只有一条：
> **“来得及”**：当后台完成一次窗口准备时，用户滚动条的最新目标位置仍然落在这批准备好的窗口之内（渲染追上了拖动）。
> **“来不及”**：后台刚准备好，滚动条已经跑出这批窗口之外（渲染被拖动甩开了），且持续处于追不上的状态。

### 4.2 规避“无限打断”的两个核心工程陷阱

直觉上“有新滚动就打断旧渲染”很合理，但如果直接粗暴实现，会踩中两个致命陷阱：

1. **陷阱 1：活锁饥饿（Starvation）**
   - 拖动滚动条时 `scroll` 事件频率为 60–120 Hz（每 8–16 ms 一次）。
   - 如果单次 `IPC + Worker` 准备耗时 20 ms，而每 16 ms 来新 `scroll` 就直接中断并从零重启，那么**没有任何一次准备能跑完**——明明可以 50fps 丝滑跟随，却变成全程黑屏 Loading。
2. **陷阱 2：主线程同步段不可打断**
   - `muya.setContent(state)` 一旦在主线程开始执行就无法中途取消。如果把已经过时的结果提交给主线程，不仅画面画出来就已经过时，还会让滚动条拖动手感卡死。

**解法：Single-Flight（单飞不抢占重启）+ 提交前双检查点裁决（Latest-Wins Discard）+ 基于脱节时长的状态机迟滞。**

---

### 4.3 三层递进调度模型

#### Layer 0：窗内快路径（Zero-Rebuild Fast Path）
每次滚动条触发 `seek(progress)` 时，将 `progress ∈ [0, 1]` 映射为精确目标：
```ts
interface SeekTarget {
  progress: number   // 0..1
  page: number       // Math.min(count - 1, Math.floor(progress * count))
  fraction: number   // progress * count - page (0..1)
  atEnd: boolean     // progress >= 1 - 1e-6
  timestamp: number  // performance.now()
}
```
在启动任何异步加载前，先检查 `target.page` 是否命中当前已渲染窗口 `[renderedFirst, renderedLast]`：
- **命中窗口内**：
  - **零 IPC、零解析、零 `setContent`、永不显示 Loading**！
  - WYSIWYG 模式：直接在已有的 `this._positions` 中二分定位 `(target.page, target.fraction)` 并同步设置 `container.scrollTop`（与原 `_reveal()` 逻辑一致，仅 `O(log N)`）；
  - 源码模式（CodeMirror）：直接将 `(target.page, target.fraction)` 换算为窗口内字符偏移并 `scrollTo`；
  - 若当前恰好处于 `CatchingUp` / `Loading`（例如用户拖出窗口不到 100ms 又拖回了原窗口），立刻取消滞留状态并回到 `Synced`。
- **边缘页静默预滑窗（可选增强）**：
  - 若 `target.page` 落在窗口边缘页（`first > 0` 或 `last < count - 1`），窗内快路径照常立即滚屏保证跟手，同时可在后台静默发起窗口平移准备（不计入“脱节”状态，也不触发 Loading）；等准备完毕且用户未剧烈跳离时再无缝锚定替换。

---

#### Layer 1：跨页单飞 + 最新目标覆盖（Single-Flight + Latest-Wins）

彻底移除当前写死的 `55ms` 防抖定时器。

- **最新槽位**：每次 `seek(progress)` 仅 O(1) 覆写 `this._latestTarget = target`。
- **单飞管线**：同一时刻最多只运行 1 个后台准备任务 `inFlight`（负责 `批量 IPC 读页` + `Worker 解析`）。
- **每帧合并派发**：如果当前没有 `inFlight`，在当前帧/下个 `requestAnimationFrame`（最多 16ms 合并同帧高频事件）内立刻取出最新的 `this._latestTarget` 启动。
- **两个可打断检查点（解决活锁 & 零主线程浪费）**：

```
启动 inFlight (target = T0，准备窗口 W0 = [T0.page - 1, T0.page + 1])
  │
  ├─▶ [异步] 批量 IPC 读取 W0 的磁盘页
  │     │
  │     ▼  ★ Checkpoint 1（进入 Worker 解析前）
  │     检查：此刻最新的 latestTarget.page 是否仍在 W0 内？
  │     ├─ 否（已被甩开！）→ 直接丢弃，跳过 Worker，立刻拿 latestTarget 重启下一轮！
  │     └─ 是 → 继续
  │
  ├─▶ [异步] MarkdownParserWorker 解析 W0 → { state, offsets }（不卡主线程）
  │     │
  │     ▼  ★ Checkpoint 2（进入主线程 muya.setContent 上屏前）
  │     检查：此刻最新的 latestTarget.page 是否仍在 W0 内？
  │     ├─ 否（已被甩开！= 来不及）→ 直接丢弃 state，不碰主线程 DOM！
  │     │                           计数 droppedCount++，立刻拿 latestTarget 重启下一轮！
  │     └─ 是（追上了！= 来得及）  → 立即在主线程提交 muya.setContent(state)，
  │                                 并按「最新的 latestTarget」（而非旧的 T0）精准 _reveal() 上屏！
```

**为什么这套模型彻底解决了活锁？**
- 正在跑的 `inFlight` 不会被 60Hz `scroll` 无脑反复杀掉重来；
- 只要“1 次后台准备耗时内，用户拖动的跨度不超过 ±1 页”，Checkpoint 2 就会稳稳命中“来得及”，画面以渲染器能达到的最高帧率（如 30–60fps）连续更新，而且每次定位的都是**最新一刻**的精确位置；
- 一旦用户跨度太大、文档极长、或者页面极其复杂导致 `latestTarget` 冲出 `W0`，Checkpoint 1 / 2 会在进入主线程 DOM 重建前精准拦截并丢弃过期帧，保证主线程不被过时渲染淹没。

---

#### Layer 2：4 态自适应状态机与防闪烁 Loading 策略

把“持续被打断追不上”自然量化为**画面脱节时长（Stale Duration）**：

```mermaid
stateDiagram-v2
    [*] --> Synced: 画面与滚动条位置一致

    Synced --> CatchingUp: 拖出当前已渲染窗口\n记录 staleSince = now\n启动 150ms Loading 计时器\n立即派发 inFlight(IPC+Worker)

    CatchingUp --> Synced: Checkpoint 2 命中 (来得及)\n提交 DOM 并定位到 latestTarget\n清零 staleSince，取消计时器

    CatchingUp --> CatchingUp: Checkpoint 1/2 被甩开 (来不及)\n丢弃过期结果，立刻追 latestTarget\n(now - staleSince < 150ms)

    CatchingUp --> Loading: 脱节达到 150ms 仍未追上\n显示轻量 Loading 遮罩 + 位置浮标\n切入「等停稳 (Settle)」策略

    Loading --> Loading: 持续拖动中\n暂停跨页提交与重解析，零主线程阻塞\n仅 0.1ms 级实时更新位置百分比/页码

    Loading --> Settling: 满足任一条件:\n1) pointerup / mouseup 松手\n2) 停顿 >= 60ms 无新 scroll\n立即按最终 latestTarget 发起准备

    Settling --> Loading: 最终渲染未完成用户又拖离目标窗\n作废本次结果，保持 Loading 继续跟随

    Settling --> Synced: 最终目标窗口完成上屏\n隐藏 Loading，清零 staleSince
```

#### 关键时序对比（两种典型场景）

**场景 1：不太长的文档（或渲染来得及）—— 全程零 Loading，实时显示拖动过程**
```
t=0ms   拖出窗口 → Synced → CatchingUp (staleSince=0)，启动 IPC + Worker
t=18ms  准备完成，检查 latestTarget 仍在 3 页窗内 → 上屏！→ Synced (清零 staleSince)
t=35ms  再次拖出窗口 → CatchingUp (staleSince=35)，启动 IPC + Worker
t=55ms  准备完成，命中 → 上屏！→ Synced
结果：全程未触及 150ms 阈值，用户看到完整的连续画面滚动，从未弹出 Loading。
```

**场景 2：极长文档（如 300 MB，一拖跨越数千页）—— 自动切入 Loading，松手即达**
```
t=0ms    拖出窗口 → CatchingUp (staleSince=0)，发起目标页 #120 准备
t=15ms   Checkpoint 1：用户已拖到页 #480，丢弃 #120，追 #480
t=32ms   Checkpoint 1/2：用户已拖到页 #950，丢弃 #480，追 #950
...      持续被甩开，主线程零 DOM 卡顿，滚动条 120fps 跟手
t=150ms  脱节满 150ms 仍未追上 → 切入 Loading，淡入轻量蒙层与进度胶囊（如 "48% · 144 MB / 300 MB"）
         停止后台反复重试，把 CPU 全部让给滚动条交互
t=620ms  用户松手 (pointerup) → 零等待进入 Settling，立刻读并渲染最终落点页 #2400
t=655ms  最终页上屏完成 → 隐藏 Loading → Synced
```

#### 4 个关键参数与手感细节

| 参数 / 机制 | 推荐初值 | 设计理由 |
| --- | --- | --- |
| `SHOW_LOADING_DELAY_MS` | **150 ms** | 覆盖正常单次跨页准备 + 上屏耗时（20–80 ms），确保能跟上时绝对不闪 Loading；又足够短，让用户拖大文件时立刻获得反馈而非以为卡死。 |
| `SETTLE_QUIET_MS` | **60 ms** | 处于 `Loading` 态且用户按住鼠标但停在某处想看一眼内容时，停顿 60 ms 即自动渲染出来（不必一定要松开鼠标）。 |
| 松手直通（`pointerup` / `mouseup`） | **0 ms 延迟** | 在 `index.vue` 的 `.large-file-scrollbar` 上配合 `window` 监听松手事件，处于 `Loading` 态时直接跳过 `60ms` 等待，立刻触发 `Settling`。 |
| Loading 视觉呈现与防闪烁 | 半透明背景（保留模糊/变暗的旧文本底图）+ 居中胶囊显示百分比与位置 + `90ms ease-in` CSS `opacity` 淡入 | 不黑屏/不白屏；即使极少数情况在 155ms 刚触发、165ms 就完成上屏，淡入动画刚开始即撤销，肉眼完全无闪烁感。 |

---

### 4.4 核心数据结构与调度接口设计（落地参考）

在 `packages/desktop/src/renderer/src/components/editorWithTabs/largeFileViewport.ts` 中新增调度状态与回调端口：

```ts
export type LargeFileSeekPhase = 'synced' | 'catching-up' | 'loading' | 'settling'

export interface LargeFileLoadingState {
  visible: boolean
  progress: number      // 0..1
  page: number          // 1-based or 0-based for display
  pageCount: number
  byteOffset: number    // 近似字节位置，用于浮标展示如 "144.2 MB / 300.0 MB"
  sizeBytes: number
}
```

端口扩展（`LargeFileViewport` constructor `port`）：
- `loading(file: IFileState, state: LargeFileLoadingState): void` — 通知 `index.vue` 控制轻量 Loading 浮层与位置胶囊；
- `parseMarkdown(markdown: string, options: IMarkdownToStateOptions): Promise<Parsed | null>` — 接入复用的 `MarkdownParserWorker`（`projection: 'preview'`），Worker 不可用时降级主线程 `parseMarkdownWithSourceOffsets`。

`LargeFileViewport` 关键方法演进：
- `seek(progress: number): void`：计算 `target`，按 Layer 0 → Layer 1 → Layer 2 分流，不再无条件 `clearTimeout` 死防抖。
- `seekEnd(): void`：由 `index.vue` 在滚动条拖动松手（`pointerup` / `mouseup`）时调用；若当前处于 `Loading` 态，立即取消 `settleTimer` 并启动 `Settling`。
- `_isPageInRenderedWindow(page: number): boolean`：判断 `first <= page && page <= last`（且已有完整 `_positions` / `_sourceRevision`）。
- `_scrollWithinWindow(target: SeekTarget): void`：窗内零重建滚动定位。
- `_pumpSeek(): void`：单飞循环——取 `this._latestTarget`，按双检查点执行 `批量读页 → Worker 解析 → 上屏或丢弃`。

---

### 4.5 配套前置减负（扩大“来得及”的能力边界）

调度器只是把现有性能发挥到极致，以下 3 项减负能直接把单次跨页耗时压低 **50%–70%**，让更多文档和更快拖动都落在“来得及”区间内：

1. **接入 `MarkdownParserWorker`（零主线程解析阻塞）**
   - `packages/desktop/src/renderer/src/services/markdownParser.worker.ts:26` 已原生支持 `projection === 'preview'`，返回 `{ state, offsets }`，与 `LargeFileViewport` 所需的 `parseMarkdownWithSourceOffsets` 返回结构完全一致。
   - 在 `LargeFileViewport` 中复用独立或共享的 `MarkdownParserWorker` 实例；由于 `MarkdownParserWorker.parse()` 本身已实现“单飞 + 仅保留最新等待任务”（见 `markdownParserWorker.ts:52-55`），与 Layer 1 完美契合。
2. **主进程批量读页 IPC：`mt::large-file::pages`**
   - 在 `packages/desktop/src/main/filesystem/largeFile.ts` 增加 `readLargeFilePages(source, first, last)`：
     - 仅执行 **1 次 `openSource()`** 和 **1 次收尾 `verify()`**；
     - 连续读取 `[first, last]` 区间字节并在内存中按 `boundary()` 切分为页数组返回；
     - 同步在 `shared/types/applicationState.ts` 和 `sessionHost.ts` 注册 `mt::large-file::pages` 通道。
3. **摘除 `goTo()` 热路径中的同步 `editor.getMarkdown()`**
   - 当前 `largeFileViewport.ts:327` 每次翻页都同步执行 `this._rendered = editor.getMarkdown()`，只为给后续 `edit()` 提供 diff 基线。
   - 改为**惰性基线策略**：
     - 窗口切换完成后先将 `this._rendered = undefined`（标记基线待计算），并在 `requestIdleCallback`（窗口稳定空闲时）静默补算；
     - 在真正触发首次编辑前（`beforeinput` / `keydown` 捕获阶段，或在 `Muya` 内容首次变动前由 `jsonState` 旧快照计算），若 `this._rendered === undefined` 再同步补算一次。
     - 这样在纯滚动/拖动浏览期间，**完全免除每次翻页的全窗口 Markdown 反序列化开销**。
4. **源码模式（CodeMirror）与分屏模式（Split Preview）统一走同一套调度**
   - 在 `this._source === true` 时：
     - 不需要走 `MarkdownParserWorker` 和 `muya.setContent`，仅需批量读页后交给 `showSource()`，耗时极短，绝大多数情况下会天然停留在“来得及”区间；
     - 当进入分屏模式（同时挂载 `splitPreview.vue`）时，同样受 `Loading` 状态保护——在 `Loading` 态不向 `splitPreview` 推送中间态 `largeFileMarkdown`，避免右侧预览区在高速拖动时反复重渲染拖垮主线程。

---

## 5. 边界场景与防坑清单

| 边界场景 | 预期行为与保护机制 |
| --- | --- |
| **拖出窗口 < 150ms 后立刻拖回原窗口** | Layer 0 命中当前已渲染窗口，直接窗内定位，递增 `epoch` 作废后台 `inFlight`，清除 `staleSince` 与 Loading 计时器，切回 `Synced`。 |
| **Loading 期间按下 `Ctrl+Home` / `Ctrl+End`、执行查找跳转、或用鼠标滚轮接管** | `takeScrollControl()` 立即退出 `Loading`/`Settling`，取消 `settleTimer` 和旧 `epoch`，按正常跳转流程渲染目标页。 |
| **拖动过程中切换标签页、关闭标签或切换源码/所见即所得模式** | `clear()` / `setSourceMode()` 统一递增 `epoch`、清理全部定时器，并派发 `loading(file, { visible: false, ... })` 防止 Loading 残留到其他标签。 |
| **Windows / macOS 滚动条拖动松手检测不到 `pointerup`** | 原生滚动条轨道点击或拖动在部分平台不会向元素冒泡 `pointerup`（浏览器原生控件吞事件），因此 **`SETTLE_QUIET_MS (60ms)` 必须作为保底主路径**，`window` 级 `pointerup/mouseup` 作为零延迟加速路径，双保险永不卡死在 Loading。 |
| **极端密集单页（如 24 KB 全是 `a\n` 共 12,000 行）** | 即使单页字节数已定标，极端文件仍可能单次 `setContent` 超时。因本方案基于脱节时长而非固定速度，此类文件也会自动在 150ms 后进入 Loading + Settle，不会阻塞滚动条拖动。 |
| **旧草稿恢复与页大小变更冲突** | `LargeFileDraft` 增加 `pageBytes` 字段；若恢复草稿时与当前 `LARGE_FILE_PAGE_BYTES` 不一致，明确报错拒绝错位应用。 |

---

## 6. 分阶段实施与验收计划

### Phase 1：实测基准与分块大小定标
1. 编写可复现的 Electron 实测基准脚本，生成 A/B/C/D 4 类 20 MB 测试文档。
2. 跑通 `8 / 12 / 16 / 24 / 32 / 48 / 64 KB` 全梯度测试，输出各阶段耗时（`ipcRead / parse / mount / serialize / paint / typingP95`）数据表。
3. 依据 §3.3 的双约束法则确定最终 `LARGE_FILE_PAGE_BYTES`（同步更新 `LargeFileDraft.pageBytes` 校验）。

### Phase 2：前置渲染管线减负
1. 主进程新增批量读页 `readLargeFilePages` 及 IPC `mt::large-file::pages`。
2. `LargeFileViewport` 接入 `MarkdownParserWorker`（`projection: 'preview'`）异步解析。
3. 将 `this._rendered = editor.getMarkdown()` 从 `goTo()` 热路径改为惰性/空闲计算，并补充编辑正确性单测（验证编辑跨页回写、撤销/重做、行尾符保留均不受影响）。

### Phase 3：自适应滚动调度器与 Loading UI 落地
1. 重构 `LargeFileViewport.seek()`，实现 Layer 0 窗内快路径 + Layer 1 单飞双检查点 + Layer 2 四态状态机（`Synced / CatchingUp / Loading / Settling`）。
2. 在 `index.vue` 中接入轻量防闪烁 Loading 浮层（含进度百分比、近似字节/页码位置指示及 CSS 淡入过渡）与松手加速信号。
3. 兼容 WYSIWYG、源码模式与分屏预览模式。

### Phase 4：测试与手感验收
- **单元测试**（`packages/desktop/test/unit/specs/large-file.spec.ts`）：
  - 批量读页边界与 UTF-8 / 行尾完整性、`pageBytes` 草稿版本校验；
  - 模拟快/慢异步 `parse` 与高频 `seek`，覆盖状态机全部迁移路径（窗内快路径、追上不弹 Loading、持续甩开 150ms 进 Loading、停顿 60ms/松手 Settling、拖回原窗取消 Loading、无活锁验证）。
- **E2E 与人工手感验收**（`packages/desktop/test/e2e/large-file-editing.spec.ts`）：
  - 20 MB 普通文档连续拖动滚动条：全程可见连续画面更新，无 Loading 闪烁；
  - 200 MB+ 大文档快速大幅拖动滚动条：150ms 后平滑显示轻量 Loading + 实时位置胶囊，滚动条本身不掉帧，松手瞬间落位并渲染清晰内容；
  - 拖动落位后立即编辑、撤销、保存，全文数据零损坏。
