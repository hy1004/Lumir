/**
 * Lumir Mobile 跨端增量同步引擎（WebDAV + S3 对象存储）+ 本机同步快照仓。
 *
 * 与桌面端 `src-tauri/src/webdav.rs` & `src-tauri/src/s3.rs` 保持 100% 逐字节协议一致：
 * - 远端目录结构：
 *   `<remoteDir/s3Prefix>/.lumir/sync-manifest.json`（含 `dbCompressed` 字段）
 *   `<remoteDir/s3Prefix>/.lumir/db.json.gz`（载荷 >= 4096 B 自动 gzip 压缩）或 `.lumir/db.json`
 *   `<remoteDir/s3Prefix>/.lumir/assets/<id>.bin` + `<id>.meta.json`
 *   `<remoteDir/s3Prefix>/.lumir/annotations/<viewId>__<page>.json`
 * - 传输层：
 *   - Android Capacitor 原生壳走 `LumirWebDav` 原生 OkHttp 插件（WebDAV & S3 均无 CORS 限制）；
 *   - Web 浏览器走标准 `fetch`。
 * - 同步可靠性与防丢：
 *   - 支持 3 次指数退避重试（408/429/5xx 与临时网络错误）与受控并发旁路传输（并发上限 4）；
 *   - API Key 与自定义代理 baseUrl 仅存本机，不上传云端；
 *   - 每次成功同步自动持久化三方合并基准快照（IndexedDB `syncBackups` 仓库，保持 `DB_VERSION = 5`）；
 *   - 并发修改默认走实体级三方自动合并（`mergeCrystalDb`），同一卡片冲突自动保留无损冲突副本，永不静默覆盖；
 *   - 所有下载的 `db.json`、PDF 资产与手写墨迹均强制校验 SHA-256。
 */

import type { AssetKind, AssetRecord, CrystalAssetStore } from '@lumir/core/data/assets';
import {
  SYNC_BASE_FILE_NAME,
  clearSyncBaseSnapshot,
  openCrystalDatabase,
  readSyncBaseSnapshot,
  writeSyncBaseSnapshot,
} from '@lumir/core/data/idb';
import {
  GZIP_DB_THRESHOLD_BYTES,
  MAX_RETRY_ATTEMPTS,
  S3_PRESETS,
  canUseGzipCompression,
  defaultWebDavTransport,
  getResponseHeader,
  gzipCompress,
  gzipDecompress,
  isGzipBytes,
  isRetryableStatus,
  isSuccessStatus,
  parseRemoteDirSegments,
  retryBackoffMs,
  s3GetBytes,
  s3PutBytes,
  s3TestConnection,
  validateRemoteUrl,
  validateS3Config,
  withRetry,
  type RetryOptions,
  type S3ClientConfig,
  type S3Preset,
  type WebDavHttpRequest,
  type WebDavHttpResponse,
  type WebDavTransport,
} from '@/data/mobileS3';
import {
  buildAssetMetaJson,
  bytesToBase64,
  collectAllAnnotations,
  isSafeFlatFilename,
  parseAnnotationFileName,
  sanitizeSidecarId,
  serializeSyncSafeDb,
  sha256Hex,
  utf8Decode,
  utf8Encode,
  type LumirAssetMetaJson,
} from '@lumir/core/lib/lumirArchive';
import { checkInvariants } from '@lumir/core/domain/invariants';
import { normalizeDb, validateSnapshot } from '@lumir/core/domain/migrate';
import {
  hasSyncRelevantChanges,
  mergeCrystalDb,
  type SyncMergeStats,
} from '@lumir/core/domain/syncMerge';
import type { CrystalDb, InkStroke } from '@lumir/core/domain/types';

export {
  GZIP_DB_THRESHOLD_BYTES,
  MAX_RETRY_ATTEMPTS,
  S3_PRESETS,
  defaultWebDavTransport,
  gzipCompress,
  gzipDecompress,
  hasSyncRelevantChanges,
  isRetryableStatus,
  parseRemoteDirSegments,
  retryBackoffMs,
  type RetryOptions,
  type S3ClientConfig,
  type S3Preset,
  type WebDavHttpRequest,
  type WebDavHttpResponse,
  type WebDavTransport,
};

export const SIDECAR_CONCURRENCY = 4;

// ---------------------------------------------------------------------------
// 公共类型（与桌面端 tauriFs.ts 保持完全一致）
// ---------------------------------------------------------------------------

export type WebDavConflictResolution = 'force_push' | 'force_pull' | 'ink_local' | 'ink_remote';
export type SyncProvider = 'webdav' | 's3';

export interface WebDavConfig {
  enabled: boolean;
  url: string;
  username: string;
  password: string;
  remoteDir: string;
  autoSyncMinutes: number;
  syncOnStartup: boolean;
  syncOnEdit: boolean;
  editDebounceSeconds: number;
  syncOnFocus: boolean;
  autoMerge: boolean;
  provider: SyncProvider;
  s3Endpoint: string;
  s3Region: string;
  s3Bucket: string;
  s3AccessKeyId: string;
  s3SecretAccessKey: string;
  s3Prefix: string;
  s3ForcePathStyle: boolean;
}

export interface WebDavPreset {
  id: string;
  label: string;
  url: string;
  hint: string;
}

export interface SyncBackupInfo {
  fileName: string;
  sizeBytes: number;
  modifiedAt: number;
  kind: 'conflict' | 'pre-pull' | 'other';
}

export interface SyncBackupRecord extends SyncBackupInfo {
  content: string;
}

export interface SyncManifest {
  updatedAt: number;
  dbSha256: string | null;
  dbCompressed?: boolean;
  assets: Record<string, string>;
  annotations: Record<string, string>;
}

export interface LocalSyncState {
  /** 此设备最后同步的每页摘要，独立于 db.json 的同步方向。 */
  annotationHashes?: Record<string, string>;
  lastSyncedAt: number;
  lastSyncedDbSha256: string | null;
  /** 手机端拉取并合并本机偏好后计算出的规范序列化哈希，避免拉取后下一次误判本地已改 */
  lastSyncedLocalSha256?: string | null;
}

export interface MobileWebDavSyncResult {
  status: 'pushed' | 'pulled' | 'merged' | 'up_to_date' | 'conflict' | 'ink_conflict';
  message: string;
  pulledDb: boolean;
  pulledRawDb?: unknown;
  /** 自动三方合并成功后的规范 CrystalDb（仅 status === 'merged' 时有值） */
  mergedDb?: CrystalDb;
  /** 自动三方合并统计 */
  mergeStats?: SyncMergeStats;
  /** 本次自动合并是否生成了卡片级冲突副本 */
  hasConflictCopies?: boolean;
  /** 远端 db 快照是否使用 gzip 压缩存储 */
  dbCompressed?: boolean;
  /** 本次同步使用的远端提供方 */
  provider?: SyncProvider;
  remoteDbSha: string | null;
  uploadedFiles: number;
  downloadedFiles: number;
  conflictBackupName?: string | null;
  syncedAt: number;
}

