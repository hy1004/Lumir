/**
 * 底部弹层（Bottom Sheet）—— v3：可以**跟手下拉关闭**，v3.2 起抓手还能**上拉展开**。
 *
 * 手机上的第二层容器：从底部盖上、遮罩点击关闭、Esc 关闭，内容自己滚动。
 * 它铺满**应用外壳**（手机屏幕 / 桌面演示设备框），不是浏览器视口——
 * 所以外壳必须是 `relative overflow-hidden`。
 *
 * 手感（v3 的核心改动）：
 * - 抓手区域按下即接管指针，面板 `translateY` 跟着手指走（向下带一点阻尼）；
 * - 遮罩透明度随下拉距离同步变淡，你会感到"整层正在退出"；
 * - 松手：位移 > 96px 或速度 > 0.45px/ms → 飞出关闭（200ms，iOS 减速曲线）；
 *   否则 220ms 回弹到原位。拖动中不播入场动画，不然会互相打架。
 * - v3.2：向上拖时面板带阻尼地**长高**（底边贴住屏幕底），拖过 64px 松手 → `onExpand`
 *   （随手记 → 带着草稿进完整编辑器）。向下拖动仍然是关闭，逻辑不回归。
 *
 * 键盘可达性仍然完整：打开记焦点、Tab 在层内循环、Esc 关闭、关闭后焦点还给触发元素。
 */

import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { cn } from './ui';
import { IconButton } from './ui';
import { Icon } from './Icon';

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  '[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/** 关闭判定：拖过这个距离，或甩得比这个速度更快 */
const DISMISS_DISTANCE = 96;
const DISMISS_VELOCITY = 0.45;
/** 上拉展开判定：向上拖过这个距离松手 → onExpand */
const EXPAND_DISTANCE = 64;
/** 上拉跟手阻尼：向上不是"取消"，只给方向反馈，不做 1:1 位移 */
const EXPAND_FOLLOW = 0.55;
/** 上拉最多拖这么高就走不动了 */
const EXPAND_MAX = 132;
/** 回弹 / 飞出的时长 */
const SETTLE_MS = 220;
const FLY_OUT_MS = 200;

/** 模块级打开弹层栈：嵌套 Sheet 时只有最顶层响应 Esc / Tab 焦点循环 */
const openSheetStack: symbol[] = [];

export interface SheetProps {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  subtitle?: ReactNode;
  /** 标题栏右侧动作（替代默认关闭按钮，或与关闭按钮并列，如选库抽屉的「+ 新建」） */
  headerAction?: ReactNode;
  tone?: 'light' | 'dark';
  children: ReactNode;
  /** 底部固定区（按钮等） */
  footer?: ReactNode;
  /** 桌面弹窗尺寸档位（移动端底部抽屉忽略此参数，保留以与桌面组件共享 props） */
  size?: 'sm' | 'md' | 'lg' | 'xl';
  /** 最大高度，默认 88% */
  maxHeight?: string;
  /** 可选最小高度（如选库抽屉的 55%） */
  minHeight?: string;
  /** 自定义层级，默认 z-[80]（高于全屏编辑器 z-[70] 与设置页 z-[75]） */
  zIndexClass?: string;
  ariaLabel?: string;
  /** 无标题的"书写面"形态：不画 header，只留抓手（随手记用） */
  bare?: boolean;
  /** 抓手向上拖过阈值松手时调用（随手记 → 带着草稿进完整编辑器）；不传 = 不支持上拉 */
  onExpand?: () => void;
  /** 兼容测试钩子的可选 data-* 属性 */
  rootAttrs?: Record<string, string>;
  panelAttrs?: Record<string, string>;
  grabberAttrs?: Record<string, string>;
  contentAttrs?: Record<string, string>;
}

