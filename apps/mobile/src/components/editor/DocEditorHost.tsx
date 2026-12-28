/**
 * 富文本编辑器入口：把 BlockNote（约 1MB）挡在首屏之外。
 *
 * v8 有两种呈现方式：
 * - `full`：日志流里的全屏白纸编辑器（保留 v6 外壳）；
 * - `peek`：空间视图里的 **Side-Peek 伴随编辑器** —— 平板右侧 44% 分栏，
 *   左侧画布仍然可见；手机是从底部升起、顶部留 48px 画布预览窗口的下拉抽屉，
 *   向下拖动抓手可临时拉低对照画布，松手回弹。
 *
 * BlockNote 仍然懒加载：只有真正打开编辑器才下载 chunk；加载态与失败态沿用 v6 的兜底。
 */

import {
  Component,
  Suspense,
  lazy,
  useEffect,
  useRef,
  useState,
  type ErrorInfo,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { Button, IconButton, cn } from '@/components/ui';
import { isInteractiveCard, isNoteCard } from '@lumir/core/domain/types';
import { InteractiveCardSheet } from './InteractiveCardSheet';

const DocEditorSheet = lazy(() => import('./DocEditorSheet'));

/** 手机 Side-Peek：编辑器顶边距 main 顶部 40px，露出画布预览窗口（v3.2 从 48 压到 40，标题上移）。 */
const PEEK_TOP_GAP = 40;
/** 手机 Side-Peek 下拉关闭阈值（与 Sheet.tsx 对齐）。 */
const PEEK_DISMISS_DISTANCE = 96;
const PEEK_DISMISS_VELOCITY = 0.45;

export interface DocEditorHostProps {
  /**
   * 宿主类型：full 挂在设备框层（全屏）；peek 挂在 main 内（手机顶部 48px 露出画布、
   * 平板右侧分栏让出工作区）。两个实例同时存在，但只有命中当前 editorMode 的那个渲染。
   */
  mode?: 'full' | 'peek';
}

export function DocEditorHost({ mode = 'full' }: DocEditorHostProps) {
  const { state, actions } = useApp();
  const cardId = state.ui.editorCardId;
  const editorMode = state.ui.editorMode;
  const card = cardId
    ? state.db.cards.find((item) => item.id === cardId && item.triageStatus !== 'trashed')
    : undefined;
  const active = Boolean(cardId && card && editorMode === mode);
  const hasHigherOverlay = Boolean(
    state.ui.searchOpen ||
      state.ui.libraryPopover ||
      state.ui.aiSheetOpen ||
      state.ui.share ||
      state.ui.isVaultSheetOpen ||
      state.ui.folderSheet ||
      state.ui.movingCardId ||
      state.ui.movingBulk ||
      state.ui.mountingCardId ||
      state.ui.mountSheetOpen ||
      state.ui.newLibraryOpen ||
      state.ui.newViewOpen ||
      state.ui.renamingItemId ||
      state.ui.captureSheetOpen ||
      state.ui.settingsOpen,
  );

  // 兜底：BlockNote chunk 还在加载 / 加载失败时，Esc 也要能关掉编辑器（外壳在 editorCardId 时直接 return）。
  // 编辑器面板一旦挂载，它会在**捕获阶段**按层处理 Esc 并 preventDefault；
  // 这里必须用冒泡 + defaultPrevented + higher overlay 让位，否则上层弹层 / 图片大图 / 菜单的 Esc 会被抢先关掉整个编辑器。
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || hasHigherOverlay) return;
      event.preventDefault();
      actions.closeEditor();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, actions, hasHigherOverlay]);

  // 卡片可能在编辑器打开期间被删除（删除动作会同步清空 editorCardId，这里再兜一层）
  if (!active || !cardId || !card) return null;

  // 活体交互卡：直接渲染原生交互面板，无需加载 BlockNote
  if (isInteractiveCard(card)) {
    if (mode === 'peek') {
      return (
        <PeekFrame onClose={actions.closeEditor}>
          <InteractiveCardSheet key={cardId} card={card} peek />
        </PeekFrame>
      );
    }
    return <InteractiveCardSheet key={cardId} card={card} />;
  }

  if (!isNoteCard(card)) return null;

  if (mode === 'peek') {
    return (
      <EditorErrorBoundary onClose={actions.closeEditor} peek>
        <PeekFrame onClose={actions.closeEditor}>
          <Suspense fallback={<EditorLoading onClose={actions.closeEditor} peek />}>
            <DocEditorSheet key={cardId} cardId={cardId} peek />
          </Suspense>
        </PeekFrame>
      </EditorErrorBoundary>
    );
  }

  return (
    <EditorErrorBoundary onClose={actions.closeEditor}>
      <Suspense fallback={<EditorLoading onClose={actions.closeEditor} />}>
        <DocEditorSheet key={cardId} cardId={cardId} />
      </Suspense>
    </EditorErrorBoundary>
  );
}

