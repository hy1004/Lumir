# MODEL · 数据模型（v10 / schema v5）

> 一句话：v5 沿用 v4 的「**主库唯一归属 + 视图多态投影**」四表模型——
> **卡片（cards）**是内容原子，每张卡恰好归属一个**主库（libraries）**；
> **视图（views）**是主库之下的投影（导图 / 白板 / 看板），**视图项（viewItems）**是一条投影：
> 导图分支（`node`）、卡片挂载（`card`）或白板分区框（`section`，v5 新增）。
> **绑定（bindings）**不变（交互卡 ↔ 文档里的表格块）。
>
> **v3.3（2026-12-01）PDF 视图 + 手写墨迹（schema 仍为 v5，IndexedDB 物理库升级至 v3）**：
> - `ViewType` 新增第 4 种形态 `'pdf'`（PDF 阅读与批注空间），`ViewConfig` 新增可选 `pdf?: PdfViewConfig`
>   （`assetId / fileName / fileSize? / pageCount / currentPage?`），`ViewCardItem` 新增可选页码与页内归一化锚点
>   `page?: number` 与 `anchorRect?: PdfAnchorRect`；
> - `RichBlock` 新增 `'ink'` 手写画布块（`props: { strokes, width, height, caption }`），支持作为独立内容块沉淀进卡片流；
> - **物理库升级到 IndexedDB v3（`DB_VERSION = 3`）**：新增两个**旁路仓库** `assets`（PDF 二进制 ArrayBuffer）
>   与 `annotations`（按 `${viewId}#${page}` 存储 PDF 逐页荧光笔/手写涂鸦，及 `page = 0` 的白板自由墨迹层），
>   **脱离 `replaceAll` 全量事务**，保证主库快照依旧轻快原子落盘；
> - 分层约定：**PDF = 视图；零碎涂鸦 = 视图墨迹层（旁路仓，不污染卡片流）；成块手写便签 / 框选摘录 = 挂载在 PDF 页上的正式 `NoteCard`**。
>
> **v10（2026-11-21）同样没有动 schema 版本**：仍是 **schema v5**、物理库仍是 v2。
> 新增可选 `Library.folders`（库内文件夹：id / title / sortOrder / 时间戳）与 `Card.folderId`
> （必须指向同一主库的文件夹），以及 `Prefs.activeFolderId`（卡片页当前文件夹）。文件夹随 Library 记录
> 持久化，**不新增表、不改物理库版本**；换库 / 删文件夹时清空 `folderId`，迁移与不变量都会拦住悬空引用。
> 文件夹只有一层，只给卡片分组；**视图仍然只属于主库，不参与文件夹**。
>
> **v3.2（2026-11-20）没有动 schema 版本**：仍是 **schema v5**、物理库仍是 v2。
> 变化全是**纯增量可选字段**——`ViewConfig.columnMeta`（看板待办列）、`ViewConfig.mindmapCardScale`
> （导图叶片比例）、`ViewCardItem.doneAt`（待办完成时刻）、`Prefs.fontMode` / `Prefs.tagFilter`；
> 没有新表、没有破坏性迁移，旧快照 / 旧备份装载后原样可用。行内 `#标签` **不进数据库**，
> 每次从正文派生（§2.9）。
>
> v5（Lumir / 原 Crystal PKM v8）的核心变化都在「空间 / 关系」这一层：
> 白板 `clusterTag` 升级成真正的 `section` 分区框；连线升级成带 id / 锚点 / 关系词的 `BoardEdge`；
> 连线、看板列、画布视口统一收进 `views.config`；`prefs` 增加日志流分段 `streamFilter`。
>
> 关键推论仍然是：**内容只有一份**。跨库、跨视图看到的都是同一张卡；改一处，所有视图同步。
>
> 本文对应代码事实源：`src/domain/types.ts`（`SCHEMA_VERSION = 5`）、`ops.ts`、`selectors.ts`、
> `invariants.ts`、`migrate.ts`、`src/app/store.tsx`。`docs/CONTRACT.md` 记录 API / UI 契约；
> 文中「v4 历史」只作对照，当前口径以 v5 各节为准。

## 1. 四表模型（v5 不变）

```
libraries  (主库：卡片的家，唯一归属)
   └─ views (视图：属于某个主库；config 里放 edges / columns / viewport)
        └─ viewItems (视图项：node 分支 / card 卡片投影 / section 白板分区)
cards      (卡片：note 文档卡 / interactive 交互卡；libraryId → libraries.id)
bindings   (交互卡 → 目标文档卡里的表格块；v3 语义不变)
prefs      (导航 / 日志流分段 / 界面偏好 / AI 设置)
```

```ts
// src/domain/types.ts（摘要，字段以此为准）
export const SCHEMA_VERSION = 5;

interface CrystalDb {
  schemaVersion: number;   // 5
  libraries: Library[];
  views: WorkspaceView[];  // v5：连线 / 列 / 视口在 view.config
  viewItems: ViewItem[];   // ViewNodeItem | ViewCardItem | ViewSectionItem
  cards: Card[];           // note / interactive；每张卡一个 libraryId
  bindings: CardBinding[];
  prefs: Prefs;            // v5：新增 streamFilter；v3.2：fontMode / tagFilter
}
```

- **四表不变**：v5 没有新增表，只在 `WorkspaceView` 上加 `config`、在视图项判别联合里加
  `ViewSectionItem`、在 `Prefs` 上加 `streamFilter`。
- **v3.2 纯增量**：`ViewConfig` 多两个可选键（`columnMeta` / `mindmapCardScale`）、
  `ViewCardItem` 多一个可选 `doneAt`、`Prefs` 多两个可选键（`fontMode` / `tagFilter`）。
  全部可选、全部有缺省，`schemaVersion` 保持 `5`，迁移只做"保留 + 清洗"（§8.4）。
- **空间 / 关系字段归位**（v5 的核心）：

| v4 位置 | v5 位置 | 备注 |
| --- | --- | --- |
| `view.edges: ViewEdge[]`（`{from,to}`） | `view.config.edges: BoardEdge[]` | 带 id / 锚点 / 关系词；旧字段只读兼容 |
| `view.columns: string[]` | `view.config.columns: string[]` | 看板列定义；空列不写，读取回落默认三列 |
| `viewItem.clusterTag: string` | `viewItem(itemKind:'section')` | 白板分区框；迁移后旧字段不再落盘 |
| 无 | `view.config.viewport` | 画布视口记忆（白板 / 导图） |
| 无 | `prefs.streamFilter` | 日志流分段：全部记录 / 待归库 |
| 无（v3.2） | `view.config.columnMeta` / `view.config.mindmapCardScale` | 看板待办列 / 导图叶片比例（§2.3） |
| 无（v3.2） | `viewItem.doneAt` / `prefs.fontMode` / `prefs.tagFilter` | 待办完成时刻 / 字体模式 / 标签筛选（§2.7、§2.9） |
| 无（v3.3） | `viewType:'pdf'` + `view.config.pdf` + `viewItem.page/anchorRect` | PDF 阅读视图与页码锚定卡片（二进制原件与零碎涂鸦存于旁路仓） |

- 物理存储升级为 **IndexedDB v3**（`src/data/repository.ts` 的 `DB_VERSION = 3`）：
  核心 6 仓库结构与 `replaceAll` 语义不变；新增独立旁路仓库 `assets`（PDF 二进制原件）与 `annotations`（视图墨迹层），
  按 id / `(viewId, page)` 增量读写，不参与核心全量事务（§9）。
- 旧数据（schema 3 / 4）在装载时经 `migrate.normalizeDb` 自动收敛到 v5（§8）。

## 2. 实体与字段

