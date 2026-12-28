/**
 * BlockNote 数学公式实时输入扩展：
 * - 在正文中输入 `$...$`、`\$ x^2 \$` 或 `\(...\)` 后（含中文 IME 输入法提交），自动转为结构化 `inlineMath` 行内公式节点；
 * - 支持双向闭合（先输入前半或后补闭合 `$`）与 Backspace 将 `inlineMath` 解包回源码以便继续编辑；
 * - 支持 Ctrl+Z 撤销回原文（通过跳过 `history$` 事务避免死循环）；
 * - 在空段落输入 `$$` 后按空格或回车，或输入单行 `$$...$$` / `\[...\]` 后按回车，自动转为 `math` 块级公式；
 * - 自动跳过代码块与行内代码，并复用 `matchMathAt` / `splitMathSegments` 规则避免误伤货币金额（`$100`、`$5-$10`）。
 */

import { createExtension } from '@blocknote/core';
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import { extractStandaloneDisplayMath, matchMathAt, splitMathSegments } from '@lumir/core/lib/math';

const MATH_INPUT_KEY = new PluginKey('lumirMathInput');
const MATH_CONVERT_META = 'lumirMathConvert';

function convertInlineMathInBlock(
  state: EditorState,
  tr: Transaction,
  blockStart: number,
  blockNode: EditorState['doc'],
): boolean {
  const inlineMathType = state.schema.nodes.inlineMath;
  if (!inlineMathType) return false;

  const replacements: Array<{ from: number; to: number; latex: string }> = [];

  blockNode.descendants((child, relPos) => {
    if (!child.isText || !child.text) return;
    if (child.marks.some((mark) => mark.type.name === 'code' || mark.type.name === 'link')) {
      return;
    }
    const segs = splitMathSegments(child.text, { skipInlineCode: false });
    if (!segs.some((s) => s.kind !== 'text')) return;
    for (const seg of segs) {
      if (seg.kind === 'inline' && seg.content.trim()) {
        replacements.push({
          from: blockStart + relPos + seg.start,
          to: blockStart + relPos + seg.end,
          latex: seg.content.trim(),
        });
      }
    }
  });

  if (replacements.length === 0) return false;

  // 从后向前替换，避免偏移量变化
  for (let i = replacements.length - 1; i >= 0; i -= 1) {
    const { from, to, latex } = replacements[i];
    const mappedFrom = tr.mapping.map(from);
    const mappedTo = tr.mapping.map(to);
    const node = inlineMathType.create({ latex });
    tr.replaceWith(mappedFrom, mappedTo, node);
  }
  return true;
}