/** Side-Peek 容器：挂在 main 内，平板右侧分栏 / 手机底部下拉抽屉（带可点收起遮罩与下拉关闭手势）。 */
function PeekFrame({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const [pull, setPull] = useState(0);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{
    startY: number;
    lastY: number;
    lastT: number;
    velocity: number;
    pointerId: number;
  } | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);

  const onHandleDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const now = performance.now();
    dragRef.current = {
      startY: event.clientY,
      lastY: event.clientY,
      lastT: now,
      velocity: 0,
      pointerId: event.pointerId,
    };
    setDragging(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onHandleMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const session = dragRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    const now = performance.now();
    const dt = now - session.lastT;
    if (dt > 0) {
      session.velocity = (event.clientY - session.lastY) / dt;
    }
    session.lastY = event.clientY;
    session.lastT = now;
    const host = frameRef.current?.parentElement;
    const hostHeight = host?.clientHeight ?? window.innerHeight ?? 640;
    const dy = Math.max(0, Math.min(hostHeight, event.clientY - session.startY));
    setPull(dy);
  };
  const onHandleEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    const session = dragRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    const shouldDismiss =
      pull >= PEEK_DISMISS_DISTANCE || (session.velocity > PEEK_DISMISS_VELOCITY && pull > 20);
    dragRef.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (event.type === 'pointerup' && shouldDismiss) {
      setPull(0);
      onClose();
      return;
    }
    setPull(0);
  };

  return (
    <>
      <button
        type="button"
        data-peek-backdrop="true"
        aria-label="收起预览"
        onClick={onClose}
        className="animate-fade-in absolute inset-0 z-[69] cursor-default bg-ink-950/20 min-[760px]:hidden"
      />
      <div
        ref={frameRef}
        data-peek-frame="true"
        className={cn(
          'absolute z-[70] flex flex-col overflow-hidden bg-surface',
          // 手机：底部抽屉，顶部留 40px 画布预览窗口；pull 时跟手下拉，过阈值关闭
          'inset-x-0 bottom-0 top-[var(--peek-top)] rounded-t-2xl border-t border-line shadow-sheet',
          // 松手回弹：拖动中跟手，释放后缓动弹回编辑高度
          dragging ? 'transition-none' : 'transition-[top] duration-200 ease-out',
          // 平板：右侧分栏。宽度与 AppFrame 给 main 的 padding-right 完全一致，画布不会被盖住
          'min-[760px]:inset-y-0 min-[760px]:left-auto min-[760px]:right-0 min-[760px]:top-0 min-[760px]:w-[max(44%,360px)] min-[760px]:rounded-none',
          'min-[760px]:border-l min-[760px]:border-t-0 min-[760px]:shadow-[-16px_0_48px_-32px_rgba(31,35,40,0.45)]',
        )}
        style={{ ['--peek-top' as string]: `${PEEK_TOP_GAP + pull}px` }}
      >
        {/* 手机：可下拉抓手（向下拖过阈值收起预览；小幅拖动可对照画布并松手回弹）；平板不需要。 */}
        <div className="flex h-4 shrink-0 items-center justify-center min-[760px]:hidden">
          <div
            onPointerDown={onHandleDown}
            onPointerMove={onHandleMove}
            onPointerUp={onHandleEnd}
            onPointerCancel={onHandleEnd}
            data-peek-grabber="true"
            className="flex h-4 w-28 cursor-grab touch-none items-center justify-center active:cursor-grabbing"
            aria-label="向下拖动收起预览"
            title="向下拖动收起预览"
          >
            <span className="h-1 w-10 rounded-full bg-ink-300" />
          </div>
        </div>
        {/*
          内容层要 relative：DocEditorSheet 根节点是 absolute inset-0，
          没有这个定位祖先它会盖住上面的抓手行（抓手看不见也拖不动）。
        */}
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">{children}</div>
      </div>
    </>
  );
}

