# EDITOR · 文档编辑器（v3.2；编辑器内核与 v1.2 相同）

> 目标不是"做一个 Word"，而是**让卡片里的内容都用同一种方式编辑**。
> v1.2 取消了按内容类型分卡的旧设计：所有内容卡都是 **note（文档卡）**，正文是一份块结构文档；
> 表格、图片、高亮块、状态、附件都是文档里的块。编辑器是它们的唯一编辑入口。
>
> v1.3（schema v4）改的是"卡片住在哪、被投影到哪"：每张卡有一个**唯一主库**，视图只是投影。
> **编辑器只编辑内容，不负责归属**——打开 / 保存 / 关闭都不会改 `card.libraryId`，
> 也不会动它在各视图里的挂载。跨库引用的卡片在任何一个视图里打开编辑，改的都是同一份内容。
>
> **v3.2（2026-11-20）只动输入与显示，不动数据模型**：
> ① 粘贴多行纯文本按块插入（修「只保留第一段」）；② 粘贴图片走串行队列；
> ③ HEIC / HEIF 懒加载 `heic2any` 转 JPEG 后再压缩；④ 图片显示宽度从「小图 / 大图」两档改成
> 120–720 连续滑条（四档 180 / 300 / 480 / 720）+ 编辑器内拖角改宽；
> ⑤ 元信息行改成「创建 + 修改时间」；⑥ header 右侧新增「分享 / 导出」；
> ⑦ peek 顶部空隙压缩（40px 预览 / 44px header / 正文 `pt-3`）。**schema 仍 v5、`NotePayload` 无新字段。**

## 1. 为什么仍然是 BlockNote

| 选项 | 判断 |
| --- | --- |
| 自己用 contenteditable 写 | 行内样式、输入法、撤销、表格、粘贴、移动端键盘全是坑；投入产出比最差 |
| TipTap 裸装 | 可控但块模型 / 键盘行为 / 表格手柄都要自己搭，等于重做 BlockNote |
| **BlockNote 0.57 + Mantine 9** | 基于 TipTap 3 / ProseMirror；块模型、中文词典、表格、撤销、拖拽把手开箱即用；React 19 支持 |

v1.2 **只换外壳与视觉，不重写内核**：关掉 BlockNote 自带的
formattingToolbar / linkToolbar / slashMenu / filePanel，保留 `sideMenu`（拖拽把手）与
`tableHandles`（表格手柄），再用 CSS 做成 v6 的"淡雅左栏"。

代价（诚实记录）：

- **体积**：编辑器是最大的一个懒加载 chunk（约 1MB 级，gzip 数百 KB），具体数值以当次
  `pnpm build` 输出为准。`DocEditorHost` 用 `React.lazy` + `Suspense` + `ErrorBoundary`，
  首屏主包不加载编辑器。
- **自带 UI 全没了**：没有斜杠菜单、没有格式条、没有链接浮层、没有文件面板；这些交互要自己维护
  （插入面板 / Aa 菜单 / ⋮ 更多 / 附件选择），也意味着"给选中文字加链接"这一类能力本轮**没有入口**。
- **依赖**：`@blocknote/core` / `@blocknote/react` / `@blocknote/mantine` + Mantine 9，是 m1.1 引入的
  既有运行时依赖；v1.2 与 v1.3（schema v4 重构）都没有新增依赖。
  **v3.2 为 HEIC 转换新增 `heic2any`**（`src/lib/image.ts` 里 `import('heic2any')` 动态加载，
  只有遇到原生解不开的 HEIC 才下载，1.35MB chunk，不影响首屏与普通图片）；不是编辑器主包依赖。
- **许可证**：BlockNote / Mantine 为 MPL-2.0；未修改其源码，只做主题与样式覆盖。

## 2. 数据模型：一份 doc，三个投影

```ts
// src/domain/types.ts（详见 docs/MODEL.md）
CardBase {
  id; libraryId: string;               // v4：唯一主库归属（编辑器不修改）
  authorType; aiMeta?; triageStatus;   // 血统 / 推导整理态
  capturedDate; createdAt; updatedAt;
}
NotePayload {
  text: string;   // 纯文本投影：搜索 / 卡片标签 / AI 上下文
  md?: string;    // Markdown 投影：复制 / 导出
  doc: RichDoc;   // 块结构：编辑器回填 + 读态渲染（note 卡必有）
}

RichDoc { version: 1; blocks: RichBlock[] }
RichBlock { id?, type, props?, content?, children? }
```

