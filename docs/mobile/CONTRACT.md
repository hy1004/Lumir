# 开发契约（CONTRACT）· v10 三栏导航 + 库内文件夹 / schema v5

> 给并行开发者 / 子代理的唯一接口事实源。动手前先读本文件 + `src/app/store.tsx` 的 `AppActions`。
> 数据模型细节见 [MODEL.md](MODEL.md)，编辑器细节见 [EDITOR.md](EDITOR.md)，
> **导航 / 选库 / 库内文件夹 / 我的页 / 设置页**见 [NAVIGATION-V10.md](NAVIGATION-V10.md)。
> 本文件描述的签名以 `src/domain/types.ts` / `src/domain/ops.ts` / `src/domain/selectors.ts` /
> `src/app/store.tsx` 为准；**不要改**不属于你的文件，需要改先说。
>
> 当前版本为 **Lumir Mobile v1.0.0**（schema 仍为 v5，向下兼容旧版数据）：三栏移动外壳不变，全面同步 Lumir 桌面版核心功能与轻量行内 `#标签` 体系。
> 库内新增真正的文件夹（`Library.folders` / `Card.folderId`），卡片默认（`activeFolderId`）持久化；
> 卡片操作栏改左滑；看板长按抬升才拖 + 同列排序 + 多选一起拖；我的页只做复盘，热力图跳卡片页。
> 导航 / 文件夹状态：`UiState.activeTab / isVaultSheetOpen / isViewCanvasOpen / folderSheet`、
> prefs `activeTab / activeLibraryId（currentVaultId）/ activeFolderId（currentFolderId）/
> activeViewId（currentViewId）/ captureTarget`。
> 旧的 `mobileSidebarOpen` / `sidebarDocked` / `librarySwitcherOpen` / `navMode` 写入已删除。
> schema v5 的 v4 旧字段（`ViewEdge` / `view.edges` / `view.columns` / `card.clusterTag` /
> `ops.addViewEdge` 兼容包装等）仍按「只读兼容 / 旧出口」处理，新代码不要继续写入。

## 0. 一句话

手机优先的**本地优先**知识工作台：**主库唯一归属**的卡片 + **导图 / 白板 / 看板三视图投影** +
跨库软引用 + Notion 式文档编辑器 + 活体交互卡 + AI 工匠；v9 起界面是**三栏导航**
（卡片 / 视图 / 我的）+ **零噪音卡片** + **伴随式卡片仓** + **Side-Peek 编辑器**。

- 四个动作：**记**（底部随手写 / 长按召唤 AI）· **理**（归库 + 三视图 + 白板分区）· **写**（全屏文档编辑器 / Side-Peek）· **找**（⌘K）。
- 三个原语：**主库** · **卡片** · **视图**（导图 / 白板 / 看板）。
- 数据形态：`libraries / views(config) / viewItems(node|card|section) / cards / bindings / prefs`（schema v5，IndexedDB v2）。
- v3.2 增补的四个"横切面"：**字体模式**（`prefs.fontMode` → `<html data-font>`）、
  **行内标签**（正文派生，不落库）、**分享面板**（`ui.share` + `lib/share`）、
  **看板待办列 / 导图叶片比例**（`view.config.columnMeta` / `mindmapCardScale`）。

## 1. 技术栈与命令

- React 19 + TypeScript 5.9 + Vite 7 + Tailwind CSS v4（token 在 `src/styles/app.css` 的 `@theme`，没有 tailwind.config）
- 富文本编辑器：BlockNote 0.57 + Mantine 9，**只进编辑器 chunk**（`React.lazy` 懒加载）
- 路径别名 `@/` → `src/`
- 数据层：IndexedDB 整库快照（物理库 v2，schema v5），首启装种子；无后端
- **依赖规则**：原则上不新增 npm 依赖；v3.2 只放行三个，且都带明确理由——
  `heic2any`（HEIC/HEIF → JPEG，`src/lib/image.ts` 动态 import，1.35MB chunk 只在需要时加载）、
  `@capacitor/share` + `@capacitor/filesystem`（原生壳文件导出 / 系统分享；Web 端动态 import、
  不增首屏体积）。除此之外的新依赖仍需先和 Lead 确认。
- 图标只用 `@/components/Icon`（`IconName` 由 `ICONS` 表收窄；v8 常用：
  `board` / `kanban` / `mindmap` / `cards` / `inbox` / `pinView` / `arrowUpRight` / `folderMove` /
  `link` / `expand` / `detach` / `phone` / `tablet` / `grip` 等；**v3.2 新增**
  `share` / `upload` / `file` / `print` / `tag`）。需要新图标先加到 `Icon.tsx`。
- UI 版本展示：桌面预览工具条写「Lumir」；产品 / 文档 / 关于页口径统一是 **Lumir v1.0.0**。
  `package.json` 为 `3.2.0`，`android/app/build.gradle` 为 `versionName "3.2.0"` / `versionCode 9`，
  设置页「关于」也显示 `v3.2.0`（本轮三处已对齐）。

```bash
pnpm dev        # http://127.0.0.1:1430
pnpm check      # tsc --noEmit（全仓；别人未完成的文件也可能报错——只修自己范围内的）
pnpm test       # vitest（Node 环境；tests/ 已迁移 schema v5，**11 文件 232 用例全绿**）
pnpm build      # 类型检查 + 生产构建
pnpm preview    # http://127.0.0.1:4173（配合 pnpm verify 截图）
pnpm verify     # 浏览器冒烟 + 截图（v3.2 源码冻结版：212 PASS / 0 FAIL / 0 SKIP、31 张截图、JS 错误 0）
```

## 2. 目录与文件归属（v3.2 当前模块）

| 目录 / 文件 | 内容 |
| --- | --- |
| `src/domain/types.ts` | schema v5 类型、常量、判别守卫：`ViewSectionItem` / `BoardEdge` / `ViewConfig` / `SECTION_COLORS` / `sectionRect` / `viewEdges` / `viewColumns` / `cardLabel`（唯一事实源）；**v3.2**：`KanbanColumnMeta` / `columnMeta` / `doneAt` / `mindmapCardScale` / `fontMode` / `tagFilter` + `isTodoColumn` / `kanbanColumnMetaOf` / `mindmapCardScaleOf` / `KANBAN_TODO_KIND` / `MINDMAP_CARD_SCALE_*` |
| `src/domain/ops.ts` | 所有写操作（纯函数 `db → db'`）：卡片 / 主库 / 视图 / config（连线 / 列 / 视口）/ Section / 视图互通 / 视图项 / 绑定；**v3.2**：待办列 / 重命名列 / 导图叶片移动 / 叶片比例 / `moveKanbanCard` 清 `doneAt` |
| `src/domain/selectors.ts` | 所有读派生：主库、视图、视图项、白板分区成组、卡片位置、时间流、热力图、搜索、统计；**v3.2**：`extractHashtags` / `selectCardTags` / `selectTagCounts` / `cardMatchesTag`，`selectKanbanColumns` 返回 `todo` / `doneCount` |
| `src/domain/migrate.ts` | 装载迁移：v1–v3 → v5、v4 → v5（clusterTag → Section、edges / columns → config）、宽松修复、未来时间修复；**v3.2**：`columnMeta` / `doneAt` / `mindmapCardScale` 保留 + 清洗，`fontMode` / `tagFilter` 两条链路都保留 |
| `src/domain/invariants.ts` | 不变量校验（测试 / 装载时跑；v5 条款见 MODEL.md §7；**v3.2 新增待办列 / 叶片比例 / `doneAt` 三组条款**） |
| `src/domain/order.ts` | 分数索引（8 位 base62） |
| `src/domain/layout.ts` | 导图自动布局（tidy tree 轻量版；v8 支持内联卡片叶子 `cardCounts` / `leafSlots`；**v3.2 新增 `cardScale`，只缩放叶子区域**） |
| `src/domain/richdoc.ts` | 文档契约 / Markdown 解析与序列化 / 表格块工具 / 智能识别 / 统计 |
| `src/data/` | `repository.ts`（接口 + 物理库常量）、`idb.ts`（v2 实现）、`memory.ts`（降级）、`seed.ts`（v3.2 教程种子：🎓 新手教程 / 🧪 进阶演示 / 未归类 + 6 视图 + 互动教程卡） |
| `src/app/store.tsx` | 状态层：一份 db 快照 + UI 状态 + 撤销栈 + 防抖落盘 + 全部 actions；`patchUi` 同步镜像到 `latestRef`；**v3.2 导出 `ShareScope`** |
| `src/app/App.tsx` | 应用外壳：设备预览框 / 双核导航 Header（日志流分段 / 知识库列表 / 视图返回）/ 视图菜单（v3.2 加「分享 / 导出」）/ 多选工具栏 / 底部导航 / 浮层装配（v3.2 挂 `ShareSheet`）/ 快捷键 / 安卓返回键 / `data-font` 落 `<html>`；`main` 内挂 `CardShelf` 与 peek 宿主 |
| `src/app/events.ts` | 应用级自定义事件名（目前只有 `STREAM_SCROLL_TOP_EVENT`）；单独成文件避免 App 与页面组件循环 import |
| `src/app/StreamView.tsx` | 日志流（全部记录 / 待归库分段；日期筛选分组；也复用为「某个主库的全部卡片」流）；**v3.2 标签筛选胶囊 + 标签空态** |
| `src/components/views/` | `ViewWorkspace`（分发 + 视图入场动效）+ `LibrariesRoot`（v3 知识库根页：所有主库）+ `LibraryHome`（v2.3/v3 视图文件列表落地页）+ `BoardView`（相机画布 + Section + v8.1 框选 / 对齐参考线 / resize / 双击加卡 + Handle 连线 + 双指手势）/ `MindMapView`（相机画布 + 内联叶子 + 双指手势；**v3.2 叶片拖动 + 卡片比例滑条**）/ `KanbanView`（列 + 拖动换列 + 入场 stagger + v3 手机阶段跳转条；**v3.2 待办列 + 触摸拖动重做**）+ `usePinchZoom`（白板 / 导图共用双指手势层）+ `ViewIcon` |
| `src/components/cards/` | `CardView`（v8.1 极简卡面 + `•••` 菜单；四变体唯一入口；**v3.2 最后编辑时间 / 行内标签 / todo props**）+ `CardLeaf`（导图叶子 / 卡片仓条目，极简）+ `CardShelf`（伴随式卡片仓，挂在 `main` 内）+ `LibraryPopover`（主库切换弹层）+ `widgets/`（交互部件） |
| `src/components/sheets/` | `MoveLibrarySheet`（单卡 + 批量）/ `MountViewSheet` / `BulkMountSheet` / `NewLibrarySheet` / `NewViewSheet` / `RenameNodeSheet`（v4 的 `ViewPickerSheet` 已在 v8 中删除） |
| `src/components/` | `Sidebar` / `SettingsSheet`（v3.2 字体分段 + 导入导出入口）/ `SearchPalette` / `CaptureBar` / `MemoHeatmap` / `AiSheet` / `DetachedWidget` / `Sheet`（v3.2 `onExpand` 上拉）/ `ui` / `Icon`（v3.2 新增 5 个）/ `Toast` / **`ShareSheet`（v3.2 新建）** |
| `src/lib/` | **`image.ts`（v3.2：HEIC 懒转换 / 显示宽度 / 插入队列，纯函数可单测）、`share.ts`（v3.2 新建：文本投影 / 分享卡 / 打印 / 文件出口 / `shareCapabilities()` 能力表）**、`clipboard.ts` / `date.ts` 等浏览器封装 |
| `src/components/editor/` | `RichText`（读态；v3.2 尊重 `previewWidth`）+ `DocEditorHost`（懒加载入口；`mode="full" \| "peek"` 两个实例，peek 挂在 `main` 内；v3.2 peek 顶部 40px / 抓手 12px）+ `DocEditorSheet`（BlockNote 编辑器，`peek` prop；标题行 = 首个 H1 + 元信息行；v3.2 多行粘贴 / 图片串行队列 / 图片宽度手柄 / header 分享）+ `ImageActionSheet` / `schema` / `blocks` / `InsertPanel` / `editor.css` |
| `src/ai/` | AI 工匠：本地规则引擎 + 可选 DeepSeek + 输出校验 |
| `src/styles/` | 设计 token 与全局样式；v2.1 入场动效（view / list-item / sheet / mask / highlight 等）在这里的 `@keyframes` + `@utility`；**v3.2 字体双栈 + `drawer-panel` utility** |
| `tests/` | vitest：order / ops / selectors / layout / invariants / migrate / seed / richdoc / ai / **v32-features（v3.2 新契约）** / image；**11 文件 232 用例全绿** |
| `scripts/verify.mjs` · `docs/screenshots/v10/` | v10 浏览器验收：**59/59 PASS、9 张截图、运行期 JS 错误 0、退出码 0**（只列库的选库抽屉 / 库内文件夹 CRUD / 卡片左滑 / 看板长按拖动 + 同列排序 + 多选拖动 / 我的跳卡片页 / 设置）；历史 v3.2 脚本为 `scripts/verify-v32.mjs`（`pnpm verify:v32`） |
| `docs/**` · `README.md` | 文档（docs-dev） |

v3.2 并行开发的分工记录（已完成、不再按此并行）：

lead（types / ops / selectors / store / Icon / 测试 / 文档集成）；
agent-memo（字体 / 侧栏 / 随手记 / 卡片时间与标签 / SettingsSheet 字体）；agent-editor（图片与编辑器）；
agent-share（ShareSheet / lib/share / SettingsSheet 导入导出）；agent-mindmap（导图叶片拖动与比例）；
agent-kanban（看板待办列与触摸拖动）；agent-seed（教程种子）；agent-qa（verify.mjs + 截图）；
docs（本文件 + DESIGN / EDITOR / MODEL / README）。具体任务以 task board 为准。

## 3. 状态层（唯一入口 `useApp()`）

```ts
import { useApp } from '@/app/store';
const { state, actions, view } = useApp();
```

### 3.1 `state.db`（持久化快照，schema v5）

```ts
state.db.schemaVersion: 5
state.db.libraries: Library[]        // { id, title, icon, isSystem?, sortOrder, createdAt }
state.db.views: WorkspaceView[]      // { id, libraryId, title, viewType, sortOrder, config?, ... }
state.db.viewItems: ViewItem[]       // ViewNodeItem | ViewCardItem | ViewSectionItem（section 仅白板）
state.db.cards: Card[]               // note / interactive；每张卡一个 libraryId
state.db.bindings: CardBinding[]     // 交互卡 → 文档里的表格块
state.db.prefs: Prefs                // navMode / activeLibraryId / activeViewId / libraryHome / selectedNodeId /
                                     // streamFilter / selectedDateFilter / sidebarDocked / previewWidth / ai
                                     // v3.2：fontMode / tagFilter
```

