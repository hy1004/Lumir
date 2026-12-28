/**
 * 单卡本地版本快照历史 & 行级 Diff 对比恢复弹窗。
 *
 * 左侧：按时间倒序的快照列表（含原因徽标、字数与相对时间），支持手动「立即存快照」与删除单份快照；
 * 右侧：「差异对比 (Diff)」与「完整预览」双 Tab，绿增红删行级对照，一键安全恢复（恢复前自动存备份）。
 */

import { useMemo, useState } from 'react';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';
import {
  computeLineDiff,
  deleteCardSnapshot,
  listCardSnapshots,
  recordCardSnapshot,
  type CardSnapshot,
  type CardSnapshotReason,
} from '@lumir/core/data/cardHistory';
import { useI18n } from '@/i18n';

const REASON_LABELS: Record<CardSnapshotReason, { zh: string; en: string; tone: string }> = {
  auto: { zh: '自动', en: 'Auto', tone: 'bg-paper-deep text-ink-500 border-line-soft' },
  manual: { zh: '手动', en: 'Manual', tone: 'bg-accent-50 text-accent-700 border-accent-200' },
  before_ai: { zh: 'AI 改写前', en: 'Pre-AI', tone: 'bg-amber-50 text-amber-800 border-amber-200' },
  before_restore: { zh: '恢复前备份', en: 'Pre-Restore', tone: 'bg-jade-50 text-jade-700 border-jade-200' },
};

export interface CardHistoryModalProps {
  cardId: string;
  currentTitle: string;
  currentMarkdown: string;
  onRestore: (snapshot: CardSnapshot) => void;
  onClose: () => void;
}