export const WEBDAV_PRESETS: readonly WebDavPreset[] = [
  {
    id: 'nutstore',
    label: '坚果云',
    url: 'https://dav.jianguoyun.com/dav/',
    hint: '需在坚果云网页端「账户信息 → 安全选项 → 第三方应用管理」生成应用密码',
  },
  {
    id: 'nextcloud',
    label: 'Nextcloud',
    url: 'https://your-domain.com/remote.php/dav/files/username/',
    hint: '填写 Nextcloud 个人 WebDAV 地址与应用密码',
  },
  {
    id: 'alist',
    label: 'Alist / OpenList',
    url: 'http://192.168.1.100:5244/dav/',
    hint: '支持自建 Alist 挂载任意网盘作为 WebDAV 后端',
  },
  {
    id: 'synology',
    label: '群晖 NAS',
    url: 'https://your-nas:5006/',
    hint: '在群晖套件中心启用 WebDAV Server（推荐 HTTPS 5006 端口）',
  },
  {
    id: 'self-hosted-dufs',
    label: '自建 dufs',
    url: 'http://127.0.0.1:5005/',
    hint: '极简轻量单容器 WebDAV 服务，适合局域网或自建服务器部署',
  },
  {
    id: 'custom',
    label: '自定义 WebDAV',
    url: '',
    hint: '任何兼容 RFC 4918 的标准 WebDAV 服务器',
  },
];

export const DEFAULT_WEBDAV_CONFIG: WebDavConfig = {
  enabled: false,
  url: '',
  username: '',
  password: '',
  remoteDir: 'LumirVault',
  autoSyncMinutes: 5,
  syncOnStartup: true,
  syncOnEdit: true,
  editDebounceSeconds: 20,
  syncOnFocus: true,
  autoMerge: true,
  provider: 'webdav',
  s3Endpoint: '',
  s3Region: 'auto',
  s3Bucket: '',
  s3AccessKeyId: '',
  s3SecretAccessKey: '',
  s3Prefix: 'LumirVault',
  s3ForcePathStyle: true,
};

// ---------------------------------------------------------------------------
// 配置规范化、提供方辅助函数与持久化（仅存本机，不进 CrystalDb）
// ---------------------------------------------------------------------------

const WEBDAV_CONFIG_KEY = 'lumir:webdav:config:v1';
const WEBDAV_STATE_KEY = 'lumir:webdav:sync-state:v1';
const MAX_LOCAL_SYNC_BACKUPS = 12;

export function normalizeWebDavConfig(raw?: Partial<WebDavConfig> | null): WebDavConfig {
  const parsed = raw ?? {};
  const provider: SyncProvider = parsed.provider === 's3' ? 's3' : 'webdav';
  return {
    enabled: Boolean(parsed.enabled),
    url: typeof parsed.url === 'string' ? parsed.url.trim() : '',
    username: typeof parsed.username === 'string' ? parsed.username.trim() : '',
    password: typeof parsed.password === 'string' ? parsed.password : '',
    remoteDir:
      typeof parsed.remoteDir === 'string' && parsed.remoteDir.trim()
        ? parsed.remoteDir.trim()
        : DEFAULT_WEBDAV_CONFIG.remoteDir,
    autoSyncMinutes:
      typeof parsed.autoSyncMinutes === 'number' && Number.isFinite(parsed.autoSyncMinutes)
        ? Math.max(1, Math.min(120, Math.round(parsed.autoSyncMinutes)))
        : DEFAULT_WEBDAV_CONFIG.autoSyncMinutes,
    syncOnStartup:
      typeof parsed.syncOnStartup === 'boolean'
        ? parsed.syncOnStartup
        : DEFAULT_WEBDAV_CONFIG.syncOnStartup,
    syncOnEdit:
      typeof parsed.syncOnEdit === 'boolean' ? parsed.syncOnEdit : DEFAULT_WEBDAV_CONFIG.syncOnEdit,
    editDebounceSeconds:
      typeof parsed.editDebounceSeconds === 'number' && Number.isFinite(parsed.editDebounceSeconds)
        ? Math.max(5, Math.min(300, Math.round(parsed.editDebounceSeconds)))
        : DEFAULT_WEBDAV_CONFIG.editDebounceSeconds,
    syncOnFocus:
      typeof parsed.syncOnFocus === 'boolean'
        ? parsed.syncOnFocus
        : DEFAULT_WEBDAV_CONFIG.syncOnFocus,
    autoMerge:
      typeof parsed.autoMerge === 'boolean' ? parsed.autoMerge : DEFAULT_WEBDAV_CONFIG.autoMerge,
    provider,
    s3Endpoint: typeof parsed.s3Endpoint === 'string' ? parsed.s3Endpoint.trim() : '',
    s3Region:
      typeof parsed.s3Region === 'string' && parsed.s3Region.trim()
        ? parsed.s3Region.trim()
        : DEFAULT_WEBDAV_CONFIG.s3Region,
    s3Bucket: typeof parsed.s3Bucket === 'string' ? parsed.s3Bucket.trim() : '',
    s3AccessKeyId: typeof parsed.s3AccessKeyId === 'string' ? parsed.s3AccessKeyId.trim() : '',
    s3SecretAccessKey:
      typeof parsed.s3SecretAccessKey === 'string' ? parsed.s3SecretAccessKey.trim() : '',
    s3Prefix:
      typeof parsed.s3Prefix === 'string'
        ? parsed.s3Prefix.trim()
        : DEFAULT_WEBDAV_CONFIG.s3Prefix,
    s3ForcePathStyle:
      typeof parsed.s3ForcePathStyle === 'boolean'
        ? parsed.s3ForcePathStyle
        : DEFAULT_WEBDAV_CONFIG.s3ForcePathStyle,
  };
}

export function extractS3Config(cfg: WebDavConfig): S3ClientConfig {
  return {
    endpoint: cfg.s3Endpoint.trim(),
    region: cfg.s3Region.trim(),
    bucket: cfg.s3Bucket.trim(),
    accessKeyId: cfg.s3AccessKeyId.trim(),
    secretAccessKey: cfg.s3SecretAccessKey.trim(),
    prefix: cfg.s3Prefix.trim(),
    forcePathStyle: cfg.s3ForcePathStyle,
  };
}

export function isRemoteSyncConfigured(cfg: Partial<WebDavConfig> | null | undefined): boolean {
  if (!cfg) return false;
  if (cfg.provider === 's3') {
    return Boolean(
      cfg.s3Endpoint?.trim() &&
        cfg.s3Bucket?.trim() &&
        cfg.s3AccessKeyId?.trim() &&
        cfg.s3SecretAccessKey?.trim(),
    );
  }
  return Boolean(cfg.url?.trim());
}

export function remoteSyncProviderLabel(cfg: Partial<WebDavConfig> | null | undefined): string {
  return cfg?.provider === 's3' ? 'S3 对象存储' : 'WebDAV';
}

export function loadWebDavConfig(): WebDavConfig {
  try {
    const raw = globalThis.localStorage?.getItem(WEBDAV_CONFIG_KEY);
    if (!raw) return { ...DEFAULT_WEBDAV_CONFIG };
    const parsed = JSON.parse(raw) as Partial<WebDavConfig>;
    return normalizeWebDavConfig(parsed);
  } catch {
    return { ...DEFAULT_WEBDAV_CONFIG };
  }
}

