import { describe, it, expect } from 'vitest';
import { buildStarterDb as mobileStarter } from '@/data/seed';
import { buildStarterDb as desktopStarter } from '../../desktop/src/data/seed';
import { MemoryAssetStore } from '@lumir/core/data/assets';
import {
  createLibrary, createView, emptyDb, insertCard, makeRichNoteCard, moveCardToLibrary, setCardPinned,
} from '@lumir/core/domain/ops';
import { mergeCrystalDb } from '@lumir/core/domain/syncMerge';
import type { CrystalDb, InkStroke } from '@lumir/core/domain/types';
import { buildZip, parseLumirBackupBytes, utf8Decode, utf8Encode } from '@lumir/core/lib/lumirArchive';
import { gzipDecompress, runMobileWebDavSync, type LocalSyncState, type WebDavConflictResolution, type WebDavTransport } from '@/data/mobileWebdav';

const root = 'https://example.invalid/dav/test/.lumir/';
const config = { enabled: true, url: 'https://example.invalid/dav', remoteDir: 'test', autoMerge: true };

function stroke(id: string, x: number): InkStroke {
  return { id, tool: 'pen', color: '#0369a1', size: 4, opacity: 1, points: [[x, 10, 0.5], [x, 30, 0.5]] };
}

function twoDevices() {
  const files = new Map<string, Uint8Array>();
  const transport: WebDavTransport = {
    async request({ url, method, body }) {
      if (method === 'GET') {
        const data = files.get(url);
        return { status: data ? 200 : 404, bytes: data?.slice() ?? new Uint8Array() };
      }
      if (method === 'PUT' && body) files.set(url, body.slice());
      else if (method !== 'MKCOL') throw new Error('Unexpected method ' + method);
      return { status: 201, bytes: new Uint8Array() };
    },
  };
  const initial = emptyDb();
  const { db, view } = createView(initial, {
    title: '实验记录', viewType: 'board', libraryId: initial.libraries[0]!.id,
  });
  function device() {
    const store = new MemoryAssetStore();
    let state: LocalSyncState = { lastSyncedAt: 0, lastSyncedDbSha256: null, lastSyncedLocalSha256: null };
    let base: string | null = null;
    return {
      draw: (...ids: string[]) => store.putPageStrokes(view.id, 0, ids.map((id, i) => stroke(id, i * 10))),
      read: async () => (await store.getPageStrokes(view.id, 0)).map(s => s.id),
      sync: (currentDb: CrystalDb = db, resolution?: WebDavConflictResolution) => runMobileWebDavSync({
        config, resolution, currentDb, assetStore: store, transport, localSyncState: state,
        onSaveLocalSyncState: next => { state = next; },
        onSaveBackup: async () => 'backup',
        readSyncBase: async () => base,
        writeSyncBase: async raw => { base = raw; },
      }),
    };
  }
  function remoteStrokes(): string[] {
    const raw = files.get(root + 'annotations/' + view.id + '__0.json');
    return raw ? (JSON.parse(utf8Decode(raw)) as InkStroke[]).map(s => s.id) : [];
  }
  async function remoteNotes(): Promise<string[]> {
    const gz = files.get(root + 'db.json.gz');
    const raw = gz ? await gzipDecompress(gz) : files.get(root + 'db.json')!;
    return (JSON.parse(utf8Decode(raw)) as CrystalDb).cards.map(c => c.id);
  }
  return { db, a: device(), b: device(), files, remoteStrokes, remoteNotes };
}

