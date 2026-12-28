import { describe, expect, it } from 'vitest';
import { checkInvariants } from '@lumir/core/domain/invariants';
import { computeTaskRollup, layoutMindmap } from '@lumir/core/domain/layout';
import { normalizeDb } from '@lumir/core/domain/migrate';
import {
  addBoardEdge,
  addBoardTextNode,
  addFloatingViewNode,
  addKanbanCard,
  addMindmapBoundary,
  addMindmapRelation,
  addMindmapSummary,
  addViewNode,
  alignBoardItems,
  createLibrary,
  createPdfExcerptCard,
  createView,
  deleteViewNode,
  emptyDb,
  importMindmapOutline,
  insertCard,
  insertParentViewNode,
  linkUnlinkedMention,
  makeRichNoteCard,
  mountCardToView,
  outdentViewNode,
  removeBoardTextNode,
  removeMindmapBoundary,
  removeMindmapRelation,
  removeMindmapSummary,
  reorderViewColumns,
  reverseBoardEdge,
  updateBoardCardItem,
  updateBoardEdge,
  updateBoardTextNode,
  updateCardMeta,
  updateKanbanColumnMeta,
  updateKanbanViewConfig,
  updateLibraryPropertySchema,
  updateMindmapBoundary,
  updateMindmapRelation,
  updateMindmapSummary,
  updateViewNodeExtras,
} from '@lumir/core/domain/ops';
import { blocksFromMarkdown, markdownFromBlocks } from '@lumir/core/domain/richdoc';
import { searchIndexedCards } from '@lumir/core/domain/searchIndex';
import {
  cardMatchesTag,
  findShortestGraphPath,
  selectKnowledgeGraph,
  selectRootViewNode,
  selectUnlinkedMentions,
} from '@lumir/core/domain/selectors';
import {
  DEFAULT_MINDMAP_STYLE,
  viewColumns,
  viewEdges,
  type ViewCardItem,
  type ViewNodeItem,
} from '@lumir/core/domain/types';
import { importMarkdownVaultFiles, parseYamlFrontmatter } from '@lumir/core/lib/markdownImport';
import { renderMermaidSvg } from '@lumir/core/lib/mermaidRender';
import { buildMindmapOpml, buildMindmapSvg } from '@/lib/mindmapExport';

function createFixtureDb() {
  const base = emptyDb();
  const libRes = createLibrary(base, { title: '知识实验室' });
  return { db: libRes.db, libraryId: libRes.library.id };
}