### 2.1 Library（主库，v4 → v5 不变）

```ts
interface Library {
  id: string;
  title: string;
  icon: string;          // emoji，新建时从 LIBRARY_ICONS 轮换
  isSystem?: boolean;    // 只有「未归类」为 true：不可删、不可改名
  sortOrder: string;     // 分数索引，决定侧栏顺序
  createdAt: number;
}
```

- 每张卡恰好一个 `libraryId`；**跨库不靠多归属，靠视图项软引用**。
- 新建主库默认同时造两个视图：白板「整理白板」+ 导图「知识导图」，导图根节点标题 = 主库名
  （`ops.createLibrary`）。
- 系统库 `UNCATEGORIZED_LIB_ID = 'lib_inbox'` 始终存在且排最前；新建卡默认暂存于此。
- v5 不变：主库图标轮换、排序键追加、系统库不可删改。

### 2.2 WorkspaceView（v5：配置收口）

```ts
interface WorkspaceView {
  id: string;
  libraryId: string;     // 视图属于哪个主库
  title: string;
  viewType: ViewType;    // 'mindmap' | 'board' | 'kanban'
  sortOrder: string;     // 同一主库内排序
  config?: ViewConfig;   // v5：edges / columns / viewport
  /** @deprecated v4 旧字段：装载时收进 config.edges，新代码不要再读写 */
  edges?: ViewEdge[];
  /** @deprecated v4 旧字段：装载时收进 config.columns，新代码不要再读写 */
  columns?: string[];
  createdAt: number;
  updatedAt: number;
}
```

- **每种视图只允许自己的 config 键**（不变量会点名）：

| 视图形态 | 允许的 config 键 | 说明 |
| --- | --- | --- |
| `mindmap` | `viewport` + `mindmapCardScale`（v3.2） | 画布视口记忆；叶片显示比例 0.7–1.4 |
| `board` | `edges` + `viewport` | `edges` 是连线数组（可为空）；`viewport` 可选 |
| `kanban` | `columns` + `columnMeta`（v3.2） | 列定义（有序、非空、不重复）；列元信息目前只有 `kind:'todo'` |

- 新建视图（`ops.createView` / `buildViewRecord`）：白板 `{ config: { edges: [] } }`；
  看板 `{ config: { columns: [...DEFAULT_KANBAN_COLUMNS] } }`（不预置待办列）；导图不带 config。
  `columnMeta` / `mindmapCardScale` 只在用户显式设置时写入。
- 读取统一走 `types` 的辅助函数，不要直接摸旧字段：
  - `viewEdges(view): BoardEdge[]`——读 `config.edges`，旧数据缺 config 时返回 `[]`；
  - `viewColumns(view): string[]`——读 `config.columns`，空 / 缺省回落默认三列
    `['待梳理','推进中','已沉淀']`。
- 旧字段 `edges` / `columns` **只读兼容**：装载迁移后从视图记录里移除；
  `ops.normalizeViewItems` / `migrate.normalizeView` 也会把残留旧字段收进 config 再删掉。
- 新建视图 title 为空时回落「知识导图 / 整理白板 / 整理看板」；`viewType` 未知回落 `mindmap`。

### 2.3 ViewConfig（v5 新增）

```ts
interface ViewConfig {
  /** 仅白板：连线集合 */
  edges?: BoardEdge[];
  /** 仅看板：列定义（有序、非空、不重复） */
  columns?: string[];
  /** 画布视口（白板 / 导图共用；坐标为画布世界坐标，zoom 为缩放倍率） */
  viewport?: { x: number; y: number; zoom: number };
  /** v3.2 仅看板：列级元信息，key = 列名（目前只有待办列） */
  columnMeta?: Record<string, KanbanColumnMeta>;
  /** v3.2 仅导图：叶片卡片显示比例（1 = 标准 196×96），0.7–1.4 */
  mindmapCardScale?: number;
}

/** v3.2 看板列元信息：kind 缺省 = 普通列 */
interface KanbanColumnMeta {
  /** 'todo' = 待办列：卡片显示勾选框、列头显示完成进度、列底可快速添加 */
  kind?: 'todo';
}
export const KANBAN_TODO_KIND = 'todo';
```

- **写操作**：`ops.patchViewConfig(db, viewId, patch)` 局部覆盖显式传入的键（浅拷贝数组 / 对象）；
  `ops.setViewViewport(db, viewId, viewport)` 只记画布视口（白板 / 导图；x / y / zoom 必须有限，
  zoom 收敛 0.2–3，无变化时返回原快照）。
- **看板待办列（v3.2）**：读写统一走 `types.ts` 的辅助函数，不要直接摸 `config.columnMeta`：
  - `isTodoColumn(view, columnKey)`——该列是不是待办列（`columnMeta[columnKey].kind === 'todo'`）；
  - `kanbanColumnMetaOf(view, columnKey)`——该列元信息，缺省返回 `{}`；
  - `ops.setKanbanColumnKind(db, viewId, columnKey, kind: 'todo' | null)`——设置 / 取消；
    取消时**同一次提交里清空该列所有卡片的 `doneAt`**（完成态只属于待办列，不能变成孤儿字段）；
  - 列名是唯一键：key 必须命中 `config.columns`，`columnMeta` 里不允许出现不存在的列。
- **看板完成态（v3.2）**：`ViewCardItem.doneAt` 是**待办列专属**的派生状态；
  - `ops.toggleKanbanTodo(db, itemId)` 勾选 / 取消（写入 `now()` / 删除 `doneAt`，不移动卡片）；
  - `ops.moveKanbanCard` 把卡**移到非待办列**时清空 `doneAt`；`setKanbanColumnKind(..., null)` 清空整列；
  - 取消待办列后再设回待办列，完成态**不会恢复**（数据已经清了，这是刻意的：完成态没有持久身份）。
- **导图叶片比例（v3.2）**：`MINDMAP_CARD_SCALE_MIN = 0.7` / `MAX = 1.4` / `DEFAULT = 1`；
  `mindmapCardScaleOf(view)` 读 config 并 clamp（缺省 / 非法 = 1）；
  `ops.setMindmapCardScale` 保留两位小数、同值 no-op；布局只缩放叶子槽位（§2.6），节点几何不变。
- **校验口径**（`invariants.ts` 与 `ops.normalizeViewConfig` / `migrate.ts` 用同一组数字）：
  - `edges` 若存在必须是数组；端点 / 去重 / 锚点 / 关系词规则见 §2.4；
  - `columns` 若存在必须非空、不重复、无空列名；空数组视为坏配置（读取侧回落默认三列；
    写在库里的空数组由 invariant 点名）；
  - `columnMeta` 若存在必须是对象、key 命中列、`kind` 只能是 `'todo'`；非看板不允许；
  - `mindmapCardScale` 若存在必须有限且 ∈ [0.7, 1.4]；非导图不允许；
  - `viewport` 只允许白板 / 导图；`x` / `y` / `zoom` 必须有限，`zoom ∈ [0.2, 3]`；
  - 非白板不允许非空 `edges`；非看板不允许非空 `columns`。
- 视口语义（白板 `BoardView` / 导图 `MindMapView` 共用）：`x/y` 是相机位移，
  `screen = world × zoom + (x, y)`；打开视图时若有 `config.viewport` 就恢复（zoom 收敛 0.2–3），
  否则 fit 内容。相机停顿后由 UI 调 `actions.saveViewport` 落盘：**白板 1.5s、导图 1.2s**；
  视口是浏览状态，**不压撤销栈**。

### 2.4 BoardEdge（v5 新增，白板连线）

