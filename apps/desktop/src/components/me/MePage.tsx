/**
 * 桌面端「每日复盘」工作区页面（原手机端「我的」Tab 全面桌面化）：
 * - 标准 52px 桌面工作区顶栏：标题 + 日期标签 + 「AI 复盘」「导出 Markdown」；
 * - 顶部 4 栏等宽指标卡：今日已记 / 连续记录 / 累计卡片 / 待归库；
 * - 完整 12 周活动热力图：点击任意日期立即在下方筛选预览当日记录；
 * - 所选日期记录列表直接呈现在页面内，点击任意卡片在右侧伴随编辑栏打开，无需跳转离开复盘上下文。
 */

import { useMemo, useState } from 'react';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { MemoHeatmap } from '@/components/MemoHeatmap';
import { CardView } from '@/components/cards/CardView';
import { EmptyState, cn } from '@/components/ui';
import { selectDayActivity, selectHeatmap } from '@lumir/core/domain/selectors';
import { UNCATEGORIZED_LIB_ID } from '@lumir/core/domain/types';
import { formatMonthDay, formatReadableDate, todayKey } from '@lumir/core/lib/date';
import { useI18n } from '@/i18n';
import { dayMarkdown, exportMarkdownFile, fileNameFor } from '@/lib/share';

