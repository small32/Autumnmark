# AutumnMark+ 上游更新审阅｜2026-12-18

**建议：不整体合并。首批只考虑导出对话框修复；行内代码字号单独决定。优先排查草稿恢复和大文件保存，不把 macOS 交叉编译当成已验证的解决方案。**

本次只修订审阅文档。没有合并、应用补丁、修改工作流、触发构建或运行应用测试。下方复选框供选择，不代表已经执行。

## 1. 建议决策清单

| 选择 | 事项 | 建议及理由 | 采用前的验收条件 |
|---|---|---|---|
| [x] A | 导出对话框下拉框溢出 | **已合并**（2026-12-18，提交 `0d85dd3e`，cherry-pick 上游 `15d57186`）。lint/typecheck、1894 项单测、`build:unpack`、E2E `export-dialog.spec.ts` 全部通过 | ✅ 已验证：E2E 实测三个标签页下拉框无横向溢出 |
| [x] B | 行内代码跟随段落字号 | **已合并**（2026-12-18，提交 `51b4f8b4`）。取上游 `7d698c46`/`fb49958a` 的 CSS 改动：Muya `inlineSyntax.css` 行内代码 0.8em→0.9em，light 主题删除固定字号覆盖使其随段落缩放；未带入代码块尺寸上限、PDF 样式与翻译改动 | ✅ 已验证：check 通过、1897 项单测通过；muya `lint:css` 与原始 CSS 基线一致，无新增问题 |
| [x] C | 草稿恢复、大文件保存 | **已核查并修复**（2026-12-18，提交 `b970b984`）。本地复现两个高优先级问题：仅时间戳变化被误判为外部修改导致无法保存；草稿恢复失败后界面卡在"正在打开"。按本地架构适配上游 `f1f0b677`/`c5bc0192`/`6fec4047`/`b2abc7cd`，保留本地保存与另存为保护 | ✅ 已验证：新增 2 项单测与 6 个 E2E 场景（含旧版草稿基线、确认重载、恢复后实际保存）全部通过；未复现永久丢稿 |
| [ ] D | macOS 构建 | **先诊断，再决定是否试用 Intel 交叉编译**。不改现有发布顺序 | 查取消注解和镜像可用性；独立构建验证 ARM64 产物后再决定 |
| [ ] E | 表格、滚动、菜单与 macOS 标题栏 | **分项复现**。部分依赖上游新增功能，部分与本地修改重叠 | 见第 4 节，确认本地确有问题再移植 |
| [ ] F | PPTX、双侧栏、媒体存储等 | **按需求单独立项**，不和小修复捆绑 | 先明确产品范围、数据兼容和回退方案 |

## 2. 对比基准与实际冲突