```ts
type BoardAnchor = 'top' | 'right' | 'bottom' | 'left';

interface BoardEdge {
  id: string;
  fromItemId: string;    // ViewCardItem.id（不是 cardId）
  toItemId: string;      // ViewCardItem.id（不是 cardId）
  fromAnchor?: BoardAnchor;
  toAnchor?: BoardAnchor;
  label?: string;        // 关系词，如「导致」「验证」「依赖」
}
```

- 端点必须是**同一白板视图里的卡片项**（`ViewCardItem.id`）；不能自环；
  同一对端点（无序）只能有一条线——画布上一条线只画一次。
- `id` 在视图内唯一非空；写操作生成 `edge_` 前缀 id，迁移旧数据补确定性 `edg_` id。
- `fromAnchor / toAnchor` 只接受四边中点方位；缺省 = 由渲染层按几何自动选边。
- `label` trim 后最长 24 字；空串等价于「没有关系词」（不画气泡）。
- 写操作：
  - `ops.addBoardEdge(db, viewId, fromItemId, toItemId, { fromAnchor?, toAnchor?, label? })`：
    幂等（同无序对已存在返回原快照），跨库 / 跨视图端点直接拒绝；
  - `ops.updateBoardEdge(db, viewId, edgeId, patch)`：`label` 传 `null` / 空串 = 清除关系词；
  - `ops.removeBoardEdge(db, viewId, edgeId)`；
  - v4 兼容包装：`addViewEdge` / `removeViewEdge`（旧签名，内部转调新函数）。
- **级联**：删卡片 / 移出视图时，所有视图里引用被删 `ViewCardItem.id` 的连线一并删除；
  删 Section **不**删连线（连线只连卡片，卡片本身还留在白板上）。
- 渲染层（`BoardView`）：Handle-to-Handle 三次贝塞尔虚线，选中卡片时四边显示锚点，
  从锚点拖到另一张卡建立连线；连线中点常驻关系词胶囊，点开编辑（Enter 保存 / Esc 取消 /
  回收站删除整条线）。

### 2.5 ViewSectionItem（v5 正式启用，白板分区框）

```ts
type SectionColor = 'slate' | 'indigo' | 'emerald' | 'amber' | 'rose';
const SECTION_COLORS = ['slate', 'indigo', 'emerald', 'amber', 'rose'];

interface ViewSectionItem {
  id: string;
  viewId: string;
  itemKind: 'section';
  sortOrder: string;
  createdAt: number;
  updatedAt: number;
  title: string;
  posX: number;          // 画布世界坐标（>= 0）
  posY: number;          // 画布世界坐标（>= 0）
  width?: number;        // 默认 320，合法区间 160–2400
  height?: number;       // 默认 240，合法区间 80–2000
  color?: SectionColor;  // 默认 slate
  parentItemId?: null;   // Section 不参与父子层级（恒 null / 缺省）
}
```

- **只属于白板**：导图 / 看板里出现 `itemKind:'section'` 是不变量错误，装载时丢弃。
- **空间语义**：
  - `posX/posY` 与内部卡片一样是画布世界坐标；卡片通过 `parentItemId` 指向 Section；
  - 拖入即归组、拖出即散开（`ops.moveBoardItemToSection`）；拖动 Section 时**所有直属子卡按
    同一 delta 平移**，一次提交（`ops.moveBoardSectionTo`）；
  - 「边界随内容自动扩展」是**渲染层 / selector 的推导结果**，不写回数据库：
    `selectBoardSections` 返回 `bounds = Section 矩形 ∪ 子卡矩形 + SECTION_PADDING`；
  - 卡片保持自己的绝对坐标（不改成相对坐标），因此 Section 只是"框"，不是容器。
- **默认与边界**：`DEFAULT_SECTION_WIDTH = 320`、`DEFAULT_SECTION_HEIGHT = 240`
  （刚好放下两张紧凑卡）；`SECTION_PADDING = 16`、`SECTION_HEADER_HEIGHT = 32`；
  宽高写入库前 clamp 到 160–2400 / 80–2000；坐标 clamp 到 >= 0。
- **色板**：`SECTION_COLORS` 五个低饱和色，只映射设计 token，不承载语义
  （`slate 石板 / indigo 靛蓝 / emerald 翠绿 / amber 琥珀 / rose 玫瑰`）；默认 slate。
- **标题**：trim 后非空；空白标题在写操作 / 迁移里回落「新分区」。
- **写操作**（`ops`）：
  - `createBoardSection(db, { viewId, title, x, y, width?, height?, color? }) → { db, section }`
    （非白板返回 `section: null`）；
  - `renameBoardSection` / `updateBoardSection`（坐标 clamp、尺寸收敛、颜色必须命中色板）；
  - `moveBoardSectionTo(db, sectionId, x, y)`：Section + 直属子卡整体平移；
  - `resizeBoardSection`（store action）→ `updateBoardSection({ width, height })`：白板 UI 右下角手柄
    拖动只改本地预览，pointerup 一次提交（可撤销）；UI 下限 220×140，落库仍按 160–2400 / 80–2000 收敛；
  - `deleteBoardSection(db, sectionId)`：删 Section，直属子卡 `parentItemId → null`、
    **坐标保留**（卡片散开留在白板上，不删内容、不删连线）；
  - `moveBoardItemToSection(db, itemId, sectionId | null, x?, y?)`：归入 / 移出分区；
    `sectionId` 必须是同视图 Section，否则原样返回。
- 语义层的「整理即归库」在 **store**：未归类卡片放进真实主库的白板分区时，
  同一次提交里接着 `moveCardToLibrary`（领域层不越俎代庖）。
- **迁移来源**：v4 的 `ViewCardItem.clusterTag` 在装载时聚成 Section（§8.3.1）；
  v5 之后不再读写 `clusterTag`。

### 2.6 ViewNodeItem（导图分支；v8 展示升级为内联叶子）

```ts
interface ViewNodeItem {
  id: string;
  viewId: string;
  itemKind: 'node';
  parentItemId: string | null;  // 根为 null；每张导图恰好 1 个根
  title: string;
  isCollapsed?: boolean;
  sortOrder: string;
  createdAt: number;
  updatedAt: number;
}
```

- 层级只在节点上；卡片挂在节点上（`ViewCardItem.parentItemId`），不复制内容。
- 删除节点：子树删除、直属子 node 上提、子树里的卡片移出视图（卡片保留在主库）；根不可删。
- **v8 内联卡片叶子**（`src/domain/layout.ts`）：
  - 布局入参可选 `cardCounts: Map<nodeId, number>`；传了之后每个分支的直属卡片会排成
    「树上的叶子行」——宽 `LEAF_WIDTH = 196`、高 `LEAF_HEIGHT = 96`、间距 `LEAF_GAP = 10`，
    紧贴分支右侧、与子分支同列按列堆叠，输出 `leafSlots: Map<nodeId, LeafSlot[]>`
    （世界坐标槽位）；
  - 叶子卡与子分支一样参与"首末行中点"的居中计算，不同父节点的行块纵向不重叠；
  - 折叠节点时子分支 + 叶子卡一起隐藏；只有一个「有卡片、没有子分支」的分支也可以折叠；
    `LayoutNode.hasChildren` 表示"有可折叠内容"，`leafCount` 供角标；
  - **叶子卡不是新实体**：它仍然是一个 `ViewCardItem` 的渲染方式（点击 → Side-Peek 打开卡片），
    数据结构上卡片 `parentItemId` 仍指向分支节点；
  - 不传 `cardCounts` 时输出与 v7 逐像素一致（旧调用 / 旧测试零变化）。