export function saveWebDavConfig(config: Partial<WebDavConfig>): WebDavConfig {
  const normalized = normalizeWebDavConfig(config);
  try {
    globalThis.localStorage?.setItem(WEBDAV_CONFIG_KEY, JSON.stringify(normalized));
  } catch {
    // 隐私模式忽略 localStorage 写失败
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('lumir:webdav-config-changed'));
  }
  return normalized;
}

export function loadLocalSyncState(): LocalSyncState {
  try {
    const raw = globalThis.localStorage?.getItem(WEBDAV_STATE_KEY);
    if (!raw) return { lastSyncedAt: 0, lastSyncedDbSha256: null, lastSyncedLocalSha256: null };
    const parsed = JSON.parse(raw) as Partial<LocalSyncState>;
    return {
      annotationHashes: validHashMap(parsed.annotationHashes) ? parsed.annotationHashes : {},
      lastSyncedAt: typeof parsed.lastSyncedAt === 'number' ? parsed.lastSyncedAt : 0,
      lastSyncedDbSha256: typeof parsed.lastSyncedDbSha256 === 'string' ? parsed.lastSyncedDbSha256 : null,
      lastSyncedLocalSha256:
        typeof parsed.lastSyncedLocalSha256 === 'string' ? parsed.lastSyncedLocalSha256 : null,
    };
  } catch {
    return { lastSyncedAt: 0, lastSyncedDbSha256: null, lastSyncedLocalSha256: null };
  }
}

export function saveLocalSyncState(state: LocalSyncState): void {
  try {
    globalThis.localStorage?.setItem(WEBDAV_STATE_KEY, JSON.stringify(state));
  } catch {
    // 忽略隐私模式写失败
  }
}

/** 读取本机持久化三方合并基准快照（存于 IndexedDB `syncBackups` 仓库）。 */
export async function readSyncBase(): Promise<string | null> {
  return readSyncBaseSnapshot();
}

/** 写入本机持久化三方合并基准快照（存于 IndexedDB `syncBackups` 仓库）。 */
export async function writeSyncBase(dbJson: string, timestampMs = Date.now()): Promise<void> {
  await writeSyncBaseSnapshot(dbJson, timestampMs);
}

/** 清空本机三方合并基准快照。 */
export async function clearSyncBase(): Promise<void> {
  await clearSyncBaseSnapshot();
}

/** 拉取远端 db 并合并本机偏好后刷新本地基准哈希与三方合并基准快照，确保下次同步不会误触发重复推送。 */
export async function recordSyncedStateAfterPull(
  hydratedDb: CrystalDb,
  remoteDbSha: string | null,
  syncedAt: number,
): Promise<void> {
  const safeJson = serializeSyncSafeDb(hydratedDb);
  const localSha = await sha256Hex(utf8Encode(safeJson));
  saveLocalSyncState({
    annotationHashes: loadLocalSyncState().annotationHashes,
    lastSyncedAt: syncedAt,
    lastSyncedDbSha256: remoteDbSha,
    lastSyncedLocalSha256: localSha,
  });
  await writeSyncBaseSnapshot(safeJson, syncedAt);
}

// ---------------------------------------------------------------------------
// 本机同步快照仓（IndexedDB `syncBackups` 仓库，Node/隐私模式自动回落内存）
// ---------------------------------------------------------------------------

const memoryBackups = new Map<string, SyncBackupRecord>();

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB 快照请求失败'));
  });
}

function idbTxDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB 快照事务失败'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB 快照事务中止'));
  });
}

export async function saveSyncBackup(
  kind: 'conflict' | 'pre-pull' | 'other',
  content: string,
  timestampMs = Date.now(),
): Promise<string> {
  const prefix = kind === 'conflict' ? 'db.conflict' : kind === 'pre-pull' ? 'db.pre-pull' : 'db.backup';
  const fileName = `${prefix}.${timestampMs}.json`;
  const record: SyncBackupRecord = {
    fileName,
    kind,
    modifiedAt: timestampMs,
    sizeBytes: utf8Encode(content).byteLength,
    content,
  };

  if (typeof globalThis.indexedDB === 'undefined') {
    memoryBackups.set(fileName, record);
    return fileName;
  }

  try {
    const db = await openCrystalDatabase();
    if (!db.objectStoreNames.contains('syncBackups')) {
      memoryBackups.set(fileName, record);
      return fileName;
    }
    const tx = db.transaction('syncBackups', 'readwrite');
    const store = tx.objectStore('syncBackups');
    store.put(record);
    const all = ((await idbReq(store.getAll())) as SyncBackupRecord[]).filter(
      (item) => item.fileName !== SYNC_BASE_FILE_NAME,
    );
    if (all.length > MAX_LOCAL_SYNC_BACKUPS) {
      all.sort((a, b) => a.modifiedAt - b.modifiedAt);
      for (const old of all.slice(0, all.length - MAX_LOCAL_SYNC_BACKUPS)) {
        store.delete(old.fileName);
      }
    }
    await idbTxDone(tx);
  } catch {
    memoryBackups.set(fileName, record);
  }
  return fileName;
}

export async function listSyncBackups(): Promise<SyncBackupInfo[]> {
  if (typeof globalThis.indexedDB === 'undefined') {
    return Array.from(memoryBackups.values())
      .filter((item) => item.fileName !== SYNC_BASE_FILE_NAME)
      .map(({ content: _c, ...meta }) => meta)
      .sort((a, b) => b.modifiedAt - a.modifiedAt);
  }
  try {
    const db = await openCrystalDatabase();
    if (!db.objectStoreNames.contains('syncBackups')) return [];
    const tx = db.transaction('syncBackups', 'readonly');
    const all = (await idbReq(tx.objectStore('syncBackups').getAll())) as SyncBackupRecord[];
    await idbTxDone(tx);
    return all
      .filter((item) => item.fileName !== SYNC_BASE_FILE_NAME)
      .map(({ content: _c, ...meta }) => meta)
      .sort((a, b) => b.modifiedAt - a.modifiedAt || (a.fileName < b.fileName ? 1 : -1));
  } catch {
    return Array.from(memoryBackups.values())
      .filter((item) => item.fileName !== SYNC_BASE_FILE_NAME)
      .map(({ content: _c, ...meta }) => meta)
      .sort((a, b) => b.modifiedAt - a.modifiedAt);
  }
}

export async function readSyncBackup(fileName: string): Promise<string> {
  if (typeof globalThis.indexedDB !== 'undefined') {
    try {
      const db = await openCrystalDatabase();
      if (db.objectStoreNames.contains('syncBackups')) {
        const tx = db.transaction('syncBackups', 'readonly');
        const rec = (await idbReq(tx.objectStore('syncBackups').get(fileName))) as
          | SyncBackupRecord
          | undefined;
        await idbTxDone(tx);
        if (rec) return rec.content;
      }
    } catch {
      // Fall through to memory cache
    }
  }
  const found = memoryBackups.get(fileName);
  if (!found) throw new Error(`快照不存在：${fileName}`);
  return found.content;
}

// ---------------------------------------------------------------------------
// URL 校验 / 拼接 / 同步计划 / 受控并发执行（与桌面端 webdav.rs 逐条一致）
// ---------------------------------------------------------------------------

