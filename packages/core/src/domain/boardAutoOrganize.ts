/**
 * 白板一键整理引擎（Board Auto-Organize · 混合分治管线，纯函数无 DOM）。
 *
 * 白板天然混合了三种结构：嵌套分区容器、带箭头的关系连线、自由散卡。
 * 本引擎提供 4 种可切换的整理模式，全部零外部依赖、毫秒级确定性计算、单步进撤回栈，
 * 且严格尊重「已锁定的卡片与分区」位置不动、其余元素自动避让：
 *
 * 1. `gentle`  轻度规整（默认）：保留用户原本的粗略空间心智方位，自底向上整理各分区内部，
 *              再对顶层分区与游离卡做迭代矩形避碰（Overlap Removal）与微对齐；
 * 2. `flow`    连线脉络：将跨分区/散卡关系抽象为宏观有向图，执行带破环保护的 Sugiyama
 *              拓扑分层 + 重心法降交叉布局，自动重置跨单元连线锚点，孤立散卡归拢至侧栏；
 * 3. `grid`    海报方阵：各分区内部齐整排版，顶层分区按 16:10 黄金宽屏比例 Shelf 装箱，
 *              游离卡统一排列于底部齐整网格，与 L1 鸟瞰海报视图天生契合；
 * 4. `cluster` 智能归类：对未归组的自由散卡复用 Lumir 离线 TF-IDF 稀疏语义向量 + 标签 + 连线
 *              做自动主题聚类，生成带命名与和谐配色的新分区，再按海报方阵整板排齐。
 */

import { buildLocalSemanticVectors, localSparseCosine, sharedConceptTerms } from '../ai/embeddings';
import { newId } from '../lib/id';
import { orderBetween } from './order';
import { selectBoardItems, selectBoardSections, selectCardTags } from './selectors';
import {
  BOARD_CARD_DEFAULT_WIDTH,
  SECTION_COLORS,
  SECTION_HEADER_HEIGHT,
  SECTION_PADDING,
  boardCardWidthOf,
  cardLabel,
  isBoardLocked,
  isViewCardItem,
  isViewSectionItem,
  sectionRect,
  viewEdges,
  type BoardEdge,
  type BoardTextNode,
  type Card,
  type CrystalDb,
  type SectionColor,
  type ViewCardItem,
  type ViewItem,
  type ViewSectionItem,
} from './types';

// ---------------------------------------------------------------------------
// 公开类型与元数据
// ---------------------------------------------------------------------------

export type BoardOrganizeMode = 'gentle' | 'flow' | 'grid' | 'cluster';

export interface BoardOrganizeOptions {
  mode?: BoardOrganizeMode;
  /** 实测卡片 DOM 高度表（cardViewItemId -> px），缺失时按展示态估算 */
  cardHeights?: Readonly<Record<string, number>>;
}

export interface BoardOrganizeSummary {
  mode: BoardOrganizeMode;
  changed: boolean;
  movedCards: number;
  movedSections: number;
  createdSections: number;
  skippedLocked: number;
}

export interface BoardOrganizeResult {
  db: CrystalDb;
  summary: BoardOrganizeSummary;
}

export interface BoardOrganizeModeMeta {
  id: BoardOrganizeMode;
  labelZh: string;
  labelEn: string;
  descZh: string;
  descEn: string;
}

export const BOARD_ORGANIZE_MODES: readonly BoardOrganizeModeMeta[] = [
  {
    id: 'gentle',
    labelZh: '轻度规整',
    labelEn: 'Gentle Tidy',
    descZh: '保留大致空间方位，排齐分区内部并推开重叠',
    descEn: 'Keep rough positions, tidy inside sections & resolve overlaps',
  },
  {
    id: 'flow',
    labelZh: '连线脉络',
    labelEn: 'Flowchart',
    descZh: '按箭头依赖自动分层排布，减少连线交叉',
    descEn: 'Layer connected sections & cards along arrow direction',
  },
  {
    id: 'grid',
    labelZh: '海报方阵',
    labelEn: 'Poster Grid',
    descZh: '所有分区按宽屏方阵码放，散卡收齐至底部',
    descEn: 'Pack sections into a crisp widescreen wall, loose cards below',
  },
  {
    id: 'cluster',
    labelZh: '智能归类',
    labelEn: 'Smart Cluster',
    descZh: '离线语义聚散卡自动建分区，并整板排齐',
    descEn: 'Auto-group loose cards by topic into sections & arrange',
  },
];

// ---------------------------------------------------------------------------
// 与 invariants.ts 完全一致的收敛常数
// ---------------------------------------------------------------------------

const SECTION_MIN_WIDTH = 160;
const SECTION_MAX_WIDTH = 2400;
const SECTION_MIN_HEIGHT = 80;
const SECTION_MAX_HEIGHT = 2000;
const DEFAULT_CARD_HEIGHT = 148;

const CANVAS_ORIGIN_X = 48;
const CANVAS_ORIGIN_Y = 48;
const CARD_GAP_X = 20;
const CARD_GAP_Y = 20;
const INNER_CHILD_SECTION_GAP = 28;
const TOP_SECTION_GAP_X = 48;
const TOP_SECTION_GAP_Y = 48;
const LOOSE_CARD_GAP = 24;

// ---------------------------------------------------------------------------
// 几何与辅助工具
// ---------------------------------------------------------------------------

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface LayoutDraft {
  /** cardItemId -> 新的世界坐标 */
  cardPos: Map<string, { x: number; y: number }>;
  /** sectionId -> 新的存储矩形（不含外扩 SECTION_PADDING） */
  sectionBox: Map<string, { x: number; y: number; w: number; h: number }>;
  /** boardTextNodeId（便签 / 文本标注 / 嵌套传送门）-> 新的世界坐标 */
  textNodePos: Map<string, { x: number; y: number }>;
}

interface SectionTreeNode {
  section: ViewSectionItem;
  parentId: string | null;
  depth: number;
  directCards: Array<{ item: ViewCardItem; card: Card }>;
  childSections: SectionTreeNode[];
  /** 是否处于锁定态（自身锁定或其任意祖先锁定） */
  locked: boolean;
}