- **doc 是唯一事实源**；编辑时只维护 BlockNote 文档，保存时把 `editor.document` 交给
  `actions.updateCardDoc(cardId, blocks)`，由 `domain/ops` 统一重算 `text` / `md`。
  UI 不自己拼投影，避免"编辑器里是 A、卡片上是 B"。
- **领域层不 import BlockNote**：`RichDoc` 是最小结构契约，换编辑器 / 做静态导出都不用改数据模型。
- 块类型沿用 BlockNote：`paragraph / heading / bulletListItem / numberedListItem / checkListItem /
  quote / codeBlock / table / image / divider`，另加两个自定义块 `callout` / `status`
  与内置的 `file`（附件）。
- 表格是 `table` 块（`content.type === 'tableContent'`），**不是卡片**；AI 生成的对比表也只是
  "heading(2) + table" 的普通文档（见 [AI.md](AI.md)）。
- **归属与投影是卡片外的事**：`libraryId` 由卡片头主库胶囊（`LibraryPopover`）/ 批量归库（`MoveLibrarySheet`）改，
  视图挂载由伴随式卡片仓 / 移出动作改；编辑器两条都不碰。

### 2.1 schema v5 迁移（与编辑器相关的部分）

- `SCHEMA_VERSION = 5`；装载时 `domain/migrate.ts` 的 `normalizeDb` 把 v1–v4 的旧结构收敛成
  v5 模型：旧导图 / 专题节点 / 引用（v1–v3）→ 主库 + 视图 + 视图项；
  白板 `clusterTag` → `section` 项、旧 `edges` / `columns` → `views.config`（v4→v5）；
  旧 `text` / `table` 卡形态仍按 v3 规则转成 note 卡（标题 + 表格块），旧绑定补 `targetBlockId`。
- **note 载荷 `doc / text / md` 与块结构完全没变**：编辑器读到的还是同一份 `payload.doc.blocks`，
  不需要认识主库、视图、视图项。
- **v3.2 的迁移不碰文档**：`normalizeDb` 新增的 `columnMeta` / `doneAt` / `mindmapCardScale` /
  `fontMode` / `tagFilter` 都在视图配置与 prefs 上；图片块的 `previewWidth` 仍是块 prop，
  旧文档里的 260 等任意值继续按原值渲染（读态只 clamp 到 120–720 的显示范围）。
- 编辑器只接受 note 卡：`DocEditorHost` 用 `isNoteCard` 过滤，`DocEditorSheet` 只从
  `payload.doc.blocks` 初始化，拿不到旧形态。
- 迁移在内存里完成、下一次落盘才写 v4；旧版本客户端读不了 v4 数据（没有双向兼容承诺）。

## 3. 结构：全屏覆盖 + Side-Peek 两种宿主

```
// full（日志流）：覆盖整个应用设备框
<overlay role="dialog" aria-modal data-doc-editor  z-70>
  <header 52px + pt-safe>    ← 返回 | 保存状态 | 撤销 / 重做 / 分享 / 目录
  <scroll>                    ← 白纸区：max-w-[720px]，无边框块
    BlockNoteView
  </scroll>
  <dock absolute bottom: keyboardInset>   ← 底部工具栏 + 插入面板 / 智能识别
</overlay>
```

- 编辑器覆盖**应用设备框**（不是浏览器视口），背景用 `inert` 隔离，Tab / 点击不会跑到背后的卡片流；
  关闭后焦点还原到打开前元素。v8 的 Side-Peek 宿主由 `DocEditorHost` 包一层定位容器：
  平板在右侧 `max(44%, 360px)` 分栏（与主区让出的 padding 严格等宽）、左侧画布让出空间；
  手机是顶部留 **40px**（v3.2 从 48 压缩）真画布预览窗口、可下拉回弹的抽屉；
  peek 时 header 44px、不再叠 `pt-safe`、正文区 `pt-3`（把垂直空间还给标题与正文）。
  QA 实测 peek frame → 标题：手机 **70px** / 平板 **57px**，标题顶部 y 较 v3.1 减少 **28 / 32px**。
  `DocEditorSheet` 内部结构不变，只是去掉自带遮罩与 z-index（`peek` 属性）。