describe('Benchmark Upgrades — Notion Pro (Meta, Database, Kanban, Mermaid, Callouts)', () => {
  it('updates page icon, cover, aliases, structured properties, and library property schema with invariant round-trip', () => {
    const { db: db0, libraryId } = createFixtureDb();
    const card = makeRichNoteCard({
      markdown: '# 产品路线图\n内容正文',
      capturedDate: '2026-04-01 10:00',
      libraryId,
    });
    let db = insertCard(db0, card);

    db = updateCardMeta(db, card.id, {
      icon: '🚀',
      cover: 'gradient:ocean',
      aliases: ['Roadmap', 'Q2计划', 'Roadmap'],
      properties: { status: '进行中', priority: '高', score: 95, done: false },
    });
    db = updateLibraryPropertySchema(db, libraryId, [
      { key: 'status', label: '状态', type: 'select', options: ['待办', '进行中', '已完成'] },
      { key: 'score', label: '评分', type: 'number', width: 100 },
    ]);

    const updatedCard = db.cards.find((c) => c.id === card.id)!;
    expect(updatedCard.icon).toBe('🚀');
    expect(updatedCard.cover).toBe('gradient:ocean');
    expect(updatedCard.aliases).toEqual(['Roadmap', 'Q2计划']);
    expect(updatedCard.properties).toEqual({
      status: '进行中',
      priority: '高',
      score: 95,
      done: false,
    });

    const lib = db.libraries.find((l) => l.id === libraryId)!;
    expect(lib.propertySchema?.map((p) => p.key)).toEqual(['status', 'score']);

    expect(checkInvariants(db)).toEqual([]);
    const normalized = normalizeDb(db);
    expect(normalized.cards.find((c) => c.id === card.id)?.properties?.score).toBe(95);
    expect(normalized.libraries.find((l) => l.id === libraryId)?.propertySchema?.length).toBe(2);
  });

  it('supports Kanban Pro column meta (color/wipLimit/collapsed), reorder, arbitrary-column quick add, and view config', () => {
    const { db: db0, libraryId } = createFixtureDb();
    const viewRes = createView(db0, { libraryId, title: '迭代看板', viewType: 'kanban' });
    let db = viewRes.db;
    const viewId = viewRes.view.id;
    const cols = viewColumns(viewRes.view);
    expect(cols.length).toBeGreaterThanOrEqual(3);

    db = updateKanbanColumnMeta(db, viewId, cols[1], {
      color: 'indigo',
      wipLimit: 3,
      collapsed: true,
    });
    const reordered = [cols[2], cols[0], cols[1], ...cols.slice(3)];
    db = reorderViewColumns(db, viewId, reordered);
    const added = addKanbanCard(db, viewId, cols[1], '上线前安全复核');
    expect(added.card).not.toBeNull();
    db = added.db;
    db = updateKanbanViewConfig(db, viewId, {
      kanbanShowCover: true,
      kanbanVisibleProps: ['status', 'priority'],
    });

    const v = db.views.find((x) => x.id === viewId)!;
    expect(v.config?.columns).toEqual(reordered);
    expect(v.config?.columnMeta?.[cols[1]]).toEqual({
      color: 'indigo',
      wipLimit: 3,
      collapsed: true,
    });
    expect(v.config?.kanbanShowCover).toBe(true);
    expect(v.config?.kanbanVisibleProps).toEqual(['status', 'priority']);
    expect(checkInvariants(db)).toEqual([]);
  });

  it('round-trips GFM Callouts and renders all 5 Mermaid diagram families offline to SVG', () => {
    const md = '> [!TIP]\n> 善用双链与白板空间化整理';
    const blocks = blocksFromMarkdown(md);
    expect(blocks[0]?.type).toBe('callout');
    expect(blocks[0]?.props?.icon).toBe('tip');
    expect(markdownFromBlocks(blocks)).toContain('> [!TIP]');

    const samples: Array<{ code: string; kind: string }> = [
      { code: 'flowchart LR\nA[输入] --> B{判断}\nB -->|是| C((完成))', kind: 'flowchart' },
      { code: 'sequenceDiagram\nAlice->>Bob: 你好\nBob-->>Alice: 收到', kind: 'sequence' },
      { code: 'pie title 占比\n"研发" : 60\n"设计" : 40', kind: 'pie' },
      { code: 'stateDiagram-v2\n[*] --> Active\nActive --> [*]', kind: 'state' },
      { code: 'mindmap\n  root((核心))\n    分支A\n    分支B', kind: 'mindmap' },
    ];
    for (const s of samples) {
      const res = renderMermaidSvg(s.code);
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.diagramType).toBe(s.kind);
        expect(res.svg).toContain('<svg');
        expect(res.svg).toContain('</svg>');
      }
    }
  });
});