- **v3.2 叶片比例与拖动**（数据结构不变，只多两个"参数 / 写操作"）：
  - 布局入参追加可选 `cardScale`（1 = 196×96 基准，0.7–1.4）；它只缩放**叶子区域**
    （slot 宽高、叶子间距、整图包围盒），节点宽高 / 层间距 / 组间距保持不变——放大叶子是为了读卡片，
    不是把整棵骨架一起撑开。`cardScale: 1` 时输出与 v8 逐像素一致；
  - 叶子拖动不是新字段：改的是 `ViewCardItem.parentItemId` + `sortOrder`（`ops.moveViewCardToNode`，
    见 §2.7），跨分支 = 换 parent，同分支排序 = 只改 sortOrder。
- v8 的 `MindMapView` 使用该能力：满屏相机画布 + 内联叶子，不再有 v7 的分支卡片抽屉。

### 2.7 ViewCardItem（卡片在某视图里的一次挂载）

```ts
interface ViewCardItem {
  id: string;
  viewId: string;
  itemKind: 'card';
  cardId: string;
  sortOrder: string;
  createdAt: number;
  updatedAt: number;
  parentItemId?: string | null;
  displayMode?: 'full' | 'compact';   // v3 遗留字段，当前 UI 不写
  posX?: number;                       // 仅白板：>= 0 的世界坐标
  posY?: number;
  /** @deprecated v4 聚类标签：v5 装载时迁移成 Section，新代码不再读写 */
  clusterTag?: string;
  columnKey?: string;                  // 仅看板：列名（必须命中 config.columns）
  /** v3.2：待办列里的完成时刻（毫秒时间戳）；缺省 = 未完成，移出待办列 / 取消待办列时清空 */
  doneAt?: number;
}
```

- 三种视图的 `parentItemId` / 位置语义：

| 视图 | parentItemId | 位置 |
| --- | --- | --- |
| 导图 | **必填**，指向同视图 `ViewNodeItem.id` | 无坐标（布局层排内联叶子） |
| 白板 | 指向同视图 `ViewSectionItem.id`；空 = 自由卡片 | `posX/posY` 世界坐标 |
| 看板 | 不使用（装载时清掉） | `columnKey` 必须命中列 |

- `(viewId, cardId)` 唯一：同一张卡在同一个视图里最多出现一次（跨视图 / 跨库可以有多次投影）。
- **v3.2 卡片项的两种移动**（都只改视图项，不动卡片内容 / 主库归属）：
  - 看板换列 `ops.moveKanbanCard`：只改 `columnKey`；**目标列不是待办列就清空 `doneAt`**；
  - 导图叶子拖动 `ops.moveViewCardToNode(db, itemId, targetNodeId, beforeItemId?)`：只允许同视图，
    改 `parentItemId` 并按目标分支重算 `sortOrder`；`beforeItemId` 命中同分支卡片就插到它前面，
    缺省 / 非法则追加到末尾；无变化原样返回（引用相等）。目标分支折叠时顺手展开。
- 新建挂载的缺省落点（`ops.mountCardToView`）：导图 → 第一个非根分支（没有则根）；
  白板 → `sectionId` 命中时放进分区内边距 + 子卡数步进，否则 3 列网格自动错位；
  看板 → `columnKey` 缺省 / 不命中 → `viewColumns(view)[0]`。
- 白板卡片推荐统一交给 `<CardView variant="board" compact />` 渲染（跨库标识 / 标题 / 摘要 /
  编辑 / 移出都在组件里）。

### 2.8 Card / CardBinding（v4 语义，v5 不变）

```ts
interface CardBase {
  id: string;
  libraryId: string;                    // 唯一主库
  authorType: 'human' | 'ai_synthesized';  // 血统，不可洗白
  aiMeta?: { prompt; sourceCardIds; model; editedByHuman? };
  triageStatus: 'inbox' | 'curated' | 'trashed'; // 推导缓存（§4）
  capturedDate: string;                 // 'YYYY-MM-DD HH:mm'
  createdAt: number; updatedAt: number;
}
export type Card = NoteCard | InteractiveCard;   // cardType 区分载荷
```

- `note`：载荷 `{ text, md?, doc }`；`doc` 是事实源，`text` / `md` 是派生投影（写时由 ops 重算）。
  **标题不是独立字段**：编辑器的标题行读写文档第一个 `heading(level:1)` 块（H1 文本计入正文与
  空文档判定，读态 / 复制 / 导出按普通 H1）；`NotePayload` 不新增 `title`。
- `interactive`：载荷 `{ title, widgetType, state, prompt?, customConfig? }`。
- 表格、图片、高亮块、状态、附件都是文档里的块，不是独立卡片形态。
- `bindings`：`{ interactiveCardId, targetCardId, targetBlockId?, permission }`；
  只接受「交互卡 → 含表格块的 note 卡」，与主库 / 视图正交。

### 2.9 Prefs（v5 新增 streamFilter；v2.3 新增 libraryHome；v3.2 新增 fontMode / tagFilter）

```ts
interface Prefs {
  navMode?: 'all_stream' | 'library';     // 双核导航：日志流 / 空间库
  activeLibraryId?: string;
  activeViewId?: string | null;           // null = 该主库「全部卡片」流
  libraryHome?: boolean;                  // v2.3：true = 空间库停在「视图文件列表」落地页
  selectedNodeId?: string | null;         // 当前导图选中的分支
  streamFilter?: 'all' | 'inbox';         // v5：日志流分段（全部记录 / 待归库）
  selectedDateFilter?: string | null;     // 'YYYY-MM-DD'
  sidebarDocked?: boolean;
  previewWidth?: 'sm' | 'md' | 'tablet';
  /** v3.2 字体：跟随系统（缺省）/ 晶体字体（打包 Inter + JetBrains Mono），只影响 UI */
  fontMode?: 'system' | 'crystal';
  /** v3.2 日志流只看某个行内 #标签；null / 缺省 = 不筛选 */
  tagFilter?: string | null;
  ai?: { mode: 'local' | 'deepseek'; apiKey: string; model: string };
}
```

- 导航 / 筛选持久化在 `db.prefs`（刷新回到同一个工作台），落盘走防抖；`ui` 里的浮层、
  选中态、画布手势等**易失状态不进库**。
- `libraryHome` 缺省 `false`（旧快照没有这个字段 → 保持"进库直接看上次视图 / 全部卡片"）；
  `true` 时 `AppFrame` 渲染 `LibraryHome`，`activeViewId` 只作为"上次视图"保留，不渲染。
- `streamFilter` 缺省 `'all'`；切到 `'inbox'` 时 `navMode` 同时回 `all_stream`
  （store 的 `setStreamFilter`）。
- **v3.2 `fontMode`**：缺省 `'system'`（旧快照没有该字段 = 跟随系统）。
  `AppShell` 在 `useEffect` 里把值写到 `<html data-font="system|crystal">`，两套字体栈都在
  `app.css`；`crystal` 是打包的 Inter Variable + JetBrains Mono，`system` 用系统 UI 字体。
  **只是 UI 偏好**，不进卡片 / 视图，不影响导出。
- **v3.2 `tagFilter`**：存的是标签名（不带 `#`），切日志流时叠加在"选库 / 日期"筛选之上；
  `setTagFilter` 会清掉 `selectedDateFilter`（标签是最窄条件），但**标签本身不写进卡片**——
  `#标签` 是正文的一部分，用 `selectors.extractHashtags` 实时提取（词法见 §2.10）。
  因此：改正文里的标签 = 改标签；没有"标签表"可维护，也不存在标签重命名 / 删除动作。
  旧备份里的 `tagFilter` 若指向不存在的标签，装载时保留并显示空态（不静默清空）。
- v8 的 `editorMode`（`'full' | 'peek'`）是 UI 状态，不写入 Prefs。

### 2.10 判别守卫与几何辅助（`types.ts`）

