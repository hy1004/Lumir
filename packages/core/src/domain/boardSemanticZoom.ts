/**
 * 白板四级语义缩放引擎（Board Semantic Zoom · 4-Tier LOD）。
 *
 * 与「知识地图」形成互补但不破坏白板自由排版：
 * - 永不修改数据库里的 `item.displayMode` 或卡片/分区坐标（100% 非破坏性视图投影）；
 * - 缩放范围 `0.22 – 2.20`，随缩放倍率自动切换四档可读粒度：
 *   - L1 分区鸟瞰（`< 0.48`）：顶层分区呈现建筑海报式宏观总览（大标题 + 子分区 + 核心卡纲要），
 *     点一下直接平滑飞入；游离卡自动转为高可读标题牌；
 *   - L2 标题纲要（`0.48 – 0.78`）：分区恢复并自动放大标题，所有卡片原地转为大字号标题纲要卡
 *     （锁住原始几何占位高度，缩放零抖动、连线不跳位）；
 *   - L3 标准摘要（`0.78 – 1.38`）：标准工作态，遵循每张卡自身的 `folded / compact / full`；
 *   - L4 全文精读（`>= 1.38`）：视口内的 `compact` 卡片自动展开富文本全文与活体交互卡，
 *     拉近即可直接精读，无需逐张手动点展开。
 */

import type { DisplayMode } from './types';

export type BoardZoomTier = 1 | 2 | 3 | 4;

export type BoardCardZoomLod =
  | 'macro_ghost'
  | 'macro_landmark'
  | 'outline'
  | 'normal'
  | 'reading';

export const BOARD_ZOOM_MIN = 0.22;
export const BOARD_ZOOM_MAX = 2.2;

export const BOARD_TIER_THRESHOLDS = {
  outline: 0.48,
  summary: 0.78,
  reading: 1.38,
} as const;

export const BOARD_TIER_SNAP_ZOOMS: Record<BoardZoomTier, number> = {
  1: 0.34,
  2: 0.62,
  3: 1.0,
  4: 1.56,
};

export function resolveBoardZoomTier(zoom: number): BoardZoomTier {
  if (!Number.isFinite(zoom)) return 3;
  if (zoom < BOARD_TIER_THRESHOLDS.outline) return 1;
  if (zoom < BOARD_TIER_THRESHOLDS.summary) return 2;
  if (zoom < BOARD_TIER_THRESHOLDS.reading) return 3;
  return 4;
}

export interface ResolveBoardCardLodInput {
  zoom: number;
  enabled: boolean;
  itemDisplayMode: DisplayMode;
  /** 该卡是否位于某个展开的顶层/嵌套分区之内 */
  inSection: boolean;
  /** 当前是否处于选中 / 悬停 / 拖拽 / 正在编辑连接状态 */
  isActive: boolean;
  /** 是否与当前画布视口相交（用于 L4 按需展开，避免屏外大批量富文本重排） */
  inViewport: boolean;
}

export interface ResolvedBoardCardLod {
  tier: BoardZoomTier;
  lod: BoardCardZoomLod;
  effectiveDisplayMode: DisplayMode;
}

export function resolveBoardCardLod(input: ResolveBoardCardLodInput): ResolvedBoardCardLod {
  const tier = resolveBoardZoomTier(input.zoom);
  if (!input.enabled) {
    return { tier, lod: 'normal', effectiveDisplayMode: input.itemDisplayMode };
  }

  if (tier === 1) {
    if (input.inSection && !input.isActive) {
      return { tier, lod: 'macro_ghost', effectiveDisplayMode: 'folded' };
    }
    return { tier, lod: 'macro_landmark', effectiveDisplayMode: 'folded' };
  }

  if (tier === 2) {
    return { tier, lod: 'outline', effectiveDisplayMode: 'folded' };
  }

  if (tier === 4) {
    if (input.itemDisplayMode === 'compact' && (input.inViewport || input.isActive)) {
      return { tier, lod: 'reading', effectiveDisplayMode: 'full' };
    }
    if (input.itemDisplayMode === 'full') {
      return { tier, lod: 'reading', effectiveDisplayMode: 'full' };
    }
    return { tier, lod: 'normal', effectiveDisplayMode: input.itemDisplayMode };
  }

  return { tier, lod: 'normal', effectiveDisplayMode: input.itemDisplayMode };
}

/** L1 鸟瞰下：顶层未折叠分区显示宏观海报封面（点击直飞进入该分区）。 */
export function shouldShowSectionMacroCover(
  depth: number,
  collapsed: boolean,
  tier: BoardZoomTier,
  enabled: boolean,
): boolean {
  return enabled && tier === 1 && depth === 0 && !collapsed;
}

/** L1 鸟瞰下：隐藏嵌套子分区细碎框线，由顶层海报里的子分区胶囊统一呈现。 */
export function shouldHideSubSectionInMacro(
  depth: number,
  tier: BoardZoomTier,
  enabled: boolean,
): boolean {
  return enabled && tier === 1 && depth > 0;
}

/** L1 鸟瞰下隐藏非悬停/非编辑连线关系词胶囊，避免微型胶囊挤成一团。 */
export function shouldShowEdgeLabelAtZoom(
  tier: BoardZoomTier,
  enabled: boolean,
  hovered: boolean,
  editing: boolean,
): boolean {
  return !enabled || tier >= 2 || hovered || editing;
}

/** 区域/纲要级分区标题反缩放补偿倍率，保证缩小时分区标题依旧清晰易读。 */
export function computeSectionTitleScale(zoom: number, enabled: boolean): number {
  if (zoom >= 0.72) return 1;
  const ceiling = enabled ? 1.95 : 1.75;
  return Math.min(ceiling, Math.max(1, 0.72 / Math.max(0.22, zoom)));
}

/** 判断世界坐标矩形是否与当前画布视口相交（带屏幕像素缓冲边距）。 */
export function rectIntersectsBoardViewport(
  rect: { x: number; y: number; width: number; height: number },
  camera: { x: number; y: number; zoom: number },
  viewport: { width: number; height: number },
  marginPx = 140,
): boolean {
  if (viewport.width <= 0 || viewport.height <= 0 || camera.zoom <= 0) return true;
  const screenLeft = rect.x * camera.zoom + camera.x;
  const screenTop = rect.y * camera.zoom + camera.y;
  const screenRight = (rect.x + rect.width) * camera.zoom + camera.x;
  const screenBottom = (rect.y + rect.height) * camera.zoom + camera.y;
  return (
    screenRight >= -marginPx &&
    screenLeft <= viewport.width + marginPx &&
    screenBottom >= -marginPx &&
    screenTop <= viewport.height + marginPx
  );
}
