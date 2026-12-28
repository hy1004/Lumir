import { describe, expect, it } from 'vitest';
import { resolveLanguage, tr, viewTypeLabel } from '@/i18n';
import { normalizeDb } from '@lumir/core/domain/migrate';
import { formatMonthDay, formatReadableDate } from '@lumir/core/lib/date';
import {
  DOCK_SPLIT_WIDTH_DEFAULT,
  DOCK_SPLIT_WIDTH_MAX,
  DOCK_SPLIT_WIDTH_MIN,
  DOCK_WIDTH_DEFAULT,
  DOCK_WIDTH_MAX,
  DOCK_WIDTH_MIN,
  SIDEBAR_WIDTH_DEFAULT,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
  SPLIT_RATIO_DEFAULT,
  SPLIT_RATIO_MAX,
  SPLIT_RATIO_MIN,
  clampDockSplitWidth,
  clampDockWidth,
  clampSidebarWidth,
  clampSplitRatio,
  computeDropSplitZone,
  decodeDraggedRoute,
  encodeDraggedRoute,
  nextQuickViewTitle,
  reorderTabs,
  shouldAutoCollapseDockOnSplit,
} from '@/app/workspaceLayout';

describe('bilingual i18n helpers & prefs persistence', () => {
  it('resolves language with zh fallback and translates strings/view types', () => {
    expect(resolveLanguage(undefined)).toBe('zh');
    expect(resolveLanguage(null)).toBe('zh');
    expect(resolveLanguage({})).toBe('zh');
    expect(resolveLanguage({ language: 'zh' })).toBe('zh');
    expect(resolveLanguage({ language: 'en' })).toBe('en');

    expect(tr('zh', '起始页', 'Home')).toBe('起始页');
    expect(tr('en', '起始页', 'Home')).toBe('Home');

    expect(viewTypeLabel('zh', 'board')).toBe('自由白板');
    expect(viewTypeLabel('en', 'board')).toBe('Whiteboard');
    expect(viewTypeLabel('en', 'pdf')).toBe('PDF Reader');
  });

  it('preserves valid prefs.language in normalizeDb and drops invalid values', () => {
    const dbEn = normalizeDb({
      libraries: [],
      views: [],
      viewItems: [],
      cards: [],
      bindings: [],
      prefs: { language: 'en' },
    });
    expect(dbEn.prefs.language).toBe('en');

    const dbZh = normalizeDb({
      libraries: [],
      views: [],
      viewItems: [],
      cards: [],
      bindings: [],
      prefs: { language: 'zh' },
    });
    expect(dbZh.prefs.language).toBe('zh');

    const dbInvalid = normalizeDb({
      libraries: [],
      views: [],
      viewItems: [],
      cards: [],
      bindings: [],
      prefs: { language: 'fr' },
    });
    expect(dbInvalid.prefs.language).toBeUndefined();
  });

  it('formats dates in Chinese by default and English when lang is en', () => {
    expect(formatMonthDay('2026-12-18')).toBe('12月18日 周五');
    expect(formatMonthDay('2026-12-18', 'zh')).toBe('12月18日 周五');
    expect(formatMonthDay('2026-12-18', 'en')).toBe('Dec 18 Fri');

    expect(formatReadableDate('2026-12-18', '2026-12-18')).toContain('今天');
    expect(formatReadableDate('2026-12-18', '2026-12-18', 'en')).toBe('Today · Dec 18');
    expect(formatReadableDate('2026-12-17', '2026-12-18', 'en')).toBe('Yesterday · Dec 17');
  });
});

