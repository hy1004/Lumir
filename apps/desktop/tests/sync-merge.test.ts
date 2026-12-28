import { describe, expect, it } from 'vitest';
import {
  DEFAULT_WEBDAV_CONFIG,
  S3_PRESETS,
  isRemoteSyncConfigured,
  remoteSyncProviderLabel,
} from '@/data/tauriFs';
import { buildSeedDb } from '@/data/seed';
import { checkInvariants } from '@lumir/core/domain/invariants';
import {
  createLibrary,
  createLibraryFolder,
  createView,
  insertCard,
  makeRichNoteCard,
  removeCard,
  setPrefs,
  setViewViewport,
  updateCardDoc,
} from '@lumir/core/domain/ops';
import { docFromMarkdown } from '@lumir/core/domain/richdoc';
import { hasSyncRelevantChanges, mergeCrystalDb, rebaseSyncResult } from '@lumir/core/domain/syncMerge';
import { UNCATEGORIZED_LIB_ID, isNoteCard, type CrystalDb } from '@lumir/core/domain/types';

function cloneDb(db: CrystalDb): CrystalDb {
  return JSON.parse(JSON.stringify(db)) as CrystalDb;
}

describe('Entity-level 3-Way Merge Engine (syncMerge)', () => {
  it('auto-merges disjoint edits on two devices cleanly with zero conflict copies', () => {
    const base = buildSeedDb();
    let local = cloneDb(base);
    let remote = cloneDb(base);

    const baseCards = base.cards.filter((c) => c.cardType === 'note' && c.triageStatus !== 'trashed');
    const card1 = baseCards[0]!;
    const card2 = baseCards[1]!;

    // Device A edits Card 1 and adds a new card + view
    local = updateCardDoc(local, card1.id, docFromMarkdown('# 设备 A 更新了卡片 1\n\n新内容 A').blocks);
    local = insertCard(
      local,
      makeRichNoteCard({
        id: 'crd_dev_a_new',
        libraryId: UNCATEGORIZED_LIB_ID,
        markdown: '# 设备 A 新建卡片\n\n独立灵感 A',
        createdAt: Date.now() + 100,
        updatedAt: Date.now() + 100,
      }),
    );
    local = createView(local, {
      libraryId: UNCATEGORIZED_LIB_ID,
      title: '设备 A 新白板',
      viewType: 'board',
    }).db;

    // Device B edits Card 2 and adds a new library + card
    remote = updateCardDoc(remote, card2.id, docFromMarkdown('# 设备 B 更新了卡片 2\n\n新内容 B').blocks);
    remote = createLibrary(remote, { title: '设备 B 新主库', icon: '🚀' }).db;
    remote = insertCard(
      remote,
      makeRichNoteCard({
        id: 'crd_dev_b_new',
        libraryId: UNCATEGORIZED_LIB_ID,
        markdown: '# 设备 B 新建卡片\n\n独立灵感 B',
        createdAt: Date.now() + 200,
        updatedAt: Date.now() + 200,
      }),
    );

    const res = mergeCrystalDb(base, local, remote);
    expect(res.hasConflictCopies).toBe(false);
    expect(res.stats.conflictCopiesCreated).toBe(0);
    expect(checkInvariants(res.merged)).toEqual([]);

    const mergedCard1 = res.merged.cards.find((c) => c.id === card1.id)!;
    const mergedCard2 = res.merged.cards.find((c) => c.id === card2.id)!;
    expect(isNoteCard(mergedCard1) && mergedCard1.payload.text).toContain('设备 A 更新了卡片 1');
    expect(isNoteCard(mergedCard2) && mergedCard2.payload.text).toContain('设备 B 更新了卡片 2');
    expect(res.merged.cards.some((c) => c.id === 'crd_dev_a_new')).toBe(true);
    expect(res.merged.cards.some((c) => c.id === 'crd_dev_b_new')).toBe(true);
    expect(res.merged.libraries.some((l) => l.title === '设备 B 新主库')).toBe(true);
    expect(res.merged.views.some((v) => v.title === '设备 A 新白板')).toBe(true);
    expect(res.changedLocal).toBe(true);
    expect(res.changedRemote).toBe(true);
  });

  it('preserves older version as a conflict copy card when the same note is concurrently edited', () => {
    const base = buildSeedDb();
    let local = cloneDb(base);
    let remote = cloneDb(base);

    const target = base.cards.find((c) => c.cardType === 'note' && c.triageStatus !== 'trashed')!;
    const tOlder = Date.now() + 1000;
    const tNewer = Date.now() + 5000;

    local = updateCardDoc(local, target.id, docFromMarkdown('# 本地版本内容\n\n本地修改').blocks);
    local = {
      ...local,
      cards: local.cards.map((c) => (c.id === target.id ? { ...c, updatedAt: tOlder } : c)),
    };

    remote = updateCardDoc(remote, target.id, docFromMarkdown('# 远端较新版本\n\n远端修改').blocks);
    remote = {
      ...remote,
      cards: remote.cards.map((c) => (c.id === target.id ? { ...c, updatedAt: tNewer } : c)),
    };

    const res = mergeCrystalDb(base, local, remote);
    expect(res.hasConflictCopies).toBe(true);
    expect(res.stats.conflictCopiesCreated).toBe(1);
    expect(checkInvariants(res.merged)).toEqual([]);

    const primary = res.merged.cards.find((c) => c.id === target.id)!;
    expect(isNoteCard(primary) && primary.payload.text).toContain('远端较新版本');

    const copy = res.merged.cards.find((c) => c.id.startsWith('crd_conflict_'));
    expect(copy).toBeDefined();
    expect(isNoteCard(copy!) && copy!.payload.text).toContain('同步冲突副本');
    expect(isNoteCard(copy!) && copy!.payload.text).toContain('本地版本内容');
  });

  it('lets edit win over delete, while honoring remote deletion of unmodified cards', () => {
    const base = buildSeedDb();
    let local = cloneDb(base);
    let remote = cloneDb(base);

    const notes = base.cards.filter((c) => c.cardType === 'note' && c.triageStatus !== 'trashed');
    const editedLocally = notes[0]!;
    const unmodifiedDeletedRemotely = notes[1]!;

    local = updateCardDoc(local, editedLocally.id, docFromMarkdown('# 并发编辑保留\n\n不应被删除').blocks);
    remote = removeCard(remote, editedLocally.id);
    remote = removeCard(remote, unmodifiedDeletedRemotely.id);

    const res = mergeCrystalDb(base, local, remote);
    expect(checkInvariants(res.merged)).toEqual([]);
    expect(res.merged.cards.some((c) => c.id === editedLocally.id)).toBe(true);
    expect(res.merged.cards.some((c) => c.id === unmodifiedDeletedRemotely.id)).toBe(false);
  });

  it('performs non-destructive union when base is null', () => {
    const base = buildSeedDb();
    let local = cloneDb(base);
    let remote = cloneDb(base);

    local = insertCard(
      local,
      makeRichNoteCard({
        id: 'crd_only_local',
        libraryId: UNCATEGORIZED_LIB_ID,
        markdown: '# 仅本地\n\n内容',
        createdAt: 1000,
        updatedAt: 1000,
      }),
    );
    remote = insertCard(
      remote,
      makeRichNoteCard({
        id: 'crd_only_remote',
        libraryId: UNCATEGORIZED_LIB_ID,
        markdown: '# 仅远端\n\n内容',
        createdAt: 2000,
        updatedAt: 2000,
      }),
    );

    const res = mergeCrystalDb(null, local, remote);
    expect(checkInvariants(res.merged)).toEqual([]);
    expect(res.merged.cards.some((c) => c.id === 'crd_only_local')).toBe(true);
    expect(res.merged.cards.some((c) => c.id === 'crd_only_remote')).toBe(true);
  });

  it('deduplicates identical sortOrders created concurrently on libraries, folders, and views', () => {
    const base = buildSeedDb();
    let local = cloneDb(base);
    let remote = cloneDb(base);

    local = createLibrary(local, { title: '并发主库 A', icon: '📘' }).db;
    remote = createLibrary(remote, { title: '并发主库 B', icon: '📗' }).db;
    local = createLibraryFolder(local, UNCATEGORIZED_LIB_ID, '并发文件夹 A').db;
    remote = createLibraryFolder(remote, UNCATEGORIZED_LIB_ID, '并发文件夹 B').db;
    local = createView(local, {
      libraryId: UNCATEGORIZED_LIB_ID,
      title: '并发视图 A',
      viewType: 'board',
    }).db;
    remote = createView(remote, {
      libraryId: UNCATEGORIZED_LIB_ID,
      title: '并发视图 B',
      viewType: 'kanban',
    }).db;

    const res = mergeCrystalDb(base, local, remote);
    expect(checkInvariants(res.merged)).toEqual([]);
    expect(res.merged.libraries.some((l) => l.title === '并发主库 A')).toBe(true);
    expect(res.merged.libraries.some((l) => l.title === '并发主库 B')).toBe(true);
    const inbox = res.merged.libraries.find((l) => l.id === UNCATEGORIZED_LIB_ID)!;
    expect(inbox.folders?.some((f) => f.title === '并发文件夹 A')).toBe(true);
    expect(inbox.folders?.some((f) => f.title === '并发文件夹 B')).toBe(true);
  });

  it('keeps device-local prefs.ai and navigation prefs untouched by remote', () => {
    const base = buildSeedDb();
    let local = cloneDb(base);
    let remote = cloneDb(base);

    local = setPrefs(local, {
      activeTab: 'views',
      activeViewId: local.views[0]?.id ?? null,
      ai: { mode: 'deepseek', apiKey: 'sk-local-secret', model: 'deepseek-chat' },
    });
    remote = setPrefs(remote, {
      activeTab: 'me',
      activeViewId: null,
      themeMode: 'dark',
      ai: { mode: 'openai', apiKey: 'sk-remote-secret', model: 'gpt-4o' },
    });

    const res = mergeCrystalDb(base, local, remote);
    expect(res.merged.prefs.activeTab).toBe('views');
    expect(res.merged.prefs.activeViewId).toBe(local.views[0]?.id ?? null);
    expect(res.merged.prefs.ai?.apiKey).toBe('sk-local-secret');
    expect(res.merged.prefs.themeMode).toBe('dark');
  });

  it('ignores viewport pan and device-local prefs in hasSyncRelevantChanges', () => {
    const base = buildSeedDb();
    const firstView = base.views.find((v) => v.viewType === 'board' || v.viewType === 'mindmap')!;
    const afterPan = setViewViewport(base, firstView.id, { x: 250, y: 120, zoom: 1.5 });
    expect(hasSyncRelevantChanges(base, afterPan)).toBe(false);

    const afterLocalPrefs = setPrefs(base, {
      activeTab: 'me',
      activeFolderId: 'fld_test',
      ai: { mode: 'openai', apiKey: 'sk-new', model: 'gpt-4o-mini' },
    });
    expect(hasSyncRelevantChanges(base, afterLocalPrefs)).toBe(false);

    const target = base.cards.find((c) => c.cardType === 'note' && c.triageStatus !== 'trashed')!;
    const afterCardEdit = updateCardDoc(base, target.id, docFromMarkdown('# 真实内容变更').blocks);
    expect(hasSyncRelevantChanges(base, afterCardEdit)).toBe(true);
  });
});

