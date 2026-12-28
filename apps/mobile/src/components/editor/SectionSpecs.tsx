/**
 * 标题即区块（Heading-as-Section）上下文与移动端 Bottom Sheet 章节操作面板。
 *
 * - 不依赖鼠标 hover：手机端通过标题左侧折叠三角 + 标题右侧 `•••` / 底部工具栏「章节」按钮唤起 Bottom Sheet；
 * - 所有可点击热区 ≥ 44px，尊重 `safe-area-inset-bottom`。
 */

import { createContext, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';

export interface SectionEditorActions {
  cardId: string;
  onExtractSection: (blockId: string, mode: 'embed' | 'link' | 'remove') => void;
  onCopySectionRef: (blockId: string, title: string) => void;
  onInlineCardEmbed: (embedBlockId: string) => void;
}

export const SectionEditorContext = createContext<SectionEditorActions | null>(null);

export interface SectionActionsSheetProps {
  open: boolean;
  blockId: string;
  level: number;
  title: string;
  bodyCount: number;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onCopyRef: () => void;
  onExtract: (mode: 'embed' | 'link' | 'remove') => void;
  onClose: () => void;
}

export function SectionActionsSheet({
  open,
  blockId,
  level,
  title,
  bodyCount,
  collapsed,
  onToggleCollapse,
  onCopyRef,
  onExtract,
  onClose,
}: SectionActionsSheetProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  if (!open || typeof document === 'undefined') return null;

  const runAndClose = (fn: () => void) => {
    onClose();
    fn();
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[135] flex flex-col justify-end"
      data-section-actions-sheet={blockId}
    >
      <button
        type="button"
        aria-label="关闭章节操作"
        onClick={onClose}
        className="animate-mask-in absolute inset-0 cursor-default bg-ink-950/32 backdrop-blur-[1.5px]"
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-label="章节操作"
        className="animate-sheet-up relative z-10 flex w-full flex-col overflow-hidden rounded-t-2xl border-t border-line bg-surface pb-[max(12px,env(safe-area-inset-bottom))] shadow-sheet sm:mx-auto sm:max-w-[520px]"
      >
        {/* 抓手 */}
        <div className="flex h-5 shrink-0 items-center justify-center">
          <span className="h-1 w-9 rounded-full bg-ink-200" />
        </div>

        {/* 标题信息 */}
        <div className="flex items-center gap-2.5 border-b border-line-soft px-4 pb-3 pt-1">
          <span className="shrink-0 rounded-md bg-accent-50 px-2 py-0.5 font-mono text-[11.5px] font-semibold text-accent-700">
            H{level}
          </span>
          <span className="min-w-0 flex-1 truncate text-[15px] font-semibold text-ink-900">
            {title.trim() || '未命名章节'}
          </span>
          <span className="shrink-0 font-mono text-[11.5px] text-ink-400">
            {bodyCount} 块
          </span>
        </div>

        {/* 操作列表（全部 ≥ 44px 触控热区） */}
        <div className="flex flex-col gap-0.5 p-2">
          <button
            type="button"
            onClick={() => runAndClose(onToggleCollapse)}
            className={cn(
              'press flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3.5 text-left text-[14px] font-medium transition-colors',
              collapsed
                ? 'bg-accent-50/70 text-accent-700 active:bg-accent-100'
                : 'text-ink-800 active:bg-paper-deep',
            )}
          >
            <Icon
              name={collapsed ? 'chevronDown' : 'chevronRight'}
              className="h-4.5 w-4.5 shrink-0 text-accent-600"
            />
            <span className="min-w-0 flex-1">
              {collapsed ? `展开此章节（已折叠 ${bodyCount} 块）` : `折叠此章节（${bodyCount} 块）`}
            </span>
          </button>

          <button
            type="button"
            onClick={() => runAndClose(onCopyRef)}
            className="press flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3.5 text-left text-[14px] font-medium text-ink-800 active:bg-paper-deep"
          >
            <Icon name="link" className="h-4.5 w-4.5 shrink-0 text-ink-500" />
            <span className="min-w-0 flex-1">复制章节局部引用</span>
          </button>

          <div className="mx-3 my-1 h-px bg-line-soft" />

          <button
            type="button"
            onClick={() => runAndClose(() => onExtract('embed'))}
            className="press flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3.5 text-left text-[14px] font-medium text-ink-800 active:bg-paper-deep"
          >
            <Icon name="arrowUpRight" className="h-4.5 w-4.5 shrink-0 text-accent-600" />
            <span className="min-w-0 flex-1">拆为独立卡片（原地留内嵌预览）</span>
          </button>

          <button
            type="button"
            onClick={() => runAndClose(() => onExtract('link'))}
            className="press flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3.5 text-left text-[14px] font-medium text-ink-800 active:bg-paper-deep"
          >
            <Icon name="link" className="h-4.5 w-4.5 shrink-0 text-ink-500" />
            <span className="min-w-0 flex-1">拆为独立卡片（原地留双链）</span>
          </button>

          <button
            type="button"
            onClick={() => runAndClose(() => onExtract('remove'))}
            className="press flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3.5 text-left text-[14px] font-medium text-ink-800 active:bg-paper-deep"
          >
            <Icon name="arrowUpRight" className="h-4.5 w-4.5 shrink-0 text-ink-500" />
            <span className="min-w-0 flex-1">拆出为独立卡片（仅移出）</span>
          </button>
        </div>

        <div className="px-3 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="press flex min-h-[44px] w-full items-center justify-center rounded-xl bg-paper-deep text-[14px] font-medium text-ink-700 active:bg-line"
          >
            取消
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
