/**
 * 单卡本地版本快照历史 & 行级 Diff 对比恢复弹窗（移动端自适应）。
 *
 * - 窄屏（<760px）：全屏 / 底部三段 Tab（「快照列表」「差异对比」「快照全文」），触控热区 ≥ 44px；
 * - 宽屏（≥760px）：居中双栏对话框，左栏快照列表 + 右栏 Diff / 全文预览。
 * - Escape 捕获阶段拦截并 stopPropagation，避免误关闭底层编辑器。
 */

import { useEffect, useMemo, useState } from 'react';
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
  const [mobilePane, setMobilePane] = useState<'list' | 'diff' | 'preview'>(() =>
    snapshots.length > 0 ? 'list' : 'list',
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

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

  const snapshotList =
    snapshots.length === 0 ? (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-5 py-12 text-center">
        <Icon name="clock" className="h-7 w-7 text-ink-300" />
        <p className="text-[13px] font-medium text-ink-600">{t('暂无历史快照', 'No snapshots yet')}</p>
        <p className="text-[12px] leading-relaxed text-ink-400">
          {t(
            '编辑保存或 AI 改写前会自动留存，也可点击右上角「存快照」。',
            'Snapshots are saved automatically on edits and before AI rewrites.',
          )}
        </p>
      </div>
    ) : (
      <div className="space-y-1.5">
        {snapshots.map((snap) => {
          const active = selected?.id === snap.id;
          const meta = REASON_LABELS[snap.reason];
          return (
            <div
              key={snap.id}
              onClick={() => {
                setSelectedId(snap.id);
                setMobilePane(tab);
              }}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setSelectedId(snap.id);
                  setMobilePane(tab);
                }
              }}
              className={cn(
                'press cursor-pointer rounded-xl border px-3 py-2.5 transition-colors',
                active
                  ? 'border-accent-400 bg-surface shadow-xs'
                  : 'border-line-soft/60 bg-surface/65 hover:border-line',
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className={cn('rounded border px-1.5 py-0.5 text-[10.5px] font-medium', meta.tone)}>
                  {lang === 'en' ? meta.en : meta.zh}
                </span>
                <div className="flex items-center gap-1.5">
                  <span className="font-mono text-[11px] text-ink-400">{relativeTime(snap.savedAt)}</span>
                  <button
                    type="button"
                    aria-label={t('删除此快照', 'Delete snapshot')}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDelete(snap.id);
                    }}
                    className="press grid h-7 w-7 place-items-center rounded-lg text-ink-400 active:bg-rose-50 active:text-rose-600 hover:bg-rose-50 hover:text-rose-600"
                  >
                    <Icon name="trash" className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
              <p className="mt-1 truncate text-[12.5px] font-medium text-ink-800">
                {formatExact(snap.savedAt)}
              </p>
              <p className="mt-0.5 font-mono text-[11px] text-ink-400">
                {t(`${snap.charCount.toLocaleString()} 字`, `${snap.charCount.toLocaleString()} chars`)}
              </p>
            </div>
          );
        })}
      </div>
    );

  const detailContent = selected ? (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line-soft px-3.5 py-2">
        <div className="hidden items-center gap-1 rounded-lg bg-paper-deep p-0.5 min-[760px]:flex">
          <button
            type="button"
            onClick={() => setTab('diff')}
            className={cn(
              'rounded-md px-2.5 py-1 text-[11.5px] font-medium transition-colors',
              tab === 'diff' ? 'bg-surface text-ink-950 shadow-hairline' : 'text-ink-500 hover:text-ink-900',
            )}
          >
            {t('差异对比', 'Diff')}
          </button>
          <button
            type="button"
            onClick={() => setTab('preview')}
            className={cn(
              'rounded-md px-2.5 py-1 text-[11.5px] font-medium transition-colors',
              tab === 'preview' ? 'bg-surface text-ink-950 shadow-hairline' : 'text-ink-500 hover:text-ink-900',
            )}
          >
            {t('快照全文', 'Snapshot')}
          </button>
        </div>

        <span className="font-mono text-[11.5px] tabular-nums">
          <span className="text-jade-700">+{diffStats.added}</span>
          <span className="mx-1 text-ink-300">/</span>
          <span className="text-rose-600">-{diffStats.removed}</span>
        </span>

        <button
          type="button"
          onClick={() => {
            onRestore(selected);
            onClose();
          }}
          className="press ml-auto inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-ink-950 px-3.5 text-[12.5px] font-medium text-white active:bg-ink-800"
        >
          <Icon name="restore" className="h-3.5 w-3.5" />
          <span>{t('恢复此版本', 'Restore')}</span>
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto bg-paper/35 p-3.5">
        {tab === 'diff' ? (
          diffStats.added === 0 && diffStats.removed === 0 ? (
            <p className="py-12 text-center text-[13px] text-ink-400">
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
                  <span className="mr-2 w-3 shrink-0 select-none opacity-60">
                    {line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}
                  </span>
                  <span className="min-w-0 flex-1">{line.text || ' '}</span>
                </div>
              ))}
            </div>
          )
        ) : (
          <pre className="whitespace-pre-wrap break-words rounded-xl border border-line bg-surface p-3.5 font-mono text-[12.5px] leading-relaxed text-ink-800">
            {selected.markdown}
          </pre>
        )}
      </div>
    </div>
  ) : (
    <div className="flex flex-1 items-center justify-center p-8 text-[13px] text-ink-400">
      {t('选择任意快照查看差异或一键恢复', 'Select a snapshot to inspect or restore')}
    </div>
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('版本历史', 'Version History')}
      data-card-history-modal="true"
      className="fixed inset-0 z-[85] flex items-end justify-center bg-black/35 backdrop-blur-[2px] min-[760px]:items-center min-[760px]:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex h-[90dvh] w-full flex-col overflow-hidden rounded-t-[24px] border-t border-line bg-surface pb-safe shadow-popover min-[760px]:h-[min(82vh,640px)] min-[760px]:w-[min(92vw,920px)] min-[760px]:rounded-2xl min-[760px]:border min-[760px]:pb-0">
        {/* 移动端抓手 */}
        <div className="flex h-4 shrink-0 items-center justify-center min-[760px]:hidden">
          <span className="h-1 w-9 rounded-full bg-ink-200" />
        </div>

        {/* 顶栏 */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line-soft px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <Icon name="clock" className="h-4 w-4 shrink-0 text-accent-600" />
            <h2 className="truncate text-[14.5px] font-semibold text-ink-950">
              {t('版本历史', 'Version History')}
            </h2>
            <span className="hidden truncate text-[12px] text-ink-400 min-[760px]:inline">
              · {currentTitle || t('未命名卡片', 'Untitled')}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={handleSaveNow}
              className="press inline-flex min-h-[36px] items-center gap-1 rounded-xl border border-line bg-paper px-3 text-[12px] font-medium text-ink-800 active:bg-paper-deep"
            >
              <Icon name="plus" className="h-3.5 w-3.5" />
              <span>{t('存快照', 'Snapshot')}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label={t('关闭', 'Close')}
              className="press grid h-9 w-9 place-items-center rounded-xl text-ink-500 active:bg-black/[0.06] hover:text-ink-900"
            >
              <Icon name="close" className="h-4.5 w-4.5" />
            </button>
          </div>
        </div>

        {/* 窄屏三段 Tab */}
        <div className="shrink-0 border-b border-line-soft px-3.5 py-2 min-[760px]:hidden">
          <div className="grid grid-cols-3 gap-1 rounded-xl bg-paper-deep/90 p-1">
            {(
              [
                { id: 'list', label: t(`快照 (${snapshots.length})`, `History (${snapshots.length})`) },
                { id: 'diff', label: t('差异对比', 'Diff') },
                { id: 'preview', label: t('快照全文', 'Snapshot') },
              ] as const
            ).map((item) => {
              const active = mobilePane === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setMobilePane(item.id);
                    if (item.id === 'diff' || item.id === 'preview') setTab(item.id);
                  }}
                  className={cn(
                    'press flex min-h-[36px] items-center justify-center rounded-lg text-[12px] font-medium transition-colors',
                    active ? 'bg-surface text-ink-950 shadow-hairline' : 'text-ink-500',
                  )}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* 窄屏单栏切换 / 宽屏双栏 */}
        <div className="flex min-h-0 flex-1 flex-col min-[760px]:flex-row">
          <div
            className={cn(
              'min-h-0 overflow-y-auto bg-paper/50 p-2.5 min-[760px]:block min-[760px]:w-[268px] min-[760px]:shrink-0 min-[760px]:border-r min-[760px]:border-line-soft',
              mobilePane === 'list' ? 'flex-1' : 'hidden',
            )}
          >
            {snapshotList}
          </div>

          <div
            className={cn(
              'min-h-0 min-w-0 flex-1 flex-col min-[760px]:flex',
              mobilePane === 'list' ? 'hidden' : 'flex',
            )}
          >
            {detailContent}
          </div>
        </div>
      </div>
    </div>
  );
}