export function validateWebDavUrl(raw: string): void {
  try {
    validateRemoteUrl(raw);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(msg.replace(/^请先填写服务器地址$/, '请先填写 WebDAV 服务器地址').replace(/^服务器地址/, 'WebDAV 地址'));
  }
}

export function encodeUrlSegment(seg: string): string {
  const bytes = utf8Encode(seg);
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i]!;
    const ch = String.fromCharCode(b);
    if (/[a-zA-Z0-9\-_.~]/.test(ch)) {
      out += ch;
    } else {
      out += `%${b.toString(16).toUpperCase().padStart(2, '0')}`;
    }
  }
  return out;
}

export function joinWebDavUrl(base: string, segments: readonly string[]): string {
  let url = base.trim().replace(/\/+$/, '');
  for (const seg of segments) {
    const pieces = seg.trim().replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
    for (const piece of pieces) {
      url += `/${encodeUrlSegment(piece)}`;
    }
  }
  return url;
}

function validHashMap(value: unknown): value is Record<string, string> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.values(value).every(hash => typeof hash === 'string' && /^[a-f0-9]{64}$/i.test(hash));
}

function parseSyncManifest(bytes: Uint8Array): SyncManifest {
  const invalid = new Error('远端同步清单损坏，已停止写入。请先恢复 sync-manifest.json');
  let parsed: SyncManifest;
  try {
    parsed = JSON.parse(utf8Decode(bytes));
  } catch {
    throw invalid;
  }
  if (!parsed || !Number.isSafeInteger(parsed.updatedAt) ||
      typeof parsed.dbSha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(parsed.dbSha256) ||
      (parsed.dbCompressed !== undefined && typeof parsed.dbCompressed !== 'boolean') ||
      !validHashMap(parsed.assets) || !validHashMap(parsed.annotations)) {
    throw invalid;
  }
  return parsed;
}

export interface FileSyncPlan {
  toUpload: string[];
  toDownload: string[];
}

export function planFileSync(
  local: Record<string, string>,
  remote: Record<string, string>,
  preferRemote: boolean,
): FileSyncPlan {
  const toUpload: string[] = [];
  const toDownload: string[] = [];

  for (const name of Object.keys(local).sort()) {
    if (!isSafeFlatFilename(name)) continue;
    const localHash = local[name];
    const remoteHash = remote[name];
    if (remoteHash === undefined) {
      toUpload.push(name);
    } else if (remoteHash !== localHash) {
      if (preferRemote) toDownload.push(name);
      else toUpload.push(name);
    }
  }

  for (const name of Object.keys(remote).sort()) {
    if (!isSafeFlatFilename(name)) continue;
    if (!(name in local)) {
      toDownload.push(name);
    }
  }

  return { toUpload, toDownload };
}

function planAnnotations(
  local: Record<string, string>,
  remote: Record<string, string>,
  base: Record<string, string>,
  resolution?: WebDavConflictResolution,
): FileSyncPlan | string {
  const plan: FileSyncPlan = { toUpload: [], toDownload: [] };
  for (const name of new Set([...Object.keys(local), ...Object.keys(remote)])) {
    if (!isSafeFlatFilename(name) || !parseAnnotationFileName(name)) continue;
    const l = local[name];
    const r = remote[name];
    if (l === r) continue;
    if (!l) plan.toDownload.push(name);
    else if (!r) plan.toUpload.push(name);
    else if (l === base[name]) plan.toDownload.push(name);
    else if (r === base[name]) plan.toUpload.push(name);
    else if (resolution === 'ink_remote' || resolution === 'force_pull') plan.toDownload.push(name);
    else if (resolution === 'ink_local' || resolution === 'force_push') plan.toUpload.push(name);
    else return `墨迹 ${name} 存在不同版本，已停止覆盖。请备份两端并选择保留版本`;
  }
  return plan;
}

export function basicAuthHeader(username: string, password: string): string {
  return `Basic ${bytesToBase64(utf8Encode(`${username}:${password}`))}`;
}

async function runWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  const limit = Math.max(1, Math.min(concurrency, items.length));
  let cursor = 0;
  let firstError: unknown = null;

  const runner = async () => {
    while (true) {
      if (firstError !== null) return;
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) return;
      try {
        await worker(items[idx]!);
      } catch (err) {
        if (firstError === null) firstError = err;
        return;
      }
    }
  };

  await Promise.all(Array.from({ length: limit }, () => runner()));
  if (firstError !== null) {
    throw firstError;
  }
}

// ---------------------------------------------------------------------------
// WebDAV 原语操作（含 3 次指数退避重试）
// ---------------------------------------------------------------------------

async function ensureRemoteCollection(
  transport: WebDavTransport,
  cfg: WebDavConfig,
  segments: readonly string[],
  retryOptions?: RetryOptions,
): Promise<void> {
  const auth = basicAuthHeader(cfg.username, cfg.password);
  const current: string[] = [];
  for (const seg of segments) {
    const cleaned = seg.trim().replace(/^\/+|\/+$/g, '');
    if (!cleaned) continue;
    current.push(cleaned);
    const url = joinWebDavUrl(cfg.url, current);
    await withRetry<void>(async () => {
      const resp = await transport.request({
        url,
        method: 'MKCOL',
        headers: { Authorization: auth },
        responseType: 'text',
      });
      // 201 Created, 405 Method Not Allowed (already exists), 301/302/409 (exists on some servers)
      if (
        isSuccessStatus(resp.status) ||
        resp.status === 405 ||
        resp.status === 301 ||
        resp.status === 302 ||
        resp.status === 409
      ) {
        return { done: true, value: undefined };
      }
      const errMsg = `远端目录创建失败 (${url})：HTTP ${resp.status}`;
      if (!isRetryableStatus(resp.status)) {
        throw new Error(errMsg);
      }
      return {
        done: false,
        retryAfter: getResponseHeader(resp.headers, 'retry-after'),
        errorMessage: errMsg,
      };
    }, retryOptions);
  }
}

async function webdavGetBytes(
  transport: WebDavTransport,
  cfg: WebDavConfig,
  url: string,
  retryOptions?: RetryOptions,
): Promise<Uint8Array | null> {
  return withRetry<Uint8Array | null>(async () => {
    const resp = await transport.request({
      url,
      method: 'GET',
      headers: { Authorization: basicAuthHeader(cfg.username, cfg.password) },
      responseType: 'bytes',
    });
    if (resp.status === 404) return { done: true, value: null };
    if (isSuccessStatus(resp.status)) return { done: true, value: resp.bytes };
    const errMsg = `拉取远端文件失败 (${url})：HTTP ${resp.status}`;
    if (!isRetryableStatus(resp.status)) {
      throw new Error(errMsg);
    }
    return {
      done: false,
      retryAfter: getResponseHeader(resp.headers, 'retry-after'),
      errorMessage: errMsg,
    };
  }, retryOptions);
}

