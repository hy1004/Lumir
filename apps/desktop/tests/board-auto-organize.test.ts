import { describe, expect, it } from 'vitest';
import { organizeBoard } from '@lumir/core/domain/boardAutoOrganize';
import { checkInvariants } from '@lumir/core/domain/invariants';
import {
  addBoardEdge,
  createBoardSection,
  createLibrary,
  createView,
  emptyDb,
  insertCard,
  makeRichNoteCard,
  mountCardToView,
  setBoardLocked,
  updateBoardCardItem,
  updateBoardSection,
} from '@lumir/core/domain/ops';
import { buildSeedDb } from '@/data/seed';
import { selectBoardItems, selectBoardSections } from '@lumir/core/domain/selectors';
import { isViewCardItem, isViewSectionItem, viewEdges, type CrystalDb } from '@lumir/core/domain/types';

function makeEmptyBoard(): { db: CrystalDb; libraryId: string; viewId: string } {
  const base = emptyDb();
  const libRes = createLibrary(base, { title: '研究库', icon: '🧪' });
  const viewRes = createView(libRes.db, {
    libraryId: libRes.library.id,
    title: '测试白板',
    viewType: 'board',
  });
  return { db: viewRes.db, libraryId: libRes.library.id, viewId: viewRes.view!.id };
}

function addCardToBoard(
  db: CrystalDb,
  libraryId: string,
  viewId: string,
  title: string,
  body: string,
  x: number,
  y: number,
  sectionId: string | null = null,
): { db: CrystalDb; itemId: string } {
  const card = makeRichNoteCard({ libraryId, markdown: `# ${title}\n\n${body}` });
  const db1 = insertCard(db, card);
  const res = mountCardToView(db1, viewId, card.id, {
    x,
    y,
    sectionId,
  });
  return { db: res.db, itemId: res.item!.id };
}

