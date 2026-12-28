/**
 * C3 · 日历视图（CalendarView）：月视图 / 周视图。
 *
 * 同时支持两种形态：
 * - 顶层页面（`{ kind: 'calendar' }`）：聚合全库每日日记、截止日期与创建记录；
 * - 内嵌于 `LibraryHubView` 的「日历」视角（传入 `embeddedLibraryId`）。
 */

import { useMemo, useState, type FormEvent } from 'react';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';
import {
  buildMonthGrid,
  buildWeekGrid,
  parseDateKeyLocal,
  selectCalendarEvents,
  shiftDateKey,
  shiftMonth,
  type CalendarEventKind,
} from '@lumir/core/domain/calendar';
import { useI18n } from '@/i18n';
import { todayKey } from '@lumir/core/lib/date';

const KIND_META: Record<CalendarEventKind, { zh: string; en: string; pill: string; dot: string }> = {
  daily: { zh: '日记', en: 'Daily', pill: 'bg-jade-50 text-jade-700 border-jade-200', dot: 'bg-jade-500' },
  due: { zh: '截止', en: 'Due', pill: 'bg-amber-50 text-amber-800 border-amber-200', dot: 'bg-amber-500' },
  captured: { zh: '创建', en: 'Created', pill: 'bg-accent-50 text-accent-700 border-accent-200', dot: 'bg-accent-500' },
};

const WEEKDAYS_ZH = ['一', '二', '三', '四', '五', '六', '日'];
const WEEKDAYS_EN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export interface CalendarViewProps {
  embeddedLibraryId?: string | null;
}