async function webdavPutBytes(
  transport: WebDavTransport,
  cfg: WebDavConfig,
  url: string,
  bytes: Uint8Array,
  contentType: string,
  retryOptions?: RetryOptions,
): Promise<void> {
  await withRetry<void>(async () => {
    const resp = await transport.request({
      url,
      method: 'PUT',
      headers: {
        Authorization: basicAuthHeader(cfg.username, cfg.password),
        'Content-Type': contentType,
      },
      body: bytes,
      responseType: 'text',
    });
    if (isSuccessStatus(resp.status)) return { done: true, value: undefined };
    const errMsg = `上传文件失败 (${url})：HTTP ${resp.status}`;
    if (!isRetryableStatus(resp.status)) {
      throw new Error(errMsg);
    }
    return {
      done: false,
      retryAfter: getResponseHeader(resp.headers, 'retry-after'),
      errorMessage: errMsg,
    };
  }, retryOptions);
}

// ---------------------------------------------------------------------------
// 统一远端后端抽象（WebDAV / S3 共用同一套增量与三方合并流程）
// ---------------------------------------------------------------------------

interface RemoteSyncBackend {
  readonly provider: SyncProvider;
  readonly label: string;
  prepare(): Promise<void>;
  testConnection(): Promise<string>;
  getBytes(relSegments: readonly string[]): Promise<Uint8Array | null>;
  putBytes(relSegments: readonly string[], bytes: Uint8Array, contentType: string): Promise<void>;
}

function createRemoteSyncBackend(
  cfg: WebDavConfig,
  transport: WebDavTransport,
  retryOptions?: RetryOptions,
): RemoteSyncBackend {
  if (cfg.provider === 's3') {
    const s3Cfg = extractS3Config(cfg);
    validateS3Config(s3Cfg);
    return {
      provider: 's3',
      label: 'S3 对象存储',
      async prepare() {
        // 对象存储扁平命名空间无需 MKCOL
      },
      testConnection: () => s3TestConnection(s3Cfg, transport),
      getBytes: (relSegments) => s3GetBytes(s3Cfg, relSegments, transport, retryOptions),
      putBytes: (relSegments, bytes, contentType) =>
        s3PutBytes(s3Cfg, relSegments, bytes, contentType, transport, retryOptions),
    };
  }

  validateWebDavUrl(cfg.url);
  const remoteSegs = parseRemoteDirSegments(cfg.remoteDir);
  const remoteDir = remoteSegs.join('/');

  return {
    provider: 'webdav',
    label: 'WebDAV',
    async prepare() {
      await ensureRemoteCollection(transport, cfg, [...remoteSegs, '.lumir', 'assets'], retryOptions);
      await ensureRemoteCollection(transport, cfg, [...remoteSegs, '.lumir', 'annotations'], retryOptions);
    },
    async testConnection() {
      const baseUrl = joinWebDavUrl(cfg.url, []);
      const resp = await transport.request({
        url: baseUrl,
        method: 'PROPFIND',
        headers: {
          Authorization: basicAuthHeader(cfg.username, cfg.password),
          Depth: '0',
        },
        responseType: 'text',
      });
      if (resp.status === 401 || resp.status === 403) {
        throw new Error('认证失败：请检查用户名或应用专用密码（坚果云需使用应用密码）');
      }
      if (!(isSuccessStatus(resp.status) || resp.status === 207)) {
        throw new Error(`服务器返回异常状态：HTTP ${resp.status}`);
      }
      await this.prepare();
      return `连接成功，已就绪远端目录 /${remoteSegs.join('/')}`;
    },
    getBytes: (relSegments) =>
      webdavGetBytes(transport, cfg, joinWebDavUrl(cfg.url, [remoteDir, ...relSegments]), retryOptions),
    putBytes: (relSegments, bytes, contentType) =>
      webdavPutBytes(
        transport,
        cfg,
        joinWebDavUrl(cfg.url, [remoteDir, ...relSegments]),
        bytes,
        contentType,
        retryOptions,
      ),
  };
}

async function fetchRemoteDb(
  backend: RemoteSyncBackend,
  manifest: SyncManifest | null,
): Promise<Uint8Array | null> {
  const preferGz = Boolean(manifest?.dbCompressed);
  if (preferGz) {
    const gzBytes = await backend.getBytes(['.lumir', 'db.json.gz']);
    if (gzBytes) {
      return isGzipBytes(gzBytes) ? gzipDecompress(gzBytes) : gzBytes;
    }
  }
  const plainBytes = await backend.getBytes(['.lumir', 'db.json']);
  if (plainBytes && isGzipBytes(plainBytes)) {
    return gzipDecompress(plainBytes);
  }
  return plainBytes;
}

async function pushRemoteDb(
  backend: RemoteSyncBackend,
  bytes: Uint8Array,
): Promise<boolean> {
  if (bytes.byteLength >= GZIP_DB_THRESHOLD_BYTES && canUseGzipCompression()) {
    const compressed = await gzipCompress(bytes);
    await backend.putBytes(['.lumir', 'db.json.gz'], compressed, 'application/gzip');
    return true;
  }
  await backend.putBytes(['.lumir', 'db.json'], bytes, 'application/json');
  return false;
}

export async function testWebDavConnection(
  config: Partial<WebDavConfig>,
  transport: WebDavTransport = defaultWebDavTransport,
): Promise<string> {
  const cfg = normalizeWebDavConfig(config);
  const backend = createRemoteSyncBackend(cfg, transport);
  return backend.testConnection();
}

export const testRemoteSyncConnection = testWebDavConnection;

// ---------------------------------------------------------------------------
// 完整增量同步主流程（WebDAV + S3 + Gzip + 三方自动合并 + 并发旁路）
// ---------------------------------------------------------------------------

let syncInProgress = false;

export function isMobileSyncInProgress(): boolean {
  return syncInProgress;
}

export interface RunMobileWebDavSyncOptions {
  config: Partial<WebDavConfig>;
  currentDb: CrystalDb;
  assetStore: CrystalAssetStore;
  resolution?: WebDavConflictResolution;
  transport?: WebDavTransport;
  localSyncState?: LocalSyncState;
  onSaveLocalSyncState?: (state: LocalSyncState) => void;
  onSaveBackup?: (kind: 'conflict' | 'pre-pull' | 'other', content: string, ts: number) => Promise<string>;
  /** 可选自定义三方合并基准读取器（默认读 IndexedDB `syncBackups` 仓库） */
  readSyncBase?: () => Promise<string | null>;
  /** 可选自定义三方合并基准写入器（默认写 IndexedDB `syncBackups` 仓库） */
  writeSyncBase?: (content: string, ts: number) => Promise<void>;
  /** 可选重试退避覆盖（主要用于单元测试加速） */
  retryDelayMs?: (attempt: number, retryAfterHeader?: string | null) => number;
  /** 可选旁路并发上限（默认 4） */
  sidecarConcurrency?: number;
}

