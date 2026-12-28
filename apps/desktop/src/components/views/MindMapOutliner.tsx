/**
 * XMind 级实时双向大纲模式（Live Bidirectional Outliner）：
 * - 与思维导图 1:1 实时共享 CrystalDb 的 `ViewNodeItem` 节点树；
 * - 支持全键盘流：Enter 同级主题 · Tab 缩进/新建子主题 · Shift+Tab 升级 · Alt+↑/↓ 排序 · Backspace 空删 · 粘贴多行缩进大纲；
 * - 完整展示并直编任务勾选框、父节点子任务完成进度条、备注、标签胶囊与挂载卡片。
 */

import { useMemo, useState, type ReactNode } from 'react';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';
import { buildChildrenIndex, computeTaskRollup } from '@lumir/core/domain/layout';
import { selectViewCards, selectViewNodes } from '@lumir/core/domain/selectors';
import type { ViewNodeItem, WorkspaceView } from '@lumir/core/domain/types';
import { useI18n } from '@/i18n';

export interface MindMapOutlinerProps {
  activeView: WorkspaceView;
  onSwitchToCanvas: () => void;
  viewActionsSlot?: ReactNode;
}

export function MindMapOutliner({ activeView, onSwitchToCanvas, viewActionsSlot }: MindMapOutlinerProps) {
  const { state, actions } = useApp();
  const { t } = useI18n();
  const nodes = useMemo(() => selectViewNodes(state.db, activeView.id), [state.db, activeView.id]);
  const cards = useMemo(() => selectViewCards(state.db, activeView.id), [state.db, activeView.id]);
  const childrenIndex = useMemo(() => buildChildrenIndex(nodes), [nodes]);
  const taskRollup = useMemo(() => computeTaskRollup(nodes), [nodes]);

  const cardCountByNode = useMemo(() => {
    const map = new Map<string, number>();
    for (const entry of cards) {
      if (entry.item.parentItemId) {
        map.set(entry.item.parentItemId, (map.get(entry.item.parentItemId) ?? 0) + 1);
      }
    }
    return map;
  }, [cards]);

  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');

  const roots = childrenIndex.get(null) ?? [];

  const renderBranch = (node: ViewNodeItem, depth: number) => {
    const kids = childrenIndex.get(node.id) ?? [];
    const hasKids = kids.length > 0;
    const isCollapsed = Boolean(node.isCollapsed);
    const rollup = taskRollup.get(node.id);
    const mountedCount = cardCountByNode.get(node.id) ?? 0;

    return (
      <div key={node.id} className="select-none">
        <div
          style={{ paddingLeft: `${depth * 22}px` }}
          onClick={() => actions.selectViewNode(node.id)}
          className="group flex items-start gap-1.5 rounded-lg px-2 py-1 transition-colors hover:bg-paper-deep/65"
        >
          {/* 折叠/展开按钮 */}
          <button
            type="button"
            disabled={!hasKids}
            onClick={() => actions.toggleViewNodeCollapse(node.id)}
            className={cn(
              'mt-1 grid h-4 w-4 shrink-0 place-items-center rounded text-ink-400',
              hasKids ? 'hover:bg-black/[0.06] hover:text-ink-900' : 'opacity-25',
            )}
          >
            {hasKids ? (
              <Icon name={isCollapsed ? 'chevronRight' : 'chevronDown'} className="h-3 w-3" />
            ) : (
              <span className="h-1.5 w-1.5 rounded-full bg-current" />
            )}
          </button>

          {/* 任务勾选框（若节点启用了任务态） */}
          {node.task ? (
            <button
              type="button"
              onClick={() =>
                actions.updateViewNodeExtras(node.id, { task: node.task === 'done' ? 'todo' : 'done' })
              }
              className={cn(
                'mt-1 grid h-4 w-4 shrink-0 place-items-center rounded border text-[10px] transition',
                node.task === 'done'
                  ? 'border-jade-600 bg-jade-600 text-white'
                  : 'border-line-strong bg-surface hover:border-accent-500',
              )}
              title={node.task === 'done' ? '标记未完成' : '标记已完成'}
            >
              {node.task === 'done' ? '✓' : ''}
            </button>
          ) : null}

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <input
                type="text"
                defaultValue={node.title}
                key={`${node.id}:${node.title}`}
                onFocus={() => actions.selectViewNode(node.id)}
                onBlur={(e) => {
                  const next = e.target.value.trim();
                  if (next && next !== node.title) actions.renameViewNode(node.id, next, { silent: true });
                }}
                onPaste={(e) => {
                  const pasted = e.clipboardData.getData('text/plain');
                  if (pasted && pasted.includes('\n')) {
                    e.preventDefault();
                    actions.importMindmapOutline(activeView.id, node.id, pasted);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    if (node.parentItemId === null) {
                      actions.addViewNode(node.id, { title: '新主题' });
                    } else {
                      actions.addSiblingViewNode(node.id, { title: '新主题' });
                    }
                  } else if (e.key === 'Tab' && !e.shiftKey) {
                    e.preventDefault();
                    actions.addViewNode(node.id, { title: '子主题' });
                  } else if (e.key === 'Tab' && e.shiftKey) {
                    e.preventDefault();
                    actions.outdentViewNode(node.id);
                  } else if (e.altKey && e.key === 'ArrowUp') {
                    e.preventDefault();
                    actions.reorderViewNode(node.id, 'up');
                  } else if (e.altKey && e.key === 'ArrowDown') {
                    e.preventDefault();
                    actions.reorderViewNode(node.id, 'down');
                  }
                }}
                className={cn(
                  'min-w-0 flex-1 bg-transparent py-0.5 text-ink-900 focus:outline-none',
                  depth === 0 ? 'text-[17px] font-bold' : depth === 1 ? 'text-[14.5px] font-semibold' : 'text-[13.5px]',
                  node.task === 'done' && 'text-ink-400 line-through',
                )}
              />

              {/* 子任务自动聚合进度徽标 */}
              {rollup && rollup.total > 0 && hasKids ? (
                <span className="shrink-0 rounded-full bg-jade-50 px-1.5 py-0.5 font-mono text-[10px] font-medium text-jade-700">
                  {rollup.done}/{rollup.total}
                </span>
              ) : null}

              {/* 标签胶囊 */}
              {(node.labels ?? []).map((lbl) => (
                <span
                  key={lbl}
                  className="shrink-0 rounded bg-accent-50 px-1.5 py-0.5 text-[10.5px] text-accent-700"
                >
                  {lbl}
                </span>
              ))}

              {/* 挂载卡片数 */}
              {mountedCount > 0 ? (
                <button
                  type="button"
                  title={t('在右侧伴随栏查看关联笔记', 'Open linked note in side pane')}
                  onClick={(e) => {
                    e.stopPropagation();
                    actions.selectViewNode(node.id);
                    const first = cards.find((entry) => entry.item.parentItemId === node.id);
                    if (first) actions.openEditor(first.card.id, 'peek');
                  }}
                  className="press shrink-0 rounded bg-paper-deep px-1.5 py-0.5 font-mono text-[10.5px] text-ink-500 transition-colors hover:bg-accent-50 hover:text-accent-700"
                >
                  ▤ {mountedCount}
                </button>
              ) : null}

              {/* 悬停快捷操作 */}
              <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                <button
                  type="button"
                  title={t('切换任务勾选框', 'Toggle Task Checkbox')}
                  onClick={() =>
                    actions.updateViewNodeExtras(node.id, { task: node.task ? null : 'todo' })
                  }
                  className="rounded px-1.5 py-0.5 text-[11px] text-ink-500 hover:bg-surface hover:text-jade-700"
                >
                  ☑
                </button>
                <button
                  type="button"
                  title={t('编辑备注', 'Edit Note')}
                  onClick={() => {
                    setEditingNoteId(editingNoteId === node.id ? null : node.id);
                    setNoteDraft(node.note ?? '');
                  }}
                  className="rounded px-1.5 py-0.5 text-[11px] text-ink-500 hover:bg-surface hover:text-accent-700"
                >
                  📝
                </button>
                <button
                  type="button"
                  title={t('添加子主题 (Tab)', 'Add Child (Tab)')}
                  onClick={() => actions.addViewNode(node.id, { title: '子主题' })}
                  className="rounded px-1.5 py-0.5 text-[11px] text-ink-500 hover:bg-surface hover:text-ink-900"
                >
                  +
                </button>
                {node.parentItemId !== null || node.isFloating ? (
                  <button
                    type="button"
                    title={t('删除分支子树', 'Delete Subtree')}
                    onClick={() => actions.deleteViewNode(node.id, 'subtree')}
                    className="rounded px-1.5 py-0.5 text-[11px] text-ink-400 hover:bg-rose-50 hover:text-rose-600"
                  >
                    ×
                  </button>
                ) : null}
              </div>
            </div>

            {/* 备注展示 / 编辑 */}
            {editingNoteId === node.id ? (
              <div className="mt-1 flex items-center gap-1.5">
                <input
                  autoFocus
                  value={noteDraft}
                  onChange={(e) => setNoteDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      actions.updateViewNodeExtras(node.id, { note: noteDraft.trim() || null });
                      setEditingNoteId(null);
                    } else if (e.key === 'Escape') {
                      setEditingNoteId(null);
                    }
                  }}
                  placeholder={t('输入主题备注，回车保存…', 'Type topic note and press Enter…')}
                  className="h-6 flex-1 rounded border border-accent-400 bg-surface px-2 text-[11.5px] text-ink-700 outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    actions.updateViewNodeExtras(node.id, { note: noteDraft.trim() || null });
                    setEditingNoteId(null);
                  }}
                  className="h-6 rounded bg-accent-600 px-2 text-[11px] text-white"
                >
                  {t('保存', 'Save')}
                </button>
              </div>
            ) : node.note ? (
              <p className="mt-0.5 text-[11.5px] leading-relaxed text-ink-400">{node.note}</p>
            ) : null}
          </div>
        </div>

        {hasKids && !isCollapsed ? (
          <div className="mt-0.5">{kids.map((child) => renderBranch(child, depth + 1))}</div>
        ) : null}
      </div>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-paper">
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-line-soft bg-surface/85 px-4">
        <div className="flex items-center gap-2 text-[12px] text-ink-500">
          <span className="font-semibold text-ink-900">{t('实时双向大纲模式', 'Live Outliner')}</span>
          <span className="text-ink-300">·</span>
          <span className="text-[11px]">
            {t('Enter 同级 · Tab 子级 · Shift+Tab 升级 · 支持粘贴多行缩进大纲', 'Enter sibling · Tab child · Shift+Tab outdent · Paste outlines')}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {viewActionsSlot ? (
            <div className="inline-flex h-7 items-center rounded-lg border border-line bg-surface px-0.5">
              {viewActionsSlot}
            </div>
          ) : null}
          <button
            type="button"
            onClick={onSwitchToCanvas}
            className="press rounded-lg border border-line bg-surface px-2.5 py-1 text-[11.5px] font-medium text-ink-700 hover:border-accent-500/40 hover:text-accent-700"
          >
            ← {t('返回导图画布', 'Back to Mind Map')}
          </button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-8 py-6">
        <div className="mx-auto max-w-[780px] space-y-1 rounded-2xl border border-line bg-surface p-5 shadow-card">
          {roots.map((r) => renderBranch(r, 0))}
        </div>
      </div>
    </div>
  );
}
