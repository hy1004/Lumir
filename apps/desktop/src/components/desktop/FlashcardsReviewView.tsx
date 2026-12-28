/**
 * C2 · FSRS 间隔重复复习工作台 + AI 一键从笔记制卡。
 *
 * - 汇总全库所有 `flashcard_deck` 交互卡中的待复习与新卡，支持按卡组筛选；
 * - 键盘流：`Space` 翻面、`1/2/3/4` 对应「重来 / 困难 / 良好 / 简单」，实时预览下次复习间隔；
 * - 内置「AI 从笔记一键制卡」抽屉，可选中任意笔记生成问答草稿并创建或追加卡组。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { generateFlashcardsFromCard, type GeneratedFlashcardDraft } from '@lumir/core/ai/flashcardGen';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { renderMathPlainText } from '@/components/MathFormula';
import { cn } from '@/components/ui';
import {
  previewFsrsIntervals,
  scheduleFsrsReview,
  selectAllFlashcards,
  writeFsrsToWidgetState,
  type DueFlashcardEntry,
  type FsrsRating,
} from '@lumir/core/domain/fsrs';
import { DEFAULT_AI_PREFS } from '@lumir/core/domain/migrate';
import { cardLabel, isInteractiveCard, isNoteCard, type NoteCard } from '@lumir/core/domain/types';
import { useI18n } from '@/i18n';

const RATING_META: ReadonlyArray<{
  rating: FsrsRating;
  key: string;
  zh: string;
  en: string;
  tone: string;
}> = [
  { rating: 1, key: '1', zh: '重来', en: 'Again', tone: 'border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100' },
  { rating: 2, key: '2', zh: '困难', en: 'Hard', tone: 'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100' },
  { rating: 3, key: '3', zh: '良好', en: 'Good', tone: 'border-jade-200 bg-jade-50 text-jade-700 hover:bg-jade-100' },
  { rating: 4, key: '4', zh: '简单', en: 'Easy', tone: 'border-accent-200 bg-accent-50 text-accent-700 hover:bg-accent-100' },
];

export function FlashcardsReviewView({ initialDeckCardId = null }: { initialDeckCardId?: string | null }) {
  const { state, actions } = useApp();
  const { lang, t } = useI18n();

  const [deckFilter, setDeckFilter] = useState<string>(initialDeckCardId || 'all');
  const [practiceAll, setPracticeAll] = useState(false);
  const [flipped, setFlipped] = useState(false);
  const [reviewedInSession, setReviewedInSession] = useState(0);

  // AI 制卡面板
  const [genOpen, setGenOpen] = useState(false);
  const [sourceCardId, setSourceCardId] = useState<string>('');
  const [targetDeckId, setTargetDeckId] = useState<string>('__new__');
  const [genBusy, setGenBusy] = useState(false);
  const [drafts, setDrafts] = useState<Array<GeneratedFlashcardDraft & { selected: boolean }>>([]);
  const [genModelNotice, setGenModelNotice] = useState<string | null>(null);

  const decks = useMemo(
    () =>
      state.db.cards.filter(
        (c) =>
          c.triageStatus !== 'trashed' &&
          isInteractiveCard(c) &&
          c.payload.widgetType === 'flashcard_deck',
      ),
    [state.db.cards],
  );

  const noteCards = useMemo(
    () =>
      state.db.cards.filter(
        (c): c is NoteCard => c.triageStatus !== 'trashed' && isNoteCard(c),
      ),
    [state.db.cards],
  );

  const now = Date.now();
  const allEntries = useMemo(() => {
    const raw = selectAllFlashcards(state.db, now);
    return deckFilter === 'all' ? raw : raw.filter((e) => e.deckCardId === deckFilter);
  }, [state.db, deckFilter, reviewedInSession]); // eslint-disable-line react-hooks/exhaustive-deps

  const dueQueue = useMemo(() => {
    const pool = practiceAll ? allEntries : allEntries.filter((e) => e.isDue);
    return [...pool].sort((a, b) => {
      if (a.isNew !== b.isNew) return a.isNew ? 1 : -1;
      return (a.schedule?.dueAt ?? 0) - (b.schedule?.dueAt ?? 0);
    });
  }, [allEntries, practiceAll]);

  const current: DueFlashcardEntry | null = dueQueue[0] ?? null;
  const dueCount = allEntries.filter((e) => e.isDue).length;
  const newCount = allEntries.filter((e) => e.isNew).length;

  const intervals = useMemo(() => {
    if (!current) return null;
    return previewFsrsIntervals(current.schedule, Date.now(), lang);
  }, [current, lang]);

  const handleRate = useCallback(
    (rating: FsrsRating) => {
      if (!current) return;
      const deckCard = state.db.cards.find(
        (c) => c.id === current.deckCardId && isInteractiveCard(c),
      );
      if (!deckCard || !isInteractiveCard(deckCard)) return;
      const nextSchedule = scheduleFsrsReview(current.schedule, rating, Date.now());
      const nextState = writeFsrsToWidgetState(
        deckCard.payload.state,
        current.item.id,
        nextSchedule,
        rating,
      );
      actions.updateWidgetState(deckCard.id, nextState);
      setFlipped(false);
      setReviewedInSession((n) => n + 1);
    },
    [actions, current, state.db.cards],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (genOpen) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) {
        return;
      }
      if (!current) return;
      if (e.key === ' ') {
        e.preventDefault();
        setFlipped((v) => !v);
      } else if (flipped && ['1', '2', '3', '4'].includes(e.key)) {
        e.preventDefault();
        handleRate(Number(e.key) as FsrsRating);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [current, flipped, genOpen, handleRate]);

  const handleGenerate = async () => {
    const note = noteCards.find((n) => n.id === sourceCardId) ?? noteCards[0];
    if (!note) return;
    setGenBusy(true);
    setGenModelNotice(null);
    try {
      const res = await generateFlashcardsFromCard(note, state.db.prefs.ai ?? DEFAULT_AI_PREFS, {
        maxCards: 6,
      });
      setDrafts(res.cards.map((c) => ({ ...c, selected: true })));
      if (res.warning) {
        setGenModelNotice(t(`远程模型异常，已使用本地提炼（${res.warning}）`, `Local fallback (${res.warning})`));
      } else if (!res.usedRemote) {
        setGenModelNotice(t('已使用本地规则提炼（配置远程模型可生成更深层问答）。', 'Generated via local extractor.'));
      }
    } finally {
      setGenBusy(false);
    }
  };

  const handleSaveDrafts = () => {
    const picked = drafts.filter((d) => d.selected);
    if (picked.length === 0) return;
    const note = noteCards.find((n) => n.id === sourceCardId) ?? noteCards[0];
    const title = note ? `${cardLabel(note).slice(0, 20)} · 记忆卡` : t('AI 记忆卡组', 'AI Flashcards');
    const createdId = actions.createFlashcardDeckFromDrafts({
      title,
      cards: picked,
      libraryId: note?.libraryId,
      targetDeckCardId: targetDeckId === '__new__' ? null : targetDeckId,
      sourceCardId: note?.id,
      model: state.db.prefs.ai?.mode === 'local' ? 'local-flashcard' : state.db.prefs.ai?.model,
    });
    setDrafts([]);
    setGenOpen(false);
    if (createdId) setDeckFilter(createdId);
  };

  return (
    <section
      aria-label={t('FSRS 间隔复习队列', 'FSRS Spaced Repetition')}
      className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-paper px-5 py-7 sm:px-8"
    >
      <div className="mx-auto flex w-full max-w-[820px] flex-1 flex-col gap-5 animate-view-in">
        {/* 页头 */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="flex items-center gap-2 text-[22px] font-semibold tracking-[-0.02em] text-ink-950">
              <Icon name="flip" className="h-5 w-5 text-jade-600" />
              <span>{t('间隔重复复习（FSRS）', 'Spaced Repetition (FSRS)')}</span>
            </h1>
            <p className="mt-1 text-[12.5px] text-ink-400">
              {t('用记忆曲线调度抽认卡；按空格翻面，数字键 1–4 快速评分。', 'FSRS-4.5 scheduler. Press Space to flip and 1–4 to rate.')}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setGenOpen((v) => !v);
              if (!sourceCardId && noteCards[0]) setSourceCardId(noteCards[0].id);
            }}
            className="press inline-flex h-8 items-center gap-1.5 rounded-lg bg-ink-950 px-3 text-[12px] font-medium text-white hover:bg-ink-800"
          >
            <Icon name="sparkles" className="h-3.5 w-3.5" />
            <span>{t('AI 从笔记制卡', 'AI Generate Cards')}</span>
          </button>
        </div>

        {/* 统计与卡组选择 */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-surface/80 px-3.5 py-2.5">
          <div className="flex flex-wrap items-center gap-2 font-mono text-[11.5px] tabular-nums">
            <span className="rounded bg-accent-50 px-2 py-0.5 font-medium text-accent-700">
              {t(`待复习 ${dueCount}`, `Due ${dueCount}`)}
            </span>
            <span className="rounded bg-amber-50 px-2 py-0.5 text-amber-800">
              {t(`新卡 ${newCount}`, `New ${newCount}`)}
            </span>
            <span className="rounded bg-paper-deep px-2 py-0.5 text-ink-600">
              {t(`共 ${allEntries.length} 张`, `Total ${allEntries.length}`)}
            </span>
            <span className="text-ink-400">
              {t(`本次已评 ${reviewedInSession}`, `Reviewed ${reviewedInSession}`)}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <select
              value={deckFilter}
              onChange={(e) => {
                setDeckFilter(e.target.value);
                setFlipped(false);
              }}
              className="h-7 max-w-[200px] rounded-lg border border-line bg-paper px-2 text-[12px] text-ink-700 outline-none"
            >
              <option value="all">{t('全部卡组', 'All Decks')} ({decks.length})</option>
              {decks.map((d) => (
                <option key={d.id} value={d.id}>
                  {isInteractiveCard(d) ? d.payload.title : ''}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => {
                setPracticeAll((v) => !v);
                setFlipped(false);
              }}
              className={cn(
                'press h-7 rounded-lg border px-2.5 text-[11.5px] font-medium transition-colors',
                practiceAll
                  ? 'border-accent-400 bg-accent-50 text-accent-700'
                  : 'border-line bg-paper text-ink-600 hover:text-ink-900',
              )}
            >
              {practiceAll ? t('自由练习中', 'Practicing All') : t('自由练习全部', 'Practice All')}
            </button>
          </div>
        </div>

        {/* AI 从笔记一键制卡面板 */}
        {genOpen ? (
          <div className="space-y-3 rounded-2xl border border-accent-300 bg-accent-50/35 p-4">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <select
                value={sourceCardId || noteCards[0]?.id || ''}
                onChange={(e) => setSourceCardId(e.target.value)}
                className="h-8 w-full min-w-0 max-w-full rounded-lg border border-line bg-surface px-2.5 text-[12.5px] text-ink-800 outline-none sm:w-0 sm:min-w-[180px] sm:flex-1"
              >
                {noteCards.map((n) => (
                  <option key={n.id} value={n.id}>
                    {cardLabel(n)}
                  </option>
                ))}
              </select>
              <select
                value={targetDeckId}
                onChange={(e) => setTargetDeckId(e.target.value)}
                className="h-8 max-w-full shrink-0 rounded-lg border border-line bg-surface px-2.5 text-[12.5px] text-ink-700 outline-none sm:max-w-[220px]"
              >
                <option value="__new__">{t('＋ 新建独立卡组', '+ New Deck')}</option>
                {decks.map((d) => (
                  <option key={d.id} value={d.id}>
                    {t('追加到：', 'Append to: ')}
                    {isInteractiveCard(d) ? d.payload.title : ''}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={genBusy || noteCards.length === 0}
                onClick={() => void handleGenerate()}
                className="press h-8 rounded-lg bg-accent-600 px-3.5 text-[12px] font-medium text-white hover:bg-accent-700 disabled:opacity-50"
              >
                {genBusy ? t('生成中…', 'Generating…') : t('生成记忆卡', 'Generate')}
              </button>
            </div>
            {genModelNotice ? <p className="text-[11.5px] text-ink-500">{genModelNotice}</p> : null}
            {drafts.length > 0 ? (
              <div className="space-y-2">
                <div className="max-h-60 space-y-1.5 overflow-y-auto pr-1">
                  {drafts.map((d, idx) => (
                    <label
                      key={d.id}
                      className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-line bg-surface p-2.5 text-[12px]"
                    >
                      <input
                        type="checkbox"
                        checked={d.selected}
                        onChange={(e) =>
                          setDrafts((prev) =>
                            prev.map((x, i) => (i === idx ? { ...x, selected: e.target.checked } : x)),
                          )
                        }
                        className="mt-0.5 h-3.5 w-3.5 rounded accent-accent-600"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="font-medium text-ink-900">Q: {d.front}</p>
                        <p className="mt-0.5 text-ink-500">A: {d.back}</p>
                      </div>
                    </label>
                  ))}
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setDrafts([])}
                    className="h-7 rounded-lg px-2.5 text-[12px] text-ink-500 hover:bg-paper-deep"
                  >
                    {t('清空', 'Clear')}
                  </button>
                  <button
                    type="button"
                    disabled={!drafts.some((d) => d.selected)}
                    onClick={handleSaveDrafts}
                    className="h-7 rounded-lg bg-ink-950 px-3.5 text-[12px] font-medium text-white hover:bg-ink-800 disabled:opacity-40"
                  >
                    {t(`保存所选 (${drafts.filter((d) => d.selected).length})`, `Save (${drafts.filter((d) => d.selected).length})`)}
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {/* 核心复习舞台 */}
        {current ? (
          <div className="flex flex-col gap-4">
            <div className="flex items-center justify-between text-[12px] text-ink-500">
              <span className="truncate font-medium">
                {current.deckTitle}
                {current.isNew ? (
                  <span className="ml-2 rounded bg-amber-50 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-800">
                    {t('新卡', 'New')}
                  </span>
                ) : null}
              </span>
              {current.item.sourceCardId ? (
                <button
                  type="button"
                  onClick={() => actions.openEditor(current.item.sourceCardId!, 'peek')}
                  className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11.5px] text-accent-700 hover:bg-accent-50"
                >
                  <Icon name="arrowUpRight" className="h-3.5 w-3.5" />
                  {t('溯源原笔记', 'Source Note')}
                </button>
              ) : null}
            </div>

            <button
              type="button"
              onClick={() => setFlipped((v) => !v)}
              className={cn(
                'press flex min-h-[240px] w-full flex-col justify-between rounded-2xl border p-6 text-left shadow-card transition-colors',
                flipped
                  ? 'border-accent-300 bg-accent-50/35'
                  : 'border-line bg-surface hover:border-line-strong',
              )}
            >
              <div className="flex items-center justify-between">
                <span className="rounded bg-black/[0.05] px-2 py-0.5 text-[11px] font-semibold text-ink-500">
                  {flipped ? t('参考答案', 'Answer') : t('问题 / 线索', 'Prompt')}
                </span>
                <span className="text-[11px] text-ink-400">
                  {flipped ? t('空格回正面', 'Space to flip') : t('点击或按空格显示答案', 'Click or Space to reveal')}
                </span>
              </div>

              <div className="my-6 min-w-0 whitespace-pre-wrap break-words text-[16px] leading-relaxed text-ink-950 [overflow-wrap:anywhere]">
                {renderMathPlainText(
                  flipped ? current.item.back : current.item.front,
                  `fsrs_${current.item.id}_${flipped ? 'b' : 'f'}`,
                )}
              </div>

              <div className="flex items-center justify-between font-mono text-[11px] text-ink-400">
                <span>
                  {current.schedule
                    ? t(`复习 ${current.schedule.reps} 次 · 稳定度 ${current.schedule.stability.toFixed(1)}d`, `Reps ${current.schedule.reps} · S ${current.schedule.stability.toFixed(1)}d`)
                    : t('首次学习', 'First review')}
                </span>
                <span>{t(`队列剩余 ${dueQueue.length}`, `${dueQueue.length} left`)}</span>
              </div>
            </button>

            {flipped && intervals ? (
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                {RATING_META.map((m) => (
                  <button
                    key={m.rating}
                    type="button"
                    onClick={() => handleRate(m.rating)}
                    className={cn(
                      'press flex flex-col items-center justify-center rounded-xl border py-3 transition-colors',
                      m.tone,
                    )}
                  >
                    <span className="text-[13px] font-semibold">
                      {lang === 'en' ? m.en : m.zh}
                      <span className="ml-1 font-mono text-[10.5px] opacity-60">[{m.key}]</span>
                    </span>
                    <span className="mt-0.5 font-mono text-[11px] opacity-80">
                      {intervals[m.rating].label}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setFlipped(true)}
                className="press h-11 w-full rounded-xl bg-ink-950 text-[13.5px] font-medium text-white hover:bg-ink-800"
              >
                {t('显示答案（Space）', 'Show Answer (Space)')}
              </button>
            )}
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-line bg-surface/60 py-16 text-center">
            <div className="grid h-11 w-11 place-items-center rounded-2xl bg-jade-50 text-jade-700">
              <Icon name="check" className="h-5 w-5" />
            </div>
            <p className="text-[15px] font-semibold text-ink-900">
              {allEntries.length === 0
                ? t('还没有任何抽认卡', 'No flashcards yet')
                : t('今日待复习已全部清空！', 'All due flashcards completed!')}
            </p>
            <p className="max-w-sm text-[12.5px] text-ink-400">
              {allEntries.length === 0
                ? t('点击右上角「AI 从笔记制卡」，把任意笔记一秒转化为间隔复习卡组。', 'Click "AI Generate Cards" to turn any note into an FSRS deck.')
                : t('记忆曲线会在最佳遗忘临界点提醒你重温。也可以点击「自由练习全部」提前巩固。', 'FSRS will remind you right before you forget.')}
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
