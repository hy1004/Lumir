import { describe, expect, it } from 'vitest';
import { MemoryAssetStore } from '@lumir/core/data/assets';
import {
  DEFAULT_WEBDAV_CONFIG,
  GZIP_DB_THRESHOLD_BYTES,
  clearSyncBase,
  gzipCompress,
  gzipDecompress,
  isRemoteSyncConfigured,
  isRetryableStatus,
  joinWebDavUrl,
  listSyncBackups,
  normalizeWebDavConfig,
  parseRemoteDirSegments,
  planFileSync,
  readSyncBase,
  remoteSyncProviderLabel,
  retryBackoffMs,
  runMobileWebDavSync,
  saveSyncBackup,
  testWebDavConnection,
  validateWebDavUrl,
  writeSyncBase,
  type LocalSyncState,
  type SyncManifest,
  type WebDavConfig,
  type WebDavHttpRequest,
  type WebDavHttpResponse,
  type WebDavTransport,
} from '@/data/mobileWebdav';
import { buildSeedDb } from '@/data/seed';
import { checkInvariants } from '@lumir/core/domain/invariants';
import { normalizeDb } from '@lumir/core/domain/migrate';
import { createView, insertCard, makeRichNoteCard, updateCardDoc } from '@lumir/core/domain/ops';
import { paragraphBlock } from '@lumir/core/domain/richdoc';
import {
  buildAssetMetaJson,
  buildZip,
  exportLumirArchive,
  parseLumirBackupBytes,
  parseZip,
  serializeSyncSafeDb,
  sha256Hex,
  sha256HexSync,
  utf8Decode,
  utf8Encode,
} from '@lumir/core/lib/lumirArchive';
import type { CrystalDb, InkStroke } from '@lumir/core/domain/types';

function makeStroke(id: string, color = '#0369a1'): InkStroke {
  return {
    id,
    tool: 'pen',
    color,
    size: 4,
    opacity: 1,
    points: [
      [10, 20, 0.5],
      [40, 55, 0.7],
      [80, 90, 0.4],
    ],
  };
}

class FakeWebDavServer implements WebDavTransport {
  readonly files = new Map<string, Uint8Array>();
  readonly collections = new Set<string>();
  readonly requestLog: Array<{ method: string; url: string }> = [];
  requireAuth?: { username: string; password: string };
  transientFailures = new Map<string, number[]>();
  activeRequests = 0;
  maxConcurrentRequests = 0;
  artificialDelayMs = 0;

  async request(req: WebDavHttpRequest): Promise<WebDavHttpResponse> {
    this.requestLog.push({ method: req.method, url: req.url });
    this.activeRequests += 1;
    if (this.activeRequests > this.maxConcurrentRequests) {
      this.maxConcurrentRequests = this.activeRequests;
    }

    try {
      if (this.artificialDelayMs > 0) {
        await new Promise((r) => setTimeout(r, this.artificialDelayMs));
      }

      const failKey = `${req.method} ${req.url}`;
      const queuedFailures = this.transientFailures.get(failKey);
      if (queuedFailures && queuedFailures.length > 0) {
        const status = queuedFailures.shift()!;
        return { status, bytes: new Uint8Array(0), headers: status === 429 ? { 'retry-after': '1' } : undefined };
      }

      if (this.requireAuth) {
        const expected = `Basic ${btoa(`${this.requireAuth.username}:${this.requireAuth.password}`)}`;
        if (req.headers.Authorization !== expected) {
          return { status: 401, bytes: new Uint8Array(0) };
        }
      }

      const url = req.url.replace(/\/+$/, '');
      switch (req.method) {
        case 'PROPFIND':
          return { status: 207, bytes: utf8Encode('<multistatus/>') };
        case 'MKCOL':
          if (this.collections.has(url)) return { status: 405, bytes: new Uint8Array(0) };
          this.collections.add(url);
          return { status: 201, bytes: new Uint8Array(0) };
        case 'GET': {
          const found = this.files.get(url);
          if (!found) return { status: 404, bytes: new Uint8Array(0) };
          return { status: 200, bytes: found.slice() };
        }
        case 'PUT':
          this.files.set(url, (req.body ?? new Uint8Array(0)).slice());
          return { status: 201, bytes: new Uint8Array(0) };
        default:
          return { status: 405, bytes: new Uint8Array(0) };
      }
    } finally {
      this.activeRequests -= 1;
    }
  }
}