describe('多端同步后的数据保留', () => {
  it('另一台设备没有改动时，不应把云端的两笔覆盖回一笔', async () => {
    const { a, b, remoteStrokes } = twoDevices();
    await a.draw('s1');
    await a.sync();
    await b.sync();
    expect(await b.read()).toEqual(['s1']);
    await a.draw('s1', 's2');
    await a.sync();
    expect(remoteStrokes()).toEqual(['s1', 's2']);
    await b.sync();
    expect({ remote: remoteStrokes(), b: await b.read() })
      .toEqual({ remote: ['s1', 's2'], b: ['s1', 's2'] });
  });

  it('擦除最后一笔后，下一次同步应保留空白页', async () => {
    const { a, remoteStrokes } = twoDevices();
    await a.draw('s1');
    await a.sync();
    expect(remoteStrokes()).toEqual(['s1']);
    await a.draw();
    expect(await a.read()).toEqual([]);
    await a.sync();
    expect({ remote: remoteStrokes(), local: await a.read() }).toEqual({ remote: [], local: [] });
  });

  it('远端同步清单无法解析时，保留云端独有的卡片', async () => {
    const { db, a, b, files, remoteNotes } = twoDevices();
    await a.sync(insertCard(db, makeRichNoteCard({ id: 'only_a', markdown: '仅 A 端有的实验结果' })));
    expect(await remoteNotes()).toContain('only_a');
    files.set(root + 'sync-manifest.json', utf8Encode('{"updatedAt":'));
    await expect(b.sync()).rejects.toThrow(/清单损坏/);
    expect(await remoteNotes()).toContain('only_a');
  });

  it.each(['ink_local', 'ink_remote'] as const)('并发批注需确认，%s 不覆盖无关卡片', async resolution => {
    const { a, b, db, remoteStrokes, remoteNotes } = twoDevices();
    await a.draw('s1');
    await a.sync();
    await b.sync();
    await a.draw('s1', 's2');
    await a.sync(insertCard(db, makeRichNoteCard({ id: 'remote', markdown: '远端新增' })));
    await b.draw('s3');
    expect((await b.sync()).status).toBe('ink_conflict');
    expect(remoteStrokes()).toEqual(['s1', 's2']);
    expect(await b.read()).toEqual(['s3']);
    const result = await b.sync(db, resolution);
    expect(result.pulledDb).toBe(true);
    expect(await remoteNotes()).toContain('remote');
    const expected = resolution === 'ink_local' ? ['s3'] : ['s1', 's2'];
    expect(remoteStrokes()).toEqual(expected);
    expect(await b.read()).toEqual(expected);
  });

  it.each(['db.json', 'db.json.gz'])('清单丢失但 %s 存在时不上传', async name => {
    const { b, files } = twoDevices();
    files.set(root + name, utf8Encode('existing'));
    await expect(b.sync()).rejects.toThrow(/缺少同步清单/);
    expect([...files.keys()]).toEqual([root + name]);
    expect(utf8Decode(files.get(root + name)!)).toBe('existing');
  });

  it('桌面和手机初始库在没有用户编辑时合并，不应产生欢迎卡冲突副本', async () => {
    const { a, b } = twoDevices();
    const day = new Date(2026, 7, 1, 12);
    await a.sync(desktopStarter(day));
    const firstSync = await b.sync(mobileStarter(day));
    expect(firstSync.status).not.toBe('conflict');
    expect(firstSync.mergeStats?.conflictCopiesCreated ?? 0).toBe(0);
  });

  it('同一张卡被分别置顶和移库时，两个独立操作都应保留', () => {
    const { db, library } = createLibrary(emptyDb(), { title: '项目资料' });
    const card = makeRichNoteCard({ id: 'note', markdown: '整理中' });
    const base = insertCard(db, card);
    const a = setCardPinned(base, card.id, true);
    const b = moveCardToLibrary(base, card.id, library.id);
    for (const [local, remote] of [[a, b], [b, a]] as const) {
      const { merged } = mergeCrystalDb(base, local, remote);
      const saved = merged.cards.find(c => c.id === card.id);
      expect({ library: saved?.libraryId, pinned: Boolean(saved?.pinnedAt) })
        .toEqual({ library: library.id, pinned: true });
    }
  });
});

it('归档里的 db.json 若只有无关字段，应在解析阶段拒绝', async () => {
  const zip = buildZip([{ name: '.lumir/db.json', data: utf8Encode('{"unrelated":true}') }]);
  await expect(parseLumirBackupBytes(zip)).rejects.toThrow();
});