| 函数 | 作用 |
| --- | --- |
| `isViewNodeItem(item)` | `itemKind === 'node'` |
| `isViewCardItem(item)` | `itemKind === 'card'` |
| `isViewSectionItem(item)` | `itemKind === 'section'`（v5） |
| `sectionRect(section)` | 实际矩形：缺省尺寸回落 320×240、坐标缺省 24（v5） |
| `viewEdges(view)` | 读 `config.edges`，旧数据返回 `[]`（v5） |
| `viewColumns(view)` | 读 `config.columns`，缺省回落默认三列（v5） |
| `isTodoColumn(view, columnKey)` | 该列是否待办列（`columnMeta[key].kind === 'todo'`，v3.2） |
| `kanbanColumnMetaOf(view, columnKey)` | 该列元信息，缺省 `{}`（v3.2） |
| `mindmapCardScaleOf(view)` | 导图叶片比例，缺省 / 非法回落 1、clamp 0.7–1.4（v3.2） |
| `KANBAN_TODO_KIND` / `MINDMAP_CARD_SCALE_MIN` / `MAX` / `DEFAULT` | 待办列类型、比例区间的唯一常量（v3.2） |
| `isNoteCard` / `isInteractiveCard` / `isAiCard` | 卡片窄化 |
| `cardLabel(card)` | 卡片一句话标签（搜索 / AI / 紧凑态） |

## 3. 视图项形态与约束（v5）

| | mindmap | board | kanban |
| --- | --- | --- | --- |
| 允许的 itemKind | `node` + `card` | `card` + `section` | 只有 `card` |
| 根约束 | 恰好 1 个 `parentItemId === null` 的 node | Section 无父子层级（`parentItemId` 恒空） | — |
| 父子 | node 的 parent 为 null 或同视图 node；不成环 | card 的 parent 必须是同视图 Section（空 = 自由卡） | — |
| 卡片挂点 | `parentItemId` **必填**且命中同视图 node | `parentItemId` 可空；非空必须命中 Section | 不使用 |
| 位置 | 兄弟组 `sortOrder` 不重复（卡片按分支分组不重复） | `posX/posY` 若非空必须非负有限；Section 尺寸 / 色板见 §2.5 | `columnKey` 必须命中 `viewColumns(view)` |
| config 键 | `viewport` / `mindmapCardScale` | `edges` / `viewport` | `columns` / `columnMeta` |
| 完成态（v3.2） | — | — | `doneAt` 只允许出现在待办列；非待办列必须缺省 |
| 唯一性 | `(viewId, cardId)` 唯一 | 同左 | 同左 |
| 其它 | 卡片内联叶子是渲染方式（§2.6） | Section 同视图 id 唯一、标题非空 | 列非空、不重复、无空列名 |

- `itemKind` 与视图形态不匹配的项：装载 / 修复时丢弃或清掉归属（不丢卡片内容）。
- 白板连线去重是**无序**的（A→B 与 B→A 视为同一条线）。

## 4. 整理态是推导结果（v5 不变）

```
inbox  ⇔  libraryId === UNCATEGORIZED_LIB_ID
curated ⇔  归属真实主库
trashed => v3 内部软删的残留取值：当前没有任何动作会写入它，
           只在校验 / 查询（selectVisibleCards、AI 选材）时被排除
```

- `triageStatus` 是缓存列，只为查询快；**移动主库 / 删主库 / 装载后都要重算**
  （`ops.recomputeTriage`），测试会抓"缓存列被写歪"。
- 新建卡片时按 `libraryId` 一次算好；`moveCardToLibrary` / `deleteLibrary` / `normalizeDb`
  内部都走 `recomputeTriage`。
- 「整理即归库」的交互（v8）：把未归类卡片拖进真实主库的白板分区 / 从卡片仓放进视图时，
  **store 在同一事务里**先挂载再 `moveCardToLibrary`，可撤销；领域层不隐式改归属。

## 5. 删除 / 移出语义（v5 级联方向）

| 操作 | 结果 | 卡片命运 |
| --- | --- | --- |
| 删卡片 `removeCard` | 删该卡所有 `ViewCardItem`、白板 `config.edges` 里引用这些项的所有连线、两个方向的 `bindings`，并重算整理态 | 内容删除 |
| 从视图移出卡片 `unmountViewItem` | 只删这条 `ViewCardItem` + 引用它的 `config.edges` | 卡片与主库归属不变 |
| 删白板分区 `deleteBoardSection` | 删 `section` 项；直属子卡 `parentItemId → null`、坐标保留（散开）；**连线不删**（只连卡片）；卡片内容不变 | 卡片留在白板上 |
| 删连线 `removeBoardEdge` | 只删一条 `BoardEdge`（按 id） | 无影响 |
| 删看板列 `removeViewColumn` | `config.columns` 去掉该列；该列卡片并入剩余第一列；至少保留 1 列 | 卡片保留在主库 |
| 设 / 取消待办列 `setKanbanColumnKind`（v3.2） | `config.columnMeta[key].kind = 'todo'`；取消时摘掉该键，并清空该列所有 `doneAt` | 卡片内容不变，只少一个完成态 |
| 看板换列 `moveKanbanCard`（v3.2 语义） | 只改 `columnKey`；目标列不是待办列 → 清空 `doneAt` | 卡片保留在视图里 |
| 导图叶子拖动 `moveViewCardToNode`（v3.2） | 改 `parentItemId` + `sortOrder`；目标分支折叠时展开 | 卡片与主库归属不变 |
| 删视图 `deleteView` | 删 `views` 行 + 该 `viewId` 的 `viewItems`（含 Section）；prefs 指向该视图时回落 | 卡片保留在主库，其他视图挂载不受影响 |
| 删主库 `deleteLibrary` | 系统库不可删；该库 views / viewItems 删除；`cards.libraryId` 改为 `lib_inbox`；prefs 回落 | 卡片回「未归类」，内容保留 |
| 删导图分支 `deleteViewNode` | 节点及后代删除；直属子 node 上提；子树里 card item 移出视图 | 卡片保留在主库 |

几个刻意的选择：

- **删 Section 不删卡片**：分区是"框"不是容器；删框只是把卡片散开，卡片仍在白板上，
  用户可撤销。
- **删列不删卡**：列只是投影参数，删列不该误伤内容；卡片并入剩余第一列。
- **删主库不删卡片**：主库是"家"不是"文件夹"，删家让人回暂存，而不是让人丢内容。
- **删分支上提子分支**：直接删整棵子树会让用户"为了删一层丢掉三层"；上提保持结构可用。
- **Section / 连线删除都可撤销**：store 的删除类动作压历史栈并弹可撤销 Toast。

## 6. 分数索引（v5 不变）

`domain/order.ts` 统一实现（libraries / views / viewItems 的兄弟组都用）：

- 8 位定长 base62，码点序 == 数值序；62^8 ≈ 2.18e14 < 2^53，double 可精确表示；
- 「插到两者之间」= 取数值中点，**只写一行**（整数序号要重排后面所有行）；
- 比较必须用 `<` / `>`（码点序），**不能用 localeCompare**；
- `ORDER_START = 62^6`、`ORDER_STEP = 62^4`；批量插入（种子 / 删除分支重排）用 `orderSequence`；
- 区间用尽抛 `OrderExhausted`（显式失败，不静默乱序）。

v5 口径补充：

- 迁移与宽松修复对乱序 / 重复 / 非法的 `sortOrder` 一律"保住相对顺序，整组重排成合法递增序列"；
- 白板项（Section + 卡片）只要求排序键合法、能稳定比较，**不要求整视图唯一**：
  clusterTag → Section 迁移时 Section 的 `sortOrder` 取组内首项的排序键，允许与首卡同键；
  渲染层按 `sortByOrder` 稳定排序（Section 在背景层，卡片在上层，视觉不冲突）；
