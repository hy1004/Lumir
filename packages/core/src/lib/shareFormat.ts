/**
 * 纯函数分享 / 导出格式化内核（无 DOM / Tauri / Capacitor 依赖）。
 *
 * 供 @lumir/core（assemble / markdownMirror）及 Desktop / Mobile 双端共享。
 */

import { sanitizeAiPrefsForExport } from '../domain/migrate';
import { markdownFromDoc } from '../domain/richdoc';
import {
  selectBoardSections,
  selectCardsByLibrary,
  selectKanbanColumns,
  selectLibraryViews,
  selectMindmapTree,
  selectUngroupedBoardItems,
  selectViewCards,
  selectViewNodeCards,
  selectViewNodes,
} from '../domain/selectors';
import {
  VIEW_TYPE_LABELS,
  cardLabel,
  type Card,
  type CrystalDb,
  type InteractiveCard,
  type Library,
  type WorkspaceView,
} from '../domain/types';
import { todayKey, toTimestamp } from './date';

const WINDOWS_RESERVED_NAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\s*\.|$)/i;

/** 文件名清洗：去掉 Windows / macOS / Linux 不接受的字符、尾随点号/空格与保留设备名，按 Unicode 码点限长（防孤立代理项），中文原样保留。 */
export function sanitizeFileName(raw: string, fallback = 'lumir'): string {
  const pre = String(raw ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');
  const sliced = Array.from(pre).slice(0, 64).join('');
  const cleaned = sliced.replace(/^[.\s]+|[.\s]+$/g, '');
  if (!cleaned || cleaned === '.' || cleaned === '..' || WINDOWS_RESERVED_NAME_RE.test(cleaned)) {
    return fallback;
  }
  return cleaned;
}

/** 『标题.md』式的安全文件名（不含扩展名）。 */
export function fileNameFor(title: string, extension: string, fallback = 'lumir'): string {
  return `${sanitizeFileName(title, fallback)}.${extension}`;
}

/** 今天：2026-11-20（用于导出文件名与元信息行）。 */
export function exportDateStamp(): string {
  return todayKey();
}

/** 毫秒 → 'YYYY-MM-DD HH:mm'；非法时间回落到当前时刻。 */
export function timestampOf(ms: number | undefined): string {
  const value = typeof ms === 'number' && Number.isFinite(ms) ? ms : Date.now();
  return toTimestamp(new Date(value));
}

// ---------------------------------------------------------------------------
// 卡片：标题 / 纯文本 / Markdown / 交互卡参数摘要
// ---------------------------------------------------------------------------

/**
 * 卡片标题 + 摘要的启发式拆分（与卡片流卡面同一套口径）：
 * 首行有自然停顿（冒号 / 句号 / 问号…）才拆标题与摘要；没有停顿就整行当标题，
 * 不从词中间硬切。
 */
export function cardTitleAndBody(card: Card): { title: string; body: string } {
  if (card.cardType === 'interactive') {
    return { title: card.payload.title || '交互卡', body: interactiveCardSummary(card) };
  }
  const lines = card.payload.text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const first = lines[0] ?? '';
  let title = first;
  let rest = lines.slice(1);
  const sentence = first.match(/^(.{4,30}?)[。！？；;!?：:]\s*/);
  if (sentence?.[1] && sentence[0].length < first.length) {
    title = sentence[1];
    rest = [first.slice(sentence[0].length), ...rest];
  }
  return {
    title: title || cardLabel(card),
    body: rest.join(' ').replace(/\s+/g, ' ').trim(),
  };
}

/** 卡片标题（文件名 / 图片标题 / 列表行用）。 */
export function cardTitleOf(card: Card): string {
  return cardTitleAndBody(card).title;
}

/** 交互卡的一行参数摘要（白板紧凑卡、分享图、导出都用同一句）。 */
export function interactiveCardSummary(card: InteractiveCard): string {
  const state = card.payload.state ?? {};
  if (card.payload.widgetType === 'vram_calculator') {
    const paramsB = state.paramsB ?? 70;
    const contextK = state.contextK ?? 32;
    const batchSize = state.batchSize ?? 16;
    const quant = state.quant ?? 'FP8';
    return `参数 ${paramsB}B · 上下文 ${contextK}K · 并发 ${batchSize} · ${quant}`;
  }
  if (card.payload.widgetType === 'decision_simulator') {
    const weightA = typeof state.weightA === 'number' ? state.weightA : 60;
    const items = card.payload.customConfig?.items?.length ?? 0;
    return `收益权重 ${weightA}% · 成本权重 ${100 - weightA}%${items > 0 ? ` · ${items} 个方案` : ''}`;
  }
  if (card.payload.widgetType === 'weighted_matrix') {
    const dims = card.payload.customConfig?.matrix?.dimensions.length ?? 0;
    const opts = card.payload.customConfig?.matrix?.options.length ?? 0;
    return `多维加权矩阵 · ${dims} 个维度 · ${opts} 个方案`;
  }
  if (card.payload.widgetType === 'formula_calculator') {
    const inputs = card.payload.customConfig?.formula?.inputs.length ?? 0;
    const outputs = card.payload.customConfig?.formula?.outputs.length ?? 0;
    return `参数模拟器 · ${inputs} 个可调参数 · ${outputs} 项输出指标`;
  }
  if (card.payload.widgetType === 'flashcard_deck') {
    const total = card.payload.customConfig?.deck?.cards.length ?? 0;
    const mastered = Object.entries(state).filter(([k, v]) => k.startsWith('fc_') && v === 'known').length;
    return `主动回忆抽认卡 · 已掌握 ${mastered}/${total}`;
  }
  return '活体交互卡';
}

/** 卡片的纯文本投影（「复制文字」/系统分享用）。 */
export function cardPlainText(card: Card): string {
  if (card.cardType === 'interactive') {
    const prompt = card.payload.prompt?.trim();
    return [`${card.payload.title}`, interactiveCardSummary(card), prompt ? `指令：${prompt}` : '']
      .filter(Boolean)
      .join('\n');
  }
  return card.payload.text.trim() || cardLabel(card);
}

/**
 * 单卡 Markdown（复制 / 下载 .md 用）。
 * 正文自身已经以 `# 一级标题` 开头时不再补标题，避免同一行出现两次；
 * 其它情况补一个 `# 标题`，这样导出的 .md 再导入时仍按「# 标题」切成一张卡。
 */
export function cardMarkdown(card: Card): string {
  if (card.cardType === 'interactive') {
    return `# ${card.payload.title || '交互卡'}\n\n> 交互卡 · ${interactiveCardSummary(card)}`;
  }
  const body = (card.payload.md ?? markdownFromDoc(card.payload.doc)).trim();
  if (!body) return `# ${cardTitleOf(card)}`;
  if (/^#\s+\S/.test(body)) return body;
  return `# ${cardTitleOf(card)}\n\n${body}`;
}

/**
 * 视图 / 主库导出里的一张卡：小标题 + 正文（body 保持原 Markdown，交给你用任意
 * Markdown 工具打开；交互卡写成一行参数摘要）。
 * `done`：看板待办列里的完成态（true = 完成，false = 未完成，undefined = 非待办）。
 */
export function cardSectionMarkdown(card: Card, headingLevel: number, done?: boolean): string {
  const level = Math.min(6, Math.max(1, Math.round(headingLevel)));
  const hashes = '#'.repeat(level);
  const mark = done === true ? '✅ ' : done === false ? '☐ ' : '';
  const heading = `${hashes} ${mark}${cardTitleOf(card)}`;
  if (card.cardType === 'interactive') {
    return `${heading}\n\n> 交互卡 · ${interactiveCardSummary(card)}`;
  }
  const body = (card.payload.md ?? markdownFromDoc(card.payload.doc)).trim();
  return body ? `${heading}\n\n${body}` : heading;
}

/**
 * v9：按天导出（「我的」页的「导出今日」）。
 * 与其它导出口径一致：每张卡一个 `# 标题` + 正文，按记录时间正序，方便回看一天；
 * 文件再导入时仍按「# 标题」切卡，不引入新的私有格式。
 */
export function dayMarkdown(dayKey: string, cards: readonly Card[]): string {
  const ordered = [...cards].sort((a, b) => {
    if (a.capturedDate !== b.capturedDate) return a.capturedDate < b.capturedDate ? -1 : 1;
    return a.createdAt - b.createdAt;
  });
  return [
    `# ${dayKey} · ${ordered.length} 张卡片`,
    '',
    `> Lumir · 本地导出 · ${exportDateStamp()}`,
    '',
    ...ordered.map((card) => cardMarkdown(card)),
    '',
  ].join('\n\n');
}

// ---------------------------------------------------------------------------
// 视图导出（导图按分支 / 白板按分区 / 看板按列）
// ---------------------------------------------------------------------------

function libraryLabelOf(db: CrystalDb, libraryId: string): string {
  const library = db.libraries.find((entry) => entry.id === libraryId);
  return library ? `${library.icon} ${library.title}` : '未知主库';
}

function viewMetaLine(db: CrystalDb, view: WorkspaceView, cardCount: number): string {
  return `> ${VIEW_TYPE_LABELS[view.viewType]} · ${libraryLabelOf(db, view.libraryId)} · ${cardCount} 张卡片 · 导出于 ${exportDateStamp()}`;
}

function mindmapExportBlocks(db: CrystalDb, view: WorkspaceView): string[] {
  const tree = selectMindmapTree(db, view.id);
  if (tree.length === 0) {
    return selectViewNodes(db, view.id).length === 0 ? ['_（这个导图还没有分支）_'] : [];
  }
  const blocks: string[] = [];
  for (const node of tree) {
    const level = Math.min(4, 2 + node.depth);
    blocks.push(`${'#'.repeat(level)} ${node.title || '未命名分支'}`);
    for (const { card } of selectViewNodeCards(db, view.id, node.id)) {
      blocks.push(cardSectionMarkdown(card, level + 1));
    }
  }
  return blocks;
}

function boardExportBlocks(db: CrystalDb, view: WorkspaceView): string[] {
  const blocks: string[] = [];
  for (const group of selectBoardSections(db, view.id)) {
    blocks.push(`## ${group.section.title || '未命名分区'}`);
    for (const { card } of group.items) blocks.push(cardSectionMarkdown(card, 3));
  }
  const ungrouped = selectUngroupedBoardItems(db, view.id);
  if (ungrouped.length > 0) {
    blocks.push('## 未分组');
    for (const { card } of ungrouped) blocks.push(cardSectionMarkdown(card, 3));
  }
  if (blocks.length === 0) blocks.push('_（这个白板还没有卡片）_');
  return blocks;
}

function kanbanExportBlocks(db: CrystalDb, view: WorkspaceView): string[] {
  const blocks: string[] = [];
  for (const column of selectKanbanColumns(db, view.id)) {
    const hint = column.todo ? ` · ${column.items.length - column.doneCount} 待办 · ${column.doneCount} 完成` : '';
    blocks.push(`## ${column.key}${hint}`);
    if (column.items.length === 0) {
      blocks.push('_（空列）_');
      continue;
    }
    for (const { item, card } of column.items) {
      const done = column.todo ? typeof item.doneAt === 'number' : undefined;
      blocks.push(cardSectionMarkdown(card, 3, done));
    }
  }
  return blocks;
}

function pdfExportBlocks(db: CrystalDb, view: WorkspaceView): string[] {
  const entries = selectViewCards(db, view.id);
  const byPage = new Map<number, typeof entries>();
  for (const entry of entries) {
    const page = entry.item.page ?? 1;
    const bucket = byPage.get(page);
    if (bucket) bucket.push(entry);
    else byPage.set(page, [entry]);
  }
  const pages = Array.from(byPage.keys()).sort((a, b) => a - b);
  const blocks: string[] = [];
  if (view.config?.pdf) {
    blocks.push(`> 原文件：${view.config.pdf.fileName}（共 ${view.config.pdf.pageCount} 页）`);
  }
  for (const page of pages) {
    blocks.push(`## 第 ${page} 页`);
    for (const { card } of byPage.get(page) ?? []) {
      blocks.push(cardSectionMarkdown(card, 3));
    }
  }
  return blocks;
}

/** 整个视图 → 一份结构化 Markdown（导图按分支缩进 / 白板按分区 / 看板按列 / PDF 按页码）。 */
export function viewMarkdown(db: CrystalDb, view: WorkspaceView): string {
  const cards = selectViewCards(db, view.id);
  const parts = [`# ${view.title}`, '', viewMetaLine(db, view, cards.length)];
  const blocks =
    view.viewType === 'mindmap'
      ? mindmapExportBlocks(db, view)
      : view.viewType === 'board'
        ? boardExportBlocks(db, view)
        : view.viewType === 'pdf'
          ? pdfExportBlocks(db, view)
          : kanbanExportBlocks(db, view);
  if (blocks.length > 0) parts.push('', blocks.join('\n\n'));
  return parts.join('\n').trim();
}

/** 视图大纲（纯文本：复制大纲 / 打印用）。 */
export function viewOutlineText(db: CrystalDb, view: WorkspaceView): string {
  const cards = selectViewCards(db, view.id);
  const lines: string[] = [`「${view.title}」${VIEW_TYPE_LABELS[view.viewType]} · ${cards.length} 张卡片`, ''];
  if (view.viewType === 'mindmap') {
    const tree = selectMindmapTree(db, view.id);
    if (tree.length === 0) lines.push('（还没有分支）');
    for (const node of tree) {
      lines.push(`${'  '.repeat(node.depth)}- ${node.title || '未命名分支'}`);
      for (const { card } of selectViewNodeCards(db, view.id, node.id)) {
        lines.push(`${'  '.repeat(node.depth + 1)}· ${cardTitleOf(card)}`);
      }
    }
  } else if (view.viewType === 'board') {
    const sections = selectBoardSections(db, view.id);
    if (sections.length === 0) lines.push('（还没有分区）');
    for (const group of sections) {
      lines.push(`- 分区：${group.section.title || '未命名分区'}`);
      for (const { card } of group.items) lines.push(`  · ${cardTitleOf(card)}`);
    }
    const ungrouped = selectUngroupedBoardItems(db, view.id);
    if (ungrouped.length > 0) {
      lines.push('- 未分组');
      for (const { card } of ungrouped) lines.push(`  · ${cardTitleOf(card)}`);
    }
  } else if (view.viewType === 'pdf') {
    const entries = selectViewCards(db, view.id);
    if (entries.length === 0) lines.push('（还没有摘录或手写卡片）');
    const byPage = new Map<number, typeof entries>();
    for (const entry of entries) {
      const page = entry.item.page ?? 1;
      const bucket = byPage.get(page);
      if (bucket) bucket.push(entry);
      else byPage.set(page, [entry]);
    }
    for (const page of Array.from(byPage.keys()).sort((a, b) => a - b)) {
      lines.push(`- 第 ${page} 页`);
      for (const { card } of byPage.get(page) ?? []) lines.push(`  · ${cardTitleOf(card)}`);
    }
  } else {
    for (const column of selectKanbanColumns(db, view.id)) {
      const hint = column.todo ? `（${column.items.length} 张 · ${column.doneCount} 完成）` : `（${column.items.length} 张）`;
      lines.push(`- 列：${column.key}${hint}`);
      for (const { item, card } of column.items) {
        const mark = column.todo && typeof item.doneAt === 'number' ? '✓ ' : '';
        lines.push(`  · ${mark}${cardTitleOf(card)}`);
      }
    }
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// 主库导出
// ---------------------------------------------------------------------------

function cardsOfLibraryChronological(db: CrystalDb, libraryId: string): Card[] {
  return selectCardsByLibrary(db, libraryId).slice().sort((a, b) => {
    if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/**
 * 一个主库 → 单文件 Markdown：每张卡以 `# 标题` 分卡（可直接用本应用的
 * 「导入 Markdown」再读回来）。
 */
export function libraryMarkdown(db: CrystalDb, library: Library): string {
  const cards = cardsOfLibraryChronological(db, library.id);
  const head = [
    `> Lumir · 主库「${library.icon} ${library.title}」· ${cards.length} 张卡片 · 导出于 ${exportDateStamp()}`,
    '',
    '',
  ].join('\n');
  return `${head}${cards.map((card) => cardMarkdown(card)).join('\n\n')}\n`.trim();
}

/**
 * 主库子集 JSON：**只含该库的卡片 / 视图 / 视图项**。
 * 这是给"把这个库搬到别处 / 归档"用的子集数据，不是整库备份，
 * 所以文件和 toast 里都写明「不能作为整库备份恢复」，避免误导。
 */
export function librarySubsetJson(db: CrystalDb, library: Library): string {
  const views = selectLibraryViews(db, library.id);
  const viewIds = new Set(views.map((view) => view.id));
  const viewItems = db.viewItems.filter((item) => viewIds.has(item.viewId));
  const cards = cardsOfLibraryChronological(db, library.id);
  const payload = {
    app: 'crystal-pkm',
    kind: 'library-subset',
    note: '单个主库的子集导出：只含该库的卡片、视图与视图项。不是完整备份，不能用「恢复 JSON 备份」整库还原。',
    exportedAt: new Date().toISOString(),
    library,
    views,
    viewItems,
    cards,
  };
  return JSON.stringify(payload, null, 2);
}

/** 主库大纲（卡片标题、按视图分组；打印大纲用）。 */
export function libraryOutlineText(db: CrystalDb, library: Library): string {
  const cards = cardsOfLibraryChronological(db, library.id);
  const views = selectLibraryViews(db, library.id);
  const lines: string[] = [`「${library.icon} ${library.title}」· ${cards.length} 张卡片 · ${views.length} 个视图`, ''];
  for (const view of views) {
    lines.push(`- 视图：${view.title}（${VIEW_TYPE_LABELS[view.viewType]}）`);
    for (const { card } of selectViewCards(db, view.id)) {
      lines.push(`  · ${cardTitleOf(card)}`);
    }
  }
  if (views.length > 0) lines.push('');
  lines.push(`- 全部卡片（${cards.length}）`);
  for (const card of cards) lines.push(`  · ${cardTitleOf(card)}`);
  return lines.join('\n');
}

/** 全库 Markdown（「导出全部 Markdown」用，每张卡一个 `# 标题`）。 */
export function allCardsMarkdown(db: CrystalDb): string {
  const all = db.cards
    .filter((card) => card.triageStatus !== 'trashed')
    .slice()
    .sort((a, b) => (a.createdAt !== b.createdAt ? a.createdAt - b.createdAt : a.id < b.id ? -1 : 1));
  const head = [
    `> Lumir · 全部内容 · ${all.length} 张卡片 · ${db.libraries.length} 个主库 · 导出于 ${exportDateStamp()}`,
    '',
    '',
  ].join('\n');
  return `${head}${all.map((card) => cardMarkdown(card)).join('\n\n')}\n`.trim();
}

// ---------------------------------------------------------------------------
// 完整 JSON 备份 / 可打印 HTML（原生壳文件出口的两种内容）
// ---------------------------------------------------------------------------

/** 完整备份的数据包：结构跟 store.exportData 一致，API Key 置空。 */
export interface BackupPayload {
  app: 'crystal-pkm';
  exportedAt: string;
  data: CrystalDb;
}

/**
 * 构造完整备份数据（不含 API Key）。
 * 原生壳不走 store 的 `<a download>`，由 ShareSheet 用这份数据直接走系统分享文件；
 * Web 端仍调 actions.exportData()，两边产出的 JSON 结构 / 字段一致。
 */
export function buildBackupPayload(db: CrystalDb): BackupPayload {
  const ai = sanitizeAiPrefsForExport(db.prefs.ai);
  return {
    app: 'crystal-pkm',
    exportedAt: new Date().toISOString(),
    data: { ...db, prefs: { ...db.prefs, ai } },
  };
}

export function buildBackupJson(db: CrystalDb): string {
  return JSON.stringify(buildBackupPayload(db), null, 2);
}

/** 完整备份的默认文件名（与 store.exportData 一致）。 */
export function backupFileName(): string {
  return `lumir-backup-${exportDateStamp()}.json`;
}

/** 可打印 HTML 的内容契约：自包含文件，不依赖应用运行。 */
export interface PrintableDocument {
  title: string;
  meta: string;
  body: string;
  watermark?: string;
}

/** 卡片 → 可打印文档（原生壳的「打印 / 存为 PDF」兜底用）。 */
export function cardPrintableDocument(card: Card, libraryTitle: string): PrintableDocument {
  const chars = [...cardPlainText(card).replace(/\s/g, '')].length;
  return {
    title: cardTitleOf(card),
    meta: `创建 ${timestampOf(card.createdAt)} · 修改 ${timestampOf(card.updatedAt)} · ${chars} 字 · ${libraryTitle}`,
    body:
      card.cardType === 'note'
        ? card.payload.text.trim() || cardPlainText(card)
        : [
            interactiveCardSummary(card),
            card.payload.prompt?.trim() ? `生成指令：${card.payload.prompt.trim()}` : '',
          ]
            .filter(Boolean)
            .join('\n'),
  };
}

/** 视图 / 主库大纲 → 可打印文档。 */
export function outlinePrintableDocument(title: string, meta: string, body: string): PrintableDocument {
  return { title, meta, body };
}

const PRINTABLE_WATERMARK = 'Lumir';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** 独立可打印 HTML 的样式：屏幕上也直接是 A4 纸面观感，打印时只去掉内边距。 */
const PRINTABLE_HTML_STYLES = `
:root { color-scheme: light; }
html, body { margin: 0; padding: 0; background: #ffffff; }
body {
  font-family: system-ui, -apple-system, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans SC', sans-serif;
  color: #1F2328;
}
.share-print-doc { max-width: 720px; margin: 0 auto; padding: 36px 28px 96px; }
.share-print-title { margin: 0; font-size: 21pt; line-height: 1.3; font-weight: 700; }
.share-print-meta {
  margin: 6px 0 18px;
  padding-bottom: 10px;
  border-bottom: 1px solid #E4DFD2;
  color: #8C8578;
  font-size: 9pt;
  letter-spacing: 0.02em;
}
.share-print-body { font-size: 10.5pt; line-height: 1.75; white-space: pre-wrap; word-break: break-word; }
.share-print-watermark {
  position: fixed;
  right: 18px;
  bottom: 12px;
  color: #B4AC9C;
  font-size: 9pt;
  letter-spacing: 0.12em;
}
@media print {
  @page { size: A4; margin: 16mm 15mm 20mm; }
  .share-print-doc { max-width: none; padding: 0; }
  .share-print-watermark { position: fixed; right: 15mm; bottom: 9mm; }
}
`;

/**
 * 生成**自包含**的可打印 HTML（内联 `<style>`、`<title>` = 文档名）：
 * 原生壳里 `window.print()` 不可用，把它分享到文件 / 浏览器后即可「打印 / 另存为 PDF」。
 */
export function buildPrintableHtml(document: PrintableDocument): string {
  const title = escapeHtml(document.title);
  const meta = escapeHtml(document.meta);
  const body = escapeHtml(document.body);
  const watermark = escapeHtml(document.watermark ?? PRINTABLE_WATERMARK);
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${title}</title>
<style>${PRINTABLE_HTML_STYLES}</style>
</head>
<body>
<article class="share-print-doc">
  <h1 class="share-print-title">${title}</h1>
  <p class="share-print-meta">${meta}</p>
  <div class="share-print-body">${body}</div>
  <div class="share-print-watermark">${watermark}</div>
</article>
</body>
</html>`;
}

/** 图片体积的友好文案（预览下面那行「1080 × 1350 · 128 KB」）。 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