describe('Remote Sync Provider Config & S3 Presets', () => {
  it('defaults to WebDAV with smart auto-sync enabled and S3 path-style default', () => {
    expect(DEFAULT_WEBDAV_CONFIG.provider).toBe('webdav');
    expect(DEFAULT_WEBDAV_CONFIG.syncOnStartup).toBe(true);
    expect(DEFAULT_WEBDAV_CONFIG.syncOnEdit).toBe(true);
    expect(DEFAULT_WEBDAV_CONFIG.editDebounceSeconds).toBe(20);
    expect(DEFAULT_WEBDAV_CONFIG.syncOnFocus).toBe(true);
    expect(DEFAULT_WEBDAV_CONFIG.autoMerge).toBe(true);
    expect(DEFAULT_WEBDAV_CONFIG.s3Region).toBe('auto');
    expect(DEFAULT_WEBDAV_CONFIG.s3Prefix).toBe('LumirVault');
    expect(DEFAULT_WEBDAV_CONFIG.s3ForcePathStyle).toBe(true);
  });

  it('validates configured status and labels for both WebDAV and S3', () => {
    expect(isRemoteSyncConfigured(DEFAULT_WEBDAV_CONFIG)).toBe(false);
    expect(remoteSyncProviderLabel(DEFAULT_WEBDAV_CONFIG)).toBe('WebDAV');
    expect(isRemoteSyncConfigured({ provider: 'webdav', url: 'https://dav.example.com/dav/' })).toBe(true);

    const incompleteS3 = {
      provider: 's3' as const,
      s3Endpoint: 'https://acct.r2.cloudflarestorage.com',
      s3Bucket: 'lumir-notes',
      s3AccessKeyId: 'ak',
      s3SecretAccessKey: '',
    };
    expect(isRemoteSyncConfigured(incompleteS3)).toBe(false);
    expect(isRemoteSyncConfigured({ ...incompleteS3, s3SecretAccessKey: 'sk' })).toBe(true);
    expect(remoteSyncProviderLabel(incompleteS3)).toBe('S3 对象存储');
  });

  it('configures forcePathStyle accurately across S3 presets', () => {
    const byId = new Map(S3_PRESETS.map((p) => [p.id, p]));
    expect(byId.get('r2')?.forcePathStyle).toBe(true);
    expect(byId.get('r2')?.region).toBe('auto');
    expect(byId.get('minio')?.forcePathStyle).toBe(true);
    expect(byId.get('b2')?.forcePathStyle).toBe(true);
    expect(byId.get('aliyun-oss')?.forcePathStyle).toBe(false);
    expect(byId.get('tencent-cos')?.forcePathStyle).toBe(false);
  });
});