- 导图 node 兄弟组、导图卡片同分支组、看板 / 白板内部序列的修复口径见 §7。

## 7. 不变量（`domain/invariants.ts`，schema v5）

`checkInvariants(db): string[]` 返回可读错误列表；`assertInvariants` 抛异常。
跑在三处：单元测试、种子装载、每次从 IndexedDB 读出全库后（当前只 `console.error`，不白屏）。

1. **版本 / id**：`schemaVersion === 5`；libraries / views / viewItems / cards 的 id 各自唯一。
2. **主库**：标题非空、`sortOrder` 合法且全局不重复；系统库恰好 1 个——必须
   `id === UNCATEGORIZED_LIB_ID`、`isSystem === true`、标题「未归类」、图标 📥；
   只有该库可以是系统库；其他库不得带 `isSystem`。
3. **视图**：`libraryId` 存在、标题非空、`viewType` 合法、`sortOrder` 合法且同库不重复；
   - 看板：`config.columns` 若存在必须非空、不重复、无空列名；
   - 看板（v3.2）：`config.columnMeta` 若存在，key 必须命中列定义、`kind` 只能是 `'todo'`；
     非看板带 `columnMeta` 报错；
   - 导图（v3.2）：`config.mindmapCardScale` 若存在必须有限且 ∈ [0.7, 1.4]；非导图带该键报错；
   - 非白板：`config.edges` 必须为空；非看板：`config.columns` 必须为空；
   - 旧字段 `view.edges` / `view.columns` 只读兼容——非对应形态带非空值会报错
     （装载迁移会先收进 config 并摘掉旧字段）；
   - `config.viewport` 只允许白板 / 导图，`x/y` 有限、`zoom ∈ [0.2, 3]`；看板不允许视口。
4. **视图项基础**：`viewId` 存在、`sortOrder` 合法；`itemKind` 与视图形态匹配
   （`node` 只能属于导图，`section` 只能属于白板）。
5. **导图**：恰好 1 个根、node 标题非空、父指向同视图 node、不成环、兄弟排序键不重复；
   卡片 `parentItemId` 必填且命中同视图 node；同分支卡片排序键不重复。
6. **白板**：
   - Section：同视图 id 唯一、标题非空、`posX/posY` 非负有限、宽 160–2400 / 高 80–2000
     （若存在）、`color ∈ SECTION_COLORS`（若存在）、`parentItemId` 必须空 / 缺省；
   - 卡片：`posX/posY` 若非空必须非负有限；`parentItemId` 若非空必须命中同视图 Section
     （空 = 自由卡片）；
   - 连线（`config.edges`）：端点存在且是**本视图卡片项**、不能自环、无序对不重复；
     `id` 唯一非空；锚点只能是 `top/right/bottom/left`；关系词非空且不超过 24 字。
7. **看板**：列定义读 `viewColumns(view)`（`config.columns`，缺省默认三列）；
   卡片 `columnKey` 必填且命中列。
   - v3.2：待办列的 `columnMeta` 条款见第 3 条；卡片 `doneAt` 若存在，必须是**待办列**
     且是有限正数时间戳（非待办列 / 非法值都会报错，装载时先清洗）。
8. **唯一性**：同一张卡在同一个视图里最多一次（`(viewId, cardId)` 唯一）。
9. **卡片**：`libraryId` 必须存在；`capturedDate` 是 `YYYY-MM-DD HH:mm`；AI 卡必须有
   `aiMeta.prompt` 与 `aiMeta.model`；note 卡 `doc` 合法且有正文（空段落不算；图片 / 附件 /
   表格里的文字算）；交互卡有标题、已知 `widgetType`、有 `state`；`triageStatus` 与
   `libraryId` 推导一致（`trashed` 除外）。
10. **绑定**：源是交互卡、目标是含表格块的文档卡、`targetBlockId`（若存在）必须是目标文档
    里的表格块、权限合法、`(interactiveCardId, targetCardId)` 不重复。

约束口径同样是"**坏一张卡不能挡住整库**"：装载路径先迁移、再校验；不变量失败只记日志，
不阻塞渲染；写操作不满足时先修 ops，不要放宽校验。

## 8. schema v5 迁移（`domain/migrate.ts`）

### 8.1 入口与流程

```ts
export function normalizeDb(input: unknown): CrystalDb;
```

装载管线固定为：`loadAll() → normalizeDb(raw) → checkInvariants(db) → repairFutureCaptures(db)`。

- 判定规则：raw 里有 `libraries` / `views` / `viewItems` 任一数组 → 走 **v4/v5 宽松 normalize**
  （`normalizeV4`）；否则按 v1–v3 旧结构走 **`migrateLegacyV3`**。
- 两条链路汇合后统一 **v5 收口**（`finalizeV5`）：
  白板 `clusterTag` 聚成 Section → 逐视图修复 config（edges 端点 / columns / columnMeta /
  viewport / mindmapCardScale）→ 摘掉不属于该形态的字段；
- v3.2 的四个增量字段在装载时**保留 + 清洗**（不是升级步骤）：`columnMeta` 只留命中列且
  `kind:'todo'` 的项；`mindmapCardScale` 只属于导图并 clamp 到 0.7–1.4（保留两位小数）；
  `doneAt` 只属于待办列、非法值丢弃；`prefs.fontMode / tagFilter` 由 `v32PrefsFrom` 带过两条链路
  （否则会被旧白名单静默丢掉——用户切完字体重启又变回去）；
- 最后 `recomputeTriage` 并把 `schemaVersion` 写成 `SCHEMA_VERSION = 5`。
- 迁移是**纯函数**、不改入参；**幂等**：`normalizeDb(normalizeDb(x))` 结果稳定；
  迁移在内存里完成，下一次落盘才写 v5（不搞"启动即全库重写"）。

### 8.2 v1–v3 → v5（历史链路，v4 映射不变 + v5 收口）

| 旧结构 | v5 结果 |
| --- | --- |
| 每张导图 `map` | 1 个 `Library`（`id = 'lib_' + mapId`）+ 1 张导图视图（`id = 'view_' + mapId`） |
| 每个专题节点 `hub` | 1 个 `ViewNodeItem`（`id = 'vi_' + hubId`；父不存在则 null） |
| 每条引用 `ref` | 1 个 `ViewCardItem`（`id = 'vi_' + mapId + '_' + hubId + '_' + cardId`，冲突加后缀） |
| 卡片主库 | 按「最早被哪张导图引用」决定；从未被引用 → 「未归类」；其余导图里的挂载成为跨库软引用 |
| 旧 `text` / `table` 卡 | 转 note：heading + 表格块；表格卡 title → heading(2)，缺格补 `—` |
| 旧绑定 | 目标卡迁移后必须是含表格块的 note 卡，补 `targetBlockId`（未命中取第一张有 id 的表） |
| `prefs.activeMapId / selectedHubId` | 映射到 `navMode='library' / activeLibraryId / activeViewId / selectedNodeId` |
| 其它 prefs | `streamFilter: 'all'` 兜底；`sidebarDocked / previewWidth / ai` 沿用并补默认值 |

v1–v3 数据里没有 `clusterTag`，所以迁移产物**没有 Section**；但同样走 v5 出口
（`schemaVersion=5`、视图 config 清洗），保证"旧数据装载后就是 v5 形状"。
旧 `edges` / `columns` 字段在这条链路里不存在，`config` 为空。

### 8.3 v4 → v5 映射

