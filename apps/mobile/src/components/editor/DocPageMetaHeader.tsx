/**
 * 移动端触控友好的页面头区（Notion + Obsidian 融合）：
 * - 页面封面（6 套渐变预设 + 自定义图片 URL，触控可直接点击更换/移除，无 hover 依赖）
 * - 页面 Emoji 图标选择器
 * - 结构化页面属性栏（状态 / 优先级 / 截止日期 / 主库自定义数据库列）
 * - Obsidian 别名（Aliases：参与 [[ 补全与未链接提及自动检测）
 */

import { useState, type ReactNode } from 'react';
import { useApp } from '@/app/store';
import { cn } from '@/components/ui';
import {
  DEFAULT_LIBRARY_PROPERTY_SCHEMA,
  type Card,
  type CardPropertyDef,
  type CardPropertyValue,
  type Library,
} from '@lumir/core/domain/types';
import { useI18n } from '@/i18n';

export const COVER_PRESETS: ReadonlyArray<{ id: string; label: string; gradient: string }> = [
  { id: 'preset:glacier', label: '冰川蓝', gradient: 'linear-gradient(120deg, #e0f2fe 0%, #bae6fd 50%, #f0f9ff 100%)' },
  { id: 'preset:sage', label: '森系玉绿', gradient: 'linear-gradient(120deg, #ecfdf5 0%, #a7f3d0 55%, #f0fdf4 100%)' },
  { id: 'preset:amber', label: '暖纸琥珀', gradient: 'linear-gradient(120deg, #fffbeb 0%, #fde68a 55%, #fef3c7 100%)' },
  { id: 'preset:rose', label: '暮霞玫瑰', gradient: 'linear-gradient(120deg, #fff1f2 0%, #fecdd3 55%, #ffe4e6 100%)' },
  { id: 'preset:violet', label: '烟紫星雾', gradient: 'linear-gradient(120deg, #f5f3ff 0%, #ddd6fe 55%, #ede9fe 100%)' },
  { id: 'preset:midnight', label: '墨夜深空', gradient: 'linear-gradient(120deg, #0f172a 0%, #1e293b 50%, #334155 100%)' },
];

const QUICK_ICONS = ['📝', '💡', '📚', '🧠', '🔬', '📐', '🎯', '⚡', '🌱', '📌', '🔥', '📅', '🗺️', '🧩', '✨', '📎'];

export function resolveCoverStyle(
  cover: string | undefined,
): { backgroundImage?: string; backgroundSize?: string; backgroundPosition?: string } | null {
  if (!cover) return null;
  const preset = COVER_PRESETS.find((p) => p.id === cover);
  if (preset) return { backgroundImage: preset.gradient };
  if (/^(?:https?:\/\/|data:image\/)/i.test(cover)) {
    return {
      backgroundImage: `url("${cover.replace(/"/g, '%22')}")`,
      backgroundSize: 'cover',
      backgroundPosition: 'center',
    };
  }
  return null;
}

export interface DocPageCoverProps {
  card: Card;
  compact?: boolean;
}