- **不可变快照**：不要直接改 `state.db`；一切写入走 `actions` → `domain/ops` → `commit`。
- 旧字段（`view.edges` / `view.columns` / `card.clusterTag`）只读兼容，装载迁移后不再存在；
  新代码读连线用 `viewEdges(view)`、读列用 `viewColumns(view)`；
  待办列用 `isTodoColumn(view, columnKey)`、叶片比例用 `mindmapCardScaleOf(view)`（v3.2）。

**v3.2 类型增量**（全部可选字段，schema 仍 v5；完整定义见 `docs/MODEL.md` §2.3 / §2.7 / §2.9）：

```ts
interface KanbanColumnMeta { kind?: 'todo' }                       // 看板列元信息
interface ViewConfig {
  columnMeta?: Record<string, KanbanColumnMeta>;                   // 仅看板
  mindmapCardScale?: number;                                       // 仅导图，0.7–1.4
}
interface ViewCardItem { doneAt?: number }                         // 仅待办列，完成时刻（ms）
interface Prefs {
  fontMode?: 'system' | 'crystal';                                 // 缺省 'system'
  tagFilter?: string | null;                                       // 缺省 null
}
export const KANBAN_TODO_KIND = 'todo';
export const MINDMAP_CARD_SCALE_MIN = 0.7;
export const MINDMAP_CARD_SCALE_MAX = 1.4;
export const MINDMAP_CARD_SCALE_DEFAULT = 1;
export function kanbanColumnMetaOf(view, columnKey): KanbanColumnMeta;
export function isTodoColumn(view, columnKey): boolean;
export function mindmapCardScaleOf(view): number;                  // 读取时已 clamp
```

### 3.2 `state.ui`（易失 UI）

```ts
hydrated: boolean; saving: 'idle' | 'saving' | 'saved' | 'error'; saveError: string | null;
fallbackReason: string | null;          // IndexedDB 不可用、回退内存的原因
mobileSidebarOpen; sidebarDocked;
selectedCardIds: string[]; captureText: string;
captureSheetOpen;                        // 底部随手记书写面（+ 随手记 / AI）
librarySwitcherOpen;                     // v3：旧「主库快切」状态，UI 已删除（仅兼容保留）
movingCardId: string | null;             // 归库弹层（单卡）
libraryPopover: { cardId; x; y } | null; // v8 轻量主库 Popover（坐标 = 胶囊 client 坐标）
movingBulk: boolean;                     // 批量归入主库
mountingCardId: string | null;           // 单卡挂载弹层
mountSheetOpen: boolean;                 // 多选工具栏「挂载到视图」弹层
cardShelf: CardShelfContext | null;      // v8 伴随式卡片仓
newLibraryOpen; newLibraryMoveSelected; newViewOpen; renamingItemId;
aiSheetOpen; aiRunning; settingsOpen; searchOpen;
editorCardId: string | null;             // 正在编辑的文档卡
editorMode: 'full' | 'peek';             // v8：全屏 / Side-Peek 伴随编辑器
composerCardId: string | null;           // 底部放大新建的草稿卡（关闭时空文档自动撤掉）
detachedCardId; detachedMinimized;
edgeLabelEdit: { viewId; edgeId } | null; // 正在编辑关系词的白板连线
activeBoardItemId: string | null;        // 白板当前选中的卡片项（四边锚点 / 拉线起点）
previewWidth: 'sm' | 'md' | 'tablet';
/** v3.2 分享 / 导入导出面板的目标；null = 关闭。`ShareScope` 从 store 导出 */
share: ShareScope | null;
toast: { id; message; undoable; tone } | null;
```

> `selectedCardIds` 是**多选的唯一事实源**：日志流长按 / `•••`「多选整理」、白板 Shift+拖动框选 /
> 「框选」toggle 都写它；框选结束由 `setSelectedCards(cardIds)` 一次提交（0 张 → `clearSelection`）。
> v3.2 新增的唯一 UiState 字段是 `share`（分享面板的 scope），其余语义不变。

辅助上下文类型：

```ts
interface CardShelfContext {
  viewId: string;
  sectionId?: string | null;             // 白板：当前激活分区
  parentItemId?: string | null;          // 导图：当前激活分支
  columnKey?: string;                    // 看板：当前激活列
  tab?: 'unmounted' | 'inbox' | 'cross'; // 打开时默认过滤态
}

/** v3.2 分享面板的目标（从 `@/app/store` 导出） */
interface ShareScope {
  cardId?: string;      // 单张卡片
  viewId?: string;      // 整个视图
  libraryId?: string;   // 单个主库
  // 都为 undefined = 数据面板（导入 / 导出 / 备份）
}
```

### 3.3 `view`（ViewModel，派生结果，别再自己算）

> ⚠️ **v9 / v10 覆盖**：下面的双核导航字段（`navMode / libraryRoot / libraryHome / streamFilter /
> streamLibraryId / streamScope`）已删除；当前字段为 `activeTab / currentVaultId / currentVault /
> currentVaultViews / currentFolderId / currentFolder（库内文件夹）/ currentViewId / currentView（视图画布）/
> selectedNodeId / selectedNode / inboxCount / selectedCards / selectedDayCount`。
> 以 [NAVIGATION-V10.md](NAVIGATION-V10.md) §2 与 `src/app/store.tsx` 为准；
> 以下代码块是 v3.2 历史签名，保留供对照。

```ts
libraries: Library[]; userLibraries: Library[]; uncategorized: Library;
activeLibraryId: string; activeLibrary: Library;
activeLibraryViews: WorkspaceView[];
activeViewId: string | null; activeView: WorkspaceView | null;
navMode: 'all_stream' | 'libraries' | 'library';   // v3：多出「知识库根页（所有主库）」这一层
/** 知识库根页：navMode === 'libraries'（v3）；此时 activeLibrary/activeView 只用于偏好回填，不渲染 */
libraryRoot: boolean;
/** 空间库落地页（视图文件列表）；true 时 activeView 存在也不渲染 */
libraryHome: boolean;
streamFilter: 'all' | 'inbox';           // v5：日志流分段
/** v3.2 标签筛选不在 view 里：StreamView 直接读 prefs.tagFilter，叠加到
    `selectPinnedStreamCards` / `selectGroupedStream` 的结果上（与选库 / 日期叠加） */
selectedNodeId: string | null; selectedNode: ViewNodeItem | null;
inboxCount: number; todayCount: number;
selectedCards: Card[]; selectedDayCount: number;
```

导航解析规则（`prefsWithValidNav`）：`activeLibraryId` 不存在 → 第一个用户主库；
`activeViewId` 必须属于当前主库，否则回落 `null`（「全部卡片」流）；
导图视图的 `selectedNodeId` 不合法 → 取根节点。
v3 三层：`navMode === 'libraries'` → **LibrariesRoot**（所有主库列表）；
`navMode === 'library' && prefs.libraryHome === true` → **LibraryHome**（视图文件列表）；
否则按 `activeViewId` 渲染视图（有值）或「全部卡片」流（null）。
`openLibraries()` = 回知识库根页（v3 新增）；`openLibrary(libraryId)`（不传 viewId）= 进列表页；
`openLibrary(libraryId, null)` = 看全部卡片流；`openLibrary(libraryId, viewId)` / `openView(viewId)` = 直接进视图。
捕获 / AI 生成卡的落库目标（`captureTargetLibraryId`）：`navMode === 'library'` 且不是未归类 → 当前库；
否则（日志流 / 知识库根页）→ 「未归类」。
导航切换会清理临时状态：`openAllStream` / `openLibraries` 清多选 / `activeBoardItemId` / `edgeLabelEdit`；
`openLibrary` / `openLibraryHome` / `openLibraryCards` / `openView` 清多选与卡片仓；`BoardView` 在
`activeView.id` 变化时兜底清 `activeBoardItemId` / `edgeLabelEdit`（避免把上一个白板的选中态 / 关系词浮层带过来）。

### 3.4 `actions`（全部写操作）

```ts
// 捕获
setCaptureText(text); sendCapture(); openComposer();

// 卡片编辑
updateCardDoc(cardId, blocks); openEditor(cardId, mode?: 'full' | 'peek'); closeEditor();
copyCardMarkdown(cardId);
updateTableCell(cardId, blockId, r, c, v); addTableRow(cardId, blockId, row?);
updateWidgetState(cardId, state); deleteCard(cardId); writeWidgetRow(cardId, row);
toggleSelectCard(cardId); startSelection(cardId); setSelectedCards(cardIds); // 框选一次提交选择集
clearSelection();
moveSelectedToLibrary(libraryId); mountSelectedToView(viewId); deleteSelected();

// 主库归属 / 跨库
moveCardToLibrary(cardId, libraryId);
openMoveLibrary(cardId); openLibraryPopover(cardId, x, y); closeLibraryPopover();
openBulkMoveLibrary(); closeMoveLibrary();
openMountView(cardId); closeMountView();
openBulkMountSheet(); closeBulkMountSheet();
mountCardToView(viewId, cardId, options?: { parentItemId?: string | null; columnKey?: string });
unmountViewItem(itemId);

// 导航
openAllStream();
openLibraries();                                   // v3：回知识库根页（所有主库）
openLibrary(libraryId, viewId?: string | null);   // 不传 = 视图文件列表；null = 全部卡片流；id = 视图
openLibraryHome();                                // 回当前主库的视图文件列表
openLibraryCards(libraryId);                      // 看某主库的全部卡片流
openView(viewId);
selectViewNode(itemId | null);
setStreamFilter(filter); setCaptureSheetOpen(open);
setLibrarySwitcherOpen(open);                     // v3：旧主库快切弹层已从 UI 移除，action 保留供兼容 / 内部清理

// 白板 Section / 连线 / 视口（v8）
addBoardSection(viewId, title, x?, y?): string | null;
renameBoardSection(sectionId, title); setBoardSectionColor(sectionId, color);
moveBoardSection(sectionId, x, y); resizeBoardSection(sectionId, width, height); // resize 落库一次
deleteBoardSection(sectionId);
moveBoardItemToSection(itemId, sectionId | null, x?, y?);
addBoardEdge(viewId, fromItemId, toItemId, anchors?: { fromAnchor?: BoardAnchor; toAnchor?: BoardAnchor });
openEdgeLabelEdit(viewId, edgeId); closeEdgeLabelEdit();
updateEdgeLabel(viewId, edgeId, label); removeBoardEdge(viewId, edgeId);
setActiveBoardItem(itemId | null);
saveViewport(viewId, { x, y, zoom });

// 伴随式卡片仓（v8）
openCardShelf(context: CardShelfContext); closeCardShelf();
insertCardFromShelf(cardId);                       // 轻点 + → 飞入当前视口中心 / 激活分区
dropCardFromShelf(cardId, target: { sectionId?; parentItemId?; x?; y?; columnKey? });

// 主库管理
openNewLibrarySheet(moveSelected?); closeNewLibrarySheet();
createLibrary(title, moveSelected): string | null;  // 返回新库 id，便于"新建并归入"
renameLibrary(libraryId, title); deleteLibrary(libraryId);

// 视图管理
openNewViewSheet(); closeNewViewSheet();
createView(title, viewType); renameView(viewId, title); deleteView(viewId);
createMindmapFromBoard(boardViewId);               // v8：白板分区 → 导图骨架（新建视图）
flattenMindmapToBoard(mindmapViewId);              // v8：导图一级分支 → 白板分区（新建视图）
addViewColumn(viewId, title); removeViewColumn(viewId, columnKey);
moveBoardItem(itemId, x, y); moveKanbanCard(itemId, columnKey);

// 导图分支
addViewNode(parentItemId); addSiblingViewNode(itemId); renameViewNode(itemId, title);
deleteViewNode(itemId); toggleViewNodeCollapse(itemId);
openRenameItem(itemId); closeRenameItem();

// 面板 / 设置 / 搜索 / AI / 数据
openMobileSidebar(); closeMobileSidebar(); toggleSidebarDock();
setSelectedDateFilter(day | null);                 // 选中某天时同时切 all_stream
openAiSheet(); closeAiSheet(); runCraftsman(output, prompt): Promise<void>;
openSettings(); closeSettings(); openSearch(); closeSearch();
detachCard(cardId); minimizeDetached(min); closeDetached();
issueToast(message, undoable?); reportError(message); undo(); retrySave();
setPreviewWidth(width); setAiMode(mode); setAiKey(key); setAiModel(model);
exportData(); resetSeed(); clearAll();

// v3.2：字体 / 标签
setFontMode(mode: 'system' | 'crystal');           // 写 prefs.fontMode；App 负责落 <html data-font>
setTagFilter(tag: string | null);                  // 写 prefs.tagFilter（去掉前导 #）；同时清日期筛选

// v3.2：分享 / 导入导出（ShareSheet 用）
openShare(scope: ShareScope);                      // ui.share = scope；会顺手收掉同层浮层
closeShare();
importMarkdown(text, fileName?): number;           // 按 `# 标题` 切卡，目标库 = captureTargetLibraryId；返回新建卡数；压历史
restoreBackup(text): boolean;                      // 解析 { app, data } 或裸 CrystalDb → normalizeDb → checkInvariants；整库替换；失败返回 false

// v3.2：看板待办列
setKanbanColumnKind(viewId, columnKey, kind: 'todo' | null);  // 压历史；取消时清空该列 doneAt
toggleKanbanTodo(itemId);                          // 不压历史（微调）
addKanbanTodo(viewId, columnKey, title);           // 压历史；造卡 + 挂列 + 排在列首
renameViewColumn(viewId, columnKey, title);        // 压历史；列键 / 列元信息 / 卡片 columnKey 一起改

