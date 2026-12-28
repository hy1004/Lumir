/**
 * 数据库 AI 自动填充引擎（Database AI Autofill）。
 *
 * 对标 Notion AI Autofill：
 * - 在主库/文件夹数据库表格里一键对多行卡片批量填充属性列（摘要 / 关键词 / 首要待办 / 状态 / 优先级 / 自定义指令）；
 * - 支持远程大模型结构化输出与零密钥本地离线回落；
 * - 产出预览 Diff（before → after），由用户在 UI 确认后单次原子写入（支持 Ctrl+Z 撤销）。
 */

import { selectCardTags } from '../domain/selectors';
import {
  cardLabel,
  isNoteCard,
  type AiPrefs,
  type Card,
  type CardPropertyDef,
  type CardPropertyType,
  type CardPropertyValue,
} from '../domain/types';
import { callProviderChat, isRemoteAiConfigured } from './providers';

export type AiAutofillPresetId =
  | 'summary'
  | 'keywords'
  | 'action_item'
  | 'status'
  | 'priority'
  | 'custom';

export interface AiAutofillPreset {
  id: AiAutofillPresetId;
  label: string;
  labelEn: string;
  description: string;
  descriptionEn: string;
  suggestedType: CardPropertyType;
  suggestedColumnLabel: string;
  instruction: string;
}

export const AI_AUTOFILL_PRESETS: readonly AiAutofillPreset[] = [
  {
    id: 'summary',
    label: '一句话摘要',
    labelEn: 'One-line Summary',
    description: '提炼卡片核心结论（≤ 40 字）',
    descriptionEn: 'Distill core takeaway (<= 40 chars)',
    suggestedType: 'text',
    suggestedColumnLabel: 'AI 摘要',
    instruction: '用一句话概括这张笔记的核心内容或结论（不超过 40 个字，不要引号或前缀）。',
  },
  {
    id: 'keywords',
    label: '核心关键词',
    labelEn: 'Key Topics',
    description: '提取 2-4 个主题关键词',
    descriptionEn: 'Extract 2-4 concise topic tags',
    suggestedType: 'multi_select',
    suggestedColumnLabel: 'AI 关键词',
    instruction: '提取 2 到 4 个最能代表这篇笔记主题的关键词，用英文逗号分隔，不要编号或解释。',
  },
  {
    id: 'action_item',
    label: '首要待办',
    labelEn: 'Next Action',
    description: '抽取最关键的一条可执行下一步',
    descriptionEn: 'Extract the single most urgent next action',
    suggestedType: 'text',
    suggestedColumnLabel: '下一步',
    instruction: '从笔记中提取最值得优先执行的一条下一步行动（不超过 32 个字）；若无明确待办请返回「无明确待办」。',
  },
  {
    id: 'status',
    label: '推断状态',
    labelEn: 'Infer Status',
    description: '根据待办勾选与内容完成度判断状态',
    descriptionEn: 'Infer status from todos and content completeness',
    suggestedType: 'status',
    suggestedColumnLabel: '状态',
    instruction: '判断这张笔记对应的状态，只能返回候选项中的一个精确词。',
  },
  {
    id: 'priority',
    label: '推断优先级',
    labelEn: 'Infer Priority',
    description: '结合紧急度/风险词判断高/中/低',
    descriptionEn: 'Infer urgency/importance level',
    suggestedType: 'priority',
    suggestedColumnLabel: '优先级',
    instruction: '判断这张笔记的优先级，只能返回候选项中的一个精确词。',
  },
  {
    id: 'custom',
    label: '自定义指令',
    labelEn: 'Custom Prompt',
    description: '按你的自然语言规则自动填列',
    descriptionEn: 'Fill using your own prompt instruction',
    suggestedType: 'text',
    suggestedColumnLabel: 'AI 字段',
    instruction: '',
  },
];

export interface AutofillPreviewRow {
  cardId: string;
  cardTitle: string;
  before: CardPropertyValue | undefined;
  after: CardPropertyValue;
  selected: boolean;
  error?: string;
}

function cardTextForAutofill(card: Card): string {
  const title = cardLabel(card);
  const body = isNoteCard(card) ? card.payload.text : card.payload.prompt ?? '';
  return `${title}\n${body}`.trim();
}