export function DocPageCover({ card, compact = false }: DocPageCoverProps) {
  const { actions } = useApp();
  const { t } = useI18n();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [urlDraft, setUrlDraft] = useState('');
  const style = resolveCoverStyle(card.cover);
  if (!style) return null;

  return (
    <div
      style={style}
      className={cn(
        'relative mb-3.5 w-full overflow-hidden rounded-2xl border border-line/60',
        compact ? 'h-24' : 'h-32 sm:h-36',
      )}
    >
      {/* 触控端常驻半透明操作条，无 hover 依赖 */}
      <div className="absolute right-2 top-2 flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => setPickerOpen((v) => !v)}
          className="press rounded-lg bg-surface/85 px-2.5 py-1.5 text-[11.5px] font-medium text-ink-800 shadow-xs backdrop-blur-sm active:bg-surface"
        >
          {t('更换封面', 'Cover')}
        </button>
        <button
          type="button"
          onClick={() => {
            setPickerOpen(false);
            actions.updateCardMeta(card.id, { cover: null });
          }}
          className="press rounded-lg bg-surface/85 px-2.5 py-1.5 text-[11.5px] font-medium text-rose-600 shadow-xs backdrop-blur-sm active:bg-surface"
        >
          {t('移除', 'Remove')}
        </button>
      </div>

      {pickerOpen ? (
        <div className="absolute inset-x-2 top-11 z-30 ml-auto max-w-[280px] rounded-xl border border-line bg-surface p-2.5 shadow-popover">
          <div className="grid grid-cols-3 gap-1.5">
            {COVER_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                title={p.label}
                aria-label={p.label}
                onClick={() => {
                  actions.updateCardMeta(card.id, { cover: p.id });
                  setPickerOpen(false);
                }}
                style={{ backgroundImage: p.gradient }}
                className={cn(
                  'press h-9 rounded-lg border transition',
                  card.cover === p.id ? 'border-accent-600 ring-2 ring-accent-500/40' : 'border-line',
                )}
              />
            ))}
          </div>
          <form
            className="mt-2 flex gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              const clean = urlDraft.trim();
              if (/^https?:\/\//i.test(clean)) {
                actions.updateCardMeta(card.id, { cover: clean });
                setUrlDraft('');
                setPickerOpen(false);
              }
            }}
          >
            <input
              type="url"
              value={urlDraft}
              onChange={(e) => setUrlDraft(e.target.value)}
              placeholder={t('https://… 图片 URL', 'https://… image URL')}
              className="h-8 min-w-0 flex-1 rounded-lg border border-line bg-paper px-2 text-[12px] outline-none focus:border-accent-500"
            />
            <button
              type="submit"
              className="press h-8 shrink-0 rounded-lg bg-ink-950 px-2.5 text-[11.5px] font-medium text-surface"
            >
              {t('应用', 'Set')}
            </button>
          </form>
        </div>
      ) : null}
    </div>
  );
}

export interface DocPageMetaActionsProps {
  card: Card;
  library: Library | undefined;
  showProps: boolean;
  onToggleProps: () => void;
  extraActions?: ReactNode;
}