// v3.2：导图卡片
moveViewCardToNode(itemId, targetNodeId, beforeItemId?): void; // 压历史；只导图
setMindmapCardScale(viewId, scale);                // 不压历史（浏览状态）；clamp 0.7–1.4
```

**提交契约**（所有 action 内部遵守）：

- 动作 = `latestRef.current.db → ops.xxx → commit(db', pushHistory)`；
  `commit` 同时乐观更新 `latestRef`，让**同一次事件里的连续动作**（新建主库后立刻归库、
  挂载后自动归库）看到新快照；历史栈仍由 reducer 基于真实 state 计算。
- `patchUi` 同样把 patch 合并进 `latestRef.ui`：同一事件里后续动作（AI 防并发读 `aiRunning`、
  侧栏折叠读 `sidebarDocked`、打开编辑器后立刻读 `editorCardId` 等）看到的是新 UI 而不是上一帧旧值。
- **压历史（结构动作）**：新建 / 删除 / 归库 / 挂载 / 移出 / 加分支 / 新建或删除 Section /
  **分区改色 / 分区 resize（`resizeBoardSection`，pointerup 一次提交，均可撤销）** /
  连线增删改 / 批量操作（一次提交、一个撤销点）；
  **v3.2 追加**：`setKanbanColumnKind` / `addKanbanTodo` / `renameViewColumn` /
  `moveViewCardToNode` / `importMarkdown` / `restoreBackup`（导入与恢复都是一个撤销点）；
  编辑器打开后第一次自动保存压一次（`editorCheckpointRef`），之后 650ms 自动保存不刷栈。
- **不压历史（微调 / 浏览状态）**：改表格单元格、交互卡 state、拖动落点（`moveBoardItem`）、
  视口记忆（`saveViewport`）、折叠分支、Section 拖动（`moveBoardSection`）、AI 设置、prefs 导航；
  **v3.2 追加**：`toggleKanbanTodo`（勾选是微调）、`setMindmapCardScale`（浏览状态）、
  `setFontMode` / `setTagFilter`（prefs）。
- 撤销是快照栈（`MAX_HISTORY = 30`），**只回滚内容，不回滚导航 / 筛选**：
  `setPrefs(previous, current.prefs)`。撤不动时 Toast「没有可撤销的操作」；
  删除类操作 Toast 自带「撤销」（普通 4.5s / 错误 5.2s）。
- 批量删除 `deleteSelected` 只清**确实被删卡片**相关的浮层目标
  （`editorCardId` / `detachedCardId` / `composerCardId` / `movingCardId` / `mountingCardId`），
  批量删 B/C 不会误关正在编辑的 A。
- **"整理即归库"副作用在 store**（领域层不隐式改归属）：
  - `moveBoardItemToSection`：未归类卡片放进真实主库白板分区 → 同一次提交里 `moveCardToLibrary`；
  - `dropCardFromShelf` / `insertCardFromShelf`：卡片仓把未归类卡片放进真实主库视图 → 自动归库；
  - `moveSelectedToLibrary` / `createLibrary(moveSelected)`：批量归库同样一次提交、一个撤销点。
- 落盘 / 失败必须可见：`saving = 'error'` + `saveError`，Header 保存点 / 侧栏 / 设置三处暴露；
  落盘 140ms 防抖，页面隐藏（`visibilitychange` / `pagehide`）强制 flush；
  装载完成前（`hydrated === false`）不写盘。
- 装载管线：`loadAll() → normalizeDb → checkInvariants`（失败只 `console.error`）→
  `repairFutureCaptures`（有改动立即写回）；无数据时 `normalizeDb(buildSeedDb())` 后写回。
  刚读出来的库不会触发"启动即全库重写"。

## 4. 选择器清单（`@/domain/selectors`，纯函数、无缓存）

**主库**：`selectLibraries` / `selectUserLibraries`（不含系统库）/ `selectUncategorizedLibrary`（缺失返回内存兜底）/
`selectLibrary` / `selectLibraryCardCount` / `selectLibraryViewCount`。

**视图**：`selectViews` / `selectLibraryViews` / `selectView` / `selectViewItemCount` / `selectViewCardCount`。

**视图项**：`selectViewItems` / `selectViewItem` / `selectViewNode` / `selectViewNodes` / `selectViewCards` /
`selectRootViewNode` / `selectViewNodeChildren` / `selectViewNodePath` / `selectViewNodeCards` /
`selectMindmapTree`（带 depth 的扁平序列）/ `selectViewNodeCardCount` / `selectViewNodeDescendantCount` /
`selectViewCardItem`。

**白板（v5 新增）**：

- `selectViewSections(db, viewId): ViewSectionItem[]`——按 `sortOrder` 的分区框；
- `selectBoardSections(db, viewId): BoardSectionGroup[]`——每个分区 + 直属卡片 + **自动扩展后的包围盒**：
  ```ts
  interface BoardSectionGroup {
    section: ViewSectionItem;
    items: Array<{ item: ViewCardItem; card: Card }>;
    bounds: { x: number; y: number; width: number; height: number }; // Section ∪ 子卡 + SECTION_PADDING
  }
  ```
  `bounds` 是**渲染层派生**（不写回库）；子卡坐标缺失 / 卡片不存在时静默跳过；
- `selectUngroupedBoardItems(db, viewId)`——没有分区归属 / 指向不存在分区的自由卡片；
- `selectBoardItems(db, viewId)`——白板**全部**卡片（分区内 + 自由卡），按 `sortOrder`。

**看板**（v3.2 扩展返回结构，向后兼容）：

```ts
interface KanbanColumnGroup {
  key: string;
  items: Array<{ item: ViewCardItem; card: Card }>;
  todo: boolean;        // 待办列（config.columnMeta[key].kind === 'todo'）
  doneCount: number;    // 待办列里已完成数量（doneAt 非缺省）
}
export function selectKanbanColumns(db: CrystalDb, viewId: string): KanbanColumnGroup[];
```

列定义读 `viewColumns(view)`（`config.columns`，缺省默认三列）；`columnKey` 不命中列的坏数据
并入第一列（不隐藏卡片）；`doneAt` 只统计待办列。

**行内标签（v3.2 新增）**：

```ts
export function extractHashtags(text: string): string[];
// 词法：`#` 后 1–24 个「中文 / 字母 / 数字 / _ / -」；排除「# 标题」（井号后带空格）、
// 纯数字、HTML 实体 / 锚点（#39 / #top）；单段文本最多 12 个，去重保序
export function selectCardTags(card: Card): string[];
// note 取 payload.text（正文纯文本投影），interactive 取 payload.title
export function selectTagCounts(db: CrystalDb, options?: { libraryId?: string | null }): Array<{ tag: string; count: number }>;
// 按 count desc → tag asc（zh 排序）；传 libraryId 只统计该库；只看非 trashed 卡
export function cardMatchesTag(card: Card, tag: string | null | undefined): boolean;
// 空 tag = true（不筛）；供日志流 pinned / 日期组叠加过滤
```

**卡片位置 / 反链**：

```ts
interface CardViewLocation {
  libraryId; libraryTitle; libraryIcon;
  viewId; viewTitle; viewType;
  nodeItemId: string | null; nodeTitle: string | null;   // 仅导图
  sectionTitle: string | null;                            // v5：仅白板（卡片所属 Section 标题）
  isCrossLibrary: boolean;
}
```

`selectCardLocations(db, cardId)`（按 主库排序键 → 视图排序键 → 视图项排序键 稳定排序）、
`selectCardViewCount`。

**时间流 / 整理态**：`selectVisibleCards`（不含 trashed）/ `selectCardsByLibrary` / `selectInboxCards` /
`selectInboxCount` / `selectTodayCount` / `selectSelectedDayCount` /
`selectGroupedStream(db, { libraryId?, dateFilter? }) → StreamGroup[]`（日倒序，组内记录时间倒序）。

**热力图**：`selectHeatmap(cards, today?) → HeatmapData`（12 周 × 7 天；连续天数 / 活跃天数 / 月标签）。

**查找**：`selectSearchResults(db, query, limit?) → SearchResult[]`，四类：
`card`（带可选 `matchedView`）/ `library` / `view` / `node`；卡片先搜正文 / 表格文本，再搜主库、视图、分支标题。
（v5 暂不单独搜 Section 标题；Section 标题会在卡片位置胶囊的 tooltip 里出现。）

**其它**：`selectCard` / `selectCards` / `selectBoundTable(db, interactiveCardId) → { card, block } | undefined` /
`selectStats → DbStats { libraries, views, viewItems, cards, bindings, inbox, aiCards, activeDays, firstCapturedDate }` /
`selectLastCaptured` / `selectDaysSinceLastCapture` / `formatHeatmapCellLabel` / `dateOf` / `startOfToday`。

## 5. 领域操作清单（`@/domain/ops`，纯函数）

**基础**：`emptyDb` / `setPrefs` / `createUncategorizedLibrary` / `recomputeTriage`。

**造卡**：`CardInit { id?, libraryId?, capturedDate?, authorType?, aiMeta? }`（`libraryId` 缺省 = 未归类）；
`makeNoteCard` / `makeRichNoteCard` / `makeNoteCardFromTable` / `makeInteractiveCard` / `insertCard`（置顶，不自动挂视图）。

**卡片编辑**：`updateCardDoc` / `updateTableCell` / `appendTableRow` / `updateWidgetState` / `removeCard`。

**主库**：`createLibrary(db, { title, icon?, id? }) → { db, library, views }`（默认建「整理白板」+「知识导图」，导图带根节点）/
`renameLibrary` / `deleteLibrary` / `moveCardToLibrary`（视图挂载不变）。

**视图**：`createView(db, { libraryId, title, viewType, id? }) → { db, view }`
（导图自动根；看板 `config.columns` 默认三列；白板 `config.edges: []`）/
`renameView` / `deleteView` / `moveBoardItem`（坐标钳到非负）/ `moveKanbanCard`（列名必须命中）。

**视图配置（v5）**：

```ts
patchViewConfig(db, viewId, patch: Partial<ViewConfig>): CrystalDb;   // 局部覆盖显式键
setViewViewport(db, viewId, { x, y, zoom }): CrystalDb;               // 白板 / 导图；zoom 收敛 0.2–3
addViewColumn(db, viewId, title): CrystalDb;                          // 写 config.columns，空 / 重名 no-op
removeViewColumn(db, viewId, columnKey): CrystalDb;                   // 卡片并入剩余第一列，至少留 1 列
```

**白板连线（v5）**：

```ts
addBoardEdge(db, viewId, fromItemId, toItemId, options?: {
  fromAnchor?: BoardAnchor; toAnchor?: BoardAnchor; label?: string;
}): CrystalDb;                                     // 幂等（无序对去重）、防自环、label trim ≤ 24
updateBoardEdge(db, viewId, edgeId, patch: {
  label?: string | null; fromAnchor?: BoardAnchor; toAnchor?: BoardAnchor;
}): CrystalDb;                                     // label 传 null / 空串 = 清除关系词
removeBoardEdge(db, viewId, edgeId): CrystalDb;
// v4 兼容包装（旧签名，内部转调新函数）：
addViewEdge(db, viewId, fromItemId, toItemId); removeViewEdge(db, viewId, fromItemId, toItemId);
```

**白板 Section（v5）**：

```ts
createBoardSection(db, { viewId, title, x, y, width?, height?, color? })
  → { db, section: ViewSectionItem | null };       // 非白板返回 null；标题空→「新分区」
renameBoardSection(db, sectionId, title): CrystalDb;
updateBoardSection(db, sectionId, patch: {
  x?; y?; width?; height?; color?: SectionColor;
}): CrystalDb;                                     // 坐标 clamp、尺寸收敛、颜色必须命中色板
moveBoardSectionTo(db, sectionId, x, y): CrystalDb; // Section + 直属子卡整体平移（一次提交）
deleteBoardSection(db, sectionId): CrystalDb;       // 子卡 parentItemId 置空、坐标保留、连线不删
moveBoardItemToSection(db, itemId, sectionId | null, x?, y?): CrystalDb;
```

**视图互通（v5，粗粒度重排而非双向同步）**：

```ts
createMindmapSkeletonFromBoard(db, boardViewId) → { db, viewId: string | null };
// 同主库新建导图：根 = 主库名；每个 Section → 一级分支；Section 直属卡片挂到对应分支；
// 自由卡片不迁移；每次调用生成新视图（标题重名自动加「 2」后缀）
flattenMindmapToBoard(db, mindmapViewId) → { db, viewId: string | null };
// 同主库新建白板：根的一级子分支 → Section（两列网格、色板轮转、高度随卡片数增长）；
// 分支直属卡片放进对应 Section；深层分支卡片不迁移；无一级分支时退化成「未分叉」分区
```

**看板待办列 / 导图叶片（v3.2 新增）**：

```ts
// ---- 看板待办列 ----
setKanbanColumnKind(db, viewId, columnKey, kind: 'todo' | null): CrystalDb;
//  - 写 config.columnMeta[columnKey].kind；null 删除该键（全空时删掉 columnMeta 字段）
//  - kind='todo' 时保留既有 doneAt；取消待办列时清空该列所有 doneAt（一次提交）
//  - 列键必须命中 viewColumns(view)，否则原样返回
toggleKanbanTodo(db, itemId): CrystalDb;
//  - 只有 item 所在列（columnKey 不命中时按第一列算）是待办列才生效；doneAt 有 → 清掉，无 → now()
addKanbanTodo(db, viewId, columnKey, title): { db; card: NoteCard | null; itemId: string | null };
//  - 只能用于待办列；在视图所属主库造一张 note 卡（文本 = title），挂进该列、排在列首
renameViewColumn(db, viewId, oldKey, title): CrystalDb;
//  - 同时改 columns / columnMeta 的 key / 该列卡片的 columnKey；空标题 / 重名 / 同键 no-op
//  - 注意：列键是数据键，不是显示名；store 对空标题提示「列名不能为空」、对重名提示「这个列名已经被占用了」

// ---- 导图叶片 ----
moveViewCardToNode(db, itemId, targetNodeId, beforeItemId?: string | null): CrystalDb;
//  - 只导图；item 必须是同视图 ViewCardItem，targetNode 必须是同视图 node
//  - beforeItemId 是目标分支下已挂卡片：插到它前面；缺省 / 非法 → 追加到该分支末尾
//  - 重算 sortOrder（order.ts），parentItemId 改成 targetNodeId；目标分支折叠时展开；无变化原样返回
setMindmapCardScale(db, viewId, scale): CrystalDb;
//  - 只导图；clamp 0.7–1.4、保留两位小数；相同值原样返回
```

`moveKanbanCard` 的 v3.2 语义补充：目标列**不是待办列**时清掉 `doneAt`（完成态不跟着卡漂到普通列）。

**视图项（卡片）**：

```ts
mountCardToView(db, viewId, cardId, options?: {
  parentItemId?: string | null;   // 导图：目标分支
  columnKey?: string;             // 看板：目标列
  posX?: number; posY?: number;   // v4 兼容坐标名（等价 x / y）
  sectionId?: string | null;      // v5 白板：目标分区（null / 缺省 = 自由卡片）
  x?: number; y?: number;         // v5 白板：显式落点（优先于自动错位）
}) → { db, item: ViewCardItem | null; reason: 'ok' | 'duplicate' | 'missing' | 'invalid_view' };
unmountViewItem(db, itemId);      // 只删投影 + 该视图 config.edges 里相关连线
```

**视图项（导图分支）**：`addViewNode` / `addSiblingViewNode`（根无同级）/ `renameViewNode` /
`toggleViewNodeCollapsed` / `deleteViewNode`（子树删除、直属子 node 上提、卡片出视图不进垃圾桶）。

**绑定**：`resolveBoundTableBlock` / `addBinding` / `removeBinding` /
`appendRowToBoundTable → { db, targetCardId, targetBlockId, blocked: 'no_binding' | 'read_only' | 'no_table' | null }`。

**小工具**：`recentCards(db, limit?)` /
`normalizeViewItems(db)`（v5 宽松修复，纯函数、无改动时引用相等；装载主路径在 `migrate.ts`，这里是兜底 / 测试入口）/
`summarizeCard`（= `cardLabel`）。

**ops 通则**：不修改入参；无法完成时**原样返回入参**（引用相等，store 据此跳过 commit）；
`createLibrary` / `createView` / `createBoardSection` / 视图互通返回 `{ db, ... }` 新记录；
`createView` 的 `libraryId` 不存在属于编程错误，直接抛错。
Section 尺寸 / 颜色、连线 label 长度、viewport zoom 区间等收敛口径与 `invariants.ts` **共用同一组常量**，
不要在 UI 里另写一套数字。每个 op 只做一件事，组合动作由 store 拼。

## 6. 领域规则（写操作必须满足）

- **主库唯一归属**：`card.libraryId` 恰好一个且必须存在；新卡缺省进「未归类」；
  `moveCardToLibrary` 只改归属与整理态，**不动视图挂载**（跨库软引用的基础）。
- **整理态推导**：`inbox ⇔ 未归类`，`recomputeTriage` 是唯一改法；任何移动主库 / 删主库后必须重算。
- **视图项只存投影参数**：改卡片内容只改 `cards`；`(viewId, cardId)` 唯一，一卡在一个视图最多一次。
- **导图恰好 1 个根**：根不可删；`parentItemId` 空 = 根；节点删除时直属子 node 上提、
  卡片移出视图但保留在主库。导图卡片内联叶子（§7.4）是渲染层，不改变数据。
- **白板 Section**：只属于白板；标题非空、坐标非负有限、宽 160–2400 / 高 80–2000、
  颜色命中 `SECTION_COLORS`、`parentItemId` 恒空；删 Section 只散开卡片。
- **白板卡片**：`parentItemId` 非空必须是同视图 Section；坐标非负有限；
  Section 拖动时子卡整体平移（一次提交）。
- **白板连线**：只存在 `view.config.edges`；端点是同视图 `ViewCardItem.id`、不自环、无序对不重复、
  id 唯一、锚点四方位、关系词非空 ≤ 24 字；删卡 / 移出视图级联清线。
- **视图配置单一事实源**：新代码只读写 `view.config` / `viewEdges()` / `viewColumns()`；
  旧 `view.edges` / `view.columns` 只读兼容，迁移后从记录移除；`clusterTag` 不再写入。
- **视口**：只允许白板 / 导图；`x/y/zoom` 有限、zoom 0.2–3；浏览状态不压历史栈。
- **看板**：列定义读 `viewColumns(view)`；`columnKey` 必须命中；删列卡片并入第一列，至少留 1 列。
- **看板待办列（v3.2）**：`columnMeta` 的 key 必须命中列、`kind` 只能是 `'todo'`；
  `doneAt` 是**待办列专属**字段——卡片被移到**非待办列**（`moveKanbanCard`）或取消待办列
  （`setKanbanColumnKind(..., null)`）时清空；`toggleKanbanTodo` 只对待办列生效、不移动卡片；
  完成卡留在原位（完成 ≠ 归档）。
- **导图叶片移动（v3.2）**：`moveViewCardToNode` 只接受同视图的 `ViewCardItem` + `ViewNodeItem`；
  跨分支 = 改 `parentItemId`，同分支 = 只改 `sortOrder`；目标分支折叠时展开；无变化原样返回。
  叶子拖动在渲染层实现（`CardLeaf` 不动、外层 wrapper 接手势），数据仍只有视图项。
- **导图显示比例（v3.2）**：`mindmapCardScale` 只属于导图、只在 0.7–1.4、保留两位小数；
  它只缩放布局的**叶子区域**（slot 宽高 / 叶子间距 / 包围盒），节点几何与命中区域不变。
- **行内标签不落库（v3.2）**：`#标签` 是正文文本的一部分，读写都靠 `selectors.extractHashtags` /
  `selectCardTags`；`prefs.tagFilter` 只存"当前筛选的标签名"，不建标签表、不做标签合并 / 重命名。
  标签提取必须是**纯函数**（同文本同结果），否则筛选与计数会漂。
- **字体偏好（v3.2）**：`prefs.fontMode` 只是 UI 偏好，`AppShell` 负责把它写到
  `<html data-font>`；任何数据 / 导出逻辑不得读它。
- **视图互通是"生成新视图"**：`createMindmapSkeletonFromBoard` / `flattenMindmapToBoard`
  只迁移一级结构（Section ⇄ 一级分支）与直属卡片，自由卡片 / 深层分支不迁移，不做原位合并，
  也不承诺双向同步；后续各自编辑互不影响。
- **空文档拒绝保存**：`updateCardDoc` 用 `docHasContent` 判空（只有图片 / 表格也算有内容），
  空文档返回原 db；把卡片删空是删除，不是编辑。
- **AI 血统不可洗白**：血统只由生成动作写入；人工编辑只置 `aiMeta.editedByHuman`。
- **绑定**：只接受「交互卡 → 含表格块的 note 卡」；`appendRowToBoundTable` 三态失败必须映射成不同提示。
- **迁移只在装载**（`normalizeDb`）：内存迁移、下一次落盘才写 v5；旧形态分支只允许存在于 `migrate.ts`。
- **不变量**由 `domain/invariants.ts` 验收（v5 条款见 MODEL.md §7）；写操作不满足时先修 ops，不要放宽校验。
- 旧数据兼容：装载时先迁移再验收（旧 `schemaVersion=3/4` 是历史事实，不是坏数据）。

## 7. UI 契约（v8 集成点）

### 7.1 App 外壳（`src/app/App.tsx`，双核导航）

> ⚠️ **v9 覆盖**：外壳已改为三栏 + 顶栏选库抽屉，`Sidebar / MobileDrawer / LibrariesRoot` 删除；
> 组件树与事件顺序见 [NAVIGATION-V10.md](NAVIGATION-V10.md) §1 / §3。本节保留 v8 装配历史。

- `PreviewStage`：桌面 ≥1024px 显示设备框 + 375 / 414 / 820 三档切换（`ui.previewWidth`）；
  顶部 `PreviewToolbar` 显示「Crystal PKM v8」、三档切换、保存状态；平板 / 手机铺满。
- **字体模式（v3.2）**：`AppShell` 用 `useEffect` 把 `state.db.prefs.fontMode ?? 'system'` 写到
  `document.documentElement.dataset.font`；两套字体栈在 `app.css`（`:root[data-font]` 覆盖）。
  水合前就落默认值，首帧不会先闪一下 Inter；切换即时生效、不刷新。**这是唯一写 `data-font` 的地方。**
- `AppFrame`：`Sidebar docked`（≥760px，228px，可收起）+ `MobileDrawer`（<760px，
  **`min(78vw, 272px)`**；v3.2 入场 240ms 只跑 transform、260ms 落定后才挂 16px 毛玻璃 +
  `bg-paper/88` + 阴影，遮罩 `ink-950/32` 无 blur）+ Header +
  `DetachedWidget` + `main`（v3：`libraries ? LibrariesRoot : libraryHome ? LibraryHome : showingView ? ViewWorkspace : StreamView`，
  其中 `showingView = navMode==='library' && !libraryHome && activeView`；`libraryHome` 来自 `prefs.libraryHome`）
  + `BottomNav`（仅手机）。
  `main` 内依次装配：内容（`LibrariesRoot` / `LibraryHome` / `ViewWorkspace` / `StreamView`）→ `CardShelf` →
  `DocEditorHost mode="peek"` → `SelectionBar`；`DocEditorHost mode="full"` / `ShareSheet`（v3.2）挂在**设备框层**
  （与各 Sheet / Toast 同级）。因此平板卡片仓不遮 Header、手机卡片仓不遮底部三键导航；
  手机 Side-Peek 顶部 **40px**（v3.2 从 48 压缩）露出的是**真画布**而不是 Header。
  浮层全部相对**设备框**定位（`absolute inset-0`），不飞出手机壳。
- `LibrariesRoot`（v3 新增，`src/components/views/LibrariesRoot.tsx`）：**知识库根页** = 所有主库的行式列表
  （图标 / 库名 / `N 个视图 · M 张卡片` + `›`）+ `新建主库` 行；空态给「新建主库」按钮。
  点行进入该主库的视图文件列表；这一页没有返回键（它是「库」的落点）。
- `LibraryHome`（v2.3，`src/components/views/LibraryHome.tsx`）：**视图文件列表**：
  行式列表（`全部卡片` + 每个视图：图标 / 标题 / `类型 · N 项` + `›`）+ `新建视图` 行；
  未归类只显示 `全部卡片` 行和一句"暂存库没有视图"。v3 去掉「全部视图」汇报式标题与数量摘要。
- `AppHeader`：
  - **日志流**：`日志流` 标题 + `StreamSegments`（`全部` / `待归库 N`，写 `prefs.streamFilter`）+
    第二行日期筛选胶囊（热力图点过某天时出现，× 清除）+ **v3.2 第三行标签胶囊
    `#标签 ×`（`prefs.tagFilter` 生效时出现，点击清除）** + 右侧保存点 / 搜索。手机不再出现设置齿轮。
  - **知识库根页**：`知识库` 标题 + 保存点 / 搜索。
  - **视图文件列表**：`← 返回知识库` + 主库 icon + 主库标题 + 保存点 / 搜索。
  - **视图内 / 全部卡片流**：`← 返回视图列表` + 图标 + 标题（全部卡片流显示「全部卡片」）+
    `ViewMenu`（其菜单首项是「搜索卡片…」，v3 给视图内补的搜索入口）+ 保存点；**没有搜索 / 设置按钮**。
- `ViewMenu`（`•••`，只在视图内出现）：搜索卡片… / **分享 / 导出（v3.2：`openShare({ viewId })`）** /
  重命名视图 / **从白板分区生成导图骨架**（board 视图）/
  **将导图分支铺成白板分区**（mindmap 视图）/ 删除视图（保留卡片）。
- `SelectionBar`（多选工具栏，底部悬浮）：已选 N / 归库（`openBulkMoveLibrary`）/
  挂载（`openBulkMountSheet`）/ AI / 删除 / 取消选择。
- `BottomNav`（仅手机 3 格）：`日志`（再点回顶 + 清日期筛选）/ `＋随手记`（长按 400ms 召唤 AI，
  **与底栏同一行**，40px 深色胶囊）/
  `库`（**v3：进知识库根页**=所有主库；不再"一跳进最近活跃主库"）。三格图标全部是手写线性图标。
- 快捷键：⌘/Ctrl+K 搜索；**编辑器打开时全局快捷键（含 Esc）整体让位**——`AppShell` 在
  `editorCardId` 时直接 return，Esc 由当前活动的 `DocEditorHost` 捕获关闭（走 flush 保存），
  不会再顺手关掉白板选中 / 关系词浮层。无编辑器时 Esc 由内到外：搜索 → 主库 Popover →
  **分享面板（v3.2）** → 主库快切 → 随手记 → 卡片仓 → 关系词编辑 → 多选 → 白板选中 → 侧栏抽屉。
- 安卓返回键：编辑器（派发 Esc 走 flush 保存）→ 搜索 / 主库 Popover / 设置 / **分享面板** / AI /
  新建视图 / 新建主库 / 归库 / 挂载 / 批量挂载 / 卡片仓 / 随手记 / 主库快切 / 重命名分支 /
  **关系词编辑 / 白板选中** / 多选 → 侧栏 → 分离浮窗 → v3 三层逐级回退
  （视图 / 全部卡片 → 视图文件列表 → 知识库根页 → 日志流）→ 日期筛选 → 退出应用。

### 7.2 CardView（v8.1 极简卡面，`src/components/cards/CardView.tsx`）

```tsx
export type CardVariant = 'stream' | 'node' | 'board' | 'kanban';

export interface CardViewProps {
  card: Card;
  variant?: CardVariant;              // 默认 stream；board / kanban 默认紧凑
  contextLibraryId?: string | null;   // 当前渲染环境所在库；null = 全局流；≠ card.libraryId = 跨库
  compact?: boolean;                  // 显式紧凑态（看板 / 白板传 true）
  onUnmount?: () => void;             // 从当前视图移出（只删挂载）
  onOpen?: () => void;                // 覆盖默认"点卡片打开编辑器"（白板先选中再看情况打开）
  disableLongPress?: boolean;         // 外层拖拽容器接管长按（白板 / 看板）
  dragging?: boolean;                 // 外层拖拽进行中
  showDate?: boolean;                 // 底部日期胶囊；看板 / 导图叶子传 false（v2.3），默认 true
  className?: string;
  /** v3.2 看板待办列：`{ done }` = 显示 20px 圆形勾选框；不传 = 普通卡片（日志流 / 白板 / 导图都不传） */
  todo?: { done: boolean };
  /** v3.2 待办列里点勾选框（`data-card-no-open`，不触发打开卡片） */
  onToggleTodo?: () => void;
}
```

- **卡面只留「内容 + 日期」**（v8.1 极简卡面，参考极简笔记列表）：标题（紧凑态 2 行 / 非紧凑 3 行）
  + 摘要（2 / 3 行）+ 底部日期胶囊。**看板卡片与导图叶子 v2.3 起传 `showDate={false}`**，
  结构视图只留标题 / 摘要（跨库 / 未归类小标仍保留）。卡片**不再展示**主库胶囊、挂载视图、字数、
  AI 血统等低频信息；日志流是**无边框列表行**（`divide-y` hairline 分隔），空间视图才是带边框卡片
  （紧凑态 = 白板 / 看板）。
- **卡面时间（v3.2）**：显示 `updatedAt`（最后编辑时间），与 `createdAt` 相差 < **60s** 视为同一时刻；
  编辑跨自然日时带日期（`11月19日 14:22`）；`title` = 「最后编辑 … · 创建 …」；
  `•••` 菜单底部固定 `创建 MM-DD HH:mm · 修改 MM-DD HH:mm`（note 再加 ` · N 字`）。
  **创建时间没有丢，只是不占卡面。**
- **行内标签（v3.2）**：`selectCardTags(card)` 派生；日志流元信息行与空间卡 footer 都最多露 **2 个**
  （`data-card-tags`，`accent-600`，`aria-label="只看标签 #…"`，点击 `setTagFilter(tag)` 且
  `data-card-no-open` 不触发打开）；其余标签不显示但仍在卡片里。
- **待办勾选（v3.2）**：传 `todo` 时标题左侧渲染 20px 圆形按钮（`data-card-todo`，
  `aria-pressed`，完成 = jade 实底白勾）；完成后标题 `line-through text-ink-400`、整卡 `opacity-70`；
  点勾选只调 `onToggleTodo`，不打开卡片。日志流 / 白板 / 导图不传这两个 prop 即完全无变化。
- **极轻的语义锚点**（不喧宾夺主）：
  - AI 卡：标题前一个 `✨`；空间视图卡片左侧 2px accent 细边（血统不可洗白，但不占卡面）；
  - 跨库引用：底部 `↗ 引用自 · {主库}` 靛蓝小标，点击 `openLibrary(card.libraryId)` 回到原主库；
  - 未归类：非紧凑态（日志流 / 导图）底部 `📥 待归库` 琥珀小标（白板 / 看板紧凑卡不显示）；
  - 交互卡：日志流仍渲染 `<InteractiveWidget>`；白板 / 看板只显示一行参数摘要。
- **唯一的常驻动作是右上角 `•••`**（`aria-haspopup="menu"`；点外部 / Esc 关闭；菜单宽 224px）。
  菜单契约（自上而下）：
  1. **编辑文档**（note）→ `onOpen` 或 `openEditor(cardId, 空间视图 ? 'peek' : 'full')`；
  2. **多选整理** → `startSelection(cardId)`（多选态隐藏）；
  3. **复制 Markdown**（note）；**分享 / 导出（v3.2）** → `openShare({ cardId })`；
  4. —— 分组标题「归属与位置」：**「{主库 icon} {主库名}」切换** → `openMoveLibrary(cardId)`
     （唯一主库切换入口，卡面不再有主库胶囊）；
  5. **挂载到视图**（仅不在视图内时）→ `openMountView(cardId)`；
  6. **移出当前视图**（仅视图内卡片）→ `onUnmount` / `unmountViewItem(itemId)`；
  7. **分离为悬浮小窗**（交互卡）→ `detachCard(cardId)`；
  8. —— 分组标题「位于」（仅日志流且该卡有投影时）：其他视图列表（最多 4 条，
     `主库 · 视图`；点击 `openView`，导图再 `selectViewNode`；当前视图不重复列出）；
  9. **查看 / 收起 AI 血统**（AI 卡）：行内展开源卡数 / 模型 / prompt / 「人工改过」；
  10. **删除卡片**（danger）；
  - 菜单底部固定元信息（v3.2）：`创建 11-18 09:20 · 修改 11-19 14:22`（mono），note 卡再加 ` · 93 字`。
- **交互映射（v2.2）**：轻点**卡片任意处**（标题 / 摘要 / 日期行 / 留白）→ 打开编辑器
  （日志流 `full` / 空间视图 `peek`）；点 `•••`、卡内按钮与输入不触发打开；
  `•••` 菜单与 AI 血统面板带 `data-card-no-open`，点其留白不会误开编辑器；
  多选态下轻点卡片 = `toggleSelectCard`；长按 350ms → `startSelection`；选中态显示左上复选框
  （日志流高亮行 / 空间卡 ring）；`onOpen` / `onUnmount` / `disableLongPress` / `dragging` 由画布外层
  （白板拖拽 / 卡片仓）传入。
- **打开 ≠ 直接编辑**：已有文档打开先停在阅读态，**不自动聚焦正文**（无光标、手机不弹键盘），
  轻点正文内容才聚焦出现光标；只有「放大写」草稿（`composerCardId`）自动聚焦。
- `CardLeaf`（同文件导出，导图叶子 / 卡片仓条目）：极简 196×96 卡面——标题前来源角标（跨库 `↗` /
  未归类 `📥`）+ 两行标题 + 一行摘要 + 日期；没有 `•••`、没有主库胶囊；点击由调用方决定。

### 7.3 伴随式卡片仓（`src/components/cards/CardShelf.tsx`，v8）

- 触发：白板「+ 放入卡片」→ `openCardShelf({ viewId, sectionId })`；导图右上角「+ 放入卡片」→
  `{ viewId, parentItemId }`；看板列头 / 列底 `+` → `{ viewId, columnKey }`。
- **DOM 层级**：卡片仓挂在 `main` 内（面板带 `data-card-shelf` 标记）：平板不遮 Header、
  手机不遮底部三键导航；弹层 / 全屏编辑器仍在设备框层。
- 形态：平板（≥760px）右侧 280px 半透明毛玻璃面板，画布仍可平移 / 缩放；手机（<760px）底部
  38% 视口高度抽屉 + 横向卡片流（单卡 210px，横滑手势用 `touch-pan-x`），上半屏画布保持完整。
- 顶部分段三态：`本库未上板` / `📥 未归类` / `↗ 跨库引用`（带计数）；已在该视图的卡片不出现在列表。
- 入画两种方式：
  1. 轻点卡片 `+` → **立即落库** `dropCardFromShelf(cardId, 当前激活落点)`，幽灵卡只负责
     320ms 的飞入动画（不再延迟落库，连点 / 关抽屉都不会丢卡）；白板没有激活分区时按设备框中心
     触发 `crystal:shelf-drop`，让当前视图把屏幕中心换算成世界坐标；
  2. 直接拖到画布（`crystal:shelf-drop` 自定义事件）：当前视图把 client 坐标换算成世界坐标，
     白板命中分区 / 空白、导图命中分支或叶子、看板命中列后调用 `dropCardFromShelf`。
- **取消放置**：拖回卡片仓（`data-card-shelf`）或松手处没有视图接管 → Toast「已取消放置」/
  「已取消放置：没有落在画布或分区里」，**不落库**（不再静默落到自动网格）。
  拖动超过 8px 才捕获指针，轻点仍能打开卡片；飞入 / 拖拽幽灵卡都是 `fixed` 覆盖层，不参与画布命中。
- 点击卡片 → `openEditor(card.id, 'peek')`（Side-Peek，画布保持可见）。
- 条目复用极简 `CardLeaf`（标题 + 摘要 + 日期 + 跨库 / 待归库小标）；列表里不再显示主库胶囊 / 字数。
- **「整理即归库」在 store**：未归类卡片放进真实主库的视图时自动 `moveCardToLibrary`，
  Toast 可撤销（"已飞入画布并自动归入「…」"）。

### 7.4 三画布（`src/components/views/`）

```tsx
export function ViewWorkspace(): JSX.Element          // 读 view.activeView；null 返回 null（不画占位）
export function BoardView(props: { activeView: WorkspaceView }): JSX.Element
export function MindMapView(props: { activeView: WorkspaceView }): JSX.Element
export function KanbanView(props: { activeView: WorkspaceView }): JSX.Element
```

- **ViewWorkspace** 只做分发，不画标题栏；切换视图时给内容重播一次 210ms 的
  `.animate-view-in`（淡入 + 5px 上移，`useLayoutEffect` 重播、不重挂宿主 DOM，画布状态不丢）；
  跨画布类型（导图 / 白板 / 看板）时 React 自然重建组件，各自相机 / 拖拽状态随组件卸载清空。
- **BoardView（v8 规范 §4.1）**：
  - **相机画布**：`translate(x,y) scale(zoom)` 一层 transform，世界坐标 = 卡片 / Section 的
    `posX/posY`；缩放范围 0.3–2（按钮步长 0.2，键盘 +/-，0 适配全图）；`dot-grid` 背景；
    `touch-action: none` 只加在画布与卡片上（胶囊条 / 工具条保持原生手势）。
  - **视口记忆**：`views.config.viewport`；打开时若有记忆视口就恢复（zoom 收敛 0.3–2），否则
    fit 全部内容；相机变化后 **1.5s 防抖**调 `actions.saveViewport`（不压撤销栈）。
  - **拖拽可靠性**：卡片 / Section 标题栏 `pointerdown` 就**立即 `setPointerCapture`**（快速甩动时
    第一个 pointermove 可能已经离开元素，不捕获会丢 move/up）；轻点语义由位移 <3px 判定。
    点击兜底由外层 `handleCardClick` 处理（多选态 toggle / note 打开编辑器 / 交互卡选中），
    拖拽 / 长按后浏览器补发的 click 在 capture 阶段被吞掉。
  - **Esc / 视图隔离**：编辑器打开时白板 Esc 直接让路（一次 Esc 只关编辑器，不会同时清选中）；
    切换视图时清理 `activeBoardItemId` / `edgeLabelEdit`，避免旧白板的连线 / 浮层残留。
  - **分层**：分区框（底层，世界坐标）→ 连线 SVG（屏幕坐标层，线宽不随缩放变粗）→ 卡片 →
    连线关系词胶囊 → 工具条。
  - **Section**：32px 标题栏拖动 = 整体平移（子卡跟随，一次提交 `moveBoardSection`）；
    双击标题 = inline 重命名（≤40 字）；`•••` 分区菜单 = 重命名 / 改色（5 色板）/ 删除（卡片保留）；
    顶部横向 **瞬移胶囊**（全局概览 fit + 各分区 320ms ease-out 居中聚焦）+ 新建分区
    （落在视口中心世界坐标，随后聚焦 + inline 重命名）。
  - **磁吸**：松手用世界坐标命中分区矩形（不依赖 DOM 层级）；命中 → `moveBoardItemToSection`；
    原本有分区且落空 → 移出分区；否则 `moveBoardItem`。拖动只在 pointerup 提交一次；
    位移 <3px 视为轻点；长按 350ms 进入多选（CardView `disableLongPress`）。
  - **v8.1 白板增强（Heptabase 式，纯 UI / 不改 schema）**：
    - **双指手势（v2.3）**：`usePinchZoom`（`src/components/views/usePinchZoom.ts`）在画布**捕获阶段**
      跟踪触摸 pointer；第二根手指落下即接管：取消进行中的拖卡 / 拖分区 / 框选 / 平移 / resize / 连线会话，
      以双指中点为锚点缩放（0.3–2.0，与按钮共用 clamp），双指同向位移即平移；手势结束抑制补发的 click。
      落在 `[data-board-chrome]`（胶囊条 / 框选 / 放入卡片 / 缩放控件 / 分区菜单）上的手指不参与，
      鼠标不参与（桌面走滚轮）。
    - **拖拽对齐吸附**：拖卡片 / 拖 Section 标题栏时，与其它卡片 / Section 的左中右、上中下在
      **6 屏幕 px**（÷ zoom 换算世界坐标）内吸附，并画 1px 靛蓝贯穿参考线
      （屏幕坐标 SVG，`data-board-align-guides`；松手 / 取消消失）。吸附只改本地 preview，
      pointerup 仍只提交一次。
    - **框选多选**：桌面 `Shift + 空白拖动`，或点右上角「框选」toggle（触屏）后在空白处拖；
      矩形与卡片**相交即实时高亮**，松手一次 `setSelectedCards(cardIds)`（0 张 → `clearSelection`）；
      普通空白拖动仍是平移。框选矩形是屏幕坐标层（`data-board-marquee`），实时命中数显示在矩形旁。
    - **Section resize**：右下角手柄（视觉 14px / 热区 28px，悬停 / 选中 / 触屏时出现，
      `data-section-resize-handle`）；拖动只改本地预览宽高，**最小 220×140**（UI 下限，落库仍由
      domain clamp 160–2400 / 80–2000），松手一次 `resizeBoardSection`（可撤销）。
    - **双击空白加卡**：双击空白画布 → `openCardShelf({ viewId, sectionId: 命中的分区 ?? null })`；
      双击 Section 标题栏仍是重命名（标题栏自己 `stopPropagation`）。
    - **Section 框体 pointer-events**：`data-board-section` 框体只负责接住指针以 hover 出 resize
      手柄；在分区空白处拖动仍然平移画布 / 框选（框体不在「非空白目标」排除列表里）。
    - 关键 `data-*`：`data-board-section` / `data-board-section-header` / `data-board-item` /
      `data-board-align-guides` / `data-board-marquee` / `data-section-resize-handle` /
      `data-board-handle` / `data-board-edge-id` / `data-board-chrome` / `data-board-scroll-x`。
  - **Handle-to-Handle 连线**：无「连线模式」按钮。点卡片 = 选中（`activeBoardItemId`）+ 开 Side-Peek；
    选中卡片四边中点出现 10px 锚点（热区 20px；**粗指针 / 触屏 28px 热区 + 12px 视觉**），从锚点拉虚线，松手在另一张卡上 →
    `addBoardEdge`（**把拉线起点锚点作为 `fromAnchor` 透传**；`toAnchor` 缺省，渲染按
    `right → left`）；连线中点常驻关系词胶囊 → `openEdgeLabelEdit`；编辑浮层 Enter 保存 /
    Esc 取消 / 回收站删除整条线（`removeBoardEdge`）。重复连线 / 无效端点时 store 弹提示
    （「这两张卡之间已经有一条关系线了」/「无法建立关联线」），不让用户以为点击失灵。
  - 空态：「自由白板还是空的」+「+ 放入卡片」/「新建分区」入口。
- **MindMapView（v8 规范 §4.2）**：
  - **满屏相机画布 + 内联卡片叶子**：不再有 v7 的分支卡片抽屉；布局
    `layoutMindmap(nodes, { cardCounts, cardScale })` 输出 `leafSlots`，每个分支直属卡片渲染成
    `CardLeaf`（196×96 基准）贴在分支右侧按列堆叠；点击叶子 → `openEditor(id, 'peek')`（树保持可见）。
  - **视口记忆**：与白板共用 `views.config.viewport`——打开时恢复（zoom 收敛 0.4–1.6），
    相机停顿 **1.2s** 后 `actions.saveViewport` 落盘；没有记忆视口时首次进入 fit 全图。
  - 相机手感沿用 v4/v7：0.4–1.6 缩放（v2.3 起保留两位小数，捏合更顺）、3px 轻点阈值、重置适配全图；
    只有选中节点"完全不可见"时才平移送入视野；Side-Peek 打开时可见性判断扣掉编辑器遮挡。
  - **双指手势（v2.3）**：与白板共用 `usePinchZoom`；`ignoreSelector` 是 `[data-no-pan]`
    （缩放条 / 放入卡片 / 底部动作条）。点阵背景随相机 `background-position/size` 移动。
  - 叶子 `CardLeaf` 传 `showDate={false}`；动作条手机端单行横滑（36px 胶囊），不折行压画布。
  - 节点点击 `selectViewNode`；选中后画布底部浮动动作条：`子分支 / 同级 / 重命名`
    （根无同级）；折叠按钮 32px 触控宽度；右上角「+ 放入卡片」打开卡片仓（手机端收成图标），
    拖放命中分支或叶子即落到该分支。
  - **v3.2 叶子拖动**：叶子外层 wrapper 接管 pointer（`CardLeaf` 不动）；位移 < **8px** = 点按开
    Side-Peek，≥ 8px = 拖动——捕获指针、幽灵卡（196px）跟手、相机不平移、目标分支
    `ring-2 accent-500`；松手命中另一分支节点 = 追加、命中同分支叶子 = 插到它前面、落空白 = 取消；
    走 `actions.moveViewCardToNode(itemId, targetNodeId, beforeItemId?)`；结束后 **350ms** 吞 click；
    触屏 wrapper `touch-none`。关键 `data-*`：`data-mindmap-leaf-card`（带
    `data-mindmap-node-id` / `data-mindmap-leaf-item-id`）/ `data-mindmap-node-id`。
  - **v3.2 卡片显示比例**：右上工具条「卡片」popover（RangeSlider 70%–140%、5% 步进、显示百分比，
    按钮 / 滑条 `aria-label="卡片显示比例"`）；本地 state 即时 `layoutMindmap({ cardScale })` 重排
    （只缩放叶子槽位），停手 **400ms** 调 `actions.setMindmapCardScale(viewId, scale)`；
    叶片内容 `transform: scale()`（origin top-left）；切视图 / 卸载前补一次未落库比例。
  - 画布尺寸 / 折叠状态变化会重排；空态给「添加第一个分支」。
- **KanbanView**：横向滚动列（列宽 272px，列内自己纵向滚动，列头 / 列底固定）；
  列头 = 标题 + 数量 + `•••` 列菜单 + `＋`（卡片仓）；**换列 = 拖动卡片**（v2.3，删除「移至:」按钮）：
  卡片容器 `touch-action: pan-y`；**v3.2 两种起手**：(a) 横向 `|dx| > 8` 且
  `|dx| > |dy| × 0.75` 立即进入拖拽；(b) 按住 **240ms** 抬升（`scale 1.02` + 阴影，
  `data-kanban-lifted`）后任意方向移动都进入拖拽。抬升 / 拖拽期间在 `document` 挂**非 passive**
  `touchmove` 并 `preventDefault`（拦列内纵向滚动抢手势）；幽灵卡跟手 + 目标列 `ring` 高亮 +
  拖到左右 56px 边缘自动横移（14px/帧），松手 `moveKanbanCard`，目标列 **420ms** 落点脉冲；
  长按 350ms 仍是多选（`disableLongPress` + 外层计时，只在未抬升时生效），拖拽 / 长按后
  **350ms** click 抑制。
  - **v3.2 待办列**：列头 `N 待办 · M 已完成`（等宽数字）+ 3px 进度条（`role="progressbar"`，
    `data-kanban-progress`）；卡片传 `todo={{ done }}` / `onToggleTodo` 给 `CardView`；
    列底 `+ 添加待办…` 输入（`data-kanban-todo-input`，Enter 添加 / Esc 失焦 / 空 no-op）；
    `data-kanban-column-kind="todo" | "normal"` 供测试定位；完成卡留在原位。
  - 列头 `•••` 菜单（`data-column-menu`）：重命名列（inline 输入 + Enter / Esc / blur 提交）/
    设为待办列（或取消）/ 删除列；菜单 fixed 挂 body、避免被列 `overflow-hidden` 裁掉。
  - 卡片 `showDate={false}`（不显示时间）；列底常驻「放入卡片」；末尾「新建看板列」输入 + Enter / Esc；
    列定义来自 `viewColumns(view)`；卡片仓拖到列上（`CARD_SHELF_DROP_EVENT` → `dropCardFromShelf(cardId,{ columnKey })`）。
  - 入场动效（v2.1）：进入视图时列容器与列内卡片按 **32ms/项**（最多 8 项，总延迟 ≤224ms）stagger
    淡入（`animate-view-in` / `animate-list-item`）；换列给目标列一次 **420ms accent 描边脉冲**
    （`animate-highlight-pulse`），不重排、不影响滚动与命中。
- 三种画布都把 `contextLibraryId = view.activeLibraryId` 传给卡片组件。

### 7.5 编辑器（full / Side-Peek，`src/components/editor/`）

- `DocEditorHost`：BlockNote 懒加载入口（约 1MB 只在打开编辑器时加载）。**两个实例**
  `<DocEditorHost mode="full" />` / `<DocEditorHost mode="peek" />` 同时挂载，但只有
  `editorMode === mode` 的那个渲染：
  - `full`：挂在**设备框层**（全屏模态，`z-[70]`、`aria-modal`），日志流里的 v6 白纸编辑器；
  - `peek`：挂在 **`main` 内**（`z-10`、无全屏遮罩 / 无 `aria-modal`）——
    平板右侧分栏宽度 `w-[max(44%,360px)]`，与 `main` 的 `pr-[max(44%,360px)]` **完全一致**
    （不再是两个独立的 44%/min-w 计算，避免 min-width 溢出把画布盖住）；
    手机从底部升起、顶部留 **40px** 画布预览窗口（v3.2 从 48 压缩：peek 不再叠 `pt-safe`、
    header 44px、正文区 `pt-3`；这 40px 相对 `main`，露出的是**真画布**；
    QA 实测 peek frame → 标题：手机 **70px**、平板 **57px**，标题顶部 y 较 v3.1 减少 **28 / 32px**）；
    下拉抓手行 12px（36px 抓条），最多拉低约 45% 宿主高度，松手回弹。
  - 每个 active host 额外注册 capture 阶段 Esc 监听：BlockNote chunk 还在加载 / 加载失败时
    Esc 也能关闭编辑器（flush 保存路径不变）；`DocEditorSheet({ cardId, peek? })` 的
    `peek` 只改外观（header 返回图标 `chevronDown`），保存状态 / 撤销 / 重做 / 分享 / 目录与 full 一致；
    **header 中间只留保存状态点 + 文案，字数已移到标题下方元信息行**（v3.2 右侧追加「分享 / 导出」按钮）。
- **标题行 = 文档第一个 H1（纯前端，不改 schema）**：
  - 白纸顶部一行 Notion 式标题输入框（`data-doc-title`，24px 无边框，placeholder「标题」）；
  - 数据上读写的就是文档第一个 `heading(level:1)` 块：没有 H1 的旧卡片第一次输入标题时自动在
    文档头插入 H1；在正文里直接编辑这个 H1 会同步回标题输入框；标题行回车把光标送进正文
    （没有正文就先建空段落）；
  - H1 块在编辑器正文里被 `editor.css` 隐藏，避免与标题输入框重复；读态 / Markdown 复制 / 导出 /
    目录仍按普通 H1 处理；**`NotePayload` 不新增 `title` 字段**（schema v5 不变）。
- **元信息行**（标题下方，v3.2 改）：`创建 11月18日 09:20 · 修改 11月19日 14:22 · 93 字` ·
  主库下拉（点击 `openLibraryPopover(cardId, x, y)`，复用全局 `LibraryPopover`；编辑器不提供归属操作）·
  `位于 {mountedLocations}`（该卡被投影的视图）。创建与修改相差 < 60s 时只显示「创建于 …」；
  完整时间在 `title` 里（`data-doc-created` / `data-doc-updated` 供验收定位）。
- **粘贴（v3.2）**：编辑器容器**捕获阶段**拦 `paste`——
  - 剪贴板带图片文件 → 走图片串行队列插入（原生失败会留空文件块，所以自己处理）；
  - 多行纯文本且 `text/html` 没有真正的块级标签（Android 剪贴板常见空壳）→
    `editor.tryParseMarkdownToBlocks(text)` 解析成块插到当前选区（有选区先删）；
    单行纯文本 / 有块级 HTML 的富文本 / 代码块 / 表格内粘贴 → 一律放行给 BlockNote 原生。
- **图片插入与显示宽度（v3.2）**：
  - 插入是**串行队列**（`imageQueueRef`）：上一批没处理完时再选 / 再粘贴会排队，不再静默丢弃；
    逐张失败逐条提示（`reportError`），一张失败不阻断其余；
  - HEIC / HEIF 原生解不开时懒加载 `heic2any`（动态 chunk 1.35MB）转 JPEG 再走压缩链路；
    失败文案区分「转换组件没加载」与「转换失败」，都给"系统相册导出 JPEG"的可操作建议；
  - 显示宽度 **120–720**（步长 20；四档 180 / 300 / 480 / 720）；`ImageActionSheet` 是滑条 + 四档 +
    实时「宽 × 高」；编辑器内点选图片后右下角出现 26px 拖拽手柄（`data-image-resize-handle`，
    `role="slider"`），拖动只改 DOM 预览、松手 `updateBlock({ previewWidth })` + 自动保存一次；
    读态 `RichText` 用 `max-width: previewWidth` 尊重同一宽度。
- **空文档判定包含标题**：标题就是 H1 块，`docHasContent({ version: 1, blocks })` 基于整份文档判断
  （只有空标题 + 空正文才算空）；关闭时按同一判定提示不保存，底部草稿空卡自动撤掉。
- 打开路径：日志流卡片 → `full`；白板 / 导图 / 看板 / 卡片仓卡片 → `peek`；
  底部「放大写」→ 先落一张草稿卡再 `full` 打开（关闭时若仍为空文档就撤掉，不留空记录）。
- 编辑器内部：BlockNote 0.57 + 自定义 `callout` / `status` 块；标题输入与正文编辑走同一条
  自动保存管线（650ms 防抖，返回 / ⌘S / 切后台立即 flush）；表格就地编辑 / 插入面板 /
  目录 / 撤销重做与 `docs/EDITOR.md` 一致。

### 7.6 Sheets / Popovers（全部读 `state.ui`）

> 所有 Sheet 统一由 `Sheet` 组件提供：`animate-mask-in` 遮罩 + `animate-sheet-in` 上滑（26px + 0.988
> 缩放入场）、焦点陷阱（打开记住触发元素、Tab 在层内循环、关闭归还焦点）与 Esc 关闭；
> 组件条件渲染、关闭即卸载，不做退场动画。v3：抓手区还能**跟手下拉关闭**（96px / 0.45px/ms）；
> **v3.2：抓手区向上拖 > 64px 松手触发可选 `onExpand`**（随手记 → 带着草稿进完整编辑器），
> 向下关闭逻辑不变。

| 组件 | ui 键 | 标题 / 行为 |
| --- | --- | --- |
| **`ShareSheet`（v3.2 新建）** | `share: ShareScope \| null` | 分享 / 导出 / 导入面板：按 scope（card / view / library / data）换动作组；卡片支持复制文字 / Markdown / 系统分享 / 分享为图片（1080 PNG）/ 打印存 PDF / 下载 .md；视图 / 主库支持结构化 Markdown / 大纲 / 打印；数据面板支持完整 JSON 备份 / 全部 Markdown / 导入 Markdown（`# 标题` 切卡）/ 导入 JSON（面板内二次确认、整库替换）。细节见 `docs/DESIGN.md` §7.6 |
| `LibraryPopover` | `libraryPopover` | v8 轻量主库切换：编辑器元信息行的「主库下拉」在锚点下方弹出（`openLibraryPopover(cardId, x, y)`），列出全部主库（当前打勾、系统库「暂存」标），底部「新建主库…」 |
| `MoveLibrarySheet` | `movingCardId` / `movingBulk` | 「设置唯一主库归属」/「批量归入主库（N 张）」；平铺全部主库；底部「新建主库并归入」（批量一次提交、一个撤销点） |
| `MountViewSheet` | `mountingCardId` | 「挂载到整理视图」；横滑库 tab；已挂载点击移出；跨库行带「↗ 跨库引用」 |
| `BulkMountSheet` | `mountSheetOpen` | v8 多选工具栏出口：「挂载到视图」；列出全部主库的全部视图，标记已选卡片里已挂载数量 |
| `NewLibrarySheet` | `newLibraryOpen` / `newLibraryMoveSelected` | 「新建主库」；`moveSelected` 时提示把已选中的 N 张卡归入 |
| `NewViewSheet` | `newViewOpen` | 「在「{库名}」新建整理视图」；类型三选一（自由白板 / 思维导图 / 多列看板 + 一句描述） |
| `RenameNodeSheet` | `renamingItemId` | 「编辑导图分支名称」；非根显示危险区「删除这个分支」（二次点击确认，不用 `window.confirm`） |
| `AiSheet` | `aiSheetOpen` / `aiRunning` | AI 工匠（框选卡片 + 指令 → 对比表文档 / 交互卡，带血统） |
| `SettingsSheet` | `settingsOpen` | v3：一行数据概览 / 主库管理（含视图删除）/ AI 工匠 / 数据管理（导出 / 恢复演示 / 清空）/ 存储状态 / 关于；**v3.2 新增「字体」分段（跟随系统 / 晶体字体，写 `prefs.fontMode`）与数据管理的「导出 / 分享…」「导入…」入口（先关设置再 `openShare({})`，避免两个 Sheet 抢 Esc）** |
| `CaptureSheet` | `captureSheetOpen` | 手机「随手记」书写面：v3 `bare` Sheet（无标题栏、可跟手下拉关闭）+ `CaptureBar` 无边框纸面（17px）+ 一组 `AI 工匠 / 放大写 / 记下` 动作；记下后不关抽屉、内联「已记下」并保持焦点；**v3.2：`maxHeight 94%`、`onExpand={openComposer}`、Enter 换行 / ⌘Ctrl+Enter 记下** |
| ~~`LibrarySwitcherSheet`~~ | ~~`librarySwitcherOpen`~~ | **v3 已删除**：主库切换由「知识库根页」承担（`ui.librarySwitcherOpen` 状态仅为兼容保留） |
| `SearchPalette` | `searchOpen` | ⌘K / 放大镜：卡片（可带视图落点）/ 主库 / 视图 / 分支 |

### 7.7 其它入口组件

```tsx
export function Sidebar(props: { variant: 'docked' | 'drawer' }): JSX.Element   // 228px / 手机抽屉 min(78vw, 272px)
export function CaptureBar(): JSX.Element   // v2.3：随手记抽屉的整块书写面（无 variant，只在这里用）
export function SearchPalette(): JSX.Element
export function SettingsSheet(): JSX.Element
export function ShareSheet(): JSX.Element   // v3.2：分享 / 导入导出面板（读 ui.share）
export function MemoHeatmap(): JSX.Element
export function AiSheet(): JSX.Element
export function DetachedWidget(): JSX.Element
export function CardShelf(): JSX.Element
export function LibraryPopover(): JSX.Element
```

- **Sidebar（v8 双核导航）**：品牌头 + 搜索 + `<MemoHeatmap />` + **v3.2「标签」区（最多 6 个高频
  `#标签` + 次数，点击 `setTagFilter(tag)` + `openAllStream()`，再点同一标签取消；没有标签时整块不渲染）**
  + 「日志流」（进入 all_stream；分段开关在 Header；徽标显示全库记录数 / 待归库数）+
  「我的库 (N)」（展开箭头 + icon + 标题 + 卡片数；展开后「全部卡片」+ 各视图子项：类型 icon +
  标题 + 类型小字）+ 底部存储状态（保存中 / 写入失败重试 / 未持久化）。展开状态是组件本地 state
  （不进 IndexedDB）；系统库不在「我的库」重复出现；`aria-current` / `aria-expanded` / `aria-label` 必须齐。
- **CaptureBar（v3.2 改键位）**：单一变体；原生 textarea（提交后保持焦点）；**Enter = 换行、
  `⌘/Ctrl + Enter` = 记下**（不再用 Enter 提交）；输入法 `isComposing` 保护；底部提示
  「Enter 换行 · ⌘/Ctrl+Enter 记下」；右侧放大 → `openComposer`。
- **SearchPalette**：⌘K / 放大镜唤起；四类结果落点遵循"内容先于位置"：卡片有视图落点 → `openView`
  + 导图 `selectViewNode`；否则进主库流；主库 / 视图 / 分支直接打开对应位置；
  ↑↓ 选择、Enter 打开、Esc 关闭；空查询显示「最近编辑」+ 主库 chips。
- **SettingsSheet**：数据概览 7 指标（卡片 / 主库 / 视图 / 视图项 / 未归类 / AI 卡 / 活跃天数）+
  **字体（v3.2：跟随系统 / 晶体字体分段）** + 主库管理（改名 / 删除主库 / 展开删视图，危险操作二次确认）+
  AI 工匠（本地 / DeepSeek）+ 数据管理（导出 / 分享… / 导入… / 导出 JSON（剔除 API Key；blob 延迟 1s 回收）/
  恢复演示数据 / 清空全部）+ 存储状态 + 关于。
- **MemoHeatmap**：12 周热力图，点日期 → `setSelectedDateFilter(day)`（同时切 all_stream），再点取消。

## 8. 视觉规则（必须遵守）

**底色是暖纸，不是纯白 App。** 主色靛蓝只用于「主操作 / 选中 / AI / 跨库引用」；
玉绿只表示「记录活动度 / 成功 / 已保存」；琥珀只表示「未归类 / 待整理」；玫红只表示「危险 / 失败」；
白板 Section 的 5 个低饱和色板（slate / indigo / emerald / amber / rose）只映射 token，不承载语义。

```
bg-paper #FAF9F6        bg-surface #FFFFFF        bg-paper-deep #F5F4EF      bg-stage #E7E4DC
border-line #E6E4DD     border-line-soft #EFEDE7  border-line-strong #D8D4C9
text-ink-900/700/500/400
text-accent-600 #4F46E5 text-jade-600 #059669     text-amber-700 #B45309     text-rose-600 #E11D48
rounded-lg / xl / 2xl / rounded-sheet(28) / rounded-frame(38)
shadow-hairline / shadow-card / shadow-float / shadow-sheet / shadow-frame
text-micro(11) / text-caption(12) / text-body(14) / text-body-lg(15) / text-title(16) / text-headline(18) / text-display(21) / text-read(17)
font-sans / font-mono（v3.2 双模式：system = 系统 UI 字体 + ui-monospace，默认；crystal = Inter Variable + JetBrains Mono）
```

（token 以 `src/styles/app.css` 的 `@theme` 为准。v3.2 的字体双栈写在 `@theme` 之后的
`:root[data-font='system']` / `:root[data-font='crystal']` 覆盖块里，切换即时生效、不用刷新。）

- **禁止**写死十六进制颜色或 Tailwind 默认色板（`text-slate-600` 之类）；一律用 token；
- 可点元素加 `press`（active 缩放 0.97）；触控目标 ≥32px（主按钮 ≥36px）；
- 中文文案优先，短句、动词开头；不用感叹号、不卖萌；
- 数字与时间统一 `font-mono tabular-nums`（两种字体模式都保留等宽数字）；
- **字体模式（v3.2）**：`prefs.fontMode ?? 'system'` → `<html data-font>`；`system` 用系统 UI 字体栈
  （`system-ui / -apple-system / Segoe UI / PingFang SC / Microsoft YaHei / Noto Sans SC`，
  mono = `ui-monospace / SF Mono / Cascadia Mono / Roboto Mono`），`crystal` 用打包的
  Inter Variable + JetBrains Mono。组件里**不要**直接写字体名——一律用 `font-sans` / `font-mono`。
- 动效（v2.1）：旧 `animate-sheet-up / pop-in / fade-in / toast-in / drawer-in / pulse-dot` 保留不变；
  新增 `animate-view-in`（210ms 淡入 + 5px 上移 + 0.99 缩放）、`animate-list-item`（180ms）、
  `animate-fade-slide`（200ms）、`animate-sheet-in`（280ms）、`animate-mask-in`（240ms）、
  `animate-pop-in-strong`（220ms）、`animate-highlight-pulse`（380ms 内描边脉冲；看板落点状态保持 420ms）。
  keyframes / `@utility` 只在 `app.css` 定义，统一 `--ease-out-soft = cubic-bezier(0.16, 1, 0.3, 1)`，
  时长 160–320ms、只播一次、只用 transform / opacity / box-shadow；stagger 延迟只在
  `prefers-reduced-motion: no-preference` 下生效，reduced-motion 由全局规则静默。
  **不要在组件里自造 keyframes / animation。**
- **v3.2 侧栏抽屉**：`animate-drawer-in`（240ms）只跑 transform；`MobileDrawer` 内部 260ms 计时器
  落定后才挂 `backdrop-blur-[16px]` + `bg-paper/88` + 阴影；入场期间纯色 `bg-paper/97`、不挂任何
  `backdrop-filter`；面板加 `drawer-panel` utility（`will-change: transform; contain: layout paint;`）。
- 不弹 `window.confirm / alert`：危险操作 = 按钮文案变化 + 二次点击（3 秒自动复原）/ 可撤销 Toast；
  分享面板里的「导入 JSON」二次确认也在面板内做（`role="alertdialog"`），不用系统弹窗。
- 画布手势：`touch-action: none` 只加在画布 / 卡片上，胶囊条与抽屉保持原生滚动；
  拖拽阈值 3px、长按 350ms、视口落盘 **白板 1.5s / 导图 1.2s** 是 v8 的固定手感参数，
  **v3.2 追加**：看板触摸拖动 = 横向 8px / 比例 0.75 或 **240ms 抬升**；导图叶子 8px 阈值 +
  350ms click 抑制；Sheet 上拉 64px；这些不要各画布各写一套。

| 宽度 | 形态（**v3.2 历史**；v9 已无侧栏，三栏底部导航在所有宽度常驻，画布 / 设置 / 编辑器隐藏底栏） |
| --- | --- |
| `<760px` | 手机：Header + 单列滚动 + 底部三格导航；侧栏是滑出抽屉（**`min(78vw, 272px)`**，落定后才毛玻璃）；卡片仓是底部 38% 抽屉；Side-Peek 顶部 40px |
| `≥760px`（`min-[760px]:`） | 平板：侧栏常驻 228px（可收起）；白板 / 导图满屏相机画布；卡片仓右侧 280px；Side-Peek 右侧 `max(44%,360px)` |
| `≥1024px`（`lg:`） | 桌面演示：舞台 + 深色设备框（375 / 414 / 820 三档切换），内部逻辑不变 |

安全区：外壳顶部 `pt-safe`，底部导航 / 编辑器 dock / 侧栏抽屉 `pb-safe`；滚动容器 `no-scrollbar`。
编辑器 dock 用 `window.visualViewport` 避让软键盘。

## 9. 验收清单（v9）

> 测试现状：`tests/` 已迁移 schema v5，**11 个测试文件 / 240 用例全绿**（v10 新增文件夹 ops / 迁移 /
> 选择器与看板多选用例；v9 新增 activeTab / captureTarget 用例）。
> `scripts/verify.mjs` 的 v10 验收：**59/59 PASS、9 张 v10 截图、运行期 JS 错误 0、退出码 0**
> （只列库的选库抽屉 / 库内文件夹 CRUD / 卡片左滑 / 看板拖动 / 我的跳卡片页 / 设置）。
> 历史 v3.2 脚本保留为 `scripts/verify-v32.mjs`（`pnpm verify:v32`），不参与当前验收。
> 类型检查口径：`pnpm check` 只修自己文件范围内的报错。

**领域 / 数据层**

- [ ] `SCHEMA_VERSION === 5`；`normalizeDb` 对 `{}, null, {foo}`、v1–v3 备份、v4 快照都能收敛成合法 v5
- [ ] `normalizeDb(normalizeDb(x))` 幂等（视图 config / viewItems 数量 / Section id 稳定）
- [ ] v4 快照：`clusterTag` 聚成 Section（卡片 `parentItemId` 指向、`clusterTag` 消失）、
      `edges` 升级成带 id 的 BoardEdge、`columns` 进 `config.columns`、旧字段从视图记录移除
- [ ] v1–v3 旧 maps / hubs / refs 链路仍产出主库 + 导图视图（根、绑定 targetBlockId、prefs 映射）
- [ ] 教程种子：🎓 新手教程 / 🧪 进阶演示 + 系统「未归类」；每个用户库 白板 / 导图 / 看板各 1，
      白板 3 分区、`config.edges` 带中文关系词、`config.viewport` 合法；导图 `mindmapCardScale`；
      新手看板第一列是待办列（`columnMeta` + 2 张 `doneAt` 完成卡）；「未归类」留 2 张教程碎片；
      置顶一张「从这里开始：3 分钟上手 Crystal」；`prefs.streamFilter='all'`
- [ ] `checkInvariants(seed)` / v4→v5 迁移结果均为空数组（Section / edges / viewport / columns /
      **columnMeta / mindmapCardScale / doneAt** 条款）
- [ ] 白板 Section 写操作：新建 / 改名 / 改色（可撤销）/ 拖动（子卡跟随）/ **resize（最小 220×140、
      pointerup 一次提交、可撤销）** / 删除（子卡散开、卡片与连线保留）
- [ ] 白板连线写操作：新建（幂等 / 防自环 / 锚点 / label 截断）、改 label / 锚点、删除；
      删卡 / 移出视图级联清线
- [ ] 视口写操作：白板 / 导图可写、zoom clamp 0.2–3、看板拒绝、无效值 no-op
- [ ] 视图互通：白板分区 → 导图骨架、导图一级分支 → 白板分区；自由卡 / 深层分支不迁移、每次新建视图
- [ ] `mountCardToView` 的 sectionId / x / y 落点；`moveBoardItemToSection` 归入 / 移出
- [ ] 选择器：`selectViewSections` / `selectBoardSections`（bounds 自动扩展）/ `selectUngroupedBoardItems` /
      `selectKanbanColumns`（config.columns；v3.2 返回 todo / doneCount）/ `selectCardLocations.sectionTitle`
- [ ] **v3.2 待办列**：`setKanbanColumnKind` 设 / 取消（取消清空该列 doneAt）；
      `toggleKanbanTodo` 只对待办列生效、不移动卡片；`addKanbanTodo` 造卡 + 挂列 + 排列首；
      `renameViewColumn` 同改 columns / columnMeta / 卡片 columnKey，重名 / 空名 no-op；
      `moveKanbanCard` 移出待办列清空 doneAt
- [ ] **v3.2 标签**：`extractHashtags` 吃中文 / 英文 / 数字 / `_` / `-`，不吃 `# 标题` / 纯数字 /
      HTML 实体；`selectCardTags` 从正文派生；`selectTagCounts` 计数排序；`cardMatchesTag` 叠加筛选
- [ ] **v3.2 导图**：`moveViewCardToNode` 同分支插入 / 跨分支追加 / 非法参数原样返回；
      `setMindmapCardScale` clamp 0.7–1.4、同值 no-op、持久化到 config
- [ ] **v3.2 迁移**：`normalizeDb` 保留 `columnMeta` / `doneAt` / `mindmapCardScale` /
      `fontMode` / `tagFilter`，非法值被清洗；不变量能识别非法值
- [ ] 坏数据不挡整库：悬空连线 / 非法锚点 / 空 Section 标题 / 越界尺寸 / 悬空父指针 / 非法 doneAt 都被收敛

**UI（v8 + v3.2）**

- [ ] 手机 390×844：无横向滚动、无被遮挡按钮；底部三格导航 + 抽屉可用
- [ ] 平板 820：侧栏常驻 + 三画布正常；桌面设备框三档可切；工具条显示 Crystal PKM v8
- [ ] **v3.2 字体**：设置页「字体」分段默认「跟随系统」；切「晶体字体」立即生效（`html[data-font]` 变化）、
      刷新后保持；不出现字体加载闪烁
- [ ] **v3.2 侧栏**：手机抽屉宽 `min(78vw, 272px)`；入场首帧 `data-drawer-settled="false"` 且面板无
      `backdrop-filter`，260ms 后变 true 并挂 16px 毛玻璃；遮罩无 blur
- [ ] **v3.2 随手记**：Enter 只换行；⌘/Ctrl+Enter 与「记下」按钮都能提交；提交后焦点留在输入框 +
      「已记下」；抓手上拉 > 64px 松手进入完整编辑器并带着草稿；Sheet 下拉关闭不回归
- [ ] **v3.2 卡面时间 / 标签**：卡面时间 = `updatedAt`（<60s 等价创建、跨天带日期）；
      `title` / 「•••」菜单底部保留创建 + 修改时间；卡面最多 2 个 `#标签`，点击进入标签筛选；
      日志流范围条下方出现标签胶囊（× 可清）；侧栏「标签」区最多 6 个、点击切流筛选；
      标签筛选与选库 / 日期叠加，空态可一键清除
- [ ] **v3.2 分享 / 导入导出**：卡片 / 视图 / 主库 / 数据四种 scope 的动作组正确；
      分享图片能生成 1080 宽 PNG（缩略预览 + 下载）；打印走隐藏容器（屏幕无残留）；
      导入 Markdown 后卡片数增加（按 `# 标题` 切卡）；导入 JSON 二次确认后整库替换、保留本机 AI Key
- [ ] **v3.2 图片**：HEIC/HEIF 能自动转 JPEG 插入（或给出可操作失败文案）；一次多选 / 连续插入走串行队列、
      逐张报告；图片尺寸面板 120–720 + 四档 180/300/480/720 + 实时宽高；
      编辑器内选中图片出现右下角手柄、拖动改宽（高等比）、松手保存一次
- [ ] 双核导航：日志流（全部记录 / 待归库分段、日期胶囊）↔ 空间库（**视图文件列表**：全部卡片 + 各视图行 +
      新建视图；视图内只留返回 + 标题 + `•••`，没有顶部 chip 一排）；
      切视图 / 回列表 / 回日志流会清多选与白板瞬态（`activeBoardItemId` / `edgeLabelEdit`），不会把旧白板的
      选中 / 关系词浮层带回来
- [ ] 零噪音卡片（v8.1 极简卡面）：卡面只有标题 / 摘要 / **v3.2 行内标签 + 最后编辑时刻**（**看板与导图
      叶子不显示日期**）；AI / 跨库 / 未归类只是轻标识；
      右上角唯一常驻 `•••`；菜单含编辑 / 多选 / 复制 / **分享 / 导出** / 主库 / 挂载 / 移出 / 位于 / 分离 /
      AI 血统 / 删除，底部有创建 + 修改时间 · 字数；轻点卡片任意处开编辑器（流内 full / 空间内 peek），
      打开先停在阅读态、再点正文才出现光标；长按 350ms 进多选
- [ ] 卡片仓：三画布都能打开；平板右侧 / 手机底部形态（挂在 `main` 内：平板不遮 Header、
      手机不遮底部三键）；三态分段计数；轻点 + **立即落库** + 幽灵卡动画；手机抽屉里每张卡的「飞入」
      是整行按钮（不再把 + 压在标题上）；拖回卡片仓 / 落空会 Toast「已取消放置」且不落库；
      未归类卡放入真实主库视图自动归库且可撤销
- [ ] Side-Peek：两个 host 实例（full 在设备框层 / peek 在 `main` 内）；白板 / 导图 / 看板 /
      卡片仓打开为伴随编辑器；平板右侧分栏宽度与 main 的 `pr-[max(44%,360px)]` 完全一致、画布不被盖住；
      手机顶部 40px 露出真画布 + 下拉对照；一次 Esc 只关编辑器（不会同时清白板选中）；首屏仍走 full
- [ ] 白板（v8.1 + v2.3）：相机平移 / 缩放 / 适配全图；**双指捏合缩放 / 双指平移**（第二根手指接管单指会话）；
      视口 **1.5s** 停顿落盘、刷新后保持；Section 拖动 /
      双击改名 / 改色 / resize / 删除 / 瞬移胶囊；**Shift+空白拖动框选（或「框选」toggle）**、
      拖拽 6px 内对齐吸附 + 1px 靛蓝参考线、双击空白开卡片仓；卡片磁吸归组与拖出；
      卡片 / 分区快速拖动不断触；从哪个锚点拉线就记 `fromAnchor`；Handle 拉线 + 关系词编辑 / 删除；
      重复连线有提示；手机右上工具条收成图标、触屏锚点热区 28px
- [ ] 导图：满屏画布 + 点阵随相机移动 + 内联叶子（196×96 基准，**不显示日期**，点击叶子开 Side-Peek）；
      **双指捏合 / 双指平移**；视口 **1.2s** 停顿落盘、刷新后保持；选中分支底部单行动作条（手机横滑）；
      折叠时子分支 + 叶子一起收起；卡片仓拖到分支 / 叶子正确归组
- [ ] **v3.2 导图叶子拖动与比例**：8px 阈值内仍是点按开 Side-Peek；跨分支拖 / 同分支插到指定叶子前都生效；
      拖拽期间相机不动、目标分支高亮、结束后不误开编辑器；右上「卡片」滑条 70%–140% 实时重排、
      400ms 后持久化、刷新 / 切回视图保持
- [ ] 看板：三列默认 / 加列 / **拖动卡片换列**（幽灵卡 + 目标列高亮 + 边缘自动横移；没有「移至」按钮）/
      卡片仓拖到列；卡片不显示时间；列定义来自 config.columns；入场 stagger 与
      换列描边脉冲不阻塞操作
- [ ] **v3.2 看板待办列**：列菜单可重命名 / 设为待办列（或取消）/ 删除列；待办列列头显示
      `N 待办 · M 已完成` + 进度条；卡片勾选后划线置灰、留在原位、计数实时变；
      列底 `+ 添加待办…` Enter 能加（空提交 no-op）
- [ ] **v3.2 看板触摸拖动**：CDP 触摸（390×844）下横向拖 / 斜向拖 / 长按 240ms 后纵向拖都能换列；
      拖拽期间列内纵向滚动不抢手势；桌面鼠标拖动仍可用；拖完不误开编辑器
- [ ] 批量整理：多选 → 归入主库 / 挂载到视图 / AI 工匠 / 删除；一次提交、一个撤销点；
      批量删除只清被删卡相关的浮层目标（不会误关正在编辑的其他卡）
- [ ] 编辑器：标题行 = 文档首个 H1（输入 / 插入 / 与正文 H1 同步 / 回车进正文）；元信息行含
      **创建 + 修改时间** · 字数 · 主库下拉 · 位于；header 不再显示字数、右侧有「分享 / 导出」；
      peek 顶部 40px / header 44px；空文档判定包含标题；打开 / 自动保存 / 刷新后内容还在；
      空文档不覆盖旧内容；表格就地编辑；目录 / 撤销重做
- [ ] **v3.2 编辑器输入**：粘贴多行纯文本按块（段落 / 列表 / 待办）插入；粘贴图片走串行队列；
      代码块 / 表格内粘贴保留原文；富文本 HTML 粘贴仍保留格式
- [ ] 归库 / 删主库 / 删视图 / 删分支 / 删卡片后：卡片不丢、级联正确、Toast 可撤销
- [ ] 刷新 / 重启后导航、视图、视口、Section、待办完成态、叶片比例、字体模式全部保持；
      清空后刷新不回装种子
- [ ] 旧数据（v3 / v4 备份）装载后自动变成 v5 形状，不出现旧形态分支；缺少 v3.2 字段的旧快照
      按缺省值工作（字体跟随系统 / 无标签筛选 / 无待办列 / 比例 1）
- [x] 单测：**11 文件 232 用例全绿**；浏览器 verify：**212 PASS / 0 FAIL / 0 SKIP、31 张截图、JS 错误 0**、
      耗时约 124.5s（手机 390×844 / 平板 820 / 桌面 1440 无横向溢出）
- [ ] 所有可点元素有 `aria-label` 或可见文字；弹层 Esc / 遮罩可关；无 `window.confirm` / `alert`
- [ ] 无写死颜色 / 未经讨论的新依赖（v3.2 放行 `heic2any` + `@capacitor/share` +
      `@capacitor/filesystem`，其余仍要先确认）；空状态不是一片空白（用 `<EmptyState>` 给动作）
- [ ] 中文注释说明"为什么"，不是复述代码

## 10. 附录：v4 → v5 API / 字段对照

| v4 | v5 | 说明 |
| --- | --- | --- |
| `view.edges: ViewEdge[]`（`{from,to}`） | `view.config.edges: BoardEdge[]`；`viewEdges(view)` | id / 锚点 / 关系词；旧字段只读兼容 |
| `view.columns: string[]` | `view.config.columns`；`viewColumns(view)` | 空数组不写 config，读取回落默认三列 |
| `addViewEdge` / `removeViewEdge`（仅 ops 兼容包装） | `addBoardEdge` / `updateBoardEdge` / `removeBoardEdge` | ops 层旧签名保留给旧调用 / 测试；**store 已不再暴露 `addViewEdge` action**，UI 一律走 `addBoardEdge`（store 透传拉线起点 `fromAnchor`；`toAnchor` 缺省渲染 right→left） |
| `card.clusterTag` | `ViewSectionItem` + 卡片 `parentItemId` | v5 装载迁移；新代码不再读写 clusterTag |
| `ViewEdge`（类型） | `BoardEdge` + `BoardAnchor` | `ViewEdge` 仅作为旧数据形状保留 |
| 无 | `ViewConfig` / `patchViewConfig` / `setViewViewport` | 视图配置收口；`viewport` 白板 1.5s / 导图 1.2s 停顿落盘，两画布都恢复 |
| 无 | `ViewSectionItem` / `createBoardSection` / `renameBoardSection` / `updateBoardSection` / `moveBoardSectionTo` / `deleteBoardSection` / `moveBoardItemToSection` | 白板分区 |
| 无 | `createMindmapSkeletonFromBoard` / `flattenMindmapToBoard` | Section ⇄ Node 互通（生成新视图） |
| `mountCardToView` options（parentItemId / columnKey / posX / posY） | 新增 `sectionId` / `x` / `y`（ops 层完整支持；**store 的 `AppActions.mountCardToView` 类型只暴露 `parentItemId` / `columnKey`**，白板分区落点走 `moveBoardItemToSection` / `dropCardFromShelf`） | |
| 无 | `selectViewSections` / `selectBoardSections` / `selectUngroupedBoardItems`；`CardViewLocation.sectionTitle` | 白板读派生 |
| `state.ui` 无 v8 字段 | `editorMode` / `cardShelf` / `libraryPopover` / `movingBulk` / `mountSheetOpen` / `edgeLabelEdit` / `activeBoardItemId` / `captureSheetOpen` / `librarySwitcherOpen` | 易失 UI 状态 |
| 无 | `startSelection` / `moveSelectedToLibrary` / `mountSelectedToView` / `deleteSelected`；Section / 连线 / 视口 / 卡片仓 / 互通 actions | store 写入口 |
| 无 | `setSelectedCards(cardIds)` / `resizeBoardSection(sectionId, width, height)` | v8.1 新增：白板框选一次提交选择集；Section resize（pointerup 一次、可撤销）；UiState 无新字段 |
| 无 | 极简卡面 + `•••` 菜单；编辑器标题行 = 首个 H1 + 元信息行；白板框选 / 对齐 / resize / 双击加卡 | 本轮 UI 减负与白板增强，**纯 UI、不改 schema** |
| 无 | `prefs.streamFilter` | 日志流分段 |
| 无 | `prefs.libraryHome` | v2.3：空间库停在「视图文件列表」的浏览位置（缺省 false = 进库直接看视图 / 全部卡片） |
| 无 | `usePinchZoom`（白板 / 导图共用）；`openLibraryHome` / `openLibraryCards` | v2.3：双指捏合 + 双指平移；知识库列表导航；`CardView.showDate` / `CardLeaf.showDate` 隐藏结构视图时间 |
| `layoutMindmap(nodes)` | `layoutMindmap(nodes, { cardCounts })`；`LayoutResult.leafSlots` | v8 内联叶子 196×96 / gap 10（不传 cardCounts 输出与旧版一致） |
| `SCHEMA_VERSION = 4` | `SCHEMA_VERSION = 5` | 装载自动迁移 |
| 无 | `docs/MODEL.md` §8 v4 → v5 迁移 | 迁移算法与宽松修复表 |
| `ViewPickerSheet` / `ui.viewPicker` / `ui.drawerExpanded` | 已删除（v8 清理） | 视图内挑卡改走 `CardShelf` / `MountViewSheet` / `BulkMountSheet`；导图不再有分支抽屉 |
| `NavMode = 'all_stream' \| 'library'` | `NavMode = 'all_stream' \| 'libraries' \| 'library'`；`ViewModel.libraryRoot`；`openLibraries()` | v3：知识库根页（所有主库）成为「库」的第一落点；`prefs.navMode` 装载时接受 `libraries`（migrate 已同步） |
| `LibrarySwitcherSheet`（UI） | 已删除 | v3：主库切换由知识库根页承担；`setLibrarySwitcherOpen` 仅为兼容保留 |
| `CardView` 日期胶囊 / 列表 `N 条` / 列表底部说明 | 时刻右对齐（`showDate`）；无计数 / 无说明行 | v3：信息减负（纯 UI） |
| 弹层只能点遮罩 / Esc 关闭 | `Sheet` 抓手区跟手下拉关闭（`bare` 形态无 header）；**v3.2 `onExpand` 上拉** | v3：`Sheet.tsx` 内部手势，不改 props 契约（新增可选 `bare`）；v3.2 再加可选 `onExpand` |
| 编辑器标题行 = 首个 H1 | 首个**标题块**（H1–H6）；元信息行 `· 在 N 个视图里`；**v3.2 改为创建 + 修改时间** | v3：`getTitleBlock` 放宽 + `editor.css` 隐藏首块规则放宽；v3.2 元信息行 / 菜单底部保留双时间 |
| 版本 `v1.3.0` | 文档口径 **v3.2.0**；`package.json` / 设置页「关于」/ Android `versionName 3.2.0` / `versionCode 9` 三处已对齐 | schema 仍 v5；发布步骤与模型变化分开 |
| `tests/` 仍 v4 口径 | `tests/` 已迁移 schema v5：**11 文件 232 用例全绿**；`pnpm verify`：**212 PASS / 31 截图**（源码冻结版） | 单测 + 浏览器验收都以 v5 为准 |

### 10.1 v3.2 增量对照（schema v5 不变，纯加字段 / 加 API）

| v3.1 | v3.2 | 说明 |
| --- | --- | --- |
| 无 | `ViewConfig.columnMeta?: Record<string, KanbanColumnMeta>` | 看板待办列；`KANBAN_TODO_KIND = 'todo'` |
| 无 | `ViewCardItem.doneAt?: number` | 待办完成时刻（毫秒）；非待办列 / 取消待办列时清空 |
| 无 | `ViewConfig.mindmapCardScale?: number` | 导图叶片比例 0.7–1.4；`mindmapCardScaleOf` clamp |
| 无 | `Prefs.fontMode?: 'system' \| 'crystal'` / `Prefs.tagFilter?: string \| null` | 字体模式 / 标签筛选 |
| 无 | `ops.setKanbanColumnKind` / `toggleKanbanTodo` / `addKanbanTodo` / `renameViewColumn` | 看板待办列写操作 |
| 无 | `ops.moveViewCardToNode` / `setMindmapCardScale` | 导图叶片移动 / 显示比例 |
| 无 | `selectors.extractHashtags` / `selectCardTags` / `selectTagCounts` / `cardMatchesTag` | 行内标签（从正文派生，不落库） |
| `selectKanbanColumns` 返回 `{ key, items }` | 追加 `todo` / `doneCount`（`KanbanColumnGroup`） | 向后兼容的结构扩展 |
| `CardView` 无 todo props | `todo?: { done: boolean }` / `onToggleTodo?: () => void` | 只有看板待办列会传 |
| 无 | `UiState.share: ShareScope \| null`；`openShare` / `closeShare` / `importMarkdown` / `restoreBackup` | 分享 / 导入导出面板 |
| 无 | `setFontMode` / `setTagFilter` | 字体与标签筛选的 store 入口 |
| 无（v3.1 为小图 / 大图两档） | `IMAGE_PREVIEW_WIDTH_MIN/MAX/STEP` + 四档 180/300/480/720 + `clampImagePreviewWidth` | 图片显示宽度 120–720（`src/lib/image.ts`） |
| 无 | `src/components/ShareSheet.tsx` / `src/lib/share.ts` / `src/lib/image.ts`（HEIC 分支） | v3.2 新模块；原生壳用 `@capacitor/share` + `@capacitor/filesystem` |
| 无（seed 为旧演示主库） | 教程种子（🎓 新手教程 / 🧪 进阶演示 / 未归类） | 内容换新，结构与 schema 不变 |

> 本轮 v3.2 没有 schema 变更：`SCHEMA_VERSION` 仍为 5、`NotePayload` 未加字段；新增的
> `columnMeta` / `doneAt` / `mindmapCardScale` / `fontMode` / `tagFilter` 全部是可选字段，
> 旧快照缺省即可用；迁移只做「保留 + 清洗」。详见 `docs/MODEL.md` §2.3 / §2.7 / §2.9 / §8.4。