export function MePage() {
  const { state, actions, view } = useApp();
  const { lang, t } = useI18n();
  const today = todayKey();
  const selectedDate = state.db.prefs.selectedDateFilter ?? null;
  const activeDate = selectedDate ?? today;

  const heat = useMemo(() => selectHeatmap(state.db.cards, today), [state.db.cards, today]);
  const dayEntries = useMemo(() => selectDayActivity(state.db, activeDate), [state.db, activeDate]);
  const [exporting, setExporting] = useState(false);

  const dayLabel = selectedDate ? formatMonthDay(selectedDate, lang) : t('今天', 'Today');
  const readableDate = formatReadableDate(activeDate, today, lang);

  const handleExport = async () => {
    if (exporting) return;
    if (dayEntries.length === 0) {
      actions.issueToast(t('这一天还没有记录', 'No notes for this day yet'));
      return;
    }
    setExporting(true);
    try {
      const outcome = await exportMarkdownFile(
        dayMarkdown(activeDate, dayEntries.map((entry) => entry.card)),
        fileNameFor(`lumir-${activeDate}`, 'md', 'lumir'),
        `Lumir · ${activeDate}`,
      );
      if (outcome.outcome === 'failed') {
        actions.reportError(`${t('导出失败：', 'Export failed: ')}${outcome.error ?? t('当前环境不允许', 'Not permitted in this environment')}`);
      } else {
        actions.issueToast(
          outcome.via === 'download'
            ? t(`已导出 ${activeDate} 的 Markdown`, `Exported Markdown for ${activeDate}`)
            : t('已导出 Markdown', 'Exported Markdown'),
        );
      }
    } finally {
      setExporting(false);
    }
  };

  return (
    <section
      aria-label={t('每日复盘', 'Daily Review')}
      data-me-page="true"
      className="@container flex min-h-0 flex-1 flex-col overflow-hidden bg-paper"
    >
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6 @[640px]:px-6">
        <div className="mx-auto max-w-[820px] space-y-5 animate-view-in">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h1 className="text-[19px] font-semibold tracking-[-0.018em] text-ink-950">{t('每日复盘', 'Daily Review')}</h1>
              <p className="mt-0.5 text-[12px] text-ink-400">
                {readableDate} · {t(`${dayEntries.length} 条记录`, `${dayEntries.length} notes`)}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {selectedDate ? (
                <button
                  type="button"
                  onClick={() => actions.setSelectedDateFilter(null)}
                  className="press inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-md border border-line bg-surface px-2.5 text-[12px] font-medium text-ink-600 hover:border-line-strong hover:text-ink-900"
                >
                  {t('回到今天', 'Back to Today')}
                </button>
              ) : null}
              <button
                type="button"
                onClick={() =>
                  actions.openAiSheet({
                    scope: 'all',
                    initialPrompt: selectedDate
                      ? t(
                          `帮我复盘 ${selectedDate} 这天记录的卡片，提炼核心主题、收获与待办`,
                          `Review the notes recorded on ${selectedDate} and summarize key themes, takeaways, and action items.`,
                        )
                      : t(
                          '帮我复盘今天记录的卡片，提炼核心主题、收获与下一步待办',
                          'Review today’s notes and summarize key themes, takeaways, and next action items.',
                        ),
                    autoSend: true,
                  })
                }
                className="press inline-flex h-7 items-center gap-1 rounded-md px-2 text-[12px] font-medium text-ink-600 transition-colors hover:bg-black/[0.05] hover:text-accent-700"
              >
                <Icon name="sparkles" className="h-3.5 w-3.5 text-ink-400" />
                <span>{t('AI 复盘', 'AI Review')}</span>
              </button>
              <button
                type="button"
                onClick={() => void handleExport()}
                disabled={exporting || dayEntries.length === 0}
                title={exporting ? t('导出中…', 'Exporting…') : t(`导出 ${dayLabel} (.md)`, `Export ${dayLabel} (.md)`)}
                className="press inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-md border border-line bg-surface px-2.5 text-[12px] font-medium text-ink-700 shadow-hairline transition-colors hover:border-line-strong hover:text-ink-950 disabled:opacity-40"
              >
                <Icon name="download" className="h-3.5 w-3.5 shrink-0" />
                <span>{exporting ? t('导出中…', 'Exporting…') : t(`导出 ${dayLabel} .md`, `Export ${dayLabel} .md`)}</span>
              </button>
            </div>
          </div>
          {/* 1 + 2. 顶部紧凑双区：宽屏左右并排，窄屏四格单行 KPI + 紧凑 12 周热度图，首屏即可直达下方当日卡片流 */}
          <div className="grid grid-cols-1 gap-3 @[620px]:grid-cols-[minmax(0,1fr)_auto]">
            <div className="grid grid-cols-4 gap-2 @[620px]:grid-cols-2 @[620px]:gap-2.5">
              <div className="rounded-xl border border-line-soft bg-surface px-3 py-2.5 shadow-hairline @[620px]:px-4 @[620px]:py-3">
                <p className="truncate text-[11px] font-medium text-ink-400">{t('今日已记', 'Today')}</p>
                <p className="mt-1 flex items-baseline gap-1">
                  <span className="font-mono text-[20px] font-semibold leading-none tabular-nums text-jade-600 @[620px]:text-[24px]">
                    {heat.todayCount}
                  </span>
                  <span className="text-[11px] text-ink-400">{t('张', 'notes')}</span>
                </p>
              </div>

              <div className="rounded-xl border border-line-soft bg-surface px-3 py-2.5 shadow-hairline @[620px]:px-4 @[620px]:py-3">
                <p className="truncate text-[11px] font-medium text-ink-400">{t('连续记录', 'Streak')}</p>
                <p className="mt-1 flex items-baseline gap-1">
                  <span className="font-mono text-[20px] font-semibold leading-none tabular-nums text-ink-950 @[620px]:text-[24px]">
                    {heat.streak}
                  </span>
                  <span className="text-[11px] text-ink-400">{t('天', 'days')}</span>
                </p>
              </div>

              <div className="rounded-xl border border-line-soft bg-surface px-3 py-2.5 shadow-hairline @[620px]:px-4 @[620px]:py-3">
                <p className="truncate text-[11px] font-medium text-ink-400">{t('累计卡片', 'Total')}</p>
                <p className="mt-1 flex items-baseline gap-1">
                  <span className="font-mono text-[20px] font-semibold leading-none tabular-nums text-ink-950 @[620px]:text-[24px]">
                    {heat.total}
                  </span>
                  <span className="text-[11px] text-ink-400">{t('张', 'notes')}</span>
                </p>
              </div>

              <button
                type="button"
                onClick={() => actions.openVaultCards(UNCATEGORIZED_LIB_ID)}
                className="press rounded-xl border border-line-soft bg-surface px-3 py-2.5 text-left shadow-hairline transition-colors hover:border-amber-200 hover:bg-amber-50/40 @[620px]:px-4 @[620px]:py-3"
              >
                <p className="truncate text-[11px] font-medium text-ink-400">{t('收集箱碎片', 'Inbox')}</p>
                <p className="mt-1 flex items-baseline gap-1">
                  <span
                    className={cn(
                      'font-mono text-[20px] font-semibold leading-none tabular-nums @[620px]:text-[24px]',
                      view.inboxCount > 0 ? 'text-amber-700' : 'text-ink-950',
                    )}
                  >
                    {view.inboxCount}
                  </span>
                  <span className="text-[11px] text-ink-400">{t('张', 'notes')}</span>
                </p>
              </button>
            </div>

            <section
              aria-label={t('记录热度', 'Activity Heatmap')}
              className="rounded-xl border border-line-soft bg-surface px-3.5 py-2.5 shadow-hairline @[620px]:px-4 @[620px]:py-3"
            >
              <div className="mb-1.5 flex items-center justify-between gap-3">
                <h2 className="text-[12px] font-semibold text-ink-900">{t('12 周记录热度', '12-Week Activity')}</h2>
                <span className="text-[11px] text-ink-400">{t('点击任意日期回看', 'Click a day to filter')}</span>
              </div>
              <MemoHeatmap
                selectedDate={selectedDate}
                onSelectDate={(date) => actions.setSelectedDateFilter(date)}
              />
            </section>
          </div>

          {/* 3. 所选日期的卡片流（就地复盘，点开直接在右侧伴随栏阅读编辑） */}
          <section aria-label={t(`${dayLabel}的记录`, `Notes for ${dayLabel}`)}>
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h2 className="text-[13.5px] font-semibold text-ink-900">
                  {t(`${readableDate} 的记录`, `Notes · ${readableDate}`)}
                </h2>
                <span className="font-mono text-[11px] tabular-nums text-ink-400">
                  {t(`${dayEntries.length} 张`, `${dayEntries.length}`)}
                </span>
              </div>
              <button
                type="button"
                onClick={() => actions.openDayInCards(activeDate)}
                className="press inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium text-accent-600 hover:bg-accent-50"
              >
                <span>{t('在笔记流中聚焦查看', 'Open in Notes Stream')}</span>
                <Icon name="arrowUpRight" className="h-3.5 w-3.5" />
              </button>
            </div>

            {dayEntries.length === 0 ? (
              <div className="rounded-xl border border-dashed border-line bg-surface/60">
                <EmptyState
                  className="py-10"
                  icon={<Icon name="calendar" className="h-5 w-5" />}
                  title={t(`${dayLabel}还没有记录`, `No notes for ${dayLabel}`)}
                  description={t(
                    '随时按快捷键写下新卡片，或在热力图中点选其他活跃日期回看。',
                    'Capture a new note anytime or click another active day on the heatmap.',
                  )}
                />
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-2">
                {dayEntries.map((entry, idx) => (
                  <CardView
                    key={entry.card.id}
                    card={entry.card}
                    variant="stream"
                    contextLibraryId={null}
                    dateMode="time"
                    index={idx}
                  />
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </section>
  );
}