it('retains edits made during a pull and keeps them pending for the next push', () => {
  const start = buildSeedDb();
  const local = insertCard(start, makeRichNoteCard({ id: 'local', markdown: '同步中新增' }));
  const remote = insertCard(start, makeRichNoteCard({ id: 'remote', markdown: '另一台设备新增' }));
  const rebased = rebaseSyncResult(start, local, remote);
  expect(rebased.cards.map(c => c.id)).toEqual(expect.arrayContaining(['local', 'remote']));
  expect(hasSyncRelevantChanges(remote, rebased)).toBe(true);
  expect(rebaseSyncResult(start, start, remote)).toBe(remote);
  expect(checkInvariants(rebased)).toEqual([]);
});

it('does not traverse card contents for navigation changes and still compares portable prefs', () => {
  const db = buildSeedDb();
  const cards = new Proxy(db.cards, {
    get() { throw new Error('Unexpected full card scan'); },
  });
  const before = { ...db, cards, prefs: { ...db.prefs, activeTab: 'cards' as const } };
  const after = { ...before, prefs: { ...before.prefs, activeTab: 'views' as const } };
  expect(hasSyncRelevantChanges(before, after)).toBe(false);
  expect(hasSyncRelevantChanges(before, {
    ...after, prefs: { ...after.prefs, colorfulHeadings: !before.prefs.colorfulHeadings },
  })).toBe(true);
});
