/**
 * Lumir 2.0 · 右侧统一伴随栏（Inspector & Companion Dock）
 *
 * 彻底消灭旧版两套互相打架的开关，成为懂当前上下文的伴随工作台：
 * - 沉浸文档页：[目录与反链 | Lumir AI]（避免与中央文档双份编辑）；
 * - 列表/画布/图谱页：[侧栏预览 | 信息与反链 | Lumir AI]；
 * - 宽屏（≥ 1360px 且处于非文档页 + 有选中卡片）：提供「◫ 并排」模式（侧栏预览 + Lumir AI 并排），绝不擅自自动折叠用户左侧栏；
 * - 进入全页 Lumir AI 工作台时自动隐身，避免左右同时出现两个 AI；
 * - 左边缘支持拖拽实时改宽（单栏 340–620px，并排 680–1040px）。
 */

import { Suspense, lazy, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useApp, type DesktopRightDock as DockMode } from '@/app/store';
import {
  DOCK_SPLIT_WIDTH_DEFAULT,
  DOCK_SPLIT_WIDTH_MAX,
  DOCK_SPLIT_WIDTH_MIN,
  DOCK_WIDTH_DEFAULT,
  DOCK_WIDTH_MAX,
  DOCK_WIDTH_MIN,
} from '@/app/workspaceLayout';
import { DocEditorHost } from '@/components/editor/DocEditorHost';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';
import { useI18n } from '@/i18n';
import { selectCard, selectView, selectViewCards } from '@lumir/core/domain/selectors';
import { cardLabel } from '@lumir/core/domain/types';
import { InspectorInfoPane } from './InspectorInfoPane';

const AiSheet = lazy(() => import('@/components/AiSheet').then((mod) => ({ default: mod.AiSheet })));

function AiDockFallback() {
  return (
    <div className="grid min-h-0 flex-1 place-items-center bg-surface text-caption text-ink-400">
      正在加载 Lumir AI…
    </div>
  );
}

function useViewportWidth(): number {
  const [width, setWidth] = useState(() => (typeof window !== 'undefined' ? window.innerWidth : 1440));
  useEffect(() => {
    const sync = () => setWidth(window.innerWidth);
    window.addEventListener('resize', sync);
  return () => window.removeEventListener('resize', sync);
  }, []);
  return width;
}

