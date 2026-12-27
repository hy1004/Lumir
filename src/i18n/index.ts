/**
 * 轻量双语国际化的单一真相层（简体中文 zh / English en）。
 *
 * - 缺省始终回落 `'zh'`，保持既有测试、种子库与默认中文体验 100% 一致；
 * - 组件通过 `useI18n()` 拿 `{ lang, isEn, t, tr, viewTypeLabel, setLanguage }`；
 * - 纯函数 `resolveLanguage / tr / viewTypeLabel / formatRelativeTime` 可在 store 与测试中直接调用。
 */

import { useCallback } from 'react';
import { useApp } from '@/app/store';
import type { AppLanguage, Prefs, ViewType } from '@/domain/types';

export type { AppLanguage };

export const LANGUAGE_STORAGE_KEY = 'lumir_language_v1';

export function resolveLanguage(prefs?: Pick<Prefs, 'language'> | null): AppLanguage {
  return prefs?.language === 'en' ? 'en' : 'zh';
}

export function loadStoredLanguage(): AppLanguage | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(LANGUAGE_STORAGE_KEY);
    return raw === 'en' ? 'en' : raw === 'zh' ? 'zh' : null;
  } catch {
    return null;
  }
}

export function saveStoredLanguage(lang: AppLanguage): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, lang);
  } catch {
    // 隐私模式或存储受限时忽略
  }
}

export function tr(lang: AppLanguage, zh: string, en: string): string {
  return lang === 'en' ? en : zh;
}

const VIEW_TYPE_EN: Record<ViewType, string> = {
  board: 'Whiteboard',
  mindmap: 'Mind Map',
  kanban: 'Kanban',
  pdf: 'PDF Reader',
};

const VIEW_TYPE_ZH: Record<ViewType, string> = {
  board: '自由白板',
  mindmap: '思维导图',
  kanban: '多列看板',
  pdf: 'PDF 阅读',
};

export function viewTypeLabel(lang: AppLanguage, type: ViewType): string {
  return lang === 'en' ? VIEW_TYPE_EN[type] : VIEW_TYPE_ZH[type];
}

export function formatRelativeTime(ts: number, lang: AppLanguage): string {
  const diff = Math.max(0, Date.now() - ts);
  if (lang === 'en') {
    if (diff < 60_000) return 'Just now';
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
    if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
    if (diff < 2 * 86_400_000) return 'Yesterday';
    const d = new Date(ts);
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return `${months[d.getMonth()]} ${d.getDate()}`;
  }
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 2 * 86_400_000) return '昨天';
  const d = new Date(ts);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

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
