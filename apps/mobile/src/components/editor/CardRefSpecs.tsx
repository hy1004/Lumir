/**
 * P1-4：BlockNote 统一活体卡片引用（移动端触控重构版：双态切换 `cardLink` ↔ `cardEmbed`）。
 *
 * - 编辑态点击 `[[卡片]]` 胶囊：弹出轻量 Bottom Sheet，一键选择：
 *   「打开卡片 / 切换为内嵌预览（或收起）/ 定位到指定章节 / 移除链接」；
 * - 展开态 `CardEmbedBlock`：顶部操作栏常驻显示（无 hover 依赖），支持收起还原为胶囊、打开原卡、内联为章节；
 * - 通过 `EmbedAncestorsContext` 防止 A → B → A 循环递归。
 */

import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { createReactBlockSpec, createReactInlineContentSpec, useBlockNoteEditor } from '@blocknote/react';
import { useAppActions, useAppDb } from '@/app/store';
import { InteractiveWidget } from '@/components/cards/widgets';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';
import {
  blockContainsCardLink,
  extractPartialDoc,
  findBlockById,
  isSameCardRef,
  isStandaloneCardLinkBlock,
  listCardReferenceTargets,
  normalizeCardRefScope,
  plainTextFromDoc,
  type CardRefIdentity,
} from '@lumir/core/domain/richdoc';
import { selectCard, selectCardTags, selectLibrary } from '@lumir/core/domain/selectors';
import { cardLabel, isInteractiveCard, isNoteCard, type CardRefScope, type RichBlock } from '@lumir/core/domain/types';
import { RichText } from './RichText';
import { SectionEditorContext } from './SectionSpecs';

const EmbedAncestorsContext = createContext<ReadonlySet<string>>(new Set());

function toChildPartials(children: readonly RichBlock[] | undefined): Record<string, unknown>[] {
  if (!children?.length) return [];
  return children.map((child) => {
    const nested = toChildPartials(child.children);
    return {
      type: child.type,
      ...(child.props !== undefined ? { props: child.props } : {}),
      ...(child.content !== undefined ? { content: child.content } : {}),
      ...(nested.length > 0 ? { children: nested } : {}),
    };
  });
}

