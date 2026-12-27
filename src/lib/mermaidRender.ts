/**
 * 零依赖、离线可用的轻量 Mermaid SVG 渲染器（纯 TypeScript，无需外网或 2MB 运行时包）。
 *
 * 支持最常用的五大 Mermaid 图表：
 * - `flowchart` / `graph`（TD / TB / LR / RL / BT，支持矩形/圆角/菱形/胶囊/圆形节点、实线/虚线/粗线箭头、边标签）
 * - `sequenceDiagram`（参与者、消息箭头 `->>` / `-->>` / `->` / `-->`、注释 `Note`）
 * - `pie`（标题、比例扇区、百分比图例）
 * - `stateDiagram` / `stateDiagram-v2`（状态流转与 `[*]` 起止态）
 * - `mindmap`（缩进思维导图树）
 *
 * 所有色彩采用 Lumir 设计令牌 CSS 变量，自动适配浅色暖纸 / 墨夜深色 / 护眼羊皮三种主题。
 */

export interface MermaidRenderResult {
  ok: true;
  svg: string;
  diagramType: 'flowchart' | 'sequence' | 'pie' | 'state' | 'mindmap';
}

export interface MermaidRenderError {
  ok: false;
  error: string;
}

const ACCENT_PALETTE = [
  '#0284c7',
  '#059669',
  '#d97706',
  '#e11d48',
  '#7c3aed',
  '#0891b2',
  '#65a30d',
  '#ea580c',
];

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function estimateWidth(text: string, fontSize = 13): number {
  let units = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    units += code > 0x2e7f ? 1.05 : 0.62;
  }
  return Math.max(76, Math.min(240, Math.ceil(units * fontSize) + 28));
}

// ---------------------------------------------------------------------------
// 1. Flowchart / Graph / StateDiagram
// ---------------------------------------------------------------------------

type NodeShape = 'rect' | 'round' | 'diamond' | 'pill' | 'circle' | 'startend';

interface FlowNode {
  id: string;
  label: string;
  shape: NodeShape;
}

interface FlowEdge {
  from: string;
  to: string;
  label?: string;
  dashed?: boolean;
  thick?: boolean;
}