export function Sheet({
  open,
  onClose,
  title,
  subtitle,
  headerAction,
  tone = 'light',
  children,
  footer,
  maxHeight = '88%',
  minHeight,
  zIndexClass = 'z-[80]',
  ariaLabel,
  bare = false,
  onExpand,
  rootAttrs,
  panelAttrs,
  grabberAttrs,
  contentAttrs,
}: SheetProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  // onClose 是调用方每次渲染新建的箭头函数：放进 ref，焦点 / 键盘副作用只跟 open 绑定，
  // 否则每敲一个字都会重跑一遍"聚焦 → 还焦点"，输入框会闪。
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // 下拉关闭 / 上拉展开的本地手势状态（只在拖动期间存在）
  const [dragY, setDragY] = useState(0);
  // 上拉展开：不位移面板，而是**长高**（底边贴住屏幕底），跟手更接近 iOS 的 sheet 展开
  const [stretch, setStretch] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [flyingOut, setFlyingOut] = useState(false);
  const dragRef = useRef<{
    startY: number;
    startT: number;
    lastY: number;
    lastT: number;
    velocity: number;
  } | null>(null);
  /** 拖动开始时的面板高度：上拉时用它当基准长高，避免读到被拉伸后的 offsetHeight */
  const baseHeightRef = useRef(520);
  const closeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!open) return;
    const sheetToken = Symbol('sheet');
    openSheetStack.push(sheetToken);
    restoreFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const panel = panelRef.current;
    const focusables = (): HTMLElement[] => {
      if (!panel) return [];
      return Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (element) => element.offsetParent !== null,
      );
    };

    // 子组件可能已经 autoFocus 了输入框；只在焦点不在弹层内时才主动送焦点
    const active = document.activeElement;
    if (!panel?.contains(active)) {
      const first = focusables()[0];
      (first ?? panel)?.focus({ preventScroll: true });
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (openSheetStack[openSheetStack.length - 1] !== sheetToken) return;
      if (event.key === 'Escape') {
        if (event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const list = focusables();
      if (list.length === 0) {
        event.preventDefault();
        panel?.focus({ preventScroll: true });
        return;
      }
      const first = list[0];
      const last = list[list.length - 1];
      const current = document.activeElement;
      if (event.shiftKey && (current === first || current === panel)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && current === last) {
        event.preventDefault();
        first.focus();
      }
    };

    // Capture 阶段优先拦截 Esc：避免先挂载的 App.tsx / 二级页 bubble 监听器把下层整页一起关掉
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      const idx = openSheetStack.lastIndexOf(sheetToken);
      if (idx !== -1) openSheetStack.splice(idx, 1);
      // 关闭后焦点回到打开它的按钮，键盘用户不会"迷路"
      restoreFocusRef.current?.focus?.({ preventScroll: true });
    };
  }, [open]);

  // 关闭 / 重新打开时清掉手势残留
  useEffect(() => {
    if (open) return;
    setDragY(0);
    setStretch(0);
    setDragging(false);
    setFlyingOut(false);
    dragRef.current = null;
  }, [open]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);
    };
  }, []);

  if (!open) return null;
  const dark = tone === 'dark';
  const panelHeight = panelRef.current?.offsetHeight ?? 520;
  const progress = Math.min(dragY / panelHeight, 1);
  /** 上拉展开：拖到阈值后提示语从"继续上拉"变成"松手进入"，给一个到点确认 */
  const expandable = Boolean(onExpand);
  const expandReady = expandable && stretch >= EXPAND_DISTANCE;
  const expandHintVisible = expandable && dragging && stretch > 8;
  const baseHeight = baseHeightRef.current;

  const handleDragStart = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== undefined && event.button > 0) return;
    // 标题栏里可能有操作按钮：从按钮起手必须是点击，不能被拖拽抢走
    if ((event.target as HTMLElement).closest('button, a, input, select, textarea')) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const measured = panelRef.current?.offsetHeight ?? 520;
    baseHeightRef.current = measured;
    dragRef.current = {
      startY: event.clientY,
      startT: performance.now(),
      lastY: event.clientY,
      lastT: performance.now(),
      velocity: 0,
    };
    setDragging(true);
  };

  const handleDragMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const now = performance.now();
    const dt = now - drag.lastT;
    if (dt > 0) {
      // 速度只取向下分量：向上甩不算"关闭"意图
      const dy = event.clientY - drag.lastY;
      drag.velocity = dy / dt;
    }
    drag.lastY = event.clientY;
    drag.lastT = now;
    const raw = event.clientY - drag.startY;
    if (raw > 0) {
      // 向下 1:1 跟手（关闭）
      setStretch(0);
      setDragY(raw);
    } else if (onExpand) {
      // 向上带阻尼地长高（展开预告，不是取消手势）；底边始终贴着屏幕底，不露出后方内容
      setDragY(0);
      setStretch(Math.min(EXPAND_MAX, -raw * EXPAND_FOLLOW));
    } else {
      // 不支持展开的弹层：上拉不做事，避免面板莫名长高
      setDragY(0);
      setStretch(0);
    }
  };

  const handleDragEnd = () => {
    const drag = dragRef.current;
    dragRef.current = null;
    setDragging(false);
    if (!drag) return;
    // 上拉展开优先：向上拖过阈值松手 → 交给外部（随手记 → 带着草稿进完整编辑器）
    if (onExpand && stretch >= EXPAND_DISTANCE) {
      setStretch(0);
      onExpand();
      return;
    }
    setStretch(0);
    const shouldDismiss = dragY > DISMISS_DISTANCE || (drag.velocity > DISMISS_VELOCITY && dragY > 16);
    if (!shouldDismiss) {
      setDragY(0);
      return;
    }
    setFlyingOut(true);
    setDragY(panelHeight + 24);
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      onClose();
    }, FLY_OUT_MS);
  };

  /** pointercancel（系统手势 / 来电打断）：直接回位，不触发关闭也不触发展开 */
  const handleDragCancel = () => {
    dragRef.current = null;
    setDragging(false);
    setDragY(0);
    setStretch(0);
  };

  const panelStyle: CSSProperties = {
    maxHeight,
    ...(minHeight ? { minHeight } : {}),
    // 上拉：面板向上长高（底边不动）；不 `translateY(-x)`，否则底部会露出后方内容
    ...(stretch > 0 ? { height: Math.min(baseHeight + stretch, 2000) } : {}),
    transform: `translateY(${dragY}px)`,
    transition: dragging
      ? 'none'
      : `transform ${flyingOut ? FLY_OUT_MS : SETTLE_MS}ms var(--ease-sheet), height ${SETTLE_MS}ms var(--ease-sheet)`,
  };

  return (
    <div {...rootAttrs} className={cn('absolute inset-0 flex flex-col justify-end', zIndexClass)}>
      <button
        type="button"
        aria-label="关闭"
        onClick={onClose}
        tabIndex={-1}
        style={{ opacity: 1 - progress * 0.85 }}
        className={cn(
          'absolute inset-0 cursor-default bg-ink-950/42 backdrop-blur-[2px]',
          !dragging && !flyingOut && 'animate-mask-in',
        )}
      />
      <div
        {...panelAttrs}
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === 'string' ? title : (ariaLabel ?? '弹层')}
        tabIndex={-1}
        style={panelStyle}
        className={cn(
          'relative z-10 mx-auto flex w-full max-w-lg flex-col overflow-hidden rounded-t-sheet border-t shadow-sheet focus:outline-none',
          dark ? 'border-white/10 bg-ink-900 text-white' : 'border-line/70 bg-surface text-ink-900',
          !dragging && !flyingOut && 'animate-sheet-in',
        )}
      >
        {/* 抓手 + 标题栏：统一可拖拽下拉关闭区（按钮自动避让），下面列表独立滚动不冲突 */}
        <div
          {...grabberAttrs}
          onPointerDown={handleDragStart}
          onPointerMove={handleDragMove}
          onPointerUp={handleDragEnd}
          onPointerCancel={handleDragCancel}
          data-sheet-grabber
          data-expand-ready={expandReady ? 'true' : 'false'}
          className="shrink-0 touch-none"
        >
          <div
            className="relative flex cursor-grab items-center justify-center pb-1 pt-2.5 active:cursor-grabbing"
            aria-hidden="true"
          >
            <div className={cn('h-1 w-9 rounded-full', dark ? 'bg-white/25' : 'bg-ink-200')} />
            {expandHintVisible ? (
              <span
                data-explain=""
                className={cn(
                  'pointer-events-none absolute left-1/2 top-1/2 ml-6 -translate-y-1/2 whitespace-nowrap rounded-full px-2 py-0.5 text-micro font-medium transition-colors',
                  expandReady
                    ? 'bg-accent-50 text-accent-700'
                    : dark
                      ? 'text-white/55'
                      : 'bg-paper-deep/90 text-ink-400',
                )}
              >
                {expandReady ? '松手进入完整编辑器' : '继续上拉 · 进入完整编辑器'}
              </span>
            ) : null}
          </div>

          {!bare && (title || subtitle || headerAction) ? (
            <div
              className={cn(
                'flex shrink-0 items-center justify-between gap-3 px-4 pb-3 pt-1',
                dark ? 'border-b border-white/10' : 'border-b border-line-soft',
              )}
            >
              <div className="min-w-0">
                {title ? (
                  <h2 className={cn('truncate text-headline font-semibold tracking-tight', dark ? 'text-white' : 'text-ink-900')}>
                    {title}
                  </h2>
                ) : null}
                {subtitle ? (
                  <p className={cn('mt-0.5 text-caption', dark ? 'text-white/55' : 'text-ink-400')}>{subtitle}</p>
                ) : null}
              </div>
              {headerAction ? (
                <div className="flex shrink-0 items-center gap-1.5">{headerAction}</div>
              ) : (
                <IconButton label="关闭" onClick={onClose} className={dark ? 'text-white/60 hover:bg-white/10' : undefined}>
                  <Icon name="close" className="h-4 w-4" />
                </IconButton>
              )}
            </div>
          ) : null}
        </div>

        {/* 书写面形态：关闭键收成右上角一个安静的 ×，不抢正文 */}
        {bare ? (
          <IconButton
            label="关闭"
            onClick={onClose}
            className="absolute right-2 top-2 z-20 h-10 w-10 text-ink-300 hover:bg-black/[0.05] hover:text-ink-600"
          >
            <Icon name="close" className="h-4 w-4" />
          </IconButton>
        ) : null}

        <div {...contentAttrs} className="no-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {children}
        </div>
        {footer ? (
          <div className={cn('shrink-0 border-t px-4 py-3', dark ? 'border-white/10' : 'border-line-soft')}>{footer}</div>
        ) : null}
      </div>
    </div>
  );
}