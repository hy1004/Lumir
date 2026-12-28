/**
 * XMind 级导图导出器：矢量 SVG / 2× 高清 PNG / 标准 OPML 2.0 XML（零外部依赖）。
 *
 * 移动端适配：
 * - 在 Capacitor 原生壳（Android / iOS）下通过 `src/lib/share.ts` 走原生缓存写入 + 系统分享；
 * - 在浏览器环境下走 Blob 文件下载回落。
 */

import { edgePathForStyle, type LayoutResult } from '@lumir/core/domain/layout';
import type {
  MindmapBoundary,
  MindmapRelation,
  MindmapStyleConfig,
  MindmapSummary,
  ViewNodeItem,
} from '@lumir/core/domain/types';
import { sortByOrder } from '@lumir/core/domain/order';
import {
  downloadFile,
  fileNameFor,
  isNativeRuntime,
  shareImageToSystem,
  type ShareResult,
} from '@/lib/share';

function escXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const RAINBOW = ['#0284c7', '#059669', '#d97706', '#e11d48', '#7c3aed', '#0891b2'];

export function buildMindmapSvg(
  layout: LayoutResult,
  style: Required<MindmapStyleConfig>,
  options: {
    relations?: readonly MindmapRelation[];
    summaries?: readonly MindmapSummary[];
    boundaries?: readonly MindmapBoundary[];
    bgHex?: string;
    isDark?: boolean;
  } = {},
): string {
  const pad = 48;
  const w = Math.max(480, Math.ceil(layout.width + pad * 2));
  const h = Math.max(320, Math.ceil(layout.height + pad * 2));
  const bg = options.bgHex ?? (options.isDark ? '#0f172a' : '#f7f5f0');
  const textCol = options.isDark ? '#f1f5f9' : '#14171b';
  const nodeFill = options.isDark ? '#1e293b' : '#ffffff';
  const strokeDefault = options.isDark ? '#475569' : '#cbd5e1';
  const byId = new Map(layout.nodes.map((ln) => [ln.node.id, ln]));

  // 1. 外框 Boundaries
  const boundarySvgs = (options.boundaries ?? [])
    .map((b) => {
      const items = b.nodeIds.map((id) => byId.get(id)).filter((x): x is NonNullable<typeof x> => Boolean(x));
      if (items.length === 0) return '';
      const minX = Math.min(...items.map((it) => it.x)) - 14 + pad;
      const minY = Math.min(...items.map((it) => it.y)) - 16 + pad;
      const maxX = Math.max(...items.map((it) => it.x + it.width)) + 14 + pad;
      const maxY = Math.max(...items.map((it) => it.y + it.height)) + 14 + pad;
      const titleSvg = b.title
        ? `<text x="${minX + 10}" y="${minY - 4}" font-size="11" font-weight="600" fill="#0369a1">${escXml(b.title)}</text>`
        : '';
      return `<rect x="${minX}" y="${minY}" width="${maxX - minX}" height="${maxY - minY}" rx="14" fill="rgba(2,132,199,0.06)" stroke="#0284c7" stroke-width="1.4" stroke-dasharray="5 4" />${titleSvg}`;
    })
    .join('');

  // 2. 主树连线
  const edgeSvgs = layout.edges
    .map((e) => {
      const shifted = {
        ...e,
        fromX: e.fromX + pad,
        fromY: e.fromY + pad,
        toX: e.toX + pad,
        toY: e.toY + pad,
        ...(e.midX !== undefined ? { midX: e.midX + pad } : {}),
        ...(e.midY !== undefined ? { midY: e.midY + pad } : {}),
      };
      const stroke =
        style.rainbowBranches || style.theme === 'colorful'
          ? RAINBOW[Math.max(0, e.branchIndex ?? 0) % RAINBOW.length]
          : e.depth === 0
            ? '#0284c7'
            : strokeDefault;
      const pathSpec = edgePathForStyle(shifted, style.lineStyle, style.lineWidth);
      if (pathSpec.filled) {
        return `<path d="${pathSpec.d}" fill="${stroke}" stroke="none" />`;
      }
      return `<path d="${pathSpec.d}" fill="none" stroke="${stroke}" stroke-width="${e.depth === 0 ? 2.2 : 1.5}" stroke-linecap="round" />`;
    })
    .join('');

  // 3. 概要 Summaries
  const summarySvgs = (options.summaries ?? [])
    .map((s) => {
      const items = s.nodeIds.map((id) => byId.get(id)).filter((x): x is NonNullable<typeof x> => Boolean(x));
      if (items.length === 0) return '';
      const maxX = Math.max(...items.map((it) => it.x + it.width)) + pad + 12;
      const minY = Math.min(...items.map((it) => it.y)) + pad;
      const maxY = Math.max(...items.map((it) => it.y + it.height)) + pad;
      const midY = (minY + maxY) / 2;
      const braceD = `M ${maxX} ${minY} Q ${maxX + 12} ${minY} ${maxX + 12} ${minY + 10} L ${maxX + 12} ${midY - 8} Q ${maxX + 12} ${midY} ${maxX + 20} ${midY} Q ${maxX + 12} ${midY} ${maxX + 12} ${midY + 8} L ${maxX + 12} ${maxY - 10} Q ${maxX + 12} ${maxY} ${maxX} ${maxY}`;
      return `<path d="${braceD}" fill="none" stroke="#0284c7" stroke-width="1.8" />
        <rect x="${maxX + 24}" y="${midY - 15}" width="${Math.max(72, s.title.length * 13 + 22)}" height="30" rx="8" fill="${nodeFill}" stroke="#0284c7" stroke-width="1.4" />
        <text x="${maxX + 35}" y="${midY + 4.5}" font-size="12" font-weight="600" fill="${textCol}">${escXml(s.title)}</text>`;
    })
    .join('');

  // 4. 跨分支关联连线 Relationships
  const relationSvgs = (options.relations ?? [])
    .map((r) => {
      const a = byId.get(r.fromNodeId);
      const b = byId.get(r.toNodeId);
      if (!a || !b) return '';
      const x1 = a.x + a.width / 2 + pad;
      const y1 = a.y + a.height / 2 + pad;
      const x2 = b.x + b.width / 2 + pad;
      const y2 = b.y + b.height / 2 + pad;
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2 - 42;
      const d = `M ${x1} ${y1} Q ${mx} ${my} ${x2} ${y2}`;
      const lbl = r.label
        ? `<rect x="${mx - r.label.length * 6 - 8}" y="${my - 10}" width="${r.label.length * 12 + 16}" height="20" rx="6" fill="${nodeFill}" stroke="#e11d48" stroke-width="1" />
           <text x="${mx}" y="${my + 4}" text-anchor="middle" font-size="11" fill="#e11d48">${escXml(r.label)}</text>`
        : '';
      return `<path d="${d}" fill="none" stroke="#e11d48" stroke-width="1.6" stroke-dasharray="5 4" marker-end="url(#mm-rel-arrow)" />${lbl}`;
    })
    .join('');

  // 5. 节点
  const nodeSvgs = layout.nodes
    .map((ln) => {
      const x = ln.x + pad;
      const y = ln.y + pad;
      const isRoot = ln.depth === 0 && !ln.node.isFloating;
      const fill = isRoot ? '#0369a1' : nodeFill;
      const fg = isRoot ? '#ffffff' : textCol;
      const border = isRoot
        ? '#0369a1'
        : style.rainbowBranches || style.theme === 'colorful'
          ? RAINBOW[Math.max(0, ln.branchIndex ?? 0) % RAINBOW.length]
          : strokeDefault;
      const rx = ln.depth === 0 ? 14 : 10;
      const prefix = ln.numbering ? `${ln.numbering} ` : '';
      const taskPrefix = ln.node.task === 'done' ? '☑ ' : ln.node.task === 'todo' ? '☐ ' : '';
      return `<rect x="${x}" y="${y}" width="${ln.width}" height="${ln.height}" rx="${rx}" fill="${fill}" stroke="${border}" stroke-width="${isRoot ? 2 : 1.3}" />
        <text x="${x + ln.width / 2}" y="${y + ln.height / 2 + 4.5}" text-anchor="middle" font-size="${ln.depth === 0 ? 14.5 : 12.5}" font-weight="${ln.depth <= 1 || ln.node.bold ? 600 : 500}" fill="${fg}">${escXml(`${taskPrefix}${prefix}${ln.node.title}`)}</text>`;
    })
    .join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" style="font-family:system-ui,-apple-system,sans-serif">
  <defs>
    <marker id="mm-rel-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="#e11d48" />
    </marker>
  </defs>
  <rect width="${w}" height="${h}" fill="${bg}" />
  ${boundarySvgs}
  ${edgeSvgs}
  ${summarySvgs}
  ${relationSvgs}
  ${nodeSvgs}
</svg>`;
}

export async function exportMindmapSvgFile(title: string, svg: string): Promise<ShareResult> {
  const filename = fileNameFor(title, 'svg', 'mindmap');
  const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  if (isNativeRuntime()) {
    return shareImageToSystem(blob, filename, { title: title || 'Lumir' });
  }
  try {
    downloadFile(blob, filename);
    return { outcome: 'downloaded', via: 'download' };
  } catch (error) {
    return {
      outcome: 'failed',
      via: 'none',
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function exportMindmapPngFile(title: string, svg: string): Promise<boolean> {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  return new Promise((resolve) => {
    const img = new Image();
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    img.onload = () => {
      try {
        const scale = 2;
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, img.width * scale);
        canvas.height = Math.max(1, img.height * scale);
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(url);
          resolve(false);
          return;
        }
        ctx.scale(scale, scale);
        ctx.drawImage(img, 0, 0);
        canvas.toBlob((pngBlob) => {
          URL.revokeObjectURL(url);
          if (!pngBlob) {
            resolve(false);
            return;
          }
          const filename = fileNameFor(title, 'png', 'mindmap');
          void shareImageToSystem(pngBlob, filename, { title: title || 'Lumir' }).then(
            (res) => resolve(res.outcome !== 'failed'),
            () => resolve(false),
          );
        }, 'image/png');
      } catch {
        URL.revokeObjectURL(url);
        resolve(false);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(false);
    };
    img.src = url;
  });
}

/** 导出标准 OPML 2.0 XML（兼容 XMind / OmniOutliner / MindNode / Workflowy）。 */
export function buildMindmapOpml(title: string, nodes: readonly ViewNodeItem[]): string {
  const childrenByParent = new Map<string | null, ViewNodeItem[]>();
  for (const n of nodes) {
    const key = n.parentItemId ?? null;
    const bucket = childrenByParent.get(key);
    if (bucket) bucket.push(n);
    else childrenByParent.set(key, [n]);
  }
  for (const [k, list] of childrenByParent) childrenByParent.set(k, sortByOrder(list));

  const renderNode = (node: ViewNodeItem, indent: string): string => {
    const kids = childrenByParent.get(node.id) ?? [];
    const attrs = [
      `text="${escXml(node.title)}"`,
      ...(node.note ? [`_note="${escXml(node.note)}"`] : []),
      ...(node.task ? [`_status="${node.task}"`] : []),
    ].join(' ');
    if (kids.length === 0) return `${indent}<outline ${attrs} />`;
    return `${indent}<outline ${attrs}>\n${kids.map((c) => renderNode(c, `${indent}  `)).join('\n')}\n${indent}</outline>`;
  };

  const roots = childrenByParent.get(null) ?? [];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    '  <head>',
    `    <title>${escXml(title)}</title>`,
    `    <dateCreated>${new Date().toUTCString()}</dateCreated>`,
    '  </head>',
    '  <body>',
    ...roots.map((r) => renderNode(r, '    ')),
    '  </body>',
    '</opml>',
    '',
  ].join('\n');
}

export async function exportMindmapOpmlFile(
  title: string,
  nodes: readonly ViewNodeItem[],
): Promise<ShareResult> {
  const filename = fileNameFor(title, 'opml', 'mindmap');
  const blob = new Blob([buildMindmapOpml(title, nodes)], {
    type: 'application/xml;charset=utf-8',
  });
  if (isNativeRuntime()) {
    return shareImageToSystem(blob, filename, { title: title || 'Lumir' });
  }
  try {
    downloadFile(blob, filename);
    return { outcome: 'downloaded', via: 'download' };
  } catch (error) {
    return {
      outcome: 'failed',
      via: 'none',
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