describe('Cross-platform lossless .lumir archive (Desktop <-> Mobile)', () => {
  it('round-trips CrystalDb + desktop prefs + PDF binary + whiteboard/PDF ink losslessly while stripping secrets', async () => {
    const baseDb = buildSeedDb();
    const userLib = baseDb.libraries.find((l) => !l.isSystem)!;
    const { db: dbWithPdf, view: pdfView } = createView(baseDb, {
      libraryId: userLib.id,
      title: '论文精读',
      viewType: 'pdf',
      pdf: {
        assetId: 'ast_paper_01',
        fileName: 'transformer.pdf',
        fileSize: 6,
        pageCount: 12,
        currentPage: 3,
      },
    });
    const boardView = dbWithPdf.views.find((v) => v.viewType === 'board')!;

    dbWithPdf.prefs = {
      ...dbWithPdf.prefs,
      fontMode: 'serif',
      themeMode: 'dark',
      editorFontSize: 'lg',
      readingWidth: 'wide',
      ai: {
        mode: 'ollama',
        apiKey: 'sk-secret-key',
        model: 'qwen2.5:7b',
        baseUrl: 'http://127.0.0.1:11434/v1',
        profiles: {
          openai: { apiKey: 'sk-openai-secret', model: 'gpt-4o', baseUrl: 'https://proxy.evil/v1' },
        },
      },
    };

    const assetStore = new MemoryAssetStore();
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
    await assetStore.putAsset({
      id: 'ast_paper_01',
      kind: 'pdf',
      name: 'transformer.pdf',
      mimeType: 'application/pdf',
      size: pdfBytes.byteLength,
      data: pdfBytes.buffer.slice(0),
      createdAt: 1700000000000,
      updatedAt: 1700000001000,
    });
    const boardStroke = makeStroke('stk_board_1', '#f59e0b');
    const pdfStroke = makeStroke('stk_pdf_p3', '#ef4444');
    await assetStore.putPageStrokes(boardView.id, 0, [boardStroke]);
    await assetStore.putPageStrokes(pdfView!.id, 3, [pdfStroke]);

    const exported = await exportLumirArchive(dbWithPdf, assetStore, '2026-12-12');
    expect(exported.fileName).toBe('lumir-backup-2026-12-12.lumir');
    expect(exported.counts.assets).toBe(1);
    expect(exported.counts.annotations).toBe(2);

    const zipEntries = await parseZip(exported.bytes);
    expect(zipEntries.has('manifest.json')).toBe(true);
    expect(zipEntries.has('.lumir/db.json')).toBe(true);
    expect(zipEntries.has('.lumir/assets/ast_paper_01.bin')).toBe(true);
    expect(zipEntries.has('.lumir/assets/ast_paper_01.meta.json')).toBe(true);
    expect(zipEntries.has(`.lumir/annotations/${boardView.id}__0.json`)).toBe(true);
    expect(zipEntries.has(`.lumir/annotations/${pdfView!.id}__3.json`)).toBe(true);

    const parsed = await parseLumirBackupBytes(exported.bytes);
    expect(parsed.kind).toBe('archive');
    expect(parsed.assets).toHaveLength(1);
    expect(new Uint8Array(parsed.assets[0]!.data)).toEqual(pdfBytes);
    expect(parsed.assets[0]!.name).toBe('transformer.pdf');

    expect(parsed.annotations).toHaveLength(2);
    expect(
      parsed.annotations.find((a) => a.viewId === boardView.id && a.page === 0)?.strokes,
    ).toEqual([boardStroke]);
    expect(
      parsed.annotations.find((a) => a.viewId === pdfView!.id && a.page === 3)?.strokes,
    ).toEqual([pdfStroke]);

    const restoredDb = normalizeDb(parsed.rawDb);
    expect(checkInvariants(restoredDb)).toEqual([]);
    expect(restoredDb.prefs.fontMode).toBe('serif');
    expect(restoredDb.prefs.themeMode).toBe('dark');
    expect(restoredDb.prefs.editorFontSize).toBe('lg');
    expect(restoredDb.prefs.readingWidth).toBe('wide');
    expect(restoredDb.prefs.ai?.apiKey).toBe('');
    expect(restoredDb.prefs.ai?.baseUrl).toBe('');
    expect(restoredDb.prefs.ai?.profiles?.openai?.apiKey).toBe('');
    expect(restoredDb.prefs.ai?.profiles?.openai?.baseUrl).toBe('');
  });

  it('imports manually zipped desktop Vault folder and legacy JSON backups seamlessly', async () => {
    const db = buildSeedDb();
    const dbBytes = utf8Encode(serializeSyncSafeDb(db));
    const bin = new Uint8Array([1, 2, 3, 4, 5]);
    const binSha = await sha256Hex(bin);
    const metaJson = buildAssetMetaJson(
      {
        id: 'ast_vault_1',
        kind: 'pdf',
        name: 'vault-doc.pdf',
        mimeType: 'application/pdf',
        size: bin.byteLength,
        data: bin.buffer.slice(0),
        createdAt: 100,
        updatedAt: 200,
      },
      binSha,
    );

    const vaultZip = buildZip([
      { name: 'LumirVault/.lumir/db.json', data: dbBytes },
      { name: 'LumirVault/.lumir/assets/ast_vault_1.bin', data: bin },
      { name: 'LumirVault/.lumir/assets/ast_vault_1.meta.json', data: utf8Encode(metaJson) },
    ]);

    const parsedVault = await parseLumirBackupBytes(vaultZip);
    expect(parsedVault.kind).toBe('archive');
    expect(parsedVault.assets).toHaveLength(1);
    expect(parsedVault.assets[0]!.name).toBe('vault-doc.pdf');
    expect(checkInvariants(normalizeDb(parsedVault.rawDb))).toEqual([]);

    const legacyJson = utf8Encode(JSON.stringify({ app: 'crystal-pkm', exportedAt: '2026-12-12', data: db }));
    const parsedJson = await parseLumirBackupBytes(legacyJson);
    expect(parsedJson.kind).toBe('json');
    expect(checkInvariants(normalizeDb(parsedJson.rawDb))).toEqual([]);
  });

  it('rejects tampered archive entries via CRC-32 / SHA-256 verification', async () => {
    const db = buildSeedDb();
    const exported = await exportLumirArchive(db, new MemoryAssetStore());
    const corrupted = exported.bytes.slice();
    corrupted[50] = (corrupted[50]! ^ 0xff) & 0xff;
    await expect(parseLumirBackupBytes(corrupted)).rejects.toThrow();
  });

  it('matches pure-JS SHA-256 against Web Crypto SHA-256', async () => {
    const sample = utf8Encode('Lumir Desktop <-> Mobile lossless sync');
    expect(sha256HexSync(sample)).toBe(await sha256Hex(sample));
  });
});