export async function runMobileWebDavSync(
  options: RunMobileWebDavSyncOptions,
): Promise<MobileWebDavSyncResult> {
  if (syncInProgress) {
    throw new Error('当前已有远程同步任务正在进行，请稍候');
  }
  syncInProgress = true;

  try {
    const cfg = normalizeWebDavConfig(options.config);
    const providerLabel = remoteSyncProviderLabel(cfg);
    if (!cfg.enabled || !isRemoteSyncConfigured(cfg)) {
      throw new Error(`${providerLabel} 同步尚未启用或配置不完整`);
    }

    const transport = options.transport ?? defaultWebDavTransport;
    const retryOptions: RetryOptions | undefined = options.retryDelayMs
      ? { retryDelayMs: options.retryDelayMs }
      : undefined;
    const backend = createRemoteSyncBackend(cfg, transport, retryOptions);
    const localState = options.localSyncState ?? loadLocalSyncState();
    const persistSyncState = options.onSaveLocalSyncState ?? saveLocalSyncState;
    const persistBackup = options.onSaveBackup ?? saveSyncBackup;
    const loadSyncBaseFn = options.readSyncBase ?? readSyncBase;
    const saveSyncBaseFn = options.writeSyncBase ?? writeSyncBase;
    const sidecarConcurrency = Math.max(1, options.sidecarConcurrency ?? SIDECAR_CONCURRENCY);

    await backend.prepare();

    // 1. 拉取远端 sync-manifest.json
    let remoteManifest: SyncManifest | null = null;
    const rawManifestBytes = await backend.getBytes(['.lumir', 'sync-manifest.json']);
    if (rawManifestBytes) {
      remoteManifest = parseSyncManifest(rawManifestBytes);
    } else if (
      (await backend.getBytes(['.lumir', 'db.json'])) ||
      (await backend.getBytes(['.lumir', 'db.json.gz']))
    ) {
      throw new Error('远端已有知识库但缺少同步清单，已停止写入。请先恢复 sync-manifest.json');
    }

    // 2. 扫描本地主库与旁路资产/墨迹哈希
    const localDbText = serializeSyncSafeDb(options.currentDb);
    const localDbBytes = utf8Encode(localDbText);
    const localDbSha = await sha256Hex(localDbBytes);

    const localAssetHashes: Record<string, string> = {};
    const localAssetBytes = new Map<string, Uint8Array>();
    const localAssetsByStem = new Map<string, AssetRecord>();

    const assetIds = await options.assetStore.listAssetIds();
    for (const id of assetIds) {
      const asset = await options.assetStore.getAsset(id);
      if (!asset) continue;
      let safeId: string;
      try {
        safeId = sanitizeSidecarId(asset.id);
      } catch {
        continue;
      }
      const binBytes = new Uint8Array(asset.data);
      const binSha = await sha256Hex(binBytes);
      const metaBytes = utf8Encode(buildAssetMetaJson(asset, binSha));
      const metaSha = await sha256Hex(metaBytes);

      const binName = `${safeId}.bin`;
      const metaName = `${safeId}.meta.json`;
      localAssetHashes[binName] = binSha;
      localAssetHashes[metaName] = metaSha;
      localAssetBytes.set(binName, binBytes);
      localAssetBytes.set(metaName, metaBytes);
      localAssetsByStem.set(safeId, asset);
    }

    const localAnnotHashes: Record<string, string> = {};
    const localAnnotBytes = new Map<string, Uint8Array>();
    const allAnnotations = options.assetStore.listAllAnnotations
      ? await options.assetStore.listAllAnnotations(true)
      : await collectAllAnnotations(options.currentDb, options.assetStore);
    for (const entry of allAnnotations) {
      let safeVid: string;
      try {
        safeVid = sanitizeSidecarId(entry.viewId);
      } catch {
        continue;
      }
      const name = `${safeVid}__${entry.page}.json`;
      const bytes = utf8Encode(JSON.stringify(entry.strokes));
      const sha = await sha256Hex(bytes);
      localAnnotHashes[name] = sha;
      localAnnotBytes.set(name, bytes);
    }

    // 3. 三向哈希判定主库同步方向（并在基准可用时用 hasSyncRelevantChanges 过滤纯本地 UI 变化）
    const remoteDbSha = remoteManifest?.dbSha256 ?? null;
    let remoteCompressedFlag = Boolean(remoteManifest?.dbCompressed);
    const baselineLocalSha = localState.lastSyncedLocalSha256 ?? localState.lastSyncedDbSha256;
    let localChanged = localDbSha !== baselineLocalSha;
    const remoteChanged = remoteDbSha !== null && remoteDbSha !== localState.lastSyncedDbSha256;
    const forceMode = options.resolution === 'force_pull' || options.resolution === 'force_push'
      ? options.resolution : undefined;

    let cachedBaseRaw: string | null | undefined = undefined;
    const getBaseDbIfAvailable = async (): Promise<{ raw: string | null; db: CrystalDb | null }> => {
      if (cachedBaseRaw === undefined) {
        try {
          cachedBaseRaw = await loadSyncBaseFn();
        } catch {
          cachedBaseRaw = null;
        }
      }
      if (!cachedBaseRaw) return { raw: null, db: null };
      try {
        return { raw: cachedBaseRaw, db: normalizeDb(JSON.parse(cachedBaseRaw)) };
      } catch {
        return { raw: cachedBaseRaw, db: null };
      }
    };

    // 若本地哈希变了，但三方基准恰好对应上次同步点且无同步实质性变化（如仅缩放视口或切换 Tab），视作未改动
    if (localChanged && baselineLocalSha !== null && !forceMode) {
      const { raw: baseRaw, db: baseDb } = await getBaseDbIfAvailable();
      if (baseRaw && baseDb) {
        const baseSha = await sha256Hex(utf8Encode(baseRaw));
        if (
          (baseSha === baselineLocalSha || baseSha === localState.lastSyncedDbSha256) &&
          !hasSyncRelevantChanges(baseDb, options.currentDb)
        ) {
          localChanged = false;
        }
      }
    }

    let uploadedFiles = 0;
    let downloadedFiles = 0;
    let pulledDb = false;
    let pulledRawDb: unknown = undefined;
    let mergedDb: CrystalDb | undefined = undefined;
    let mergeStats: SyncMergeStats | undefined = undefined;
    let hasConflictCopies: boolean | undefined = undefined;
    let pendingPushDb: Uint8Array | null = null;
    let status: MobileWebDavSyncResult['status'] = 'up_to_date';
    let message = '本地与云端已保持一致';
    let conflictBackupName: string | null = null;
    let finalRemoteDbSha: string | null = remoteDbSha ?? localDbSha;
    let finalSyncBaseText: string | null = localDbText;
    let sidecarPreferRemote = false;

    const hashesEqual =
      (localDbSha === remoteDbSha || (!localChanged && !remoteChanged && remoteDbSha !== null)) &&
      !forceMode;
    const shouldPull =
      forceMode === 'force_pull' ||
      (forceMode !== 'force_push' && !hashesEqual && remoteDbSha !== null && !localChanged);
    const shouldPush = forceMode === 'force_push' || (!hashesEqual && !remoteChanged);

    if (hashesEqual) {
      finalRemoteDbSha = remoteDbSha;
    } else if (shouldPull) {
      const remoteBytes = await fetchRemoteDb(backend, remoteManifest);
      if (remoteBytes) {
        const actualSha = await sha256Hex(remoteBytes);
        if (remoteDbSha && actualSha !== remoteDbSha) {
          throw new Error('云端 db.json 完整性校验失败（SHA-256 不一致），已中止拉取以保护本地数据');
        }
        const remoteText = utf8Decode(remoteBytes);
        let parsedRemote: unknown;
        try {
          parsedRemote = JSON.parse(remoteText) as unknown;
        } catch {
          throw new Error('云端 db.json 格式损坏，已中止拉取以保护本地数据');
        }
        validateSnapshot(parsedRemote);
        const normalizedCandidate = normalizeDb(parsedRemote);
        const invErrors = checkInvariants(normalizedCandidate);
        if (invErrors.length > 0) {
          throw new Error(`云端 db.json 数据校验未通过（${invErrors[0]}），已中止拉取`);
        }

        await persistBackup('pre-pull', localDbText, Date.now());
        pulledDb = true;
        pulledRawDb = parsedRemote;
        sidecarPreferRemote = true;
        downloadedFiles += 1;
        finalRemoteDbSha = actualSha;
        finalSyncBaseText = remoteText;
        status = 'pulled';
        message =
          forceMode === 'force_pull'
            ? '已采用云端版本覆盖本机（原本机快照已保存在本机备份列表）'
            : `已从 ${providerLabel} 拉取最新知识库`;
      } else {
        throw new Error('云端尚未找到 db.json，无法采用云端版本覆盖本机');
      }
    } else if (shouldPush) {
      pendingPushDb = localDbBytes;
      finalRemoteDbSha = localDbSha;
      finalSyncBaseText = localDbText;
      status = 'pushed';
      message =
        forceMode === 'force_push'
          ? '已强制以本机版本覆盖云端'
          : `已将本地更改推送到 ${providerLabel}`;
    } else {
      // 双方同时修改 → 拉取远端快照校验并另存为冲突副本；若开启 autoMerge 则执行实体级三方自动合并
      const ts = Date.now();
      const remoteBytes = await fetchRemoteDb(backend, remoteManifest);
      let parsedRemote: unknown = undefined;
      if (remoteBytes) {
        const actualSha = await sha256Hex(remoteBytes);
        if (remoteDbSha && actualSha !== remoteDbSha) {
          throw new Error('云端冲突副本完整性校验失败（SHA-256 不一致），已中止同步');
        }
        const remoteText = utf8Decode(remoteBytes);
        try {
          parsedRemote = JSON.parse(remoteText) as unknown;
        } catch {
          throw new Error('云端冲突副本 JSON 格式损坏，已中止同步');
        }
        conflictBackupName = await persistBackup('conflict', remoteText, ts);
      }

      let mergedOk = false;
      if (cfg.autoMerge && parsedRemote !== undefined) {
        try {
          const { db: baseDb } = await getBaseDbIfAvailable();
          validateSnapshot(parsedRemote);
          const remoteDb = normalizeDb(parsedRemote);
          const mergeRes = mergeCrystalDb(baseDb, options.currentDb, remoteDb);
          const violations = checkInvariants(mergeRes.merged);
          if (violations.length > 0) {
            throw new Error(`合并结果校验未通过：${violations[0]}`);
          }

          await persistBackup('pre-pull', localDbText, ts);
          const mergedText = serializeSyncSafeDb(mergeRes.merged);
          const mergedBytes = utf8Encode(mergedText);
          const mergedSha = await sha256Hex(mergedBytes);

          pulledDb = true;
          pulledRawDb = mergeRes.merged;
          mergedDb = mergeRes.merged;
          mergeStats = mergeRes.stats;
          hasConflictCopies = mergeRes.hasConflictCopies;
          downloadedFiles += 1;
          sidecarPreferRemote = false;

          if (mergedSha !== remoteDbSha) {
            pendingPushDb = mergedBytes;
          }
          finalRemoteDbSha = mergedSha;
          finalSyncBaseText = mergedText;
          status = 'merged';
          message = mergeRes.hasConflictCopies
            ? `已自动合并多端修改（为 ${mergeRes.stats.conflictCopiesCreated} 张冲突卡片保留了副本）`
            : `已自动合并多端修改并同步至 ${providerLabel}`;
          mergedOk = true;
        } catch (mergeErr) {
          const detail = mergeErr instanceof Error ? mergeErr.message : String(mergeErr);
          return {
            status: 'conflict',
            message: `自动合并未完成（${detail}），已保留本机版本并将远端快照备份至本机快照列表，请手动选择「保留本机强推」或「采用云端版本」。`,
            pulledDb: false,
            remoteDbSha,
            provider: cfg.provider,
            uploadedFiles: 0,
            downloadedFiles: 0,
            conflictBackupName,
            syncedAt: ts,
          };
        }
      }

      if (!mergedOk) {
        return {
          status: 'conflict',
          message:
            '检测到多端同时修改冲突：已保留本机版本，远端快照已备份至本机快照列表；请选择「保留本机强推」或「采用云端版本」。',
          pulledDb: false,
          remoteDbSha,
          provider: cfg.provider,
          uploadedFiles: 0,
          downloadedFiles: 0,
          conflictBackupName,
          syncedAt: ts,
        };
      }
    }

    // 4. 受控并发（并发上限 4）增量同步旁路资产（assets/*.bin + *.meta.json）与手写墨迹（annotations/*__*.json）
    const remoteAssets: Record<string, string> = {};
    for (const [k, v] of Object.entries(remoteManifest?.assets ?? {})) {
      if (isSafeFlatFilename(k) && typeof v === 'string') remoteAssets[k] = v;
    }
    const remoteAnnots: Record<string, string> = {};
    for (const [k, v] of Object.entries(remoteManifest?.annotations ?? {})) {
      if (isSafeFlatFilename(k) && typeof v === 'string') remoteAnnots[k] = v;
    }

    const annotPlan = planAnnotations(localAnnotHashes, remoteAnnots, localState.annotationHashes ?? {}, options.resolution);
    if (typeof annotPlan === 'string') {
      return {
        status: 'ink_conflict', message: annotPlan, pulledDb: false, remoteDbSha, provider: cfg.provider,
        uploadedFiles: 0, downloadedFiles: 0, syncedAt: localState.lastSyncedAt,
      };
    }
    const assetPlan = planFileSync(localAssetHashes, remoteAssets, sidecarPreferRemote);
    const mergedAssets: Record<string, string> = { ...remoteAssets };

    await runWithConcurrency(assetPlan.toUpload, sidecarConcurrency, async (name) => {
      const bytes = localAssetBytes.get(name);
      const hash = localAssetHashes[name];
      if (!bytes || !hash) return;
      const contentType = name.endsWith('.json') ? 'application/json' : 'application/octet-stream';
      await backend.putBytes(['.lumir', 'assets', name], bytes, contentType);
      mergedAssets[name] = hash;
      uploadedFiles += 1;
    });

    const downloadedBins = new Map<string, Uint8Array>();
    const downloadedMetas = new Map<string, Partial<LumirAssetMetaJson>>();
    const touchedStems = new Set<string>();

    await runWithConcurrency(assetPlan.toDownload, sidecarConcurrency, async (name) => {
      const expectedHash = remoteAssets[name];
      if (!expectedHash) return;
      const bytes = await backend.getBytes(['.lumir', 'assets', name]);
      if (!bytes) return;
      const actualHash = await sha256Hex(bytes);
      if (actualHash !== expectedHash) {
        throw new Error(`远端附件 ${name} 完整性校验失败，已中止同步`);
      }
      if (name.endsWith('.bin')) {
        const stem = name.slice(0, -'.bin'.length);
        downloadedBins.set(stem, bytes);
        touchedStems.add(stem);
      } else if (name.endsWith('.meta.json')) {
        const stem = name.slice(0, -'.meta.json'.length);
        try {
          downloadedMetas.set(stem, JSON.parse(utf8Decode(bytes)) as Partial<LumirAssetMetaJson>);
        } catch {
          // 忽略损坏 meta
        }
        touchedStems.add(stem);
      }
      mergedAssets[name] = expectedHash;
      downloadedFiles += 1;
    });

    // 合并并写入已下载的旁路资产（配对 .bin + .meta.json）
    const now = Date.now();
    for (const stem of touchedStems) {
      const existing = localAssetsByStem.get(stem);
      const binBytes = downloadedBins.get(stem);
      const meta = downloadedMetas.get(stem);

      let dataBuffer: ArrayBuffer | null = null;
      if (binBytes) {
        const copy = new Uint8Array(binBytes.byteLength);
        copy.set(binBytes);
        dataBuffer = copy.buffer;
      } else if (existing) {
        dataBuffer = existing.data;
      }
      if (!dataBuffer) continue;

      const kind: AssetKind =
        meta?.kind === 'pdf' || meta?.kind === 'image' || meta?.kind === 'ink'
          ? meta.kind
          : existing?.kind ?? 'pdf';
      const record: AssetRecord = {
        id: (typeof meta?.id === 'string' && meta.id) || existing?.id || stem,
        kind,
        name: (typeof meta?.name === 'string' && meta.name) || existing?.name || `${stem}.pdf`,
        mimeType:
          (typeof meta?.mimeType === 'string' && meta.mimeType) ||
          existing?.mimeType ||
          (kind === 'pdf' ? 'application/pdf' : 'application/octet-stream'),
        size: dataBuffer.byteLength,
        data: dataBuffer,
        createdAt: typeof meta?.createdAt === 'number' ? meta.createdAt : existing?.createdAt ?? now,
        updatedAt: typeof meta?.updatedAt === 'number' ? meta.updatedAt : existing?.updatedAt ?? now,
      };
      await options.assetStore.putAsset(record);
    }

    const mergedAnnots: Record<string, string> = { ...remoteAnnots };

    await runWithConcurrency(annotPlan.toUpload, sidecarConcurrency, async (name) => {
      const bytes = localAnnotBytes.get(name);
      const hash = localAnnotHashes[name];
      if (!bytes || !hash) return;
      await backend.putBytes(['.lumir', 'annotations', name], bytes, 'application/json');
      mergedAnnots[name] = hash;
      uploadedFiles += 1;
    });

    const downloadedAnnots: Array<{ viewId: string; page: number; strokes: InkStroke[] }> = [];
    await runWithConcurrency(annotPlan.toDownload, sidecarConcurrency, async (name) => {
      const expectedHash = remoteAnnots[name];
      if (!expectedHash) return;
      const bytes = await backend.getBytes(['.lumir', 'annotations', name]);
      if (!bytes) throw new Error(`远端缺少墨迹 ${name}，已停止同步`);
      const actualHash = await sha256Hex(bytes);
      if (actualHash !== expectedHash) {
        throw new Error(`远端墨迹 ${name} 完整性校验失败，已中止同步`);
      }
      const parsedName = parseAnnotationFileName(name);
      if (parsedName) {
        try {
          const strokes = JSON.parse(utf8Decode(bytes)) as unknown;
          if (!Array.isArray(strokes)) throw new Error();
          downloadedAnnots.push({ ...parsedName, strokes: strokes as InkStroke[] });
        } catch {
          throw new Error(`远端墨迹 ${name} 格式损坏，已中止同步`);
        }
      }
      mergedAnnots[name] = expectedHash;
      downloadedFiles += 1;
    });
    for (const item of downloadedAnnots) {
      const name = `${item.viewId}__${item.page}.json`;
      const previous = localAnnotBytes.get(name);
      const current = await options.assetStore.getPageStrokes(item.viewId, item.page);
      if (JSON.stringify(current) !== (previous ? utf8Decode(previous) : '[]')) {
        throw new Error('下载期间本机墨迹有修改，已保留本机版本，请重新同步');
      }
      await options.assetStore.putPageStrokes(item.viewId, item.page, item.strokes);
    }

    // 5. 原子发布顺序：旁路就绪后再上传 db.json(.gz)，最后更新 sync-manifest.json
    if (pendingPushDb) {
      remoteCompressedFlag = await pushRemoteDb(backend, pendingPushDb);
      uploadedFiles += 1;
    }

    const syncedAt = Date.now();
    if (uploadedFiles > 0 || remoteManifest === null) {
      const nextManifest: SyncManifest = {
        updatedAt: syncedAt,
        dbSha256: finalRemoteDbSha,
        dbCompressed: remoteCompressedFlag,
        assets: mergedAssets,
        annotations: mergedAnnots,
      };
      const manifestBytes = utf8Encode(JSON.stringify(nextManifest, null, 2));
      await backend.putBytes(['.lumir', 'sync-manifest.json'], manifestBytes, 'application/json');
      if (status === 'up_to_date') {
        status = 'pushed';
        message = `已同步 ${uploadedFiles} 个附件/墨迹文件至云端`;
      }
    } else if (downloadedFiles > 0 && status === 'up_to_date') {
      status = 'pulled';
      message = `已从云端拉取 ${downloadedFiles} 个附件/墨迹文件`;
    }

    // 6. 持久化三方合并基准快照与本地同步状态
    if (finalSyncBaseText !== null) {
      await saveSyncBaseFn(finalSyncBaseText, syncedAt);
    }

    if (!pulledDb) {
      persistSyncState({
        annotationHashes: mergedAnnots,
        lastSyncedAt: syncedAt,
        lastSyncedDbSha256: finalRemoteDbSha,
        lastSyncedLocalSha256: localDbSha,
      });
    } else if (status === 'merged') {
      persistSyncState({
        annotationHashes: mergedAnnots,
        lastSyncedAt: syncedAt,
        lastSyncedDbSha256: finalRemoteDbSha,
        lastSyncedLocalSha256: finalRemoteDbSha,
      });
    } else {
      // 主库落盘后由 recordSyncedStateAfterPull 确认，墨迹此时已经写入。
      persistSyncState({ ...localState, annotationHashes: mergedAnnots });
    }

    return {
      status,
      message,
      pulledDb,
      pulledRawDb,
      ...(mergedDb ? { mergedDb } : {}),
      ...(mergeStats ? { mergeStats } : {}),
      ...(hasConflictCopies !== undefined ? { hasConflictCopies } : {}),
      dbCompressed: remoteCompressedFlag,
      provider: cfg.provider,
      remoteDbSha: finalRemoteDbSha,
      uploadedFiles,
      downloadedFiles,
      conflictBackupName,
      syncedAt,
    };
  } finally {
    syncInProgress = false;
  }
}

export const runMobileRemoteSync = runMobileWebDavSync;
