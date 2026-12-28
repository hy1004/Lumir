/**
 * Obsidian 级嵌套标签树浏览器（Nested `#parent/child` Tag Tree + 全局重命名 / 合并 / 删除）。
 *
 * 挂在左侧边栏底部折叠区，零 schema 开销：
 * - 自动将 `#研究/大模型/推理` 解析为可展开的多级树，父节点汇总所有子标签卡片计数；
 * - 单击任意标签节点即可全局筛选含该标签及其子标签的全部卡片；
 * - 悬停可对任意标签执行「重命名 / 合并」或「全局移除」（直连 `actions.renameTag` / `actions.deleteTag`）。
 */

import { useMemo, useState } from 'react';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';
import { selectTagCounts } from '@lumir/core/domain/selectors';
import { useI18n } from '@/i18n';

interface TagTreeNode {
  segment: string;
  fullTag: string;
  directCount: number;
  totalCount: number;
  children: TagTreeNode[];
}

function buildTagTree(entries: readonly { tag: string; count: number }[]): TagTreeNode[] {
  const rootMap = new Map<string, TagTreeNode>();

  const ensureNode = (map: Map<string, TagTreeNode>, segment: string, fullTag: string): TagTreeNode => {
    const existing = map.get(segment);
    if (existing) return existing;
    const node: TagTreeNode = { segment, fullTag, directCount: 0, totalCount: 0, children: [] };
    map.set(segment, node);
    return node;
  };

  for (const { tag, count } of entries) {
    const parts = tag.split('/').filter(Boolean);
    if (parts.length === 0) continue;
    let currentMap = rootMap;
    let accPath = '';
    let node: TagTreeNode | null = null;
    for (let i = 0; i < parts.length; i += 1) {
      const seg = parts[i];
      accPath = accPath ? `${accPath}/${seg}` : seg;
      node = ensureNode(currentMap, seg, accPath);
      node.totalCount += count;
      if (i === parts.length - 1) node.directCount += count;
      const nextMap = new Map<string, TagTreeNode>(node.children.map((c) => [c.segment, c]));
      if (i < parts.length - 1) {
        const nextSeg = parts[i + 1];
        const nextPath = `${accPath}/${nextSeg}`;
        if (!nextMap.has(nextSeg)) {
          const child: TagTreeNode = { segment: nextSeg, fullTag: nextPath, directCount: 0, totalCount: 0, children: [] };
          node.children.push(child);
          nextMap.set(nextSeg, child);
        }
      }
      currentMap = nextMap;
    }
  }

  const sortTree = (nodes: TagTreeNode[]): TagTreeNode[] =>
    nodes
      .map((n) => ({ ...n, children: sortTree(n.children) }))
      .sort((a, b) => b.totalCount - a.totalCount || a.segment.localeCompare(b.segment, 'zh-Hans-CN'));

  return sortTree([...rootMap.values()]);
}

export function TagTreePanel() {
  const { state, actions } = useApp();
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [renamingTag, setRenamingTag] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const tagCounts = useMemo(() => selectTagCounts(state.db), [state.db]);
  const tree = useMemo(() => buildTagTree(tagCounts), [tagCounts]);
  const activeTag = state.db.prefs.tagFilter ?? null;

  if (tagCounts.length === 0) return null;

  const commitRename = () => {
    if (!renamingTag) return;
    const next = renameDraft.trim().replace(/^#+/, '');
    const prev = renamingTag;
    setRenamingTag(null);
    setRenameDraft('');
    if (next && next !== prev) {
      actions.renameTag(prev, next);
    }
  };

  const renderNode = (node: TagTreeNode, depth: number) => {
    const hasKids = node.children.length > 0;
    const isExp = Boolean(expanded[node.fullTag]);
    const isActive = activeTag === node.fullTag;
    const isRenaming = renamingTag === node.fullTag;

    return (
      <div key={node.fullTag}>
        <div
          style={{ paddingLeft: `${8 + depth * 12}px` }}
          className={cn(
            'group flex h-7 items-center gap-1 rounded-md pr-1.5 text-[12px] transition-colors',
            isActive ? 'bg-accent-50 font-medium text-accent-700' : 'text-ink-600 hover:bg-black/[0.04] hover:text-ink-950',
          )}
        >
          {hasKids ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setExpanded((prev) => ({ ...prev, [node.fullTag]: !prev[node.fullTag] }));
              }}
              className="grid h-4 w-4 shrink-0 place-items-center rounded text-ink-400 hover:text-ink-800"
            >
              <Icon name={isExp ? 'chevronDown' : 'chevronRight'} className="h-3 w-3" />
            </button>
          ) : (
            <span className="w-4 shrink-0 text-center text-[10px] text-ink-300">#</span>
          )}

          {isRenaming ? (
            <input
              autoFocus
              value={renameDraft}
              onChange={(e) => setRenameDraft(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) commitRename();
                if (e.key === 'Escape') {
                  setRenamingTag(null);
                  setRenameDraft('');
                }
              }}
              className="h-5 min-w-0 flex-1 rounded border border-accent-500 bg-surface px-1 text-[11.5px] text-ink-900 outline-none"
            />
          ) : (
            <button
              type="button"
              onClick={() => actions.setTagFilter(isActive ? null : node.fullTag, { global: true })}
              className="min-w-0 flex-1 truncate text-left"
              title={`#${node.fullTag} (${node.totalCount})`}
            >
              {node.segment}
            </button>
          )}

          <span className="shrink-0 font-mono text-[10px] tabular-nums text-ink-400 group-hover:hidden">
            {node.totalCount}
          </span>
          <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
            <button
              type="button"
              title={t('重命名或合并标签', 'Rename / Merge tag')}
              onClick={(e) => {
                e.stopPropagation();
                setRenamingTag(node.fullTag);
                setRenameDraft(node.fullTag);
              }}
              className="grid h-5 w-5 place-items-center rounded text-ink-400 hover:bg-black/[0.06] hover:text-ink-900"
            >
              <Icon name="edit" className="h-2.5 w-2.5" />
            </button>
            <button
              type="button"
              title={t('全局移除此标签', 'Delete tag globally')}
              onClick={(e) => {
                e.stopPropagation();
                actions.deleteTag(node.fullTag);
              }}
              className="grid h-5 w-5 place-items-center rounded text-ink-400 hover:bg-rose-50 hover:text-rose-600"
            >
              <Icon name="trash" className="h-2.5 w-2.5" />
            </button>
          </div>
        </div>
        {hasKids && isExp ? node.children.map((c) => renderNode(c, depth + 1)) : null}
      </div>
    );
  };

  return (
    <div className="mt-3 border-t border-line-soft/85 pt-2.5">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex h-7 w-full items-center justify-between rounded-md px-2 text-[11px] font-semibold tracking-wide text-ink-400 hover:bg-black/[0.03] hover:text-ink-700"
      >
        <span className="inline-flex items-center gap-1.5">
          <Icon name={open ? 'chevronDown' : 'chevronRight'} className="h-3 w-3" />
          <span>{t('标签树', 'Tags')}</span>
        </span>
        <span className="font-mono text-[10px] font-normal tabular-nums">{tagCounts.length}</span>
      </button>
      {open ? (
        <div className="mt-1 space-y-0.5 pr-0.5">
          {tree.map((node) => renderNode(node, 0))}
        </div>
      ) : null}
    </div>
  );
}