describe('workspace flexible layout helpers', () => {
  it('clamps sidebar, dock, dock-split widths and split ratios safely', () => {
    expect(clampSidebarWidth(100)).toBe(SIDEBAR_WIDTH_MIN);
    expect(clampSidebarWidth(999)).toBe(SIDEBAR_WIDTH_MAX);
    expect(clampSidebarWidth(260)).toBe(260);
    expect(clampSidebarWidth(Number.NaN)).toBe(SIDEBAR_WIDTH_DEFAULT);

    expect(clampDockWidth(50)).toBe(DOCK_WIDTH_MIN);
    expect(clampDockWidth(1500)).toBe(DOCK_WIDTH_MAX);
    expect(clampDockWidth(Number.POSITIVE_INFINITY)).toBe(DOCK_WIDTH_DEFAULT);

    expect(clampDockSplitWidth(200)).toBe(DOCK_SPLIT_WIDTH_MIN);
    expect(clampDockSplitWidth(2000)).toBe(DOCK_SPLIT_WIDTH_MAX);
    expect(clampDockSplitWidth(Number.NaN)).toBe(DOCK_SPLIT_WIDTH_DEFAULT);

    expect(clampSplitRatio(0.05)).toBe(SPLIT_RATIO_MIN);
    expect(clampSplitRatio(0.95)).toBe(SPLIT_RATIO_MAX);
    expect(clampSplitRatio(0.45678)).toBe(0.457);
    expect(clampSplitRatio(Number.NaN)).toBe(SPLIT_RATIO_DEFAULT);
  });

  it('generates collision-free quick view titles in zh and en', () => {
    expect(nextQuickViewTitle([], 'lib-1', 'board', 'zh')).toBe('未命名白板');
    expect(nextQuickViewTitle([], 'lib-1', 'board', 'en')).toBe('Untitled Board');

    const existing = [
      { libraryId: 'lib-1', title: '未命名白板' },
      { libraryId: 'lib-1', title: '未命名白板 2' },
      { libraryId: 'lib-2', title: '未命名白板 3' },
      { libraryId: 'lib-1', title: 'Untitled Board' },
    ];
    expect(nextQuickViewTitle(existing, 'lib-1', 'board', 'zh')).toBe('未命名白板 3');
    expect(nextQuickViewTitle(existing, 'lib-1', 'board', 'en')).toBe('Untitled Board 2');
  });

  it('encodes and decodes dragged workspace routes safely', () => {
    const docRoute = { kind: 'doc', cardId: 'card-1' } as const;
    expect(decodeDraggedRoute(encodeDraggedRoute(docRoute))).toEqual(docRoute);

    const viewRoute = { kind: 'view', viewId: 'view-1', mode: 'canvas' } as const;
    expect(decodeDraggedRoute(encodeDraggedRoute(viewRoute))).toEqual(viewRoute);

    const libRoute = { kind: 'library', libraryId: 'lib-1', folderId: null, tab: 'notes' } as const;
    expect(decodeDraggedRoute(encodeDraggedRoute(libRoute))).toEqual(libRoute);

    expect(decodeDraggedRoute(encodeDraggedRoute({ kind: 'start' }))).toEqual({ kind: 'start' });
    expect(decodeDraggedRoute('')).toBeNull();
    expect(decodeDraggedRoute('not-json')).toBeNull();
    expect(decodeDraggedRoute(JSON.stringify({ kind: 'unknown' }))).toBeNull();
    expect(decodeDraggedRoute(JSON.stringify({ kind: 'doc' }))).toBeNull();
    expect(decodeDraggedRoute(JSON.stringify({ kind: 'view', viewId: 'v1', mode: 'invalid' }))).toBeNull();
    expect(decodeDraggedRoute(JSON.stringify({ kind: 'library', libraryId: 'l1', tab: 'bad' }))).toBeNull();
  });

  it('reorders tabs within the same pinned group and ignores invalid moves', () => {
    const tabs = [
      { key: 'p1', pinned: true },
      { key: 'p2', pinned: true },
      { key: 'a' },
      { key: 'b' },
      { key: 'c' },
    ];
    expect(reorderTabs(tabs, 'c', 'a').map((t) => t.key)).toEqual(['p1', 'p2', 'c', 'a', 'b']);
    expect(reorderTabs(tabs, 'p2', 'p1').map((t) => t.key)).toEqual(['p2', 'p1', 'a', 'b', 'c']);
    // 不跨固定/非固定组重排
    expect(reorderTabs(tabs, 'p1', 'a').map((t) => t.key)).toEqual(['p1', 'p2', 'a', 'b', 'c']);
    expect(reorderTabs(tabs, 'a', 'p1').map((t) => t.key)).toEqual(['p1', 'p2', 'a', 'b', 'c']);
    // 无效 / 相同 key 原样返回
    expect(reorderTabs(tabs, 'a', 'a').map((t) => t.key)).toEqual(['p1', 'p2', 'a', 'b', 'c']);
    expect(reorderTabs(tabs, 'missing', 'a').map((t) => t.key)).toEqual(['p1', 'p2', 'a', 'b', 'c']);
  });

  it('computes drop-to-split zones accurately and rejects out-of-bounds points', () => {
    const rect = { left: 100, top: 50, width: 1000, height: 600 };
    expect(computeDropSplitZone(99, 200, rect)).toBeNull();
    expect(computeDropSplitZone(1101, 200, rect)).toBeNull();
    expect(computeDropSplitZone(500, 49, rect)).toBeNull();
    expect(computeDropSplitZone(500, 651, rect)).toBeNull();
    expect(computeDropSplitZone(500, 200, { left: 0, top: 0, width: 0, height: 100 })).toBeNull();

    expect(computeDropSplitZone(150, 200, rect)).toBe('left');
    expect(computeDropSplitZone(900, 200, rect)).toBe('right');
    expect(computeDropSplitZone(500, 550, rect)).toBe('bottom');
    expect(computeDropSplitZone(500, 300, rect)).toBe('center');
  });

  it('auto-collapses right dock when opening split view on tight viewports', () => {
    // 1440 - 236 - 380 = 824 >= 760 -> 保留
    expect(shouldAutoCollapseDockOnSplit(1440, true, 236, 380)).toBe(false);
    // 1366 - 236 - 380 = 750 < 760 -> 自动收起
    expect(shouldAutoCollapseDockOnSplit(1366, true, 236, 380)).toBe(true);
    // 1440 - 236 - 720(split dock) = 484 < 760 -> 自动收起
    expect(shouldAutoCollapseDockOnSplit(1440, true, 236, 720)).toBe(true);
    // 1920 宽屏即使全开也足够宽
    expect(shouldAutoCollapseDockOnSplit(1920, true, 260, 720)).toBe(false);
    // 窄于 900 时侧栏是 overlay，不占用主区宽度
    expect(shouldAutoCollapseDockOnSplit(860, true, 236, 380)).toBe(true);
  });
});
