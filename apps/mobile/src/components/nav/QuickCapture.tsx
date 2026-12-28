/**
 * 全局右下角速记浮球：只保留唯一的「＋ 零阻力速记」实体键。
 *
 * 视觉减负：
 * - 移除原本竖向叠放的双浮球，不再在右下角遮挡卡片内容与操作钮；
 * - 晶体 AI 入口统一收敛到顶栏与编辑器头部（且画布与编辑器内随时可达），
 *   右下角永远只属于 0 毫秒离线白纸速记。
 */

import { useApp } from '@/app/store';
import { cn } from '@/components/ui';
import { Icon } from '@/components/Icon';

export function QuickCapture({ visible }: { visible: boolean }) {
  const { actions } = useApp();

  return (
    <div
      className={cn(
        'bottom-above-nav pointer-events-none absolute right-4 z-30 flex items-center sm:right-6',
        'transition-all duration-200 ease-[var(--ease-out-soft)]',
        visible
          ? 'translate-y-0 scale-100 opacity-100'
          : 'translate-y-3 scale-90 opacity-0',
      )}
    >
      <button
        type="button"
        onClick={() => actions.setCaptureSheetOpen(true)}
        aria-label="速记：新建一张卡片"
        title="速记"
        tabIndex={visible ? 0 : -1}
        aria-hidden={visible ? undefined : true}
        data-quick-capture="true"
        data-visible={visible ? 'true' : 'false'}
        className={cn(
          'press grid h-13 w-13 place-items-center rounded-full',
          'bg-ink-900 text-white ring-1 ring-white/12',
          'shadow-[0_12px_28px_-6px_rgba(20,23,27,0.34),0_2px_6px_-1px_rgba(20,23,27,0.16)]',
          'transition-all duration-200 ease-[var(--ease-out-soft)]',
          'hover:bg-ink-800 active:scale-95 active:bg-ink-950',
          visible ? 'pointer-events-auto' : 'pointer-events-none',
        )}
      >
        <Icon name="plus" className="h-6 w-6" strokeWidth={2.2} />
      </button>
    </div>
  );
}
