import { describe, expect, it } from 'vitest';
import { MemoryAssetStore } from '@lumir/core/data/assets';
import {
  GZIP_DB_THRESHOLD_BYTES,
  S3_PRESETS,
  buildCanonicalQueryString,
  buildS3ObjectKey,
  buildS3Target,
  bytesToHex,
  createS3Client,
  deriveSigningKey,
  formatAmzTimestamps,
  gzipCompress,
  hmacSha256,
  parseS3ListObjectsXml,
  s3DeleteObject,
  s3GetBytes,
  s3GetRemoteDb,
  s3HeadObject,
  s3ListObjects,
  s3PutBytes,
  s3PutRemoteDb,
  s3TestConnection,
  signAwsV4,
  validateS3Config,
  type S3ClientConfig,
  type WebDavHttpRequest,
  type WebDavHttpResponse,
  type WebDavTransport,
} from '@/data/mobileS3';
import {
  DEFAULT_WEBDAV_CONFIG,
  isRemoteSyncConfigured,
  remoteSyncProviderLabel,
  runMobileWebDavSync,
  testWebDavConnection,
  type LocalSyncState,
  type SyncManifest,
  type WebDavConfig,
} from '@/data/mobileWebdav';
import { buildSeedDb } from '@/data/seed';
import { checkInvariants } from '@lumir/core/domain/invariants';
import { insertCard, makeRichNoteCard } from '@lumir/core/domain/ops';
import { serializeSyncSafeDb, sha256Hex, utf8Decode, utf8Encode } from '@lumir/core/lib/lumirArchive';

class FakeS3Server implements WebDavTransport {
  readonly objects = new Map<string, { bytes: Uint8Array; contentType: string; etag: string }>();
  readonly requests: WebDavHttpRequest[] = [];
  readonly transientFailures = new Map<string, number[]>();
  failAuth = false;

  async request(req: WebDavHttpRequest): Promise<WebDavHttpResponse> {
    this.requests.push(req);

    // Every S3 request must carry AWS SigV4 headers
    expect(req.headers.Authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=/);
    expect(req.headers['x-amz-date']).toMatch(/^\d{8}T\d{6}Z$/);
    expect(req.headers['x-amz-content-sha256']).toMatch(/^[0-9a-f]{64}$/);
    expect(req.headers.Host).toBeTruthy();

    if (this.failAuth) {
      return { status: 403, bytes: utf8Encode('<Error><Code>AccessDenied</Code></Error>') };
    }

    const parsed = new URL(req.url);
    const key = parsed.pathname.replace(/^\/+/, '');
    const failKey = `${req.method} ${key}`;
    const queued = this.transientFailures.get(failKey);
    if (queued && queued.length > 0) {
      return { status: queued.shift()!, bytes: new Uint8Array(0) };
    }

    if (req.method === 'GET' && parsed.searchParams.get('list-type') === '2') {
      const prefix = parsed.searchParams.get('prefix') ?? '';
      const maxKeys = Number(parsed.searchParams.get('max-keys') ?? '1000');
      const matched = Array.from(this.objects.entries())
        .filter(([k]) => !prefix || k.endsWith(prefix) || k.includes(`/${prefix}`) || k.startsWith(prefix))
        .slice(0, maxKeys);
      const xml = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<ListBucketResult>',
        `<IsTruncated>false</IsTruncated>`,
        ...matched.map(
          ([k, obj]) =>
            `<Contents><Key>${k}</Key><Size>${obj.bytes.byteLength}</Size><ETag>"${obj.etag}"</ETag><LastModified>2026-12-27T00:00:00.000Z</LastModified></Contents>`,
        ),
        '</ListBucketResult>',
      ].join('');
      return { status: 200, bytes: utf8Encode(xml) };
    }

