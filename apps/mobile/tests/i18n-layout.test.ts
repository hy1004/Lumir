import { describe, expect, it } from 'vitest';
import { formatRelativeTime, resolveLanguage, tr, viewTypeLabel } from '@/i18n';
import { normalizeDb } from '@lumir/core/domain/migrate';
import { formatMonthDay, formatReadableDate } from '@lumir/core/lib/date';

describe('bilingual i18n helpers & prefs persistence', () => {
  it('resolves language with zh fallback and translates strings/view types', () => {
    expect(resolveLanguage(undefined)).toBe('zh');
    expect(resolveLanguage(null)).toBe('zh');
    expect(resolveLanguage({})).toBe('zh');
    expect(resolveLanguage({ language: 'zh' })).toBe('zh');
    expect(resolveLanguage({ language: 'en' })).toBe('en');

    expect(tr('zh', '起始页', 'Home')).toBe('起始页');
    expect(tr('en', '起始页', 'Home')).toBe('Home');

    expect(viewTypeLabel('zh', 'board')).toBe('自由白板');
    expect(viewTypeLabel('en', 'board')).toBe('Whiteboard');
    expect(viewTypeLabel('en', 'pdf')).toBe('PDF Reader');
  });

  it('formats relative time in zh and en', () => {
    const now = Date.now();
    expect(formatRelativeTime(now - 5_000, 'zh')).toBe('刚刚');
    expect(formatRelativeTime(now - 5_000, 'en')).toBe('Just now');
    expect(formatRelativeTime(now - 5 * 60_000, 'zh')).toBe('5 分钟前');
    expect(formatRelativeTime(now - 5 * 60_000, 'en')).toBe('5m ago');
    expect(formatRelativeTime(now - 3 * 3_600_000, 'zh')).toBe('3 小时前');
    expect(formatRelativeTime(now - 3 * 3_600_000, 'en')).toBe('3h ago');
  });

  it('preserves valid prefs.language in normalizeDb and drops invalid values', () => {
    const dbEn = normalizeDb({
      libraries: [],
      views: [],
      viewItems: [],
      cards: [],
      bindings: [],
      prefs: { language: 'en' },
    });
    expect(dbEn.prefs.language).toBe('en');

    const dbZh = normalizeDb({
      libraries: [],
      views: [],
      viewItems: [],
      cards: [],
      bindings: [],
      prefs: { language: 'zh' },
    });
    expect(dbZh.prefs.language).toBe('zh');

    const dbInvalid = normalizeDb({
      libraries: [],
      views: [],
      viewItems: [],
      cards: [],
      bindings: [],
      prefs: { language: 'fr' },
    });
    expect(dbInvalid.prefs.language).toBeUndefined();
  });

  it('formats dates in Chinese by default and English when lang is en', () => {
    expect(formatMonthDay('2026-12-18')).toBe('12月18日 周五');
    expect(formatMonthDay('2026-12-18', 'zh')).toBe('12月18日 周五');
    expect(formatMonthDay('2026-12-18', 'en')).toBe('Dec 18 Fri');

    expect(formatReadableDate('2026-12-18', '2026-12-18')).toContain('今天');
    expect(formatReadableDate('2026-12-18', '2026-12-18', 'en')).toBe('Today · Dec 18');
    expect(formatReadableDate('2026-12-17', '2026-12-18', 'en')).toBe('Yesterday · Dec 17');
  });
});
