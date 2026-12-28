/**
 * 轻量双语国际化 React Hook 绑定层。
 * 纯函数与类型定义位于 `@lumir/core/i18n`（双端共享单一真相层）。
 */

import { useCallback } from 'react';
import {
  formatRelativeTime,
  resolveLanguage,
  viewTypeLabel,
  type AppLanguage,
} from '@lumir/core/i18n';
import type { ViewType } from '@lumir/core/domain/types';
import { useApp } from '@/app/store';

export * from '@lumir/core/i18n';

export function useI18n() {
  const { state, actions } = useApp();
  const lang = resolveLanguage(state.db.prefs);
  const isEn = lang === 'en';

  const t = useCallback(
    (zh: string, en: string): string => (lang === 'en' ? en : zh),
    [lang],
  );

  return {
    lang,
    isEn,
    t,
    viewType: (type: ViewType) => viewTypeLabel(lang, type),
    relativeTime: (ts: number) => formatRelativeTime(ts, lang),
    setLanguage: actions.setLanguage,
  };
}
