import { describe, expect, it } from 'vitest';
import { buildSeedDb } from '@/data/seed';
import { buildVaultMarkdownMirrors, diffVaultMarkdownMirrors } from '@lumir/core/data/markdownMirror';
import { MemoryAssetStore } from '@lumir/core/data/assets';
import {
  removeCard,
  renameLibrary,
  setViewViewport,
  updateCardDoc,
  updateCardMeta,
} from '@lumir/core/domain/ops';
import { docFromMarkdown } from '@lumir/core/domain/richdoc';

describe('P0-1 Vault Markdown Mirror & Asset Sidecar', () => {
  it('generates frontmatter Markdown mirrors grouped by library without trashed cards', () => {
    const db = buildSeedDb();
    const visibleCount = db.cards.filter((c) => c.triageStatus !== 'trashed').length;
    const files = buildVaultMarkdownMirrors(db);

    expect(files.length).toBe(visibleCount);
    const paths = new Set(files.map((f) => f.relativePath.toLowerCase()));
    expect(paths.size).toBe(files.length);

    for (const file of files) {
      expect(file.relativePath.endsWith('.md')).toBe(true);
      expect(file.content.startsWith('---\n')).toBe(true);
      expect(file.content).toContain('\nid: ');
      expect(file.content).toContain('\nlibrary: ');
    }
  });

  it('includes icon, aliases, and structured properties in YAML frontmatter', () => {
    const db = buildSeedDb();
    const targetCard = db.cards.find((c) => c.cardType === 'note' && c.triageStatus !== 'trashed')!;
    const updated = updateCardMeta(db, targetCard.id, {
      icon: '🚀',
      aliases: ['AliasA', 'AliasB'],
      properties: { status: '进行中', score: 95, done: true, labels: ['p0', 'sync'] },
    });
    const files = buildVaultMarkdownMirrors(updated);
    const match = files.find((f) => f.content.includes(`id: ${targetCard.id}`));
    expect(match).toBeDefined();
    expect(match!.content).toContain('\nicon: 🚀');
    expect(match!.content).toContain('\naliases: [AliasA, AliasB]');
    expect(match!.content).toContain('\nprop_status: 进行中');
    expect(match!.content).toContain('\nprop_score: 95');
    expect(match!.content).toContain('\nprop_done: true');
    expect(match!.content).toContain('\nprop_labels: [p0, sync]');
  });

  it('computes incremental Markdown mirror deltas only for changed cards and paths', () => {
    const db = buildSeedDb();
    const first = diffVaultMarkdownMirrors(null, db);
    expect(first.fullSync).toBe(true);
    expect(first.upserts.length).toBeGreaterThan(0);
    expect(first.removes).toEqual([]);

    // 1. Non-card change (e.g. viewport pan/zoom) produces zero mirror work
    const firstView = db.views[0]!;
    const afterPan = setViewViewport(db, firstView.id, { x: 120, y: -80, zoom: 1.25 });
    const panDelta = diffVaultMarkdownMirrors(first.nextIndex, afterPan);
    expect(panDelta.fullSync).toBe(false);
    expect(panDelta.upserts).toEqual([]);
    expect(panDelta.removes).toEqual([]);

    // 2. Editing a single card updates only that card (and removes old path if title changed)
    const targetCard = afterPan.cards.find((c) => c.cardType === 'note' && c.triageStatus !== 'trashed')!;
    const oldPath = panDelta.nextIndex.entries.get(targetCard.id)!.relativePath;
    const afterEdit = updateCardDoc(
      afterPan,
      targetCard.id,
      docFromMarkdown('# 全新增量标题\n\n更新后的正文内容 #测试').blocks,
    );
    const editDelta = diffVaultMarkdownMirrors(panDelta.nextIndex, afterEdit);
    expect(editDelta.fullSync).toBe(false);
    expect(editDelta.upserts.length).toBe(1);
    expect(editDelta.upserts[0]!.content).toContain('全新增量标题');
    expect(editDelta.removes).toEqual([oldPath]);

    // 3. Removing a card adds only its path to removes
    const afterRemove = removeCard(afterEdit, targetCard.id);
    const removeDelta = diffVaultMarkdownMirrors(editDelta.nextIndex, afterRemove);
    expect(removeDelta.upserts).toEqual([]);
    expect(removeDelta.removes).toEqual([editDelta.upserts[0]!.relativePath]);

    // 4. Renaming a library migrates only cards in that library
    const userLib = afterRemove.libraries.find((l) => !l.isSystem)!;
    const libCardCount = afterRemove.cards.filter(
      (c) => c.libraryId === userLib.id && c.triageStatus !== 'trashed',
    ).length;
    const afterLibRename = renameLibrary(afterRemove, userLib.id, '重命名后的新主库');
    const renameDelta = diffVaultMarkdownMirrors(removeDelta.nextIndex, afterLibRename);
    expect(renameDelta.upserts.length).toBe(libCardCount);
    expect(renameDelta.removes.length).toBe(libCardCount);
    expect(renameDelta.upserts.every((f) => f.relativePath.startsWith('重命名后的新主库/'))).toBe(true);
  });

  it('stores and retrieves PDF text index pages in asset store', async () => {
    const store = new MemoryAssetStore();
    expect(await store.getPdfTextPages('asset_missing')).toBeNull();
    await store.putPdfTextPages('asset_pdf_1', ['Page 1 content', 'Page 2 content']);
    expect(await store.getPdfTextPages('asset_pdf_1')).toEqual(['Page 1 content', 'Page 2 content']);
    await store.deleteAsset('asset_pdf_1');
    expect(await store.getPdfTextPages('asset_pdf_1')).toBeNull();
  });
});
