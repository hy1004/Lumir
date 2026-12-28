/**
 * BlockNote 数学公式扩展节点（移动端触控优先版）：
 * - `MathBlock`（`math` 块级公式 `$$ ... $$`）：默认展示本地 KaTeX 排版（可横向滚动），轻触弹出贴合软键盘上方的底部公式编辑抽屉；
 * - `InlineMathInline`（`inlineMath` 行内公式 `$ ... $`）：行内无缝排版，轻触弹出同一个底部公式编辑抽屉；
 * - 底部公式编辑抽屉提供：上方实时 KaTeX 预览 + 中间等宽 LaTeX 输入框 + 可横滑常用符号快捷栏 + 显式「复制源码 / 删除 / 完成」大热区按钮。
 */

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { createReactBlockSpec, createReactInlineContentSpec, useBlockNoteEditor } from '@blocknote/react';
import { Icon } from '@/components/Icon';
import { MathFormula } from '@/components/MathFormula';
import { cn } from '@/components/ui';
import { writeClipboard } from '@lumir/core/lib/clipboard';
import { renderKatexHtml } from '@lumir/core/lib/math';

interface QuickSymbol {
  label: string;
  insert: string;
  /** 插入后光标相对起始位置的偏移（不传则放到 insert 末尾） */
  cursorOffset?: number;
  /** 若用户有选区且存在此占位，包裹选区 */
  wrapStart?: string;
  wrapEnd?: string;
}

const MATH_QUICK_SYMBOLS: readonly QuickSymbol[] = [
  { label: 'a/b', insert: '\\frac{}{}', cursorOffset: 6, wrapStart: '\\frac{', wrapEnd: '}{}' },
  { label: '√', insert: '\\sqrt{}', cursorOffset: 6, wrapStart: '\\sqrt{', wrapEnd: '}' },
  { label: 'xⁿ', insert: '^{}', cursorOffset: 2, wrapStart: '^{', wrapEnd: '}' },
  { label: 'xₙ', insert: '_{}', cursorOffset: 2, wrapStart: '_{', wrapEnd: '}' },
  { label: '∑', insert: '\\sum_{i=1}^{n} ' },
  { label: '∫', insert: '\\int_{a}^{b} ' },
  { label: 'α', insert: '\\alpha ' },
  { label: 'β', insert: '\\beta ' },
  { label: '≤', insert: '\\le ' },
  { label: '≥', insert: '\\ge ' },
  { label: '→', insert: '\\to ' },
  { label: '()', insert: '\\left( \\right)', cursorOffset: 7, wrapStart: '\\left( ', wrapEnd: ' \\right)' },
];

function keepEditorSelection(event: MouseEvent<HTMLButtonElement>): void {
  event.preventDefault();
}

function useVisualViewportBottomInset(active: boolean): number {
  const [bottomInset, setBottomInset] = useState(0);

  useEffect(() => {
    if (!active || typeof window === 'undefined' || !window.visualViewport) {
      setBottomInset(0);
      return;
    }
    const vv = window.visualViewport;
    const update = () => {
      const inset = Math.max(0, Math.round(window.innerHeight - (vv.height + vv.offsetTop)));
      setBottomInset(inset);
    };
    update();
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    return () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
    };
  }, [active]);

  return bottomInset;
}

interface FormulaEditorDrawerProps {
  open: boolean;
  display: boolean;
  initialLatex: string;
  onLiveChange?: (latex: string) => void;
  onCommit: (latex: string) => void;
  onDelete: () => void;
  onClose: () => void;
}