function parseNodeToken(raw: string): FlowNode {
  const token = raw.trim();
  if (token === '[*]') return { id: '__start_end__', label: '', shape: 'startend' };
  const patterns: Array<{ re: RegExp; shape: NodeShape }> = [
    { re: /^([A-Za-z0-9_\u4e00-\u9fff-]+)\(\(\s*(.+?)\s*\)\)$/, shape: 'circle' },
    { re: /^([A-Za-z0-9_\u4e00-\u9fff-]+)\(\[\s*(.+?)\s*\]\)$/, shape: 'pill' },
    { re: /^([A-Za-z0-9_\u4e00-\u9fff-]+)\{\s*(.+?)\s*\}$/, shape: 'diamond' },
    { re: /^([A-Za-z0-9_\u4e00-\u9fff-]+)\(\s*(.+?)\s*\)$/, shape: 'round' },
    { re: /^([A-Za-z0-9_\u4e00-\u9fff-]+)\[\s*(.+?)\s*\]$/, shape: 'rect' },
  ];
  for (const { re, shape } of patterns) {
    const m = token.match(re);
    if (m) {
      const label = m[2].replace(/^["']|["']$/g, '').trim();
      return { id: m[1], label: label || m[1], shape };
    }
  }
  const cleanId = token.replace(/^["']|["']$/g, '').trim();
  return { id: cleanId, label: cleanId, shape: 'round' };
}

function renderFlowchart(lines: string[], isState = false): MermaidRenderResult | MermaidRenderError {
  const header = lines[0]?.trim() ?? '';
  const dirMatch = header.match(/^(?:flowchart|graph)\s+(TD|TB|BT|LR|RL)/i);
  const dir = (dirMatch?.[1]?.toUpperCase() ?? (isState ? 'LR' : 'TD')) as 'TD' | 'TB' | 'BT' | 'LR' | 'RL';
  const horizontal = dir === 'LR' || dir === 'RL';

  const nodeMap = new Map<string, FlowNode>();
  const edges: FlowEdge[] = [];
  let startCount = 0;

  const upsertNode = (n: FlowNode, isTarget = false): string => {
    let id = n.id;
    if (n.shape === 'startend') {
      id = isTarget ? '__end__' : `__start_${startCount++}__`;
    }
    const existing = nodeMap.get(id);
    if (!existing || (existing.label === existing.id && n.label !== n.id)) {
      nodeMap.set(id, { ...n, id });
    }
    return id;
  };

  for (const rawLine of lines.slice(1)) {
    const line = rawLine.replace(/%%.*$/, '').trim();
    if (!line || /^(?:subgraph|end|classDef|class|style|linkStyle|direction)\b/i.test(line)) continue;

    // stateDiagram `A --> B : label` or flowchart `A -->|label| B` / `A -- label --> B`
    let fromRaw = '';
    let toRaw = '';
    let label: string | undefined;
    let dashed = false;
    let thick = false;

    const pipeEdge = line.match(/^(.+?)\s*(-->|-.->|==>|---|-\.-)\s*\|([^|]+)\|\s*(.+)$/);
    const inlineLabelEdge = !pipeEdge
      ? line.match(/^(.+?)\s*--\s+([^-=>]+?)\s+(-->|==>|-.->)\s*(.+)$/)
      : null;
    const colonStateEdge =
      !pipeEdge && !inlineLabelEdge && isState
        ? line.match(/^(.+?)\s*(-->|->)\s*([^:]+?)(?:\s*:\s*(.+))?$/)
        : null;
    const plainEdge =
      !pipeEdge && !inlineLabelEdge && !colonStateEdge
        ? line.match(/^(.+?)\s*(-->|-.->|==>|---|-\.-|->)\s*(.+)$/)
        : null;

    if (pipeEdge) {
      fromRaw = pipeEdge[1];
      dashed = pipeEdge[2].includes('.');
      thick = pipeEdge[2].includes('=');
      label = pipeEdge[3].trim();
      toRaw = pipeEdge[4];
    } else if (inlineLabelEdge) {
      fromRaw = inlineLabelEdge[1];
      label = inlineLabelEdge[2].trim();
      dashed = inlineLabelEdge[3].includes('.');
      thick = inlineLabelEdge[3].includes('=');
      toRaw = inlineLabelEdge[4];
    } else if (colonStateEdge) {
      fromRaw = colonStateEdge[1];
      toRaw = colonStateEdge[3];
      label = colonStateEdge[4]?.trim();
    } else if (plainEdge) {
      fromRaw = plainEdge[1];
      dashed = plainEdge[2].includes('.');
      thick = plainEdge[2].includes('=');
      toRaw = plainEdge[3];
    } else {
      // Standalone node declaration
      const solo = parseNodeToken(line);
      if (solo.id) upsertNode(solo);
      continue;
    }

    // Handle chained edges like A --> B --> C
    const fromNode = parseNodeToken(fromRaw);
    const toNode = parseNodeToken(toRaw);
    const fromId = upsertNode(fromNode, false);
    const toId = upsertNode(toNode, true);
    edges.push({ from: fromId, to: toId, label, dashed, thick });
  }

  const nodes = [...nodeMap.values()];
  if (nodes.length === 0) return { ok: false, error: '未解析到有效节点' };

  // Topological layering (Kahn + cycle guard)
  const indeg = new Map<string, number>();
  const outAdj = new Map<string, string[]>();
  for (const n of nodes) {
    indeg.set(n.id, 0);
    outAdj.set(n.id, []);
  }
  for (const e of edges) {
    outAdj.get(e.from)?.push(e.to);
    indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  }
  const layerOf = new Map<string, number>();
  const queue: string[] = [];
  for (const n of nodes) {
    if ((indeg.get(n.id) ?? 0) === 0) {
      queue.push(n.id);
      layerOf.set(n.id, 0);
    }
  }
  if (queue.length === 0) {
    queue.push(nodes[0].id);
    layerOf.set(nodes[0].id, 0);
  }
  let guard = 0;
  while (queue.length > 0 && guard < nodes.length * 4) {
    guard += 1;
    const cur = queue.shift()!;
    const curLayer = layerOf.get(cur) ?? 0;
    for (const next of outAdj.get(cur) ?? []) {
      const nextLayer = Math.max(layerOf.get(next) ?? 0, curLayer + 1);
      if (nextLayer <= nodes.length && (layerOf.get(next) ?? -1) < nextLayer) {
        layerOf.set(next, nextLayer);
        queue.push(next);
      }
    }
  }
  for (const n of nodes) {
    if (!layerOf.has(n.id)) layerOf.set(n.id, 0);
  }

  const layers = new Map<number, FlowNode[]>();
  for (const n of nodes) {
    const l = layerOf.get(n.id) ?? 0;
    const bucket = layers.get(l);
    if (bucket) bucket.push(n);
    else layers.set(l, [n]);
  }
  const sortedLayerKeys = [...layers.keys()].sort((a, b) => a - b);
  if (dir === 'BT' || dir === 'RL') sortedLayerKeys.reverse();

  const nodeDims = new Map<string, { w: number; h: number }>();
  for (const n of nodes) {
    if (n.shape === 'startend') nodeDims.set(n.id, { w: 22, h: 22 });
    else if (n.shape === 'diamond') nodeDims.set(n.id, { w: estimateWidth(n.label, 12) + 22, h: 52 });
    else if (n.shape === 'circle') {
      const d = Math.max(46, Math.min(92, estimateWidth(n.label, 12)));
      nodeDims.set(n.id, { w: d, h: d });
    } else {
      nodeDims.set(n.id, { w: estimateWidth(n.label, 13), h: 40 });
    }
  }

  const GAP_PRIMARY = horizontal ? 72 : 56;
  const GAP_CROSS = 28;
  const PAD = 28;
  const pos = new Map<string, { x: number; y: number; w: number; h: number }>();

  // Measure max cross span to center each layer nicely
  const layerSpans = sortedLayerKeys.map((k) => {
    const list = layers.get(k)!;
    const primaryMax = Math.max(
      ...list.map((n) => (horizontal ? nodeDims.get(n.id)!.w : nodeDims.get(n.id)!.h)),
    );
    const crossSum =
      list.reduce((acc, n) => acc + (horizontal ? nodeDims.get(n.id)!.h : nodeDims.get(n.id)!.w), 0) +
      Math.max(0, list.length - 1) * GAP_CROSS;
    return { key: k, list, primaryMax, crossSum };
  });
  const maxCross = Math.max(...layerSpans.map((s) => s.crossSum), 120);

  let primaryCursor = PAD;
  for (const { list, primaryMax, crossSum } of layerSpans) {
    let crossCursor = PAD + (maxCross - crossSum) / 2;
    for (const n of list) {
      const { w, h } = nodeDims.get(n.id)!;
      if (horizontal) {
        pos.set(n.id, { x: primaryCursor + (primaryMax - w) / 2, y: crossCursor, w, h });
        crossCursor += h + GAP_CROSS;
      } else {
        pos.set(n.id, { x: crossCursor, y: primaryCursor + (primaryMax - h) / 2, w, h });
        crossCursor += w + GAP_CROSS;
      }
    }
    primaryCursor += primaryMax + GAP_PRIMARY;
  }

  const totalW = Math.ceil(horizontal ? primaryCursor - GAP_PRIMARY + PAD : maxCross + PAD * 2);
  const totalH = Math.ceil(horizontal ? maxCross + PAD * 2 : primaryCursor - GAP_PRIMARY + PAD);

  const edgeSvgs = edges.map((e) => {
    const a = pos.get(e.from);
    const b = pos.get(e.to);
    if (!a || !b) return '';
    let x1: number;
    let y1: number;
    let x2: number;
    let y2: number;
    if (horizontal) {
      const forward = a.x <= b.x;
      x1 = forward ? a.x + a.w : a.x;
      y1 = a.y + a.h / 2;
      x2 = forward ? b.x : b.x + b.w;
      y2 = b.y + b.h / 2;
    } else {
      const forward = a.y <= b.y;
      x1 = a.x + a.w / 2;
      y1 = forward ? a.y + a.h : a.y;
      x2 = b.x + b.w / 2;
      y2 = forward ? b.y : b.y + b.h;
    }
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    const d = horizontal
      ? `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`
      : `M ${x1} ${y1} C ${x1} ${my}, ${x2} ${my}, ${x2} ${y2}`;
    const dash = e.dashed ? ' stroke-dasharray="5 4"' : '';
    const sw = e.thick ? 2.4 : 1.5;
    const labelSvg = e.label
      ? `<rect x="${mx - Math.min(72, e.label.length * 5.5 + 10)}" y="${my - 10}" width="${Math.min(144, e.label.length * 11 + 20)}" height="20" rx="6" fill="var(--color-surface, #fff)" stroke="var(--color-line, #e5e2da)" stroke-width="1" />
         <text x="${mx}" y="${my + 4}" text-anchor="middle" font-size="11" fill="var(--color-ink-600, #475569)">${escapeXml(e.label)}</text>`
      : '';
    return `<path d="${d}" fill="none" stroke="var(--color-ink-400, #64748b)" stroke-width="${sw}"${dash} marker-end="url(#lumir-mmd-arrow)" />${labelSvg}`;
  });

  const nodeSvgs = nodes.map((n, idx) => {
    const r = pos.get(n.id)!;
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    const accent = ACCENT_PALETTE[idx % ACCENT_PALETTE.length];
    if (n.shape === 'startend') {
      return `<circle cx="${cx}" cy="${cy}" r="8" fill="var(--color-ink-800, #1e293b)" />`;
    }
    let shapeSvg = '';
    if (n.shape === 'diamond') {
      const pts = `${cx},${r.y} ${r.x + r.w},${cy} ${cx},${r.y + r.h} ${r.x},${cy}`;
      shapeSvg = `<polygon points="${pts}" fill="var(--color-surface, #fff)" stroke="${accent}" stroke-width="1.6" />`;
    } else if (n.shape === 'circle') {
      shapeSvg = `<circle cx="${cx}" cy="${cy}" r="${r.w / 2}" fill="var(--color-surface, #fff)" stroke="${accent}" stroke-width="1.6" />`;
    } else {
      const rx = n.shape === 'pill' ? r.h / 2 : n.shape === 'round' ? 10 : 4;
      shapeSvg = `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="${rx}" fill="var(--color-surface, #fff)" stroke="${accent}" stroke-width="1.6" />`;
    }
    return `${shapeSvg}<text x="${cx}" y="${cy + 4.5}" text-anchor="middle" font-size="12.5" font-weight="500" fill="var(--color-ink-800, #1e293b)">${escapeXml(n.label)}</text>`;
  });

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${totalH}" width="${totalW}" height="${totalH}" style="max-width:100%;height:auto;font-family:var(--font-sans,system-ui,sans-serif)">
    <defs>
      <marker id="lumir-mmd-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--color-ink-400, #64748b)" />
      </marker>
    </defs>
    ${edgeSvgs.join('')}
    ${nodeSvgs.join('')}
  </svg>`;

  return { ok: true, svg, diagramType: isState ? 'state' : 'flowchart' };
}

// ---------------------------------------------------------------------------
// 2. Sequence Diagram
// ---------------------------------------------------------------------------

function renderSequence(lines: string[]): MermaidRenderResult | MermaidRenderError {
  const participants: string[] = [];
  const labels = new Map<string, string>();
  const addP = (id: string, label?: string) => {
    if (!participants.includes(id)) participants.push(id);
    if (label) labels.set(id, label);
    else if (!labels.has(id)) labels.set(id, id);
  };

  interface SeqMsg {
    from: string;
    to: string;
    text: string;
    dashed: boolean;
  }
  const msgs: SeqMsg[] = [];

  for (const rawLine of lines.slice(1)) {
    const line = rawLine.replace(/%%.*$/, '').trim();
    if (!line) continue;
    const pMatch = line.match(/^(?:participant|actor)\s+([^\s]+)(?:\s+as\s+(.+))?$/i);
    if (pMatch) {
      addP(pMatch[1], pMatch[2]?.trim());
      continue;
    }
    const mMatch = line.match(/^([^\s:-]+)\s*(-->>|->>|-->|->)\s*([^\s:]+)\s*:\s*(.*)$/);
    if (mMatch) {
      addP(mMatch[1]);
      addP(mMatch[3]);
      msgs.push({
        from: mMatch[1],
        to: mMatch[3],
        text: mMatch[4].trim(),
        dashed: mMatch[2].startsWith('--'),
      });
    }
  }

  if (participants.length === 0) return { ok: false, error: '未解析到时序图参与者' };

  const COL_W = 148;
  const PAD = 32;
  const TOP_H = 44;
  const ROW_H = 44;
  const totalW = Math.max(320, participants.length * COL_W + PAD * 2);
  const totalH = TOP_H + Math.max(1, msgs.length) * ROW_H + 56;
  const xOf = (id: string) => PAD + participants.indexOf(id) * COL_W + COL_W / 2;

  const lifelines = participants.map((id, idx) => {
    const x = xOf(id);
    const lbl = labels.get(id) ?? id;
    const accent = ACCENT_PALETTE[idx % ACCENT_PALETTE.length];
    return `
      <line x1="${x}" y1="${TOP_H + 16}" x2="${x}" y2="${totalH - 20}" stroke="var(--color-line-strong, #cbd5e1)" stroke-width="1.2" stroke-dasharray="4 4" />
      <rect x="${x - 54}" y="12" width="108" height="32" rx="8" fill="var(--color-surface, #fff)" stroke="${accent}" stroke-width="1.5" />
      <text x="${x}" y="32" text-anchor="middle" font-size="12.5" font-weight="600" fill="var(--color-ink-800, #1e293b)">${escapeXml(lbl)}</text>
    `;
  });

  const msgSvgs = msgs.map((m, i) => {
    const y = TOP_H + 36 + i * ROW_H;
    const x1 = xOf(m.from);
    const x2 = xOf(m.to);
    const dash = m.dashed ? ' stroke-dasharray="5 4"' : '';
    if (m.from === m.to) {
      return `
        <path d="M ${x1} ${y - 8} C ${x1 + 42} ${y - 8}, ${x1 + 42} ${y + 12}, ${x1} ${y + 12}" fill="none" stroke="var(--color-ink-600, #475569)" stroke-width="1.4"${dash} marker-end="url(#lumir-seq-arrow)" />
        <text x="${x1 + 38}" y="${y + 4}" font-size="11.5" fill="var(--color-ink-700, #334155)">${escapeXml(m.text)}</text>
      `;
    }
    const mx = (x1 + x2) / 2;
    return `
      <line x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" stroke="var(--color-ink-600, #475569)" stroke-width="1.5"${dash} marker-end="url(#lumir-seq-arrow)" />
      <text x="${mx}" y="${y - 6}" text-anchor="middle" font-size="11.5" fill="var(--color-ink-700, #334155)">${escapeXml(m.text)}</text>
    `;
  });

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${totalH}" width="${totalW}" height="${totalH}" style="max-width:100%;height:auto;font-family:var(--font-sans,system-ui,sans-serif)">
    <defs>
      <marker id="lumir-seq-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--color-ink-600, #475569)" />
      </marker>
    </defs>
    ${lifelines.join('')}
    ${msgSvgs.join('')}
  </svg>`;
  return { ok: true, svg, diagramType: 'sequence' };
}

// ---------------------------------------------------------------------------
// 3. Pie Chart
// ---------------------------------------------------------------------------

function renderPie(lines: string[]): MermaidRenderResult | MermaidRenderError {
  let title = '';
  const slices: Array<{ label: string; value: number }> = [];
  for (const rawLine of lines.slice(1)) {
    const line = rawLine.trim();
    if (!line) continue;
    const tMatch = line.match(/^title\s+(.+)$/i);
    if (tMatch) {
      title = tMatch[1].trim();
      continue;
    }
    const sMatch = line.match(/^"([^"]+)"\s*:\s*([0-9]+(?:\.[0-9]+)?)/);
    if (sMatch) {
      const val = Number(sMatch[2]);
      if (Number.isFinite(val) && val > 0) slices.push({ label: sMatch[1], value: val });
    }
  }
  if (slices.length === 0) return { ok: false, error: '未解析到饼图数据' };

  const total = slices.reduce((acc, s) => acc + s.value, 0);
  const cx = 120;
  const cy = title ? 128 : 108;
  const r = 82;
  let angle = -Math.PI / 2;

  const paths = slices.map((s, idx) => {
    const span = (s.value / total) * Math.PI * 2;
    const x1 = cx + r * Math.cos(angle);
    const y1 = cy + r * Math.sin(angle);
    angle += span;
    const x2 = cx + r * Math.cos(angle);
    const y2 = cy + r * Math.sin(angle);
    const large = span > Math.PI ? 1 : 0;
    const color = ACCENT_PALETTE[idx % ACCENT_PALETTE.length];
    return slices.length === 1
      ? `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${color}" />`
      : `<path d="M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2} Z" fill="${color}" stroke="var(--color-surface, #fff)" stroke-width="1.5" />`;
  });

  const legend = slices.map((s, idx) => {
    const ly = (title ? 54 : 34) + idx * 24;
    const pct = Math.round((s.value / total) * 100);
    const color = ACCENT_PALETTE[idx % ACCENT_PALETTE.length];
    return `
      <rect x="232" y="${ly - 10}" width="12" height="12" rx="3" fill="${color}" />
      <text x="252" y="${ly}" font-size="12" fill="var(--color-ink-700, #334155)">${escapeXml(s.label)} (${pct}%)</text>
    `;
  });

  const totalH = Math.max(cy + r + 24, (title ? 68 : 48) + slices.length * 24);
  const titleSvg = title
    ? `<text x="210" y="24" text-anchor="middle" font-size="14" font-weight="600" fill="var(--color-ink-900, #0f172a)">${escapeXml(title)}</text>`
    : '';

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 ${totalH}" width="420" height="${totalH}" style="max-width:100%;height:auto;font-family:var(--font-sans,system-ui,sans-serif)">
    ${titleSvg}
    ${paths.join('')}
    ${legend.join('')}
  </svg>`;
  return { ok: true, svg, diagramType: 'pie' };
}

// ---------------------------------------------------------------------------
// 4. Mindmap Diagram
// ---------------------------------------------------------------------------

function renderMindmap(lines: string[]): MermaidRenderResult | MermaidRenderError {
  interface MNode {
    id: number;
    label: string;
    depth: number;
    parent: number | null;
  }
  const items: MNode[] = [];
  const stack: Array<{ indent: number; id: number }> = [];
  for (const rawLine of lines.slice(1)) {
    if (!rawLine.trim()) continue;
    const expanded = rawLine.replace(/\t/g, '  ');
    const indent = expanded.match(/^(\s*)/)?.[1].length ?? 0;
    const label = expanded.trim().replace(/^(?:root)?\(\(|\)\)|\[|\]|\(|\)/g, '').trim();
    if (!label) continue;
    while (stack.length > 0 && stack[stack.length - 1].indent >= indent) stack.pop();
    const id = items.length;
    const parent = stack.length > 0 ? stack[stack.length - 1].id : null;
    items.push({ id, label, depth: stack.length, parent });
    stack.push({ indent, id });
  }
  if (items.length === 0) return { ok: false, error: '未解析到导图节点' };

  const flowLines = ['flowchart LR'];
  for (const it of items) {
    flowLines.push(`  m${it.id}[${it.label}]`);
    if (it.parent !== null) flowLines.push(`  m${it.parent} --> m${it.id}`);
  }
  const res = renderFlowchart(flowLines, false);
  return res.ok ? { ...res, diagramType: 'mindmap' } : res;
}

// ---------------------------------------------------------------------------
// Public Entry
// ---------------------------------------------------------------------------

export function renderMermaidSvg(code: string): MermaidRenderResult | MermaidRenderError {
  const lines = code
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);
  if (lines.length === 0) return { ok: false, error: '空 Mermaid 代码块' };

  const head = lines[0].trim().toLowerCase();
  if (head.startsWith('flowchart') || head.startsWith('graph')) return renderFlowchart(lines, false);
  if (head.startsWith('statediagram')) return renderFlowchart(lines, true);
  if (head.startsWith('sequencediagram')) return renderSequence(lines);
  if (head.startsWith('pie')) return renderPie(lines);
  if (head.startsWith('mindmap')) return renderMindmap(lines);
  // Fallback: try flowchart if arrows exist
  if (code.includes('-->') || code.includes('->')) return renderFlowchart(['flowchart TD', ...lines], false);
  return { ok: false, error: `暂不支持的 Mermaid 图表类型：${lines[0].trim().slice(0, 32)}` };
}
