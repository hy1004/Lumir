/**
 * 全局待办聚合中心（TasksHubView · 移动端适配版）。
 *
 * 跨全库实时聚合所有非回收站笔记中的 `checkListItem` 待办块：
 * - 顶部 2×2 统计格（待办 / 今日到期 / 已逾期 / 已完成）；
 * - 快速添加待办到今日日记（支持 `@YYYY-MM-DD` 截止日）；
 * - 横向滚动筛选芯片（状态 / 分组 / 主库 / #标签），支持筛选弹层与关键词搜索；
 * - ≥44px 勾选触控热区，勾选即时回写原卡并支持撤销；点击来源笔记跳转至对应块。
 */

import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useApp } from '@/app/store';
import { useEdgeSwipeBack } from '@/app/useEdgeSwipeBack';
import { Icon } from '@/components/Icon';
import { Sheet } from '@/components/Sheet';
import { EmptyState, cn } from '@/components/ui';
import { selectTagCounts } from '@lumir/core/domain/selectors';
import { selectAllTasks, type ExtractedTaskItem } from '@lumir/core/domain/tasks';
import { useI18n } from '@/i18n';
import { todayKey } from '@lumir/core/lib/date';

type GroupMode = 'due' | 'card' | 'library';

export function TasksHubView({ onClose }: { onClose?: () => void } = {}) {
  const { state, actions, view } = useApp();
  const { t } = useI18n();
  const open = state.ui.tasksHubOpen;
  const initialLibraryId = state.ui.tasksHubLibraryId;
  const today = todayKey();

  const [statusFilter, setStatusFilter] = useState<'open' | 'done' | 'all'>('open');
  const [libraryFilter, setLibraryFilter] = useState<string>(initialLibraryId || 'all');
  const [tagFilter, setTagFilter] = useState<string>('');
  const [query, setQuery] = useState('');
  const [groupBy, setGroupBy] = useState<GroupMode>('due');
  const [quickDraft, setQuickDraft] = useState('');
  const [filterOpen, setFilterOpen] = useState(false);

  const handleClose = onClose ?? actions.closeTasksHub;

  useEffect(() => {
    if (open) {
      setLibraryFilter(initialLibraryId || 'all');
    } else {
      setFilterOpen(false);
    }
  }, [open, initialLibraryId]);

  useEdgeSwipeBack({ enabled: open && !filterOpen, onBack: handleClose });

  const allTasks = useMemo(
    () => (open ? selectAllTasks(state.db, { status: 'all' }) : []),
    [open, state.db],
  );
  const tagCounts = useMemo(
    () => (open ? selectTagCounts(state.db).slice(0, 30) : []),
    [open, state.db],
  );

  const stats = useMemo(() => {
    let openCount = 0;
    let done = 0;
    let dueToday = 0;
    let overdue = 0;
    for (const task of allTasks) {
      if (task.checked) {
        done += 1;
      } else {
        openCount += 1;
        if (task.dueDate === today) dueToday += 1;
        else if (task.dueDate && task.dueDate < today) overdue += 1;
      }
    }
    return { open: openCount, done, dueToday, overdue };
  }, [allTasks, today]);

  const filtered = useMemo(
    () =>
      open
        ? selectAllTasks(state.db, {
            status: statusFilter,
            libraryId: libraryFilter === 'all' ? null : libraryFilter,
            tag: tagFilter || null,
            query,
          })
        : [],
    [open, state.db, statusFilter, libraryFilter, tagFilter, query],
  );

  const groups = useMemo(() => {
    const map = new Map<string, { label: string; items: ExtractedTaskItem[] }>();
    for (const task of filtered) {
      let key = '';
      let label = '';
      if (groupBy === 'card') {
        key = task.cardId;
        label = task.cardTitle;
      } else if (groupBy === 'library') {
        key = task.libraryId;
        label = `${task.libraryIcon} ${task.libraryTitle}`;
      } else {
        if (!task.dueDate) {
          key = '9999_none';
          label = t('无截止日期', 'No Due Date');
        } else if (task.dueDate < today) {
          key = `0000_${task.dueDate}`;
          label = `${t('已逾期', 'Overdue')} · ${task.dueDate}`;
        } else if (task.dueDate === today) {
          key = `1111_${task.dueDate}`;
          label = `${t('今日到期', 'Due Today')} · ${task.dueDate}`;
        } else {
          key = `2222_${task.dueDate}`;
          label = task.dueDate;
        }
      }
      const bucket = map.get(key);
      if (bucket) bucket.items.push(task);
      else map.set(key, { label, items: [task] });
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [filtered, groupBy, t, today]);

  if (!open) return null;

  const hasSheetFilter = libraryFilter !== 'all' || Boolean(tagFilter);

  const handleQuickAdd = (e: FormEvent) => {
    e.preventDefault();
    if (!quickDraft.trim()) return;
    if (actions.quickAddTaskToToday(quickDraft)) {
      setQuickDraft('');
    }
  };

  return (
    <div
      className="absolute inset-0 z-[65] flex animate-page-in flex-col bg-paper"
      data-tasks-hub-view="true"
      role="dialog"
      aria-modal="true"
      aria-label={t('全局待办中心', 'Tasks Hub')}
    >
      {/* 顶栏 */}
      <header className="relative z-20 shrink-0 border-b border-line-soft/80 bg-paper/92 backdrop-blur-xl">
        <div className="flex min-h-[52px] items-center gap-1.5 px-2 pb-1.5 pt-safe">
          <button
            type="button"
            onClick={handleClose}
            aria-label={t('返回', 'Back')}
            className="press -ml-0.5 grid h-11 w-11 shrink-0 place-items-center rounded-xl text-ink-600 transition-colors hover:bg-black/[0.05] hover:text-ink-900"
          >
            <Icon name="chevronLeft" className="h-5 w-5" />
          </button>

          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Icon name="todo" className="h-[18px] w-[18px] shrink-0 text-accent-600" />
            <h1 className="truncate text-[16px] font-semibold tracking-[-0.01em] text-ink-950">
              {t('全局待办', 'Tasks Hub')}
            </h1>
          </div>

          <button
            type="button"
            onClick={() => setFilterOpen(true)}
            aria-label={t('待办筛选', 'Task filters')}
            className={cn(
              'press relative grid h-11 w-11 shrink-0 place-items-center rounded-xl transition-colors',
              hasSheetFilter
                ? 'bg-accent-50 text-accent-700'
                : 'text-ink-600 hover:bg-black/[0.05] hover:text-ink-900',
            )}
          >
            <Icon name="sliders" className="h-[18px] w-[18px]" />
            {hasSheetFilter ? (
              <span className="absolute right-2.5 top-2.5 h-1.5 w-1.5 rounded-full bg-accent-600" />
            ) : null}
          </button>
        </div>
      </header>

      {/* 可滚动主体 */}
      <div className="min-h-0 flex-1 overflow-y-auto px-3.5 pb-safe pt-3">
        <div className="mx-auto w-full max-w-[760px] space-y-3.5 pb-6">
          {/* 2×2 统计格 */}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setStatusFilter('open')}
              className="press flex items-center justify-between rounded-2xl border border-line bg-surface px-3.5 py-2.5 text-left"
            >
              <span className="text-[12px] font-medium text-ink-500">{t('待办', 'Open')}</span>
              <span className="font-mono text-[18px] font-semibold tabular-nums text-ink-950">
                {stats.open}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                setStatusFilter('open');
                setGroupBy('due');
              }}
              className="press flex items-center justify-between rounded-2xl border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-left"
            >
              <span className="text-[12px] font-medium text-amber-800">{t('今日到期', 'Today')}</span>
              <span className="font-mono text-[18px] font-semibold tabular-nums text-amber-900">
                {stats.dueToday}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                setStatusFilter('open');
                setGroupBy('due');
              }}
              className={cn(
                'press flex items-center justify-between rounded-2xl border px-3.5 py-2.5 text-left',
                stats.overdue > 0
                  ? 'border-rose-200 bg-rose-50/85'
                  : 'border-line bg-surface',
              )}
            >
              <span
                className={cn(
                  'text-[12px] font-medium',
                  stats.overdue > 0 ? 'text-rose-700' : 'text-ink-500',
                )}
              >
                {t('已逾期', 'Overdue')}
              </span>
              <span
                className={cn(
                  'font-mono text-[18px] font-semibold tabular-nums',
                  stats.overdue > 0 ? 'text-rose-700' : 'text-ink-400',
                )}
              >
                {stats.overdue}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter('done')}
              className="press flex items-center justify-between rounded-2xl border border-jade-200 bg-jade-50/75 px-3.5 py-2.5 text-left"
            >
              <span className="text-[12px] font-medium text-jade-700">{t('已完成', 'Done')}</span>
              <span className="font-mono text-[18px] font-semibold tabular-nums text-jade-800">
                {stats.done}
              </span>
            </button>
          </div>

          {/* 快速添加到今日日记 */}
          <form
            onSubmit={handleQuickAdd}
            className="flex min-h-[48px] items-center gap-2 rounded-2xl border border-line bg-surface px-2.5 py-1.5 shadow-hairline focus-within:border-accent-400"
          >
            <Icon name="plus" className="ml-1 h-4 w-4 shrink-0 text-ink-400" />
            <input
              type="text"
              value={quickDraft}
              onChange={(e) => setQuickDraft(e.target.value)}
              placeholder={t('添加到今日日记（支持 @2026-12-30）…', 'Add to today’s note (@YYYY-MM-DD)…')}
              className="min-w-0 flex-1 bg-transparent text-[14px] text-ink-900 outline-none placeholder:text-ink-400"
            />
            <button
              type="submit"
              disabled={!quickDraft.trim()}
              className="press h-9 shrink-0 rounded-xl bg-ink-950 px-3.5 text-[13px] font-medium text-white disabled:opacity-35"
            >
              {t('添加', 'Add')}
            </button>
          </form>

          {/* 搜索框 */}
          <div className="flex h-10 items-center gap-2 rounded-xl border border-line bg-surface px-3">
            <Icon name="search" className="h-4 w-4 shrink-0 text-ink-400" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('搜索待办或原笔记…', 'Search tasks or notes…')}
              className="min-w-0 flex-1 bg-transparent text-[13.5px] text-ink-900 outline-none placeholder:text-ink-400"
            />
            {query ? (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label={t('清空', 'Clear')}
                className="press grid h-7 w-7 place-items-center rounded-lg text-ink-400"
              >
                <Icon name="close" className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>

          {/* 横向滚动筛选芯片 */}
          <div className="-mx-3.5 flex gap-1.5 overflow-x-auto px-3.5 pb-1 no-scrollbar">
            {(
              [
                { id: 'open' as const, label: t('未完成', 'Open') },
                { id: 'done' as const, label: t('已完成', 'Done') },
                { id: 'all' as const, label: t('全部', 'All') },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setStatusFilter(opt.id)}
                className={cn(
                  'press h-9 shrink-0 rounded-full border px-3.5 text-[12.5px] font-medium transition-colors',
                  statusFilter === opt.id
                    ? 'border-ink-900 bg-ink-950 text-white'
                    : 'border-line bg-surface text-ink-600',
                )}
              >
                {opt.label}
              </button>
            ))}

            <span className="mx-0.5 my-1.5 w-px shrink-0 bg-line" aria-hidden="true" />

            {(
              [
                { id: 'due' as const, label: t('按到期', 'Due') },
                { id: 'card' as const, label: t('按笔记', 'Note') },
                { id: 'library' as const, label: t('按主库', 'Library') },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setGroupBy(opt.id)}
                className={cn(
                  'press h-9 shrink-0 rounded-full border px-3 text-[12.5px] font-medium transition-colors',
                  groupBy === opt.id
                    ? 'border-accent-400 bg-accent-50 text-accent-700'
                    : 'border-line bg-surface text-ink-600',
                )}
              >
                {opt.label}
              </button>
            ))}

            {libraryFilter !== 'all' ? (
              <button
                type="button"
                onClick={() => setLibraryFilter('all')}
                className="press inline-flex h-9 shrink-0 items-center gap-1 rounded-full border border-accent-300 bg-accent-50 px-3 text-[12px] font-medium text-accent-700"
              >
                <span>
                  {view.userLibraries.find((l) => l.id === libraryFilter)?.title ?? t('主库', 'Lib')}
                </span>
                <Icon name="close" className="h-3 w-3" />
              </button>
            ) : null}

            {tagFilter ? (
              <button
                type="button"
                onClick={() => setTagFilter('')}
                className="press inline-flex h-9 shrink-0 items-center gap-1 rounded-full border border-jade-300 bg-jade-50 px-3 text-[12px] font-medium text-jade-700"
              >
                <span>#{tagFilter}</span>
                <Icon name="close" className="h-3 w-3" />
              </button>
            ) : null}
          </div>

          {/* 分组待办列表 */}
          {groups.length === 0 ? (
            <EmptyState
              icon={<Icon name="check" className="h-6 w-6" />}
              title={
                statusFilter === 'open'
                  ? t('没有未完成的待办事项', 'All clear — no open tasks!')
                  : t('没有符合条件的待办', 'No matching tasks')
              }
              description={t(
                '在任意笔记中插入待办块（- [ ]），这里会自动实时聚合。',
                'Add checklist items (- [ ]) in any note and they appear here automatically.',
              )}
              className="py-12"
            />
          ) : (
            <div className="space-y-3">
              {groups.map(([key, group]) => (
                <section key={key} className="overflow-hidden rounded-2xl border border-line bg-surface">
                  <div className="flex items-center justify-between border-b border-line-soft bg-paper-deep/45 px-3.5 py-2">
                    <span className="truncate text-[12px] font-semibold text-ink-700">
                      {group.label}
                    </span>
                    <span className="font-mono text-[11px] tabular-nums text-ink-400">
                      {group.items.length}
                    </span>
                  </div>
                  <div className="divide-y divide-line-soft">
                    {group.items.map((task) => {
                      const isOverdue = !task.checked && task.dueDate && task.dueDate < today;
                      const isToday = !task.checked && task.dueDate === today;
                      return (
                        <div key={task.id} className="flex items-start gap-1 pr-3">
                          {/* ≥44px 勾选触控热区 */}
                          <button
                            type="button"
                            role="checkbox"
                            aria-checked={task.checked}
                            aria-label={task.text}
                            onClick={() => actions.toggleCardTask(task.cardId, task.blockId)}
                            className="press grid h-11 w-11 shrink-0 place-items-center"
                          >
                            <span
                              className={cn(
                                'grid h-5 w-5 place-items-center rounded-md border transition-colors',
                                task.checked
                                  ? 'border-accent-600 bg-accent-600 text-white'
                                  : 'border-line-strong bg-paper',
                              )}
                            >
                              {task.checked ? <Icon name="check" className="h-3.5 w-3.5" /> : null}
                            </span>
                          </button>

                          <div className="min-w-0 flex-1 py-2.5">
                            <p
                              className={cn(
                                'min-w-0 break-words text-[14px] leading-snug text-ink-900 [overflow-wrap:anywhere]',
                                task.checked && 'text-ink-400 line-through',
                              )}
                            >
                              {task.text}
                            </p>
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11.5px]">
                              <button
                                type="button"
                                onClick={() =>
                                  actions.openEditor(
                                    task.cardId,
                                    'full',
                                    task.hasRealBlockId ? { focusBlockId: task.blockId } : undefined,
                                  )
                                }
                                className="press inline-flex min-h-[26px] items-center gap-1 rounded-lg bg-paper-deep px-2 py-0.5 text-ink-600 hover:bg-accent-50 hover:text-accent-700"
                              >
                                <span>{task.libraryIcon}</span>
                                <span className="max-w-[180px] truncate">{task.cardTitle}</span>
                                <Icon name="arrowUpRight" className="h-3 w-3 opacity-60" />
                              </button>
                              {task.dueDate ? (
                                <span
                                  className={cn(
                                    'rounded-md px-1.5 py-0.5 font-mono text-[10.5px]',
                                    isOverdue
                                      ? 'bg-rose-50 font-medium text-rose-600'
                                      : isToday
                                        ? 'bg-amber-50 font-medium text-amber-800'
                                        : 'bg-paper text-ink-500',
                                  )}
                                >
                                  {task.dueDate}
                                </span>
                              ) : null}
                              {task.priority ? (
                                <span className="rounded-md bg-accent-50 px-1.5 py-0.5 text-[10.5px] text-accent-700">
                                  {task.priority}
                                </span>
                              ) : null}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 主库 / 标签 筛选底部弹层 */}
      <Sheet
        open={filterOpen}
        onClose={() => setFilterOpen(false)}
        title={t('筛选待办', 'Filter Tasks')}
        footer={
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                setLibraryFilter('all');
                setTagFilter('');
              }}
              className="press h-11 flex-1 rounded-xl border border-line bg-surface text-[14px] font-medium text-ink-700"
            >
              {t('重置', 'Reset')}
            </button>
            <button
              type="button"
              onClick={() => setFilterOpen(false)}
              className="press h-11 flex-1 rounded-xl bg-ink-950 text-[14px] font-medium text-white"
            >
              {t('完成', 'Done')}
            </button>
          </div>
        }
      >
        <div className="space-y-4">
          <div>
            <p className="mb-2 text-[12px] font-semibold text-ink-500">{t('按主库', 'Library')}</p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setLibraryFilter('all')}
                className={cn(
                  'press h-9 rounded-full border px-3 text-[13px] font-medium',
                  libraryFilter === 'all'
                    ? 'border-ink-900 bg-ink-950 text-white'
                    : 'border-line bg-paper text-ink-700',
                )}
              >
                {t('全部主库', 'All')}
              </button>
              {view.userLibraries.map((lib) => (
                <button
                  key={lib.id}
                  type="button"
                  onClick={() => setLibraryFilter(lib.id)}
                  className={cn(
                    'press inline-flex h-9 items-center gap-1 rounded-full border px-3 text-[13px] font-medium',
                    libraryFilter === lib.id
                      ? 'border-ink-900 bg-ink-950 text-white'
                      : 'border-line bg-paper text-ink-700',
                  )}
                >
                  <span>{lib.icon}</span>
                  <span>{lib.title}</span>
                </button>
              ))}
            </div>
          </div>

          {tagCounts.length > 0 ? (
            <div>
              <p className="mb-2 text-[12px] font-semibold text-ink-500">{t('按 #标签', 'Tags')}</p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setTagFilter('')}
                  className={cn(
                    'press h-9 rounded-full border px-3 text-[13px] font-medium',
                    !tagFilter
                      ? 'border-jade-600 bg-jade-600 text-white'
                      : 'border-line bg-paper text-ink-700',
                  )}
                >
                  {t('全部标签', 'All')}
                </button>
                {tagCounts.map((tc) => (
                  <button
                    key={tc.tag}
                    type="button"
                    onClick={() => setTagFilter(tc.tag)}
                    className={cn(
                      'press h-9 rounded-full border px-3 text-[12.5px] font-medium',
                      tagFilter === tc.tag
                        ? 'border-jade-600 bg-jade-600 text-white'
                        : 'border-line bg-paper text-ink-700',
                    )}
                  >
                    #{tc.tag} <span className="opacity-60">{tc.count}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </Sheet>
    </div>
  );
}