export function createMathInputExtension(onConvertCurrentBlockToMath?: (initialLatex: string) => void) {
  let composing = false;

  return createExtension({
    key: 'lumirMathInput' as const,
    prosemirrorPlugins: [
      new Plugin({
        key: MATH_INPUT_KEY,

        appendTransaction(transactions, _oldState, newState) {
          if (composing) return null;
          if (!transactions.some((tr) => tr.docChanged)) return null;
          if (
            transactions.some(
              (tr) => Boolean(tr.getMeta(MATH_CONVERT_META)) || Boolean(tr.getMeta('history$')),
            )
          ) {
            return null;
          }

          const inlineMathType = newState.schema.nodes.inlineMath;
          if (!inlineMathType) return null;

          const tr = newState.tr;
          let changed = false;

          // 检查发生文本变更的文本块（通常仅光标所在段）
          const visitedBlocks = new Set<number>();
          for (const srcTr of transactions) {
            if (!srcTr.docChanged) continue;
            srcTr.mapping.maps.forEach((stepMap) => {
              stepMap.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
                const safePos = Math.min(Math.max(0, newEnd), newState.doc.content.size);
                const $pos = newState.doc.resolve(safePos);
                for (let depth = $pos.depth; depth >= 1; depth -= 1) {
                  const node = $pos.node(depth);
                  if (!node.isTextblock) continue;
                  if (node.type.name === 'codeBlock') break;
                  const blockStart = $pos.start(depth);
                  if (visitedBlocks.has(blockStart)) break;
                  visitedBlocks.add(blockStart);
                  if (convertInlineMathInBlock(newState, tr, blockStart, node)) {
                    changed = true;
                  }
                  break;
                }
                void newStart;
              });
            });
          }

          if (!changed) return null;
          tr.setMeta(MATH_CONVERT_META, true);
          return tr;
        },

        props: {
          handleDOMEvents: {
            compositionstart() {
              composing = true;
              return false;
            },
            compositionend(view) {
              composing = false;
              const { state } = view;
              const { $from } = state.selection;
              if ($from.parent.type.name === 'codeBlock') return false;
              const blockStart = $from.start();
              const tr = state.tr;
              if (convertInlineMathInBlock(state, tr, blockStart, $from.parent)) {
                tr.setMeta(MATH_CONVERT_META, true);
                view.dispatch(tr);
              }
              return false;
            },
          },

          handleTextInput(view, from, to, text) {
            if (composing) return false;
            const { state } = view;
            const $from = state.doc.resolve(from);
            if ($from.parent.type.name === 'codeBlock') return false;
            if ($from.marks().some((mark) => mark.type.name === 'code')) return false;

            // 1) 空段落输入 `$$ ` → 转为块级公式
            if (text === ' ' && from === to) {
              const before = $from.parent.textBetween(0, $from.parentOffset, '\uFFFC', '\uFFFC');
              const after = $from.parent.textBetween(
                $from.parentOffset,
                $from.parent.content.size,
                '\uFFFC',
                '\uFFFC',
              );
              if (before.trim() === '$$' && !after.trim() && onConvertCurrentBlockToMath) {
                onConvertCurrentBlockToMath('');
                return true;
              }
            }

            // 2) 行内 `$ ... $` 或 `\( ... \)` 实时转换（支持闭合输入与前方补 `$`）
            if (text !== '$' && text !== ')') return false;

            const inlineMathType = state.schema.nodes.inlineMath;
            if (!inlineMathType) return false;

            const blockStart = $from.start();
            const beforeText = $from.parent.textBetween(0, $from.parentOffset, '\uFFFC', '\uFFFC');
            const afterText = $from.parent.textBetween(
              $from.parentOffset,
              $from.parent.content.size,
              '\uFFFC',
              '\uFFFC',
            );

            if (text === '$') {
              // 正在输入 `$$` 开头时不要误触发
              if (beforeText.endsWith('$')) return false;

              // 2a) 向左匹配：`...$latex` + `$`
              const candidateLeft = beforeText + text;
              for (let startIdx = beforeText.length - 1; startIdx >= 0; startIdx -= 1) {
                if (candidateLeft[startIdx] !== '$') continue;
                if (startIdx > 0 && candidateLeft[startIdx - 1] === '$') continue;
                const hit = matchMathAt(candidateLeft, startIdx);
                if (hit && hit.kind === 'inline' && hit.end === candidateLeft.length) {
                  const replaceFrom = blockStart + startIdx;
                  const node = inlineMathType.create({ latex: hit.content });
                  const tr = state.tr.replaceWith(replaceFrom, to, node);
                  tr.setMeta(MATH_CONVERT_META, true);
                  view.dispatch(tr);
                  return true;
                }
              }

              // 2b) 向右补齐左定界符：`$` + `latex$...`
              if (afterText && !afterText.startsWith('$')) {
                const candidateRight = text + afterText;
                const hit = matchMathAt(candidateRight, 0);
                if (hit && hit.kind === 'inline') {
                  const replaceEnd = to + (hit.end - 1);
                  const node = inlineMathType.create({ latex: hit.content });
                  const tr = state.tr.replaceWith(from, replaceEnd, node);
                  tr.setMeta(MATH_CONVERT_META, true);
                  view.dispatch(tr);
                  return true;
                }
              }
            } else if (text === ')' && beforeText.endsWith('\\')) {
              const candidateLeft = beforeText + text;
              const openIdx = beforeText.lastIndexOf('\\(');
              if (openIdx !== -1) {
                const hit = matchMathAt(candidateLeft, openIdx);
                if (hit && hit.kind === 'inline' && hit.end === candidateLeft.length) {
                  const replaceFrom = blockStart + openIdx;
                  const node = inlineMathType.create({ latex: hit.content });
                  const tr = state.tr.replaceWith(replaceFrom, to, node);
                  tr.setMeta(MATH_CONVERT_META, true);
                  view.dispatch(tr);
                  return true;
                }
              }
            }

            return false;
          },

          handleKeyDown(view, event) {
            const { state } = view;
            const { selection } = state;

            // Backspace 在行内公式后方按下时：解包为未闭合的 `$latex` 源码，方便直接修改并重新闭合 `$`
            if (
              event.key === 'Backspace' &&
              !event.shiftKey &&
              !event.ctrlKey &&
              !event.metaKey &&
              !event.altKey &&
              selection.empty
            ) {
              const $from = selection.$from;
              const nodeBefore = $from.nodeBefore;
              if (nodeBefore && nodeBefore.type.name === 'inlineMath') {
                const latex = typeof nodeBefore.attrs?.latex === 'string' ? nodeBefore.attrs.latex : '';
                if (latex) {
                  event.preventDefault();
                  const fromPos = $from.pos - nodeBefore.nodeSize;
                  const raw = `$${latex}`;
                  const tr = state.tr.insertText(raw, fromPos, $from.pos);
                  tr.setSelection(TextSelection.create(tr.doc, fromPos + raw.length));
                  tr.setMeta(MATH_CONVERT_META, true);
                  view.dispatch(tr);
                  return true;
                }
              }
            }

            if (event.key !== 'Enter' || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) {
              return false;
            }
            if (!onConvertCurrentBlockToMath) return false;
            if (!selection.empty) return false;
            const $from = selection.$from;
            if ($from.parent.type.name === 'codeBlock') return false;

            const fullText = $from.parent.textBetween(0, $from.parent.content.size, '\uFFFC', '\uFFFC').trim();
            if (!fullText) return false;

            if (fullText === '$$' || fullText === '\\[') {
              event.preventDefault();
              onConvertCurrentBlockToMath('');
              return true;
            }

            const standalone = extractStandaloneDisplayMath(fullText);
            if (standalone) {
              event.preventDefault();
              onConvertCurrentBlockToMath(standalone);
              return true;
            }

            return false;
          },
        },
      }),
    ],
  });
}