function CardLinkPill({
  cardId,
  fallbackLabel,
  blockId,
  anchorLabel,
  scope,
  getHostState,
  onToggleExpand,
  onUpdateTarget,
}: {
  cardId: string;
  fallbackLabel: string;
  blockId?: string;
  anchorLabel?: string;
  scope?: CardRefScope;
  getHostState?: (hostBlockId?: string) => { standalone: boolean; expandedBelow: boolean };
  onToggleExpand?: (hostBlockId?: string) => void;
  onUpdateTarget?: (next: { blockId: string; anchorLabel: string; scope: CardRefScope }) => void;
}) {
  const { db } = useAppDb();
  const actions = useAppActions();
  const editor = useBlockNoteEditor();
  const rawTarget = selectCard(db, cardId);
  const target = rawTarget && rawTarget.triageStatus !== 'trashed' ? rawTarget : undefined;
  const displayTitle = target ? cardLabel(target) : fallbackLabel || '已删除的卡片';

  const hasPartial = Boolean(blockId?.trim() || anchorLabel?.trim());
  const resolvedScope = normalizeCardRefScope(scope, hasPartial);
  const partialResult =
    target && isNoteCard(target) && hasPartial
      ? extractPartialDoc(target.payload.doc, {
          blockId,
          anchorLabel,
          scope: resolvedScope,
        })
      : null;

  const displayAnchor = hasPartial
    ? (partialResult?.resolvedLabel || anchorLabel || '局部区块')
    : '';
  const jumpBlockId = partialResult?.resolvedBlockId || blockId || undefined;

  const pillRef = useRef<HTMLButtonElement | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [showSectionPicker, setShowSectionPicker] = useState(false);
  const [hostBlockId, setHostBlockId] = useState<string | undefined>(undefined);
  const [hostState, setHostState] = useState<{ standalone: boolean; expandedBelow: boolean }>({
    standalone: true,
    expandedBelow: false,
  });

  useEffect(() => {
    if (!sheetOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setSheetOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [sheetOpen]);

  const targetLib = target ? selectLibrary(db, target.libraryId) : undefined;
  const targetTags = target && sheetOpen ? selectCardTags(target).slice(0, 4) : [];
  const targetSnippet =
    target && sheetOpen
      ? isNoteCard(target)
        ? hasPartial && partialResult
          ? partialResult.found
            ? plainTextFromDoc(partialResult.doc).replace(/\s+/g, ' ').trim().slice(0, 160) || '（该区块暂无正文）'
            : '原区块已变动或移除，点击查看原卡'
          : target.payload.text.replace(/\s+/g, ' ').trim().slice(0, 160)
        : `活体交互卡 · ${target.payload.widgetType}`
      : '';
  const refTargets =
    target && sheetOpen && showSectionPicker && isNoteCard(target)
      ? listCardReferenceTargets(target.payload.doc)
      : [];

  const openSheet = () => {
    const id = pillRef.current?.closest<HTMLElement>('[data-id]')?.getAttribute('data-id') ?? undefined;
    setHostBlockId(id);
    if (getHostState) {
      setHostState(getHostState(id));
    }
    setShowSectionPicker(false);
    setSheetOpen(true);
  };

  const handleRemoveLink = () => {
    setSheetOpen(false);
    const el = pillRef.current;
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
    if (!el || !view) return;
    try {
      const rawPos = view.posAtDOM(el, 0);
      for (const candidate of [rawPos, rawPos - 1, rawPos + 1]) {
        if (candidate < 0 || candidate >= view.state.doc.nodeSize) continue;
        const node = view.state.doc.nodeAt(candidate);
        if (node && node.type?.name === 'cardLink') {
          view.dispatch(view.state.tr.delete(candidate, candidate + node.nodeSize));
          return;
        }
      }
    } catch {
      /* ignore */
    }
  };

  return (
    <span contentEditable={false} className="mx-0.5 inline-flex align-baseline">
      <button
        ref={pillRef}
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          openSheet();
        }}
        className={cn(
          'press inline-flex max-w-[280px] items-center gap-1 rounded-md border px-1.5 py-[1px] align-baseline text-[13px] font-medium leading-snug transition-colors',
          target
            ? 'border-accent-200/90 bg-accent-50/85 text-accent-700 active:bg-accent-100'
            : 'border-line bg-paper-deep text-ink-400 line-through',
        )}
      >
        <Icon name={hasPartial ? 'layers' : 'link'} className="h-3 w-3 shrink-0 opacity-75" />
        <span className="truncate">{displayTitle}</span>
        {displayAnchor ? (
          <>
            <span className="shrink-0 opacity-50">›</span>
            <span className="max-w-[110px] truncate text-accent-800">{displayAnchor}</span>
          </>
        ) : null}
      </button>

      {sheetOpen && typeof document !== 'undefined'
        ? createPortal(
            <div className="fixed inset-0 z-[140] flex flex-col justify-end" data-card-link-sheet="true">
              <button
                type="button"
                aria-label="关闭链接操作"
                onClick={() => setSheetOpen(false)}
                className="animate-mask-in absolute inset-0 cursor-default bg-ink-950/32 backdrop-blur-[1.5px]"
              />

              <div
                role="dialog"
                aria-modal="true"
                aria-label="双链卡片操作"
                className="animate-sheet-up relative z-10 flex max-h-[80dvh] w-full flex-col overflow-hidden rounded-t-2xl border-t border-line bg-surface pb-[max(12px,env(safe-area-inset-bottom))] shadow-sheet sm:mx-auto sm:max-w-[520px]"
              >
                {/* 抓手 */}
                <div className="flex h-5 shrink-0 items-center justify-center">
                  <span className="h-1 w-9 rounded-full bg-ink-200" />
                </div>

                {/* 预览摘要 */}
                <div className="border-b border-line-soft px-4 pb-3 pt-0.5">
                  <div className="flex items-center gap-2 text-[11.5px] text-ink-400">
                    <span className="truncate font-medium text-ink-600">
                      {targetLib ? `${targetLib.icon} ${targetLib.title}` : '📥 未归类'}
                    </span>
                    {target ? null : (
                      <span className="rounded bg-rose-50 px-1.5 py-0.5 text-[10.5px] text-rose-600">
                        已删除
                      </span>
                    )}
                  </div>
                  <p className="mt-1 line-clamp-1 text-[15px] font-semibold text-ink-950">
                    {displayTitle}
                    {displayAnchor ? (
                      <span className="ml-1 font-medium text-accent-700">› {displayAnchor}</span>
                    ) : null}
                  </p>
                  {targetSnippet ? (
                    <p className="mt-1 line-clamp-3 text-[12.5px] leading-relaxed text-ink-600">
                      {targetSnippet}
                    </p>
                  ) : null}
                  {targetTags.length > 0 ? (
                    <div className="mt-2 flex flex-wrap gap-1">
                      {targetTags.map((tag) => (
                        <span
                          key={tag}
                          className="rounded-md bg-accent-50 px-1.5 py-0.5 text-[10.5px] font-medium text-accent-700"
                        >
                          #{tag}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>

                {/* 操作列表（全部 ≥ 44px 热区） */}
                <div className="overflow-y-auto p-2">
                  {!showSectionPicker ? (
                    <div className="flex flex-col gap-0.5">
                      {target ? (
                        <button
                          type="button"
                          onClick={() => {
                            setSheetOpen(false);
                            actions.openEditor(target.id, undefined, {
                              preserveMode: true,
                              focusBlockId: jumpBlockId,
                            });
                          }}
                          className="press flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3.5 text-left text-[14px] font-medium text-ink-900 active:bg-paper-deep"
                        >
                          <Icon name="arrowUpRight" className="h-4.5 w-4.5 shrink-0 text-accent-600" />
                          <span>打开卡片{displayAnchor ? `（定位到「${displayAnchor}」）` : ''}</span>
                        </button>
                      ) : null}

                      {target && onToggleExpand ? (
                        <button
                          type="button"
                          onClick={() => {
                            setSheetOpen(false);
                            onToggleExpand(hostBlockId);
                          }}
                          className="press flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3.5 text-left text-[14px] font-medium text-ink-800 active:bg-paper-deep"
                        >
                          <Icon
                            name={hostState.expandedBelow ? 'shrink' : 'expand'}
                            className="h-4.5 w-4.5 shrink-0 text-accent-600"
                          />
                          <span>
                            {hostState.expandedBelow
                              ? '收起下方内嵌预览'
                              : hostState.standalone
                                ? '切换为内嵌预览'
                                : '在下方展开内嵌预览'}
                          </span>
                        </button>
                      ) : null}

                      {target && isNoteCard(target) && onUpdateTarget ? (
                        <button
                          type="button"
                          onClick={() => setShowSectionPicker(true)}
                          className="press flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3.5 text-left text-[14px] font-medium text-ink-800 active:bg-paper-deep"
                        >
                          <Icon name="layers" className="h-4.5 w-4.5 shrink-0 text-ink-500" />
                          <span className="min-w-0 flex-1">定位到指定章节</span>
                          <Icon name="chevronRight" className="h-4 w-4 shrink-0 text-ink-300" />
                        </button>
                      ) : null}

                      <div className="mx-3 my-1 h-px bg-line-soft" />

                      <button
                        type="button"
                        onClick={handleRemoveLink}
                        className="press flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3.5 text-left text-[14px] font-medium text-rose-600 active:bg-rose-50"
                      >
                        <Icon name="trash" className="h-4.5 w-4.5 shrink-0" />
                        <span>移除链接</span>
                      </button>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-0.5">
                      <button
                        type="button"
                        onClick={() => setShowSectionPicker(false)}
                        className="press mb-1 flex min-h-[40px] items-center gap-1.5 rounded-xl px-2.5 text-[13px] font-medium text-ink-500 active:bg-paper-deep"
                      >
                        <Icon name="chevronLeft" className="h-4 w-4" />
                        <span>返回操作列表</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          onUpdateTarget?.({ blockId: '', anchorLabel: '', scope: 'card' });
                          setSheetOpen(false);
                        }}
                        className={cn(
                          'press flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3.5 text-left text-[13.5px] font-medium',
                          !hasPartial ? 'bg-accent-50 text-accent-700' : 'text-ink-800 active:bg-paper-deep',
                        )}
                      >
                        <Icon name="link" className="h-4 w-4 shrink-0 opacity-75" />
                        <span>整张卡片</span>
                        {!hasPartial ? <Icon name="check" className="ml-auto h-4 w-4" /> : null}
                      </button>

                      {refTargets.length === 0 ? (
                        <p className="px-4 py-4 text-center text-[12.5px] text-ink-400">
                          目标卡片内暂无可选标题或区块
                        </p>
                      ) : (
                        refTargets.map((item) => {
                          const selected = blockId === item.blockId;
                          return (
                            <button
                              key={item.blockId}
                              type="button"
                              onClick={() => {
                                onUpdateTarget?.({
                                  blockId: item.blockId,
                                  anchorLabel: item.label,
                                  scope: item.kind === 'heading' || item.kind === 'section' ? 'section' : 'block',
                                });
                                setSheetOpen(false);
                              }}
                              className={cn(
                                'press flex min-h-[44px] w-full items-center gap-2.5 rounded-xl px-3.5 text-left text-[13.5px]',
                                selected
                                  ? 'bg-accent-50 font-medium text-accent-700'
                                  : 'text-ink-700 active:bg-paper-deep',
                              )}
                            >
                              <span className="shrink-0 rounded bg-paper-deep px-1.5 py-0.5 font-mono text-[10px] text-ink-500">
                                {item.kind === 'heading'
                                  ? `H${item.level ?? 2}`
                                  : item.kind === 'section'
                                    ? '节'
                                    : item.blockType === 'table'
                                      ? '表'
                                      : '块'}
                              </span>
                              <span className="min-w-0 flex-1 truncate">{item.label}</span>
                              {selected ? <Icon name="check" className="h-4 w-4 shrink-0" /> : null}
                            </button>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </span>
  );
}

export const CardLinkInline = createReactInlineContentSpec(
  {
    type: 'cardLink',
    propSchema: {
      cardId: { default: '' },
      label: { default: '' },
      blockId: { default: '' },
      anchorLabel: { default: '' },
      scope: { default: 'card' },
    },
    content: 'none',
  },
  {
    render: ({ inlineContent, editor, updateInlineContent }) => {
      const cardId = String(inlineContent.props.cardId || '').trim();
      const label = String(inlineContent.props.label || '').trim();
      const blockId = String(inlineContent.props.blockId || '').trim();
      const anchorLabel = String(inlineContent.props.anchorLabel || '').trim();
      const scope = normalizeCardRefScope(inlineContent.props.scope, Boolean(blockId || anchorLabel));

      const targetRef: CardRefIdentity = {
        cardId,
        blockId: blockId || undefined,
        anchorLabel: anchorLabel || undefined,
        scope,
      };

      const findHostBlock = (hostBlockId?: string) => {
        const docs = editor.document as unknown as RichBlock[];
        if (hostBlockId) {
          const hit = findBlockById(docs, hostBlockId);
          if (hit) return hit;
        }
        try {
          const cursorBlock = editor.getTextCursorPosition().block as unknown as RichBlock;
          if (cursorBlock?.id) {
            const hit = findBlockById(docs, cursorBlock.id);
            if (hit && blockContainsCardLink(hit.block, targetRef)) return hit;
          }
        } catch {
          /* ignore */
        }
        const matches: { block: RichBlock; parentList: RichBlock[]; index: number }[] = [];
        const walk = (list: RichBlock[]) => {
          for (let i = 0; i < list.length; i += 1) {
            const b = list[i];
            if (blockContainsCardLink(b, targetRef)) {
              matches.push({ block: b, parentList: list, index: i });
            }
            if (b.children?.length) walk(b.children);
          }
        };
        walk(docs);
        return matches.length === 1 ? matches[0] : null;
      };

      const findMatchingEmbedBelow = (hit: { parentList: readonly RichBlock[]; index: number }) => {
        const next = hit.parentList[hit.index + 1];
        if (!next || next.type !== 'cardEmbed') return undefined;
        const nextRef: CardRefIdentity = {
          cardId: String(next.props?.cardId || '').trim(),
          blockId: String(next.props?.blockId || '').trim() || undefined,
          anchorLabel: String(next.props?.anchorLabel || '').trim() || undefined,
          scope: normalizeCardRefScope(
            next.props?.scope,
            Boolean(next.props?.blockId || next.props?.anchorLabel),
          ),
        };
        return isSameCardRef(nextRef, targetRef) ? next : undefined;
      };

      const getHostState = (hostBlockId?: string) => {
        const hit = findHostBlock(hostBlockId);
        if (!hit) return { standalone: true, expandedBelow: false };
        const standalone = isStandaloneCardLinkBlock(hit.block, targetRef);
        const existingBelow = !standalone ? findMatchingEmbedBelow(hit) : undefined;
        const expandedBelow = Boolean(existingBelow && existingBelow.props?.collapsed !== true);
        return { standalone, expandedBelow };
      };

      const handleToggleExpand = (hostBlockId?: string) => {
        try {
          const hit = findHostBlock(hostBlockId);
          const resolvedHostId = hit?.block.id ?? hostBlockId;
          if (!resolvedHostId) return;

          if (hit && isStandaloneCardLinkBlock(hit.block, targetRef)) {
            const hostChildren = toChildPartials(hit.block.children);
            const nextSibling = hit.parentList[hit.index + 1];
            const nextIsSameEmbed =
              nextSibling?.type === 'cardEmbed' &&
              isSameCardRef(
                {
                  cardId: String(nextSibling.props?.cardId || '').trim(),
                  blockId: String(nextSibling.props?.blockId || '').trim() || undefined,
                  anchorLabel: String(nextSibling.props?.anchorLabel || '').trim() || undefined,
                  scope: normalizeCardRefScope(
                    nextSibling.props?.scope,
                    Boolean(nextSibling.props?.blockId || nextSibling.props?.anchorLabel),
                  ),
                },
                targetRef,
              );

            if (nextIsSameEmbed && nextSibling.id && hostChildren.length === 0) {
              const mergedChildren = toChildPartials(nextSibling.children);
              editor.replaceBlocks([resolvedHostId, nextSibling.id], [
                {
                  type: 'cardEmbed' as never,
                  props: {
                    cardId,
                    label,
                    collapsed: false,
                    blockId,
                    anchorLabel,
                    scope,
                  } as never,
                  ...(mergedChildren.length > 0 ? { children: mergedChildren } : {}),
                } as never,
              ]);
              return;
            }

            editor.replaceBlocks([resolvedHostId], [
              {
                type: 'cardEmbed' as never,
                props: {
                  cardId,
                  label,
                  collapsed: false,
                  blockId,
                  anchorLabel,
                  scope,
                } as never,
                ...(hostChildren.length > 0 ? { children: hostChildren } : {}),
              } as never,
            ]);
            return;
          }

          if (hit) {
            const existingBelow = findMatchingEmbedBelow(hit);
            if (existingBelow?.id) {
              if (existingBelow.props?.collapsed === true) {
                editor.updateBlock(existingBelow.id, {
                  props: { collapsed: false } as never,
                });
              } else if (!existingBelow.children?.length) {
                editor.removeBlocks([existingBelow.id]);
              } else {
                editor.updateBlock(existingBelow.id, {
                  props: { collapsed: true } as never,
                });
              }
              return;
            }
          }

          editor.insertBlocks(
            [
              {
                type: 'cardEmbed' as never,
                props: {
                  cardId,
                  label,
                  collapsed: false,
                  blockId,
                  anchorLabel,
                  scope,
                } as never,
              } as never,
            ],
            resolvedHostId,
            'after',
          );
        } catch {
          /* ignore */
        }
      };

      return (
        <CardLinkPill
          cardId={cardId}
          fallbackLabel={label}
          blockId={blockId || undefined}
          anchorLabel={anchorLabel || undefined}
          scope={scope}
          getHostState={getHostState}
          onToggleExpand={handleToggleExpand}
          onUpdateTarget={(next) => {
            updateInlineContent({
              type: 'cardLink',
              props: {
                cardId,
                label,
                blockId: next.blockId,
                anchorLabel: next.anchorLabel,
                scope: next.scope,
              },
            });
          }}
        />
      );
    },
    toExternalHTML: ({ inlineContent }) => {
      const cardId = String(inlineContent.props.cardId || '').trim();
      const label = String(inlineContent.props.label || '').trim();
      const blockId = String(inlineContent.props.blockId || '').trim();
      const anchorLabel = String(inlineContent.props.anchorLabel || '').trim();
      const scope = normalizeCardRefScope(inlineContent.props.scope, Boolean(blockId || anchorLabel));
      const displayLabel = blockId && anchorLabel ? `${label || cardId}#${anchorLabel}` : label || cardId;
      const scopeSuffix = blockId && scope === 'block' ? '~block' : '';
      const markdownRef = blockId
        ? `[[${displayLabel}|card:${cardId}#${blockId}${scopeSuffix}]]`
        : `[[${displayLabel}|card:${cardId}]]`;
      return (
        <span
          data-card-link="true"
          data-card-id={cardId}
          data-label={label}
          data-block-id={blockId}
          data-anchor-label={anchorLabel}
          data-scope={scope}
        >
          {markdownRef}
        </span>
      );
    },
    parse: (element) => {
      if (element.getAttribute('data-card-link') !== 'true') return undefined;
      const cardId = (element.getAttribute('data-card-id') || '').trim();
      if (!cardId) return undefined;
      const blockId = (element.getAttribute('data-block-id') || '').trim();
      const anchorLabel = (element.getAttribute('data-anchor-label') || '').trim();
      const scope = normalizeCardRefScope(element.getAttribute('data-scope'), Boolean(blockId || anchorLabel));
      return {
        cardId,
        label: element.getAttribute('data-label') || '',
        blockId,
        anchorLabel,
        scope,
      };
    },
  },
);

function CardEmbedSurface({
  cardId,
  fallbackLabel,
  blockId,
  anchorLabel,
  scope,
  collapsed,
  onCollapseToPill,
  onInlineToSection,
}: {
  cardId: string;
  fallbackLabel: string;
  blockId?: string;
  anchorLabel?: string;
  scope?: CardRefScope;
  collapsed: boolean;
  onCollapseToPill: () => void;
  onInlineToSection?: () => void;
}) {
  const { db } = useAppDb();
  const actions = useAppActions();
  const ancestors = useContext(EmbedAncestorsContext);
  const rawTarget = selectCard(db, cardId);
  const target = rawTarget && rawTarget.triageStatus !== 'trashed' ? rawTarget : undefined;
  const displayTitle = target ? cardLabel(target) : fallbackLabel || '已删除的卡片';

  const hasPartial = Boolean(blockId?.trim() || anchorLabel?.trim());
  const resolvedScope = normalizeCardRefScope(scope, hasPartial);
  const partialResult =
    target && isNoteCard(target) && hasPartial
      ? extractPartialDoc(target.payload.doc, {
          blockId,
          anchorLabel,
          scope: resolvedScope,
        })
      : null;

  const displayAnchor = hasPartial
    ? (partialResult?.resolvedLabel || anchorLabel || '局部区块')
    : '';
  const jumpBlockId = partialResult?.resolvedBlockId || blockId || undefined;
  const isCycle = ancestors.has(cardId);
  const nextAncestors = new Set(ancestors);
  nextAncestors.add(cardId);

  if (collapsed) {
    return (
      <div contentEditable={false} data-card-embed="true" className="my-1.5">
        <button
          type="button"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onCollapseToPill();
          }}
          className="press inline-flex min-h-[36px] max-w-full items-center gap-1.5 rounded-lg border border-accent-200/90 bg-accent-50/75 px-2.5 py-1 text-[13px] font-medium text-accent-700"
        >
          <Icon name={hasPartial ? 'layers' : 'link'} className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{displayTitle}</span>
          {displayAnchor ? <span className="truncate opacity-75">› {displayAnchor}</span> : null}
          <Icon name="expand" className="ml-0.5 h-3 w-3 shrink-0 opacity-70" />
        </button>
      </div>
    );
  }

  return (
    <div
      contentEditable={false}
      data-card-embed="true"
      className="my-2 overflow-hidden rounded-xl border border-dashed border-accent-300/90 bg-accent-50/25"
    >
      {/* 常驻触控操作栏（零 hover 依赖，按钮热区 ≥ 36px） */}
      <div className="flex items-center gap-1.5 border-b border-accent-200/60 bg-accent-50/55 px-2 py-1.5">
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onCollapseToPill();
          }}
          aria-label="收起为行内链接"
          className="press grid h-9 w-9 shrink-0 place-items-center rounded-lg text-accent-700 active:bg-accent-100"
        >
          <Icon name="shrink" className="h-4 w-4" />
        </button>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1 text-[12.5px] font-semibold text-accent-900">
            <Icon name={hasPartial ? 'layers' : 'link'} className="h-3 w-3 shrink-0 text-accent-600" />
            <span className="truncate">{displayTitle}</span>
          </div>
          {displayAnchor ? (
            <p className="truncate text-[11px] font-medium text-accent-700">› {displayAnchor}</p>
          ) : null}
        </div>

        {target && isNoteCard(target) && onInlineToSection ? (
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onInlineToSection();
            }}
            className="press inline-flex h-9 shrink-0 items-center gap-1 rounded-lg bg-surface/90 px-2.5 text-[11.5px] font-medium text-ink-700 shadow-hairline active:bg-paper-deep"
          >
            内联为章节
          </button>
        ) : null}

        {target ? (
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              actions.openEditor(target.id, undefined, {
                preserveMode: true,
                focusBlockId: jumpBlockId,
              });
            }}
            aria-label="打开原卡"
            className="press grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-surface/90 text-accent-700 shadow-hairline active:bg-accent-100"
          >
            <Icon name="arrowUpRight" className="h-4 w-4" />
          </button>
        ) : null}
      </div>

      {/* 正文预览 */}
      <div className="max-h-[320px] overflow-y-auto px-3.5 py-2.5 text-[13.5px] text-ink-800">
        {!target ? (
          <p className="py-2 text-[12.5px] text-ink-400">原卡片已被删除或移入回收站。</p>
        ) : isCycle ? (
          <p className="py-2 text-[12.5px] text-amber-700">检测到循环嵌套引用，已暂停展开。</p>
        ) : isInteractiveCard(target) ? (
          <InteractiveWidget card={target} />
        ) : isNoteCard(target) ? (
          <EmbedAncestorsContext.Provider value={nextAncestors}>
            {hasPartial && partialResult ? (
              partialResult.found ? (
                <RichText doc={partialResult.doc} />
              ) : (
                <p className="py-2 text-[12.5px] text-ink-400">原区块已变动或移除，可点击右上角查看原卡。</p>
              )
            ) : (
              <RichText doc={target.payload.doc} />
            )}
          </EmbedAncestorsContext.Provider>
        ) : null}
      </div>
    </div>
  );
}

export const CardEmbedBlock = createReactBlockSpec(
  {
    type: 'cardEmbed',
    propSchema: {
      cardId: { default: '' },
      label: { default: '' },
      collapsed: { default: false },
      blockId: { default: '' },
      anchorLabel: { default: '' },
      scope: { default: 'card' },
    },
    content: 'none',
  },
  {
    render: ({ block, editor }) => {
      const sectionActions = useContext(SectionEditorContext);
      const cardId = String(block.props.cardId || '').trim();
      const label = String(block.props.label || '').trim();
      const blockId = String(block.props.blockId || '').trim();
      const anchorLabel = String(block.props.anchorLabel || '').trim();
      const scope = normalizeCardRefScope(block.props.scope, Boolean(blockId || anchorLabel));
      const collapsed = block.props.collapsed === true;

      const handleCollapseToPill = () => {
        try {
          if (collapsed) {
            editor.updateBlock(block.id, { props: { collapsed: false } as never });
            return;
          }
          editor.replaceBlocks([block.id], [
            {
              type: 'paragraph' as never,
              content: [
                {
                  type: 'cardLink',
                  props: {
                    cardId,
                    label,
                    blockId,
                    anchorLabel,
                    scope,
                  },
                } as never,
              ],
            } as never,
          ]);
        } catch {
          editor.updateBlock(block.id, { props: { collapsed: !collapsed } as never });
        }
      };

      return (
        <CardEmbedSurface
          cardId={cardId}
          fallbackLabel={label}
          blockId={blockId || undefined}
          anchorLabel={anchorLabel || undefined}
          scope={scope}
          collapsed={collapsed}
          onCollapseToPill={handleCollapseToPill}
          onInlineToSection={
            sectionActions
              ? () => sectionActions.onInlineCardEmbed(block.id)
              : undefined
          }
        />
      );
    },
    toExternalHTML: ({ block }) => {
      const cardId = String(block.props.cardId || '').trim();
      const label = String(block.props.label || '').trim();
      const blockId = String(block.props.blockId || '').trim();
      const anchorLabel = String(block.props.anchorLabel || '').trim();
      const scope = normalizeCardRefScope(block.props.scope, Boolean(blockId || anchorLabel));
      const displayLabel = blockId && anchorLabel ? `${label || cardId}#${anchorLabel}` : label || cardId;
      const scopeSuffix = blockId && scope === 'block' ? '~block' : '';
      const markdownRef = blockId
        ? `![[${displayLabel}|card:${cardId}#${blockId}${scopeSuffix}]]`
        : `![[${displayLabel}|card:${cardId}]]`;
      return (
        <div
          data-card-embed="true"
          data-card-id={cardId}
          data-label={label}
          data-block-id={blockId}
          data-anchor-label={anchorLabel}
          data-scope={scope}
          data-collapsed={block.props.collapsed ? 'true' : 'false'}
        >
          {markdownRef}
        </div>
      );
    },
    parse: (element) => {
      if (element.getAttribute('data-card-embed') !== 'true') return undefined;
      const cardId = (element.getAttribute('data-card-id') || '').trim();
      if (!cardId) return undefined;
      const blockId = (element.getAttribute('data-block-id') || '').trim();
      const anchorLabel = (element.getAttribute('data-anchor-label') || '').trim();
      const scope = normalizeCardRefScope(element.getAttribute('data-scope'), Boolean(blockId || anchorLabel));
      return {
        cardId,
        label: element.getAttribute('data-label') || '',
        collapsed: element.getAttribute('data-collapsed') === 'true',
        blockId,
        anchorLabel,
        scope,
      };
    },
  },
);