function EditorFrame({
  children,
  onClose,
  peek = false,
}: {
  children: ReactNode;
  onClose: () => void;
  peek?: boolean;
}) {
  return (
    <div
      role="dialog"
      aria-modal={peek ? undefined : true}
      aria-label="文档编辑器"
      className={cn('absolute inset-0 flex flex-col bg-surface', peek ? 'z-10' : 'z-[70]')}
    >
      <header
        className={cn(
          'flex shrink-0 items-center gap-1 border-b border-line px-2 pb-2',
          // peek 挂在 main 里（上方已经是真实页面），不再叠 pt-safe 的 12px 安全区
          peek ? 'pt-1' : 'pt-safe',
        )}
      >
        <IconButton label={peek ? '收起编辑' : '关闭编辑器'} onClick={onClose} className="-ml-0.5">
          <Icon name={peek ? 'chevronDown' : 'chevronLeft'} className="h-4 w-4" />
        </IconButton>
        <span className="text-body-lg font-semibold text-ink-900">{peek ? '伴随编辑' : '编辑文档'}</span>
      </header>
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        {children}
      </div>
    </div>
  );
}

function EditorLoading({ onClose, peek = false }: { onClose: () => void; peek?: boolean }) {
  return (
    <EditorFrame onClose={onClose} peek={peek}>
      <div className="grid h-10 w-10 animate-pop-in place-items-center rounded-2xl bg-accent-50 text-accent-600">
        <Icon name="edit" className="h-5 w-5" />
      </div>
      <div>
        <p className="text-body font-medium text-ink-700">正在打开文档编辑器…</p>
        <p data-explain="" className="mt-1 text-caption text-ink-400">
          首次打开会加载编辑器，之后走本地缓存
        </p>
      </div>
      <div className="h-1 w-32 overflow-hidden rounded-full bg-paper-deep">
        <div className="h-full w-1/2 animate-pulse-dot rounded-full bg-accent-500" />
      </div>
    </EditorFrame>
  );
}

interface BoundaryProps {
  children: ReactNode;
  onClose: () => void;
  peek?: boolean;
}

interface BoundaryState {
  error: Error | null;
}

class EditorErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[lumir] 编辑器加载失败：', error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <EditorFrame onClose={this.props.onClose} peek={this.props.peek}>
        <div className="grid h-10 w-10 place-items-center rounded-2xl bg-rose-50 text-rose-600">
          <Icon name="alert" className="h-5 w-5" />
        </div>
        <div>
          <p className="text-body font-medium text-ink-800">编辑器没有加载成功</p>
          <p className="mx-auto mt-1 max-w-[280px] text-caption leading-5 text-ink-400">
            {error.message || '可能是网络中断或浏览器拦截了脚本 chunk。手记内容没有受影响。'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="soft" onClick={() => window.location.reload()}>
            重试
          </Button>
          <Button variant="solid" onClick={this.props.onClose}>
            返回
          </Button>
        </div>
      </EditorFrame>
    );
  }
}