    switch (req.method) {
      case 'PUT': {
        const body = (req.body ?? new Uint8Array(0)).slice();
        const etag = await sha256Hex(body);
        this.objects.set(key, {
          bytes: body,
          contentType: req.headers['Content-Type'] ?? 'application/octet-stream',
          etag: etag.slice(0, 32),
        });
        return { status: 200, bytes: new Uint8Array(0), headers: { etag: `"${etag.slice(0, 32)}"` } };
      }
      case 'GET': {
        const found = this.objects.get(key);
        if (!found) return { status: 404, bytes: new Uint8Array(0) };
        return {
          status: 200,
          bytes: found.bytes.slice(),
          headers: { 'content-type': found.contentType, etag: `"${found.etag}"` },
        };
      }
      case 'HEAD': {
        const found = this.objects.get(key);
        if (!found) return { status: 404, bytes: new Uint8Array(0) };
        return {
          status: 200,
          bytes: new Uint8Array(0),
          headers: {
            'content-length': String(found.bytes.byteLength),
            'content-type': found.contentType,
            etag: `"${found.etag}"`,
          },
        };
      }
      case 'DELETE': {
        const existed = this.objects.delete(key);
        return { status: existed ? 204 : 404, bytes: new Uint8Array(0) };
      }
      default:
        return { status: 405, bytes: new Uint8Array(0) };
    }
  }
}

