/**
 * 底部三栏导航（v9）：卡片 / 视图 / 我的。
 *
 * 取代「日志 / ＋随手记 / 库」：采集不再占用一格导航，而是浮在导航上方的全局速记键；
 * 三格全部是**平级的目的地**，各自记住滚动位置（见 app/scrollMemory.ts）。
 *
 * 视觉克制：
 * - 58px + `safe-area-inset-bottom`，和系统手势条留出呼吸；
 * - 只用一个 `border-t`，没有阴影；选中 = 墨色 + 略粗描边，不铺胶囊、不叠底色；
 * - 图标 22px、文字 11px，都在拇指热区内。
 *
 * 何时不渲染（由 AppShell 决定，而不是组件自己隐藏）：
 * 设置页、卡片编辑器、具体视图画布 —— 这些是"二级路由"，底部导航必须让位。
 */

import { useApp } from '@/app/store';
import { TAB_SCROLL_TOP_EVENT, type TabScrollTopDetail } from '@/app/events';
import { Icon, type IconName } from '@/components/Icon';
import { cn } from '@/components/ui';
import { useI18n } from '@/i18n';
import type { AppTab } from '@lumir/core/domain/types';

interface TabSpec {
  tab: AppTab;
  zhLabel: string;
  enLabel: string;
  icon: IconName;
  zhHint: string;
  enHint: string;
}

const TABS: TabSpec[] = [
  { tab: 'cards', zhLabel: '卡片', enLabel: 'Cards', icon: 'cards', zhHint: '卡片：当前库的卡片流', enHint: 'Cards stream' },
  { tab: 'views', zhLabel: '视图', enLabel: 'Views', icon: 'layers', zhHint: '视图：当前库的视图文件与画布', enHint: 'Spatial views' },
  { tab: 'me', zhLabel: '我的', enLabel: 'Me', icon: 'user', zhHint: '我的：每日复盘、热力图与设置', enHint: 'Review and settings' },
];

export function BottomNav() {
  const { view, actions } = useApp();
  const { t } = useI18n();

  const handleTabClick = (tab: AppTab) => {
    // 再点当前 Tab = 回顶（手机上的通用手势）；页面自己记滚动位置，外壳不接管
    if (view.activeTab === tab) {
      window.dispatchEvent(
        new CustomEvent<TabScrollTopDetail>(TAB_SCROLL_TOP_EVENT, { detail: { tab } }),
      );
      return;
    }
    actions.setActiveTab(tab);
  };

  return (
    <nav
      aria-label="主导航"
      data-bottom-nav="true"
      className="relative z-30 shrink-0 border-t border-line-soft/80 bg-surface/88 pb-safe backdrop-blur-2xl saturate-150"
    >
      <div className="mx-auto grid min-h-[58px] max-w-lg grid-cols-3 items-stretch px-2">
        {TABS.map(({ tab, zhLabel, enLabel, icon, zhHint, enHint }) => {
          const active = view.activeTab === tab;
          const badge = tab === 'cards' && view.inboxCount > 0;
          return (
            <button
              key={tab}
              type="button"
              onClick={() => handleTabClick(tab)}
              aria-current={active ? 'page' : undefined}
              aria-label={t(zhHint, enHint)}
              data-tab={tab}
              data-active={active ? 'true' : 'false'}
              className={cn(
                'press relative flex flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 transition-colors',
                active ? 'text-ink-900' : 'text-ink-400 hover:text-ink-700',
              )}
            >
              <span
                className={cn(
                  'relative grid h-7 w-12 place-items-center rounded-full transition-colors duration-200',
                  active && 'bg-black/[0.055]',
                )}
              >
                <Icon name={icon} className="h-[21px] w-[21px]" strokeWidth={active ? 2.1 : 1.7} />
                {badge ? (
                  <span
                    aria-hidden="true"
                    className="absolute right-2.5 top-1 h-1.5 w-1.5 rounded-full bg-amber-500 ring-2 ring-surface"
                  />
                ) : null}
              </span>
              <span className={cn('text-micro tracking-wide', active ? 'font-semibold' : 'font-medium')}>
                {t(zhLabel, enLabel)}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}