- **入口统一为「点卡片」**：点卡片的任意处（标题 / 摘要 / 日期行 / 留白）都打开编辑器——
  日志流（`variant="stream"`）打开全屏白纸；白板 / 看板 / 导图内联叶子
  通过 `onOpen` 打开 Side-Peek（`actions.openEditor(cardId, 'peek')`），背后的空间上下文保留；
  卡片 `•••` 菜单里也有「编辑文档」。底部拇指区中键的随手记抽屉「放大写」走 `actions.openComposer()`：
  草稿先落成一张卡（归当前目标库），再打开编辑器继续写；空草稿退出不留空卡。
- **v2.0 标题行 = 文档第一个 H1**：白纸顶部有一行 24px 无边框标题输入框（placeholder「标题」），
  它读写的正是文档第一块 `heading(level:1)`——**不新增数据字段**。编辑器里这个 H1 块用 CSS 隐藏
  （`editor.css`），避免输入框与正文重复；读态 / Markdown 复制 / 导图目录仍按普通 H1 处理。
  没有 H1 的旧卡片第一次输入标题时自动在文档头插入 H1；在正文里编辑这个 H1 也会同步回标题输入框；
  标题行回车直接把光标送进正文（没有正文就先建空段落）。
- **编辑不改变归属与落点**：保存只走 `actions.updateCardDoc`，`libraryId` 与所有 `viewItems` 均不变；
  关闭后回到打开前的主库 / 视图 / 滚动位置（导航偏好存在 `db.prefs`）。
- **打开 ≠ 直接编辑**：已有文档打开先停在阅读态——不自动聚焦正文（无光标、手机不弹键盘），
  轻点正文内容才聚焦出现光标；只有「放大写」草稿（`composerCardId`）打开时 `editor.focus()` 接着写。
  首次挂载按 `key={cardId}` 重建，外部 db 更新不反向灌入正在编辑的实例。
- **dock 跟随软键盘**：监听 `window.visualViewport`，键盘弹出时把 dock 抬到键盘上方；
  内容区底部留白 = dock 实际高度 + 24px（`ResizeObserver` 跟随面板展开/收起）。
- 打开插入面板 / 智能识别 / Aa 时会先 `blur` 编辑器（收起软键盘）；点「键盘」按钮再聚焦。

## 4. header

| 位置 | 内容 | 行为 |
| --- | --- | --- |
| 左 | 返回 / 收起（`full` 用 chevronLeft「返回时间流」，`peek` 用 chevronDown「收起编辑器」） | flush 保存后关闭编辑器；正文为空则丢弃改动并提示「正文为空，改动未保存」 |
| 中 | 保存状态点 + 文案 | 点 / 文案来自 `dirty` 与 `store.ui.saving`：已保存（玉绿）/ 编辑中（琥珀）/ 保存中（琥珀）/ 保存失败（玫红）；**字数已移到标题下方元信息行**（v3.2 起 header 中间只剩保存状态） |
| 右 | 撤销 / 重做 / **分享 / 导出（v3.2）** / 目录 | `editor.undo()` / `redo()`；分享按钮 `actions.openShare({ cardId })`；目录打开标题大纲浮层（H1–H6，常用 H1–H3） |

- 撤销 / 重做可用性来自 `editor._tiptapEditor.can()`；极少数初始化窗口取不到时保持可用（不误禁用）。
- 目录：`docStats(doc).outline` 生成（只收 heading），点击 `editor.setTextCursorPosition(id)` +
  `scrollIntoView({ block: 'center' })`；没有块 id 的旧块在列表里置灰不可点。
- 三栏布局在 390px 宽下不换行；header 高 **full 52px / peek 44px**（peek 不再叠安全区）。

### 4.1 标题行与元信息行（v3.2 更新）

- **标题行**：白纸顶部 22px 无边框输入框（placeholder「标题」），数据上就是文档第一个标题块
  （H1–H6 都认），不新增字段；Enter 把光标送进正文。见 §3。
- **元信息行**（标题下方，`text-micro text-ink-400`、`animate-fade-slide`）：
  - v3.2 起显示 **创建 + 修改** 两个时间：`创建 11月18日 09:20 · 修改 11月19日 14:22 · 93 字 ·
    {主库下拉} · 在 3 个视图里`；
  - 创建与修改相差 **< 60 秒**时只显示「创建于 11月18日 09:20」（新卡片不必两行同一个时间）；
  - 完整时间（含年份）放在 `title` 里；`data-doc-created` / `data-doc-updated` 供验收脚本定位；
  - 主库下拉点开 `LibraryPopover` 换归属；字数仍在这里，不在 header。
