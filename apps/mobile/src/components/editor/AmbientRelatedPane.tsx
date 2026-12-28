/**
 * 写作时静默语义联想面板（Ambient Semantic Context，移动端适配版）。
 *
 * 挂在编辑器底部 `context` 弹出框内（与 BacklinksPanel 并列）：
 * - 基于 `useDeferredValue` 异步计算语义相关卡片；
 * - 一键点击「+ 双链」把 `[[相关卡片]]` 插入当前文档，或点标题跳转查看。
 */

import { useDeferredValue, useMemo } from 'react';
import { findRelatedCards } from '@lumir/core/ai/embeddings';
import { EDITOR_INSERT_MARKDOWN_EVENT, type EditorInsertMarkdownDetail } from '@/app/events';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { renderMathPlainText } from '@/components/MathFormula';
import { cn } from '@/components/ui';
import { selectCard, selectLibrary } from '@lumir/core/domain/selectors';
import { cardLabel } from '@lumir/core/domain/types';
import { useI18n } from '@/i18n';

export interface AmbientRelatedPaneProps {
  cardId: string;
  onBeforeNavigate?: () => void;
}

export function AmbientRelatedPane({ cardId, onBeforeNavigate }: AmbientRelatedPaneProps) {
  const { state, actions } = useApp();
  const { t } = useI18n();
  const activeCard = selectCard(state.db, cardId);

  const deferredDb = useDeferredValue(state.db);
  const related = useMemo(
    () =>
      findRelatedCards(deferredDb, cardId, {
        limit: 5,
        minScore: 0.14,
        settings: deferredDb.prefs.ai,
      }),
    [deferredDb, cardId],
  );

  if (!activeCard || related.length === 0) return null;

  const insertLink = (targetTitle: string) => {
    window.dispatchEvent(
      new CustomEvent<EditorInsertMarkdownDetail>(EDITOR_INSERT_MARKDOWN_EVENT, {
        detail: {
          cardId,
          markdown: `[[${targetTitle}]]`,
          position: 'cursor',
        },
      }),
    );
    actions.issueToast(t(`已插入双链 [[${targetTitle}]]`, `Inserted [[${targetTitle}]]`), true);
  };

  return (
    <section aria-label={t('静默语义联想', 'Ambient Context')} className="border-t border-line-soft/80 pt-4">
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-[11.5px] font-semibold tracking-wide text-ink-500">
          <Icon name="sparkles" className="h-3.5 w-3.5 text-accent-500" />
          <span>
            {t('相关卡片联想', 'Related Cards')} ({related.length})
          </span>
        </h3>
        <button
          type="button"
          onClick={() => {
            onBeforeNavigate?.();
            actions.openAiSheet({ scope: 'current' });
          }}
          className="press rounded-lg px-2 py-1 text-[11.5px] font-medium text-accent-600 active:bg-accent-50"
        >
          {t('AI 对照', 'AI Compare')}
        </button>
      </div>

      <div className="space-y-2">
        {related.map((hit) => {
          const title = cardLabel(hit.card);
          const lib = selectLibrary(state.db, hit.card.libraryId);
          const pct = Math.min(99, Math.round(hit.score * 100));
          return (
            <div
              key={hit.card.id}
              className="rounded-xl border border-line-soft bg-paper/65 px-3 py-2.5 transition-colors active:border-accent-200"
            >
              <div className="flex items-start justify-between gap-2">
                <button
                  type="button"
                  onClick={() => {
                    onBeforeNavigate?.();
                    actions.openEditor(hit.card.id, undefined, { preserveMode: true });
                  }}
                  className="min-h-[24px] min-w-0 flex-1 text-left text-[13px] font-medium text-ink-900 active:text-accent-700"
                >
                  <span className="line-clamp-1">
                    {renderMathPlainText(title, `amb_${hit.card.id}`)}
                  </span>
                </button>
                <span
                  title={
                    hit.mode === 'neural'
                      ? t('神经向量 + 概念融合相似度', 'Neural + local semantic score')
                      : t('本地 TF-IDF 概念相似度', 'Local TF-IDF semantic score')
                  }
                  className={cn(
                    'shrink-0 rounded px-1.5 py-0.5 font-mono text-[10.5px] font-medium tabular-nums',
                    hit.mode === 'neural' ? 'bg-accent-50 text-accent-700' : 'bg-paper-deep text-ink-500',
                  )}
                >
                  {pct}%
                </span>
              </div>

              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-1">
                  {lib && !lib.isSystem ? (
                    <span className="truncate text-[11px] text-ink-400">
                      {lib.icon} {lib.title}
                    </span>
                  ) : null}
                  {hit.contrastHint ? (
                    <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-800">
                      {hit.contrastHint}
                    </span>
                  ) : null}
                  {hit.sharedTerms.slice(0, 2).map((term) => (
                    <span
                      key={term}
                      className="rounded bg-black/[0.04] px-1.5 py-0.5 text-[10.5px] text-ink-500"
                    >
                      {term}
                    </span>
                  ))}
                </div>

                {hit.alreadyLinked ? (
                  <span className="shrink-0 text-[11px] font-medium text-jade-700">
                    {t('已双链', 'Linked')}
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => insertLink(title)}
                    className="press inline-flex min-h-[30px] shrink-0 items-center rounded-lg bg-accent-50 px-2.5 text-[11.5px] font-medium text-accent-700 active:bg-accent-100"
                  >
                    {t('+ 双链', '+ Link')}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
