/**
 * 移动版「回收站」全屏二级页：
 * - 独立路由：隐藏底部导航、左上角返回、左缘右滑返回（useEdgeSwipeBack）；
 * - 安全保管所有已软删除（triageStatus === 'trashed'）的卡片；
 * - 支持关键词筛选、单卡一键恢复、单卡二次确认彻底删除、全部恢复与清空回收站；
 * - 所有可点击热区 ≥ 40px，适配 safe-area 与深色 / 羊皮纸主题。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '@/app/store';
import { useEdgeSwipeBack } from '@/app/useEdgeSwipeBack';
import { Icon } from '@/components/Icon';
import { EmptyState, cn } from '@/components/ui';
import { selectLibrary, selectTrashedCards } from '@lumir/core/domain/selectors';
import { cardLabel, isNoteCard } from '@lumir/core/domain/types';
import { useI18n } from '@/i18n';
import { dayKeyOfTimestamp, formatReadableDate, timeOfTimestamp, todayKey } from '@lumir/core/lib/date';

const CONFIRM_MS = 3500;

export function TrashPage() {
  const { state, actions } = useApp();
  const { lang, t } = useI18n();
  const open = state.ui.trashOpen;

  useEdgeSwipeBack({ enabled: open, onBack: actions.closeTrash });

  const [query, setQuery] = useState('');
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const [confirmPurgeId, setConfirmPurgeId] = useState<string | null>(null);
  const emptyTimerRef = useRef<number | null>(null);
  const purgeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (emptyTimerRef.current !== null) window.clearTimeout(emptyTimerRef.current);
      if (purgeTimerRef.current !== null) window.clearTimeout(purgeTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (open) return;
    setQuery('');
    setConfirmEmpty(false);
    setConfirmPurgeId(null);
    if (emptyTimerRef.current !== null) {
      window.clearTimeout(emptyTimerRef.current);
      emptyTimerRef.current = null;
    }
    if (purgeTimerRef.current !== null) {
      window.clearTimeout(purgeTimerRef.current);
      purgeTimerRef.current = null;
    }
  }, [open]);

  const trashedCards = useMemo(() => selectTrashedCards(state.db), [state.db]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return trashedCards;
    return trashedCards.filter((card) => {
      const title = cardLabel(card).toLowerCase();
      const body = isNoteCard(card) ? card.payload.text.toLowerCase() : '';
      return title.includes(q) || body.includes(q);
    });
  }, [trashedCards, query]);

  if (!open) return null;

  const today = todayKey();

  const requestEmpty = () => {
    if (confirmEmpty) {
      if (emptyTimerRef.current !== null) {
        window.clearTimeout(emptyTimerRef.current);
        emptyTimerRef.current = null;
      }
      setConfirmEmpty(false);
      actions.emptyTrash();
      return;
    }
    if (emptyTimerRef.current !== null) window.clearTimeout(emptyTimerRef.current);
    setConfirmEmpty(true);
    emptyTimerRef.current = window.setTimeout(() => {
      emptyTimerRef.current = null;
      setConfirmEmpty(false);
    }, CONFIRM_MS);
  };

  const requestPurge = (cardId: string) => {
    if (confirmPurgeId === cardId) {
      if (purgeTimerRef.current !== null) {
        window.clearTimeout(purgeTimerRef.current);
        purgeTimerRef.current = null;
      }
      setConfirmPurgeId(null);
      actions.purgeCards([cardId]);
      return;
    }
    if (purgeTimerRef.current !== null) window.clearTimeout(purgeTimerRef.current);
    setConfirmPurgeId(cardId);
    purgeTimerRef.current = window.setTimeout(() => {
      purgeTimerRef.current = null;
      setConfirmPurgeId(null);
    }, CONFIRM_MS);
  };

  return (
    <div
      className="absolute inset-0 z-[76] flex animate-page-in flex-col bg-paper"
      data-trash-page="true"
      role="dialog"
      aria-modal="true"
      aria-label={t('回收站', 'Trash')}
    >
      <header className="relative z-10 shrink-0 border-b border-line-soft/70 bg-paper/92 backdrop-blur-xl">
        <div className="flex min-h-[48px] items-center gap-1 px-2 pb-1.5 pt-safe">
          <button
            type="button"
            onClick={actions.closeTrash}
            aria-label={t('返回', 'Back')}
            className="press -ml-0.5 grid h-10 w-10 shrink-0 place-items-center rounded-xl text-ink-600 transition-colors hover:bg-black/[0.05] hover:text-ink-900"
          >
            <Icon name="chevronLeft" className="h-5 w-5" />
          </button>
          <div className="flex min-w-0 flex-1 items-baseline gap-2">
            <h1 className="truncate text-title font-semibold tracking-tight text-ink-900">
              {t('回收站', 'Trash')}
            </h1>
            <span className="shrink-0 font-mono text-micro tabular-nums text-ink-400">
              {trashedCards.length}
            </span>
          </div>
          {trashedCards.length > 0 ? (
            <div className="flex shrink-0 items-center gap-1.5 pr-1">
              <button
                type="button"
                onClick={() => actions.restoreCards(trashedCards.map((c) => c.id))}
                className="press inline-flex h-9 items-center gap-1 rounded-xl border border-line bg-surface px-2.5 text-caption font-medium text-ink-700 hover:bg-paper-deep"
              >
                <Icon name="restore" className="h-3.5 w-3.5 text-jade-600" />
                <span>{t('全部恢复', 'Restore all')}</span>
              </button>
              <button
                type="button"
                onClick={requestEmpty}
                className={cn(
                  'press inline-flex h-9 items-center gap-1 rounded-xl px-2.5 text-caption font-medium transition-colors',
                  confirmEmpty
                    ? 'bg-rose-600 text-white'
                    : 'border border-rose-200 bg-rose-50 text-rose-600 hover:bg-rose-100',
                )}
              >
                <Icon name="trash" className="h-3.5 w-3.5" />
                <span>{confirmEmpty ? t('再点清空', 'Confirm') : t('清空', 'Empty')}</span>
              </button>
            </div>
          ) : null}
        </div>
      </header>

      <div className="no-scrollbar min-h-0 flex-1 overflow-y-auto px-4 pb-safe pt-3">
        <div className="mx-auto max-w-2xl space-y-3 pb-6">
          {trashedCards.length > 0 ? (
            <div className="flex items-center gap-2 rounded-2xl border border-line bg-surface px-3.5 py-2.5 shadow-hairline">
              <Icon name="search" className="h-4 w-4 shrink-0 text-ink-400" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('筛选回收站中的卡片…', 'Filter trashed cards…')}
                className="min-w-0 flex-1 bg-transparent text-body text-ink-900 outline-none placeholder:text-ink-400"
              />
              {query ? (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label={t('清空筛选', 'Clear filter')}
                  className="press grid h-7 w-7 place-items-center rounded-lg text-ink-400 hover:bg-black/[0.05] hover:text-ink-900"
                >
                  <Icon name="close" className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>
          ) : null}

          {filtered.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-line bg-surface/60">
              <EmptyState
                className="py-14"
                icon={<Icon name="trash" className="h-5 w-5" />}
                title={
                  trashedCards.length === 0
                    ? t('回收站很干净', 'Trash is empty')
                    : t(`没有找到「${query}」`, `No match for "${query}"`)
                }
                description={
                  trashedCards.length === 0
                    ? t(
                        '删除的卡片会先安全暂存在这里，支持随时一键恢复回原主库。',
                        'Deleted cards are kept safely here so you can restore them anytime.',
                      )
                    : t('试试其他关键词，或清空筛选查看全部卡片。', 'Try a different keyword or clear the filter.')
                }
              />
            </div>
          ) : (
            <div className="space-y-2.5">
              {filtered.map((card) => {
                const lib = selectLibrary(state.db, card.libraryId);
                const preview = isNoteCard(card)
                  ? card.payload.text.replace(/\s+/g, ' ').trim().slice(0, 140)
                  : t(`活体交互卡 · ${card.payload.widgetType}`, `Interactive card · ${card.payload.widgetType}`);
                const stamp = new Date(card.updatedAt);
                const stampStr = `${stamp.getFullYear()}-${String(stamp.getMonth() + 1).padStart(2, '0')}-${String(stamp.getDate()).padStart(2, '0')} ${String(stamp.getHours()).padStart(2, '0')}:${String(stamp.getMinutes()).padStart(2, '0')}`;
                const deletedTime = `${formatReadableDate(dayKeyOfTimestamp(card.capturedDate), today, lang)} · ${timeOfTimestamp(stampStr)}`;
                const confirming = confirmPurgeId === card.id;
                return (
                  <article
                    key={card.id}
                    className="rounded-2xl border border-line-soft bg-surface p-3.5 shadow-hairline"
                  >
                    <div className="flex items-start gap-2">
                      <div className="min-w-0 flex-1">
                        <h3 className="truncate text-body-lg font-semibold text-ink-900">
                          {cardLabel(card)}
                        </h3>
                        <p className="mt-1 flex flex-wrap items-center gap-1.5 text-micro text-ink-400">
                          <span className="rounded-md bg-paper-deep px-1.5 py-0.5 text-ink-500">
                            {lib ? `${lib.icon} ${lib.title}` : t('未归类', 'Inbox')}
                          </span>
                          <span className="font-mono tabular-nums">{deletedTime}</span>
                        </p>
                      </div>
                    </div>
                    {preview ? (
                      <p className="mt-2 line-clamp-2 text-caption leading-relaxed text-ink-500">
                        {preview}
                      </p>
                    ) : null}
                    <div className="mt-3 flex items-center justify-end gap-2 border-t border-line-soft/70 pt-2.5">
                      <button
                        type="button"
                        onClick={() => actions.restoreCards([card.id])}
                        className="press inline-flex h-10 items-center gap-1.5 rounded-xl border border-jade-200 bg-jade-50 px-3.5 text-caption font-medium text-jade-700 hover:bg-jade-100"
                      >
                        <Icon name="restore" className="h-4 w-4" />
                        {t('恢复', 'Restore')}
                      </button>
                      <button
                        type="button"
                        onClick={() => requestPurge(card.id)}
                        aria-label={
                          confirming
                            ? t(`确认彻底删除 ${cardLabel(card)}`, `Confirm delete ${cardLabel(card)}`)
                            : t(`彻底删除 ${cardLabel(card)}`, `Delete permanently ${cardLabel(card)}`)
                        }
                        className={cn(
                          'press inline-flex h-10 items-center gap-1.5 rounded-xl px-3.5 text-caption font-medium transition-colors',
                          confirming
                            ? 'bg-rose-600 text-white'
                            : 'border border-line bg-paper-deep/60 text-ink-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600',
                        )}
                      >
                        <Icon name="trash" className="h-4 w-4" />
                        {confirming ? t('再点确认', 'Confirm') : t('彻底删除', 'Delete')}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