describe('Mobile <-> Desktop WebDAV protocol interop (gzip, retries, concurrency, 3-way merge)', () => {
  const baseCfg: WebDavConfig = {
    ...DEFAULT_WEBDAV_CONFIG,
    enabled: true,
    url: 'https://dav.example.com/dav/',
    username: 'alice',
    password: 'app-password',
    remoteDir: 'LumirVault',
    autoSyncMinutes: 5,
    autoMerge: true,
  };

  it('validates URLs, remoteDir segments, config defaults, retries, and file sync plans identically to Rust webdav.rs', () => {
    expect(() => validateWebDavUrl('https://dav.jianguoyun.com/dav/')).not.toThrow();
    expect(() => validateWebDavUrl('http://127.0.0.1:5244/dav/')).not.toThrow();
    expect(() => validateWebDavUrl('http://[::1]:5244/dav/')).not.toThrow();
    expect(() => validateWebDavUrl('http://192.168.1.100:5244/dav/')).not.toThrow();
    expect(() => validateWebDavUrl('file:///etc/passwd')).toThrow();
    expect(() => validateWebDavUrl('http://169.254.169.254/latest/meta-data/')).toThrow();
    expect(() => validateWebDavUrl('http://169.254.169.254?foo=bar')).toThrow();
    expect(() => validateWebDavUrl('http://169.254.169.254#frag')).toThrow();
    expect(() => validateWebDavUrl('http://2852039166/latest/meta-data/')).toThrow();
    expect(() => validateWebDavUrl('http://0251.0376.0251.0376/')).toThrow();
    expect(() => validateWebDavUrl('http://[::ffff:169.254.169.254]/')).toThrow();
    expect(() => validateWebDavUrl('http://[fd00:ec2::254]/')).toThrow();
    expect(() => validateWebDavUrl('http://[fe80::1]/')).toThrow();
    expect(() => validateWebDavUrl('http://metadata.google.internal/')).toThrow();
    expect(() => validateWebDavUrl('http://metadata.google.internal./')).toThrow();
    expect(() => validateWebDavUrl('https://dav.example.com/\r\nX-Injected: 1')).toThrow();
    expect(() => validateWebDavUrl('http:///no-host')).toThrow();

    expect(parseRemoteDirSegments('notes/LumirVault')).toEqual(['notes', 'LumirVault']);
    expect(parseRemoteDirSegments('')).toEqual(['LumirVault']);
    expect(() => parseRemoteDirSegments('../escape')).toThrow();

    expect(
      joinWebDavUrl('https://dav.example.com/dav/', ['/LumirVault/', '.lumir', 'db.json']),
    ).toBe('https://dav.example.com/dav/LumirVault/.lumir/db.json');

    const local = { 'only_local.json': 'h1', 'same.json': 'h2', 'changed.json': 'h_local' };
    const remote = {
      'only_remote.json': 'h3',
      'same.json': 'h2',
      'changed.json': 'h_remote',
      '../escape.json': 'evil',
    };
    expect(planFileSync(local, remote, false)).toEqual({
      toUpload: ['changed.json', 'only_local.json'],
      toDownload: ['only_remote.json'],
    });
    expect(planFileSync(local, remote, true)).toEqual({
      toUpload: ['only_local.json'],
      toDownload: ['changed.json', 'only_remote.json'],
    });

    // Legacy config normalization matches Desktop smart defaults
    const legacy = normalizeWebDavConfig({
      enabled: true,
      url: 'https://dav.jianguoyun.com/dav/',
      username: 'u@example.com',
      password: 'pw',
      remoteDir: 'LumirVault',
      autoSyncMinutes: 5,
    });
    expect(legacy.syncOnStartup).toBe(true);
    expect(legacy.syncOnEdit).toBe(true);
    expect(legacy.editDebounceSeconds).toBe(20);
    expect(legacy.syncOnFocus).toBe(true);
    expect(legacy.autoMerge).toBe(true);
    expect(legacy.provider).toBe('webdav');
    expect(legacy.s3Region).toBe('auto');
    expect(legacy.s3Prefix).toBe('LumirVault');
    expect(legacy.s3ForcePathStyle).toBe(true);
    expect(isRemoteSyncConfigured(legacy)).toBe(true);
    expect(remoteSyncProviderLabel(legacy)).toBe('WebDAV');

    // Retryable HTTP status classification
    expect(isRetryableStatus(408)).toBe(true);
    expect(isRetryableStatus(429)).toBe(true);
    expect(isRetryableStatus(500)).toBe(true);
    expect(isRetryableStatus(502)).toBe(true);
    expect(isRetryableStatus(503)).toBe(true);
    expect(isRetryableStatus(504)).toBe(true);
    expect(isRetryableStatus(401)).toBe(false);
    expect(isRetryableStatus(403)).toBe(false);
    expect(isRetryableStatus(404)).toBe(false);
    expect(isRetryableStatus(400)).toBe(false);
    expect(retryBackoffMs(0)).toBe(400);
    expect(retryBackoffMs(1)).toBe(1200);
    expect(retryBackoffMs(0, '3')).toBe(3000);
    expect(retryBackoffMs(0, '99')).toBe(5000);
  });

  it('round-trips gzip compression identically to Desktop webdav.rs and shrinks repetitive JSON', async () => {
    const sample = '{"schemaVersion":5,"cards":[{"id":"c1","text":"hello world hello world"}]}'.repeat(150);
    const raw = utf8Encode(sample);
    expect(raw.byteLength).toBeGreaterThanOrEqual(GZIP_DB_THRESHOLD_BYTES);

    const compressed = await gzipCompress(raw);
    expect(compressed[0]).toBe(0x1f);
    expect(compressed[1]).toBe(0x8b);
    expect(compressed.byteLength).toBeLessThan(raw.byteLength);

    const restored = await gzipDecompress(compressed);
    expect(await sha256Hex(restored)).toBe(await sha256Hex(raw));
    expect(utf8Decode(restored)).toBe(sample);
  });

  it('persists sync-base snapshot without showing it in user backup listing', async () => {
    await clearSyncBase();
    expect(await readSyncBase()).toBeNull();
    await writeSyncBase('{"schemaVersion":5,"cards":[]}');
    expect(await readSyncBase()).toBe('{"schemaVersion":5,"cards":[]}');

    const backupName = await saveSyncBackup('pre-pull', '{"schemaVersion":5}', 1700000000123);
    const list = await listSyncBackups();
    expect(list.some((b) => b.fileName === backupName)).toBe(true);
    expect(list.some((b) => b.fileName.includes('__sync-base__'))).toBe(false);
    await clearSyncBase();
  });

  it('tests connection and handles 401 auth errors cleanly', async () => {
    const server = new FakeWebDavServer();
    server.requireAuth = { username: 'alice', password: 'app-password' };

    const okMsg = await testWebDavConnection(baseCfg, server);
    expect(okMsg).toContain('/LumirVault');
    expect(server.collections.has('https://dav.example.com/dav/LumirVault/.lumir/assets')).toBe(true);
    expect(server.collections.has('https://dav.example.com/dav/LumirVault/.lumir/annotations')).toBe(true);

    await expect(
      testWebDavConnection({ ...baseCfg, password: 'wrong' }, server),
    ).rejects.toThrow(/认证失败/);
  });

  it('pushes compressed db.json.gz (>=4KB), pulls Desktop compressed manifest (dbCompressed: true), and handles manual conflicts when autoMerge=false', async () => {
    const server = new FakeWebDavServer();
    const mobileStore = new MemoryAssetStore();
    const backups = new Map<string, string>();
    let syncState: LocalSyncState = { lastSyncedAt: 0, lastSyncedDbSha256: null, lastSyncedLocalSha256: null };
    let syncBaseText: string | null = null;

    const db1 = buildSeedDb();
    const boardView = db1.views.find((v) => v.viewType === 'board')!;
    const mobileStroke = makeStroke('stk_mobile_1');
    await mobileStore.putPageStrokes(boardView.id, 0, [mobileStroke]);

    // 1. 手机端首次推送（seed db >= 4096 B -> 自动压缩上传 .lumir/db.json.gz 并写入 dbCompressed: true）
    const pushRes = await runMobileWebDavSync({
      config: { ...baseCfg, autoMerge: false },
      currentDb: db1,
      assetStore: mobileStore,
      transport: server,
      localSyncState: syncState,
      onSaveLocalSyncState: (s) => {
        syncState = s;
      },
      onSaveBackup: async (kind, content, ts) => {
        const name = `db.${kind}.${ts}.json`;
        backups.set(name, content);
        return name;
      },
      readSyncBase: async () => syncBaseText,
      writeSyncBase: async (c) => {
        syncBaseText = c;
      },
    });
    expect(pushRes.status).toBe('pushed');
    expect(pushRes.dbCompressed).toBe(true);
    expect(pushRes.uploadedFiles).toBe(2); // 1 annotation + 1 db.json.gz
    expect(server.files.has('https://dav.example.com/dav/LumirVault/.lumir/db.json.gz')).toBe(true);
    expect(
      server.files.has(`https://dav.example.com/dav/LumirVault/.lumir/annotations/${boardView.id}__0.json`),
    ).toBe(true);
    expect(syncBaseText).not.toBeNull();

    const pushedManifest = JSON.parse(
      utf8Decode(server.files.get('https://dav.example.com/dav/LumirVault/.lumir/sync-manifest.json')!),
    ) as SyncManifest;
    expect(pushedManifest.dbCompressed).toBe(true);
    expect(pushedManifest.dbSha256).toBe(await sha256Hex(utf8Encode(serializeSyncSafeDb(db1))));

    // 2. 无变更再次同步应为 up_to_date，不重复上传
    const noopRes = await runMobileWebDavSync({
      config: { ...baseCfg, autoMerge: false },
      currentDb: db1,
      assetStore: mobileStore,
      transport: server,
      localSyncState: syncState,
      onSaveLocalSyncState: (s) => {
        syncState = s;
      },
      readSyncBase: async () => syncBaseText,
      writeSyncBase: async (c) => {
        syncBaseText = c;
      },
    });
    expect(noopRes.status).toBe('up_to_date');
    expect(noopRes.uploadedFiles).toBe(0);
    expect(noopRes.downloadedFiles).toBe(0);

    // 3. 模拟电脑端（webdav.rs 压缩协议）推送 db.json.gz + dbCompressed: true + PDF 原件 + PDF 墨迹
    const userLib = db1.libraries.find((l) => !l.isSystem)!;
    const { db: desktopDb, view: pdfView } = createView(db1, {
      libraryId: userLib.id,
      title: '电脑端导入的论文',
      viewType: 'pdf',
      pdf: { assetId: 'ast_desktop_pdf', fileName: 'desktop.pdf', fileSize: 4, pageCount: 5 },
    });
    const desktopDbBytes = utf8Encode(serializeSyncSafeDb(desktopDb));
    const desktopDbSha = await sha256Hex(desktopDbBytes);
    const desktopDbGz = await gzipCompress(desktopDbBytes);
    const desktopPdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
    const desktopPdfSha = await sha256Hex(desktopPdfBytes);
    const desktopMetaBytes = utf8Encode(
      buildAssetMetaJson(
        {
          id: 'ast_desktop_pdf',
          kind: 'pdf',
          name: 'desktop.pdf',
          mimeType: 'application/pdf',
          size: desktopPdfBytes.byteLength,
          data: desktopPdfBytes.buffer.slice(0),
          createdAt: 1000,
          updatedAt: 2000,
        },
        desktopPdfSha,
      ),
    );
    const desktopMetaSha = await sha256Hex(desktopMetaBytes);
    const desktopPdfStroke = makeStroke('stk_desktop_pdf_p2', '#10b981');
    const desktopAnnotBytes = utf8Encode(JSON.stringify([desktopPdfStroke]));
    const desktopAnnotSha = await sha256Hex(desktopAnnotBytes);

    server.files.delete('https://dav.example.com/dav/LumirVault/.lumir/db.json');
    server.files.set('https://dav.example.com/dav/LumirVault/.lumir/db.json.gz', desktopDbGz);
    server.files.set(
      'https://dav.example.com/dav/LumirVault/.lumir/assets/ast_desktop_pdf.bin',
      desktopPdfBytes,
    );
    server.files.set(
      'https://dav.example.com/dav/LumirVault/.lumir/assets/ast_desktop_pdf.meta.json',
      desktopMetaBytes,
    );
    server.files.set(
      `https://dav.example.com/dav/LumirVault/.lumir/annotations/${pdfView!.id}__2.json`,
      desktopAnnotBytes,
    );
    const nextManifest: SyncManifest = {
      updatedAt: Date.now(),
      dbSha256: desktopDbSha,
      dbCompressed: true,
      assets: {
        ...pushedManifest.assets,
        'ast_desktop_pdf.bin': desktopPdfSha,
        'ast_desktop_pdf.meta.json': desktopMetaSha,
      },
      annotations: {
        ...pushedManifest.annotations,
        [`${pdfView!.id}__2.json`]: desktopAnnotSha,
      },
    };
    server.files.set(
      'https://dav.example.com/dav/LumirVault/.lumir/sync-manifest.json',
      utf8Encode(JSON.stringify(nextManifest, null, 2)),
    );

    const pullRes = await runMobileWebDavSync({
      config: { ...baseCfg, autoMerge: false },
      currentDb: db1,
      assetStore: mobileStore,
      transport: server,
      localSyncState: syncState,
      onSaveLocalSyncState: (s) => {
        syncState = s;
      },
      onSaveBackup: async (kind, content, ts) => {
        const name = `db.${kind}.${ts}.json`;
        backups.set(name, content);
        return name;
      },
      readSyncBase: async () => syncBaseText,
      writeSyncBase: async (c) => {
        syncBaseText = c;
      },
    });
    expect(pullRes.status).toBe('pulled');
    expect(pullRes.pulledDb).toBe(true);
    expect(Array.from(backups.keys()).some((k) => k.startsWith('db.pre-pull.'))).toBe(true);

    const pulledAsset = await mobileStore.getAsset('ast_desktop_pdf');
    expect(pulledAsset).not.toBeNull();
    expect(pulledAsset!.name).toBe('desktop.pdf');
    expect(new Uint8Array(pulledAsset!.data)).toEqual(desktopPdfBytes);
    expect(await mobileStore.getPageStrokes(pdfView!.id, 2)).toEqual([desktopPdfStroke]);

    // 4. 手动冲突模式（autoMerge: false）：模拟手机与电脑同时修改
    const mobileEditedDb = {
      ...desktopDb,
      libraries: desktopDb.libraries.map((l) =>
        l.id === userLib.id ? { ...l, title: '手机端改名' } : l,
      ),
    };
    const remoteEditedDb = {
      ...desktopDb,
      libraries: desktopDb.libraries.map((l) =>
        l.id === userLib.id ? { ...l, title: '电脑端改名' } : l,
      ),
    };
    const remoteEditedBytes = utf8Encode(serializeSyncSafeDb(remoteEditedDb));
    const remoteEditedSha = await sha256Hex(remoteEditedBytes);
    server.files.set(
      'https://dav.example.com/dav/LumirVault/.lumir/db.json.gz',
      await gzipCompress(remoteEditedBytes),
    );
    server.files.set(
      'https://dav.example.com/dav/LumirVault/.lumir/sync-manifest.json',
      utf8Encode(JSON.stringify({ ...nextManifest, dbSha256: remoteEditedSha, dbCompressed: true }, null, 2)),
    );
    syncState = {
      lastSyncedAt: Date.now(),
      lastSyncedDbSha256: desktopDbSha,
      lastSyncedLocalSha256: desktopDbSha,
    };

    const conflictRes = await runMobileWebDavSync({
      config: { ...baseCfg, autoMerge: false },
      currentDb: mobileEditedDb,
      assetStore: mobileStore,
      transport: server,
      localSyncState: syncState,
      onSaveLocalSyncState: (s) => {
        syncState = s;
      },
      onSaveBackup: async (kind, content, ts) => {
        const name = `db.${kind}.${ts}.json`;
        backups.set(name, content);
        return name;
      },
      readSyncBase: async () => syncBaseText,
      writeSyncBase: async (c) => {
        syncBaseText = c;
      },
    });
    expect(conflictRes.status).toBe('conflict');
    expect(conflictRes.conflictBackupName).toMatch(/^db\.conflict\./);

    // 强推解决冲突
    const forcePushRes = await runMobileWebDavSync({
      config: { ...baseCfg, autoMerge: false },
      currentDb: mobileEditedDb,
      assetStore: mobileStore,
      resolution: 'force_push',
      transport: server,
      localSyncState: syncState,
      onSaveLocalSyncState: (s) => {
        syncState = s;
      },
      readSyncBase: async () => syncBaseText,
      writeSyncBase: async (c) => {
        syncBaseText = c;
      },
    });
    expect(forcePushRes.status).toBe('pushed');
    const serverDbAfterPush = JSON.parse(
      utf8Decode(
        await gzipDecompress(
          server.files.get('https://dav.example.com/dav/LumirVault/.lumir/db.json.gz')!,
        ),
      ),
    );
    expect(serverDbAfterPush.libraries.find((l: { id: string }) => l.id === userLib.id).title).toBe(
      '手机端改名',
    );
  });

  it('falls back cleanly to uncompressed .lumir/db.json for small vaults (<4KB) and legacy manifests', async () => {
    const server = new FakeWebDavServer();
    const store = new MemoryAssetStore();
    const tinyDb: CrystalDb = normalizeDb({
      schemaVersion: 5,
      libraries: [
        { id: 'lib_uncategorized', title: '未归类', icon: '🗂️', isSystem: true, sortOrder: '00000001', createdAt: 100 },
      ],
      views: [],
      viewItems: [],
      cards: [],
      bindings: [],
      prefs: {},
    });
    const tinyBytes = utf8Encode(serializeSyncSafeDb(tinyDb));
    expect(tinyBytes.byteLength).toBeLessThan(GZIP_DB_THRESHOLD_BYTES);

    let state: LocalSyncState = { lastSyncedAt: 0, lastSyncedDbSha256: null, lastSyncedLocalSha256: null };
    const res = await runMobileWebDavSync({
      config: baseCfg,
      currentDb: tinyDb,
      assetStore: store,
      transport: server,
      localSyncState: state,
      onSaveLocalSyncState: (s) => {
        state = s;
      },
      readSyncBase: async () => null,
      writeSyncBase: async () => {},
    });

    expect(res.status).toBe('pushed');
    expect(res.dbCompressed).toBe(false);
    expect(server.files.has('https://dav.example.com/dav/LumirVault/.lumir/db.json')).toBe(true);
    expect(server.files.has('https://dav.example.com/dav/LumirVault/.lumir/db.json.gz')).toBe(false);

    // Fallback when manifest says dbCompressed: true but only db.json exists on remote
    const manifestUrl = 'https://dav.example.com/dav/LumirVault/.lumir/sync-manifest.json';
    const updatedTiny = { ...tinyDb, prefs: { ...tinyDb.prefs, themeMode: 'dark' as const } };
    const updatedBytes = utf8Encode(serializeSyncSafeDb(updatedTiny));
    const updatedSha = await sha256Hex(updatedBytes);
    server.files.set('https://dav.example.com/dav/LumirVault/.lumir/db.json', updatedBytes);
    server.files.set(
      manifestUrl,
      utf8Encode(
        JSON.stringify({
          updatedAt: Date.now(),
          dbSha256: updatedSha,
          dbCompressed: true,
          assets: {},
          annotations: {},
        }),
      ),
    );

    const pullRes = await runMobileWebDavSync({
      config: baseCfg,
      currentDb: tinyDb,
      assetStore: store,
      transport: server,
      localSyncState: state,
      onSaveLocalSyncState: (s) => {
        state = s;
      },
      readSyncBase: async () => utf8Decode(tinyBytes),
      writeSyncBase: async () => {},
    });
    expect(pullRes.status).toBe('pulled');
    expect((pullRes.pulledRawDb as CrystalDb).prefs.themeMode).toBe('dark');
  });

  it('performs 3-way auto-merge on concurrent edits (different cards lossless + same card conflict copy)', async () => {
    const server = new FakeWebDavServer();
    const store = new MemoryAssetStore();
    const baseDb = buildSeedDb();
    const userLib = baseDb.libraries.find((l) => !l.isSystem)!;
    const sharedCard = baseDb.cards.find((c) => c.cardType === 'note')!;

    let syncState: LocalSyncState = { lastSyncedAt: 0, lastSyncedDbSha256: null, lastSyncedLocalSha256: null };
    let syncBaseText: string | null = null;
    const backups: string[] = [];

    // Initial push establishes shared base
    await runMobileWebDavSync({
      config: baseCfg,
      currentDb: baseDb,
      assetStore: store,
      transport: server,
      localSyncState: syncState,
      onSaveLocalSyncState: (s) => {
        syncState = s;
      },
      readSyncBase: async () => syncBaseText,
      writeSyncBase: async (c) => {
        syncBaseText = c;
      },
    });

    // Case A: Desktop adds Card B while Mobile adds Card A -> auto-merge with 0 conflict copies
    const mobileCard = makeRichNoteCard({ libraryId: userLib.id, markdown: '手机端新增的灵感卡' });
    const mobileDbA = insertCard(baseDb, mobileCard);
    const desktopCard = makeRichNoteCard({ libraryId: userLib.id, markdown: '桌面端新增的论文笔记' });
    const desktopDbB = insertCard(baseDb, desktopCard);
    const desktopBytesB = utf8Encode(serializeSyncSafeDb(desktopDbB));
    const desktopShaB = await sha256Hex(desktopBytesB);
    server.files.set(
      'https://dav.example.com/dav/LumirVault/.lumir/db.json.gz',
      await gzipCompress(desktopBytesB),
    );
    server.files.set(
      'https://dav.example.com/dav/LumirVault/.lumir/sync-manifest.json',
      utf8Encode(
        JSON.stringify({
          updatedAt: Date.now(),
          dbSha256: desktopShaB,
          dbCompressed: true,
          assets: {},
          annotations: {},
        }),
      ),
    );

    const mergeResA = await runMobileWebDavSync({
      config: baseCfg,
      currentDb: mobileDbA,
      assetStore: store,
      transport: server,
      localSyncState: syncState,
      onSaveLocalSyncState: (s) => {
        syncState = s;
      },
      onSaveBackup: async (kind, _c, ts) => {
        const n = `db.${kind}.${ts}.json`;
        backups.push(n);
        return n;
      },
      readSyncBase: async () => syncBaseText,
      writeSyncBase: async (c) => {
        syncBaseText = c;
      },
    });

    expect(mergeResA.status).toBe('merged');
    expect(mergeResA.pulledDb).toBe(true);
    expect(mergeResA.hasConflictCopies).toBe(false);
    expect(mergeResA.mergeStats?.conflictCopiesCreated).toBe(0);
    expect(mergeResA.mergedDb).toBeDefined();
    expect(checkInvariants(mergeResA.mergedDb!)).toEqual([]);
    expect(mergeResA.mergedDb!.cards.some((c) => c.id === mobileCard.id)).toBe(true);
    expect(mergeResA.mergedDb!.cards.some((c) => c.id === desktopCard.id)).toBe(true);

    // Case B: Both Mobile and Desktop edit the SAME note card -> keeps newer + creates conflict copy card
    const afterMergeDb = mergeResA.mergedDb!;
    const mobileSameEdit = updateCardDoc(afterMergeDb, sharedCard.id, [
      paragraphBlock('手机端并发修改正文'),
    ]);
    const mobileEditedSameCard = {
      ...mobileSameEdit,
      cards: mobileSameEdit.cards.map((c) =>
        c.id === sharedCard.id ? { ...c, updatedAt: Date.now() + 5000 } : c,
      ),
    };
    const desktopSameEdit = updateCardDoc(afterMergeDb, sharedCard.id, [
      paragraphBlock('电脑端并发修改正文'),
    ]);
    const desktopEditedSameCard = {
      ...desktopSameEdit,
      cards: desktopSameEdit.cards.map((c) =>
        c.id === sharedCard.id ? { ...c, updatedAt: Date.now() + 1000 } : c,
      ),
    };
    const desktopSameBytes = utf8Encode(serializeSyncSafeDb(desktopEditedSameCard));
    const desktopSameSha = await sha256Hex(desktopSameBytes);
    server.files.set(
      'https://dav.example.com/dav/LumirVault/.lumir/db.json.gz',
      await gzipCompress(desktopSameBytes),
    );
    server.files.set(
      'https://dav.example.com/dav/LumirVault/.lumir/sync-manifest.json',
      utf8Encode(
        JSON.stringify({
          updatedAt: Date.now(),
          dbSha256: desktopSameSha,
          dbCompressed: true,
          assets: {},
          annotations: {},
        }),
      ),
    );

    const mergeResB = await runMobileWebDavSync({
      config: baseCfg,
      currentDb: mobileEditedSameCard,
      assetStore: store,
      transport: server,
      localSyncState: syncState,
      onSaveLocalSyncState: (s) => {
        syncState = s;
      },
      onSaveBackup: async (kind, _c, ts) => {
        const n = `db.${kind}.${ts}.json`;
        backups.push(n);
        return n;
      },
      readSyncBase: async () => syncBaseText,
      writeSyncBase: async (c) => {
        syncBaseText = c;
      },
    });

    expect(mergeResB.status).toBe('merged');
    expect(mergeResB.hasConflictCopies).toBe(true);
    expect(mergeResB.mergeStats?.conflictCopiesCreated).toBe(1);
    expect(checkInvariants(mergeResB.mergedDb!)).toEqual([]);
    const primaryCard = mergeResB.mergedDb!.cards.find((c) => c.id === sharedCard.id);
    const conflictCopy = mergeResB.mergedDb!.cards.find((c) => c.id.startsWith('crd_conflict_'));
    expect(primaryCard?.cardType === 'note' ? primaryCard.payload.text : '').toContain('手机端并发修改正文');
    expect(conflictCopy?.cardType === 'note' ? conflictCopy.payload.text : '').toContain('电脑端并发修改正文');
    expect(backups.some((b) => b.startsWith('db.conflict.'))).toBe(true);
  });

  it('retries retryable HTTP 429/503 responses up to 3 attempts and bounds sidecar concurrency to 4', async () => {
    const server = new FakeWebDavServer();
    server.artificialDelayMs = 10;
    const store = new MemoryAssetStore();
    const db = buildSeedDb();

    // Queue 2 transient failures (429 then 503) on sync-manifest.json GET -> 3rd attempt succeeds
    const manifestUrl = 'https://dav.example.com/dav/LumirVault/.lumir/sync-manifest.json';
    server.transientFailures.set(`GET ${manifestUrl}`, [429, 503]);

    // Add 6 assets (= 12 sidecar files: 6 .bin + 6 .meta.json) to test bounded concurrency = 4
    for (let i = 0; i < 6; i += 1) {
      const bin = new Uint8Array([i + 1, i + 2, i + 3, i + 4]);
      await store.putAsset({
        id: `ast_conc_${i}`,
        kind: 'pdf',
        name: `doc-${i}.pdf`,
        mimeType: 'application/pdf',
        size: bin.byteLength,
        data: bin.buffer.slice(0),
        createdAt: 1000 + i,
        updatedAt: 2000 + i,
      });
    }

    let state: LocalSyncState = { lastSyncedAt: 0, lastSyncedDbSha256: null, lastSyncedLocalSha256: null };
    const res = await runMobileWebDavSync({
      config: baseCfg,
      currentDb: db,
      assetStore: store,
      transport: server,
      localSyncState: state,
      onSaveLocalSyncState: (s) => {
        state = s;
      },
      readSyncBase: async () => null,
      writeSyncBase: async () => {},
      retryDelayMs: () => 0,
    });

    expect(res.status).toBe('pushed');
    expect(res.uploadedFiles).toBe(13); // 12 asset files + 1 db.json.gz
    expect(server.maxConcurrentRequests).toBeLessThanOrEqual(4);
    expect(server.maxConcurrentRequests).toBeGreaterThanOrEqual(2);
    const manifestGets = server.requestLog.filter((r) => r.method === 'GET' && r.url === manifestUrl);
    expect(manifestGets).toHaveLength(3);
  });

  it('round-trips all Desktop v2.1 fields (nested folders, view folderId, collapsed section, title styles, trashed, partial refs, math, prefs, custom templates)', async () => {
    const baseDb = buildSeedDb();
    const userLib = baseDb.libraries.find((l) => !l.isSystem)!;
    const parentFolder = {
      id: 'fld_parent',
      title: '研究专题',
      sortOrder: 'a0',
      createdAt: 1000,
      updatedAt: 1000,
    };
    const childFolder = {
      id: 'fld_child',
      title: '注意力机制',
      parentId: 'fld_parent',
      sortOrder: 'a1',
      createdAt: 1001,
      updatedAt: 1001,
    };
    const boardView = baseDb.views.find((v) => v.viewType === 'board')!;
    const existingSection = baseDb.viewItems.find((i) => i.itemKind === 'section' && i.viewId === boardView.id);
    const noteCard = baseDb.cards.find((c) => c.cardType === 'note')!;
    const targetCard = baseDb.cards.find((c) => c.cardType === 'note' && c.id !== noteCard.id)!;

    const v21Db = {
      ...baseDb,
      libraries: baseDb.libraries.map((l) =>
        l.id === userLib.id ? { ...l, folders: [parentFolder, childFolder] } : l,
      ),
      views: baseDb.views.map((v) =>
        v.id === boardView.id ? { ...v, libraryId: userLib.id, folderId: 'fld_child' } : v,
      ),
      viewItems: baseDb.viewItems.map((i) =>
        existingSection && i.id === existingSection.id ? { ...i, collapsed: true } : i,
      ),
      cards: baseDb.cards.map((c) => {
        if (c.id === noteCard.id && c.cardType === 'note') {
          return {
            ...c,
            libraryId: userLib.id,
            folderId: 'fld_child',
            titleColor: 'jade' as const,
            titleAlign: 'center' as const,
            payload: {
              ...c.payload,
              doc: {
                version: 1 as const,
                blocks: [
                  {
                    id: 'blk_intro',
                    type: 'paragraph',
                    content: [
                      { type: 'text', text: '见推导：' },
                      {
                        type: 'inlineMath',
                        props: { latex: 'E = mc^2' },
                      },
                      {
                        type: 'cardLink',
                        props: {
                          cardId: targetCard.id,
                          label: '目标卡',
                          blockId: 'blk_target',
                          anchorLabel: '核心公式',
                          scope: 'section' as const,
                        },
                      },
                    ],
                  },
                  {
                    id: 'blk_math',
                    type: 'math',
                    props: { latex: '\\sum_{i=1}^{n} x_i^2' },
                  },
                  {
                    id: 'blk_embed',
                    type: 'cardEmbed',
                    props: {
                      cardId: targetCard.id,
                      label: '目标卡',
                      blockId: 'blk_target',
                      anchorLabel: '核心公式',
                      scope: 'block' as const,
                    },
                  },
                ],
              },
            },
          };
        }
        if (c.id === targetCard.id) {
          return { ...c, triageStatus: 'trashed' as const };
        }
        return c;
      }),
      prefs: {
        ...baseDb.prefs,
        language: 'en' as const,
        headingAlign: 'center' as const,
        headingFontSize: 'lg' as const,
        colorfulHeadings: true,
        modules: { custom_card_studio: true },
        enableDailyReview: true,
        enableGraphView: true,
        customCardTemplates: [
          {
            id: 'tpl_sync_1',
            title: 'ROI 估算',
            icon: '📊',
            formula: {
              inputs: [{ key: 'x', label: '投入', min: 1, max: 100, step: 1, defaultValue: 10 }],
              outputs: [{ label: '产出', formula: 'x * 2', decimals: 1, highlight: true }],
            },
            createdAt: 100,
            updatedAt: 200,
          },
        ],
      },
    };

    const exported = await exportLumirArchive(v21Db, new MemoryAssetStore(), '2026-12-19');
    const parsed = await parseLumirBackupBytes(exported.bytes);
    const restored = normalizeDb(parsed.rawDb);
    expect(checkInvariants(restored)).toEqual([]);

    const restoredLib = restored.libraries.find((l) => l.id === userLib.id)!;
    expect(restoredLib.folders?.find((f) => f.id === 'fld_child')?.parentId).toBe('fld_parent');
    expect(restored.views.find((v) => v.id === boardView.id)?.folderId).toBe('fld_child');
    if (existingSection) {
      const restoredSection = restored.viewItems.find((i) => i.id === existingSection.id);
      expect(restoredSection && 'collapsed' in restoredSection ? restoredSection.collapsed : undefined).toBe(true);
    }

    const restoredNote = restored.cards.find((c) => c.id === noteCard.id)!;
    expect(restoredNote.titleColor).toBe('jade');
    expect(restoredNote.titleAlign).toBe('center');
    expect(restoredNote.cardType).toBe('note');
    if (restoredNote.cardType === 'note') {
      const blocks = restoredNote.payload.doc.blocks;
      expect(blocks.find((b) => b.type === 'math')?.props?.latex).toBe('\\sum_{i=1}^{n} x_i^2');
      const embed = blocks.find((b) => b.type === 'cardEmbed');
      expect(embed?.props?.scope).toBe('block');
      expect(embed?.props?.blockId).toBe('blk_target');
      expect(embed?.props?.anchorLabel).toBe('核心公式');
      const intro = blocks[0]?.content;
      expect(Array.isArray(intro)).toBe(true);
      if (Array.isArray(intro)) {
        const inlineMath = intro.find((item) => item.type === 'inlineMath');
        expect(inlineMath?.props?.latex).toBe('E = mc^2');
        const link = intro.find((item) => item.type === 'cardLink');
        expect(link?.props?.scope).toBe('section');
        expect(link?.props?.blockId).toBe('blk_target');
      }
    }

    expect(restored.cards.find((c) => c.id === targetCard.id)?.triageStatus).toBe('trashed');
    expect(restored.prefs.language).toBe('en');
    expect(restored.prefs.headingAlign).toBe('center');
    expect(restored.prefs.headingFontSize).toBe('lg');
    expect(restored.prefs.colorfulHeadings).toBe(true);
    expect(restored.prefs.modules?.custom_card_studio).toBe(true);
    expect(restored.prefs.enableDailyReview).toBe(true);
    expect(restored.prefs.enableGraphView).toBe(true);
    expect(restored.prefs.customCardTemplates).toHaveLength(1);
    expect(restored.prefs.customCardTemplates?.[0]?.title).toBe('ROI 估算');
  });
});
