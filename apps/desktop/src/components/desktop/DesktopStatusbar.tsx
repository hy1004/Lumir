/**
 * 桌面工作台底部状态栏（24px）：
 * 左侧：本地存储状态点 + WebDAV 轻同步入口
 * 右侧：当前作用域精简计数（在主库内显示当前主库计数，否则全局计数） + 可撤销时浮现 ↺ 撤销 ⌘Z
 */

import { useEffect, useMemo, useState } from 'react';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import {
  selectCard,
  selectCardsInFolder,
  selectLibrary,
  selectLibraryCardCount,
  selectLibraryViews,
  selectVisibleCards,
} from '@lumir/core/domain/selectors';
import { countWordsAndChars } from '@lumir/core/domain/richdoc';
import { isNoteCard } from '@lumir/core/domain/types';
import { cn } from '@/components/ui';
import { useI18n } from '@/i18n';
import { isTauriRuntime, modShortcut } from '@lumir/core/lib/platform';
import { getMcpStatus } from '@/mcp/bridge';
import type { McpStatus } from '@/mcp/types';

export function DesktopStatusbar() {
  const { state, actions } = useApp();
  const { lang, t } = useI18n();
  const route = state.ui.route;
  const tauri = isTauriRuntime();
  const [mcpStatus, setMcpStatus] = useState<McpStatus | null>(null);

  useEffect(() => {
    if (!tauri) return;
    let cancelled = false;
    const refresh = () => {
      void getMcpStatus()
        .then((s) => {
          if (!cancelled && s) setMcpStatus(s);
        })
        .catch(() => {});
    };
    refresh();
    const onChanged = (event: Event) => {
      const detail = (event as CustomEvent<McpStatus>).detail;
      if (detail) setMcpStatus(detail);
      else refresh();
    };
    window.addEventListener('lumir:mcp-status-changed', onChanged);
    window.addEventListener('lumir:mcp-log-updated', refresh);
    return () => {
      cancelled = true;
      window.removeEventListener('lumir:mcp-status-changed', onChanged);
      window.removeEventListener('lumir:mcp-log-updated', refresh);
    };
  }, [tauri]);

  const activeDocReading = useMemo(() => {
    const activeId = route.kind === 'doc' ? route.cardId : state.ui.editorCardId;
    if (!activeId) return null;
    const card = selectCard(state.db, activeId);
    if (!card || !isNoteCard(card)) return null;
    const wc = countWordsAndChars(card.payload.text);
    if (wc.words === 0) return null;
    return { cardId: card.id, words: wc.words, readingMinutes: wc.readingMinutes };
  }, [route, state.db, state.ui.editorCardId]);

  const statsLabel = useMemo(() => {
    if (route.kind === 'library') {
      const lib = selectLibrary(state.db, route.libraryId);
      if (lib) {
        const cardsCount = route.folderId
          ? selectCardsInFolder(state.db, lib.id, route.folderId).length
          : selectLibraryCardCount(state.db, lib.id);
        const libViews = selectLibraryViews(state.db, lib.id);
        return lang === 'en'
          ? `${lib.title} · ${cardsCount} notes · ${libViews.length} views`
          : `${lib.title} · ${cardsCount} 笔记 · ${libViews.length} 视图`;
      }
    }
    const cardCount = selectVisibleCards(state.db).length;
    return lang === 'en'
      ? `${cardCount} notes · ${state.db.views.length} views`
      : `${cardCount} 卡片 · ${state.db.views.length} 视图`;
  }, [lang, route, state.db]);

  return (
    <footer className="flex h-[26px] shrink-0 items-center gap-2 overflow-hidden bg-transparent px-3.5 text-[11px] text-ink-400 select-none">
      <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap">
        <span
          className={cn(
            'h-1.5 w-1.5 rounded-full',
            state.ui.saving === 'error'
              ? 'bg-rose-500 shadow-[0_0_6px_rgba(244,63,94,0.65)]'
              : state.ui.saving === 'saving'
                ? 'animate-pulse-dot bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.6)]'
                : 'bg-jade-500 shadow-[0_0_6px_rgba(16,185,129,0.5)]',
          )}
        />
        <span>
          {state.ui.saving === 'error'
            ? t('写入失败', 'Save failed')
            : state.ui.saving === 'saving'
              ? t('保存中…', 'Saving…')
              : state.ui.storageKind === 'tauri-fs'
                ? t('本地 Vault 已保存', 'Vault saved')
                : t('已本地保存', 'Saved locally')}
        </span>
      </span>

      {state.ui.storageKind === 'tauri-fs' ? (
        <>
          <span className="text-ink-300" aria-hidden="true">
            ·
          </span>
          <button
            type="button"
            onClick={() => {
              if (state.ui.webdavSyncStatus === 'conflict') {
                actions.openSettingsSection('storage');
              } else {
                void actions.syncWebDav();
              }
            }}
            disabled={state.ui.webdavSyncStatus === 'syncing'}
            title={
              state.ui.webdavSyncStatus === 'conflict'
                ? '检测到同步冲突，点击打开存储与同步设置处理'
                : `${
                    state.ui.webdavSyncMessage ??
                    `点击立即执行 ${state.ui.remoteSyncProvider === 's3' ? 'S3 对象存储' : 'WebDAV'} 同步`
                  }${
                    state.ui.webdavLastSyncedAt
                      ? `（上次同步：${new Date(state.ui.webdavLastSyncedAt).toLocaleTimeString()}）`
                      : ''
                  }`
            }
            className={cn(
              'press inline-flex items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] transition-colors hover:bg-black/[0.05]',
              state.ui.webdavSyncStatus === 'conflict' || state.ui.webdavSyncStatus === 'error'
                ? 'text-rose-600'
                : state.ui.webdavSyncStatus === 'synced'
                  ? 'text-jade-700'
                  : 'text-ink-500',
            )}
          >
            <Icon name="cloud" className="h-3 w-3" />
            <span>
              {state.ui.webdavSyncStatus === 'syncing'
                ? '同步中…'
                : state.ui.webdavSyncStatus === 'conflict'
                  ? '同步冲突'
                  : state.ui.webdavSyncStatus === 'error'
                    ? '同步异常'
                    : state.ui.webdavSyncStatus === 'synced'
                      ? '已同步'
                      : state.ui.remoteSyncProvider === 's3'
                        ? 'S3'
                        : 'WebDAV'}
            </span>
          </button>
        </>
      ) : null}

      {tauri && (mcpStatus?.running || mcpStatus?.lastError) ? (
        <>
          <span className="text-ink-300" aria-hidden="true">
            ·
          </span>
          <button
            type="button"
            onClick={() => actions.openSettingsSection('mcp')}
            title={
              mcpStatus?.running
                ? `MCP 服务运行中 (${mcpStatus.endpoint})，点击管理`
                : 'MCP 服务异常，点击查看'
            }
            className={cn(
              'press inline-flex items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] transition-colors hover:bg-black/[0.05]',
              mcpStatus?.running ? 'text-jade-700' : 'text-rose-600',
            )}
          >
            <Icon name="plug" className="h-3 w-3" />
            <span className="font-mono">
              {mcpStatus?.running ? `MCP :${mcpStatus.port}` : 'MCP'}
            </span>
          </button>
        </>
      ) : null}

      {state.history.length > 0 ? (
        <>
          <span className="text-ink-300" aria-hidden="true">
            ·
          </span>
          <button
            type="button"
            data-statusbar-undo="true"
            onClick={actions.undo}
            title={`${t('撤销上一步操作', 'Undo last action')} (${modShortcut('Z')})`}
            className="press inline-flex items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] text-ink-500 transition-colors hover:bg-black/[0.05] hover:text-ink-900"
          >
            <Icon name="undo" className="h-3 w-3" />
            <span>{t('撤销', 'Undo')}</span>
          </button>
        </>
      ) : null}

      <div className="ml-auto flex min-w-0 items-center gap-2">
        {activeDocReading ? (
          <>
            <button
              type="button"
              onClick={() => actions.openInfoDock(activeDocReading.cardId)}
              title={t('查看当前文档大纲、字数与反向链接', 'View outline, word count, and backlinks')}
              className="press shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums text-ink-500 transition-colors hover:bg-black/[0.06] hover:text-ink-900"
            >
              {lang === 'en'
                ? `${activeDocReading.words.toLocaleString()} words · ~${activeDocReading.readingMinutes}m read`
                : `${activeDocReading.words.toLocaleString()} 字 · 约 ${activeDocReading.readingMinutes} 分钟`}
            </button>
            <span className="shrink-0 text-ink-300" aria-hidden="true">
              ·
            </span>
          </>
        ) : null}
        <span className="min-w-0 truncate font-mono tabular-nums text-ink-400">
          {statsLabel}
        </span>
      </div>
    </footer>
  );
}