- 元信息行的时间来自 `card.createdAt` / `card.updatedAt`；编辑器保存时 `updatedAt` 随内容变化刷新，
  所以「修改」时间与自动保存的节奏一致（第一次保存压撤销点，之后 650ms 防抖）。

## 5. 底部 dock：工具栏

所有按钮都 `onMouseDown={e => e.preventDefault()}`，避免点按钮时编辑器丢选区。

| 按钮 | aria-label | 行为 |
| --- | --- | --- |
| ＋ / × | `插入内容` / `收起插入面板` | 开 / 关 2×5 插入面板；打开时显示 ×，关闭时显示 ＋ |
| Aa | `文字样式` | 行内样式浮层：加粗 / 斜体 / 下划线 / 删除线 / 行内代码 / 清除样式（`toggleStyles` / `removeStyles`），按钮有 `aria-checked` |
| B | `加粗` | `editor.toggleStyles({ bold: true })`，按钮 `aria-pressed` 跟随当前选区 |
| list | `无序列表` | 当前块在 `bulletListItem ↔ paragraph` 间切换；激活态高亮 |
| todo | `待办` | 当前块在 `checkListItem ↔ paragraph` 间切换 |
| ⋮ | `更多` | 更多菜单（见下） |
| keyboard | `键盘` | 浮层开着 → 关浮层并聚焦；编辑器已聚焦 → 收起软键盘；否则聚焦 |

**⋮ 更多菜单**（菜单项全部 `role="menuitem"`）：

- 转为：正文 / H1 / H2 / H3 / 无序列表 / 有序列表 / 待办 / 引用 / 高亮块 / 代码块；
- 插入：分割线 / 表格（3×3，`headerRows: 1`）；
- 复制 Markdown（`markdownFromBlocks`，走剪贴板并 Toast 反馈）。

**关闭层级**：菜单 / 智能识别 / 插入面板 → 编辑器；BlockNote 自己的浮层（拖拽菜单 / 表格菜单）优先。
`Escape` 在**捕获阶段**先关自绘浮层（Aa / ⋮ / 目录 / 智能识别 / 插入面板），再关编辑器；
点浮层外的遮罩、或再点一次对应按钮，同样是稳定路径。

### 5.1 粘贴（v3.2 重做）

问题：粘贴多行纯文本只保留第一段。根因是 BlockNote 的原生粘贴按剪贴板 MIME 优先级选类型——
只要 `text/html` 存在（Android 剪贴板常见一个只有 `<meta>` 的空壳），就走 HTML 分支，多行纯文本被吞掉。

现在的策略：在编辑器容器**捕获阶段**监听 `paste`，先判断再决定放行或接管——

| 剪贴板内容 | 行为 |
| --- | --- |
| 带图片文件（`clipboard.files` 里有图片） | 接管：走图片串行队列插入（原生失败会留一个空文件块，且不排队） |
| 多行纯文本 + `text/html` 没有真正的块级标签（`<p>` / `<div>` / `h1-6` / `ul` / `table` / `<pre>` 等） | 接管：`editor.tryParseMarkdownToBlocks(text)` 解析成块，插入当前选区（有选中文字先删掉）；解析不出块则退回原生 |
| 多行纯文本但在代码块 / 表格里 | 放行原生（保留换行原文 / 单元格语义） |
| 真正的富文本 HTML（含块级标签） | 放行原生（加粗 / 链接 / 列表结构都保留） |
| 单行纯文本 / 非图片附件 | 放行原生 |

- 只拦「知道原生会出错」的情形，其它一律不碰——粘贴手感不能比浏览器原生更差。
- 中文输入法组合期（`isComposing`）不接管。

## 6. 插入面板：2 列布局，11 项（v3.3 新增手写画布）

两列逐行填充：