| v4 字段 | v5 结果 |
| --- | --- |
| `view.edges: {from,to}[]`（白板） | `config.edges: BoardEdge[]`：端点迁移成 `fromItemId/toItemId`；id 缺失时生成确定性 `edg_N`；自环 / 无序重复丢弃；`fromAnchor/toAnchor/label` 缺省不写 |
| `view.columns: string[]`（看板） | `config.columns`：trim、去空、去重；**空数组不写**（读取侧 `viewColumns` 回落默认三列） |
| `card.clusterTag`（白板卡片） | 按 tag 聚成 `ViewSectionItem`，卡片 `parentItemId` 指向 Section，`clusterTag` 字段删除（§8.3.1） |
| `config.viewport`（v5 已有） | 校验后保留：`x/y/zoom` 有限、zoom clamp 0.2–3；非法整块丢弃 |
| `schemaVersion: 4` | 出口写成 `5` |
| 旧 `edges` / `columns` 字段 | 收进 config 后从视图记录上移除，输出对象不再带旧字段 |

#### 8.3.1 clusterTag → Section 算法

对**每个白板视图**，把仍带非空 `clusterTag` 的卡片项按 tag（`trim()` 后）分组：

1. 组内卡片坐标缺省按 24 处理（与 `normalizeViewItem` 同口径）；
2. **Section 坐标** = `max(12, 组内最小卡片坐标 − SECTION_PADDING(16))`（x / y 各自算）；
3. **Section 尺寸** = 至少覆盖组内卡片右下角 + 24 留白：
   `width ≥ max(320, maxRight + 24 − posX)`、`height ≥ max(240, maxBottom + 24 − posY)`，
   最后再 clamp 到 160–2400 / 80–2000；
   （包围盒右下按白板渲染口径估算卡片尺寸 248×148；常量在 `migrate.ts` 内并注释）
4. `title = tag`；`sortOrder = 组内首项的 sortOrder`；
   `color` 按 `SECTION_COLORS` 从 slate 开始轮转；
5. 组内每张卡片 `parentItemId = section.id`；
6. 所有卡片上的 `clusterTag` 字段删除（包括空字符串的脏字段），空 tag 卡片保持自由；
7. 没有 `clusterTag` 时完全 no-op；id 用文件内 `nextId('sec', usedIds)` 生成 `sec_N`，
   同一个库重复迁移结果稳定。

### 8.4 v5 数据的逐条宽松修复

`migrate.ts`（装载主路径）与 `ops.normalizeViewItems(db)`（可复用兜底，纯函数、无改动时引用相等）
使用同一套口径：

| 坏数据 | 修复 |
| --- | --- |
| 视图 `config.edges` 不是数组 / 连线端点悬空 / 自环 / 无序重复 / id 缺失重复 / 锚点非法 / 关系词为空或超 24 字 | 过滤或补 id：端点必须是同视图卡片项；关系词 trim + 截断；非法锚点丢弃 |
| 视图 `config.columns` 空 / 重复 / 含空列名 | trim、去空、去重；装载路径空则不写 config（读取回落默认三列）；ops 兜底把空配置回填默认三列 |
| 视图 `config.viewport` 非法 | `x/y/zoom` 非有限 → 整块删除；zoom clamp 0.2–3；看板视口删除 |
| 看板 `config.columnMeta` 指向不存在的列 / `kind` 不是 `'todo'` / 类型不对（v3.2） | 逐列清洗：只保留「命中列 + kind=todo」的项；全空则删除字段；非看板带该键直接摘掉 |
| 导图 `config.mindmapCardScale` 非有限 / 越界 / 出现在非导图（v3.2） | 非导图摘掉；导图上 clamp 到 0.7–1.4 并保留两位小数 |
| 看板卡片 `doneAt` 落在非待办列 / 非有限正数（v3.2） | 删掉 `doneAt`（卡片 / 列都不动）；`doneAt` 只在待办列里合法 |
| 非白板带 `config.edges` / 非看板带 `config.columns` | 从 config 摘掉 |
| 旧字段 `view.edges` / `view.columns` 残留 | 优先收进 config（v5 config 已存在时以 config 为准），再从视图记录移除 |
| `section` 出现在非白板 | 丢弃该项 |
| Section 标题空 / 坐标非法 / 尺寸越界 / 色板非法 / `parentItemId` 非空 | 标题→「分区」、坐标 clamp >= 0（坏值回落 24）、尺寸 clamp、颜色→默认 slate、`parentItemId` 置空 |
| 白板卡片 `parentItemId` 指向不存在的 Section 或另一张卡 | 置空（卡片变自由卡，不丢投影） |
| 白板卡片坐标缺失 / 非法 | 按 3 列网格自动错位摆放（`autoBoardPosition`） |
| 同一张卡在同一视图重复挂载 / 视图项 id 重复 | 保留先出现的一条 |
| 导图没有根 / 父子悬空 / 成环 / 多根 | 补标题=主库名的根；悬空 / 成环挂到根；多余根挂到第一个根下 |
| 看板 `config.columns` 缺失 / 非法 | 回填 / 修复为默认三列；`columnKey` 不命中 → 第一列 |
| 卡片 `libraryId` 不存在 | 回落「未归类」 |
| 绑定悬空 / 目标无表格块 / 重复 | 丢弃；`targetBlockId` 收敛到真实表格块 |
| 导航偏好指向不存在的库 / 视图 / 分支 | 回落该库「全部卡片」/ 根节点 / 未归类；都非法则 all_stream |

对应实现：`migrate.ts` 内部 `normalizeLibrary / normalizeView / normalizeCard / normalizeViewItem /
repairViewItems / repairBoardItems / repairEdges / migrateClusterTagsToSections / finalizeV5 /
migrateBindings / normalizeColumnMeta / v32PrefsFrom`；`ops.ts` 内部 `normalizeViewItems /
normalizeBoardSections / normalizeBoardEdges / normalizeKanbanColumns / normalizeViewConfig / normalizeMindmap`。

边界与代价（诚实记录）：

- **迁移在内存里完成**，下一次落盘才写 v5；不做"启动即全库重写"（旧库可能是用户唯一副本）。
- 迁移函数**长期保留**：用户随时可能导入旧备份；旧版本客户端读不了 v5 数据，没有双向兼容承诺。
- 无法推导的悬空 viewItem / binding 直接丢弃（不丢卡片内容）；「尽量保住用户内容」优先于「结构完整」。
- clusterTag → Section 的包围盒是启发式（按 248×148 估算卡片），分区可能偏大 / 略微重叠；
  它只是给旧数据一个可用的分区起点，用户可继续拖动 / 改尺寸。
- `migrate` 与 `ops.normalizeViewItems` 对"空看板列"处理略有差异（前者不写 config、
  后者兜底写默认三列），但读取侧都通过 `viewColumns` 回落，最终界面一致。

### 8.5 未来时间修复（`repairFutureCaptures`）

种子数据用固定钟点、设备时钟漂移、导入备份都可能让卡片"记录时间晚于现在"。这些卡会永远压在
时间流顶部，用户刚记的反而沉底。装载时按原时间倒序把它们依次压到 `now-1min → now-2min…`，
`createdAt / updatedAt` 也一并钳到不晚于该时刻；有改动立即写回磁盘。
它不是 `normalizeDb` 的一部分（依赖真实 `Date.now()`），由 store 在迁移后单独调用。

## 9. IndexedDB 物理库 v3（v3.3 新增旁路仓，主快照事务不变）

- 物理库名 `crystal-pkm`（向下兼容旧版数据），**`DB_VERSION = 4`**（v1 是旧仓库；v2 是六仓库核心快照；v3 新增 `assets` / `annotations` 旁路仓库；v4 新增 `pdfTexts` PDF 分页纯文本索引仓库）。

