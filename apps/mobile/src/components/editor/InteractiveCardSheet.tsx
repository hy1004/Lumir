/**
 * 活体交互卡详情面板（Side-Peek 伴随分栏 / 全屏模式）。
 *
 * 与 DocEditorSheet 共用 DocEditorHost + PeekFrame 宿主：
 * - 在白板 / 导图 / 看板 / 卡片仓 / 搜索 / AI 引用中点击任意交互卡即可即时打开（无需加载 BlockNote）；
 * - 完整渲染 InteractiveWidget（滑条 / 精度切换 / 写回绑定表），并支持一键分离为悬浮小窗、
 *   查看 AI 血统与源卡片、挂载视图与归属库管理。
 */

import { useMemo } from 'react';
import { useApp } from '@/app/store';
import { useEdgeSwipeBack } from '@/app/useEdgeSwipeBack';
import { Icon, type IconName } from '@/components/Icon';
import { InteractiveWidget } from '@/components/cards/widgets';
import { Button, Chip, IconButton, cn } from '@/components/ui';
import { selectCardLocations, selectLibrary } from '@lumir/core/domain/selectors';
import { cardLabel, isAiCard, type InteractiveCard, type ViewType } from '@lumir/core/domain/types';

export interface InteractiveCardSheetProps {
  card: InteractiveCard;
  peek?: boolean;
}

function viewIcon(type: ViewType): IconName {
  if (type === 'board') return 'board';
  if (type === 'kanban') return 'kanban';
  return 'mindmap';
}