describe('Mobile S3 AWS SigV4 signing & request formatting (matching Rust s3.rs)', () => {
  it('computes RFC 4231 HMAC-SHA256 test vector case 2', async () => {
    const mac = await hmacSha256(utf8Encode('Jefe'), utf8Encode('what do ya want for nothing?'));
    expect(bytesToHex(mac)).toBe(
      '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
    );
  });

  it('matches AWS SigV4 official reference vector byte-for-byte', async () => {
    const signingKey = await deriveSigningKey(
      'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      '20130524',
      'us-east-1',
      's3',
    );
    expect(bytesToHex(signingKey)).toBe(
      'dbb893acc010964918f1fd433add87c70e8b0db6be30c1fbeafefa5ec6ba8378',
    );

    const signed = await signAwsV4({
      method: 'GET',
      canonicalUri: '/test.txt',
      canonicalQuery: '',
      hostHeader: 'examplebucket.s3.amazonaws.com',
      payload: new Uint8Array(0),
      region: 'us-east-1',
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      unixSecs: 1_369_353_600,
    });

    expect(signed.amzDate).toBe('20130524T000000Z');
    expect(signed.payloadHash).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    expect(signed.authorization).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=df548e2ce037944d03f3e68682813b093763996d597cf890ca3d9037fd231eb4',
    );
  });

  it('formats AMZ timestamps across epoch, standard date, and leap year', () => {
    expect(formatAmzTimestamps(0)).toEqual({
      dateStamp: '19700101',
      amzDate: '19700101T000000Z',
    });
    expect(formatAmzTimestamps(1_369_353_600)).toEqual({
      dateStamp: '20130524',
      amzDate: '20130524T000000Z',
    });
    expect(formatAmzTimestamps(1_709_251_199)).toEqual({
      dateStamp: '20240229',
      amzDate: '20240229T235959Z',
    });
  });

  it('supports path-style and virtual-hosted style URLs identically to s3.rs', () => {
    const r2: S3ClientConfig = {
      endpoint: 'https://acct123.r2.cloudflarestorage.com:443/',
      region: 'auto',
      bucket: 'lumir-notes',
      accessKeyId: 'ak',
      secretAccessKey: 'sk',
      prefix: 'LumirVault',
      forcePathStyle: true,
    };
    expect(buildS3Target(r2, 'LumirVault/.lumir/db.json.gz')).toEqual({
      hostHeader: 'acct123.r2.cloudflarestorage.com',
      canonicalUri: '/lumir-notes/LumirVault/.lumir/db.json.gz',
      url: 'https://acct123.r2.cloudflarestorage.com/lumir-notes/LumirVault/.lumir/db.json.gz',
    });

    const minio: S3ClientConfig = {
      endpoint: 'http://127.0.0.1:9000',
      region: 'us-east-1',
      bucket: 'lumir',
      accessKeyId: 'ak',
      secretAccessKey: 'sk',
      prefix: '',
      forcePathStyle: true,
    };
    expect(buildS3Target(minio, null)).toEqual({
      hostHeader: '127.0.0.1:9000',
      canonicalUri: '/lumir',
      url: 'http://127.0.0.1:9000/lumir',
    });

    const oss: S3ClientConfig = {
      endpoint: 'https://oss-cn-hangzhou.aliyuncs.com',
      region: 'oss-cn-hangzhou',
      bucket: 'my-lumir-bucket',
      accessKeyId: 'ak',
      secretAccessKey: 'sk',
      prefix: 'LumirVault',
      forcePathStyle: false,
    };
    expect(buildS3Target(oss, 'LumirVault/.lumir/sync-manifest.json')).toEqual({
      hostHeader: 'my-lumir-bucket.oss-cn-hangzhou.aliyuncs.com',
      canonicalUri: '/LumirVault/.lumir/sync-manifest.json',
      url: 'https://my-lumir-bucket.oss-cn-hangzhou.aliyuncs.com/LumirVault/.lumir/sync-manifest.json',
    });

    // Avoid double-prepending bucket when already in endpoint host
    const ossDup: S3ClientConfig = {
      ...oss,
      endpoint: 'https://my-lumir-bucket.oss-cn-hangzhou.aliyuncs.com',
    };
    expect(buildS3Target(ossDup, null)).toEqual({
      hostHeader: 'my-lumir-bucket.oss-cn-hangzhou.aliyuncs.com',
      canonicalUri: '/',
      url: 'https://my-lumir-bucket.oss-cn-hangzhou.aliyuncs.com/',
    });

    expect(buildCanonicalQueryString({ prefix: 'LumirVault/.lumir/', 'list-type': 2, 'max-keys': 50 })).toBe(
      'list-type=2&max-keys=50&prefix=LumirVault%2F.lumir%2F',
    );
    expect(buildS3ObjectKey(r2, ['.lumir', 'db.json.gz'])).toBe('LumirVault/.lumir/db.json.gz');
  });

  it('validates S3 configs and blocks invalid buckets, traversal prefixes, and SSRF endpoints', () => {
    const valid: S3ClientConfig = {
      endpoint: 'https://acct.r2.cloudflarestorage.com',
      region: 'auto',
      bucket: 'lumir-vault',
      accessKeyId: 'ak',
      secretAccessKey: 'sk',
      prefix: 'notes',
      forcePathStyle: true,
    };
    expect(() => validateS3Config(valid)).not.toThrow();
    expect(() => validateS3Config({ ...valid, prefix: '' })).not.toThrow();
    expect(() => validateS3Config({ ...valid, bucket: 'ab' })).toThrow();
    expect(() => validateS3Config({ ...valid, bucket: 'UPPER' })).toThrow();
    expect(() => validateS3Config({ ...valid, bucket: 'a..b' })).toThrow();
    expect(() => validateS3Config({ ...valid, accessKeyId: '' })).toThrow();
    expect(() => validateS3Config({ ...valid, secretAccessKey: '' })).toThrow();
    expect(() => validateS3Config({ ...valid, endpoint: 'http://169.254.169.254/' })).toThrow();
    expect(() => validateS3Config({ ...valid, prefix: '../escape' })).toThrow();
  });

  it('exposes all required S3 presets (R2, Aliyun OSS, Tencent COS, B2, MinIO, AWS S3, Custom)', () => {
    const ids = S3_PRESETS.map((p) => p.id);
    expect(ids).toEqual(['r2', 'aliyun-oss', 'tencent-cos', 'b2', 'minio', 'aws-s3', 'custom']);
    expect(S3_PRESETS.find((p) => p.id === 'r2')?.forcePathStyle).toBe(true);
    expect(S3_PRESETS.find((p) => p.id === 'r2')?.region).toBe('auto');
    expect(S3_PRESETS.find((p) => p.id === 'aliyun-oss')?.forcePathStyle).toBe(false);
    expect(S3_PRESETS.find((p) => p.id === 'tencent-cos')?.forcePathStyle).toBe(false);
    expect(S3_PRESETS.find((p) => p.id === 'minio')?.forcePathStyle).toBe(true);
  });

  it('parses S3 ListObjectsV2 XML including pagination and XML entities', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <ListBucketResult>
        <IsTruncated>true</IsTruncated>
        <NextContinuationToken>tok_next_123</NextContinuationToken>
        <Contents>
          <Key>LumirVault/.lumir/db.json.gz</Key>
          <Size>8192</Size>
          <ETag>&quot;abc123&quot;</ETag>
          <LastModified>2026-12-27T01:02:03.000Z</LastModified>
        </Contents>
      </ListBucketResult>`;
    expect(parseS3ListObjectsXml(xml)).toEqual({
      isTruncated: true,
      nextContinuationToken: 'tok_next_123',
      objects: [
        {
          key: 'LumirVault/.lumir/db.json.gz',
          size: 8192,
          etag: '"abc123"',
          lastModified: '2026-12-27T01:02:03.000Z',
        },
      ],
    });
  });
});

describe('Mobile S3 client operations & end-to-end sync engine integration', () => {
  const s3Cfg: S3ClientConfig = {
    endpoint: 'https://acct123.r2.cloudflarestorage.com',
    region: 'auto',
    bucket: 'lumir-notes',
    accessKeyId: 'AKIA_TEST_KEY',
    secretAccessKey: 'SECRET_TEST_KEY',
    prefix: 'LumirVault',
    forcePathStyle: true,
  };

  const syncCfg: WebDavConfig = {
    ...DEFAULT_WEBDAV_CONFIG,
    enabled: true,
    provider: 's3',
    s3Endpoint: s3Cfg.endpoint,
    s3Region: s3Cfg.region,
    s3Bucket: s3Cfg.bucket,
    s3AccessKeyId: s3Cfg.accessKeyId,
    s3SecretAccessKey: s3Cfg.secretAccessKey,
    s3Prefix: s3Cfg.prefix,
    s3ForcePathStyle: s3Cfg.forcePathStyle,
    autoMerge: true,
  };

  it('supports GET, PUT, HEAD, LIST, DELETE, connection test, gzip remote DB, and 3-attempt retry', async () => {
    const server = new FakeS3Server();

    expect(isRemoteSyncConfigured(syncCfg)).toBe(true);
    expect(remoteSyncProviderLabel(syncCfg)).toBe('S3 对象存储');

    const okMsg = await s3TestConnection(s3Cfg, server);
    expect(okMsg).toContain('lumir-notes');
    expect(okMsg).toContain('/LumirVault');

    // Auth failure
    server.failAuth = true;
    await expect(testWebDavConnection(syncCfg, server)).rejects.toThrow(/认证或权限失败/);
    server.failAuth = false;

    // Retry transient 503 on PUT
    server.transientFailures.set('PUT lumir-notes/LumirVault/.lumir/hello.txt', [503, 429]);
    await s3PutBytes(s3Cfg, ['.lumir', 'hello.txt'], utf8Encode('hello s3'), 'text/plain', server, {
      retryDelayMs: () => 0,
    });

    const head = await s3HeadObject(s3Cfg, ['.lumir', 'hello.txt'], server);
    expect(head.exists).toBe(true);
    expect(head.status).toBe(200);

    const fetched = await s3GetBytes(s3Cfg, ['.lumir', 'hello.txt'], server);
    expect(utf8Decode(fetched!)).toBe('hello s3');

    const listed = await s3ListObjects(s3Cfg, ['.lumir'], { maxKeys: 10 }, server);
    expect(listed.objects.some((o) => o.key.includes('hello.txt'))).toBe(true);

    expect(await s3DeleteObject(s3Cfg, ['.lumir', 'hello.txt'], server)).toBe(true);
    expect(await s3DeleteObject(s3Cfg, ['.lumir', 'hello.txt'], server)).toBe(false);
    expect(await s3GetBytes(s3Cfg, ['.lumir', 'hello.txt'], server)).toBeNull();

    // Gzip DB upload (>= 4096 B) and download roundtrip via createS3Client
    const client = createS3Client(s3Cfg, server, { retryDelayMs: () => 0 });
    const bigPayload = utf8Encode(JSON.stringify({ data: 'lumir-s3-sync-payload-'.repeat(300) }));
    expect(bigPayload.byteLength).toBeGreaterThanOrEqual(GZIP_DB_THRESHOLD_BYTES);
    const putDbRes = await client.putRemoteDb(bigPayload);
    expect(putDbRes.compressed).toBe(true);
    expect(server.objects.has('lumir-notes/LumirVault/.lumir/db.json.gz')).toBe(true);

    const gotDb = await client.getRemoteDb(true);
    expect(await sha256Hex(gotDb!)).toBe(await sha256Hex(bigPayload));
  });

  it('does not overwrite an S3 database with a missing or corrupt manifest', async () => {
    const server = new FakeS3Server();
    const dbKey = 'lumir-notes/LumirVault/.lumir/db.json.gz';
    const manifestKey = 'lumir-notes/LumirVault/.lumir/sync-manifest.json';
    const original = { bytes: utf8Encode('existing'), contentType: 'application/gzip', etag: 'original' };
    server.objects.set(dbKey, original);
    const sync = () => runMobileWebDavSync({
      config: syncCfg, currentDb: buildSeedDb(), assetStore: new MemoryAssetStore(), transport: server,
    });
    await expect(sync()).rejects.toThrow(/缺少同步清单/);
    server.objects.set(manifestKey, { ...original, bytes: utf8Encode('{}') });
    await expect(sync()).rejects.toThrow(/清单损坏/);
    expect(server.objects.get(dbKey)).toBe(original);
    expect(server.requests.some(req => req.method === 'PUT')).toBe(false);
  });

  it('runs full Mobile <-> Desktop S3 sync (gzip push, pull, and 3-way auto-merge without MKCOL)', async () => {
    const server = new FakeS3Server();
    const assetStore = new MemoryAssetStore();
    const db1 = buildSeedDb();
    const userLib = db1.libraries.find((l) => !l.isSystem)!;

    let syncState: LocalSyncState = { lastSyncedAt: 0, lastSyncedDbSha256: null, lastSyncedLocalSha256: null };
    let syncBaseText: string | null = null;

    // 1. Mobile pushes to S3 (no WebDAV MKCOL calls issued)
    const pushRes = await runMobileWebDavSync({
      config: syncCfg,
      currentDb: db1,
      assetStore,
      transport: server,
      localSyncState: syncState,
      onSaveLocalSyncState: (s) => {
        syncState = s;
      },
      readSyncBase: async () => syncBaseText,
      writeSyncBase: async (c) => {
        syncBaseText = c;
      },
      retryDelayMs: () => 0,
    });
    expect(pushRes.status).toBe('pushed');
    expect(pushRes.provider).toBe('s3');
    expect(pushRes.dbCompressed).toBe(true);
    expect(server.requests.some((r) => r.method === 'MKCOL')).toBe(false);
    expect(server.objects.has('lumir-notes/LumirVault/.lumir/db.json.gz')).toBe(true);
    expect(server.objects.has('lumir-notes/LumirVault/.lumir/sync-manifest.json')).toBe(true);

    // 2. Concurrent edits on Desktop S3 & Mobile -> 3-way auto-merge over S3
    const mobileCard = makeRichNoteCard({ libraryId: userLib.id, markdown: 'S3 手机端笔记' });
    const mobileDb = insertCard(db1, mobileCard);
    const desktopCard = makeRichNoteCard({ libraryId: userLib.id, markdown: 'S3 桌面端笔记' });
    const desktopDb = insertCard(db1, desktopCard);
    const desktopBytes = utf8Encode(serializeSyncSafeDb(desktopDb));
    const desktopSha = await sha256Hex(desktopBytes);
    server.objects.set('lumir-notes/LumirVault/.lumir/db.json.gz', {
      bytes: await gzipCompress(desktopBytes),
      contentType: 'application/gzip',
      etag: 'desktop_etag',
    });
    const remoteManifest: SyncManifest = {
      updatedAt: Date.now(),
      dbSha256: desktopSha,
      dbCompressed: true,
      assets: {},
      annotations: {},
    };
    server.objects.set('lumir-notes/LumirVault/.lumir/sync-manifest.json', {
      bytes: utf8Encode(JSON.stringify(remoteManifest)),
      contentType: 'application/json',
      etag: 'manifest_etag',
    });

    const mergeRes = await runMobileWebDavSync({
      config: syncCfg,
      currentDb: mobileDb,
      assetStore,
      transport: server,
      localSyncState: syncState,
      onSaveLocalSyncState: (s) => {
        syncState = s;
      },
      readSyncBase: async () => syncBaseText,
      writeSyncBase: async (c) => {
        syncBaseText = c;
      },
      retryDelayMs: () => 0,
    });

    expect(mergeRes.status).toBe('merged');
    expect(mergeRes.provider).toBe('s3');
    expect(mergeRes.hasConflictCopies).toBe(false);
    expect(mergeRes.mergedDb).toBeDefined();
    expect(checkInvariants(mergeRes.mergedDb!)).toEqual([]);
    expect(mergeRes.mergedDb!.cards.some((c) => c.id === mobileCard.id)).toBe(true);
    expect(mergeRes.mergedDb!.cards.some((c) => c.id === desktopCard.id)).toBe(true);

    // 3. Subsequent sync with merged DB is immediately up_to_date
    const noopRes = await runMobileWebDavSync({
      config: syncCfg,
      currentDb: mergeRes.mergedDb!,
      assetStore,
      transport: server,
      localSyncState: syncState,
      onSaveLocalSyncState: (s) => {
        syncState = s;
      },
      readSyncBase: async () => syncBaseText,
      writeSyncBase: async (c) => {
        syncBaseText = c;
      },
      retryDelayMs: () => 0,
    });
    expect(noopRes.status).toBe('up_to_date');
  });
});
