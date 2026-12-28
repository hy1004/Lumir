/**
 * XMind 级演说模式（Pitch Presentation Mode，移动端安全区适配）：
 * - 按导图 DFS 逻辑结构自动生成全屏聚光灯演示页；
 * - 支持 → / Space / ← / Esc 键盘翻页、底部触控翻页、顶部进度条、面包屑定位、子主题卡片化呈现、备注与挂载知识卡预览。
 */

import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { buildChildrenIndex } from '@lumir/core/domain/layout';
import { selectViewCards, selectViewNodes } from '@lumir/core/domain/selectors';
import { cardLabel, type ViewNodeItem, type WorkspaceView } from '@lumir/core/domain/types';
import { useI18n } from '@/i18n';

interface PitchSlide {
  node: ViewNodeItem;
  breadcrumb: string[];
  children: ViewNodeItem[];
}

export interface MindMapPitchModalProps {
  activeView: WorkspaceView;
  onClose: () => void;
}

export function MindMapPitchModal({ activeView, onClose }: MindMapPitchModalProps) {
  const { state, actions } = useApp();
  const { t } = useI18n();
  const nodes = useMemo(() => selectViewNodes(state.db, activeView.id), [state.db, activeView.id]);
  const viewCards = useMemo(() => selectViewCards(state.db, activeView.id), [state.db, activeView.id]);
  const childrenIndex = useMemo(() => buildChildrenIndex(nodes), [nodes]);

  const slides: PitchSlide[] = useMemo(() => {
    const out: PitchSlide[] = [];
    const visited = new Set<string>();
    const walk = (node: ViewNodeItem, trail: string[]) => {
      if (visited.has(node.id)) return;
      visited.add(node.id);
      const kids = childrenIndex.get(node.id) ?? [];
      out.push({ node, breadcrumb: trail, children: kids });
      for (const child of kids) walk(child, [...trail, node.title]);
    };
    for (const root of childrenIndex.get(null) ?? []) walk(root, []);
    return out;
  }, [childrenIndex]);

  const [index, setIndex] = useState(0);
  const current = slides[Math.min(index, Math.max(0, slides.length - 1))];

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === ' ') {
        e.preventDefault();
        setIndex((i) => Math.min(slides.length - 1, i + 1));
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault();
        setIndex((i) => Math.max(0, i - 1));
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose, slides.length]);

  if (!current || typeof document === 'undefined') return null;

  const attachedCards = viewCards.filter((vc) => vc.item.parentItemId === current.node.id);
  const pct = slides.length > 1 ? Math.round(((index + 1) / slides.length) * 100) : 100;

  return createPortal(
    <div
      role="dialog"
      aria-label={t('导图演说模式', 'Mind Map Pitch Mode')}
      className="fixed inset-0 z-[220] flex flex-col bg-[#0f172a] pt-safe pb-safe text-slate-100"
    >
      {/* 顶部进度条 */}
      <div className="h-1 w-full shrink-0 bg-white/10">
        <div
          className="h-full bg-sky-400 transition-[width] duration-300"
          style={{ width: `${pct}%` }}
        />
      </div>

      {/* 顶栏 */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-2 px-4 min-[760px]:px-8">
        <div className="flex min-w-0 items-center gap-2 text-[13px] text-slate-400">
          <span className="truncate font-semibold text-sky-400">{activeView.title}</span>
          {current.breadcrumb.map((b, i) => (
            <span key={i} className="hidden truncate min-[640px]:inline">
              <span className="mx-1.5 opacity-40">/</span>
              {b}
            </span>
          ))}
        </div>
        <div className="flex shrink-0 items-center gap-2.5">
          <span className="font-mono text-[12px] tabular-nums text-slate-400">
            {index + 1} / {slides.length}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-[12px] text-slate-200 hover:bg-white/15 min-[760px]:py-1.5"
          >
            {t('退出演说', 'Exit')}
          </button>
        </div>
      </header>

      {/* 主舞台 */}
      <main className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-5 py-6 min-[760px]:px-10 min-[760px]:py-8">
        <div className="w-full max-w-[920px] space-y-6">
          <div className="space-y-3 text-center">
            {current.node.labels && current.node.labels.length > 0 ? (
              <div className="flex flex-wrap justify-center gap-2">
                {current.node.labels.map((lbl) => (
                  <span key={lbl} className="rounded-full bg-sky-500/20 px-3 py-0.5 text-[12px] font-medium text-sky-300">
                    {lbl}
                  </span>
                ))}
              </div>
            ) : null}
            <h1 className="break-words text-[28px] font-bold tracking-tight text-white [overflow-wrap:anywhere] min-[760px]:text-[40px]">
              {current.node.task === 'done' ? '☑ ' : current.node.task === 'todo' ? '☐ ' : ''}
              {current.node.title}
            </h1>
            {current.node.note ? (
              <p className="mx-auto max-w-[680px] break-words text-[15px] leading-relaxed text-slate-300 [overflow-wrap:anywhere] min-[760px]:text-[16px]">
                {current.node.note}
              </p>
            ) : null}
          </div>

          {current.children.length > 0 ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {current.children.map((child, idx) => (
                <button
                  key={child.id}
                  type="button"
                  onClick={() => {
                    const targetSlide = slides.findIndex((s) => s.node.id === child.id);
                    if (targetSlide >= 0) setIndex(targetSlide);
                  }}
                  className="min-w-0 overflow-hidden rounded-2xl border border-white/10 bg-white/[0.05] p-4 text-left transition hover:border-sky-400/50 hover:bg-white/[0.09]"
                >
                  <span className="font-mono text-[11px] text-sky-400">0{idx + 1}</span>
                  <p className="mt-1 break-words text-[15px] font-semibold text-white [overflow-wrap:anywhere] min-[760px]:text-[16px]">{child.title}</p>
                  {child.note ? (
                    <p className="mt-1 line-clamp-2 break-words text-[12.5px] text-slate-400 [overflow-wrap:anywhere]">{child.note}</p>
                  ) : null}
                </button>
              ))}
            </div>
          ) : null}

          {attachedCards.length > 0 ? (
            <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-4">
              <p className="mb-2 text-[11.5px] font-semibold uppercase tracking-wider text-slate-400">
                {t('挂载知识卡片', 'Attached Cards')} ({attachedCards.length})
              </p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {attachedCards.map(({ card }) => (
                  <button
                    key={card.id}
                    type="button"
                    onClick={() => {
                      onClose();
                      actions.openEditor(card.id, 'full');
                    }}
                    className="rounded-xl border border-white/10 bg-white/[0.05] px-3 py-2.5 text-left hover:border-sky-400/50"
                  >
                    <p className="truncate text-[13.5px] font-medium text-white">{cardLabel(card)}</p>
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </main>

      {/* 底部翻页控制 */}
      <footer className="flex h-16 shrink-0 items-center justify-center gap-4 px-4">
        <button
          type="button"
          disabled={index === 0}
          onClick={() => setIndex((i) => Math.max(0, i - 1))}
          className="inline-flex h-11 items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-5 text-[13.5px] text-slate-200 hover:bg-white/15 disabled:opacity-30"
        >
          <Icon name="chevronLeft" className="h-4 w-4" />
          <span>{t('上一页', 'Prev')}</span>
        </button>
        <button
          type="button"
          disabled={index >= slides.length - 1}
          onClick={() => setIndex((i) => Math.min(slides.length - 1, i + 1))}
          className="inline-flex h-11 items-center gap-1.5 rounded-xl bg-sky-500 px-6 text-[13.5px] font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-30"
        >
          <span>{t('下一页', 'Next')}</span>
          <Icon name="chevronRight" className="h-4 w-4" />
        </button>
      </footer>
    </div>,
    document.body,
  );
}