interface MacroUnit {
  id: string;
  kind: 'section' | 'card' | 'textNode';
  /** 视觉外框（分区包含 ±SECTION_PADDING 外扩） */
  visualRect: Rect;
  /** 初始视觉中心点（用于轻度规整保留空间方位） */
  origCx: number;
  origCy: number;
  locked: boolean;
  /** 关联的顶层分区节点、散卡项或画布文本/便签/传送门 */
  sectionNode?: SectionTreeNode;
  cardItem?: ViewCardItem;
  textNode?: BoardTextNode;
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function estimateCardHeight(
  item: ViewCardItem,
  cardHeights: Readonly<Record<string, number>>,
): number {
  const measured = cardHeights[item.id];
  if (typeof measured === 'number' && Number.isFinite(measured) && measured >= 44) {
    return Math.round(measured);
  }
  if (item.displayMode === 'folded') return 64;
  if (item.displayMode === 'full') return 260;
  return DEFAULT_CARD_HEIGHT;
}

/** 按阅读顺序（64px 行带自上而下，同行自左而右）排序，严格可传递。 */
function compareReadingOrder(
  a: { x: number; y: number; id: string },
  b: { x: number; y: number; id: string },
): number {
  const rowDiff = Math.floor(a.y / 64) - Math.floor(b.y / 64);
  if (rowDiff !== 0) return rowDiff;
  if (a.x !== b.x) return a.x - b.x;
  if (a.y !== b.y) return a.y - b.y;
  return a.id.localeCompare(b.id);
}

/** 计算给定卡片数量下的美观网格列数。 */
function idealColumnsForCount(count: number): number {
  if (count <= 1) return 1;
  if (count === 2) return 2;
  if (count <= 4) return 2;
  if (count <= 9) return 3;
  if (count <= 16) return 4;
  return 5;
}

/** 从分区存储矩形推算其渲染视觉外框（与 selectors.ts 中 selectBoardSections 一致）。 */
function sectionVisualRect(
  section: ViewSectionItem,
  box: { x: number; y: number; w: number; h: number },
): Rect {
  if (section.collapsed) {
    return {
      x: box.x - SECTION_PADDING,
      y: box.y - SECTION_PADDING,
      w: Math.max(220, Math.min(box.w + SECTION_PADDING * 2, 340)),
      h: SECTION_HEADER_HEIGHT + 16,
    };
  }
  return {
    x: box.x - SECTION_PADDING,
    y: box.y - SECTION_PADDING,
    w: box.w + SECTION_PADDING * 2,
    h: Math.max(box.h + SECTION_PADDING * 2, SECTION_HEADER_HEIGHT + SECTION_PADDING * 2),
  };
}

/** 递归平移一整个分区子树（包含所有后代子分区与未锁定后代卡片）。 */
function translateSectionSubtree(
  node: SectionTreeNode,
  dx: number,
  dy: number,
  draft: LayoutDraft,
): void {
  if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
  const cur = draft.sectionBox.get(node.section.id);
  if (cur) {
    draft.sectionBox.set(node.section.id, {
      x: Math.round(cur.x + dx),
      y: Math.round(cur.y + dy),
      w: cur.w,
      h: cur.h,
    });
  }
  for (const { item } of node.directCards) {
    const pos = draft.cardPos.get(item.id);
    if (pos) {
      draft.cardPos.set(item.id, {
        x: Math.round(pos.x + dx),
        y: Math.round(pos.y + dy),
      });
    }
  }
  for (const child of node.childSections) {
    translateSectionSubtree(child, dx, dy, draft);
  }
}

/** 构造分区嵌套树，并记录各分区与后代的继承锁定态。 */
function buildSectionForest(
  db: CrystalDb,
  viewId: string,
): {
  topSections: SectionTreeNode[];
  nodeBySectionId: Map<string, SectionTreeNode>;
  rootSectionIdByCardId: Map<string, string>;
  looseCards: Array<{ item: ViewCardItem; card: Card }>;
} {
  const groups = selectBoardSections(db, viewId);
  const allItems = selectBoardItems(db, viewId);
  const nodeBySectionId = new Map<string, SectionTreeNode>();

  for (const g of groups) {
    nodeBySectionId.set(g.section.id, {
      section: g.section,
      parentId: g.parentSectionId,
      depth: g.depth,
      directCards: g.items,
      childSections: [],
      locked: Boolean(g.section.locked),
    });
  }

  const topSections: SectionTreeNode[] = [];
  for (const g of groups) {
    const node = nodeBySectionId.get(g.section.id)!;
    if (g.parentSectionId && nodeBySectionId.has(g.parentSectionId)) {
      const parent = nodeBySectionId.get(g.parentSectionId)!;
      if (parent.locked) node.locked = true;
      parent.childSections.push(node);
    } else {
      topSections.push(node);
    }
  }

  // 再往下传递一遍锁定态（确保任意深度继承锁定）
  const propagateLock = (node: SectionTreeNode, parentLocked: boolean) => {
    if (parentLocked) node.locked = true;
    for (const child of node.childSections) propagateLock(child, node.locked);
  };
  for (const root of topSections) propagateLock(root, false);

  // 为每张归属分区的卡片记录其最顶层根分区 id
  const rootSectionIdByCardId = new Map<string, string>();
  const registerCards = (node: SectionTreeNode, rootId: string) => {
    for (const { item } of node.directCards) {
      rootSectionIdByCardId.set(item.id, rootId);
    }
    for (const child of node.childSections) registerCards(child, rootId);
  };
  for (const root of topSections) registerCards(root, root.section.id);

  const looseCards = allItems.filter(({ item }) => !rootSectionIdByCardId.has(item.id));
  return { topSections, nodeBySectionId, rootSectionIdByCardId, looseCards };
}

/** 判断两个矩形在附加间距 pad 后是否发生重叠。 */
function rectsOverlap(a: Rect, b: Rect, pad: number): boolean {
  return (
    a.x < b.x + b.w + pad &&
    a.x + a.w + pad > b.x &&
    a.y < b.y + b.h + pad &&
    a.y + a.h + pad > b.y
  );
}

// ---------------------------------------------------------------------------
// 阶段 1：自底向上整理分区内部（支持多层嵌套与锁定项避让）
// ---------------------------------------------------------------------------

function layoutSectionInternalsBottomUp(
  node: SectionTreeNode,
  cardHeights: Readonly<Record<string, number>>,
  draft: LayoutDraft,
): void {
  // 先递归整理所有子分区
  for (const child of node.childSections) {
    layoutSectionInternalsBottomUp(child, cardHeights, draft);
  }

  const origRect = sectionRect(node.section);

  // 锁定或已折叠的分区：保持内部原样，记录当前盒子
  if (node.locked || node.section.collapsed) {
    draft.sectionBox.set(node.section.id, {
      x: origRect.x,
      y: origRect.y,
      w: origRect.width,
      h: origRect.height,
    });
    for (const { item } of node.directCards) {
      draft.cardPos.set(item.id, {
        x: finiteOr(item.posX, origRect.x + 8),
        y: finiteOr(item.posY, origRect.y + SECTION_HEADER_HEIGHT + 8),
      });
    }
    return;
  }

  // 如果分区内包含锁定卡片或锁定子分区，保留它们的原位置，将其余未锁定项紧凑排在它们下方或空位
  const unlockedCards = node.directCards.filter(({ item }) => !item.locked);
  const lockedCards = node.directCards.filter(({ item }) => Boolean(item.locked));
  const unlockedChildren = node.childSections.filter((c) => !c.locked);
  const lockedChildren = node.childSections.filter((c) => c.locked);

  const baseX = Math.max(CANVAS_ORIGIN_X, Math.round(origRect.x));
  const baseY = Math.max(CANVAS_ORIGIN_Y, Math.round(origRect.y));
  const contentStartX = baseX + 8;
  let cursorY = baseY + SECTION_HEADER_HEIGHT + 8;

  let minX = baseX;
  let minY = baseY;
  let maxRight = baseX + SECTION_MIN_WIDTH;
  let maxBottom = baseY + SECTION_MIN_HEIGHT;

  // 先登记锁定元素（位置原封不动）
  const fixedObstacles: Rect[] = [];
  for (const { item } of lockedCards) {
    const x = Math.round(finiteOr(item.posX, contentStartX));
    const y = Math.round(finiteOr(item.posY, cursorY));
    const w = boardCardWidthOf(item);
    const h = estimateCardHeight(item, cardHeights);
    draft.cardPos.set(item.id, { x, y });
    fixedObstacles.push({ x, y, w, h });
    minX = Math.min(minX, x - 8);
    minY = Math.min(minY, y - SECTION_HEADER_HEIGHT - 8);
    maxRight = Math.max(maxRight, x + w + 8);
    maxBottom = Math.max(maxBottom, y + h + 8);
  }
  for (const child of lockedChildren) {
    const box = draft.sectionBox.get(child.section.id) ?? {
      x: sectionRect(child.section).x,
      y: sectionRect(child.section).y,
      w: sectionRect(child.section).width,
      h: sectionRect(child.section).height,
    };
    const vis = sectionVisualRect(child.section, box);
    fixedObstacles.push(vis);
    minX = Math.min(minX, vis.x);
    minY = Math.min(minY, vis.y - SECTION_HEADER_HEIGHT);
    maxRight = Math.max(maxRight, vis.x + vis.w + 8);
    maxBottom = Math.max(maxBottom, vis.y + vis.h + 8);
  }

  // 若存在锁定元素，把未锁定元素的起始游标放在锁定区域下方，确保永不重叠
  if (fixedObstacles.length > 0) {
    const maxObstacleBottom = Math.max(...fixedObstacles.map((r) => r.y + r.h));
    cursorY = Math.max(cursorY, Math.round(maxObstacleBottom + CARD_GAP_Y));
  }

  // 1) 排齐未锁定的直属卡片（按原阅读顺序）
  if (unlockedCards.length > 0) {
    const sorted = [...unlockedCards].sort((a, b) =>
      compareReadingOrder(
        {
          x: finiteOr(a.item.posX, 0),
          y: finiteOr(a.item.posY, 0),
          id: a.item.id,
        },
        {
          x: finiteOr(b.item.posX, 0),
          y: finiteOr(b.item.posY, 0),
          id: b.item.id,
        },
      ),
    );
    const cols = idealColumnsForCount(sorted.length);
    for (let i = 0; i < sorted.length; i += cols) {
      const row = sorted.slice(i, i + cols);
      let cursorX = contentStartX;
      let rowH = 0;
      for (const { item } of row) {
        const w = boardCardWidthOf(item);
        const h = estimateCardHeight(item, cardHeights);
        const x = Math.round(cursorX);
        const y = Math.round(cursorY);
        draft.cardPos.set(item.id, { x, y });
        cursorX += w + CARD_GAP_X;
        rowH = Math.max(rowH, h);
        maxRight = Math.max(maxRight, x + w + 8);
        maxBottom = Math.max(maxBottom, y + h + 8);
      }
      cursorY += rowH + CARD_GAP_Y;
    }
  }

  // 2) 排齐未锁定的嵌套子分区（水平一行或两列，放在直属卡片下方）
  if (unlockedChildren.length > 0) {
    if (unlockedCards.length > 0) cursorY += 8;
    const sortedChildren = [...unlockedChildren].sort((a, b) => {
      const ba = draft.sectionBox.get(a.section.id)!;
      const bb = draft.sectionBox.get(b.section.id)!;
      return compareReadingOrder(
        { x: ba.x, y: ba.y, id: a.section.id },
        { x: bb.x, y: bb.y, id: b.section.id },
      );
    });
    const childCols = sortedChildren.length <= 2 ? sortedChildren.length : 2;
    for (let i = 0; i < sortedChildren.length; i += childCols) {
      const row = sortedChildren.slice(i, i + childCols);
      let cursorX = contentStartX + SECTION_PADDING;
      let rowH = 0;
      for (const child of row) {
        const curBox = draft.sectionBox.get(child.section.id)!;
        const vis = sectionVisualRect(child.section, curBox);
        // 目标视觉左上角 = (cursorX - SECTION_PADDING, cursorY)
        const targetVisualX = cursorX - SECTION_PADDING;
        const targetVisualY = cursorY;
        const dx = Math.round(targetVisualX - vis.x);
        const dy = Math.round(targetVisualY - vis.y);
        translateSectionSubtree(child, dx, dy, draft);
        const movedBox = draft.sectionBox.get(child.section.id)!;
        const movedVis = sectionVisualRect(child.section, movedBox);
        cursorX += movedVis.w + INNER_CHILD_SECTION_GAP;
        rowH = Math.max(rowH, movedVis.h);
        maxRight = Math.max(maxRight, movedVis.x + movedVis.w + 8);
        maxBottom = Math.max(maxBottom, movedVis.y + movedVis.h + 8);
      }
      cursorY += rowH + INNER_CHILD_SECTION_GAP;
    }
  }

  // 空分区保留干净的默认占位尺寸
  if (node.directCards.length === 0 && node.childSections.length === 0) {
    draft.sectionBox.set(node.section.id, {
      x: baseX,
      y: baseY,
      w: clamp(Math.round(origRect.width), SECTION_MIN_WIDTH, SECTION_MAX_WIDTH),
      h: clamp(Math.round(origRect.height), SECTION_MIN_HEIGHT, SECTION_MAX_HEIGHT),
    });
    return;
  }

  const finalX = Math.max(0, Math.round(minX));
  const finalY = Math.max(0, Math.round(minY));
  const finalW = clamp(Math.round(maxRight - finalX), SECTION_MIN_WIDTH, SECTION_MAX_WIDTH);
  const finalH = clamp(Math.round(maxBottom - finalY), SECTION_MIN_HEIGHT, SECTION_MAX_HEIGHT);
  draft.sectionBox.set(node.section.id, {
    x: finalX,
    y: finalY,
    w: finalW,
    h: finalH,
  });
}

// ---------------------------------------------------------------------------
// 阶段 2：顶层宏观单元构建与四种布局策略
// ---------------------------------------------------------------------------

function estimateTextNodeSize(node: BoardTextNode): { w: number; h: number } {
  if (node.kind === 'portal') {
    return {
      w: Math.round(finiteOr(node.width, 236)),
      h: Math.round(finiteOr(node.height, 118)),
    };
  }
  if (node.kind === 'sticky') {
    return {
      w: Math.round(finiteOr(node.width, 204)),
      h: Math.round(finiteOr(node.height, 128)),
    };
  }
  return {
    w: Math.round(finiteOr(node.width, 220)),
    h: Math.round(finiteOr(node.height, 48)),
  };
}

function buildMacroUnits(
  topSections: readonly SectionTreeNode[],
  looseCards: ReadonlyArray<{ item: ViewCardItem; card: Card }>,
  textNodes: readonly BoardTextNode[],
  cardHeights: Readonly<Record<string, number>>,
  draft: LayoutDraft,
): MacroUnit[] {
  const units: MacroUnit[] = [];
  for (const node of topSections) {
    const box = draft.sectionBox.get(node.section.id)!;
    const vis = sectionVisualRect(node.section, box);
    const orig = sectionRect(node.section);
    units.push({
      id: `sec:${node.section.id}`,
      kind: 'section',
      visualRect: { ...vis },
      origCx: orig.x + orig.width / 2,
      origCy: orig.y + orig.height / 2,
      locked: node.locked,
      sectionNode: node,
    });
  }
  for (const { item } of looseCards) {
    const x = Math.round(finiteOr(item.posX, CANVAS_ORIGIN_X));
    const y = Math.round(finiteOr(item.posY, CANVAS_ORIGIN_Y));
    const w = boardCardWidthOf(item);
    const h = estimateCardHeight(item, cardHeights);
    draft.cardPos.set(item.id, { x, y });
    units.push({
      id: `card:${item.id}`,
      kind: 'card',
      visualRect: { x, y, w, h },
      origCx: x + w / 2,
      origCy: y + h / 2,
      locked: Boolean(item.locked),
      cardItem: item,
    });
  }
  for (const node of textNodes) {
    const x = Math.round(finiteOr(node.posX, CANVAS_ORIGIN_X));
    const y = Math.round(finiteOr(node.posY, CANVAS_ORIGIN_Y));
    const { w, h } = estimateTextNodeSize(node);
    draft.textNodePos.set(node.id, { x, y });
    units.push({
      id: `text:${node.id}`,
      kind: 'textNode',
      visualRect: { x, y, w, h },
      origCx: x + w / 2,
      origCy: y + h / 2,
      locked: false,
      textNode: node,
    });
  }
  return units;
}

/** 把某个宏观单元平移到新的视觉左上角，同步移动其整棵子树、卡片或便签/传送门。 */
function placeMacroUnit(unit: MacroUnit, targetVisX: number, targetVisY: number, draft: LayoutDraft): void {
  if (unit.locked) return;
  const dx = Math.round(targetVisX - unit.visualRect.x);
  const dy = Math.round(targetVisY - unit.visualRect.y);
  if (dx === 0 && dy === 0) return;
  unit.visualRect.x += dx;
  unit.visualRect.y += dy;
  if (unit.kind === 'section' && unit.sectionNode) {
    translateSectionSubtree(unit.sectionNode, dx, dy, draft);
  } else if (unit.kind === 'card' && unit.cardItem) {
    const cur = draft.cardPos.get(unit.cardItem.id);
    if (cur) {
      draft.cardPos.set(unit.cardItem.id, { x: cur.x + dx, y: cur.y + dy });
    }
  } else if (unit.kind === 'textNode' && unit.textNode) {
    const cur = draft.textNodePos.get(unit.textNode.id);
    if (cur) {
      draft.textNodePos.set(unit.textNode.id, { x: cur.x + dx, y: cur.y + dy });
    }
  }
}

/** 推离与所有锁定静态障碍重叠的矩形（向下/向右寻找最小安全偏移）。 */
function avoidLockedObstacles(
  rect: Rect,
  obstacles: readonly Rect[],
  pad: number,
): { x: number; y: number } {
  let x = rect.x;
  let y = rect.y;
  for (let pass = 0; pass < 16; pass += 1) {
    let hit = false;
    for (const obs of obstacles) {
      if (rectsOverlap({ x, y, w: rect.w, h: rect.h }, obs, pad)) {
        const pushRight = obs.x + obs.w + pad - x;
        const pushDown = obs.y + obs.h + pad - y;
        if (pushDown <= pushRight) {
          y = Math.round(obs.y + obs.h + pad);
        } else {
          x = Math.round(obs.x + obs.w + pad);
        }
        hit = true;
      }
    }
    if (!hit) break;
  }
  return { x, y };
}

/** 若存在未锁定单元跑到负坐标或过于贴边，整体平移未锁定单元至安全正坐标区。 */
function normalizeUnlockedOrigin(units: readonly MacroUnit[], draft: LayoutDraft): void {
  const unlocked = units.filter((u) => !u.locked);
  if (unlocked.length === 0) return;
  const minX = Math.min(...unlocked.map((u) => u.visualRect.x));
  const minY = Math.min(...unlocked.map((u) => u.visualRect.y));
  const shiftX = minX < CANVAS_ORIGIN_X ? Math.round(CANVAS_ORIGIN_X - minX) : 0;
  const shiftY = minY < CANVAS_ORIGIN_Y ? Math.round(CANVAS_ORIGIN_Y - minY) : 0;
  if (shiftX === 0 && shiftY === 0) return;
  for (const u of unlocked) {
    placeMacroUnit(u, u.visualRect.x + shiftX, u.visualRect.y + shiftY, draft);
  }
}

/**
 * 策略 1：`gentle` 轻度规整 —— 保留用户大致方位，消除重叠并微对齐到 16px 韵律栅格。
 */
function layoutGentle(units: MacroUnit[], draft: LayoutDraft): void {
  if (units.length === 0) return;

  // 先对未锁定单元做 16px 栅格微吸附，让原本差几像素的卡片自然对齐
  for (const u of units) {
    if (u.locked) continue;
    const snappedX = Math.max(CANVAS_ORIGIN_X, Math.round(u.visualRect.x / 16) * 16);
    const snappedY = Math.max(CANVAS_ORIGIN_Y, Math.round(u.visualRect.y / 16) * 16);
    placeMacroUnit(u, snappedX, snappedY, draft);
  }

  // 迭代式最小平移量避碰（Overlap Removal）：保留原相对方位，消除一切重叠
  const maxIterations = 48;
  for (let iter = 0; iter < maxIterations; iter += 1) {
    let movedAny = false;
    for (let i = 0; i < units.length; i += 1) {
      for (let j = i + 1; j < units.length; j += 1) {
        const a = units[i];
        const b = units[j];
        if (a.locked && b.locked) continue;
        const pad = a.kind === 'section' || b.kind === 'section' ? 36 : LOOSE_CARD_GAP;
        if (!rectsOverlap(a.visualRect, b.visualRect, pad)) continue;

        const acx = a.visualRect.x + a.visualRect.w / 2;
        const acy = a.visualRect.y + a.visualRect.h / 2;
        const bcx = b.visualRect.x + b.visualRect.w / 2;
        const bcy = b.visualRect.y + b.visualRect.h / 2;

        const dxCenter = bcx - acx;
        const dyCenter = bcy - acy;
        const overlapX = (a.visualRect.w + b.visualRect.w) / 2 + pad - Math.abs(dxCenter);
        const overlapY = (a.visualRect.h + b.visualRect.h) / 2 + pad - Math.abs(dyCenter);
        if (overlapX <= 0 || overlapY <= 0) continue;

        // 优先沿穿透更浅的轴推开，保持用户心智方位变化最小
        let pushX = 0;
        let pushY = 0;
        if (overlapX < overlapY) {
          const sign = dxCenter !== 0 ? Math.sign(dxCenter) : (b.origCx >= a.origCx ? 1 : -1);
          pushX = sign * Math.ceil(overlapX);
        } else {
          const sign = dyCenter !== 0 ? Math.sign(dyCenter) : (b.origCy >= a.origCy ? 1 : -1);
          pushY = sign * Math.ceil(overlapY);
        }

        if (a.locked) {
          placeMacroUnit(b, b.visualRect.x + pushX, b.visualRect.y + pushY, draft);
        } else if (b.locked) {
          placeMacroUnit(a, a.visualRect.x - pushX, a.visualRect.y - pushY, draft);
        } else {
          const halfX = Math.round(pushX / 2);
          const halfY = Math.round(pushY / 2);
          placeMacroUnit(a, a.visualRect.x - halfX, a.visualRect.y - halfY, draft);
          placeMacroUnit(b, b.visualRect.x + (pushX - halfX), b.visualRect.y + (pushY - halfY), draft);
        }
        movedAny = true;
      }
    }
    if (!movedAny) break;
  }

  // 把非常接近（≤ 24px）的相邻未锁定单元顶边 / 左边对齐，提升视觉秩序感
  const unlocked = units.filter((u) => !u.locked);
  const byY = [...unlocked].sort((a, b) => a.visualRect.y - b.visualRect.y);
  for (let i = 1; i < byY.length; i += 1) {
    const prev = byY[i - 1];
    const cur = byY[i];
    const dy = prev.visualRect.y - cur.visualRect.y;
    if (Math.abs(dy) > 0 && Math.abs(dy) <= 20) {
      const candidate: Rect = { ...cur.visualRect, y: prev.visualRect.y };
      const collides = units.some((other) => other !== cur && rectsOverlap(candidate, other.visualRect, 20));
      if (!collides) placeMacroUnit(cur, candidate.x, candidate.y, draft);
    }
  }

  normalizeUnlockedOrigin(units, draft);
}

/**
 * 策略 3：`grid` 全局海报方阵 —— 顶层分区 16:10 宽屏 Shelf 装箱，游离卡统一码放在底部网格。
 */
function layoutPosterGrid(units: MacroUnit[], draft: LayoutDraft): void {
  const lockedObstacles = units.filter((u) => u.locked).map((u) => ({ ...u.visualRect }));
  const unlockedSections = units
    .filter((u) => !u.locked && u.kind === 'section')
    .sort((a, b) =>
      compareReadingOrder(
        { x: a.origCx, y: a.origCy, id: a.id },
        { x: b.origCx, y: b.origCy, id: b.id },
      ),
    );
  const unlockedCards = units
    .filter((u) => !u.locked && u.kind !== 'section')
    .sort((a, b) =>
      compareReadingOrder(
        { x: a.origCx, y: a.origCy, id: a.id },
        { x: b.origCx, y: b.origCy, id: b.id },
      ),
    );

  let cursorY = CANVAS_ORIGIN_Y;
  let maxGridRight = CANVAS_ORIGIN_X + 760;

  // 1) 顶层分区按 16:10 宽屏目标宽做 Shelf 装箱
  if (unlockedSections.length > 0) {
    const totalArea = unlockedSections.reduce(
      (sum, u) => sum + (u.visualRect.w + TOP_SECTION_GAP_X) * (u.visualRect.h + TOP_SECTION_GAP_Y),
      0,
    );
    const widest = Math.max(...unlockedSections.map((u) => u.visualRect.w));
    const targetRowWidth = Math.max(widest, Math.round(Math.sqrt(totalArea) * 1.45));

    let cursorX = CANVAS_ORIGIN_X;
    let rowHeight = 0;

    for (const unit of unlockedSections) {
      if (cursorX > CANVAS_ORIGIN_X && cursorX + unit.visualRect.w - CANVAS_ORIGIN_X > targetRowWidth) {
        cursorX = CANVAS_ORIGIN_X;
        cursorY += rowHeight + TOP_SECTION_GAP_Y;
        rowHeight = 0;
      }
      const safe = avoidLockedObstacles(
        { x: cursorX, y: cursorY, w: unit.visualRect.w, h: unit.visualRect.h },
        lockedObstacles,
        TOP_SECTION_GAP_X,
      );
      placeMacroUnit(unit, safe.x, safe.y, draft);
      cursorX = safe.x + unit.visualRect.w + TOP_SECTION_GAP_X;
      rowHeight = Math.max(rowHeight, (safe.y - cursorY) + unit.visualRect.h);
      maxGridRight = Math.max(maxGridRight, safe.x + unit.visualRect.w);
    }
    cursorY += rowHeight + TOP_SECTION_GAP_Y + 12;
  }

  // 2) 未归组游离卡：在分区方阵下方排成清爽均匀的多列网格
  if (unlockedCards.length > 0) {
    const cols =
      unlockedSections.length > 0
        ? Math.max(
            2,
            Math.min(
              6,
              Math.floor((maxGridRight - CANVAS_ORIGIN_X + LOOSE_CARD_GAP) / (BOARD_CARD_DEFAULT_WIDTH + LOOSE_CARD_GAP)),
            ),
          )
        : idealColumnsForCount(unlockedCards.length);

    for (let i = 0; i < unlockedCards.length; i += cols) {
      const row = unlockedCards.slice(i, i + cols);
      let cursorX = CANVAS_ORIGIN_X;
      let rowHeight = 0;
      for (const unit of row) {
        const safe = avoidLockedObstacles(
          { x: cursorX, y: cursorY, w: unit.visualRect.w, h: unit.visualRect.h },
          lockedObstacles,
          LOOSE_CARD_GAP,
        );
        placeMacroUnit(unit, safe.x, safe.y, draft);
        cursorX = safe.x + unit.visualRect.w + LOOSE_CARD_GAP;
        rowHeight = Math.max(rowHeight, (safe.y - cursorY) + unit.visualRect.h);
      }
      cursorY += rowHeight + LOOSE_CARD_GAP;
    }
  }
}

/**
 * 策略 2：`flow` 连线脉络 —— 破环保护的 Sugiyama 拓扑分层 + 重心法降交叉 + 孤立卡侧栏。
 * 返回被跨单元重排的连线 id 集合（可用于重置过时锚点让箭头走最短直达边）。
 */
function layoutFlowchart(
  units: MacroUnit[],
  edges: readonly BoardEdge[],
  rootSectionIdByCardId: ReadonlyMap<string, string>,
  draft: LayoutDraft,
): Set<string> {
  const unitById = new Map<string, MacroUnit>();
  for (const u of units) unitById.set(u.id, u);

  const macroKeyOfCard = (cardItemId: string): string | null => {
    const secId = rootSectionIdByCardId.get(cardItemId);
    if (secId) {
      const key = `sec:${secId}`;
      return unitById.has(key) ? key : null;
    }
    const key = `card:${cardItemId}`;
    return unitById.has(key) ? key : null;
  };

  // 聚合跨宏观单元的有向边
  const outNeighbors = new Map<string, Set<string>>();
  const inNeighbors = new Map<string, Set<string>>();
  const crossUnitEdgeIds = new Set<string>();
  const connectedIds = new Set<string>();

  for (const edge of edges) {
    const fromKey = macroKeyOfCard(edge.fromItemId);
    const toKey = macroKeyOfCard(edge.toItemId);
    if (!fromKey || !toKey || fromKey === toKey) continue;
    crossUnitEdgeIds.add(edge.id);
    connectedIds.add(fromKey);
    connectedIds.add(toKey);
    if (!outNeighbors.has(fromKey)) outNeighbors.set(fromKey, new Set());
    if (!inNeighbors.has(toKey)) inNeighbors.set(toKey, new Set());
    outNeighbors.get(fromKey)!.add(toKey);
    inNeighbors.get(toKey)!.add(fromKey);
  }

  // 如果整块白板没有任何跨单元连线，优雅回落到海报方阵
  if (connectedIds.size === 0) {
    layoutPosterGrid(units, draft);
    return crossUnitEdgeIds;
  }

  const unlockedConnected = units
    .filter((u) => !u.locked && connectedIds.has(u.id))
    .sort((a, b) =>
      compareReadingOrder(
        { x: a.origCx, y: a.origCy, id: a.id },
        { x: b.origCx, y: b.origCy, id: b.id },
      ),
    );
  const unlockedIsolated = units
    .filter((u) => !u.locked && !connectedIds.has(u.id))
    .sort((a, b) =>
      compareReadingOrder(
        { x: a.origCx, y: a.origCy, id: a.id },
        { x: b.origCx, y: b.origCy, id: b.id },
      ),
    );
  const lockedObstacles = units.filter((u) => u.locked).map((u) => ({ ...u.visualRect }));

  // 1) 破环（DFS 回边消除，保证 DAG 可分层）
  const activeIds = new Set(unlockedConnected.map((u) => u.id));
  const dagOut = new Map<string, string[]>();
  const dagIn = new Map<string, string[]>();
  for (const id of activeIds) {
    dagOut.set(id, []);
    dagIn.set(id, []);
  }
  const color = new Map<string, 0 | 1 | 2>(); // 0=未访, 1=栈中, 2=完成
  const dfsBreakCycle = (u: string) => {
    color.set(u, 1);
    const outs = [...(outNeighbors.get(u) ?? [])].filter((v) => activeIds.has(v));
    for (const v of outs) {
      const c = color.get(v) ?? 0;
      if (c === 1) continue; // 回边跳过，打破环
      dagOut.get(u)!.push(v);
      dagIn.get(v)!.push(u);
      if (c === 0) dfsBreakCycle(v);
    }
    color.set(u, 2);
  };
  // 优先从入度为 0 的源点出发，保证流程主干方向忠于用户箭头
  const sourcesFirst = [...unlockedConnected].sort((a, b) => {
    const inA = [...(inNeighbors.get(a.id) ?? [])].filter((x) => activeIds.has(x)).length;
    const inB = [...(inNeighbors.get(b.id) ?? [])].filter((x) => activeIds.has(x)).length;
    if (inA !== inB) return inA - inB;
    return compareReadingOrder(
      { x: a.origCx, y: a.origCy, id: a.id },
      { x: b.origCx, y: b.origCy, id: b.id },
    );
  });
  for (const u of sourcesFirst) {
    if ((color.get(u.id) ?? 0) === 0) dfsBreakCycle(u.id);
  }

  // 2) 最长路径拓扑分层（Kahn 算法）
  const inDeg = new Map<string, number>();
  const layerOf = new Map<string, number>();
  const queue: string[] = [];
  for (const u of sourcesFirst) {
    const deg = dagIn.get(u.id)?.length ?? 0;
    inDeg.set(u.id, deg);
    layerOf.set(u.id, 0);
    if (deg === 0) queue.push(u.id);
  }
  let head = 0;
  while (head < queue.length) {
    const u = queue[head++];
    const nextLayer = (layerOf.get(u) ?? 0) + 1;
    for (const v of dagOut.get(u) ?? []) {
      if (nextLayer > (layerOf.get(v) ?? 0)) layerOf.set(v, nextLayer);
      const rem = (inDeg.get(v) ?? 1) - 1;
      inDeg.set(v, rem);
      if (rem === 0) queue.push(v);
    }
  }

  const maxLayer = Math.max(0, ...layerOf.values());
  const layers: MacroUnit[][] = Array.from({ length: maxLayer + 1 }, () => []);
  for (const u of unlockedConnected) {
    layers[layerOf.get(u.id) ?? 0].push(u);
  }

  // 3) 重心法（Barycenter）双遍降交叉排序
  const orderIndex = new Map<string, number>();
  const refreshOrder = () => {
    for (const layer of layers) {
      layer.forEach((u, idx) => orderIndex.set(u.id, idx));
    }
  };
  refreshOrder();

  for (let pass = 0; pass < 2; pass += 1) {
    // 正向：按前驱均值排
    for (let l = 1; l < layers.length; l += 1) {
      layers[l].sort((a, b) => {
        const predsA = dagIn.get(a.id) ?? [];
        const predsB = dagIn.get(b.id) ?? [];
        const avgA =
          predsA.length > 0
            ? predsA.reduce((s, p) => s + (orderIndex.get(p) ?? 0), 0) / predsA.length
            : orderIndex.get(a.id) ?? 0;
        const avgB =
          predsB.length > 0
            ? predsB.reduce((s, p) => s + (orderIndex.get(p) ?? 0), 0) / predsB.length
            : orderIndex.get(b.id) ?? 0;
        if (Math.abs(avgA - avgB) > 0.01) return avgA - avgB;
        return a.origCx - b.origCx;
      });
      refreshOrder();
    }
    // 反向：按后继均值排
    for (let l = layers.length - 2; l >= 0; l -= 1) {
      layers[l].sort((a, b) => {
        const succA = dagOut.get(a.id) ?? [];
        const succB = dagOut.get(b.id) ?? [];
        const avgA =
          succA.length > 0
            ? succA.reduce((s, p) => s + (orderIndex.get(p) ?? 0), 0) / succA.length
            : orderIndex.get(a.id) ?? 0;
        const avgB =
          succB.length > 0
            ? succB.reduce((s, p) => s + (orderIndex.get(p) ?? 0), 0) / succB.length
            : orderIndex.get(b.id) ?? 0;
        if (Math.abs(avgA - avgB) > 0.01) return avgA - avgB;
        return a.origCx - b.origCx;
      });
      refreshOrder();
    }
  }

  // 4) 智能选择流向：大宽幅分区链走自上而下（TB），紧凑卡片链走自左而右（LR）
  const avgWidth =
    unlockedConnected.reduce((s, u) => s + u.visualRect.w, 0) / Math.max(1, unlockedConnected.length);
  const avgHeight =
    unlockedConnected.reduce((s, u) => s + u.visualRect.h, 0) / Math.max(1, unlockedConnected.length);
  const hasWideSections = unlockedConnected.some((u) => u.kind === 'section' && u.visualRect.w >= 460);
  const orientation: 'TB' | 'LR' = hasWideSections || avgWidth > avgHeight * 1.9 ? 'TB' : 'LR';

  const LAYER_GAP = 72;
  const SIBLING_GAP = 48;
  let flowMaxX = CANVAS_ORIGIN_X;
  let flowMaxY = CANVAS_ORIGIN_Y;

  if (orientation === 'TB') {
    const rowWidths = layers.map((layer) =>
      layer.reduce((s, u) => s + u.visualRect.w, 0) + Math.max(0, layer.length - 1) * SIBLING_GAP,
    );
    const maxRowWidth = Math.max(0, ...rowWidths);
    let cursorY = CANVAS_ORIGIN_Y;

    layers.forEach((layer, idx) => {
      if (layer.length === 0) return;
      let cursorX = CANVAS_ORIGIN_X + Math.round((maxRowWidth - rowWidths[idx]) / 2);
      let rowH = 0;
      for (const u of layer) {
        const safe = avoidLockedObstacles(
          { x: cursorX, y: cursorY, w: u.visualRect.w, h: u.visualRect.h },
          lockedObstacles,
          SIBLING_GAP,
        );
        placeMacroUnit(u, safe.x, safe.y, draft);
        cursorX = safe.x + u.visualRect.w + SIBLING_GAP;
        rowH = Math.max(rowH, (safe.y - cursorY) + u.visualRect.h);
        flowMaxX = Math.max(flowMaxX, safe.x + u.visualRect.w);
        flowMaxY = Math.max(flowMaxY, safe.y + u.visualRect.h);
      }
      cursorY += rowH + LAYER_GAP;
    });
  } else {
    const colHeights = layers.map((layer) =>
      layer.reduce((s, u) => s + u.visualRect.h, 0) + Math.max(0, layer.length - 1) * SIBLING_GAP,
    );
    const maxColHeight = Math.max(0, ...colHeights);
    let cursorX = CANVAS_ORIGIN_X;

    layers.forEach((layer, idx) => {
      if (layer.length === 0) return;
      let cursorY = CANVAS_ORIGIN_Y + Math.round((maxColHeight - colHeights[idx]) / 2);
      let colW = 0;
      for (const u of layer) {
        const safe = avoidLockedObstacles(
          { x: cursorX, y: cursorY, w: u.visualRect.w, h: u.visualRect.h },
          lockedObstacles,
          SIBLING_GAP,
        );
        placeMacroUnit(u, safe.x, safe.y, draft);
        cursorY = safe.y + u.visualRect.h + SIBLING_GAP;
        colW = Math.max(colW, (safe.x - cursorX) + u.visualRect.w);
        flowMaxX = Math.max(flowMaxX, safe.x + u.visualRect.w);
        flowMaxY = Math.max(flowMaxY, safe.y + u.visualRect.h);
      }
      cursorX += colW + LAYER_GAP;
    });
  }

  // 5) 孤立的未连线分区/散卡：整齐码放在主流程右侧的独立列区
  if (unlockedIsolated.length > 0) {
    const sidebarX = Math.round(flowMaxX + 80);
    let cursorY = CANVAS_ORIGIN_Y;
    const isoCols = unlockedIsolated.length <= 4 ? 1 : 2;
    for (let i = 0; i < unlockedIsolated.length; i += isoCols) {
      const row = unlockedIsolated.slice(i, i + isoCols);
      let cursorX = sidebarX;
      let rowH = 0;
      for (const u of row) {
        const safe = avoidLockedObstacles(
          { x: cursorX, y: cursorY, w: u.visualRect.w, h: u.visualRect.h },
          lockedObstacles,
          LOOSE_CARD_GAP,
        );
        placeMacroUnit(u, safe.x, safe.y, draft);
        cursorX = safe.x + u.visualRect.w + LOOSE_CARD_GAP;
        rowH = Math.max(rowH, u.visualRect.h);
      }
      cursorY += rowH + LOOSE_CARD_GAP;
    }
  }

  return crossUnitEdgeIds;
}

// ---------------------------------------------------------------------------
// 策略 4：`cluster` 智能归类 —— 离线语义聚类未归组散卡并自动新建分区
// ---------------------------------------------------------------------------

interface LooseCluster {
  title: string;
  color: SectionColor;
  itemIds: string[];
}

function pickClusterTitle(
  entries: ReadonlyArray<{ item: ViewCardItem; card: Card }>,
  vectors: ReadonlyMap<string, Map<string, number>>,
  usedTitles: Set<string>,
  clusterIndex: number,
): string {
  // 1) 优先用该簇内出现次数 >= 2 的高频 #标签
  const tagFreq = new Map<string, number>();
  for (const { card } of entries) {
    for (const tag of selectCardTags(card)) {
      const clean = tag.replace(/^#/, '').trim();
      if (!clean) continue;
      tagFreq.set(clean, (tagFreq.get(clean) ?? 0) + 1);
    }
  }
  const topTag = [...tagFreq.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .find(([tag, count]) => count >= 2 && !usedTitles.has(tag));
  if (topTag) {
    const title = topTag[0].slice(0, 18);
    usedTitles.add(title);
    return title;
  }

  // 2) 其次用簇内卡片之间最常共享的概念词（TF-IDF c-TF-IDF 近似）
  const termScore = new Map<string, number>();
  for (const { card } of entries) {
    const vec = vectors.get(card.id);
    if (!vec) continue;
    for (const [term, weight] of vec) {
      if (term.length < 2) continue;
      termScore.set(term, (termScore.get(term) ?? 0) + weight);
    }
  }
  for (let i = 0; i < entries.length; i += 1) {
    for (let j = i + 1; j < entries.length; j += 1) {
      const va = vectors.get(entries[i].card.id);
      const vb = vectors.get(entries[j].card.id);
      if (!va || !vb) continue;
      for (const term of sharedConceptTerms(va, vb, 3)) {
        termScore.set(term, (termScore.get(term) ?? 0) + 1.2);
      }
    }
  }
  const topTerm = [...termScore.entries()]
    .sort((a, b) => b[1] - a[1])
    .find(([term]) => !usedTitles.has(term) && term.trim().length >= 2);
  if (topTerm) {
    const title = topTerm[0].slice(0, 18);
    usedTitles.add(title);
    return title;
  }

  // 3) 兜底：取簇内第一张卡片的精简标题
  const firstLabel = cardLabel(entries[0].card).trim().slice(0, 12);
  const fallback =
    firstLabel && !usedTitles.has(`${firstLabel} 相关`)
      ? `${firstLabel} 相关`
      : `主题分组 ${clusterIndex + 1}`;
  usedTitles.add(fallback);
  return fallback;
}

function clusterLooseCardsOffline(
  db: CrystalDb,
  looseCards: ReadonlyArray<{ item: ViewCardItem; card: Card }>,
  edges: readonly BoardEdge[],
  existingSectionCount: number,
  existingTitles: ReadonlySet<string>,
): LooseCluster[] {
  const candidates = looseCards.filter(({ item }) => !item.locked);
  if (candidates.length < 2) return [];

  const semanticIndex = buildLocalSemanticVectors(db);
  const vectors = semanticIndex.vectors;
  const norms = semanticIndex.norms;
  const n = candidates.length;
  const itemIdxById = new Map<string, number>();
  candidates.forEach((e, i) => itemIdxById.set(e.item.id, i));

  // 构造对称相似度矩阵（连线 + 共享标签 + 离线 TF-IDF 余弦）
  const sim: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (const edge of edges) {
    const i = itemIdxById.get(edge.fromItemId);
    const j = itemIdxById.get(edge.toItemId);
    if (i !== undefined && j !== undefined && i !== j) {
      sim[i][j] += 0.6;
      sim[j][i] += 0.6;
    }
  }
  for (let i = 0; i < n; i += 1) {
    const cardA = candidates[i].card;
    const tagsA = new Set(selectCardTags(cardA));
    const vecA = vectors.get(cardA.id);
    const normA = norms.get(cardA.id);
    for (let j = i + 1; j < n; j += 1) {
      const cardB = candidates[j].card;
      let score = sim[i][j];
      if (tagsA.size > 0) {
        const tagsB = selectCardTags(cardB);
        let sharedTags = 0;
        for (const t of tagsB) if (tagsA.has(t)) sharedTags += 1;
        if (sharedTags > 0) score += Math.min(0.65, sharedTags * 0.38);
      }
      const vecB = vectors.get(cardB.id);
      if (vecA && vecB) {
        score += localSparseCosine(vecA, vecB, normA, norms.get(cardB.id)) * 0.9;
      }
      sim[i][j] = score;
      sim[j][i] = score;
    }
  }

  // 贪心凝聚聚类（Single/Average-link 混合，限制单簇上限 6 张以防全部粘成一团）
  const MAX_CLUSTER_SIZE = 6;
  const SIM_THRESHOLD = 0.22;
  const groups: number[][] = Array.from({ length: n }, (_, i) => [i]);

  while (groups.length > 1) {
    let bestA = -1;
    let bestB = -1;
    let bestScore = SIM_THRESHOLD;
    for (let a = 0; a < groups.length; a += 1) {
      for (let b = a + 1; b < groups.length; b += 1) {
        if (groups[a].length + groups[b].length > MAX_CLUSTER_SIZE) continue;
        let sum = 0;
        let pairs = 0;
        for (const i of groups[a]) {
          for (const j of groups[b]) {
            sum += sim[i][j];
            pairs += 1;
          }
        }
        const avg = pairs > 0 ? sum / pairs : 0;
        if (avg > bestScore) {
          bestScore = avg;
          bestA = a;
          bestB = b;
        }
      }
    }
    if (bestA < 0 || bestB < 0) break;
    groups[bestA] = [...groups[bestA], ...groups[bestB]];
    groups.splice(bestB, 1);
  }

  // 仅保留 >= 2 张卡的语义簇；若所有散卡完全零相似但数量 >= 3，则归入一个「整理速记」区
  let multiGroups = groups.filter((g) => g.length >= 2);
  if (multiGroups.length === 0 && n >= 3) {
    multiGroups = [Array.from({ length: Math.min(n, 6) }, (_, i) => i)];
  }
  if (multiGroups.length === 0) return [];

  const usedTitles = new Set<string>(existingTitles);
  const clusters: LooseCluster[] = [];
  multiGroups.forEach((idxs, cIdx) => {
    const entries = idxs.map((i) => candidates[i]);
    const title = pickClusterTitle(entries, vectors, usedTitles, cIdx);
    const color = SECTION_COLORS[(existingSectionCount + cIdx) % SECTION_COLORS.length];
    clusters.push({
      title,
      color,
      itemIds: entries.map((e) => e.item.id),
    });
  });

  return clusters;
}

// ---------------------------------------------------------------------------
// 公开主入口：organizeBoard
// ---------------------------------------------------------------------------

/**
 * 一键整理整块白板（纯函数，不修改原 `db`）。
 * 可直接传入 `store.commit(result.db, true)` 进入单步撤回栈。
 */
export function organizeBoard(
  db: CrystalDb,
  viewId: string,
  options: BoardOrganizeOptions = {},
): BoardOrganizeResult {
  const mode: BoardOrganizeMode = options.mode ?? 'gentle';
  const cardHeights = options.cardHeights ?? {};

  const view = db.views.find((v) => v.id === viewId);
  if (!view || view.viewType !== 'board' || isBoardLocked(view)) {
    return {
      db,
      summary: {
        mode,
        changed: false,
        movedCards: 0,
        movedSections: 0,
        createdSections: 0,
        skippedLocked: 0,
      },
    };
  }

  let workingDb = db;
  let createdSections = 0;
  const timestamp = Date.now();

  // 若选择「智能归类」，先把未归组的未锁定散卡离线聚类并新建分区
  if (mode === 'cluster') {
    const preForest = buildSectionForest(workingDb, viewId);
    const edges = viewEdges(view);
    const existingSections = workingDb.viewItems.filter(
      (item): item is ViewSectionItem => item.viewId === viewId && isViewSectionItem(item),
    );
    const existingTitles = new Set(existingSections.map((s) => s.title.trim()));
    const clusters = clusterLooseCardsOffline(
      workingDb,
      preForest.looseCards,
      edges,
      existingSections.length,
      existingTitles,
    );

    if (clusters.length > 0) {
      let lastOrder = existingSections.reduce<string | undefined>(
        (acc, s) => (!acc || s.sortOrder > acc ? s.sortOrder : acc),
        undefined,
      );
      const newSections: ViewSectionItem[] = [];
      const cardNewParent = new Map<string, string>();

      for (const cluster of clusters) {
        const secId = newId('vi');
        const nextOrder = orderBetween(lastOrder ?? null, null);
        lastOrder = nextOrder;
        // 初始坐标取簇内卡片左上角，随后会由方阵排版统一排齐
        const clusterItems = preForest.looseCards.filter((e) => cluster.itemIds.includes(e.item.id));
        const minX = Math.max(
          CANVAS_ORIGIN_X,
          Math.round(Math.min(...clusterItems.map((e) => finiteOr(e.item.posX, CANVAS_ORIGIN_X)))),
        );
        const minY = Math.max(
          CANVAS_ORIGIN_Y,
          Math.round(Math.min(...clusterItems.map((e) => finiteOr(e.item.posY, CANVAS_ORIGIN_Y)))),
        );
        newSections.push({
          id: secId,
          viewId,
          itemKind: 'section',
          title: cluster.title,
          posX: minX,
          posY: minY,
          width: BOARD_CARD_DEFAULT_WIDTH * 2 + 40,
          height: DEFAULT_CARD_HEIGHT + 80,
          color: cluster.color,
          sortOrder: nextOrder,
          createdAt: timestamp,
          updatedAt: timestamp,
        });
        for (const itemId of cluster.itemIds) {
          cardNewParent.set(itemId, secId);
        }
      }

      createdSections = newSections.length;
      const updatedItems: ViewItem[] = [
        ...workingDb.viewItems.map((entry) => {
          if (entry.viewId !== viewId || !isViewCardItem(entry)) return entry;
          const nextParent = cardNewParent.get(entry.id);
          if (!nextParent) return entry;
          return { ...entry, parentItemId: nextParent, updatedAt: timestamp };
        }),
        ...newSections,
      ];
      workingDb = { ...workingDb, viewItems: updatedItems };
    }
  }

  const { topSections, rootSectionIdByCardId, looseCards } = buildSectionForest(workingDb, viewId);
  const textNodes = view.config?.boardTextNodes ?? [];
  if (topSections.length === 0 && looseCards.length === 0 && textNodes.length === 0) {
    return {
      db,
      summary: {
        mode,
        changed: false,
        movedCards: 0,
        movedSections: 0,
        createdSections: 0,
        skippedLocked: 0,
      },
    };
  }

  const draft: LayoutDraft = {
    cardPos: new Map(),
    sectionBox: new Map(),
    textNodePos: new Map(),
  };

  // Step 1：自底向上整理每个分区内部
  for (const root of topSections) {
    layoutSectionInternalsBottomUp(root, cardHeights, draft);
  }

  // Step 2：构造顶层宏观单元并执行对应模式排版
  const units = buildMacroUnits(topSections, looseCards, textNodes, cardHeights, draft);
  const edges = viewEdges(view);
  let resetAllAnchors = false;
  let resetAnchorEdgeIds: Set<string> | null = null;

  if (mode === 'gentle') {
    layoutGentle(units, draft);
  } else if (mode === 'flow') {
    resetAnchorEdgeIds = layoutFlowchart(units, edges, rootSectionIdByCardId, draft);
  } else {
    // 'grid' 与 'cluster' 均以清爽的 16:10 宽屏海报方阵收尾，并清空陈旧手工锚点避免箭头绕远路
    layoutPosterGrid(units, draft);
    resetAllAnchors = true;
  }

  // Step 3：写回不可变 CrystalDb，严格校验非负整数与尺寸安全区间
  let movedCards = 0;
  let movedSections = 0;
  let skippedLocked = 0;

  // 标记处于锁定分区内的锁定态集合，绝不改写其坐标
  const lockedSectionIds = new Set<string>();
  const markLocked = (node: SectionTreeNode) => {
    if (node.locked) lockedSectionIds.add(node.section.id);
    for (const child of node.childSections) markLocked(child);
  };
  for (const root of topSections) markLocked(root);

  const nextViewItems: ViewItem[] = workingDb.viewItems.map((entry) => {
    if (entry.viewId !== viewId) return entry;

    if (isViewSectionItem(entry)) {
      if (lockedSectionIds.has(entry.id)) {
        skippedLocked += 1;
        return entry;
      }
      const nextBox = draft.sectionBox.get(entry.id);
      if (!nextBox) return entry;
      const posX = Math.max(0, Math.round(nextBox.x));
      const posY = Math.max(0, Math.round(nextBox.y));
      const width = clamp(Math.round(nextBox.w), SECTION_MIN_WIDTH, SECTION_MAX_WIDTH);
      const height = clamp(Math.round(nextBox.h), SECTION_MIN_HEIGHT, SECTION_MAX_HEIGHT);
      if (
        posX === entry.posX &&
        posY === entry.posY &&
        width === entry.width &&
        height === entry.height
      ) {
        return entry;
      }
      movedSections += 1;
      return {
        ...entry,
        posX,
        posY,
        width,
        height,
        updatedAt: timestamp,
      };
    }

    if (isViewCardItem(entry)) {
      const parentLocked = Boolean(entry.parentItemId && lockedSectionIds.has(entry.parentItemId));
      if (entry.locked || parentLocked) {
        skippedLocked += 1;
        return entry;
      }
      const nextPos = draft.cardPos.get(entry.id);
      if (!nextPos) return entry;
      const posX = Math.max(0, Math.round(nextPos.x));
      const posY = Math.max(0, Math.round(nextPos.y));
      if (posX === entry.posX && posY === entry.posY) {
        return entry;
      }
      movedCards += 1;
      return {
        ...entry,
        posX,
        posY,
        updatedAt: timestamp,
      };
    }

    return entry;
  });

  // 更新连线锚点（flow/grid/cluster 自动走最短相对边）与便签/标注/传送门坐标
  let nextViews = workingDb.views;
  let edgesTouched = false;
  let textNodesTouched = false;
  let nextEdges = view.config?.edges;
  if (
    view.config?.edges?.length &&
    (resetAllAnchors || (resetAnchorEdgeIds && resetAnchorEdgeIds.size > 0))
  ) {
    nextEdges = view.config.edges.map((edge) => {
      if (!resetAllAnchors && (!resetAnchorEdgeIds || !resetAnchorEdgeIds.has(edge.id))) return edge;
      if (edge.fromAnchor === undefined && edge.toAnchor === undefined) return edge;
      edgesTouched = true;
      const { fromAnchor: _fa, toAnchor: _ta, ...rest } = edge;
      return rest;
    });
  }
  let nextTextNodes = view.config?.boardTextNodes;
  if (textNodes.length > 0) {
    nextTextNodes = textNodes.map((node) => {
      const nextPos = draft.textNodePos.get(node.id);
      if (!nextPos) return node;
      const posX = Math.max(0, Math.round(nextPos.x));
      const posY = Math.max(0, Math.round(nextPos.y));
      if (posX === node.posX && posY === node.posY) return node;
      textNodesTouched = true;
      return { ...node, posX, posY };
    });
  }
  if (edgesTouched || textNodesTouched) {
    nextViews = workingDb.views.map((v) =>
      v.id === viewId
        ? {
            ...v,
            config: {
              ...(v.config ?? {}),
              ...(edgesTouched && nextEdges ? { edges: nextEdges } : {}),
              ...(textNodesTouched && nextTextNodes ? { boardTextNodes: nextTextNodes } : {}),
            },
            updatedAt: timestamp,
          }
        : v,
    );
  }

  const changed =
    createdSections > 0 || movedCards > 0 || movedSections > 0 || edgesTouched || textNodesTouched;
  if (!changed) {
    return {
      db,
      summary: {
        mode,
        changed: false,
        movedCards: 0,
        movedSections: 0,
        createdSections: 0,
        skippedLocked,
      },
    };
  }

  return {
    db: {
      ...workingDb,
      views: nextViews,
      viewItems: nextViewItems,
    },
    summary: {
      mode,
      changed: true,
      movedCards,
      movedSections,
      createdSections,
      skippedLocked,
    },
  };
}