export function DesktopRightDock() {
  const { state, actions, view } = useApp();
  const { t } = useI18n();
  const dock = state.ui.desktopRightDock;
  const route = state.ui.route;
  const viewportWidth = useViewportWidth();
  const canSplit = viewportWidth >= 1360;

  const singleWidth = state.ui.dockWidth;
  const splitWidth = state.ui.dockSplitWidth;
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ startX: number; startW: number; isSplit: boolean; pointerId: number } | null>(null);

  // 全页 Lumir AI 工作台激活时自动隐身右侧伴随栏
  if (route.kind === 'ai') return null;

  const inCardPage = route.kind === 'doc';
  const docPeekCard =
    inCardPage && state.ui.peekCardId && state.ui.peekCardId !== route.cardId
      ? selectCard(state.db, state.ui.peekCardId)
      : undefined;
  const hasDocPeek = Boolean(docPeekCard && docPeekCard.triageStatus !== 'trashed');

  const prevHistoryCardId =
    state.ui.editorHistory.length > 0
      ? state.ui.editorHistory[state.ui.editorHistory.length - 1]
      : null;
  const prevHistoryCard = prevHistoryCardId ? selectCard(state.db, prevHistoryCardId) : undefined;

  // 在沉浸文档页中：未打开侧栏对照卡时不重复显示「侧栏预览」或「并排」；
  // 通过引用触发「侧栏编辑」时，允许在右侧独立对照编辑目标卡片
  const effectiveMode: DockMode =
    inCardPage && !hasDocPeek && (dock === 'editor' || dock === 'split')
      ? dock === 'split'
        ? 'ai'
        : 'info'
      : inCardPage && hasDocPeek && dock === 'split'
        ? 'editor'
        : dock === 'split' && !canSplit
          ? 'ai'
          : dock;

  if (effectiveMode === 'closed') return null;

  const isSplit = effectiveMode === 'split';
  const sidebarIsInline = state.ui.desktopSidebarOpen && viewportWidth >= 900;
  const sidebarWidth = sidebarIsInline ? state.ui.sidebarWidth : 0;
  const minMainWidth = state.ui.splitPane ? 520 : 400;
  const availableForDock = Math.max(DOCK_WIDTH_MIN, viewportWidth - sidebarWidth - minMainWidth);
  const rawTargetWidth = isSplit
    ? Math.min(Math.max(DOCK_SPLIT_WIDTH_MIN, splitWidth), Math.max(DOCK_SPLIT_WIDTH_MIN, availableForDock))
    : Math.min(Math.max(DOCK_WIDTH_MIN, singleWidth), Math.min(DOCK_WIDTH_MAX, Math.max(DOCK_WIDTH_MIN, availableForDock)));
  const overlayMode = viewportWidth - sidebarWidth - rawTargetWidth < minMainWidth;
  const targetWidth = overlayMode
    ? Math.min(rawTargetWidth, Math.max(DOCK_WIDTH_MIN, viewportWidth - 36))
    : rawTargetWidth;

  const onGutterDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    dragRef.current = {
      startX: event.clientX,
      startW: targetWidth,
      isSplit,
      pointerId: event.pointerId,
    };
    setDragging(true);
    event.currentTarget.setPointerCapture(event.pointerId);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    event.preventDefault();
  };

  const onGutterMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const session = dragRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    const delta = session.startX - event.clientX;
    if (session.isSplit) {
      actions.setDockSplitWidth(
        Math.round(Math.min(DOCK_SPLIT_WIDTH_MAX, Math.max(DOCK_SPLIT_WIDTH_MIN, session.startW + delta))),
      );
    } else {
      actions.setDockWidth(
        Math.round(Math.min(DOCK_WIDTH_MAX, Math.max(DOCK_WIDTH_MIN, session.startW + delta))),
      );
    }
  };

  const onGutterEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    const session = dragRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  };

  const tabs: Array<{ id: 'editor' | 'info' | 'ai'; label: string; shortLabel: string }> = inCardPage
    ? hasDocPeek
      ? [
          { id: 'editor', label: t('侧栏编辑', 'Side Edit'), shortLabel: t('编辑', 'Edit') },
          { id: 'info', label: t('目录与反链', 'Outline & Links'), shortLabel: t('信息', 'Info') },
          { id: 'ai', label: 'Lumir AI', shortLabel: 'AI' },
        ]
      : [
          { id: 'info', label: t('目录与反链', 'Outline & Links'), shortLabel: t('信息', 'Info') },
          { id: 'ai', label: 'Lumir AI', shortLabel: 'AI' },
        ]
    : [
        { id: 'editor', label: t('侧栏预览', 'Preview'), shortLabel: t('预览', 'Edit') },
        { id: 'info', label: t('信息与反链', 'Info & Links'), shortLabel: t('信息', 'Info') },
        { id: 'ai', label: 'Lumir AI', shortLabel: 'AI' },
      ];

  const activeView = route.kind === 'view' ? selectView(state.db, route.viewId) : undefined;
  const activeMindmapNode =
    activeView?.viewType === 'mindmap' &&
    view.selectedNode &&
    view.selectedNode.viewId === activeView.id
      ? view.selectedNode
      : null;
  const mindmapNodeCards =
    activeView?.viewType === 'mindmap' && activeMindmapNode
      ? selectViewCards(state.db, activeView.id).filter(
          (entry) => entry.item.parentItemId === activeMindmapNode.id,
        )
      : [];

  const renderLinkedEditorPane = () => {
    if (!inCardPage && activeView?.viewType === 'mindmap' && activeMindmapNode) {
      return (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-surface">
          <div
            data-dock-mindmap-context="true"
            className="shrink-0 border-b border-line-soft/85 bg-paper/55 px-2.5 py-1.5"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <Icon name="mindmap" className="h-3.5 w-3.5 shrink-0 text-jade-600" />
                <span className="truncate text-[12px] font-semibold text-ink-900">
                  {activeMindmapNode.title}
                </span>
                {mindmapNodeCards.length > 0 ? (
                  <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-ink-400">
                    {mindmapNodeCards.length}
                  </span>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => actions.createCardOnMindmapNode(activeView.id, activeMindmapNode.id)}
                  title={t('为此节点新建关联笔记', 'New linked note for this node')}
                  aria-label={t('为此节点新建关联笔记', 'New linked note for this node')}
                  className="press inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium text-ink-600 transition-colors hover:bg-black/[0.06] hover:text-ink-950"
                >
                  <Icon name="plus" className="h-3 w-3" strokeWidth={2.2} />
                  <span>{t('新建', 'New')}</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    actions.openCardShelf({
                      viewId: activeView.id,
                      parentItemId: activeMindmapNode.id,
                    })
                  }
                  title={t('挂载已有笔记到此节点', 'Link existing note to this node')}
                  aria-label={t('挂载已有笔记到此节点', 'Link existing note to this node')}
                  className="press inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium text-ink-600 transition-colors hover:bg-black/[0.06] hover:text-ink-950"
                >
                  <Icon name="cards" className="h-3 w-3" />
                  <span>{t('挂载', 'Link')}</span>
                </button>
              </div>
            </div>

            {mindmapNodeCards.length > 1 ? (
              <div className="no-scrollbar mt-1.5 flex items-center gap-1 overflow-x-auto pb-0.5">
                {mindmapNodeCards.map((entry) => {
                  const selected = state.ui.editorCardId === entry.card.id;
                  return (
                    <button
                      key={entry.item.id}
                      type="button"
                      onClick={() => actions.syncDockCard(entry.card.id)}
                      className={cn(
                        'press max-w-[160px] shrink-0 truncate rounded-md border px-2 py-0.5 text-[11px] transition-colors',
                        selected
                          ? 'border-accent-300 bg-accent-50 font-semibold text-accent-700'
                          : 'border-line-soft bg-surface text-ink-600 hover:border-line-strong hover:text-ink-950',
                      )}
                    >
                      {cardLabel(entry.card)}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>

          {mindmapNodeCards.length === 0 && !state.ui.editorCardId ? (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
              <div className="grid h-10 w-10 place-items-center rounded-xl bg-paper-deep text-ink-400">
                <Icon name="mindmap" className="h-5 w-5" />
              </div>
              <div className="space-y-1">
                <p className="text-[13px] font-semibold text-ink-800">
                  {t(`「${activeMindmapNode.title}」暂无关联笔记`, `No linked note for "${activeMindmapNode.title}"`)}
                </p>
                <p className="max-w-[230px] text-[12px] leading-relaxed text-ink-400">
                  {t(
                    '为此节点新建或挂载笔记后，切换导图节点时右侧会自动同步显示。',
                    'Create or link a note here. Switching nodes will automatically update this pane.',
                  )}
                </p>
              </div>
              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => actions.createCardOnMindmapNode(activeView.id, activeMindmapNode.id)}
                  className="press inline-flex h-8 items-center gap-1.5 rounded-lg bg-ink-950 px-3 text-[12px] font-medium text-surface transition-opacity hover:opacity-90"
                >
                  <Icon name="plus" className="h-3.5 w-3.5" strokeWidth={2.2} />
                  <span>{t('新建笔记并关联', 'New linked note')}</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    actions.openCardShelf({
                      viewId: activeView.id,
                      parentItemId: activeMindmapNode.id,
                    })
                  }
                  className="press inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-[12px] font-medium text-ink-700 transition-colors hover:bg-paper-deep"
                >
                  <Icon name="cards" className="h-3.5 w-3.5 text-ink-500" />
                  <span>{t('挂载已有笔记', 'Link existing')}</span>
                </button>
              </div>
            </div>
          ) : (
            <DocEditorHost mode="desktop-pane" />
          )}
        </div>
      );
    }
    return <DocEditorHost mode="desktop-pane" />;
  };

  return (
    <aside
      aria-label={t('右侧统一伴随栏', 'Right companion dock')}
      data-desktop-right-dock={effectiveMode}
      data-dock-overlay={overlayMode ? 'true' : undefined}
      style={{ width: targetWidth }}
      className={cn(
        '@container flex shrink-0 flex-col overflow-hidden bg-surface',
        overlayMode
          ? 'absolute inset-y-0 right-0 z-30 rounded-l-[12px] border-y border-l border-line shadow-float'
          : 'relative ml-2 rounded-[12px] border border-line/85 shadow-workspace',
        dragging ? 'transition-none' : 'transition-[width] duration-150 ease-out',
      )}
    >
      {/* 左侧边缘拖拽调宽手柄 */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={t('拖动调整右侧工作栏宽度', 'Drag to resize right dock')}
        onPointerDown={onGutterDown}
        onPointerMove={onGutterMove}
        onPointerUp={onGutterEnd}
        onPointerCancel={onGutterEnd}
        onDoubleClick={() =>
          isSplit
            ? actions.setDockSplitWidth(DOCK_SPLIT_WIDTH_DEFAULT)
            : actions.setDockWidth(DOCK_WIDTH_DEFAULT)
        }
        className={cn(
          'group absolute inset-y-0 -left-[5px] z-30 w-[8px] cursor-col-resize',
          dragging && 'bg-accent-500/35',
        )}
      >
        <span
          className={cn(
            'pointer-events-none absolute inset-y-0 left-[3px] w-[2px] transition-colors',
            dragging ? 'bg-accent-500' : 'bg-transparent group-hover:bg-accent-400/70',
          )}
        />
      </div>

      {/* 顶部统一上下文切换条（40px） */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-1.5 overflow-hidden border-b border-line-soft/80 bg-paper/75 px-2.5">
        <div
          role="tablist"
          aria-label={t('右侧伴随栏视图切换', 'Right dock tabs')}
          className="no-scrollbar inline-flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto rounded-lg bg-black/[0.045] p-[2px]"
        >
          {tabs.map((tab) => {
            const active =
              effectiveMode === tab.id ||
              (isSplit && (tab.id === 'editor' || tab.id === 'ai'));
  return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => actions.setDesktopRightDock(tab.id)}
                className={cn(
                  'press inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[6px] px-2 text-[11.5px] font-medium transition-all',
                  effectiveMode === tab.id
                    ? tab.id === 'ai'
                      ? 'bg-surface font-semibold text-accent-700 shadow-hairline'
                      : 'bg-surface font-semibold text-ink-950 shadow-hairline'
                    : isSplit && (tab.id === 'editor' || tab.id === 'ai')
                      ? 'bg-surface/75 text-ink-800'
                      : 'text-ink-500 hover:text-ink-900',
                )}
              >
                {tab.id === 'ai' ? (
                  <Icon
                    name="sparkles"
                    className={cn('h-3 w-3 shrink-0', active ? 'text-accent-600' : 'text-ink-400')}
                  />
                ) : null}
                <span className="@[340px]:hidden">{tab.shortLabel}</span>
                <span className="hidden @[340px]:inline">{tab.label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {!inCardPage && (effectiveMode === 'editor' || isSplit) && prevHistoryCard ? (
            <button
              type="button"
              onClick={actions.goBackEditor}
              aria-label={`返回上一张卡片：${cardLabel(prevHistoryCard)}`}
              title={`返回上一张卡：${cardLabel(prevHistoryCard)}`}
              data-dock-history-back="true"
              className={cn(
                'press inline-flex h-6 shrink-0 items-center gap-0.5 rounded-md bg-paper-deep/90 text-[11px] font-medium text-ink-600 transition-colors hover:bg-black/[0.08] hover:text-ink-950',
                targetWidth >= 460 ? 'max-w-[92px] px-1.5' : 'w-6 justify-center px-0',
              )}
            >
              <Icon name="chevronLeft" className="h-3 w-3 shrink-0" />
              {targetWidth >= 460 ? (
                <span className="truncate">{cardLabel(prevHistoryCard)}</span>
              ) : null}
            </button>
          ) : null}

          {((!inCardPage && (effectiveMode === 'editor' || isSplit) && state.ui.editorCardId) ||
            (hasDocPeek && effectiveMode === 'editor' && docPeekCard)) ? (() => {
            const targetCardId =
              hasDocPeek && docPeekCard ? docPeekCard.id : state.ui.editorCardId;
            return (
              <>
                {targetCardId ? (
                  <button
                    type="button"
                    onClick={() => {
                      const sameAsPrimary =
                        state.ui.route.kind === 'doc' && state.ui.route.cardId === targetCardId;
                      actions.openSplitPane('horizontal', { kind: 'doc', cardId: targetCardId });
                      if (!sameAsPrimary) {
                        if (isSplit) {
                          actions.setDesktopRightDock('ai');
                        } else {
                          actions.setDesktopRightDock('closed');
                        }
                      }
                    }}
                    aria-label={t('提升到主区分屏', 'Promote to main split pane')}
                    title={t('在主工作区分屏中打开此卡片', 'Open this note in main split pane')}
                    className="press grid h-6 w-6 place-items-center rounded-md text-ink-500 transition-colors hover:bg-black/[0.06] hover:text-ink-950"
                  >
                    <Icon name="columns" className="h-3.5 w-3.5" />
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => {
                    if (hasDocPeek && docPeekCard) {
                      actions.openEditor(docPeekCard.id, 'full');
                    } else {
                      actions.setEditorMode('full');
                    }
                  }}
                  aria-label="整页展开此卡片"
                  title="在中央主工作区整页展开此卡片"
                  className="press grid h-6 w-6 place-items-center rounded-md text-ink-500 transition-colors hover:bg-black/[0.06] hover:text-ink-950"
                >
                  <Icon name="expand" className="h-3.5 w-3.5" />
                </button>
              </>
            );
          })() : null}

          <button
            type="button"
            onClick={() => actions.setDesktopRightDock('closed')}
            aria-label="收起右侧伴随栏"
            title="收起右侧伴随栏"
            className="press grid h-6 w-6 place-items-center rounded-md text-ink-400 transition-colors hover:bg-black/[0.05] hover:text-ink-800"
          >
            <Icon name="close" className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* 主体：侧栏预览 / 信息与反链 / Lumir AI / 宽屏并排 */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {effectiveMode === 'editor' ? (
          renderLinkedEditorPane()
        ) : effectiveMode === 'info' ? (
          <InspectorInfoPane />
        ) : effectiveMode === 'ai' ? (
          <Suspense fallback={<AiDockFallback />}>
            <AiSheet embedded />
          </Suspense>
        ) : (
          <div className="flex min-h-0 flex-1 overflow-hidden">
            <div className="flex min-h-0 min-w-[330px] flex-1 flex-col overflow-hidden border-r border-line">
              {renderLinkedEditorPane()}
            </div>
            <div className="flex min-h-0 w-[368px] shrink-0 flex-col overflow-hidden xl:w-[390px]">
              <Suspense fallback={<AiDockFallback />}>
                <AiSheet embedded />
              </Suspense>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