| key | 文案 | 行为 |
| --- | --- | --- |
| image | 图片 | 可多选；`imageFileToDataUrl` 会按「MIME / 扩展名 / 文件头」识别格式，位图多轮压到最长边 1280 / WebP，目标 data URL < 2.2MB；单张输入 ≤ 32MB → 逐张插入 `image` 块；**v3.2：HEIC / HEIF 自动转 JPEG；插入走串行队列（不再「上一批还在处理」直接拒绝）** |
| camera | 拍照 | `<input capture="environment">` → 同上 |
| ink | 手写 | **v3.3 新增**：插入自定义 `ink` 手写画布块（`perfect-freehand` 压感钢笔 / 荧光笔 / 橡皮 / 仅手写笔防误触 / 增高 / 可搜索备注） |
| scan | 智能识别 | 打开小面板（textarea）→ `smartBlocksFromText`，**纯本地**把文本排成标题 / 列表 / 表格，不上传 |
| file | 附件 | 选文件 → 转 data URL 插入内置 `file` 块；**≤ 1.5MB**，超限走 `reportError` |
| table | 表格 | 插入 3×3 表格块（`headerRows: 1`） |
| callout | 高亮块 | 插入 `callout` 块（默认 amber） |
| quote | 引用 | 插入 `quote` 块 |
| divider | 分割线 | 插入 `divider` |
| status | 状态 | 插入 `status` 块（默认文案「进行中」，tone amber） |
| code | 代码块 | 插入 `codeBlock`（language `text`） |

- 插入位置：当前块是**空段落** → 直接替换它；否则插到当前块之后；插入后关闭面板并聚焦编辑器。
- 每个条目高 54px、2 列、图标 20px、文案 13px；面板出现用 `animate-sheet-up`。
- 插入面板是触摸端对 BlockNote 斜杠菜单的替代：**没有 `/` 斜杠菜单**，也没有 BlockNote 文件面板。
- **图片长按菜单（v3.1 / v3.2 更新）**：长按图片（含小图）约 450ms，或桌面右键 / 双击，打开面板：
  `大图查看 / 显示宽度滑条 / 复制 / 剪切 / 分享 / 删除`。显示宽度写进 BlockNote image block 的
  `previewWidth`（**v3.2 起是 120–720 的连续值**，不再是「小图 / 大图」两档）；复制优先写 PNG 到系统剪贴板，
  不支持时退回剪贴板文本；分享优先 `navigator.share` 文件 / 原生 Share 插件，不支持时退回下载。
  长按触发后会抑制随后的 click / contextmenu。
- **v3.2 图片管线的四个稳定化点**：
  1. **HEIC / HEIF → JPEG**：原生 `createImageBitmap` / `<img>` 都解不开且文件是 HEIC 时，
     动态 `import('heic2any')`（1.35MB JS + wasm，只在需要时下载）转 JPEG 再走同一条压缩链路；
     转换组件加载失败 / 转换失败给不同文案，都建议"系统相册导出 JPEG"；
  2. **串行插入队列**：`insertImageFiles` 不再用 busy 拒绝，而是把任务串到 `imageQueueRef` 尾部；
     逐张压缩、逐张插入、逐张 `reportError`，一张失败不阻断其余；busy 跟随队列剩余张数；
     失败原因是可操作的分类文案（`imageFailureMessage`：读取失败 / 解码失败 / HEIC 不支持或转换失败 /
     零尺寸 / Canvas 不可用 / 压缩后仍超限），不吞成一句"插入失败"；
  3. **大图解码降级**：≥4MB 的文件先用 `createImageBitmap({ resizeWidth: 2560 })` 解码，
     避免 Android WebView 直接全尺寸解码 24MP 照片 OOM；不支持时逐级降级到 `<img>`（多次尝试 = 重试）；
     HEIC 转换组件加载失败会清掉缓存的 Promise，下一次插入自动重试；
  4. **显示宽度**：`src/lib/image.ts` 导出 `IMAGE_PREVIEW_WIDTH_MIN(120) / MAX(720) / STEP(20)`、
     `IMAGE_PREVIEW_WIDTH_PRESETS [180,300,480,720]`、`clampImagePreviewWidth`、
     `imageDisplaySizeOf` / `formatImageDisplaySize`（面板与拖角共用同一套等比计算）。

### 6.1 图片宽度：面板与编辑器内拖角（v3.2）

- **面板（ImageActionSheet）**：滑条 120–720（步长 20）+ 四档快捷（小 180 / 中 300 / 大 480 / 全宽 720，
  `IMAGE_PREVIEW_WIDTH_PRESETS`）+ 实时 `宽 × 高`（`aria-live`）。拖动滑条时**只更新面板里的数字**，
  `pointerup` / 键盘 / blur 才落库一次（`updateBlock({ props: { previewWidth } })` + 自动保存），
  避免一个 drag 拆成几十个撤销步骤；面板保持打开方便连续调。
