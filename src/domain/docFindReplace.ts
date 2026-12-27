/**
 * 纯领域层：文档内查找与替换引擎（支持大小写敏感、正则、单处替换与全部替换）。
 *
 * 严格保留 RichInline 的样式（粗体 / 斜体 / 高亮 / 颜色）、`cardLink` 双链、`inlineMath` 公式
 * 以及全部自定义块结构（callout / status / toc / ink / math / cardEmbed）。
 */

import { blockPlainText } from './richdoc';
import type { RichBlock, RichInline, RichTableCell } from './types';

export interface DocFindOptions {
  caseSensitive?: boolean;
  useRegex?: boolean;
}

export interface DocFindMatch {
  blockId: string;
  /** 该匹配在当前块内的 0-based 序号 */
  occurrenceIndex: number;
  /** 在 blockPlainText 结果中的起止偏移 */
  start: number;
  end: number;
  /** 供 UI 预览的上下文片段 */
  preview: string;
}

const MAX_REGEX_LENGTH = 200;

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function buildFindMatcher(
  query: string,
  opts: DocFindOptions = {},
): { regex: RegExp | null; error?: string } {
  const raw = opts.useRegex ? query : query;
  if (!raw) return { regex: null };
  if (opts.useRegex && raw.length > MAX_REGEX_LENGTH) {
    return { regex: null, error: '正则表达式过长（上限 200 字符）' };
  }
  const flags = opts.caseSensitive ? 'g' : 'gi';
  const pattern = opts.useRegex ? raw : escapeRegExp(raw);
  try {
    const regex = new RegExp(pattern, flags);
    // 快速检测空匹配正则（例如 `a*` 或 `^`），防止死循环与语义歧义
    const probe = regex.exec('');
    if (probe && probe[0].length === 0) {
      return { regex: null, error: '正则表达式不能匹配空字符串' };
    }
    regex.lastIndex = 0;
    return { regex };
  } catch (err) {
    const msg = err instanceof Error ? err.message : '语法错误';
    return { regex: null, error: `正则表达式无效：${msg}` };
  }
}

export function findMatchesInBlocks(
  blocks: readonly RichBlock[],
  query: string,
  opts: DocFindOptions = {},
): { matches: DocFindMatch[]; error?: string } {
  if (!query) return { matches: [] };
  const { regex, error } = buildFindMatcher(query, opts);
  if (!regex) return { matches: [], ...(error ? { error } : {}) };

  const matches: DocFindMatch[] = [];
  const walk = (list: readonly RichBlock[]) => {
    for (const block of list) {
      const text = blockPlainText(block);
      if (block.id && text) {
        const localRe = new RegExp(regex.source, regex.flags);
        let occ = 0;
        let hit: RegExpExecArray | null;
        while ((hit = localRe.exec(text)) !== null) {
          if (hit[0].length === 0) {
            localRe.lastIndex += 1;
            continue;
          }
          const start = hit.index;
          const end = start + hit[0].length;
          const ctxStart = Math.max(0, start - 18);
          const ctxEnd = Math.min(text.length, end + 24);
          const preview =
            (ctxStart > 0 ? '…' : '') +
            text.slice(ctxStart, ctxEnd).replace(/\s+/g, ' ') +
            (ctxEnd < text.length ? '…' : '');
          matches.push({
            blockId: block.id,
            occurrenceIndex: occ,
            start,
            end,
            preview,
          });
          occ += 1;
          if (matches.length >= 2000) return;
        }
      }
      if (block.children?.length) {
        walk(block.children);
        if (matches.length >= 2000) return;
      }
    }
  };
  walk(blocks);
  return { matches };
}

function replaceTextWithCounter(
  text: string,
  regex: RegExp,
  replacement: string,
  useRegex: boolean,
  counter: { seen: number; replaced: number },
  targetOcc: number | null,
): string {
  if (!text) return text;
  const localRe = new RegExp(regex.source, regex.flags);
  let changed = false;
  const next = text.replace(localRe, (...args) => {
    const matched = args[0] as string;
    if (matched.length === 0) return matched;
    const currentIdx = counter.seen;
    counter.seen += 1;
    if (targetOcc !== null && currentIdx !== targetOcc) {
      return matched;
    }
    counter.replaced += 1;
    changed = true;
    if (!useRegex) return replacement;
    // 在正则模式下支持 $1 / $& 等捕获组替换
    return matched.replace(new RegExp(regex.source, regex.flags.replace('g', '')), replacement);
  });
  return changed ? next : text;
}