describe('Benchmark Upgrades — Obsidian Pro (Nested Tags, Aliases, Unlinked Mentions, Search, Graph, Vault Import)', () => {
  it('supports nested #parent/child tags, alias-aware unlinked mentions, one-click link conversion, and advanced search operators', () => {
    const { db: db0, libraryId } = createFixtureDb();
    const targetCard = makeRichNoteCard({
      markdown: '# 注意力机制\n核心论文笔记 #AI/Transformer/Attention',
      capturedDate: '2026-04-02 09:00',
      libraryId,
    });
    let db = insertCard(db0, targetCard);
    db = updateCardMeta(db, targetCard.id, { aliases: ['Self-Attention'] });

    const sourceCard = makeRichNoteCard({
      markdown: '# 架构综述\n本文对比了 Self-Attention 与传统 RNN 的计算复杂度。 #AI/Architecture',
      capturedDate: '2026-04-03 09:00',
      libraryId,
    });
    db = insertCard(db, sourceCard);

    // 嵌套标签前缀匹配
    const savedTarget = db.cards.find((c) => c.id === targetCard.id)!;
    expect(cardMatchesTag(savedTarget, 'AI')).toBe(true);
    expect(cardMatchesTag(savedTarget, 'AI/Transformer')).toBe(true);
    expect(cardMatchesTag(savedTarget, 'AI/Transformer/Attention')).toBe(true);
    expect(cardMatchesTag(savedTarget, 'AI/Other')).toBe(false);

    // 别名感知未链接提及 + 一键转双链
    const mentions = selectUnlinkedMentions(db, targetCard.id);
    expect(mentions.length).toBe(1);
    expect(mentions[0].sourceCard.id).toBe(sourceCard.id);
    expect(mentions[0].matchedTerm).toBe('Self-Attention');

    db = linkUnlinkedMention(db, sourceCard.id, targetCard.id, 'Self-Attention');
    const afterMentions = selectUnlinkedMentions(db, targetCard.id);
    expect(afterMentions.length).toBe(0);
    expect(checkInvariants(db)).toEqual([]);

    // 高级搜索操作符：/regex/ 与 title:
    const regexHits = searchIndexedCards(db, '/RNN|Transformer/');
    expect(regexHits.map((r) => r.record.card.id)).toContain(sourceCard.id);
    const titleHits = searchIndexedCards(db, 'title:架构综述');
    expect(titleHits.map((r) => r.record.card.id)).toEqual([sourceCard.id]);
  });

  it('computes directional knowledge graph metadata and shortest path between two cards', () => {
    const { db: db0, libraryId } = createFixtureDb();
    let gDb = db0;
    const n1 = makeRichNoteCard({ markdown: '# AlphaNode\n关联 BetaNode', capturedDate: '2026-04-01 08:00', libraryId });
    const n2 = makeRichNoteCard({ markdown: '# BetaNode\n关联 GammaNode', capturedDate: '2026-04-01 08:01', libraryId });
    const n3 = makeRichNoteCard({ markdown: '# GammaNode\n终点', capturedDate: '2026-04-01 08:02', libraryId });
    gDb = insertCard(insertCard(insertCard(gDb, n1), n2), n3);
    gDb = linkUnlinkedMention(gDb, n1.id, n2.id, 'BetaNode');
    gDb = linkUnlinkedMention(gDb, n2.id, n3.id, 'GammaNode');

    const graph = selectKnowledgeGraph(gDb, { maxHops: 2 });
    const directEdge = graph.edges.find(
      (e) =>
        (e.source === n1.id && e.target === n2.id) || (e.source === n2.id && e.target === n1.id),
    );
    expect(directEdge?.directedFrom).toBe(n1.id);
    expect(directEdge?.directedTo).toBe(n2.id);

    const path = findShortestGraphPath(graph, n1.id, n3.id);
    expect(path).toEqual([n1.id, n2.id, n3.id]);
  });

  it('imports an Obsidian Markdown Vault with YAML frontmatter, nested folders, and two-pass [[wikilinks]]', () => {
    const { db: db0, libraryId } = createFixtureDb();
    const parsed = parseYamlFrontmatter(
      '---\ntags: [PKM/Obsidian, Graph]\naliases: ["知识图谱"]\nicon: "🧠"\nstatus: 已完成\n---\n# 图谱\n正文',
    );
    expect(parsed.tags).toEqual(['PKM/Obsidian', 'Graph']);
    expect(parsed.aliases).toEqual(['知识图谱']);
    expect(parsed.icon).toBe('🧠');
    expect(parsed.properties.status).toBe('已完成');

    const res = importMarkdownVaultFiles(
      db0,
      [
        {
          relativePath: 'Research/AI/Attention.md',
          content: '---\ntags: [AI/NLP]\naliases: [Attn]\n---\n# Attention\n核心机制',
        },
        {
          relativePath: 'Research/Overview.md',
          content: '# Overview\n参见 [[Attention|注意力详解]] 与 ![[Attention]]',
        },
      ],
      { targetLibraryId: libraryId },
    );

    expect(res.importedCount).toBe(2);
    expect(res.db.libraries.find((l) => l.id === libraryId)?.folders?.length).toBeGreaterThanOrEqual(2);
    expect(res.resolvedLinks).toBeGreaterThanOrEqual(2);
    expect(checkInvariants(res.db)).toEqual([]);
  });
});