| 仓库 | keyPath | 归属 | 内容 |
| --- | --- | --- | --- |
| `meta` | `key` | 核心快照 | `schemaVersion`（5）/ `prefs` / `savedAt` / `initialized` |
| `libraries` | `id` | 核心快照 | 主库（含库内 `folders`） |
| `views` | `id` | 核心快照 | 视图（含 `config`：edges / columns / viewport / columnMeta / mindmapCardScale / **pdf**） |
| `viewItems` | `id` | 核心快照 | 视图项（node / card / section；PDF 挂载卡可带 `page` 与 `anchorRect`） |
| `cards` | `id` | 核心快照 | 卡片（note / interactive；`doc` 支持 `ink` 手写块） |
| `bindings` | `[interactiveCardId, targetCardId]` | 核心快照 | 绑定 |
| `assets`（v3.3） | `id` | **旁路仓** | 原始 PDF 二进制（ArrayBuffer，单份上限 120MB），由 `src/data/assets.ts` 独立读写 |
| `annotations`（v3.3） | `key`（`${viewId}#${page}`） | **旁路仓** | 视图自由墨迹层：PDF 按 1-based 页码存，白板约定 `page = 0`；不进入 `replaceAll` |
| `maps / hubs / refs`（旧） | 同 v3 | 迁移只读 | **升级时不删除**：装载层靠它们做 v3 → v5 迁移 |

- 一次 `replaceAll` 仍只操作核心快照仓库（含清理旧仓库），**绝不触碰 `assets` 与 `annotations`**；
  只有在用户显式执行「清空全部数据」（`clear()`）时才一并清空旁路仓库。
- 首启 / 清空判定（`loadAll` 四分支）：新结构有数据 → 返回快照；新结构空但旧仓库有数据 →
  返回旧快照交给 `normalizeDb`；都空但 `initialized === true` → 返回空库不回装种子；
  都没有 → `null` = 首启，store 装种子。
- 降级：IndexedDB 不可用回退 `MemoryRepository`（`fallbackReason` 一路带到界面）；
  读失败 ≠ 没有数据（回退内存并装种子，绝不把种子写回磁盘覆盖读不出来的旧库）；
  装载完成前所有落盘路径都被 `hydrated` 闸门拦住。

## 10. 与 v3 / v4 的对照（v5 变更摘要）

| v4 | v5 | 说明 |
| --- | --- | --- |
| `view.edges: ViewEdge[]`（from/to） | `view.config.edges: BoardEdge[]` | 连线带 id / 锚点 / 关系词，可单独编辑 / 删除 |
| `view.columns: string[]` | `view.config.columns` | 读取统一 `viewColumns(view)` |
| 无画布视口记忆 | `view.config.viewport` | 白板 / 导图记住平移与缩放 |
| `card.clusterTag`（聚类标签） | `section` 视图项 | 真正的空间分区框：可拖动 / 改色 / 删除，卡片磁吸归属 |
| 白板 = 自由卡片 + 连线 | 白板 = Section 分区 + 卡片 + `BoardEdge` 语义连线 | v8 UI 的相机画布 / Handle 连线 / 瞬移胶囊建立在这套数据上 |
| 导图卡片只在分支抽屉里 | 内联卡片叶子（渲染层） | 数据结构不变；`layout.ts` 输出叶子槽位 |
| `prefs` 无日志流分段 | `prefs.streamFilter` | v8 双核导航：日志流 `[全部记录 | 待归库]` |
| 无（v3.2） | `view.config.columnMeta` + `viewItem.doneAt` | 看板待办列：列元信息 + 完成时刻（完成态只属于待办列） |
| 无（v3.2） | `view.config.mindmapCardScale` | 导图叶片显示比例 0.7–1.4（只缩放叶子区域） |
| 无（v3.2） | `prefs.fontMode` / `prefs.tagFilter` | 系统 / 晶体字体切换；行内 `#标签` 筛选（标签从正文派生，不落库） |
| schema v4 | schema v5 | 装载时 v4 → v5 自动迁移（§8） |

> **v3.2 不升 schema**：`SCHEMA_VERSION` 仍是 5，物理库仍是 v2。原因是本轮只新增**可选字段**，
> 没有改表结构、没有改语义必需项；旧快照缺这些字段时按"未设置"处理（字体跟随系统、无标签筛选、
> 无待办列、叶片比例 1），旧备份也能直接装。将来若要把标签 / 完成态做成强语义，再评估升 schema。

**v4 历史口径（已被 v5 取代，仅作对照）**：`ViewEdge` 只有 `{from,to}` 两个字段、看板列在
`view.columns`、白板聚类靠 `card.clusterTag`、`SCHEMA_VERSION` 为 4；这些描述只对 v4 快照成立，
当前代码不要按它们实现。

## 11. 与 v8 UI / 原型的对应

数据层只提供"结构与不变量"，v8 的交互建立在这些字段上（细节见 `docs/CONTRACT.md` §7）：

| 数据 | v8 UI 用法 |
| --- | --- |
| `prefs.navMode` + `prefs.streamFilter` | 双核导航：日志流（全部记录 / 待归库）/ 空间库（主库视图工作区） |
| `view.config.viewport` | 白板 / 导图相机：平移 / 缩放记忆；白板停顿 1.5s、导图 1.2s 后落盘，打开时恢复 |
| `view.config.edges` | 白板 Handle-to-Handle 贝塞尔连线；中点关系词胶囊 |
| `view.config.columns` | 看板横向列；列头 / 列内卡片 / 换列胶囊 |
| `section` 视图项 | 白板分区框：标题栏拖动、双击改名、分区菜单（改色 / 删除）、瞬移胶囊 |
| `card.parentItemId`（白板） | Section 磁吸归属（拖入归组 / 拖出散开） |
| `layout.leafSlots` | 导图内联卡片叶子（`CardLeaf` 196×96 渲染，点击开 Side-Peek） |
| `view.config.mindmapCardScale` + `layout.leafSlots`（v3.2） | 导图右上「卡片」滑条：本地即时重排、400ms 防抖落库；叶子可跨分支拖动（改 `parentItemId/sortOrder`） |
| `view.config.columnMeta` + `viewItem.doneAt`（v3.2） | 看板待办列：勾选框 / `N 待办 · M 已完成` 进度 / 列底快速添加；完成卡留在原位 |
| 正文里的 `#标签`（v3.2） | 卡面最多露 2 个、侧栏前 6 个；`prefs.tagFilter` 只存"当前筛选的标签名" |
| `prefs.fontMode`（v3.2） | `<html data-font>` 双字体栈；只影响界面，不影响数据 |
| `bindings` | 交互卡 ↔ 文档表格块：回写 / 数据源 chip |
| 文档首个 H1 | 编辑器标题行（`data-doc-title`，纯前端映射，无新字段）；元信息行读 `updatedAt` / 字数 / 主库 / 挂载位置 |
| 白板 v8.1 框选 / 对齐 / Section resize | 纯 UI：框选只写 `selectedCardIds`；对齐参考线不落库；resize 只写 Section 的 `width/height` |

版本口径：本文与 `docs/CONTRACT.md` 描述 **v3.2 / schema v5** 的现状（schema 版本自 v2.0 起就是 5）；
`package.json`、设置页「关于」、Android `versionName "3.2.0"` / `versionCode 9` 三处已对齐 v3.2.0。
v3.2（字体模式 / 标签筛选 / 看板待办列 / 导图叶片拖动与比例）**没有 schema 变更**：
`SCHEMA_VERSION` 仍为 5、迁移算法只增"保留 + 清洗"分支、不变量条款只增
`columnMeta` / `mindmapCardScale` / `doneAt` 三组。