export function DocPageMetaActions({
  card,
  library: _library,
  showProps,
  onToggleProps,
  extraActions,
}: DocPageMetaActionsProps) {
  const { actions } = useApp();
  const { t } = useI18n();
  const [iconMenuOpen, setIconMenuOpen] = useState(false);

  const propsCount =
    Object.values(card.properties ?? {}).filter((v) =>
      Array.isArray(v) ? v.length > 0 : v !== null && v !== undefined && v !== '',
    ).length + (card.aliases?.length ?? 0);

  return (
    <div className="relative mb-2 flex flex-wrap items-center gap-1.5 text-[12px]">
      {card.icon ? (
        <div className="relative">
          <button
            type="button"
            onClick={() => setIconMenuOpen((v) => !v)}
            title={t('更换或移除页面图标', 'Change or remove page icon')}
            aria-label={t('更换页面图标', 'Change page icon')}
            className="press grid h-10 w-10 place-items-center rounded-xl bg-paper-deep/70 text-[22px] transition active:bg-paper-deep"
          >
            {card.icon}
          </button>
          {iconMenuOpen ? (
            <div className="absolute left-0 top-full z-40 mt-1.5 w-64 rounded-2xl border border-line bg-surface p-2.5 shadow-popover">
              <div className="grid grid-cols-8 gap-1">
                {QUICK_ICONS.map((em) => (
                  <button
                    key={em}
                    type="button"
                    onClick={() => {
                      actions.updateCardMeta(card.id, { icon: em });
                      setIconMenuOpen(false);
                    }}
                    className="press grid h-7 w-7 place-items-center rounded-lg text-[16px] active:bg-paper-deep"
                  >
                    {em}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => {
                  actions.updateCardMeta(card.id, { icon: null });
                  setIconMenuOpen(false);
                }}
                className="press mt-2 min-h-[34px] w-full rounded-lg py-1 text-[12px] font-medium text-rose-600 active:bg-rose-50"
              >
                {t('移除图标', 'Remove icon')}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* 触控端始终可见的轻量触发胶囊，无需 hover */}
      <div className="flex flex-wrap items-center gap-1">
        {!card.icon ? (
          <button
            type="button"
            onClick={() => actions.updateCardMeta(card.id, { icon: '📝' })}
            className="press inline-flex min-h-[28px] items-center rounded-lg px-2 py-0.5 text-[11.5px] text-ink-400 active:bg-paper-deep active:text-ink-800 hover:bg-paper-deep/70 hover:text-ink-700"
          >
            ＋ {t('图标', 'Icon')}
          </button>
        ) : null}
        {!card.cover ? (
          <button
            type="button"
            onClick={() => actions.updateCardMeta(card.id, { cover: 'preset:glacier' })}
            className="press inline-flex min-h-[28px] items-center rounded-lg px-2 py-0.5 text-[11.5px] text-ink-400 active:bg-paper-deep active:text-ink-800 hover:bg-paper-deep/70 hover:text-ink-700"
          >
            ＋ {t('封面', 'Cover')}
          </button>
        ) : null}
        <button
          type="button"
          onClick={onToggleProps}
          className={cn(
            'press inline-flex min-h-[28px] items-center gap-1 rounded-lg px-2 py-0.5 text-[11.5px] transition',
            showProps
              ? 'bg-accent-50 font-medium text-accent-700'
              : 'text-ink-400 active:bg-paper-deep active:text-ink-800 hover:bg-paper-deep/70 hover:text-ink-700',
          )}
        >
          <span>{showProps ? t('收起属性', 'Hide Props') : `＋ ${t('属性/别名', 'Props')}`}</span>
          {!showProps && propsCount > 0 ? (
            <span className="rounded bg-accent-50 px-1 font-mono text-[10px] text-accent-700">
              {propsCount}
            </span>
          ) : null}
        </button>
        {extraActions}
      </div>
    </div>
  );
}

export interface DocPropertiesPanelProps {
  card: Card;
  library: Library | undefined;
}

export function DocPropertiesPanel({ card, library }: DocPropertiesPanelProps) {
  const { actions } = useApp();
  const { t } = useI18n();
  const [aliasInput, setAliasInput] = useState('');

  const schema: CardPropertyDef[] =
    library?.propertySchema && library.propertySchema.length > 0
      ? library.propertySchema
      : [...DEFAULT_LIBRARY_PROPERTY_SCHEMA];

  const updateProp = (key: string, val: CardPropertyValue | null) => {
    actions.updateCardMeta(card.id, { properties: { [key]: val } });
  };

  const aliases = card.aliases ?? [];

  return (
    <div className="mb-4 rounded-2xl border border-line bg-paper/65 px-3.5 py-3 text-[12.5px]">
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        {schema.map((def) => {
          const val = card.properties?.[def.key];
          return (
            <div key={def.key} className="flex items-center gap-2">
              <span className="w-20 shrink-0 truncate text-[12px] text-ink-500">{def.label}</span>
              <div className="min-w-0 flex-1">
                {def.type === 'checkbox' ? (
                  <label className="inline-flex min-h-[36px] items-center">
                    <input
                      type="checkbox"
                      checked={val === true}
                      onChange={(e) => updateProp(def.key, e.target.checked)}
                      className="h-4.5 w-4.5 rounded accent-accent-600"
                    />
                  </label>
                ) : def.type === 'status' || def.type === 'priority' || def.type === 'select' ? (
                  <select
                    value={typeof val === 'string' ? val : ''}
                    onChange={(e) => updateProp(def.key, e.target.value || null)}
                    className="h-9 w-full rounded-lg border border-line bg-surface px-2 text-[12.5px] text-ink-800 outline-none focus:border-accent-500"
                  >
                    <option value="">{t('未设置', 'Empty')}</option>
                    {(
                      def.options ??
                      (def.type === 'status' ? ['待开始', '进行中', '已完成', '已归档'] : ['高', '中', '低'])
                    ).map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                ) : def.type === 'date' ? (
                  <input
                    type="date"
                    value={typeof val === 'string' ? val : ''}
                    onChange={(e) => updateProp(def.key, e.target.value || null)}
                    className="h-9 w-full rounded-lg border border-line bg-surface px-2 font-mono text-[12.5px] text-ink-800 outline-none focus:border-accent-500"
                  />
                ) : def.type === 'number' ? (
                  <input
                    type="number"
                    defaultValue={typeof val === 'number' ? String(val) : ''}
                    key={`${card.id}:${def.key}:${String(val ?? '')}`}
                    onBlur={(e) => {
                      const raw = e.target.value.trim();
                      updateProp(def.key, raw && Number.isFinite(Number(raw)) ? Number(raw) : null);
                    }}
                    placeholder="—"
                    className="h-9 w-full rounded-lg border border-line bg-surface px-2.5 font-mono text-[12.5px] text-ink-800 outline-none focus:border-accent-500"
                  />
                ) : (
                  <input
                    type={def.type === 'url' ? 'url' : 'text'}
                    defaultValue={Array.isArray(val) ? val.join(', ') : typeof val === 'string' ? val : ''}
                    key={`${card.id}:${def.key}:${String(val ?? '')}`}
                    onBlur={(e) => {
                      const raw = e.target.value.trim();
                      if (def.type === 'multi_select') {
                        const arr = raw
                          .split(/[,，]/)
                          .map((s) => s.trim())
                          .filter(Boolean);
                        updateProp(def.key, arr.length > 0 ? arr : null);
                      } else {
                        updateProp(def.key, raw || null);
                      }
                    }}
                    placeholder="—"
                    className="h-9 w-full rounded-lg border border-line bg-surface px-2.5 text-[12.5px] text-ink-800 outline-none focus:border-accent-500"
                  />
                )}
              </div>
            </div>
          );
        })}

        {/* Obsidian 别名（参与 [[ 搜索与未链接提及自动检测） */}
        <div className="flex flex-col gap-1.5 sm:col-span-2 sm:flex-row sm:items-center sm:gap-2">
          <span className="w-20 shrink-0 text-[12px] text-ink-500">{t('别名', 'Aliases')}</span>
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
            {aliases.map((al) => (
              <span
                key={al}
                className="inline-flex min-h-[28px] items-center gap-1 rounded-lg border border-line bg-surface px-2 py-0.5 text-[12px] text-ink-700"
              >
                <span>{al}</span>
                <button
                  type="button"
                  aria-label={t(`移除别名 ${al}`, `Remove alias ${al}`)}
                  onClick={() => actions.updateCardMeta(card.id, { aliases: aliases.filter((a) => a !== al) })}
                  className="ml-0.5 grid h-5 w-5 place-items-center rounded text-ink-400 active:bg-rose-50 active:text-rose-600"
                >
                  ×
                </button>
              </span>
            ))}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const cleaned = aliasInput.trim();
                if (!cleaned || aliases.includes(cleaned)) return;
                actions.updateCardMeta(card.id, { aliases: [...aliases, cleaned] });
                setAliasInput('');
              }}
              className="inline-flex items-center"
            >
              <input
                type="text"
                value={aliasInput}
                onChange={(e) => setAliasInput(e.target.value)}
                placeholder={t('+ 添加别名（回车）', '+ Add alias (Enter)')}
                className="h-8 w-40 rounded-lg border border-dashed border-line bg-surface/60 px-2 text-[12px] text-ink-700 placeholder:text-ink-400 focus:border-accent-500 focus:bg-surface focus:outline-none"
              />
            </form>
          </div>
        </div>
      </div>
    </div>
  );
}
