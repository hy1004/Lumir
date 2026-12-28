/**
 * 卡片页统一轻筛选条（支持嵌套文件夹面包屑）：
 * - 当停留在根层级时，显示「全部」+ 顶层子文件夹（带子级指示符）+ 管理按钮；
 * - 当钻入某文件夹时，以紧凑面包屑展示 `全部 › 父文件夹 › 当前文件夹`，紧跟当前层子文件夹；
 * - 整行单行横向可滚（no-scrollbar），避免深层缩进挤占手机屏幕，且每颗胶囊 ≥ 36px 易点按。
 */

import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';
import {
  selectChildFolders,
  selectFolderCardCount,
  selectFolderPath,
  selectLibraryCardCount,
  selectLibraryFolders,
} from '@lumir/core/domain/selectors';
import { useI18n } from '@/i18n';
import { formatReadableDate, todayKey } from '@lumir/core/lib/date';
import { UNCATEGORIZED_LIB_ID } from '@lumir/core/domain/types';

export function FolderBar() {
  const { state, actions, view } = useApp();
  const { lang, t } = useI18n();
  const vaultId = view.currentVaultId;
  const isInbox = vaultId === UNCATEGORIZED_LIB_ID;
  const allFolders = selectLibraryFolders(state.db, vaultId);
  const currentFolderId = view.currentFolderId;
  const breadcrumbPath = currentFolderId ? selectFolderPath(state.db, vaultId, currentFolderId) : [];
  const childFolders = selectChildFolders(state.db, vaultId, currentFolderId);
  const total = selectLibraryCardCount(state.db, vaultId);
  const tagFilter = state.db.prefs.tagFilter ?? null;
  const dateFilter = state.db.prefs.selectedDateFilter ?? null;
  const today = todayKey();

  const showFolderChips = !isInbox || allFolders.length > 0;
  const showInboxAction = isInbox && view.inboxCount > 0;

  if (!showFolderChips && !showInboxAction && !dateFilter && !tagFilter) return null;

  const chip = (
    label: string,
    count: number | null,
    active: boolean,
    onClick: () => void,
    testId: string,
    hasChildren = false,
  ) => (
    <button
      key={testId}
      type="button"
      onClick={onClick}
      aria-pressed={active}
      data-folder-chip={testId}
      className={cn(
        'press inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl px-3 text-caption font-medium transition-colors',
        active
          ? 'bg-ink-900 text-white shadow-hairline'
          : 'bg-black/[0.045] text-ink-600 hover:bg-black/[0.08] hover:text-ink-900',
      )}
    >
      <span className="max-w-[9rem] truncate">{label}</span>
      {hasChildren ? (
        <Icon
          name="chevronRight"
          className={cn('h-3 w-3 shrink-0', active ? 'text-white/70' : 'text-ink-400')}
        />
      ) : null}
      {count !== null ? (
        <span
          className={cn(
            'font-mono text-[10.5px] tabular-nums',
            active ? 'text-white/65' : 'text-ink-400',
          )}
        >
          {count}
        </span>
      ) : null}
    </button>
  );

  return (
    <div className="shrink-0 border-b border-line-soft/75 bg-paper px-4 py-2">
      <div
        data-folder-bar="true"
        className="no-scrollbar mx-auto flex w-full max-w-[780px] items-center gap-1.5 overflow-x-auto"
      >
        {/* 文件夹面包屑 + 当前层子文件夹 */}
        {showFolderChips ? (
          <>
            {chip(
              t('全部', 'All'),
              breadcrumbPath.length === 0 ? total : null,
              currentFolderId === null,
              () => actions.selectFolder(null),
              'all',
            )}
            {breadcrumbPath.map((crumb, idx) => {
              const isActive = idx === breadcrumbPath.length - 1;
              return (
                <div key={`crumb-${crumb.id}`} className="flex shrink-0 items-center gap-1">
                  <Icon name="chevronRight" className="h-3 w-3 shrink-0 text-ink-300" aria-hidden="true" />
                  {chip(
                    crumb.title,
                    isActive ? selectFolderCardCount(state.db, vaultId, crumb.id) : null,
                    isActive,
                    () => actions.selectFolder(crumb.id),
                    crumb.id,
                  )}
                </div>
              );
            })}
            {childFolders.length > 0 && breadcrumbPath.length > 0 ? (
              <span className="mx-0.5 h-4 w-px shrink-0 bg-line" aria-hidden="true" />
            ) : null}
            {childFolders.map((folder) => {
              const hasChildren = selectChildFolders(state.db, vaultId, folder.id).length > 0;
              return chip(
                folder.title,
                selectFolderCardCount(state.db, vaultId, folder.id),
                false,
                () => actions.selectFolder(folder.id),
                folder.id,
                hasChildren,
              );
            })}
            <button
              type="button"
              onClick={() => actions.openFolderManager(allFolders.length === 0, currentFolderId)}
              aria-label={allFolders.length === 0 ? t('新建文件夹', 'New folder') : t('管理文件夹', 'Manage folders')}
              title={allFolders.length === 0 ? t('新建文件夹', 'New folder') : t('管理或新建文件夹', 'Manage folders')}
              className="press grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-dashed border-line-strong/90 text-ink-400 transition-colors hover:border-accent-300 hover:bg-surface hover:text-accent-700"
            >
              <Icon name="plus" className="h-4 w-4" />
            </button>
          </>
        ) : showInboxAction ? (
          <div className="flex shrink-0 items-center gap-2">
            <span className="inline-flex h-9 items-center gap-1.5 rounded-full bg-amber-50/90 px-3 text-micro font-medium text-amber-800">
              <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
              {t(`${view.inboxCount} 张待归库`, `${view.inboxCount} to file`)}
            </span>
            <button
              type="button"
              onClick={() =>
                actions.openAiSheet({
                  scope: 'vault',
                  initialPrompt: '帮我整理未归类收集箱里的卡片，建议各自归入哪个主库和文件夹',
                  autoSend: true,
                })
              }
              className="press inline-flex h-9 shrink-0 items-center gap-1 rounded-full bg-accent-50 px-3 text-micro font-medium text-accent-700 transition-colors hover:bg-accent-100"
            >
              <Icon name="sparkles" className="h-3.5 w-3.5" />
              {t('AI 整理', 'AI Organize')}
            </button>
          </div>
        ) : null}

        {(showFolderChips || showInboxAction) && (tagFilter || dateFilter) ? (
          <span className="mx-0.5 h-4 w-px shrink-0 bg-line" aria-hidden="true" />
        ) : null}

        {dateFilter ? (
          <button
            type="button"
            onClick={() => actions.setSelectedDateFilter(null)}
            aria-label={t('清除日期聚焦', 'Clear date filter')}
            className="press inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-jade-50 pl-3 pr-2 text-micro font-medium text-jade-800 transition-colors hover:bg-jade-100"
          >
            <Icon name="calendar" className="h-3.5 w-3.5 shrink-0 text-jade-600" />
            <span className="whitespace-nowrap">
              {formatReadableDate(dateFilter, today, lang)}
              <span className="ml-1 font-mono text-[10px] tabular-nums text-jade-600">
                {view.selectedDayCount}
              </span>
            </span>
            <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-jade-100/90 text-jade-700">
              <Icon name="close" className="h-3 w-3" />
            </span>
          </button>
        ) : null}

        {tagFilter ? (
          <span className="inline-flex shrink-0 items-center gap-1" data-tag-filter-bar="">
            <button
              type="button"
              onClick={() => actions.setTagFilter(null)}
              aria-label={t(`清除标签筛选 #${tagFilter}`, `Clear tag #${tagFilter}`)}
              title={t('点击清除标签筛选', 'Tap to clear tag filter')}
              className="press inline-flex h-9 max-w-[11rem] shrink-0 items-center gap-1.5 rounded-xl bg-accent-600 pl-2.5 pr-2 text-caption font-medium text-white shadow-hairline transition-colors hover:bg-accent-700"
            >
              <Icon name="tag" className="h-3.5 w-3.5 shrink-0 opacity-85" />
              <span className="truncate">#{tagFilter}</span>
              <span className="grid h-4 w-4 shrink-0 place-items-center rounded bg-white/15">
                <Icon name="close" className="h-3 w-3" />
              </span>
            </button>
          </span>
        ) : null}
      </div>
    </div>
  );
}
