/**
 * 左缘右滑返回（v9）。
 *
 * 侧栏抽屉的全局边缘手势已经删除；这里只给**二级全屏页**（设置）补一条
 * "从屏幕最左侧往右滑 = 返回"的系统级手感，让 Web / 原生壳里的返回都符合直觉。
 *
 * 为什么不会和内容抢手势：
 * - 只在左缘 28px 内起手才算数（Android / iOS 的系统返回手势也在这个带里，
 *   但这里是 passive 监听、不 preventDefault，系统手势仍然优先）；
 * - 横向位移超过 72px、且明显大于纵向位移才触发，纵向滚动 / 列表拖动不受影响；
 * - 只在该页打开时挂监听，关掉即摘除，不会在卡片流 / 画布上留下隐形热区。
 */

import { useEffect, useRef } from 'react';

export interface EdgeSwipeBackOptions {
  enabled: boolean;
  onBack: () => void;
  /** 起手热区宽度（px） */
  edge?: number;
  /** 触发返回的最小横向位移（px） */
  distance?: number;
}

export function useEdgeSwipeBack({ enabled, onBack, edge = 28, distance = 72 }: EdgeSwipeBackOptions): void {
  // onBack 通常是内联箭头函数：放进 ref，effect 只跟 enabled 绑定
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;
    let start: { x: number; y: number } | null = null;

    const handleStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) {
        start = null;
        return;
      }
      const touch = event.touches[0];
      start = touch.clientX <= edge ? { x: touch.clientX, y: touch.clientY } : null;
    };

    const handleMove = (event: TouchEvent) => {
      if (!start || event.touches.length !== 1) return;
      const touch = event.touches[0];
      const dx = touch.clientX - start.x;
      const dy = Math.abs(touch.clientY - start.y);
      if (dx >= distance && dx > dy * 1.5) {
        start = null;
        onBackRef.current();
      } else if (dy > 56 || dx < -16) {
        // 纵向意图 / 反方向：立刻放弃，不再追这一次触摸
        start = null;
      }
    };

    const handleEnd = () => {
      start = null;
    };

    window.addEventListener('touchstart', handleStart, { passive: true });
    window.addEventListener('touchmove', handleMove, { passive: true });
    window.addEventListener('touchend', handleEnd, { passive: true });
    window.addEventListener('touchcancel', handleEnd, { passive: true });
    return () => {
      window.removeEventListener('touchstart', handleStart);
      window.removeEventListener('touchmove', handleMove);
      window.removeEventListener('touchend', handleEnd);
      window.removeEventListener('touchcancel', handleEnd);
    };
  }, [enabled, edge, distance]);
}