function replaceInInlineArray(
  content: RichInline[],
  regex: RegExp,
  replacement: string,
  useRegex: boolean,
  counter: { seen: number; replaced: number },
  targetOcc: number | null,
): { content: RichInline[]; changed: boolean } {
  let changed = false;
  const out = content.map((node) => {
    if (node.type === 'text' && typeof node.text === 'string') {
      const nextText = replaceTextWithCounter(
        node.text,
        regex,
        replacement,
        useRegex,
        counter,
        targetOcc,
      );
      if (nextText !== node.text) {
        changed = true;
        return { ...node, text: nextText };
      }
      return node;
    }
    if (node.type === 'link' && Array.isArray(node.content)) {
      const nested = replaceInInlineArray(
        node.content,
        regex,
        replacement,
        useRegex,
        counter,
        targetOcc,
      );
      if (nested.changed) {
        changed = true;
        return { ...node, content: nested.content };
      }
      return node;
    }
    return node;
  });
  return { content: changed ? out : content, changed };
}

function replaceInTableCell(
  cell: RichTableCell | string | RichInline[],
  regex: RegExp,
  replacement: string,
  useRegex: boolean,
  counter: { seen: number; replaced: number },
  targetOcc: number | null,
): { cell: RichTableCell | string | RichInline[]; changed: boolean } {
  if (typeof cell === 'string') {
    const next = replaceTextWithCounter(cell, regex, replacement, useRegex, counter, targetOcc);
    return { cell: next, changed: next !== cell };
  }
  if (Array.isArray(cell)) {
    const res = replaceInInlineArray(cell, regex, replacement, useRegex, counter, targetOcc);
    return { cell: res.content, changed: res.changed };
  }
  if (cell && typeof cell === 'object' && Array.isArray(cell.content)) {
    const res = replaceInInlineArray(cell.content, regex, replacement, useRegex, counter, targetOcc);
    return { cell: res.changed ? { ...cell, content: res.content } : cell, changed: res.changed };
  }
  return { cell, changed: false };
}

export interface ReplaceInBlocksOptions extends DocFindOptions {
  /** 指定时仅替换该块内的第 occurrenceIndex 处匹配；缺省替换全文全部匹配 */
  targetMatch?: { blockId: string; occurrenceIndex: number };
}

export function replaceInBlocks(
  blocks: readonly RichBlock[],
  query: string,
  replacement: string,
  opts: ReplaceInBlocksOptions = {},
): { blocks: RichBlock[]; replacedCount: number; error?: string } {
  if (!query) return { blocks: [...blocks], replacedCount: 0 };
  const { regex, error } = buildFindMatcher(query, opts);
  if (!regex) return { blocks: [...blocks], replacedCount: 0, ...(error ? { error } : {}) };

  const useRegex = Boolean(opts.useRegex);
  const target = opts.targetMatch ?? null;
  let totalReplaced = 0;

  const transformBlock = (block: RichBlock): RichBlock => {
    let nextBlock = block;
    let mutated = false;

    const shouldTouchThisBlock = !target || block.id === target.blockId;
    if (shouldTouchThisBlock) {
      const counter = { seen: 0, replaced: 0 };
      const targetOcc = target ? target.occurrenceIndex : null;

      if (typeof block.content === 'string') {
        const nextText = replaceTextWithCounter(
          block.content,
          regex,
          replacement,
          useRegex,
          counter,
          targetOcc,
        );
        if (nextText !== block.content) {
          nextBlock = { ...nextBlock, content: nextText };
          mutated = true;
        }
      } else if (Array.isArray(block.content)) {
        const res = replaceInInlineArray(
          block.content,
          regex,
          replacement,
          useRegex,
          counter,
          targetOcc,
        );
        if (res.changed) {
          nextBlock = { ...nextBlock, content: res.content };
          mutated = true;
        }
      } else if (
        block.content &&
        typeof block.content === 'object' &&
        (block.content as { type?: string }).type === 'tableContent' &&
        Array.isArray((block.content as { rows?: unknown[] }).rows)
      ) {
        const tbl = block.content as {
          type: 'tableContent';
          columnWidths?: (number | undefined)[];
          headerRows?: number;
          rows: Array<{ cells: Array<RichTableCell | string | RichInline[]> }>;
        };
        let tableChanged = false;
        const nextRows = tbl.rows.map((row) => {
          let rowChanged = false;
          const nextCells = row.cells.map((cell) => {
            const cellRes = replaceInTableCell(
              cell,
              regex,
              replacement,
              useRegex,
              counter,
              targetOcc,
            );
            if (cellRes.changed) {
              rowChanged = true;
              tableChanged = true;
            }
            return cellRes.cell;
          });
          return rowChanged ? { ...row, cells: nextCells } : row;
        });
        if (tableChanged) {
          nextBlock = {
            ...nextBlock,
            content: { ...tbl, rows: nextRows } as RichBlock['content'],
          };
          mutated = true;
        }
      }
      totalReplaced += counter.replaced;
    }

    if (block.children?.length) {
      let childChanged = false;
      const nextChildren = block.children.map((child) => {
        const updated = transformBlock(child);
        if (updated !== child) childChanged = true;
        return updated;
      });
      if (childChanged) {
        nextBlock = { ...(mutated ? nextBlock : block), children: nextChildren };
      }
    }

    return nextBlock;
  };

  const nextBlocks = blocks.map(transformBlock);
  return { blocks: nextBlocks, replacedCount: totalReplaced };
}