- **编辑器内拖角**：点选图片后右下角出现 26px 拖拽手柄（`data-image-resize-handle`，`role="slider"`，
  `aria-valuemin/max/now`）；拖动时只改 DOM 预览（`applyPreviewWidthToDom`）并显示 `宽 × 高` 气泡，
  松手才写编辑器（一条撤销记录）。手柄位置跟随滚动 / 窗口 resize；图片滚出可视区或打开其它浮层时自动隐藏。
- **读态**：`RichText` 用 `max-width: previewWidth` 渲染（clamp 120–720），日志流 / 白板 / 看板 / 导图叶子
  看到的宽度与编辑器一致；旧文档没有 `previewWidth` 的图片按原样自适应。
- **小图档从 260 降到 180**：旧文档里的 260 继续按原值显示（滑条网格会落到 260），不做破坏性迁移。

**智能识别**的输入约定：Tab / 竖线 / 列数一致的逗号行会排成表格（`detectDelimitedTable`），
否则按 Markdown 解析（`blocksFromMarkdown` + `mergeParagraphs`）。它**不是 OCR**：只做文本排版。

## 7. 三个自定义块 + 附件（v3.3 新增手写块 `ink`）

```ts
// src/components/editor/schema.ts
export const schema = BlockNoteSchema.create({
  blockSpecs: { ...defaultBlockSpecs, callout: CalloutBlock(), status: StatusBlock(), ink: InkBlock() },
});
```

| 块 | props | content | 编辑态 | 读态 |
| --- | --- | --- | --- | --- |
| `callout` | `{ tone: 'amber'\|'jade'\|'accent'\|'rose' }` | inline | 左侧图标按钮循环 tone；浅底 + 左 3px 色条 | 同款底色 / 色条（见 [DESIGN.md](DESIGN.md) §8） |
| `status` | `{ tone: 'amber'\|'jade'\|'accent'\|'rose'\|'neutral' }` | inline | 圆点按钮循环 tone；胶囊 | 圆点 + 文字胶囊 |
| `ink`（v3.3） | `{ strokes: string, width: number, height: number, caption: string }` | none | 内嵌压感矢量画布（`InkCanvas`，钢笔 / 荧光笔 / 橡皮 / 仅笔防误触 / 可增高 / 检索备注）；触控笔落下自动进入书写态 | 轻量 SVG 矢量预览（`InkPreview`），零 Canvas 内存占用 |
| `file` | `{ url, name, caption? }`（内置） | 无 | 卡片式附件行 | 可点击的附件卡片 |

- tone 循环顺序：`amber → jade → accent → rose →（neutral，仅 status）→ amber`。
- 颜色全部由 `editor.css` 的 `data-tone` 映射到设计 token，块本身不写死色值；
  读态 `RichText.tsx` 用同一套 tone 映射，未知值兜底（callout → amber、status → neutral）。
- 自定义块内容是 `inline`，不嵌套子块；空内容占位用 `data-placeholder`（CSS 注入）。
- 附件用 BlockNote 内置 `file` 块，但**上传 UI 关闭**：只能从插入面板选文件（≤1.5MB data URL），
  不能从 BlockNote 的文件面板选。

## 8. 自动保存与关闭

| 时机 | 行为 |
| --- | --- |
| 内容变化 | 防抖 **650ms** 后 `commitSave` |
| 点返回 | 立即 `commitSave` 再关编辑器 |
| ⌘/Ctrl+S | 立即 `commitSave`，Toast「已保存到本地」；正文为空则报错 |
| 切后台 / 页面隐藏 | `visibilitychange` 为 hidden 且 dirty → 立即保存 |
| 卸载（切卡 / 路由变化） | 若 dirty → 立即保存 |
| 关闭时正文为空 | 丢弃改动、保留原内容，Toast「正文为空，改动未保存」 |
| 关闭时正文为空 · 底部「放大」新建的草稿 | 连这张空卡一起撤掉（`ui.composerCardId`），时间流不留空记录 |

- `commitSave` 有三种结果：`saved` / `empty` / `unchanged`。没改过或 JSON 与上次保存一致时不写库
  （避免"打开又关掉"顶掉 `updatedAt`、把 AI 卡误标成人工改过）。
- 一次保存 = `actions.updateCardDoc(cardId, blocks)`：领域层 `normalizeRichDoc` + `docHasContent`
  判空 + 从 doc 重算 `text` / `md`。**空文档拒绝保存**——删空是删除，不是编辑。