describe('Benchmark Upgrades — XMind Pro (Fishbone/Brace, Floating Topics, Elements, Rollup, Outline, Export)', () => {
  it('layouts fishbone & brace structures, supports floating topics, parent insertion, outdent, subtree vs promote-keep deletion, and rollup', () => {
    const { db: db0, libraryId } = createFixtureDb();
    const vRes = createView(db0, { libraryId, title: '根因分析', viewType: 'mindmap' });
    let db = vRes.db;
    const viewId = vRes.view.id;
    const root = selectRootViewNode(db, viewId)!;

    // 智能粘贴大纲（含任务复选框）
    const pasted = importMindmapOutline(
      db,
      viewId,
      root.id,
      '- 人力因素\n  - [x] 培训到位\n  - [ ] 排班优化\n- 流程因素\n  - 审批过长',
    );
    expect(pasted.createdNodeIds.length).toBe(5);
    db = pasted.db;

    const hrNodeId = pasted.createdNodeIds[0];
    const trainNodeId = pasted.createdNodeIds[1];
    const scheduleNodeId = pasted.createdNodeIds[2];
    const processNodeId = pasted.createdNodeIds[3];

    // 任务进度汇总（Rollup）
    const allNodes = db.viewItems.filter(
      (i): i is ViewNodeItem => i.viewId === viewId && i.itemKind === 'node',
    );
    const rollup = computeTaskRollup(allNodes);
    expect(rollup.get(hrNodeId)).toEqual({ done: 1, total: 2 });
    expect(rollup.get(root.id)).toEqual({ done: 1, total: 2 });

    // 自由主题（Floating Topic）不破坏单中心根不变量
    const fl = addFloatingViewNode(db, viewId, '灵感备忘', { x: 420, y: 260 });
    expect(fl.node?.isFloating).toBe(true);
    db = fl.db;
    expect(selectRootViewNode(db, viewId)?.id).toBe(root.id);

    // 跨分支关联 / 概要 / 外框 + 节点备注/标签/外链
    db = updateViewNodeExtras(db, hrNodeId, {
      note: 'Q2 重点排查',
      labels: ['高优', '团队'],
      hyperlink: 'https://example.com/plan',
      callout: '需周会同步',
    });
    db = addMindmapRelation(db, viewId, hrNodeId, processNodeId, '影响');
    db = addMindmapSummary(db, viewId, [trainNodeId, scheduleNodeId], '人力改善项');
    db = addMindmapBoundary(db, viewId, [hrNodeId, trainNodeId, scheduleNodeId], '核心域', 'indigo');

    const vAfter = db.views.find((v) => v.id === viewId)!;
    const relId = vAfter.config!.mindmapRelations![0].id;
    const sumId = vAfter.config!.mindmapSummaries![0].id;
    const bndId = vAfter.config!.mindmapBoundaries![0].id;
    db = updateMindmapRelation(db, viewId, relId, { label: '直接导致' });
    db = updateMindmapSummary(db, viewId, sumId, { title: '人力行动项' });
    db = updateMindmapBoundary(db, viewId, bndId, { color: 'emerald' });

    expect(checkInvariants(db)).toEqual([]);
    const normalized = normalizeDb(db);
    expect(normalized.views.find((v) => v.id === viewId)?.config?.mindmapRelations?.length).toBe(1);

    // 鱼骨图 & 括号图布局 + SVG / OPML 导出
    const finalNodes = db.viewItems.filter(
      (i): i is ViewNodeItem => i.viewId === viewId && i.itemKind === 'node',
    );
    const fishLayout = layoutMindmap(finalNodes, { mode: 'fishbone', cardCounts: new Map() });
    const braceLayout = layoutMindmap(finalNodes, { mode: 'brace', cardCounts: new Map() });
    expect(fishLayout.nodes.length).toBe(finalNodes.length);
    expect(braceLayout.nodes.length).toBe(finalNodes.length);
    expect(fishLayout.edges.some((e) => e.orientation === 'fishbone')).toBe(true);
    expect(braceLayout.edges.some((e) => e.orientation === 'brace')).toBe(true);

    const svg = buildMindmapSvg(braceLayout, DEFAULT_MINDMAP_STYLE, {
      relations: db.views.find((v) => v.id === viewId)?.config?.mindmapRelations,
      summaries: db.views.find((v) => v.id === viewId)?.config?.mindmapSummaries,
      boundaries: db.views.find((v) => v.id === viewId)?.config?.mindmapBoundaries,
    });
    expect(svg).toContain('<svg');
    expect(svg).toContain('人力行动项');

    const opml = buildMindmapOpml('根因分析', finalNodes);
    expect(opml).toContain('<opml version="2.0">');
    expect(opml).toContain('人力因素');

    // 插入父主题 + 升级（outdent）+ 删子树 vs 保留子节点删除
    const ins = insertParentViewNode(db, trainNodeId, '人员发展');
    expect(ins.node).not.toBeNull();
    db = ins.db;
    db = outdentViewNode(db, trainNodeId);
    expect(checkInvariants(db)).toEqual([]);

    const beforeDel = db;
    const delSubtree = deleteViewNode(beforeDel, hrNodeId, 'subtree');
    expect(delSubtree.viewItems.some((i) => i.id === scheduleNodeId)).toBe(false);
    const delPromote = deleteViewNode(beforeDel, hrNodeId, 'promote-keep');
    expect(delPromote.viewItems.some((i) => i.id === hrNodeId)).toBe(false);
    expect(delPromote.viewItems.some((i) => i.id === scheduleNodeId)).toBe(true);

    // 清理关联/概要/外框
    db = removeMindmapRelation(db, viewId, relId);
    db = removeMindmapSummary(db, viewId, sumId);
    db = removeMindmapBoundary(db, viewId, bndId);
    expect(checkInvariants(db)).toEqual([]);
  });
});