describe('Board Auto-Organize Engine', () => {
  it('gentle mode resolves overlapping sections and cards while keeping locked items fixed', () => {
    let { db, libraryId, viewId } = makeEmptyBoard();
    const secA = createBoardSection(db, { viewId, title: '模块 A', x: 100, y: 100 });
    db = secA.db;
    const secB = createBoardSection(db, { viewId, title: '模块 B', x: 120, y: 110 }); // 重叠在 A 上
    db = secB.db;

    const c1 = addCardToBoard(db, libraryId, viewId, 'A1', '内容一', 110, 140, secA.section!.id);
    db = c1.db;
    const c2 = addCardToBoard(db, libraryId, viewId, 'A2', '内容二', 115, 145, secA.section!.id);
    db = c2.db;
    const c3 = addCardToBoard(db, libraryId, viewId, 'B1', '内容三', 130, 150, secB.section!.id);
    db = c3.db;

    // 放一张锁定散卡，验证整理绝不移动它
    const lockedCard = addCardToBoard(db, libraryId, viewId, '锁定卡', '钉死在此处', 160, 160, null);
    db = updateBoardCardItem(lockedCard.db, lockedCard.itemId, { locked: true });

    const { db: next, summary } = organizeBoard(db, viewId, { mode: 'gentle' });
    expect(summary.changed).toBe(true);
    expect(summary.skippedLocked).toBeGreaterThanOrEqual(1);
    expect(checkInvariants(next)).toEqual([]);

    // 锁定卡纹丝不动
    const afterLocked = next.viewItems.find((i) => i.id === lockedCard.itemId);
    expect(afterLocked && isViewCardItem(afterLocked)).toBe(true);
    if (afterLocked && isViewCardItem(afterLocked)) {
      expect(afterLocked.posX).toBe(160);
      expect(afterLocked.posY).toBe(160);
    }

    // 分区 A 与 B 的视觉外框不再重叠
    const sections = selectBoardSections(next, viewId);
    expect(sections).toHaveLength(2);
    const [bA, bB] = sections.map((s) => s.bounds);
    const overlap =
      bA.x < bB.x + bB.width &&
      bA.x + bA.width > bB.x &&
      bA.y < bB.y + bB.height &&
      bA.y + bA.height > bB.y;
    expect(overlap).toBe(false);
  });

  it('flow mode layers connected DAG with cycle protection and puts isolated cards aside', () => {
    let { db, libraryId, viewId } = makeEmptyBoard();
    // 故意把顺序打乱（C 在最左，A 在最右），验证 flow 能按箭头方向重新分层
    const a = addCardToBoard(db, libraryId, viewId, '步骤 1', '输入', 900, 300);
    db = a.db;
    const b = addCardToBoard(db, libraryId, viewId, '步骤 2', '处理', 500, 300);
    db = b.db;
    const c = addCardToBoard(db, libraryId, viewId, '步骤 3', '输出', 100, 300);
    db = c.db;
    const iso = addCardToBoard(db, libraryId, viewId, '孤立灵感', '无连线', 200, 200);
    db = iso.db;

    db = addBoardEdge(db, viewId, a.itemId, b.itemId, { fromAnchor: 'left', toAnchor: 'right' });
    db = addBoardEdge(db, viewId, b.itemId, c.itemId, { fromAnchor: 'left', toAnchor: 'right' });
    // 加一条反馈回边 C -> B 形成局部环（A 仍为入度 0 源点），验证破环保护且主干 A -> B -> C 顺序正确
    db = addBoardEdge(db, viewId, c.itemId, b.itemId);

    const { db: next, summary } = organizeBoard(db, viewId, { mode: 'flow' });
    expect(summary.changed).toBe(true);
    expect(checkInvariants(next)).toEqual([]);

    const posOf = (id: string) => {
      const it = next.viewItems.find((e) => e.id === id);
      if (!it || !isViewCardItem(it)) throw new Error('missing card');
      return { x: it.posX ?? 0, y: it.posY ?? 0 };
    };
    const pA = posOf(a.itemId);
    const pB = posOf(b.itemId);
    const pC = posOf(c.itemId);
    const pIso = posOf(iso.itemId);

    // 卡片流默认 LR：A 在 B 左侧，B 在 C 左侧，孤立卡在主流程最右侧独立列
    expect(pA.x).toBeLessThan(pB.x);
    expect(pB.x).toBeLessThan(pC.x);
    expect(pIso.x).toBeGreaterThan(pC.x);

    // 跨单元旧手工锚点应被清空，让渲染层自动选择最短直达边
    const view = next.views.find((v) => v.id === viewId)!;
    const edges = viewEdges(view);
    expect(edges.every((e) => e.fromAnchor === undefined && e.toAnchor === undefined)).toBe(true);
  });

  it('grid mode arranges nested sections bottom-up and packs loose cards below', () => {
    let { db, libraryId, viewId } = makeEmptyBoard();
    const parent = createBoardSection(db, { viewId, title: '顶层章节', x: 300, y: 400 });
    db = parent.db;
    const child = createBoardSection(db, {
      viewId,
      title: '嵌套子节',
      x: 340,
      y: 460,
      color: 'jade',
      parentItemId: parent.section!.id,
    });
    db = child.db;
    const other = createBoardSection(db, { viewId, title: '另一顶层', x: 310, y: 410 });
    db = other.db;

    db = addCardToBoard(db, libraryId, viewId, '子节卡 1', '细节', 900, 900, child.section!.id).db;
    db = addCardToBoard(db, libraryId, viewId, '顶层卡 1', '概览', 800, 800, parent.section!.id).db;
    db = addCardToBoard(db, libraryId, viewId, '另一卡 1', '对比', 700, 700, other.section!.id).db;
    const loose = addCardToBoard(db, libraryId, viewId, '游离速记', '待归组', 50, 50, null);
    db = loose.db;

    const { db: next, summary } = organizeBoard(db, viewId, { mode: 'grid' });
    expect(summary.changed).toBe(true);
    expect(checkInvariants(next)).toEqual([]);

    const topSections = selectBoardSections(next, viewId).filter((g) => g.depth === 0);
    expect(topSections).toHaveLength(2);
    const maxSecBottom = Math.max(...topSections.map((g) => g.bounds.y + g.bounds.height));
    const looseItem = next.viewItems.find((e) => e.id === loose.itemId);
    expect(looseItem && isViewCardItem(looseItem)).toBe(true);
    if (looseItem && isViewCardItem(looseItem)) {
      expect(looseItem.posY ?? 0).toBeGreaterThanOrEqual(maxSecBottom);
    }
  });

  it('cluster mode groups loose cards by topic into new sections while preserving locked loose cards', () => {
    let { db, libraryId, viewId } = makeEmptyBoard();
    db = addCardToBoard(db, libraryId, viewId, 'Transformer 注意力机制', 'Self-Attention QKV #LLM', 100, 100).db;
    db = addCardToBoard(db, libraryId, viewId, 'RoPE 旋转位置编码', 'Attention 序列位置外推 #LLM', 600, 500).db;
    db = addCardToBoard(db, libraryId, viewId, '手冲咖啡萃取参数', '研磨度 水温 闷蒸时间 #生活', 200, 700).db;
    db = addCardToBoard(db, libraryId, viewId, '浅烘耶加雪菲风味', '手冲咖啡 柑橘花香 萃取 #生活', 750, 150).db;
    const lockedLoose = addCardToBoard(db, libraryId, viewId, '固定便签', '不要动我 #杂项', 420, 420);
    db = updateBoardCardItem(lockedLoose.db, lockedLoose.itemId, { locked: true });

    const { db: next, summary } = organizeBoard(db, viewId, { mode: 'cluster' });
    expect(summary.changed).toBe(true);
    expect(summary.createdSections).toBeGreaterThanOrEqual(2);
    expect(checkInvariants(next)).toEqual([]);

    const created = next.viewItems.filter(
      (i): i is Extract<typeof i, { itemKind: 'section' }> => i.viewId === viewId && isViewSectionItem(i),
    );
    expect(created.length).toBeGreaterThanOrEqual(2);
    expect(created.every((s) => s.title.trim().length > 0)).toBe(true);

    // 锁定散卡未被强行归入新建分区且坐标未变
    const afterLocked = next.viewItems.find((i) => i.id === lockedLoose.itemId);
    expect(afterLocked && isViewCardItem(afterLocked)).toBe(true);
    if (afterLocked && isViewCardItem(afterLocked)) {
      expect(afterLocked.parentItemId ?? null).toBeNull();
      expect(afterLocked.posX).toBe(420);
      expect(afterLocked.posY).toBe(420);
    }
  });

  it('passes all invariants across all 4 modes on seed whiteboard and respects boardLocked', () => {
    const seed = buildSeedDb();
    const boardView = seed.views.find((v) => v.viewType === 'board');
    expect(boardView).toBeDefined();
    if (!boardView) return;

    for (const mode of ['gentle', 'flow', 'grid', 'cluster'] as const) {
      const { db: next } = organizeBoard(seed, boardView.id, { mode });
      expect(checkInvariants(next)).toEqual([]);
      expect(selectBoardItems(next, boardView.id).length).toBe(selectBoardItems(seed, boardView.id).length);
    }

    // 锁定白板或锁定分区应跳过修改
    const lockedBoardDb = setBoardLocked(seed, boardView.id, true);
    const lockedRes = organizeBoard(lockedBoardDb, boardView.id, { mode: 'grid' });
    expect(lockedRes.summary.changed).toBe(false);
    expect(lockedRes.db).toBe(lockedBoardDb);

    const firstSection = selectBoardSections(seed, boardView.id)[0];
    if (firstSection) {
      const secLockedDb = updateBoardSection(seed, firstSection.section.id, { locked: true });
      const res = organizeBoard(secLockedDb, boardView.id, { mode: 'grid' });
      const afterSec = res.db.viewItems.find((i) => i.id === firstSection.section.id);
      expect(afterSec && isViewSectionItem(afterSec)).toBe(true);
      if (afterSec && isViewSectionItem(afterSec)) {
        expect(afterSec.posX).toBe(firstSection.section.posX);
        expect(afterSec.posY).toBe(firstSection.section.posY);
      }
      expect(checkInvariants(res.db)).toEqual([]);
    }
  });
});
