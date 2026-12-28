/**
 * C1 · 全局待办聚合中心（TasksHubView）。
 *
 * 跨全库实时聚合所有非回收站笔记里的 `checkListItem` 待办块：
 * - 顶部 4 格统计（待办 / 今日到期 / 已逾期 / 已完成）+ 「添加待办到今日日记」快速输入框；
 * - 按状态 / 主库 / #标签 / 关键词过滤，按「所属笔记 / 到期日 / 主库」分组；
 * - 点击勾选直接回写原卡文档（支持 Ctrl+Z 一键撤销），点击来源卡片徽标定位到原块。
 */

import { useMemo, useState, type FormEvent } from 'react';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';
import { selectTagCounts } from '@lumir/core/domain/selectors';
import { selectAllTasks, type ExtractedTaskItem } from '@lumir/core/domain/tasks';
import { useI18n } from '@/i18n';
import { todayKey } from '@lumir/core/lib/date';

type GroupMode = 'card' | 'due' | 'library';

export function TasksHubView({ initialLibraryId = null }: { initialLibraryId?: string | null }) {
  const { state, actions, view } = useApp();
  const { t } = useI18n();
  const today = todayKey();

  const [statusFilter, setStatusFilter] = useState<'open' | 'done' | 'all'>('open');
  const [libraryFilter, setLibraryFilter] = useState<string>(initialLibraryId || 'all');
  const [tagFilter, setTagFilter] = useState<string>('');
  const [query, setQuery] = useState('');
  const [groupBy, setGroupBy] = useState<GroupMode>('due');
  const [quickDraft, setQuickDraft] = useState('');

  const allTasks = useMemo(() => selectAllTasks(state.db, { status: 'all' }), [state.db]);
  const tagCounts = useMemo(() => selectTagCounts(state.db).slice(0, 30), [state.db]);

  const stats = useMemo(() => {
    let open = 0;
    let done = 0;
    let dueToday = 0;
    let overdue = 0;
    for (const task of allTasks) {
      if (task.checked) {
        done += 1;
      } else {
        open += 1;
        if (task.dueDate === today) dueToday += 1;
        else if (task.dueDate && task.dueDate < today) overdue += 1;
      }
    }
    return { open, done, dueToday, overdue };
  }, [allTasks, today]);

  const filtered = useMemo(
    () =>
      selectAllTasks(state.db, {
        status: statusFilter,
        libraryId: libraryFilter === 'all' ? null : libraryFilter,
        tag: tagFilter || null,
        query,
      }),
    [state.db, statusFilter, libraryFilter, tagFilter, query],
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

  const handleQuickAdd = (e: FormEvent) => {
    e.preventDefault();
    if (!quickDraft.trim()) return;
    if (actions.quickAddTaskToToday(quickDraft)) {
      setQuickDraft('');
    }
  };

  return (
    <section
      aria-label={t('全局待办中心', 'Global Tasks Hub')}
      className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-paper px-5 py-7 sm:px-8"
    >
      <div className="mx-auto w-full max-w-[860px] space-y-5 animate-view-in">
        {/* 页头 */}
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="flex items-center gap-2 text-[22px] font-semibold tracking-[-0.02em] text-ink-950">
              <Icon name="todo" className="h-5 w-5 text-accent-600" />
              <span>{t('全局待办中心', 'Tasks Hub')}</span>
            </h1>
            <p className="mt-1 text-[12.5px] text-ink-400">
              {t('自动聚合全库所有笔记中的 - [ ] 待办，勾选即时回写原卡并支持撤销。', 'Aggregates all checklist tasks across your notes. Checking writes back directly.')}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] tabular-nums">
            <span className="rounded-lg border border-line bg-surface px-2.5 py-1 text-ink-700">
              {t(`待办 ${stats.open}`, `Open ${stats.open}`)}
            </span>
            <span className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-amber-800">
              {t(`今日 ${stats.dueToday}`, `Today ${stats.dueToday}`)}
            </span>
            {stats.overdue > 0 ? (
              <span className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-rose-600">
                {t(`逾期 ${stats.overdue}`, `Overdue ${stats.overdue}`)}
              </span>
            ) : null}
            <span className="rounded-lg border border-jade-200 bg-jade-50 px-2.5 py-1 text-jade-700">
              {t(`完成 ${stats.done}`, `Done ${stats.done}`)}
            </span>
          </div>
        </div>

        {/* 快速添加到今日日记 */}
        <form
          onSubmit={handleQuickAdd}
          className="flex items-center gap-2 rounded-xl border border-line bg-surface p-2 shadow-hairline focus-within:border-accent-400"
        >
          <Icon name="plus" className="ml-1.5 h-4 w-4 shrink-0 text-ink-400" />
          <input
            type="text"
            value={quickDraft}
            onChange={(e) => setQuickDraft(e.target.value)}
            placeholder={t('添加待办到今日日记（支持 @2026-12-30 设定截止日，Enter 回车保存）…', 'Add task to today’s Daily Note (supports @YYYY-MM-DD, Enter to save)…')}
            className="min-w-0 flex-1 bg-transparent text-[13px] text-ink-900 outline-none placeholder:text-ink-400"
          />
          <button
            type="submit"
            disabled={!quickDraft.trim()}
            className="press h-7 shrink-0 rounded-lg bg-ink-950 px-3 text-[12px] font-medium text-white hover:bg-ink-800 disabled:opacity-35"
          >
            {t('添加', 'Add')}
          </button>
        </form>

        {/* 筛选条 */}
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface/75 px-3 py-2">
          <div className="flex items-center gap-0.5 rounded-lg bg-paper-deep p-0.5">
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
                  'rounded-md px-2.5 py-1 text-[11.5px] font-medium transition-colors',
                  statusFilter === opt.id
                    ? 'bg-surface text-ink-950 shadow-hairline'
                    : 'text-ink-500 hover:text-ink-900',
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('搜索待办或原笔记…', 'Search tasks or notes…')}
            className="h-7 min-w-[140px] flex-1 rounded-lg border border-line bg-paper px-2.5 text-[12px] text-ink-800 outline-none focus:border-accent-500 focus:bg-surface"
          />

          <select
            value={libraryFilter}
            onChange={(e) => setLibraryFilter(e.target.value)}
            className="h-7 rounded-lg border border-line bg-paper px-2 text-[12px] text-ink-700 outline-none"
          >
            <option value="all">{t('全部主库', 'All Libraries')}</option>
            {view.userLibraries.map((lib) => (
              <option key={lib.id} value={lib.id}>
                {lib.icon} {lib.title}
              </option>
            ))}
          </select>

          {tagCounts.length > 0 ? (
            <select
              value={tagFilter}
              onChange={(e) => setTagFilter(e.target.value)}
              className="h-7 rounded-lg border border-line bg-paper px-2 text-[12px] text-ink-700 outline-none"
            >
              <option value="">{t('全部 #标签', 'All #Tags')}</option>
              {tagCounts.map((tc) => (
                <option key={tc.tag} value={tc.tag}>
                  #{tc.tag} ({tc.count})
                </option>
              ))}
            </select>
          ) : null}

          <select
            value={groupBy}
            onChange={(e) => setGroupBy(e.target.value as GroupMode)}
            className="h-7 rounded-lg border border-line bg-paper px-2 text-[12px] text-ink-700 outline-none"
          >
            <option value="due">{t('按到期日分组', 'Group by Due Date')}</option>
            <option value="card">{t('按所属笔记分组', 'Group by Note')}</option>
            <option value="library">{t('按主库分组', 'Group by Library')}</option>
          </select>
        </div>

        {/* 待办列表 */}
        {groups.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-line py-16 text-center">
            <p className="text-[13.5px] font-medium text-ink-600">
              {statusFilter === 'open'
                ? t('太棒了，当前没有未完成的待办事项！', 'All clear — no open tasks!')
                : t('没有符合筛选条件的待办。', 'No matching tasks found.')}
            </p>
          </div>
        ) : (
          <div className="space-y-4 pb-8">
            {groups.map(([key, group]) => (
              <div key={key} className="overflow-hidden rounded-xl border border-line bg-surface">
                <div className="flex items-center justify-between border-b border-line-soft bg-paper-deep/45 px-3.5 py-2">
                  <span className="truncate text-[12px] font-semibold text-ink-700">{group.label}</span>
                  <span className="font-mono text-[11px] tabular-nums text-ink-400">{group.items.length}</span>
                </div>
                <div className="divide-y divide-line-soft">
                  {group.items.map((task) => {
                    const isOverdue = !task.checked && task.dueDate && task.dueDate < today;
                    const isToday = !task.checked && task.dueDate === today;
                    return (
                      <div
                        key={task.id}
                        className="group flex items-start gap-2.5 px-3.5 py-2.5 transition-colors hover:bg-paper/60"
                      >
                        <input
                          type="checkbox"
                          checked={task.checked}
                          onChange={() => actions.toggleCardTask(task.cardId, task.blockId)}
                          className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-line-strong accent-accent-600"
                        />
                        <div className="min-w-0 flex-1">
                          <p
                            className={cn(
                              'min-w-0 break-words text-[13px] leading-snug text-ink-900 [overflow-wrap:anywhere]',
                              task.checked && 'text-ink-400 line-through',
                            )}
                          >
                            {task.text}
                          </p>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                            <button
                              type="button"
                              onClick={() =>
                                actions.openEditor(
                                  task.cardId,
                                  'peek',
                                  task.hasRealBlockId ? { focusBlockId: task.blockId } : undefined,
                                )
                              }
                              className="inline-flex items-center gap-1 rounded bg-paper-deep px-1.5 py-0.5 text-ink-600 hover:bg-accent-50 hover:text-accent-700"
                            >
                              <span>{task.libraryIcon}</span>
                              <span className="max-w-[180px] truncate">{task.cardTitle}</span>
                            </button>
                            {task.dueDate ? (
                              <span
                                className={cn(
                                  'rounded px-1.5 py-0.5 font-mono text-[10.5px]',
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
                              <span className="rounded bg-accent-50/70 px-1.5 py-0.5 text-[10.5px] text-accent-700">
                                {task.priority}
                              </span>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