export function CalendarView({ embeddedLibraryId = null }: CalendarViewProps) {
  const { state, actions } = useApp();
  const { lang, t } = useI18n();
  const today = todayKey();
  const todayDate = parseDateKeyLocal(today);

  const [mode, setMode] = useState<'month' | 'week'>('month');
  const [cursor, setCursor] = useState({ year: todayDate.getFullYear(), monthIndex0: todayDate.getMonth() });
  const [selectedDate, setSelectedDate] = useState<string>(today);
  const [activeKinds, setActiveKinds] = useState<Record<CalendarEventKind, boolean>>({
    daily: true,
    due: true,
    captured: true,
  });
  const [newDatedTitle, setNewDatedTitle] = useState('');

  const enabledKinds = useMemo(
    () => (['daily', 'due', 'captured'] as CalendarEventKind[]).filter((k) => activeKinds[k]),
    [activeKinds],
  );

  const eventsMap = useMemo(
    () =>
      selectCalendarEvents(state.db, {
        libraryId: embeddedLibraryId,
        kinds: enabledKinds,
      }),
    [state.db, embeddedLibraryId, enabledKinds],
  );

  const cells = useMemo(() => {
    if (mode === 'week') return buildWeekGrid(selectedDate, today);
    return buildMonthGrid(cursor.year, cursor.monthIndex0, today);
  }, [mode, selectedDate, cursor, today]);

  const selectedEvents = eventsMap.get(selectedDate) ?? [];

  const toggleKind = (kind: CalendarEventKind) => {
    setActiveKinds((prev) => ({ ...prev, [kind]: !prev[kind] }));
  };

  const handlePrev = () => {
    if (mode === 'week') {
      setSelectedDate((d) => shiftDateKey(d, -7));
    } else {
      setCursor((c) => shiftMonth(c.year, c.monthIndex0, -1));
    }
  };

  const handleNext = () => {
    if (mode === 'week') {
      setSelectedDate((d) => shiftDateKey(d, 7));
    } else {
      setCursor((c) => shiftMonth(c.year, c.monthIndex0, 1));
    }
  };

  const handleToday = () => {
    setCursor({ year: todayDate.getFullYear(), monthIndex0: todayDate.getMonth() });
    setSelectedDate(today);
  };

  const handleAddDatedCard = (e: FormEvent) => {
    e.preventDefault();
    const title = newDatedTitle.trim();
    if (!title) return;
    const id = actions.createCardFromTemplate({
      markdown: `# ${title}\n\n`,
      libraryId: embeddedLibraryId ?? undefined,
      properties: { dueDate: selectedDate, status: '待开始' },
      openEditor: false,
    });
    if (id) setNewDatedTitle('');
  };

  const headerLabel =
    mode === 'week'
      ? `${cells[0]?.dateKey} ~ ${cells[6]?.dateKey}`
      : lang === 'en'
        ? `${cursor.year}-${String(cursor.monthIndex0 + 1).padStart(2, '0')}`
        : `${cursor.year} 年 ${cursor.monthIndex0 + 1} 月`;

  const inner = (
    <div className="flex min-h-0 flex-col gap-4">
      {/* 顶栏 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className={cn('font-semibold tracking-[-0.02em] text-ink-950', embeddedLibraryId ? 'text-[16px]' : 'text-[22px]')}>
            {headerLabel}
          </h2>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={handlePrev}
              aria-label={t('上一周期', 'Previous')}
              className="press grid h-7 w-7 place-items-center rounded-lg border border-line bg-surface text-ink-600 hover:bg-paper-deep"
            >
              <Icon name="chevronLeft" className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={handleToday}
              className="press h-7 rounded-lg border border-line bg-surface px-2.5 text-[12px] font-medium text-ink-700 hover:bg-paper-deep"
            >
              {t('今天', 'Today')}
            </button>
            <button
              type="button"
              onClick={handleNext}
              aria-label={t('下一周期', 'Next')}
              className="press grid h-7 w-7 place-items-center rounded-lg border border-line bg-surface text-ink-600 hover:bg-paper-deep"
            >
              <Icon name="chevronRight" className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1">
            {(['daily', 'due', 'captured'] as CalendarEventKind[]).map((k) => {
              const meta = KIND_META[k];
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => toggleKind(k)}
                  className={cn(
                    'press inline-flex h-7 items-center gap-1.5 rounded-lg border px-2 text-[11.5px] font-medium transition-colors',
                    activeKinds[k]
                      ? meta.pill
                      : 'border-line bg-paper text-ink-400 opacity-70',
                  )}
                >
                  <span className={cn('h-1.5 w-1.5 rounded-full', meta.dot)} />
                  <span>{lang === 'en' ? meta.en : meta.zh}</span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-0.5 rounded-lg bg-paper-deep p-0.5">
            {(['month', 'week'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                className={cn(
                  'rounded-md px-2.5 py-1 text-[11.5px] font-medium transition-colors',
                  mode === m
                    ? 'bg-surface text-ink-950 shadow-hairline'
                    : 'text-ink-500 hover:text-ink-900',
                )}
              >
                {m === 'month' ? t('月', 'Month') : t('周', 'Week')}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 日历网格 + 右侧日期详情 */}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_280px]">
        <div className="overflow-hidden rounded-2xl border border-line bg-surface">
          <div className="grid grid-cols-7 border-b border-line bg-paper-deep/50">
            {(lang === 'en' ? WEEKDAYS_EN : WEEKDAYS_ZH).map((wd) => (
              <div key={wd} className="py-2 text-center text-[11.5px] font-medium text-ink-500">
                {wd}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7">
            {cells.map((cell) => {
              const dayEvents = eventsMap.get(cell.dateKey) ?? [];
              const isSelected = cell.dateKey === selectedDate;
              return (
                <button
                  key={cell.dateKey}
                  type="button"
                  onClick={() => setSelectedDate(cell.dateKey)}
                  className={cn(
                    'flex min-h-[82px] flex-col items-start gap-1 border-b border-r border-line-soft p-1.5 text-left transition-colors',
                    mode === 'week' && 'min-h-[180px]',
                    !cell.inMonth && mode === 'month' && 'bg-paper/60 text-ink-300',
                    isSelected ? 'bg-accent-50/45 ring-1 ring-inset ring-accent-400' : 'hover:bg-paper/50',
                  )}
                >
                  <span
                    className={cn(
                      'inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1 font-mono text-[11px] font-medium tabular-nums',
                      cell.isToday
                        ? 'bg-accent-600 text-white'
                        : isSelected
                          ? 'text-accent-700'
                          : cell.inMonth
                            ? 'text-ink-700'
                            : 'text-ink-300',
                    )}
                  >
                    {cell.day}
                  </span>
                  <div className="flex w-full flex-col gap-0.5 overflow-hidden">
                    {dayEvents.slice(0, mode === 'week' ? 8 : 3).map((ev, i) => (
                      <span
                        key={`${ev.card.id}_${ev.kind}_${i}`}
                        className={cn(
                          'truncate rounded border px-1 py-0.2 text-[10.5px] leading-tight',
                          KIND_META[ev.kind].pill,
                        )}
                      >
                        {ev.label}
                      </span>
                    ))}
                    {dayEvents.length > (mode === 'week' ? 8 : 3) ? (
                      <span className="px-1 font-mono text-[10px] text-ink-400">
                        +{dayEvents.length - (mode === 'week' ? 8 : 3)}
                      </span>
                    ) : null}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* 当日详情面板 */}
        <div className="flex flex-col gap-3 rounded-2xl border border-line bg-surface p-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[13px] font-semibold text-ink-950">{selectedDate}</span>
            <button
              type="button"
              onClick={() => actions.openDailyNote(selectedDate)}
              className="press rounded-lg bg-jade-50 px-2 py-1 text-[11.5px] font-medium text-jade-700 hover:bg-jade-100"
            >
              {t('打开 / 新建日记', 'Open Daily Note')}
            </button>
          </div>

          <form onSubmit={handleAddDatedCard} className="flex gap-1.5">
            <input
              type="text"
              value={newDatedTitle}
              onChange={(e) => setNewDatedTitle(e.target.value)}
              placeholder={t('在此日期新增卡片…', 'Add card due this day…')}
              className="h-7 min-w-0 flex-1 rounded-lg border border-line bg-paper px-2 text-[12px] text-ink-900 outline-none focus:border-accent-500 focus:bg-surface"
            />
            <button
              type="submit"
              disabled={!newDatedTitle.trim()}
              className="press h-7 shrink-0 rounded-lg bg-ink-950 px-2.5 text-[11.5px] font-medium text-white disabled:opacity-35"
            >
              {t('加', 'Add')}
            </button>
          </form>

          <div className="flex-1 space-y-1.5 overflow-y-auto">
            {selectedEvents.length === 0 ? (
              <p className="py-8 text-center text-[12px] text-ink-400">
                {t('这一天暂无关联卡片', 'No notes on this date')}
              </p>
            ) : (
              selectedEvents.map((ev, idx) => (
                <button
                  key={`${ev.card.id}_${ev.kind}_${idx}`}
                  type="button"
                  onClick={() => actions.openEditor(ev.card.id, 'peek')}
                  onDoubleClick={() => actions.openEditor(ev.card.id, 'full')}
                  className="press flex w-full items-center justify-between gap-2 rounded-xl border border-line-soft bg-paper/65 px-2.5 py-2 text-left transition-colors hover:border-accent-300 hover:bg-surface"
                >
                  <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-ink-900">
                    {ev.label}
                  </span>
                  <span className={cn('shrink-0 rounded border px-1.5 py-0.5 text-[10px]', KIND_META[ev.kind].pill)}>
                    {lang === 'en' ? KIND_META[ev.kind].en : KIND_META[ev.kind].zh}
                  </span>
                </button>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );

  if (embeddedLibraryId) {
    return <div className="py-1">{inner}</div>;
  }

  return (
    <section
      aria-label={t('日历视图', 'Calendar View')}
      className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-paper px-5 py-7 sm:px-8"
    >
      <div className="mx-auto w-full max-w-[1140px] animate-view-in">{inner}</div>
    </section>
  );
}