export function CardHistoryModal({
  cardId,
  currentTitle,
  currentMarkdown,
  onRestore,
  onClose,
}: CardHistoryModalProps) {
  const { t, lang, relativeTime } = useI18n();
  const [snapshots, setSnapshots] = useState<CardSnapshot[]>(() => listCardSnapshots(cardId));
  const [selectedId, setSelectedId] = useState<string | null>(() => snapshots[0]?.id ?? null);
  const [tab, setTab] = useState<'diff' | 'preview'>('diff');

  const selected = useMemo(
    () => snapshots.find((s) => s.id === selectedId) ?? snapshots[0] ?? null,
    [snapshots, selectedId],
  );

  const diffLines = useMemo(() => {
    if (!selected) return [];
    return computeLineDiff(selected.markdown, currentMarkdown);
  }, [selected, currentMarkdown]);

  const diffStats = useMemo(() => {
    let added = 0;
    let removed = 0;
    for (const line of diffLines) {
      if (line.kind === 'add') added += 1;
      else if (line.kind === 'del') removed += 1;
    }
    return { added, removed };
  }, [diffLines]);

  const handleSaveNow = () => {
    const created = recordCardSnapshot(cardId, currentTitle, currentMarkdown, 'manual');
    const next = listCardSnapshots(cardId);
    setSnapshots(next);
    if (created) setSelectedId(created.id);
  };

  const handleDelete = (snapshotId: string) => {
    const next = deleteCardSnapshot(cardId, snapshotId);
    setSnapshots(next);
    if (selectedId === snapshotId) setSelectedId(next[0]?.id ?? null);
  };

  const formatExact = (ts: number) => {
    const d = new Date(ts);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('版本历史', 'Version History')}
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex h-[min(82vh,640px)] w-[min(92vw,920px)] flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-popover">
        {/* 顶栏 */}
        <div className="flex shrink-0 items-center justify-between border-b border-line-soft px-4 py-3">
          <div className="flex items-center gap-2">
            <Icon name="clock" className="h-4 w-4 text-accent-600" />
            <h2 className="text-[14px] font-semibold text-ink-950">
              {t('版本历史与差异恢复', 'Version History')}
            </h2>
            <span className="truncate text-[12px] text-ink-400">· {currentTitle || t('未命名卡片', 'Untitled')}</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleSaveNow}
              className="press inline-flex h-7 items-center gap-1 rounded-lg border border-line bg-paper px-2.5 text-[12px] font-medium text-ink-800 hover:border-accent-400 hover:text-accent-700"
            >
              <Icon name="plus" className="h-3.5 w-3.5" />
              <span>{t('立即存快照', 'Save Snapshot')}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label={t('关闭', 'Close')}
              className="press grid h-7 w-7 place-items-center rounded-lg text-ink-400 hover:bg-black/[0.05] hover:text-ink-900"
            >
              <Icon name="close" className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* 双栏主体 */}
        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          {/* 左栏快照列表 */}
          <div className="w-full shrink-0 overflow-y-auto border-b border-line-soft bg-paper/50 p-2 sm:w-[260px] sm:border-b-0 sm:border-r">
            {snapshots.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 px-4 py-10 text-center">
                <Icon name="clock" className="h-6 w-6 text-ink-300" />
                <p className="text-[12.5px] font-medium text-ink-600">
                  {t('暂无历史快照', 'No snapshots yet')}
                </p>
                <p className="text-[11.5px] leading-relaxed text-ink-400">
                  {t(
                    '编辑保存或 AI 改写前会自动留存，也可点击右上角「立即存快照」。',
                    'Snapshots are saved automatically on edits and before AI rewrites.',
                  )}
                </p>
              </div>
            ) : (
              <div className="space-y-1">
                {snapshots.map((snap) => {
                  const active = selected?.id === snap.id;
                  const meta = REASON_LABELS[snap.reason];
                  return (
                    <div
                      key={snap.id}
                      onClick={() => setSelectedId(snap.id)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setSelectedId(snap.id);
                        }
                      }}
                      className={cn(
                        'group cursor-pointer rounded-xl border px-3 py-2.5 transition-colors',
                        active
                          ? 'border-accent-400 bg-surface shadow-xs'
                          : 'border-transparent hover:border-line hover:bg-surface/75',
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={cn(
                            'rounded border px-1.5 py-0.5 text-[10px] font-medium',
                            meta.tone,
                          )}
                        >
                          {lang === 'en' ? meta.en : meta.zh}
                        </span>
                        <div className="flex items-center gap-1">
                          <span className="font-mono text-[10.5px] text-ink-400">
                            {relativeTime(snap.savedAt)}
                          </span>
                          <button
                            type="button"
                            aria-label={t('删除此快照', 'Delete snapshot')}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDelete(snap.id);
                            }}
                            className="grid h-5 w-5 place-items-center rounded text-ink-300 opacity-0 transition hover:bg-rose-50 hover:text-rose-600 group-hover:opacity-100"
                          >
                            <Icon name="trash" className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                      <p className="mt-1 truncate text-[12px] font-medium text-ink-800">
                        {formatExact(snap.savedAt)}
                      </p>
                      <p className="mt-0.5 font-mono text-[10.5px] text-ink-400">
                        {t(`${snap.charCount.toLocaleString()} 字`, `${snap.charCount.toLocaleString()} chars`)}
                      </p>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 右栏 Diff / 预览 */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {selected ? (
              <>
                <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line-soft px-4 py-2">
                  <div className="flex items-center gap-1 rounded-lg bg-paper-deep p-0.5">
                    <button
                      type="button"
                      onClick={() => setTab('diff')}
                      className={cn(
                        'rounded-md px-2.5 py-1 text-[11.5px] font-medium transition-colors',
                        tab === 'diff'
                          ? 'bg-surface text-ink-950 shadow-hairline'
                          : 'text-ink-500 hover:text-ink-900',
                      )}
                    >
                      {t('差异对比', 'Diff')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setTab('preview')}
                      className={cn(
                        'rounded-md px-2.5 py-1 text-[11.5px] font-medium transition-colors',
                        tab === 'preview'
                          ? 'bg-surface text-ink-950 shadow-hairline'
                          : 'text-ink-500 hover:text-ink-900',
                      )}
                    >
                      {t('快照全文', 'Snapshot')}
                    </button>
                  </div>

                  <div className="flex items-center gap-3">
                    {tab === 'diff' ? (
                      <span className="font-mono text-[11px] tabular-nums">
                        <span className="text-jade-700">+{diffStats.added}</span>
                        <span className="mx-1 text-ink-300">/</span>
                        <span className="text-rose-600">-{diffStats.removed}</span>
                      </span>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => {
                        onRestore(selected);
                        onClose();
                      }}
                      className="press inline-flex h-7 items-center gap-1 rounded-lg bg-ink-950 px-3 text-[12px] font-medium text-white hover:bg-ink-800"
                    >
                      <Icon name="restore" className="h-3.5 w-3.5" />
                      <span>{t('恢复此版本', 'Restore Version')}</span>
                    </button>
                  </div>
                </div>

                <div className="min-h-0 flex-1 overflow-auto bg-paper/35 p-4">
                  {tab === 'diff' ? (
                    diffStats.added === 0 && diffStats.removed === 0 ? (
                      <p className="py-12 text-center text-[12.5px] text-ink-400">
                        {t('该快照与当前正文完全一致。', 'This snapshot matches the current document.')}
                      </p>
                    ) : (
                      <div className="overflow-hidden rounded-xl border border-line bg-surface font-mono text-[12px] leading-6">
                        {diffLines.map((line, idx) => (
                          <div
                            key={idx}
                            className={cn(
                              'flex whitespace-pre-wrap break-all px-3 py-0.5',
                              line.kind === 'add' && 'bg-jade-50/90 text-jade-800',
                              line.kind === 'del' && 'bg-rose-50/90 text-rose-700 line-through decoration-rose-400/70',
                              line.kind === 'same' && 'text-ink-600',
                            )}
                          >
                            <span className="mr-2.5 w-3 shrink-0 select-none opacity-60">
                              {line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}
                            </span>
                            <span className="min-w-0 flex-1">{line.text || ' '}</span>
                          </div>
                        ))}
                      </div>
                    )
                  ) : (
                    <pre className="whitespace-pre-wrap break-words rounded-xl border border-line bg-surface p-4 font-mono text-[12.5px] leading-relaxed text-ink-800">
                      {selected.markdown}
                    </pre>
                  )}
                </div>
              </>
            ) : (
              <div className="flex flex-1 items-center justify-center p-8 text-[12.5px] text-ink-400">
                {t('选择左侧任意快照查看差异或一键恢复', 'Select a snapshot on the left to inspect or restore')}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
