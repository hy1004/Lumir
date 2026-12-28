/**
 * 桌面命令与全局搜索面板（Ctrl+K / ⌘K，640px）：
 * - 同时搜索卡片 / 主库 / 视图 / 导图分支 / #标签 与 桌面快捷命令；
 * - 完整键盘导航：无论是否输入关键词，均可使用 ↑ / ↓ 选择、Enter 执行、Esc 关闭；
 * - 点击卡片默认在右侧伴随编辑栏打开（不打断工作台上下文），Shift+Enter 全屏聚焦编辑；
 * - 未命中或输入问题时支持一键交由晶体 AI 全库检索作答。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '@/app/store';
import {
  OPEN_AI_GARDENER_EVENT,
  OPEN_NOTE_TEMPLATES_EVENT,
  OPEN_WEB_CLIPPER_EVENT,
  type OpenAiGardenerDetail,
  type OpenNoteTemplatesDetail,
  type OpenWebClipperDetail,
} from '@/app/events';
import { Icon, type IconName } from '@/components/Icon';
import { EmptyState, cn } from '@/components/ui';
import { selectSearchResults, selectTagCounts, selectViewNodes, type SearchResult } from '@lumir/core/domain/selectors';
import { recentCards } from '@lumir/core/domain/ops';
import { dayKeyOfTimestamp, formatReadableDate } from '@lumir/core/lib/date';
import { modShortcut } from '@lumir/core/lib/platform';
import { useI18n } from '@/i18n';
import { isShortcutCommandVisible, isModuleEnabled } from '@lumir/core/domain/modules';
import { cardLabel, isAiCard, type ViewType } from '@lumir/core/domain/types';

function viewIcon(type: ViewType): IconName {
  if (type === 'board') return 'board';
  if (type === 'kanban') return 'kanban';
  if (type === 'pdf') return 'pdf';
  return 'mindmap';
}

function resolveNodeId(
  nodes: readonly { id: string; title: string }[],
  matched: { nodeItemId?: string | null; nodeTitle?: string },
): string | null {
  if (matched.nodeItemId) return matched.nodeItemId;
  if (!matched.nodeTitle) return null;
  return nodes.find((node) => node.title === matched.nodeTitle)?.id ?? null;
}

interface QuickCommand {
  id: string;
  label: string;
  keywords: string;
  icon: IconName;
  shortcut?: string;
  run: () => void;
}

export function SearchPalette() {
  const { state, actions, view } = useApp();
  const { t } = useI18n();
  const open = state.ui.searchOpen;
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [tagTrayOpen, setTagTrayOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const db = state.db;

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIndex(0);
    setTagTrayOpen(false);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(timer);
  }, [open]);

  const toggleOperatorToken = (token: string) => {
    setQuery((prev) => {
      const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`(^|\\s)${escaped}(?=\\s|$)`, 'i');
      if (re.test(prev)) {
        return prev.replace(re, ' ').replace(/\s+/g, ' ').trim();
      }
      const next = `${prev.trim()} ${token}`.trim();
      return next;
    });
    inputRef.current?.focus();
  };

  const hasOperatorToken = (token: string) => {
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|\\s)${escaped}(?=\\s|$)`, 'i').test(query);
  };

  const commands: QuickCommand[] = useMemo(
    () => ([
      {
        id: 'cmd-daily-note',
        label: t('打开 / 创建今日日记', 'Open Today’s Daily Note'),
        keywords: '每日 日记 今日 daily note journal today',
        icon: 'calendar',
        run: () => {
          actions.openDailyNote();
        },
      },
      {
        id: 'cmd-note-templates',
        label: t('从模板新建笔记…', 'New Note from Template…'),
        keywords: '模板 笔记 会议 论文 复盘 rfc template daily meeting paper',
        icon: 'layers',
        run: () =>
          window.dispatchEvent(
            new CustomEvent<OpenNoteTemplatesDetail>(OPEN_NOTE_TEMPLATES_EVENT, {
              detail: {
                mode: 'create',
                libraryId: view.currentVaultId,
                folderId: view.currentFolderId,
              },
            }),
          ),
      },
      {
        id: 'cmd-ai-gardener',
        label: t('打开 AI 知识园丁（知识体检）', 'Open AI Knowledge Gardener'),
        keywords: 'ai 知识 园丁 体检 孤岛 重复 收集箱 moc gardener health orphan duplicate',
        icon: 'sparkles',
        run: () =>
          window.dispatchEvent(
            new CustomEvent<OpenAiGardenerDetail>(OPEN_AI_GARDENER_EVENT, {
              detail: { libraryId: null },
            }),
          ),
      },
      ...(db.prefs.enableTasksHub !== false
        ? [
            {
              id: 'cmd-tasks-hub',
              label: t('打开全局待办中心', 'Open Tasks Hub'),
              keywords: '待办 任务 清单 截止 tasks todo checklist hub',
              icon: 'todo' as IconName,
              run: () => actions.openTasksHub(),
            },
          ]
        : []),
      ...(db.prefs.enableFlashcardsReview !== false
        ? [
            {
              id: 'cmd-fsrs-review',
              label: t('打开 FSRS 间隔复习队列', 'Open FSRS Flashcard Review'),
              keywords: '复习 抽认卡 记忆曲线 间隔重复 fsrs anki flashcards review',
              icon: 'flip' as IconName,
              run: () => actions.openFlashcards(),
            },
          ]
        : []),
      ...(db.prefs.enableCalendarView !== false
        ? [
            {
              id: 'cmd-calendar',
              label: t('打开日历视图', 'Open Calendar View'),
              keywords: '日历 月历 周历 日记 截止 calendar month week schedule',
              icon: 'calendar' as IconName,
              run: () => actions.openCalendar(),
            },
          ]
        : []),
      {
        id: 'cmd-web-clipper',
        label: t('网页剪藏（URL / HTML 入库）', 'Web Clipper (Save URL / HTML)'),
        keywords: '网页 剪藏 抓取 url html 文章 web clipper save',
        icon: 'globe',
        run: () =>
          window.dispatchEvent(
            new CustomEvent<OpenWebClipperDetail>(OPEN_WEB_CLIPPER_EVENT, {
              detail: {
                libraryId: view.currentVaultId,
                folderId: view.currentFolderId,
              },
            }),
          ),
      },
      ...(db.prefs.enableKnowledgeAtlas !== false
        ? [
            {
              id: 'cmd-atlas',
              label: t('打开知识地图（语义缩放版图）', 'Open Knowledge Atlas (Semantic Zoom Map)'),
              keywords: '知识地图 思维地图 地图 语义缩放 地形 版图 聚类 connected papers atlas map zoom',
              icon: 'map' as IconName,
              run: () => actions.openAtlas(),
            },
          ]
        : []),
      {
        id: 'cmd-capture',
        label: '新建随手记',
        keywords: '新建 随手记 记一条 capture new note',
        icon: 'plus',
        shortcut: modShortcut('N'),
        run: () => actions.setCaptureSheetOpen(true),
      },
      {
        id: 'cmd-ai',
        label: '打开 Lumir AI 对话',
        keywords: 'ai lumir 晶体 对话 助手 assistant chat',
        icon: 'sparkles',
        shortcut: modShortcut('J'),
        run: () => actions.openAiSheet(),
      },
      {
        id: 'cmd-new-lib',
        label: '新建主库…',
        keywords: '新建 主库 知识库 library create',
        icon: 'library',
        run: () => actions.openNewLibrarySheet(false),
      },
      {
        id: 'cmd-libraries',
        label: '前往知识库总览',
        keywords: '知识库 总览 主库 libraries',
        icon: 'library',
        run: () => actions.openLibrariesOverview(),
      },
      {
        id: 'cmd-review',
        label: '打开每日复盘',
        keywords: '每日 复盘 热力图 review calendar',
        icon: 'calendar',
        run: () => actions.setActiveTab('me'),
      },
      {
        id: 'cmd-sidebar',
        label: state.ui.desktopSidebarOpen ? '收起左侧边栏' : '展开左侧边栏',
        keywords: '侧边栏 折叠 展开 sidebar toggle',
        icon: 'sidebar',
        shortcut: modShortcut('\\'),
        run: () => actions.toggleDesktopSidebar(),
      },
      {
        id: 'cmd-export',
        label: '导入 / 导出中心…',
        keywords: '导入 导出 备份 markdown json share export import',
        icon: 'share',
        run: () => actions.openShare({}),
      },
      {
        id: 'cmd-settings',
        label: '打开偏好设置',
        keywords: '设置 偏好 字体 模型 api settings preferences',
        icon: 'settings',
        shortcut: modShortcut(','),
        run: () => actions.openSettings(),
      },
      ...(db.prefs.enableGraphView
        ? [
            {
              id: 'cmd-graph',
              label: '打开知识图谱',
              keywords: '图谱 双链 关系 graph network',
              icon: 'graph' as IconName,
              run: () => actions.openGraph(),
            },
          ]
        : []),
      ...(isModuleEnabled(db.prefs, 'custom_card_studio')
        ? [
            {
              id: 'cmd-custom-studio',
              label: '打开自定义卡片工坊',
              keywords: '自定义 卡片 工坊 模板 公式 custom card studio',
              icon: 'puzzle' as IconName,
              run: () => actions.openCustomStudio(),
            },
          ]
        : []),
    ] satisfies QuickCommand[]).filter(command => isShortcutCommandVisible(db.prefs, command.id)),
    [actions, state.ui.desktopSidebarOpen, db.prefs, t, view.currentVaultId, view.currentFolderId],
  );

  const trimmedQuery = query.trim();

  const matchedCommands = useMemo(() => {
    if (!trimmedQuery) return commands.slice(0, 5);
    const q = trimmedQuery.toLowerCase();
    return commands.filter(
      (cmd) => cmd.label.toLowerCase().includes(q) || cmd.keywords.toLowerCase().includes(q),
    );
  }, [commands, trimmedQuery]);

  const results = useMemo(
    () => (trimmedQuery ? selectSearchResults(db, trimmedQuery, 16) : []),
    [db, trimmedQuery],
  );
  const recent = useMemo(() => recentCards(db, 5), [db]);
  const topTags = useMemo(() => selectTagCounts(db).slice(0, 8), [db]);

  // 键盘可选项统一打平，空查询与有查询均可流畅 ↑↓ + Enter
  const selectableCount = trimmedQuery
    ? results.length + matchedCommands.length
    : recent.length + matchedCommands.length;

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  if (!open) return null;

  const close = () => actions.closeSearch();

  const libraryOf = (libraryId: string) => view.libraries.find((library) => library.id === libraryId);
  const libraryTitleOf = (libraryId: string) =>
    libraryOf(libraryId)?.title ?? view.uncategorized.title;

  const openCard = (result: Extract<SearchResult, { kind: 'card' }>, peek = false) => {
    const matched = result.matchedView;
    if (!matched) {
      actions.openVaultCards(result.card.libraryId);
      actions.openEditor(result.card.id, peek ? 'peek' : 'full');
      return;
    }
    if (peek) {
      actions.openView(matched.view.id);
      if (matched.view.viewType === 'mindmap') {
        const nodeId = resolveNodeId(
          matched.nodeTitle || matched.nodeItemId ? selectViewNodes(db, matched.view.id) : [],
          matched,
        );
        if (nodeId) actions.selectViewNode(nodeId);
      }
      actions.openEditor(result.card.id, 'peek');
      return;
    }
    actions.openEditor(result.card.id, 'full');
  };

  const openResult = (result: SearchResult, peek = false) => {
    if (result.kind === 'card') {
      openCard(result, peek);
    } else if (result.kind === 'tag') {
      actions.setTagFilter(result.tag);
    } else if (result.kind === 'library') {
      actions.openLibrary(result.library.id);
    } else if (result.kind === 'view') {
      actions.openView(result.view.id);
    } else {
      actions.openView(result.view.id);
      actions.selectViewNode(result.node.id);
    }
    close();
  };

  const runCommand = (cmd: QuickCommand) => {
    close();
    cmd.run();
  };

  const askAiWithQuery = () => {
    if (!trimmedQuery) return;
    close();
    actions.openAiSheet({
      scope: 'all',
      initialPrompt: trimmedQuery,
      autoSend: true,
    });
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (selectableCount > 0) {
        setActiveIndex((index) => (index + 1) % selectableCount);
      }
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (selectableCount > 0) {
        setActiveIndex((index) => (index - 1 + selectableCount) % selectableCount);
      }
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const openPeek = event.shiftKey;
      if (trimmedQuery) {
        if (activeIndex < results.length && results[activeIndex]) {
          openResult(results[activeIndex], openPeek);
          return;
        }
        const cmdIdx = activeIndex - results.length;
        if (cmdIdx >= 0 && matchedCommands[cmdIdx]) {
          runCommand(matchedCommands[cmdIdx]);
          return;
        }
        if (results.length === 0 && matchedCommands.length === 0) {
          askAiWithQuery();
        }
      } else {
        if (activeIndex < recent.length && recent[activeIndex]) {
          const card = recent[activeIndex];
          if (openPeek) actions.openVaultCards(card.libraryId);
          actions.openEditor(card.id, openPeek ? 'peek' : 'full');
          close();
          return;
        }
        const cmdIdx = activeIndex - recent.length;
        if (cmdIdx >= 0 && matchedCommands[cmdIdx]) {
          runCommand(matchedCommands[cmdIdx]);
        }
      }
    }
  };

  return (
    <div className="fixed inset-0 z-[95] flex flex-col items-center pt-[max(20px,calc(env(safe-area-inset-top,0px)+14px),min(10vh,88px))]">
      <button
        type="button"
        aria-label="关闭搜索"
        onClick={close}
        className="animate-mask-in absolute inset-0 cursor-default bg-ink-950/32 backdrop-blur-[2px]"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="全局命令与搜索"
        className="animate-drop-in relative z-10 w-[min(640px,calc(100vw-24px))] overflow-hidden rounded-2xl border border-line bg-surface shadow-dialog"
      >
        <div className="flex h-12 items-center gap-2 border-b border-line-soft px-3.5">
          <Icon name="search" className="h-[17px] w-[17px] shrink-0 text-ink-400" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder={t('搜索卡片、主库、视图，或输入命令…', 'Search cards, libraries, views, or commands…')}
            className="min-w-0 flex-1 bg-transparent text-[14px] text-ink-900 outline-none placeholder:text-ink-400"
            aria-label={t('搜索卡片、主库、视图或执行命令', 'Search cards, libraries, views, or commands')}
          />
          {query ? (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="清空搜索"
              className="press grid h-10 w-10 shrink-0 place-items-center rounded-lg text-ink-400 hover:bg-black/[0.06] hover:text-ink-800"
            >
              <Icon name="close" className="h-4 w-4" />
            </button>
          ) : (
            <button
              type="button"
              onClick={close}
              aria-label="关闭搜索"
              className="press grid h-10 w-10 shrink-0 place-items-center rounded-lg text-ink-400 hover:bg-black/[0.06] hover:text-ink-800 sm:hidden"
            >
              <Icon name="close" className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* 移动端横向可滑高级筛选快捷胶囊（免手打 BM25 操作符） */}
        <div
          role="toolbar"
          aria-label="高级筛选快捷条件"
          className="no-scrollbar flex items-center gap-1.5 overflow-x-auto border-b border-line-soft px-3 py-2"
        >
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setTagTrayOpen((v) => !v)}
            className={cn(
              'press inline-flex h-8 shrink-0 items-center gap-1 rounded-full border px-3 text-[12px] font-medium transition-colors',
              tagTrayOpen || /(^|\s)(tag:|#)\S+/i.test(query)
                ? 'border-accent-300 bg-accent-50 text-accent-700'
                : 'border-line bg-paper text-ink-600 active:bg-paper-deep',
            )}
          >
            <span>{t('#标签', '#Tag')}</span>
          </button>
          {(
            [
              { label: t('待办未完', 'Open tasks'), token: 'has:open' },
              { label: t('有图片', 'Images'), token: 'has:image' },
              { label: t('置顶', 'Pinned'), token: 'is:pinned' },
              { label: t('AI生成', 'AI'), token: 'is:ai' },
              { label: t('未归类', 'Inbox'), token: 'is:inbox' },
            ] as const
          ).map((pill) => {
            const active = hasOperatorToken(pill.token);
            return (
              <button
                key={pill.token}
                type="button"
                aria-pressed={active}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => toggleOperatorToken(pill.token)}
                className={cn(
                  'press inline-flex h-8 shrink-0 items-center rounded-full border px-3 text-[12px] font-medium transition-colors',
                  active
                    ? 'border-accent-300 bg-accent-50 text-accent-700'
                    : 'border-line bg-paper text-ink-600 active:bg-paper-deep',
                )}
              >
                {pill.label}
              </button>
            );
          })}
        </div>

        {tagTrayOpen && topTags.length > 0 ? (
          <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto border-b border-line-soft bg-paper/50 px-3 py-1.5">
            {topTags.map(({ tag, count }) => {
              const token = `tag:${tag}`;
              const active = hasOperatorToken(token);
              return (
                <button
                  key={tag}
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => toggleOperatorToken(token)}
                  className={cn(
                    'press inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2.5 text-[11.5px] font-medium',
                    active
                      ? 'bg-accent-600 text-white'
                      : 'bg-accent-50 text-accent-700 active:bg-accent-100',
                  )}
                >
                  <span>#{tag}</span>
                  <span className="font-mono text-[10px] opacity-70">{count}</span>
                </button>
              );
            })}
          </div>
        ) : null}

        <div className="max-h-[min(62vh,480px)] overflow-y-auto p-2">
          {trimmedQuery ? (
            results.length === 0 && matchedCommands.length === 0 ? (
              <EmptyState
                className="py-8"
                title={`没有找到「${trimmedQuery}」`}
                description="试试更短的关键词，或直接让 Lumir AI 在全库里语义找答。"
                action={
                  <button
                    type="button"
                    onClick={askAiWithQuery}
                    className="press inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent-600 px-3.5 text-[12.5px] font-medium text-white shadow-hairline hover:bg-accent-700"
                  >
                    <Icon name="sparkles" className="h-3.5 w-3.5" />
                    问 Lumir AI “{trimmedQuery.slice(0, 16)}”
                  </button>
                }
              />
            ) : (
              <div className="space-y-2">
                {results.length > 0 ? (
                  <div>
                    <p className="px-2 pb-1 pt-0.5 text-[11px] font-semibold uppercase tracking-wider text-ink-400">
                      知识库结果
                    </p>
                    <ul className="space-y-0.5">
                      {results.map((result, index) => (
                        <li key={resultKey(result)}>
                          <button
                            type="button"
                            onClick={(e) => openResult(result, e.shiftKey)}
                            onMouseEnter={() => setActiveIndex(index)}
                            className={cn(
                              'flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left transition-colors',
                              index === activeIndex
                                ? 'bg-accent-50/80 text-ink-950'
                                : 'hover:bg-black/[0.035]',
                            )}
                          >
                            <ResultIcon result={result} />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-[13px] font-medium text-ink-900">
                                {resultLabel(result)}
                              </span>
                              <span className="mt-0.5 block truncate text-[11.5px] text-ink-400">
                                {resultMeta(result, libraryTitleOf)}
                              </span>
                              {result.kind === 'card' && result.snippet ? (
                                <span className="mt-0.5 block truncate text-[11.5px] text-ink-500">
                                  {result.snippet}
                                </span>
                              ) : null}
                            </span>
                            <span className="shrink-0 font-mono text-[11px] tabular-nums text-ink-400">
                              {resultDate(result)}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {matchedCommands.length > 0 ? (
                  <div>
                    <p className="px-2 pb-1 pt-1 text-[11px] font-semibold uppercase tracking-wider text-ink-400">
                      快捷命令
                    </p>
                    <ul className="space-y-0.5">
                      {matchedCommands.map((cmd, idx) => {
                        const globalIdx = results.length + idx;
                        return (
                          <li key={cmd.id}>
                            <button
                              type="button"
                              onClick={() => runCommand(cmd)}
                              onMouseEnter={() => setActiveIndex(globalIdx)}
                              className={cn(
                                'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] transition-colors',
                                globalIdx === activeIndex
                                  ? 'bg-accent-50/80 font-medium text-accent-800'
                                  : 'text-ink-700 hover:bg-black/[0.035]',
                              )}
                            >
                              <Icon name={cmd.icon} className="h-4 w-4 shrink-0 text-ink-400" />
                              <span className="min-w-0 flex-1 truncate">{cmd.label}</span>
                              {cmd.shortcut ? (
                                <kbd className="rounded border border-line bg-paper px-1.5 py-0.5 font-mono text-[10px] text-ink-400">
                                  {cmd.shortcut}
                                </kbd>
                              ) : null}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ) : null}

                <div className="border-t border-line-soft pt-1.5">
                  <button
                    type="button"
                    onClick={askAiWithQuery}
                    className="press flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12.5px] font-medium text-accent-700 transition-colors hover:bg-accent-50"
                  >
                    <Icon name="sparkles" className="h-4 w-4 shrink-0 text-accent-600" />
                    <span className="min-w-0 flex-1 truncate">向 Lumir AI 提问「{trimmedQuery}」</span>
                    <Icon name="arrowUpRight" className="h-3.5 w-3.5 shrink-0 opacity-60" />
                  </button>
                </div>
              </div>
            )
          ) : (
            <div className="space-y-3 pb-1">
              {/* 最近编辑 */}
              <div>
                <p className="px-2 pb-1 pt-0.5 text-[11px] font-semibold uppercase tracking-wider text-ink-400">
                  最近编辑
                </p>
                {recent.length === 0 ? (
                  <p className="px-2.5 py-2.5 text-[12.5px] text-ink-400">
                    还没有卡片。按 {modShortcut('N')} 或点击顶栏「随手记」记下第一条。
                  </p>
                ) : (
                  <div className="space-y-0.5">
                    {recent.map((card, index) => (
                      <button
                        key={card.id}
                        type="button"
                        onMouseEnter={() => setActiveIndex(index)}
                        onClick={(e) => {
                          if (e.shiftKey) actions.openVaultCards(card.libraryId);
                          actions.openEditor(card.id, e.shiftKey ? 'peek' : 'full');
                          close();
                        }}
                        className={cn(
                          'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors',
                          index === activeIndex ? 'bg-accent-50/80' : 'hover:bg-black/[0.035]',
                        )}
                      >
                        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-paper-deep text-ink-400">
                          <Icon
                            name={card.cardType === 'interactive' ? 'sparkle' : 'stream'}
                            className="h-3.5 w-3.5"
                          />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5">
                            <span className="min-w-0 truncate text-[13px] font-medium text-ink-900">
                              {cardLabel(card)}
                            </span>
                            {isAiCard(card) ? (
                              <Icon name="sparkle" className="h-3 w-3 shrink-0 text-accent-500" />
                            ) : null}
                          </span>
                          <span className="block truncate text-[11px] text-ink-400">
                            {libraryTitleOf(card.libraryId)} ·{' '}
                            {formatReadableDate(dayKeyOfTimestamp(card.capturedDate))}
                          </span>
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* 快捷命令 */}
              <div>
                <p className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-ink-400">
                  快捷命令
                </p>
                <div className="space-y-0.5">
                  {matchedCommands.map((cmd, idx) => {
                    const globalIdx = recent.length + idx;
                    return (
                      <button
                        key={cmd.id}
                        type="button"
                        onMouseEnter={() => setActiveIndex(globalIdx)}
                        onClick={() => runCommand(cmd)}
                        className={cn(
                          'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] transition-colors',
                          globalIdx === activeIndex
                            ? 'bg-accent-50/80 font-medium text-accent-800'
                            : 'text-ink-700 hover:bg-black/[0.035]',
                        )}
                      >
                        <Icon name={cmd.icon} className="h-4 w-4 shrink-0 text-ink-400" />
                        <span className="min-w-0 flex-1 truncate">{cmd.label}</span>
                        {cmd.shortcut ? (
                          <kbd className="rounded border border-line bg-paper px-1.5 py-0.5 font-mono text-[10px] text-ink-400">
                            {cmd.shortcut}
                          </kbd>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 常用标签 */}
              {topTags.length > 0 ? (
                <div>
                  <div className="flex items-center justify-between px-2 pb-1">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-400">
                      常用 #标签
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-1.5 px-2">
                    {topTags.map(({ tag, count }) => (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => {
                          actions.setTagFilter(tag);
                          close();
                        }}
                        className="press inline-flex h-6 items-center gap-1 rounded-md bg-accent-50/85 px-2 text-[11.5px] font-medium text-accent-700 hover:bg-accent-100"
                      >
                        <span>#{tag}</span>
                        <span className="font-mono text-[10px] opacity-65">{count}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          )}
        </div>

        {/* 操作提示底栏（含 BM25 高级检索语法提示） */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft bg-paper/65 px-4 py-2 text-[11px] text-ink-400">
          <span className="truncate">
            支持语法：<code className="font-mono text-[10.5px] text-ink-500">tag:</code> ·{' '}
            <code className="font-mono text-[10.5px] text-ink-500">lib:</code> ·{' '}
            <code className="font-mono text-[10.5px] text-ink-500">is:pinned</code> ·{' '}
            <code className="font-mono text-[10.5px] text-ink-500">has:open</code> ·{' '}
            <code className="font-mono text-[10.5px] text-ink-500">-排除词</code>
          </span>
          <span className="shrink-0 font-mono tabular-nums">
            {trimmedQuery ? `${results.length} 条匹配` : '命令面板'}
          </span>
        </div>
      </div>
    </div>
  );
}

function resultKey(result: SearchResult): string {
  if (result.kind === 'card') return `card-${result.card.id}`;
  if (result.kind === 'tag') return `tag-${result.tag}`;
  if (result.kind === 'library') return `library-${result.library.id}`;
  if (result.kind === 'view') return `view-${result.view.id}`;
  return `node-${result.node.id}`;
}

function resultLabel(result: SearchResult): string {
  if (result.kind === 'card') return cardLabel(result.card);
  if (result.kind === 'tag') return `#${result.tag}`;
  if (result.kind === 'library') return result.library.title;
  if (result.kind === 'view') return result.view.title;
  return result.node.title;
}

function resultMeta(result: SearchResult, libraryTitleOf: (libraryId: string) => string): string {
  if (result.kind === 'card') {
    const library = libraryTitleOf(result.card.libraryId);
    const matched = result.matchedView;
    if (!matched) return `${library} · 笔记流`;
    const path = matched.nodeTitle ? `${matched.view.title} › ${matched.nodeTitle}` : matched.view.title;
    return `${library} › ${path}`;
  }
  if (result.kind === 'tag') return `标签筛选 · ${result.count} 张卡片`;
  if (result.kind === 'library') return '主库 · 卡片的家';
  if (result.kind === 'view') return `主库「${libraryTitleOf(result.view.libraryId)}」`;
  return `主库「${libraryTitleOf(result.library.id)}」 › ${result.view.title}`;
}

function resultDate(result: SearchResult): string {
  if (result.kind !== 'card') return '';
  return formatReadableDate(dayKeyOfTimestamp(result.card.capturedDate)).split(' · ').pop() ?? '';
}

function ResultIcon({ result }: { result: SearchResult }) {
  if (result.kind === 'tag') {
    return (
      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-accent-50 text-accent-600">
        <Icon name="tag" className="h-3.5 w-3.5" />
      </span>
    );
  }
  if (result.kind === 'library') {
    return (
      <span aria-hidden="true" className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-paper-deep text-[14px]">
        {result.library.icon}
      </span>
    );
  }
  if (result.kind === 'view') {
    const isPdf = result.view.viewType === 'pdf';
    return (
      <span
        className={cn(
          'grid h-7 w-7 shrink-0 place-items-center rounded-md',
          isPdf ? 'bg-rose-50 text-rose-600' : 'bg-paper-deep text-ink-500',
        )}
      >
        <Icon name={viewIcon(result.view.viewType)} className="h-3.5 w-3.5" />
      </span>
    );
  }
  if (result.kind === 'node') {
    return (
      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-paper-deep text-ink-500">
        <Icon name="mindmap" className="h-3.5 w-3.5" />
      </span>
    );
  }
  return (
    <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-paper-deep text-ink-400">
      <Icon name={result.card.cardType === 'interactive' ? 'sparkle' : 'stream'} className="h-3.5 w-3.5" />
    </span>
  );
}