- **保存不碰归属 / 挂载 / 绑定**：`updateCardDoc` 只改 `cards` 里这张卡的 `payload` 与 `updatedAt`。
  AI 卡人工编辑只置 `aiMeta.editedByHuman`（血统不洗白）；绑定了这张卡的交互卡回写时读的仍是同一份表格块。
- 第一次自动保存会带一次整库撤销快照（store），之后同一轮编辑的自动保存不刷历史栈；
  编辑器内部撤销栈（BlockNote）独立可用。
- **v3.2 图片宽度 / 粘贴 / 队列都走同一条保存管线**：`commitImageWidth` 内部
  `editor.updateBlock(...)` → `dirty` → `scheduleSave()`（650ms 防抖）→ `updateCardDoc`；
  粘贴插入 / 图片插入同样只改 BlockNote 文档，不另开写库路径。
- 保存状态来自 `store.ui.saving` + 本地 `dirty`，见 §4。

## 9. 读态渲染与表格就地编辑

编辑态之外，卡片正文由 `components/editor/RichText.tsx` 直接渲染块结构（**不挂编辑器**）：

- 一张卡不会实例化一个 ProseMirror；日志流里几十张卡也不卡。
- 支持全部块：标题 / 列表 / 待办 / 引用 / 代码 / 表格 / 图片 / 分割线 / callout / status / file；
  链接与图片地址走白名单（`safeLinkHref` / `safeImageSrc`），不渲染原始 HTML。
- 长文默认折叠（> 300 字或 > 10 块，`CardView` 加渐变 +「展开全文」）；
  底部显示字数 / 块数 / 标题数。

**表格就地编辑**（note 卡在日志流 / 白板 / 看板 / 导图叶子里直接改）：

```ts
export interface RichTextEditable {
  onUpdateTableCell?: (blockId: string, row: number, col: number, value: string) => void;
  onAddTableRow?: (blockId: string) => void;
}
```

- 传了 `editable` 且块有 `id` 时，单元格渲染成受控 `<input>`
  （`aria-label="表格第 R 行第 C 列"`），表头下显示「＋ 加一行」；
- 回调接 `actions.updateTableCell(cardId, blockId, r, c, v)` / `actions.addTableRow(cardId, blockId)`，
  与编辑器保存共用同一条"重算投影"路径；
- 表格内点击 / 输入 `stopPropagation`，不会触发外层卡片的"点卡片打开编辑器"；
- 没有 `editable`（如只读场景）或块没有 `id` 时保持只读渲染。块 id 缺失的旧表格，
  在编辑器里打开并保存一次后会补上。
- **跨库 / 多视图读到的是同一份表格块**：在白板、看板或导图内联叶子里改单元格，
  日志流和所有引用处同步变化（v4 起「内容只存一份」，v5 不变）。

## 10. 已知边界（诚实记录）

- **没有斜杠菜单 / 格式条 / 链接浮层**：插入走底部面板，行内样式走 Aa 菜单；给选中文字加链接没有入口，
  链接只能来自已有 doc 或 Markdown 导入数据。
- **编辑器不提供归属操作**：主库归属在卡片头的主库胶囊（`LibraryPopover`）/ 批量归库 `MoveLibrarySheet` 与视图挂载里改；
  编辑器里不显示"这张卡属于哪"的常驻信息，也不允许改视图落点。
- **Esc 的层级**：自绘浮层（Aa / ⋮ / 目录 / 智能识别 / 插入面板）在捕获阶段先关；BlockNote 原生的
  拖拽 / 表格浮层归内核处理，点遮罩或再点按钮同样可关。
- **附件 ≤ 1.5MB data URL、图片目标 < 2.2MB data URL**：媒体直接写进整库快照，图多会放大每次保存的写盘体积；
  v0.3 计划换 `assets` 存储，doc 里只留 `assetId`。
- **Markdown 投影有损**：callout 序列化为 `> 文本`、status 为 `● 文本`、file 为 `[name](url)`；
  用 Markdown 重新导入不会还原成 callout / status 块（会变成引用 / 段落）。
- **没有协同 / 评论 / 版本历史**（本地优先，本轮不做）；多标签页同时编辑会互相覆盖（v0.2 计划加提示）。
- 编辑器 chunk 首次打开需要下载；弱网显示加载态，失败有重试 / 返回（ErrorBoundary）。
  具体体积以当次 `pnpm build` 输出为准。