function FormulaEditorDrawer({
  open,
  display,
  initialLatex,
  onLiveChange,
  onCommit,
  onDelete,
  onClose,
}: FormulaEditorDrawerProps) {
  const [draft, setDraft] = useState(initialLatex);
  const [copied, setCopied] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const keyboardInset = useVisualViewportBottomInset(open);

  useEffect(() => {
    if (!open) return;
    setDraft(initialLatex);
    setCopied(false);
    const timer = window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      const len = el.value.length;
      el.setSelectionRange(len, len);
    });
    return () => window.cancelAnimationFrame(timer);
  }, [open, initialLatex]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const preview = useMemo(() => renderKatexHtml(draft, display), [draft, display]);

  if (!open || typeof document === 'undefined') return null;

  const commitAndClose = () => {
    const trimmed = draft.trim();
    if (trimmed) {
      onCommit(trimmed);
    }
    onClose();
  };

  const handleCopy = () => {
    const text = draft.trim();
    if (!text) return;
    void writeClipboard(text)
      .then(() => {
        setCopied(true);
        if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = window.setTimeout(() => {
          setCopied(false);
          copyTimerRef.current = null;
        }, 1400);
      })
      .catch(() => {});
  };

  const insertSymbol = (sym: QuickSymbol) => {
    const el = textareaRef.current;
    const start = el?.selectionStart ?? draft.length;
    const end = el?.selectionEnd ?? draft.length;
    const selected = draft.slice(start, end);

    let next: string;
    let nextCursor: number;
    if (selected && sym.wrapStart !== undefined && sym.wrapEnd !== undefined) {
      next = `${draft.slice(0, start)}${sym.wrapStart}${selected}${sym.wrapEnd}${draft.slice(end)}`;
      nextCursor = start + sym.wrapStart.length + selected.length + sym.wrapEnd.length;
    } else {
      next = `${draft.slice(0, start)}${sym.insert}${draft.slice(end)}`;
      nextCursor = start + (sym.cursorOffset ?? sym.insert.length);
    }

    setDraft(next);
    onLiveChange?.(next);
    window.requestAnimationFrame(() => {
      const target = textareaRef.current;
      if (!target) return;
      target.focus();
      target.setSelectionRange(nextCursor, nextCursor);
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      commitAndClose();
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      commitAndClose();
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[140] flex flex-col justify-end"
      onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      onPaste={(e) => e.stopPropagation()}
      onCopy={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        aria-label="保存并关闭公式编辑"
        onClick={commitAndClose}
        className="animate-mask-in absolute inset-0 cursor-default bg-ink-950/32 backdrop-blur-[1.5px]"
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-label={display ? '编辑块级数学公式' : '编辑行内数学公式'}
        data-formula-drawer="true"
        style={{ bottom: keyboardInset }}
        className="animate-sheet-up relative z-10 flex max-h-[82dvh] w-full flex-col overflow-hidden rounded-t-2xl border-t border-line bg-surface shadow-sheet sm:mx-auto sm:max-w-[600px] sm:rounded-t-2xl"
      >
        {/* 顶栏：类型标题 + 复制 / 删除 / 完成（全部 ≥ 40px 触控热区） */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line-soft px-3 py-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-accent-50 text-accent-600">
              <Icon name="formula" className="h-4 w-4" />
            </span>
            <span className="truncate text-[14px] font-semibold text-ink-900">
              {display ? '块级数学公式' : '行内数学公式'}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onMouseDown={keepEditorSelection}
              onClick={handleCopy}
              disabled={!draft.trim()}
              aria-label="复制 LaTeX 源码"
              className="press inline-flex h-10 items-center gap-1 rounded-xl px-2.5 text-[12.5px] font-medium text-ink-600 hover:bg-black/[0.05] disabled:opacity-40"
            >
              <Icon name={copied ? 'check' : 'copy'} className="h-4 w-4" />
              <span className="hidden min-[380px]:inline">{copied ? '已复制' : '复制'}</span>
            </button>
            <button
              type="button"
              onMouseDown={keepEditorSelection}
              onClick={() => {
                onDelete();
                onClose();
              }}
              aria-label="删除公式"
              className="press grid h-10 w-10 place-items-center rounded-xl text-rose-600 hover:bg-rose-50"
            >
              <Icon name="trash" className="h-4 w-4" />
            </button>
            <button
              type="button"
              onMouseDown={keepEditorSelection}
              onClick={commitAndClose}
              className="press inline-flex h-10 items-center justify-center rounded-xl bg-ink-900 px-3.5 text-[13px] font-semibold text-white hover:bg-ink-800"
            >
              完成
            </button>
          </div>
        </div>

        {/* 主体：上方实时预览 + 中间等宽 LaTeX 输入 + 可横滑符号快捷栏 */}
        <div className={cn('flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-3.5 pt-3', keyboardInset > 0 ? 'pb-3' : 'pb-[max(12px,env(safe-area-inset-bottom))]')}>
          {/* 实时渲染预览 */}
          <div className="min-h-[56px] overflow-x-auto rounded-xl border border-line-soft bg-paper/70 px-3 py-2.5">
            {draft.trim() ? (
              <>
                <MathFormula latex={draft} display={display} className="my-0 py-0 text-center" />
                {preview.error ? (
                  <p className="mt-1.5 text-[11.5px] leading-snug text-rose-600">
                    语法提示：{preview.error}
                  </p>
                ) : null}
              </>
            ) : (
              <p className="py-1.5 text-center text-[12.5px] text-ink-400">
                实时 KaTeX 渲染预览将显示在这里
              </p>
            )}
          </div>

          {/* 等宽源码输入框 */}
          <textarea
            ref={textareaRef}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              onLiveChange?.(e.target.value);
            }}
            onKeyDown={handleKeyDown}
            rows={display ? 3 : 2}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            placeholder={display ? '例如：\\sum_{i=1}^{n} x_i = \\frac{n(n+1)}{2}' : '例如：E = mc^2'}
            aria-label="LaTeX 公式源码"
            className="w-full shrink-0 resize-none rounded-xl border border-line bg-paper px-3 py-2.5 font-mono text-[14px] leading-relaxed text-ink-900 placeholder:text-ink-300 focus:border-accent-400 focus:bg-surface focus:outline-none"
          />

          {/* 可横向滑动常用符号快捷栏 */}
          <div
            role="toolbar"
            aria-label="常用 LaTeX 符号"
            className="no-scrollbar flex shrink-0 items-center gap-1.5 overflow-x-auto py-0.5"
          >
            {MATH_QUICK_SYMBOLS.map((sym) => (
              <button
                key={sym.label}
                type="button"
                onMouseDown={keepEditorSelection}
                onClick={() => insertSymbol(sym)}
                className="press inline-flex min-h-[38px] min-w-[40px] shrink-0 items-center justify-center rounded-xl border border-line bg-paper px-2.5 font-mono text-[13.5px] font-medium text-ink-800 active:scale-95 active:bg-accent-50 active:text-accent-700"
              >
                {sym.label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

// ---------------------------------------------------------------------------
// 块级数学公式（$$ ... $$）
// ---------------------------------------------------------------------------

function MathBlockSurface({
  latex,
  onChange,
  onDelete,
}: {
  latex: string;
  onChange: (nextLatex: string) => void;
  onDelete: () => void;
}) {
  const [open, setOpen] = useState(() => !latex.trim());

  return (
    <div contentEditable={false} data-math-block="true" className="my-2 w-full min-w-0 max-w-full">
      <button
        type="button"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen(true);
        }}
        aria-label={latex.trim() ? '点击编辑块级公式' : '点击输入块级公式'}
        className={cn(
          'press block w-full min-w-0 max-w-full overflow-x-auto rounded-xl border px-3 py-2.5 text-center transition-colors',
          open
            ? 'border-accent-300 bg-accent-50/40'
            : 'border-line-soft bg-paper/55 active:border-accent-300 active:bg-accent-50/35',
        )}
      >
        {latex.trim() ? (
          <MathFormula latex={latex} display className="my-0 py-0" />
        ) : (
          <span className="inline-flex min-h-[32px] items-center gap-1.5 text-[13px] text-ink-400">
            <Icon name="formula" className="h-4 w-4 text-accent-500" />
            点击输入 LaTeX 块级公式
          </span>
        )}
      </button>

      <FormulaEditorDrawer
        open={open}
        display
        initialLatex={latex}
        onLiveChange={(next) => {
          onChange(next);
        }}
        onCommit={(next) => {
          if (next !== latex) onChange(next);
        }}
        onDelete={onDelete}
        onClose={() => setOpen(false)}
      />
    </div>
  );
}

export const MathBlock = createReactBlockSpec(
  {
    type: 'math',
    propSchema: {
      latex: { default: '' },
    },
    content: 'none',
  },
  {
    render: ({ block, editor }) => (
      <MathBlockSurface
        latex={block.props.latex}
        onChange={(nextLatex) => {
          try {
            if (editor.getBlock(block.id)) {
              editor.updateBlock(block.id, {
                props: { latex: nextLatex },
              });
            }
          } catch {
            // 块已被移除时忽略迟到的编辑更新
          }
        }}
        onDelete={() => {
          window.setTimeout(() => {
            try {
              if (editor.getBlock(block.id)) {
                editor.removeBlocks([block.id]);
              }
            } catch {
              // 块已不存在时静默忽略
            }
          }, 0);
        }}
      />
    ),
    toExternalHTML: ({ block }) => (
      <div data-math-block="true">{block.props.latex ? `$$\n${block.props.latex}\n$$` : ''}</div>
    ),
  },
);

// ---------------------------------------------------------------------------
// 行内数学公式（$ ... $）
// ---------------------------------------------------------------------------

function InlineMathSurface({
  latex,
  onSave,
}: {
  latex: string;
  onSave: (nextLatex: string) => void;
}) {
  const editor = useBlockNoteEditor();
  const [open, setOpen] = useState(() => !latex.trim());
  const anchorRef = useRef<HTMLButtonElement | null>(null);

  const handleDelete = () => {
    const el = anchorRef.current;
    const tiptap = (editor as unknown as {
      _tiptapEditor?: {
        view?: {
          posAtDOM: (node: Node, offset: number) => number;
          state: {
            doc: {
              nodeSize: number;
              nodeAt: (pos: number) => { type?: { name?: string }; nodeSize: number } | null;
            };
            tr: { delete: (from: number, to: number) => unknown };
          };
          dispatch: (tr: unknown) => void;
        };
      };
    })._tiptapEditor;
    const view = tiptap?.view;
    if (el && view) {
      try {
        const rawPos = view.posAtDOM(el, 0);
        for (const candidate of [rawPos, rawPos - 1, rawPos + 1]) {
          if (candidate < 0 || candidate >= view.state.doc.nodeSize) continue;
          const node = view.state.doc.nodeAt(candidate);
          if (node && node.type?.name === 'inlineMath') {
            view.dispatch(view.state.tr.delete(candidate, candidate + node.nodeSize));
            return;
          }
        }
      } catch {
        // 降级清空文本
      }
    }
    onSave('');
  };

  return (
    <span contentEditable={false} data-inline-math="true" className="mx-[1px] inline-flex align-baseline">
      <button
        ref={anchorRef}
        type="button"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen(true);
        }}
        aria-label={latex.trim() ? `编辑行内公式 ${latex}` : '输入行内公式'}
        className={cn(
          'inline-flex max-w-full cursor-pointer items-baseline overflow-x-auto rounded-md px-1 py-[1px] align-baseline transition-colors',
          open
            ? 'bg-accent-500/20 ring-1 ring-accent-400'
            : 'active:bg-accent-500/18',
        )}
      >
        {latex.trim() ? (
          <MathFormula latex={latex} />
        ) : (
          <span className="font-mono text-[12px] text-accent-600">$公式$</span>
        )}
      </button>

      <FormulaEditorDrawer
        open={open}
        display={false}
        initialLatex={latex}
        onCommit={(next) => {
          if (next !== latex) onSave(next);
        }}
        onDelete={handleDelete}
        onClose={() => setOpen(false)}
      />
    </span>
  );
}

export const InlineMathInline = createReactInlineContentSpec(
  {
    type: 'inlineMath',
    propSchema: {
      latex: { default: '' },
    },
    content: 'none',
  },
  {
    render: ({ inlineContent, updateInlineContent }) => (
      <InlineMathSurface
        latex={String(inlineContent.props.latex || '')}
        onSave={(nextLatex) => {
          updateInlineContent({
            type: 'inlineMath',
            props: { latex: nextLatex },
          });
        }}
      />
    ),
    toExternalHTML: ({ inlineContent }) => (
      <span data-inline-math="true">{inlineContent.props.latex ? `$${inlineContent.props.latex}$` : ''}</span>
    ),
  },
);