function coerceValueForDef(
  rawText: string,
  def: CardPropertyDef,
  fallback: CardPropertyValue,
): CardPropertyValue {
  const clean = rawText
    .replace(/^["'“”`]+|["'“”`]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return fallback;

  if (def.type === 'multi_select') {
    const items = clean
      .split(/[,，、;；\n]+/)
      .map((s) => s.replace(/^[-*#\d.]+\s*/, '').trim())
      .filter(Boolean)
      .slice(0, 5);
    return items.length > 0 ? items : fallback;
  }

  if (def.type === 'status' || def.type === 'priority' || def.type === 'select') {
    const opts =
      def.options && def.options.length > 0
        ? def.options
        : def.type === 'status'
          ? ['待开始', '进行中', '已完成', '已归档']
          : def.type === 'priority'
            ? ['高', '中', '低']
            : [];
    if (opts.length > 0) {
      const exact = opts.find((o) => o === clean);
      if (exact) return exact;
      const partial = opts.find((o) => clean.includes(o) || o.includes(clean));
      if (partial) return partial;
      return fallback;
    }
    return clean.slice(0, 24);
  }

  if (def.type === 'checkbox') {
    return /^(true|yes|1|是|已完成|done)$/i.test(clean);
  }

  if (def.type === 'number') {
    const m = clean.match(/-?\d+(?:\.\d+)?/);
    return m ? Number(m[0]) : fallback;
  }

  if (def.type === 'date') {
    const m = clean.match(/\d{4}-\d{2}-\d{2}/);
    return m ? m[0] : fallback;
  }

  return clean.slice(0, 120);
}

/** 零密钥本地离线填充器：确保任何列类型都能立刻产出合法、可用的候选值。 */
export function runLocalPropertyAutofill(
  card: Card,
  targetDef: CardPropertyDef,
  preset: AiAutofillPresetId,
): CardPropertyValue {
  const title = cardLabel(card).trim();
  const body = isNoteCard(card) ? card.payload.text.trim() : '';
  const md = isNoteCard(card) ? (card.payload.md ?? '') : '';
  const full = `${title}\n${body}`;
  const lines = body
    .split('\n')
    .map((l) => l.replace(/^[-*#>\s\[\]xX]+/, '').trim())
    .filter((l) => l.length >= 2 && l !== title);

  if (preset === 'keywords' || targetDef.type === 'multi_select') {
    const existingTags = selectCardTags(card).map((t) => t.split('/').pop() || t);
    const terms = new Set<string>(existingTags.slice(0, 3));
    if (terms.size < 3) {
      const matches = full.match(/[A-Za-z][A-Za-z0-9+-]{2,16}|[\u4e00-\u9fff]{2,4}/g) ?? [];
      for (const m of matches) {
        if (terms.size >= 3) break;
        if (/^(的|是|在|和|与|需要|可以|一个|这个|我们|如何)$/.test(m)) continue;
        terms.add(m);
      }
    }
    return [...terms].slice(0, 4);
  }

  if (preset === 'action_item') {
    const todoMatch = md.match(/-\s*\[\s\]\s*(.+)/);
    if (todoMatch?.[1]) return todoMatch[1].trim().slice(0, 40);
    const actionLine = lines.find((l) =>
      /(需要|待办|计划|准备|完成|确认|验证|跟进|修复|补充|todo)/i.test(l),
    );
    return actionLine ? actionLine.slice(0, 36) : '无明确待办';
  }

  if (preset === 'status' || targetDef.type === 'status') {
    const opts = targetDef.options?.length ? targetDef.options : ['待开始', '进行中', '已完成', '已归档'];
    const openTodos = (md.match(/-\s*\[\s\]/g) ?? []).length;
    const doneTodos = (md.match(/-\s*\[[xX]\]/g) ?? []).length;
    if (doneTodos > 0 && openTodos === 0 && opts.includes('已完成')) return '已完成';
    if (openTodos > 0 && opts.includes('进行中')) return '进行中';
    if (/(已完成|已发布|已上线|结论)/.test(full) && opts.includes('已完成')) return '已完成';
    if (/(草稿|待开始|想法|计划)/.test(full) && opts.includes('待开始')) return '待开始';
    return opts.includes('进行中') ? '进行中' : opts[0];
  }

  if (preset === 'priority' || targetDef.type === 'priority') {
    const opts = targetDef.options?.length ? targetDef.options : ['高', '中', '低'];
    if (/(紧急|重要|阻塞|高优|立刻|马上|p0|p1|urgent|critical|blocker)/i.test(full) && opts.includes('高')) {
      return '高';
    }
    if (/(以后|备选|低优|可选|p3|later|nice to have)/i.test(full) && opts.includes('低')) {
      return '低';
    }
    return opts.includes('中') ? '中' : opts[0];
  }

  if (targetDef.type === 'checkbox') {
    const openTodos = (md.match(/-\s*\[\s\]/g) ?? []).length;
    const doneTodos = (md.match(/-\s*\[[xX]\]/g) ?? []).length;
    return doneTodos > 0 && openTodos === 0;
  }

  if (targetDef.type === 'number') {
    const m = full.match(/\b(\d{1,5})\b/);
    return m ? Number(m[1]) : 0;
  }

  if (targetDef.type === 'date') {
    const m = full.match(/\b(\d{4}-\d{2}-\d{2})\b/);
    return m ? m[1] : card.capturedDate.slice(0, 10);
  }

  // 默认 text / summary
  const summary = lines[0] || title;
  return summary.slice(0, 42);
}

export async function runCardPropertyAutofill(
  card: Card,
  targetDef: CardPropertyDef,
  preset: AiAutofillPresetId,
  customPrompt: string,
  settings: AiPrefs,
  opts: { fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<{ value: CardPropertyValue; usedRemote: boolean; warning?: string }> {
  const localFallback = runLocalPropertyAutofill(card, targetDef, preset);
  if (!isRemoteAiConfigured(settings)) {
    return { value: localFallback, usedRemote: false };
  }

  const presetDef = AI_AUTOFILL_PRESETS.find((p) => p.id === preset);
  const taskInstruction =
    preset === 'custom'
      ? customPrompt.trim() || '提炼该笔记最适合填入当前字段的值。'
      : presetDef?.instruction || '提炼该笔记最适合填入当前字段的值。';

  const optionsHint =
    (targetDef.type === 'status' || targetDef.type === 'priority' || targetDef.type === 'select') &&
    targetDef.options?.length
      ? `\n合法候选项（必须原样返回其中一个）：${targetDef.options.join(' / ')}`
      : '';

  const typeHint =
    targetDef.type === 'multi_select'
      ? '输出格式：用英文逗号分隔的简短词组'
      : targetDef.type === 'checkbox'
        ? '输出格式：只输出 true 或 false'
        : targetDef.type === 'number'
          ? '输出格式：只输出一个纯数字'
          : targetDef.type === 'date'
            ? '输出格式：YYYY-MM-DD'
            : '输出格式：只输出最终字段值本身，不要解释、前缀或引号';

  try {
    const res = await callProviderChat({
      settings,
      messages: [
        {
          role: 'system',
          content: `你是知识库数据库字段自动填充助手。目标列名：「${targetDef.label}」（类型：${targetDef.type}）。${typeHint}${optionsHint}`,
        },
        {
          role: 'user',
          content: `任务：${taskInstruction}\n\n卡片内容：\n${cardTextForAutofill(card).slice(0, 2200)}`,
        },
      ],
      temperature: 0.2,
      maxTokens: 160,
      stream: false,
      signal: opts.signal,
      fetchImpl: opts.fetchImpl,
    });
    const coerced = coerceValueForDef(res.content, targetDef, localFallback);
    return { value: coerced, usedRemote: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { value: localFallback, usedRemote: false, warning: msg };
  }
}

function isPropertyEmpty(value: CardPropertyValue | undefined): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

export async function runBatchAutofill(
  cards: readonly Card[],
  targetDef: CardPropertyDef,
  preset: AiAutofillPresetId,
  customPrompt: string,
  settings: AiPrefs,
  opts: {
    onlyEmpty?: boolean;
    onProgress?: (done: number, total: number) => void;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
    concurrency?: number;
  } = {},
): Promise<{ rows: AutofillPreviewRow[]; usedRemote: boolean; warning?: string }> {
  const onlyEmpty = opts.onlyEmpty !== false;
  const targets = onlyEmpty
    ? cards.filter((c) => isPropertyEmpty(c.properties?.[targetDef.key]))
    : [...cards];

  const rows: AutofillPreviewRow[] = new Array(targets.length);
  const concurrency = Math.max(1, Math.min(5, opts.concurrency ?? 3));
  let nextIdx = 0;
  let done = 0;
  let usedRemote = false;
  let warning: string | undefined;

  const worker = async () => {
    while (nextIdx < targets.length) {
      if (opts.signal?.aborted) break;
      const myIdx = nextIdx;
      nextIdx += 1;
      const card = targets[myIdx];
      const before = card.properties?.[targetDef.key];
      const res = await runCardPropertyAutofill(
        card,
        targetDef,
        preset,
        customPrompt,
        settings,
        { fetchImpl: opts.fetchImpl, signal: opts.signal },
      );
      if (res.usedRemote) usedRemote = true;
      if (res.warning && !warning) warning = res.warning;
      rows[myIdx] = {
        cardId: card.id,
        cardTitle: cardLabel(card),
        before,
        after: res.value,
        selected: true,
      };
      done += 1;
      opts.onProgress?.(done, targets.length);
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, () => worker()));
  return {
    rows: rows.filter(Boolean),
    usedRemote,
    ...(warning ? { warning } : {}),
  };
}
