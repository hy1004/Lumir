/**
 * 文件夹弹层（支持嵌套文件夹面包屑浏览 + 视图归属文件夹选择）：
 * - `manage`：新建（支持在当前层级建子文件夹）、重命名、移动至其他父级、删除；
 * - `pick`：把一张或多张卡片放入文件夹；
 * - `pickView`：把空间视图归入文件夹（支持移动到任意嵌套层级或移回根目录）。
 *
 * 手机端采用「面包屑 + 单层目录」浏览，拒绝狭窄的多层树缩进，单手轻松点选。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '@/app/store';
import { Sheet } from '@/components/Sheet';
import { Icon } from '@/components/Icon';
import { IconButton, Input, cn } from '@/components/ui';
import {
  selectCards,
  selectChildFolders,
  selectFolderCardCount,
  selectFolderDescendantIds,
  selectFolderPath,
  selectLibrary,
  selectLibraryFolders,
  selectView,
} from '@lumir/core/domain/selectors';
import { useI18n } from '@/i18n';

const CONFIRM_MS = 3000;

export function FolderSheet() {
  const { state, actions, view } = useApp();
  const { t } = useI18n();
  const sheet = state.ui.folderSheet;
  const open = Boolean(sheet);
  const mode = sheet?.mode ?? 'manage';
  const pickCardIds = sheet?.mode === 'pick' ? sheet.cardIds : [];
  const pickViewId = sheet?.mode === 'pickView' ? sheet.viewId : null;
  const targetView = pickViewId ? selectView(state.db, pickViewId) : null;

  const targetLibraryId =
    sheet?.mode === 'pick'
      ? (selectCards(state.db, pickCardIds)[0]?.libraryId ?? view.currentVaultId)
      : sheet?.mode === 'pickView'
        ? (targetView?.libraryId ?? view.currentVaultId)
        : view.currentVaultId;

  const library = selectLibrary(state.db, targetLibraryId) ?? view.uncategorized;
  const allFolders = useMemo(
    () => selectLibraryFolders(state.db, targetLibraryId),
    [state.db, targetLibraryId],
  );
  const pickedCards = selectCards(state.db, pickCardIds);

  const [browseParentId, setBrowseParentId] = useState<string | null>(null);
  const [actionId, setActionId] = useState<string | null>(null);
  const [movingFolderId, setMovingFolderId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const confirmTimerRef = useRef<number | null>(null);

  const breadcrumb = browseParentId ? selectFolderPath(state.db, targetLibraryId, browseParentId) : [];
  const visibleFolders = selectChildFolders(state.db, targetLibraryId, browseParentId);

  const isSelected = (folderId: string | null) => {
    if (mode === 'pick') {
      return pickedCards.length > 0 && pickedCards.every((card) => (card.folderId ?? null) === folderId);
    }
    if (mode === 'pickView') {
      return Boolean(targetView) && (targetView?.folderId ?? null) === folderId;
    }
    return view.currentFolderId === folderId;
  };

  const clearConfirmTimer = () => {
    if (confirmTimerRef.current !== null) {
      window.clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = null;
    }
  };

  useEffect(() => {
    if (!open) {
      clearConfirmTimer();
      setBrowseParentId(null);
      setActionId(null);
      setMovingFolderId(null);
      setRenamingId(null);
      setTitleDraft('');
      setNewTitle('');
      setCreateOpen(false);
      setConfirmDeleteId(null);
      return;
    }
    if (sheet?.mode === 'manage') {
      setBrowseParentId(sheet.initialParentId ?? null);
      setCreateOpen(Boolean(sheet.create));
    } else if (sheet?.mode === 'pickView' && targetView?.folderId) {
      const parent = allFolders.find((f) => f.id === targetView.folderId)?.parentId ?? null;
      setBrowseParentId(parent);
    } else {
      setBrowseParentId(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sheet]);

  useEffect(() => () => clearConfirmTimer(), []);

  // 如果当前浏览的父文件夹被删掉，自动退回根目录
  useEffect(() => {
    if (browseParentId && !allFolders.some((f) => f.id === browseParentId)) {
      setBrowseParentId(null);
    }
  }, [allFolders, browseParentId]);

  const selectFolder = (folderId: string | null) => {
    if (mode === 'pick') {
      actions.moveCardsToFolder(pickCardIds, folderId);
      return;
    }
    if (mode === 'pickView' && pickViewId) {
      actions.moveViewToFolder(pickViewId, folderId);
      return;
    }
    actions.selectFolder(folderId);
  };

  const submitCreate = () => {
    const trimmed = newTitle.trim();
    if (!trimmed) return;
    actions.createFolder(trimmed, browseParentId);
    setNewTitle('');
    setCreateOpen(false);
  };

  const startRename = (folderId: string, title: string) => {
    setRenamingId(folderId);
    setTitleDraft(title);
    setMovingFolderId(null);
    setActionId(null);
  };

  const submitRename = () => {
    const folderId = renamingId;
    if (!folderId) return;
    const trimmed = titleDraft.trim();
    setRenamingId(null);
    setTitleDraft('');
    if (trimmed) actions.renameFolder(folderId, trimmed);
  };

  const requestDelete = (folderId: string) => {
    if (confirmDeleteId === folderId) {
      clearConfirmTimer();
      setConfirmDeleteId(null);
      setActionId(null);
      actions.deleteFolder(folderId);
      return;
    }
    clearConfirmTimer();
    setConfirmDeleteId(folderId);
    confirmTimerRef.current = window.setTimeout(() => {
      confirmTimerRef.current = null;
      setConfirmDeleteId(null);
    }, CONFIRM_MS);
  };

  const title =
    mode === 'pick'
      ? t('移动到文件夹', 'Move to folder')
      : mode === 'pickView'
        ? t('移动视图到文件夹', 'Move view to folder')
        : t('文件夹', 'Folders');

  const subtitle =
    mode === 'pick'
      ? t(
          `把 ${pickedCards.length} 张卡片放进「${library.title}」的文件夹`,
          `Move ${pickedCards.length} card(s) into "${library.title}"`,
        )
      : mode === 'pickView'
        ? t(
            `将视图「${targetView?.title ?? ''}」归入「${library.title}」的文件夹`,
            `Place "${targetView?.title ?? ''}" inside a folder`,
          )
        : t(
            `${library.title} · 支持多级子文件夹分组`,
            `${library.title} · Nested folders supported`,
          );

  const excludedMoveTargets = movingFolderId
    ? selectFolderDescendantIds(state.db, targetLibraryId, movingFolderId)
    : null;

  return (
    <Sheet open={open} onClose={actions.closeFolderSheet} title={title} subtitle={subtitle} maxHeight="75%">
      <div className="px-4 pb-6 pt-1" data-folder-sheet={mode}>
        {/* 面包屑路径：单手在多级文件夹间上下切换 */}
        {allFolders.length > 0 ? (
          <nav
            aria-label={t('文件夹路径', 'Folder path')}
            className="no-scrollbar mb-2.5 flex items-center gap-1 overflow-x-auto pb-0.5"
          >
            <button
              type="button"
              onClick={() => setBrowseParentId(null)}
              className={cn(
                'press inline-flex h-8 shrink-0 items-center rounded-lg px-2 text-caption font-medium transition-colors',
                browseParentId === null
                  ? 'bg-ink-900 text-white'
                  : 'bg-paper-deep text-ink-600 hover:text-ink-900',
              )}
            >
              {t('根目录', 'Root')}
            </button>
            {breadcrumb.map((crumb, idx) => {
              const current = idx === breadcrumb.length - 1;
              return (
                <div key={crumb.id} className="flex shrink-0 items-center gap-1">
                  <Icon name="chevronRight" className="h-3 w-3 text-ink-300" />
                  <button
                    type="button"
                    onClick={() => setBrowseParentId(crumb.id)}
                    className={cn(
                      'press inline-flex h-8 max-w-[9rem] shrink-0 items-center truncate rounded-lg px-2 text-caption font-medium transition-colors',
                      current
                        ? 'bg-ink-900 text-white'
                        : 'bg-paper-deep text-ink-600 hover:text-ink-900',
                    )}
                  >
                    <span className="truncate">{crumb.title}</span>
                  </button>
                </div>
              );
            })}
          </nav>
        ) : null}

        {mode === 'manage' ? (
          createOpen ? (
            <div className="mb-2 flex items-center gap-1.5 rounded-xl border border-line bg-paper-deep/60 p-1.5">
              <Input
                autoFocus
                value={newTitle}
                onChange={(event) => setNewTitle(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    submitCreate();
                  } else if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    setCreateOpen(false);
                    setNewTitle('');
                  }
                }}
                aria-label={t('新文件夹名称', 'New folder name')}
                placeholder={
                  browseParentId
                    ? t('子文件夹名称', 'Subfolder name')
                    : t('文件夹名称，如：工作 / 阅读', 'Folder name, e.g. Work / Reading')
                }
                className="h-9 text-caption"
              />
              <button
                type="button"
                onClick={submitCreate}
                disabled={!newTitle.trim()}
                className="press inline-flex h-9 shrink-0 items-center gap-1 rounded-lg bg-ink-900 px-3 text-caption font-medium text-white disabled:opacity-30"
              >
                <Icon name="check" className="h-3.5 w-3.5" />
                {t('新建', 'Create')}
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="press mb-2 flex min-h-11 w-full items-center gap-2 rounded-xl border border-dashed border-line-strong px-2.5 text-left text-caption font-medium text-ink-500 transition-colors hover:border-accent-300 hover:text-accent-700"
            >
              <span className="grid h-7 w-7 place-items-center rounded-lg border border-dashed border-line-strong text-ink-400">
                <Icon name="folderPlus" className="h-3.5 w-3.5" />
              </span>
              {browseParentId ? t('在此层级新建子文件夹', 'New subfolder here') : t('新建文件夹', 'New folder')}
            </button>
          )
        ) : (
          <button
            type="button"
            onClick={() => selectFolder(null)}
            aria-pressed={isSelected(null)}
            className={cn(
              'press mb-1 flex min-h-11 w-full items-center gap-2.5 rounded-xl px-2.5 text-left transition-colors',
              isSelected(null) ? 'bg-accent-50/60' : 'hover:bg-black/[0.035]',
            )}
          >
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-paper-deep text-ink-400">
              <Icon name="close" className="h-4 w-4" />
            </span>
            <span className="min-w-0 flex-1 text-body text-ink-700">
              {mode === 'pickView' ? t('不归属文件夹（根目录）', 'No folder (Root)') : t('不放入文件夹', 'No folder')}
            </span>
            {isSelected(null) ? <Icon name="check" className="h-4 w-4 text-accent-600" /> : null}
          </button>
        )}

        {visibleFolders.length === 0 ? (
          <p className="px-2 py-6 text-center text-caption leading-relaxed text-ink-400">
            {browseParentId
              ? t('这个文件夹下还没有子文件夹。', 'No subfolders here yet.')
              : mode === 'manage'
                ? t('还没有文件夹，点上方「新建文件夹」开始分组。', 'No folders yet. Tap "New folder" above.')
                : t('先在卡片页的文件夹栏新建一个。', 'Create a folder from the Cards tab first.')}
          </p>
        ) : (
          <div className="mt-1 divide-y divide-line-soft/80">
            {visibleFolders.map((folder) => {
              const count = selectFolderCardCount(state.db, targetLibraryId, folder.id);
              const subCount = selectChildFolders(state.db, targetLibraryId, folder.id).length;
              const selected = isSelected(folder.id);
              const confirming = confirmDeleteId === folder.id;
              const isMoving = movingFolderId === folder.id;
              return (
                <div key={folder.id}>
                  <div className="flex items-center gap-0.5 py-0.5">
                    <button
                      type="button"
                      onClick={() => selectFolder(folder.id)}
                      aria-pressed={mode !== 'manage' ? selected : undefined}
                      aria-current={mode === 'manage' && selected ? 'true' : undefined}
                      className={cn(
                        'press flex min-h-12 min-w-0 flex-1 items-center gap-2.5 rounded-xl px-2.5 text-left transition-colors',
                        selected ? 'bg-accent-50/60' : 'hover:bg-black/[0.035]',
                      )}
                    >
                      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-paper-deep text-ink-500">
                        <Icon name={subCount > 0 ? 'folderOpen' : 'folder'} className="h-4 w-4" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-body text-ink-800">{folder.title}</span>
                        <span className="block text-micro text-ink-400">
                          {t(`${count} 张卡片`, `${count} cards`)}
                          {subCount > 0 ? t(` · ${subCount} 个子级`, ` · ${subCount} subfolders`) : ''}
                        </span>
                      </span>
                      {selected ? <Icon name="check" className="h-4 w-4 shrink-0 text-accent-600" /> : null}
                    </button>

                    {subCount > 0 || mode === 'manage' ? (
                      <button
                        type="button"
                        onClick={() => {
                          setBrowseParentId(folder.id);
                          setActionId(null);
                          setMovingFolderId(null);
                        }}
                        aria-label={t(`打开「${folder.title}」子层级`, `Open "${folder.title}"`)}
                        className="press grid h-10 w-10 shrink-0 place-items-center rounded-xl text-ink-400 hover:bg-black/[0.05] hover:text-ink-700"
                      >
                        <Icon name="chevronRight" className="h-4 w-4" />
                      </button>
                    ) : null}

                    {mode === 'manage' ? (
                      <button
                        type="button"
                        onClick={() => {
                          setActionId(actionId === folder.id ? null : folder.id);
                          setMovingFolderId(null);
                        }}
                        aria-label={t(`管理文件夹「${folder.title}」`, `Manage "${folder.title}"`)}
                        aria-expanded={actionId === folder.id}
                        className="press grid h-10 w-10 shrink-0 place-items-center rounded-xl text-ink-300 hover:bg-black/[0.05] hover:text-ink-600"
                      >
                        <Icon name="more" className="h-4 w-4" />
                      </button>
                    ) : null}
                  </div>

                  {mode === 'manage' && actionId === folder.id ? (
                    <div className="mb-1.5 flex flex-wrap items-center gap-1 px-2 pt-1">
                      <button
                        type="button"
                        onClick={() => startRename(folder.id, folder.title)}
                        className="press inline-flex h-9 items-center gap-1 rounded-lg px-2.5 text-micro font-medium text-ink-600 hover:bg-black/[0.05]"
                      >
                        <Icon name="edit" className="h-3.5 w-3.5" />
                        {t('重命名', 'Rename')}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setBrowseParentId(folder.id);
                          setActionId(null);
                          setCreateOpen(true);
                        }}
                        className="press inline-flex h-9 items-center gap-1 rounded-lg px-2.5 text-micro font-medium text-ink-600 hover:bg-black/[0.05]"
                      >
                        <Icon name="folderPlus" className="h-3.5 w-3.5" />
                        {t('建子级', 'Subfolder')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setMovingFolderId(isMoving ? null : folder.id)}
                        className="press inline-flex h-9 items-center gap-1 rounded-lg px-2.5 text-micro font-medium text-ink-600 hover:bg-black/[0.05]"
                      >
                        <Icon name="folderMove" className="h-3.5 w-3.5" />
                        {t('移动', 'Move')}
                      </button>
                      <button
                        type="button"
                        onClick={() => requestDelete(folder.id)}
                        aria-label={confirming ? `确认删除文件夹「${folder.title}」` : `删除文件夹「${folder.title}」`}
                        className={cn(
                          'press ml-auto inline-flex h-9 items-center gap-1 rounded-lg px-2.5 text-micro font-medium',
                          confirming
                            ? 'bg-rose-600 text-white'
                            : 'text-ink-400 hover:bg-rose-50 hover:text-rose-600',
                        )}
                      >
                        <Icon name="trash" className="h-3.5 w-3.5" />
                        {confirming ? t('再点确认', 'Confirm') : t('删除', 'Delete')}
                      </button>
                    </div>
                  ) : null}

                  {/* 内联层级选择器：把文件夹移动到根目录或其他非后代文件夹 */}
                  {mode === 'manage' && isMoving && excludedMoveTargets ? (
                    <div className="mb-2 rounded-xl border border-line bg-paper-deep/65 p-2">
                      <p className="mb-1.5 px-1 text-micro font-medium text-ink-500">
                        {t('选择新的上级文件夹：', 'Choose parent folder:')}
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {folder.parentId ? (
                          <button
                            type="button"
                            onClick={() => {
                              actions.moveLibraryFolder(folder.id, null);
                              setMovingFolderId(null);
                              setActionId(null);
                            }}
                            className="press inline-flex h-8 items-center rounded-lg border border-line bg-surface px-2.5 text-micro font-medium text-ink-700 hover:bg-accent-50 hover:text-accent-700"
                          >
                            {t('根目录', 'Root')}
                          </button>
                        ) : null}
                        {allFolders
                          .filter(
                            (candidate) =>
                              candidate.id !== folder.id &&
                              candidate.id !== folder.parentId &&
                              !excludedMoveTargets.has(candidate.id),
                          )
                          .map((candidate) => (
                            <button
                              key={candidate.id}
                              type="button"
                              onClick={() => {
                                actions.moveLibraryFolder(folder.id, candidate.id);
                                setMovingFolderId(null);
                                setActionId(null);
                              }}
                              className="press inline-flex h-8 max-w-[11rem] items-center truncate rounded-lg border border-line bg-surface px-2.5 text-micro font-medium text-ink-700 hover:bg-accent-50 hover:text-accent-700"
                            >
                              <span className="truncate">
                                {selectFolderPath(state.db, targetLibraryId, candidate.id)
                                  .map((p) => p.title)
                                  .join(' / ')}
                              </span>
                            </button>
                          ))}
                      </div>
                    </div>
                  ) : null}

                  {mode === 'manage' && renamingId === folder.id ? (
                    <div className="mb-1.5 flex items-center gap-1 px-2 pt-1">
                      <Input
                        autoFocus
                        value={titleDraft}
                        onChange={(event) => setTitleDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                            event.preventDefault();
                            submitRename();
                          } else if (event.key === 'Escape') {
                            event.preventDefault();
                            event.stopPropagation();
                            setRenamingId(null);
                            setTitleDraft('');
                          }
                        }}
                        aria-label={t(`重命名文件夹「${folder.title}」`, `Rename "${folder.title}"`)}
                        className="h-9 text-caption"
                      />
                      <IconButton
                        label={t('保存文件夹名称', 'Save name')}
                        size="xs"
                        onClick={submitRename}
                        disabled={!titleDraft.trim()}
                      >
                        <Icon name="check" className="h-3.5 w-3.5" />
                      </IconButton>
                      <IconButton
                        label={t('取消重命名', 'Cancel')}
                        size="xs"
                        onClick={() => {
                          setRenamingId(null);
                          setTitleDraft('');
                        }}
                      >
                        <Icon name="close" className="h-3.5 w-3.5" />
                      </IconButton>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}

        <p className="px-2 pt-4 text-micro leading-relaxed text-ink-400">
          {mode === 'pick'
            ? t(
                '点文件夹行直接移入卡片；有子级时点右侧箭头进入下一层。',
                'Tap a folder to move cards; tap the right arrow to browse subfolders.',
              )
            : mode === 'pickView'
              ? t(
                  '将空间视图归类到文件夹中，方便在「视图」页筛选浏览。',
                  'Group views inside folders for easier filtering in the Views tab.',
                )
              : t(
                  '删除文件夹不会删卡片，卡片会保留在库里。',
                  'Deleting a folder keeps all cards in the library.',
                )}
        </p>
      </div>
    </Sheet>
  );
}