export function InteractiveCardSheet({ card, peek = false }: InteractiveCardSheetProps) {
  const { state, actions } = useApp();
  const isAI = isAiCard(card);
  const homeLibrary = selectLibrary(state.db, card.libraryId);
  const cardFolder = homeLibrary?.folders?.find((f) => f.id === card.folderId) ?? null;

  useEdgeSwipeBack({ enabled: !peek, onBack: actions.closeEditor });

  const locations = useMemo(
    () => selectCardLocations(state.db, card.id),
    [state.db, card.id],
  );

  const sourceCards = useMemo(() => {
    const ids = card.aiMeta?.sourceCardIds ?? [];
    if (ids.length === 0) return [];
    const byId = new Map(state.db.cards.map((c) => [c.id, c]));
    return ids
      .map((id) => byId.get(id))
      .filter((c): c is NonNullable<typeof c> => Boolean(c && c.triageStatus !== 'trashed'));
  }, [card.aiMeta?.sourceCardIds, state.db.cards]);

  const handleDetach = () => {
    actions.detachCard(card.id);
    actions.closeEditor();
  };

  return (
    <div
      role="dialog"
      aria-modal={peek ? undefined : true}
      aria-label={`交互卡：${card.payload.title}`}
      data-interactive-sheet="true"
      className={cn('absolute inset-0 flex flex-col bg-surface', peek ? 'z-10' : 'z-[70]')}
    >
      <header
        className={cn(
          'flex min-h-[48px] shrink-0 items-center justify-between gap-2 border-b border-line-soft bg-surface px-3 pb-1.5',
          peek ? 'pt-1' : 'pt-safe',
        )}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          {peek ? (
            <button
              type="button"
              onClick={actions.closeEditor}
              aria-label="关闭预览 (Esc)"
              title="关闭预览 (Esc)"
              data-peek-close="true"
              className="press grid h-8 w-8 shrink-0 place-items-center rounded-lg text-ink-600 hover:bg-black/[0.06] hover:text-ink-950"
            >
              <Icon name="chevronDown" className="h-4.5 w-4.5 min-[760px]:hidden" />
              <Icon name="close" className="hidden h-4 w-4 min-[760px]:block" />
            </button>
          ) : (
            <button
              type="button"
              onClick={actions.closeEditor}
              aria-label="返回上一页 (Esc)"
              data-editor-close="true"
              className="press inline-flex h-8 shrink-0 items-center gap-1 rounded-lg px-2 text-[12px] font-medium text-ink-600 hover:bg-black/[0.06] hover:text-ink-950"
            >
              <Icon name="chevronLeft" className="h-3.5 w-3.5" />
              <span>返回</span>
            </button>
          )}
          {state.ui.editorHistory.length > 0 ? (
            <button
              type="button"
              onClick={actions.goBackEditor}
              aria-label="返回上一张卡片"
              title="返回上一张卡片"
              data-editor-back-card="true"
              className="press inline-flex h-7 shrink-0 items-center gap-0.5 rounded-md px-1.5 text-[12px] font-medium text-ink-600 hover:bg-black/[0.06] hover:text-ink-950"
            >
              <Icon name="chevronLeft" className="h-3.5 w-3.5" />
              {!peek ? <span>上一张</span> : null}
            </button>
          ) : null}
          <span className="h-3.5 w-px shrink-0 bg-line" aria-hidden="true" />
          <span className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-accent-50 text-accent-600">
            <Icon name="sparkle" className="h-3.5 w-3.5" />
          </span>
          <div className="min-w-0">
            <h2 className="truncate text-[13.5px] font-semibold text-ink-950">
              {card.payload.title || '活体交互卡'}
            </h2>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {peek ? (
            <IconButton
              size="xs"
              label="全屏查看"
              title="全屏查看"
              data-peek-expand="true"
              onClick={() => actions.setEditorMode('full')}
            >
              <Icon name="expand" className="h-3.5 w-3.5" />
            </IconButton>
          ) : (
            <button
              type="button"
              onClick={() => actions.setEditorMode('peek')}
              title="切换为右侧侧栏预览"
              className="press hidden h-7 items-center gap-1 rounded-md px-2 text-[12px] font-medium text-ink-500 hover:bg-black/[0.06] hover:text-ink-950 min-[760px]:inline-flex"
            >
              <Icon name="columns" className="h-3.5 w-3.5" />
              <span>侧栏预览</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleDetach}
            title="分离为悬浮小窗，在画布间切换时保持可见"
            className="press inline-flex h-7 items-center gap-1 rounded-md border border-line bg-surface px-2 text-[11.5px] font-medium text-ink-700 transition-colors hover:border-accent-300 hover:bg-accent-50/70 hover:text-accent-700"
          >
            <Icon name="detach" className="h-3.5 w-3.5" />
            <span>悬浮窗</span>
          </button>
          <IconButton
            size="xs"
            label="挂载到视图"
            title="挂载到视图"
            onClick={() => actions.openMountView(card.id)}
          >
            <Icon name="pinView" className="h-3.5 w-3.5" />
          </IconButton>
        </div>
      </header>

      <div className="no-scrollbar min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <div className="mx-auto max-w-xl space-y-4">
          {/* 元信息胶囊 */}
          <div className="flex flex-wrap items-center gap-1.5 text-micro">
            <button
              type="button"
              onClick={() => actions.openMoveLibrary(card.id)}
              className="press inline-flex items-center gap-1 rounded-full border border-line bg-paper px-2.5 py-1 font-medium text-ink-600 hover:border-line-strong hover:text-ink-900"
            >
              <span>{homeLibrary?.icon ?? '📥'}</span>
              <span>{homeLibrary?.title ?? '未归类'}</span>
            </button>
            <button
              type="button"
              onClick={() => actions.openFolderPicker([card.id])}
              className="press inline-flex items-center gap-1 rounded-full border border-line bg-paper px-2.5 py-1 font-medium text-ink-600 hover:border-line-strong hover:text-ink-900"
            >
              <Icon name="folder" className="h-3 w-3 text-ink-400" />
              <span>{cardFolder ? cardFolder.title : '未分文件夹'}</span>
            </button>
            <Chip tone="accent">活体交互卡</Chip>
          </div>

          {/* 活体组件本体 */}
          <div className="rounded-2xl border border-line bg-paper/65 p-4 shadow-hairline">
            <InteractiveWidget card={card} compact={false} />
          </div>

          {/* AI 血统 */}
          {isAI && card.aiMeta ? (
            <div className="rounded-2xl border border-accent-100 bg-accent-50/50 p-3.5 text-caption">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1 font-semibold text-accent-700">
                  <Icon name="sparkle" className="h-3.5 w-3.5" />
                  AI 血统
                </span>
                <span className="font-mono text-micro text-ink-500">{card.aiMeta.model}</span>
                {card.aiMeta.editedByHuman ? <Chip tone="amber">人工调过参数</Chip> : null}
              </div>
              {card.aiMeta.prompt ? (
                <p className="mt-1.5 text-caption leading-relaxed text-ink-700">
                  指令：{card.aiMeta.prompt}
                </p>
              ) : null}
              {sourceCards.length > 0 ? (
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {sourceCards.map((src) => (
                    <button
                      key={src.id}
                      type="button"
                      onClick={() => actions.openEditor(src.id, peek ? 'peek' : 'full')}
                      className="press inline-flex max-w-[220px] items-center gap-1 rounded-lg border border-accent-200/80 bg-surface px-2 py-1 text-micro font-medium text-accent-700 hover:bg-accent-50"
                    >
                      <Icon name="arrowUpRight" className="h-3 w-3 shrink-0" />
                      <span className="truncate">{cardLabel(src)}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {/* 挂载位置 */}
          {locations.length > 0 ? (
            <div className="rounded-2xl border border-line bg-surface p-3.5">
              <p className="mb-2 text-micro font-semibold text-ink-400">
                已挂载到 {locations.length} 个视图
              </p>
              <div className="flex flex-wrap gap-1.5">
                {locations.map((loc) => (
                  <button
                    key={loc.viewId}
                    type="button"
                    onClick={() => {
                      actions.openView(loc.viewId);
                      if (loc.nodeItemId) actions.selectViewNode(loc.nodeItemId);
                    }}
                    className="press inline-flex items-center gap-1.5 rounded-lg border border-line bg-paper px-2.5 py-1.5 text-caption text-ink-700 hover:border-accent-300 hover:text-accent-700"
                  >
                    <Icon name={viewIcon(loc.viewType)} className="h-3.5 w-3.5 text-ink-400" />
                    <span>
                      {loc.libraryTitle} · {loc.viewTitle}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {/* 底部动作 */}
          <div className="flex items-center justify-end gap-2 pt-2">
            <Button
              variant="ghost"
              size="sm"
              className="text-rose-600 hover:bg-rose-50 hover:text-rose-700"
              onClick={() => {
                actions.deleteCard(card.id);
              }}
            >
              <Icon name="trash" className="h-3.5 w-3.5" />
              删除卡片
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