describe('Benchmark Upgrades — Heptabase Pro (Rich Edges, Card Colors, Alignment, Text/Sticky/Portal, PDF Highlights)', () => {
  it('supports rich board edges, card colors, 8-mode alignment/distribution, sticky/text/portal nodes, and colored PDF excerpts', () => {
    const { db: db0, libraryId } = createFixtureDb();
    const bRes = createView(db0, { libraryId, title: '架构白板', viewType: 'board' });
    let db = bRes.db;
    const viewId = bRes.view.id;

    const c1 = makeRichNoteCard({ markdown: '# 卡1', capturedDate: '2026-04-01 10:00', libraryId });
    const c2 = makeRichNoteCard({ markdown: '# 卡2', capturedDate: '2026-04-01 10:01', libraryId });
    const c3 = makeRichNoteCard({ markdown: '# 卡3', capturedDate: '2026-04-01 10:02', libraryId });
    db = insertCard(insertCard(insertCard(db, c1), c2), c3);

    const m1 = mountCardToView(db, viewId, c1.id, { x: 40, y: 100 });
    db = m1.db;
    const m2 = mountCardToView(db, viewId, c2.id, { x: 260, y: 180 });
    db = m2.db;
    const m3 = mountCardToView(db, viewId, c3.id, { x: 700, y: 320 });
    db = m3.db;

    const id1 = m1.item!.id;
    const id2 = m2.item!.id;
    const id3 = m3.item!.id;

    // 卡片语义色标
    db = updateBoardCardItem(db, id1, { cardColor: 'emerald' });
    expect((db.viewItems.find((i) => i.id === id1) as ViewCardItem).cardColor).toBe('emerald');

    // 丰富连线样式（曲线/直线/折线、虚线、双向箭头、颜色）+ 反转保留样式
    db = addBoardEdge(db, viewId, id1, id2);
    const edgeId = viewEdges(db.views.find((v) => v.id === viewId)!)[0].id;
    db = updateBoardEdge(db, viewId, edgeId, {
      label: '依赖',
      style: 'elbow',
      dashed: true,
      arrow: 'both',
      color: 'amber',
    });
    db = reverseBoardEdge(db, viewId, edgeId);
    const reversed = viewEdges(db.views.find((v) => v.id === viewId)!)[0];
    expect(reversed.fromItemId).toBe(id2);
    expect(reversed.style).toBe('elbow');
    expect(reversed.dashed).toBe(true);
    expect(reversed.arrow).toBe('both');
    expect(reversed.color).toBe('amber');

    // 多选对齐（左对齐 & 水平等距分布）
    const alignedTop = alignBoardItems(db, viewId, [id1, id2, id3], 'top');
    const yValues = [id1, id2, id3].map(
      (id) => (alignedTop.viewItems.find((i) => i.id === id) as ViewCardItem).posY,
    );
    expect(new Set(yValues).size).toBe(1);

    const distH = alignBoardItems(db, viewId, [id1, id2, id3], 'distribute-h');
    const x1 = (distH.viewItems.find((i) => i.id === id1) as ViewCardItem).posX!;
    const x2 = (distH.viewItems.find((i) => i.id === id2) as ViewCardItem).posX!;
    const x3 = (distH.viewItems.find((i) => i.id === id3) as ViewCardItem).posX!;
    expect(Math.abs((x2 - x1) - (x3 - x2))).toBeLessThanOrEqual(2);

    // 白板便签 / 纯文本 / 嵌套视图传送门 CRUD
    const sticky = addBoardTextNode(db, viewId, {
      kind: 'sticky',
      text: '待验证假设',
      posX: 120,
      posY: 420,
      color: 'amber',
    });
    expect(sticky.node).not.toBeNull();
    db = sticky.db;
    db = updateBoardTextNode(db, viewId, sticky.node!.id, { text: '已确认假设', color: 'emerald' });
    expect(db.views.find((v) => v.id === viewId)?.config?.boardTextNodes?.[0].text).toBe('已确认假设');

    // PDF 多色高亮摘录卡片
    const pdfView = createView(db, {
      libraryId,
      title: 'Attention.pdf',
      viewType: 'pdf',
      pdf: { assetId: 'asset_demo', fileName: 'Attention.pdf', pageCount: 12, currentPage: 1 },
    });
    db = pdfView.db;
    const excerpt = createPdfExcerptCard(db, {
      viewId: pdfView.view.id,
      page: 3,
      anchorRect: { x: 0.1, y: 0.2, width: 0.5, height: 0.08 },
      highlightColor: 'jade',
      doc: { version: 1, blocks: [{ type: 'quote', content: [{ type: 'text', text: 'Attention is all you need.' }] }] },
    });
    expect(excerpt?.item.highlightColor).toBe('jade');
    db = excerpt!.db;

    expect(checkInvariants(db)).toEqual([]);
    const normalized = normalizeDb(db);
    expect(normalized.views.find((v) => v.id === viewId)?.config?.boardTextNodes?.length).toBe(1);
    expect(
      (normalized.viewItems.find((i) => i.id === excerpt!.item.id) as ViewCardItem).highlightColor,
    ).toBe('jade');

    db = removeBoardTextNode(db, viewId, sticky.node!.id);
    expect(db.views.find((v) => v.id === viewId)?.config?.boardTextNodes).toBeUndefined();
    expect(checkInvariants(db)).toEqual([]);
  });
});