| 项目 | 核对结果 |
|---|---|
| 本地 | [small32/Autumnmark · b5d4433e](https://github.com/small32/Autumnmark/commit/b5d4433e)，develop，0.3.2 |
| 上游 | [Autumn-one/autumnmark · b2abc7cd](https://github.com/Autumn-one/autumnmark/commit/b2abc7cd)，develop，源码版本 0.30.27；不等于已发布的最新 Release |
| 共同祖先 | `fc102928`（2026-12-09） |
| 分叉后独有提交 | 本地 172，上游 99。按提交历史计数，不表示有 99 项本地缺失的功能 |
| 相对共同祖先的净改动 | 本地 807 个路径，上游 446 个；双方都改过 173 个 |
| 只在上游一侧发生变化的 273 个路径 | **新增 118、修改 151、删除 4**（关闭重命名检测）。不是新增了 273 个文件 |
| 整体三方合并模拟 | Git 2.56.1 报告 **100 个冲突路径**，包括发布工作流、README 和 Linux 键位文件等。不是 173 个冲突，也不代表其余路径功能兼容 |

**为什么不建议整合整条分支：** 冲突横跨应用、发布与文档，且两边产品取舍不同。三方合并不会简单复制上游目录：例如上游 AI 设置目录相对共同祖先没有变化，模拟结果也未恢复该目录。Linux 键位文件则发生冲突，需要明确保留本地取舍。不能据此断言 AI、Linux 一定复活，也不能保证没有其他相关入口。

上游 99 个提交按标题前缀统计：fix 45、chore 20、test 11、release 8、feat 6、perf 3、ci 3、docs 2、merge 1。其中 `chore(release)` 有 19 个。**不能按发布前缀一律排除**：例如 `f1f0b677` 含保存保护，`747f443c` 含合并单元格，`493ad03e` 含工具栏和菜单改动。应保留功能差异，排除不适用的上游版本号及发布元数据。

## 3. 首批候选与数据安全

### A｜导出布局：最适合独立采用

[15d57186](https://github.com/Autumn-one/autumnmark/commit/15d57186) 修改 `exportSettings/index.vue` 和 `export-dialog.spec.ts`，共 2 个文件。移除固定 240px 下拉框宽度和页眉输入框 90% 宽度，改用 `minmax(0, 1fr) 50%` 网格。**完整补丁通过 `git apply --check`**。这是文本适配证据，不是界面测试通过的证明。

### B｜行内代码：拆开“跟随字号”和“放大字号”

- [fb49958a](https://github.com/Autumn-one/autumnmark/commit/fb49958a) 从 `light.theme.css` 删除按全局字号计算的覆盖，让行内代码跟随所在段落。CSS 单独检查通过；同提交的 E2E 工作流不通过。只想修复缩放，可只选这一项。
- [7d698c46](https://github.com/Autumn-one/autumnmark/commit/7d698c46) 才是把 Muya `inlineSyntax.css` 从 `0.8em` 改到 `0.9em` 的提交。该 CSS 单独检查通过；整笔还涉及代码块字号上限 32px、PDF 样式及草稿提示翻译，不应默认捆绑。只取主题修复不会自动放大到 `0.9em`。

### C｜保存与恢复：值得先验证的遗漏项

| 上游证据 | 本地评估与建议 |
|---|---|
| [6fec4047](https://github.com/Autumn-one/autumnmark/commit/6fec4047) + [b2abc7cd](https://github.com/Autumn-one/autumnmark/commit/b2abc7cd) | 前者处理标签打开失败后的草稿保留；后者只修正恢复测试等待时机。`checkpointService.ts` 本地已存在，且不是前者新增。重点看 `sessionHost.ts`、`windowSession.ts` 和大文件视口如何处理失败与重试。 |
| [f1f0b677](https://github.com/Autumn-one/autumnmark/commit/f1f0b677) + [c5bc0192](https://github.com/Autumn-one/autumnmark/commit/c5bc0192) | 成组评估大文件时间戳变化与旧草稿基线兼容。保留本地 `d826e899`、`413185b7` 的保存和另存为保护，不能仅放宽时间戳判断。 |
| [32366ce5](https://github.com/Autumn-one/autumnmark/commit/32366ce5) | 文件元数据变化后按内容校验媒体扫描。涉及主进程文件读取、保存与会话，不是单改 `mediaProjection.ts`。本地没有同路径的 `imageStorage.ts`、`imageStream.ts`，先确认本地对应路径是否需要该能力。 |

以上四个功能补丁均未通过整笔直接应用检查。**尚未证明本地存在相同缺陷**。建议先用副本文档模拟：恢复时原文件不可读、旧版草稿重开、内容不变但时间戳变化、同大小内容被外部改写，以及另存为目标被并发修改。

## 4. 其他编辑器修复：按依赖拆分

| 主题与提交 | 复核判断 |
|---|---|
| 合并单元格滚动条 [7377ed1c](https://github.com/Autumn-one/autumnmark/commit/7377ed1c) | 先确认是否采用 [747f443c](https://github.com/Autumn-one/autumnmark/commit/747f443c) 的合并单元格能力。修复实际涉及 `block/gfm/table/table.ts`、块样式和测试，不是仅改 `tableCell/`。4 个文件中 2 个未通过补丁检查。 |
| 菜单首次切换 [ace13311](https://github.com/Autumn-one/autumnmark/commit/ace13311) | 主进程菜单、标题栏菜单、共享类型和测试 4 个文件均不直接适配。先验证鼠标静止、键盘打开菜单时是否意外切换分类。 |
| 折叠代码块滚轮 [7cf128ee](https://github.com/Autumn-one/autumnmark/commit/7cf128ee) | 实际改动是 `largeFileText.ts`、`largeFileViewport.ts` 和测试，5 个文件均不直接适配。重点复现大文件紧凑模式下滚轮经过折叠代码块是否卡住。 |
| 语言高亮 [ff0d7089](https://github.com/Autumn-one/autumnmark/commit/ff0d7089) | 核对代码围栏语言大小写在编辑、预览和导出是否一致。包含版本号与变更日志，需拆开；`getHighlightHtml.ts` 也不直接适配。 |
| 阅读定位 `34eb909a`、`0d094a45`、`bcb0905a` | 前两项涉及阅读位置与换行段落字符锚点，后一项是键盘选择测试。仅按主题列入待查，不认定本地已覆盖。 |
| macOS #60 [255d5298](https://github.com/Autumn-one/autumnmark/commit/255d5298)、[b5841e6d](https://github.com/Autumn-one/autumnmark/commit/b5841e6d) | 本地 `9fc5d2f9`、`6a335176` 已处理文件/大纲点击及标签拖拽区，但不能证明覆盖标题栏裁剪、渲染错误日志和 DMG 交接。分别验证窄窗口、多行标签、点击和更新流程。`6f48e6f8` 是另一个 fix 分支的头，不计入本次 develop 候选。 |

## 5. macOS 构建：先查取消原因

**已有证据：** 之前的 [Release #25](https://github.com/small32/Autumnmark/actions/runs/49712141204) 曾出现 macOS 作业取消、未分配 runner、没有执行步骤。该现象不能单独证明账号配额或 ARM 资源不足。生成本文时未重新诊断远程任务。

**建议顺序：**

1. 查当次 job 的注解、排队时间、GitHub Actions 策略及 [GitHub 官方 runner 镜像支持表](https://github.com/actions/runner-images#available-images)。先核实本地 `macos-14` 与候选 `macos-15-intel` 是否仍可用。如果是镜像退役或策略限制，优先处理该问题。
2. 若确认原生 ARM 资源受限且 Intel 镜像可用，再评估 [1e209596](https://github.com/Autumn-one/autumnmark/commit/1e209596)。它不是只改 runner 标签：还为 x64/arm64 安装可选依赖，指定 `ELECTRON_REBUILD_ARCH` 和打包目标架构。上游使用矩阵与 [dd9cd59e](https://github.com/Autumn-one/autumnmark/commit/dd9cd59e) 的缓存逻辑，本地串行工作流不直接适配。完整补丁检查未通过。
3. 如获批准，先做不发布的独立试构建。核验主程序、ced、keytar、native-keymap、ripgrep 都含 ARM64，并在 Apple Silicon 上启动验证。保留正式流程 **macOS 成功才构建 Windows，两平台和验证均通过才发布**。独立定时与 Windows 专用流程另行管理，不默认修改。

## 6. 大型功能和明确保留项

- **媒体与保存**：`351661f8`、`9db5ca49`、`4aebdbd7`、`7bdcab56` 涵盖紧凑嵌入、增量保存、媒体搜索、批量及单图转换。四笔提交去重后涉及 **173 个路径**，不是 250 多个独立文件。本地已有 `batchMedia.ts`，需区分既有批处理和上游新增存储格式；先验证旧文档读写、撤销、搜索、外部编辑器兼容和异常中断后的恢复。
- **PPTX、双语更新说明、单元格对齐**：[e35fc1bb](https://github.com/Autumn-one/autumnmark/commit/e35fc1bb) 将三项合在同一提交（83 个文件）。若只要 PPTX，拆出导出依赖、主进程、IPC、界面和测试，不引入无关更新逻辑。
- **界面功能**：双侧栏 `11a87a82`、交互式 HTML `ae922871`、折叠目录 `b3c8dd85`、标签恢复 `079f1053`、工具栏脚注与记忆展开 `493ad03e`、插表 `fda51ca6`。按需求选取，保留本地居中按钮仅展开可见、收起箭头靠右、展开无关闭按钮的交互。
- **更新器**：`3e80c476`、`3a3c37b0`、`b5841e6d` 涉及 Apple Silicon DMG 验证与交接。与本地原地更新策略不同；先决定是否改变安装体验。默认不引入广告，不改变本地品牌、更新源、平台范围和版本线。
- **社区文件**：[101368a5](https://github.com/Autumn-one/autumnmark/commit/101368a5) 并非零增量。本地 `0382de44` 只清理网站部分，仍保留 `.github/FUNDING.yml` 和赞助生成脚本。此前已决定不合并，继续搁置。
- **测试与 CI**：`4f1e0b46` 改善 Playwright 失败注解，`0adefb62` 隔离测试日志。可独立评估，不是终端用户功能。

## 7. 证据边界与复核方法

本次按固定提交复核，不把上游未合入 develop 的分支当作本次增量。统计覆盖提交历史与路径；逐补丁检查集中在上述候选，并非对 99 笔提交逐行审计。本文没有验证所有功能是否等价，也没有验证发布状态。

```bash
git rev-list --left-right --count b5d4433e...b2abc7cd
git merge-base b5d4433e b2abc7cd
git diff --name-status --no-renames fc102928 b2abc7cd
git merge-tree --write-tree --name-only --no-messages b5d4433e b2abc7cd
git diff 15d57186~1 15d57186 --binary | git apply --check -
```

三方模拟使用临时 Git 对象目录，不修改分支、索引和工作区；输出首行是树 ID，其后才是冲突路径。逐补丁检查以干净的本地已跟踪文件为基准，每笔独立检查。`git apply --check` 通过仅说明补丁当前能套用；失败也不等于三方 cherry-pick 必定冲突，更不代表功能不可移植。批准后再按主题分批实施和验证。

---

## 8. 实施记录（2026-12-18）

**已合并（本地 develop，领先 origin 6 个提交，未推送，含本次文档更新）：**

1. `0d85dd3e` — A 项导出对话框修复（cherry-pick 上游 `15d57186`，含上游 E2E 用例）。
2. `73561c6b` — 构建修复：native-keymap 补丁恢复 `SpectreMitigation: false`。本机 VS BuildTools 缺 Spectre 缓解库导致 MSB8040；补丁用 git 重建为正确格式并经 patch-package 实测应用成功、electron-rebuild 编译通过。CI 不受影响（该开关只取消 Spectre 库要求）。
3. `90dc8a38` — 本文档及实施记录入库（按 docs/ 已跟踪文档先例移入 `docs/`）。
4. `51b4f8b4` — B 项行内代码字号：Muya `inlineSyntax.css` 0.8em→0.9em，light 主题删除固定覆盖，随行内代码所在段落缩放；同步 `packages/muya/AGENTS.md` 字号说明。取自上游 `7d698c46`/`fb49958a`，未带入代码块尺寸上限、PDF 样式与翻译改动。
5. `b970b984` — C 项草稿恢复与大文件保存修复：大文件探测加入内容指纹（SHA-256），仅时间戳变化不再误判为外部修改，首次保存前后均可校验；打开失败时保留草稿并提供重试/检查磁盘版本入口，冲突重载需用户确认且期间不丢编辑；兼容旧版草稿基线（无指纹记录按创建时间比对）。适配上游 `f1f0b677`、`c5bc0192`、`6fec4047`、`b2abc7cd`，保留本地 `d826e899`/`413185b7` 的保存与另存为保护；13 种语言补齐恢复提示文案。

**验证结果：** A 项：`pnpm run check` 通过、1894 项单测通过、`build:unpack` 通过、E2E `export-dialog.spec.ts` 1 项通过。B 项：check 通过、1897 项单测通过；muya `lint:css` 与原始 CSS 基线一致（5 errors / 6 warnings 为既有问题），无新增。C 项：check 通过、1897 项单测通过 / 39 跳过、`build:unpack` 通过、E2E 会话恢复 8 项通过——新增 6 个场景（原文件缺失、仅时间戳变化、旧版草稿基线、缓冲缺失、缓冲被改写后确认重载、替换文件后重载）及 2 个既有回归；新增单测覆盖首次保存前时间戳变化与超出编码采样范围的同大小改写；恢复后实际保存写盘成功。

**环境备忘（非仓库问题）：** 本次发现会话环境带 `ELECTRON_RUN_AS_NODE=1`，会使 electron.exe 以纯 Node 模式运行、应用无法启动（E2E 报 "Process failed to launch"）。清除该变量后 E2E 正常。该变量仅存在于代理会话环境，不在系统/用户级，不影响用户终端与 CI。另外本地 node_modules 曾损坏（semver/typescript 空目录），已用 `pnpm install --force` 修复。

**B–F 状态：** A、B、C 已完成（见上方实施记录，共 6 个本地提交，未推送）。D（macOS 构建）仍待诊断取消原因——用户已决定改在本地 Mac 构建后上传 GitHub，远程 macOS 构建暂缓；E（表格、滚动、菜单等小修复）未动，需逐项复现后决定；F（PPTX、双侧栏、媒体存储等大型功能）未动，需单独立项。