- 浏览器需支持 IndexedDB、Canvas、`inert`、`visualViewport`（现代 Chrome / Edge / Safari）。
- **v3.2 的边界（诚实记录）**：
  - **HEIC 转换不是零成本**：首次遇到原生解不开的 HEIC 才下载 `heic2any`（1.35MB chunk）；
    离线首次会失败并提示"先在系统相册导出 JPEG"；实况照片 / 特殊 HEVC 配置可能转不出来。
  - **粘贴判定是启发式**：以「`text/html` 是否含块级标签」区分富文本与空壳；极端剪贴板
    （有块级标签但内容其实为空）仍会走原生路径，可能丢内容——这时用户会看到空白，可重新粘贴为纯文本。
  - **图片显示宽度是显示属性**：只写 BlockNote image block 的 `previewWidth`，**不进 Markdown 导出**；
    上限 720 / 下限 120，窄图（≤300）另有 360px 高度上限（避免小图特别高）。
  - **拖角手柄只有指针操作**：`role="slider"` 标了取值范围，但没做键盘增减（面板滑条可用键盘）；
    触屏 / 鼠标之外不保证可用。
  - **串行队列没有取消 / 逐张进度条**：只显示 busy 状态；关闭编辑器会随宿主卸载，未完成的任务
    不会写进新的编辑器实例（图片要么已插入，要么没插入，不会写一半）。

## 11. 验证与扩展

- `scripts/verify.mjs` 覆盖编辑器的真实交互：header / 排版字号（H1 24、H2 19、H3 16.5、正文 16.5）、
  插入面板 10 项与两列布局、状态 / 高亮块 tone 循环、表格 / 引用 / 代码 / 分割线插入、智能识别、
  撤销重做、Aa 浮层、列表 / 待办 / 加粗切换、目录、附件（含 1.5MB 拒绝）、图片压缩、
  650ms 自动保存 + 刷新持久化、读态表格改值 / 加行；v4 还覆盖"视图 / 跨库里的卡片打开编辑器并保存"。
  **v3.2 追加探针**：多行纯文本粘贴按块插入、图片插入（含队列 / 逐张失败）、图片宽度面板与
  编辑器内拖角、peek 顶部空隙（40px 画布预览）、header「分享 / 导出」打开 ShareSheet。
- 领域层单测：`tests/richdoc.test.ts`（Markdown 解析 / 序列化 / 表格块工具 / 统计 / 规范化）、
  `tests/ops.test.ts`（造卡 / 保存 / 空文档拒绝 / 表格操作 / 绑定回写）、
  `tests/migrate.test.ts`（v3 → v4 结构迁移 + 旧卡形态 + v4 脏数据）、
  **`tests/image.test.ts`（v3.2 扩到 31 例：格式识别 / 压缩计划 / HEIC 失败文案 / 显示宽度 120–720 /
  四档预设 / clamp / 等比宽高）**。全仓当前 **11 文件 232 用例全绿**；条数以当次输出为准。

**加一种块**：

1. 先看 BlockNote 默认 schema 是否已有；没有就用 `createReactBlockSpec` 注册，并塞进 `editor/schema.ts`；
2. `domain/richdoc.ts` 补三件事：纯文本投影、Markdown 序列化、`docHasContent`（读态渲染另补）；
3. `RichText.tsx` 补读态分支（读态不挂编辑器）；
4. 插入面板 / 更多菜单各加一项；在本文件记录数据形态。

**换编辑器**：实现 `doc ↔ 编辑器 JSON` 的适配层即可，`NotePayload` 与读态渲染器不用动。

## 12. 验证基线（v3.2）

- `pnpm check` / `pnpm build`：以当次输出为准；`pnpm test` **11 文件 232 用例全绿**（v3.2 新增
  `tests/v32-features.test.ts`；`tests/image.test.ts` 31 例）。
- `node scripts/verify.mjs http://localhost:4173`：v3.2 源码冻结版 **212 PASS / 0 FAIL / 0 SKIP**、
  **31 张截图**、运行期 JS 错误 0、耗时约 124.5s；截图见 `docs/screenshots/`。
- 编辑器内核与 v1.2 相同；v3.2 的验收点：多行粘贴不丢段、HEIC 转换（或可操作失败文案）、
  图片显示宽度 120–720 面板与拖角、peek 顶部空隙、header 分享入口、元信息行创建 + 修改时间。
