/**
 * 纯 TypeScript S3 兼容对象存储客户端（零新增依赖，与桌面端 `src-tauri/src/s3.rs` 100% 协议对齐）。
 *
 * - 基于 AWS Signature Version 4（HMAC-SHA256，优先 Web Crypto `crypto.subtle`，非安全上下文自动回落纯 JS RFC 2104）；
 * - 传输层复用 Mobile 现有 `WebDavTransport`（Android Capacitor 原生壳走 `LumirWebDav` OkHttp 插件零 CORS 限制，
 *   浏览器与单测环境走标准 `fetch`）；
 * - 原生兼容 Cloudflare R2 / 阿里云 OSS / 腾讯云 COS / Backblaze B2 / 自建 MinIO / AWS S3 / 自定义 S3；
 * - 支持 Path-Style 与 Virtual-Hosted Style、GET/PUT/DELETE/HEAD/LIST、`db.json.gz` gzip 压缩及 3 次指数退避重试。
 */

import { Capacitor, registerPlugin } from '@capacitor/core';
import {
  base64ToBytes,
  bytesToBase64,
  sha256Hex,
  sha256HexSync,
  utf8Decode,
  utf8Encode,
} from '@lumir/core/lib/lumirArchive';

// ---------------------------------------------------------------------------
// 共享传输层、SSRF 防护、重试策略与 Gzip 编解码（被 mobileWebdav.ts 复用）
// ---------------------------------------------------------------------------

export const MAX_WEBDAV_RESPONSE_BYTES = 160 * 1024 * 1024;
export const GZIP_DB_THRESHOLD_BYTES = 4096;
export const MAX_RETRY_ATTEMPTS = 3;

export interface WebDavHttpRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: Uint8Array;
  responseType?: 'bytes' | 'text';
}

export interface WebDavHttpResponse {
  status: number;
  bytes: Uint8Array;
  headers?: Record<string, string>;
}

export interface WebDavTransport {
  request(req: WebDavHttpRequest): Promise<WebDavHttpResponse>;
}

export interface RetryOptions {
  maxAttempts?: number;
  retryDelayMs?: (attempt: number, retryAfterHeader?: string | null) => number;
}

interface NativeWebDavPlugin {
  request(options: {
    url: string;
    method: string;
    headers?: Record<string, string>;
    bodyBase64?: string;
    bodyText?: string;
    responseType?: 'base64' | 'text';
    timeoutMs?: number;
  }): Promise<{ status: number; bodyBase64?: string; bodyText?: string; headers?: Record<string, string> }>;
}

let cachedNativePlugin: NativeWebDavPlugin | null = null;
function getNativeWebDavPlugin(): NativeWebDavPlugin {
  if (!cachedNativePlugin) {
    cachedNativePlugin = registerPlugin<NativeWebDavPlugin>('LumirWebDav');
  }
  return cachedNativePlugin;
}

function isCapacitorNative(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function isSuccessStatus(status: number): boolean {
  return status >= 200 && status < 300;
}

export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

export function retryBackoffMs(attempt: number, retryAfterHeader?: string | null): number {
  if (retryAfterHeader) {
    const secs = Number(retryAfterHeader.trim());
    if (Number.isInteger(secs) && secs >= 0) {
      return Math.max(1, Math.min(5, secs)) * 1000;
    }
  }
  return attempt === 0 ? 400 : 1200;
}

export function getResponseHeader(
  headers: Record<string, string> | undefined,
  name: string,
): string | null {
  if (!headers) return null;
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) return value;
  }
  return null;
}

export function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function isNonRetryableLocalError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /安全限制|超过安全上限|地址格式无效|地址必须以|地址包含非法|缺少有效主机名|非法的/.test(msg);
}

export async function withRetry<T>(
  action: (attempt: number) => Promise<{ done: true; value: T } | { done: false; retryAfter?: string | null; errorMessage: string }>,
  options?: RetryOptions,
): Promise<T> {
  const maxAttempts = Math.max(1, options?.maxAttempts ?? MAX_RETRY_ATTEMPTS);
  const calcDelay = options?.retryDelayMs ?? retryBackoffMs;
  let lastErr = '请求失败';

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      const outcome = await action(attempt);
      if (outcome.done) return outcome.value;
      lastErr = outcome.errorMessage;
      if (attempt + 1 >= maxAttempts) {
        throw new Error(lastErr);
      }
      await sleepMs(calcDelay(attempt, outcome.retryAfter));
    } catch (err) {
      if (isNonRetryableLocalError(err) || attempt + 1 >= maxAttempts) {
        throw err instanceof Error ? err : new Error(String(err));
      }
      lastErr = err instanceof Error ? err.message : String(err);
      await sleepMs(calcDelay(attempt, null));
    }
  }
  throw new Error(lastErr);
}

// ---------------------------------------------------------------------------
// SSRF 防护与路径分段（与桌面端 webdav.rs 逐条一致）
// ---------------------------------------------------------------------------

function isBlockedIpv4(a: number, b: number): boolean {
  // 169.254.0.0/16 link-local (includes cloud IMDS 169.254.169.254 / 169.254.170.2)
  return a === 169 && b === 254;
}

function isBlockedIpv6Host(host: string): boolean {
  if (host === 'fd00:ec2::254') return true;
  if (/^fe[89ab][0-9a-f]?:/i.test(host)) return true;
  const mappedDotted = host.match(/^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i);
  if (mappedDotted) {
    return isBlockedIpv4(Number(mappedDotted[1]), Number(mappedDotted[2]));
  }
  const mappedHex = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1]!, 16);
    return isBlockedIpv4((hi >> 8) & 0xff, hi & 0xff);
  }
  if (host.includes(':')) {
    const parts = host.split('::');
    if (parts.length <= 2) {
      const left = parts[0] ? parts[0].split(':') : [];
      const right = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
      const missing = 8 - (left.length + right.length);
      if (missing >= 0 && (parts.length === 2 || missing === 0)) {
        const segs = [...left, ...new Array<string>(missing).fill('0'), ...right].map((s) =>
          parseInt(s || '0', 16),
        );
        if (segs.length === 8 && segs.every((n) => Number.isFinite(n))) {
          if ((segs[0]! & 0xffc0) === 0xfe80) return true;
          if (
            segs[0] === 0xfd00 &&
            segs[1] === 0x0ec2 &&
            segs[2] === 0 &&
            segs[3] === 0 &&
            segs[4] === 0 &&
            segs[5] === 0 &&
            segs[6] === 0 &&
            segs[7] === 0x0254
          ) {
            return true;
          }
          if (
            segs[0] === 0 &&
            segs[1] === 0 &&
            segs[2] === 0 &&
            segs[3] === 0 &&
            segs[4] === 0 &&
            segs[5] === 0xffff
          ) {
            return isBlockedIpv4((segs[6]! >> 8) & 0xff, segs[6]! & 0xff);
          }
        }
      }
    }
  }
  return false;
}

export function validateRemoteUrl(raw: string): void {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('请先填写服务器地址');
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new Error('服务器地址包含非法控制字符');
  }
  const schemeSep = trimmed.indexOf('://');
  if (schemeSep < 0) {
    throw new Error('服务器地址必须以 https:// 或 http:// 开头');
  }
  const rest = trimmed.slice(schemeSep + 3);
  if (rest.startsWith('/') || rest.startsWith('\\')) {
    throw new Error('服务器地址缺少有效主机名');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('服务器地址格式无效，请检查是否以 https:// 或 http:// 开头');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('服务器地址必须以 https:// 或 http:// 开头');
  }
  const host = parsed.hostname
    .replace(/^\[/, '')
    .replace(/\]$/, '')
    .replace(/\.+$/, '')
    .toLowerCase();
  if (!host) {
    throw new Error('服务器地址缺少有效主机名');
  }
  if (
    host === 'metadata.google.internal' ||
    host === 'metadata.goog' ||
    host === 'instance-data' ||
    host === '169.254.169.254' ||
    host === '169.254.170.2' ||
    host === 'fd00:ec2::254'
  ) {
    throw new Error('安全限制：禁止连接到云元数据地址');
  }
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    if (isBlockedIpv4(Number(ipv4Match[1]), Number(ipv4Match[2]))) {
      throw new Error('安全限制：禁止连接到云元数据或链路本地地址');
    }
  } else if (isBlockedIpv6Host(host)) {
    throw new Error('安全限制：禁止连接到云元数据或链路本地地址');
  }
}

export function parseRemoteDirSegments(raw: string): string[] {
  const effective = raw.trim() || 'LumirVault';
  const segs: string[] = [];
  for (const seg of effective.split('/').filter(Boolean)) {
    if (seg === '.' || seg === '..' || seg.includes('\\') || seg.includes('\0')) {
      throw new Error(`非法的远端目录路径：${raw}`);
    }
    segs.push(seg);
  }
  if (segs.length === 0) segs.push('LumirVault');
  return segs;
}

// ---------------------------------------------------------------------------
// 默认 HTTP 传输层（Capacitor 原生 LumirWebDav OkHttp 插件 + 浏览器 fetch 回落）
// ---------------------------------------------------------------------------

async function readResponseBytesBounded(resp: Response, maxBytes: number): Promise<Uint8Array> {
  const contentLengthHeader = resp.headers?.get?.('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error('远端响应体超过安全上限（160MB），已中止读取');
    }
  }
  if (resp.body && typeof resp.body.getReader === 'function') {
    const reader = resp.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          throw new Error('远端响应体超过安全上限（160MB），已中止读取');
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return merged;
  }
  const ab = await resp.arrayBuffer();
  if (ab.byteLength > maxBytes) {
    throw new Error('远端响应体超过安全上限（160MB），已中止读取');
  }
  return new Uint8Array(ab);
}

export const defaultWebDavTransport: WebDavTransport = {
  async request(req: WebDavHttpRequest): Promise<WebDavHttpResponse> {
    validateRemoteUrl(req.url);
    if (isCapacitorNative()) {
      const plugin = getNativeWebDavPlugin();
      const res = await plugin.request({
        url: req.url,
        method: req.method,
        headers: req.headers,
        ...(req.body ? { bodyBase64: bytesToBase64(req.body) } : {}),
        responseType: req.responseType === 'text' ? 'text' : 'base64',
        timeoutMs: 300_000,
      });
      const bytes =
        req.responseType === 'text'
          ? utf8Encode(res.bodyText ?? '')
          : res.bodyBase64
            ? base64ToBytes(res.bodyBase64)
            : new Uint8Array(0);
      if (bytes.byteLength > MAX_WEBDAV_RESPONSE_BYTES) {
        throw new Error('远端响应体超过安全上限（160MB），已中止读取');
      }
      return { status: res.status, bytes, ...(res.headers ? { headers: res.headers } : {}) };
    }

    try {
      let fetchBody: BodyInit | undefined;
      if (req.body) {
        const copy = new Uint8Array(req.body.byteLength);
        copy.set(req.body);
        fetchBody = copy.buffer;
      }
      const resp = await fetch(req.url, {
        method: req.method,
        headers: req.headers,
        ...(fetchBody !== undefined ? { body: fetchBody } : {}),
      });
      if (resp.url) {
        validateRemoteUrl(resp.url);
      }
      const headers: Record<string, string> = {};
      if (resp.headers && typeof resp.headers.forEach === 'function') {
        resp.headers.forEach((value, key) => {
          headers[key.toLowerCase()] = value;
        });
      }
      const bytes =
        req.method.toUpperCase() === 'HEAD'
          ? new Uint8Array(0)
          : await readResponseBytesBounded(resp, MAX_WEBDAV_RESPONSE_BYTES);
      return { status: resp.status, bytes, headers };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (/安全限制|超过安全上限|服务器地址|WebDAV 地址/.test(msg)) {
        throw error;
      }
      if (/failed to fetch|networkerror|cors|load failed/i.test(msg)) {
        throw new Error(
          '浏览器跨域限制（CORS）或网络不可达：坚果云 / S3 等服务请使用 Lumir Android 客户端或桌面客户端同步，或在服务端开启 CORS。',
        );
      }
      throw new Error(`网络请求失败：${msg}`);
    }
  },
};

// ---------------------------------------------------------------------------
// Gzip 压缩 / 解压（Web Streams CompressionStream / DecompressionStream）
// ---------------------------------------------------------------------------

export function canUseGzipCompression(): boolean {
  return typeof globalThis.CompressionStream === 'function';
}

export function canUseGzipDecompression(): boolean {
  return typeof globalThis.DecompressionStream === 'function';
}

export function isGzipBytes(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

async function readStreamBounded(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
  overflowMsg: string,
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error(overflowMsg);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

export async function gzipCompress(bytes: Uint8Array): Promise<Uint8Array> {
  if (!canUseGzipCompression()) {
    throw new Error('当前运行环境不支持 CompressionStream(gzip)');
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const input = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(copy);
      controller.close();
    },
  });
  const compressedStream = input.pipeThrough(
    new CompressionStream('gzip') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>,
  );
  return readStreamBounded(
    compressedStream,
    MAX_WEBDAV_RESPONSE_BYTES,
    '压缩同步快照体积超出安全上限',
  );
}

export async function gzipDecompress(
  bytes: Uint8Array,
  maxBytes = MAX_WEBDAV_RESPONSE_BYTES,
): Promise<Uint8Array> {
  if (!canUseGzipDecompression()) {
    throw new Error('当前运行环境不支持 DecompressionStream(gzip)，无法解压远端 db.json.gz');
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const input = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(copy);
      controller.close();
    },
  });
  const decompressedStream = input.pipeThrough(
    new DecompressionStream('gzip') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>,
  );
  try {
    return await readStreamBounded(
      decompressedStream,
      maxBytes,
      '远端 gzip 快照解压体积超过安全上限（160MB），已中止读取',
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/超过安全上限/.test(msg)) throw err;
    throw new Error(`解压远端同步快照失败：${msg}`);
  }
}

// ---------------------------------------------------------------------------
// S3 配置、预设与 URL/Key 构造（与桌面端 s3.rs & tauriFs.ts 一致）
// ---------------------------------------------------------------------------

export interface S3ClientConfig {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  prefix: string;
  forcePathStyle: boolean;
}

export interface S3Preset {
  id: string;
  label: string;
  endpoint: string;
  region: string;
  forcePathStyle: boolean;
  hint: string;
}

export const S3_PRESETS: readonly S3Preset[] = [
  {
    id: 'r2',
    label: 'Cloudflare R2',
    endpoint: 'https://<account-id>.r2.cloudflarestorage.com',
    region: 'auto',
    forcePathStyle: true,
    hint: '免费 10GB + 零流量费；将 <account-id> 替换为你的 Cloudflare 账户 ID，使用 R2 API 令牌的 Access/Secret Key',
  },
  {
    id: 'aliyun-oss',
    label: '阿里云 OSS',
    endpoint: 'https://oss-cn-hangzhou.aliyuncs.com',
    region: 'oss-cn-hangzhou',
    forcePathStyle: false,
    hint: '国内直连高速；使用虚拟主机域名模式（已自动关闭 Path-Style），按需修改 Region 与 Endpoint',
  },
  {
    id: 'tencent-cos',
    label: '腾讯云 COS',
    endpoint: 'https://cos.ap-shanghai.myqcloud.com',
    region: 'ap-shanghai',
    forcePathStyle: false,
    hint: '国内直连高速；使用虚拟主机域名模式（已自动关闭 Path-Style），按需修改 Region 与 Endpoint',
  },
  {
    id: 'b2',
    label: 'Backblaze B2',
    endpoint: 'https://s3.us-west-004.backblazeb2.com',
    region: 'us-west-004',
    forcePathStyle: true,
    hint: '海外低价对象存储，使用 B2 S3 兼容 Endpoint 与 Application Key',
  },
  {
    id: 'minio',
    label: '自建 MinIO',
    endpoint: 'http://127.0.0.1:9000',
    region: 'us-east-1',
    forcePathStyle: true,
    hint: '适配自建 MinIO / RustFS / Garage；局域网自托管请确保手机与服务在同一网络',
  },
  {
    id: 'aws-s3',
    label: 'AWS S3',
    endpoint: 'https://s3.us-east-1.amazonaws.com',
    region: 'us-east-1',
    forcePathStyle: false,
    hint: 'Amazon S3 官方服务，按你的存储桶所在区域修改 Region 与 Endpoint',
  },
  {
    id: 'custom',
    label: '自定义 S3',
    endpoint: '',
    region: 'us-east-1',
    forcePathStyle: true,
    hint: '任何兼容 AWS Signature V4 的 S3 对象存储服务',
  },
];

export interface S3Target {
  url: string;
  hostHeader: string;
  canonicalUri: string;
}

export interface SignedV4Headers {
  host: string;
  amzDate: string;
  payloadHash: string;
  authorization: string;
}

export interface S3ObjectEntry {
  key: string;
  size: number;
  etag?: string;
  lastModified?: string;
}

export interface S3ListObjectsResult {
  objects: S3ObjectEntry[];
  isTruncated: boolean;
  nextContinuationToken?: string;
}

export interface S3HeadResult {
  exists: boolean;
  status: number;
  headers?: Record<string, string>;
}

// ---------------------------------------------------------------------------
// AWS SigV4 签名实现（Web Crypto HMAC-SHA256 + 纯 JS RFC 2104 兜底）
// ---------------------------------------------------------------------------

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

function hmacSha256Sync(key: Uint8Array, data: Uint8Array): Uint8Array {
  const BLOCK_SIZE = 64;
  const padded = new Uint8Array(BLOCK_SIZE);
  if (key.length > BLOCK_SIZE) {
    padded.set(hexToBytes(sha256HexSync(key)));
  } else {
    padded.set(key);
  }
  const ipad = new Uint8Array(BLOCK_SIZE);
  const opad = new Uint8Array(BLOCK_SIZE);
  for (let i = 0; i < BLOCK_SIZE; i += 1) {
    ipad[i] = padded[i]! ^ 0x36;
    opad[i] = padded[i]! ^ 0x5c;
  }
  const innerInput = new Uint8Array(BLOCK_SIZE + data.length);
  innerInput.set(ipad, 0);
  innerInput.set(data, BLOCK_SIZE);
  const innerHash = hexToBytes(sha256HexSync(innerInput));

  const outerInput = new Uint8Array(BLOCK_SIZE + innerHash.length);
  outerInput.set(opad, 0);
  outerInput.set(innerHash, BLOCK_SIZE);
  return hexToBytes(sha256HexSync(outerInput));
}

export async function hmacSha256(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  if (
    typeof globalThis.crypto?.subtle?.importKey === 'function' &&
    typeof globalThis.crypto?.subtle?.sign === 'function'
  ) {
    try {
      const keyCopy = new Uint8Array(key.byteLength);
      keyCopy.set(key);
      const dataCopy = new Uint8Array(data.byteLength);
      dataCopy.set(data);
      const cryptoKey = await globalThis.crypto.subtle.importKey(
        'raw',
        keyCopy.buffer,
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign'],
      );
      const sig = await globalThis.crypto.subtle.sign('HMAC', cryptoKey, dataCopy.buffer);
      return new Uint8Array(sig);
    } catch {
      // 回落纯 JS HMAC-SHA256
    }
  }
  return hmacSha256Sync(key, data);
}

/** Unix 秒 → (YYYYMMDD, YYYYMMDDTHHMMSSZ)，与 Rust `s3::format_amz_timestamps` 逐字符一致。 */
export function formatAmzTimestamps(unixSecs: number): { dateStamp: string; amzDate: string } {
  const safeSecs = Math.max(0, Math.floor(unixSecs));
  const d = new Date(safeSecs * 1000);
  const year = String(d.getUTCFullYear()).padStart(4, '0');
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  const hour = String(d.getUTCHours()).padStart(2, '0');
  const minute = String(d.getUTCMinutes()).padStart(2, '0');
  const second = String(d.getUTCSeconds()).padStart(2, '0');
  const dateStamp = `${year}${month}${day}`;
  const amzDate = `${dateStamp}T${hour}${minute}${second}Z`;
  return { dateStamp, amzDate };
}

function currentUnixSecs(): number {
  return Math.floor(Date.now() / 1000);
}

export function awsUriEncode(input: string, encodeSlash: boolean): string {
  const bytes = utf8Encode(input);
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i]!;
    const ch = String.fromCharCode(b);
    if (/[A-Za-z0-9\-_.~]/.test(ch) || (!encodeSlash && ch === '/')) {
      out += ch;
    } else {
      out += `%${b.toString(16).toUpperCase().padStart(2, '0')}`;
    }
  }
  return out;
}

export function buildCanonicalQueryString(
  params: Record<string, string | number | undefined>,
): string {
  const pairs: Array<[string, string]> = [];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined) continue;
    pairs.push([awsUriEncode(k, true), awsUriEncode(String(v), true)]);
  }
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  return pairs.map(([k, v]) => `${k}=${v}`).join('&');
}

export function effectiveS3Region(raw: string): string {
  const trimmed = raw.trim();
  return trimmed || 'us-east-1';
}

export function parseS3PrefixSegments(raw: string): string[] {
  const trimmed = raw.trim().replace(/^\/+|\/+$/g, '');
  if (!trimmed) return [];
  return parseRemoteDirSegments(trimmed);
}

export function validateS3Config(cfg: S3ClientConfig): void {
  validateRemoteUrl(cfg.endpoint);

  const bucket = cfg.bucket.trim();
  if (bucket.length < 3 || bucket.length > 63) {
    throw new Error('S3 存储桶名称长度需在 3–63 个字符之间');
  }
  if (
    bucket.startsWith('.') ||
    bucket.endsWith('.') ||
    bucket.startsWith('-') ||
    bucket.endsWith('-') ||
    bucket.includes('..') ||
    bucket.includes('/') ||
    bucket.includes('\\') ||
    !/^[a-z0-9.-]+$/.test(bucket)
  ) {
    throw new Error('S3 存储桶名称仅允许小写字母、数字、连字符 (-) 和点号 (.)');
  }

  if (!cfg.accessKeyId.trim()) {
    throw new Error('请填写 S3 Access Key ID');
  }
  if (!cfg.secretAccessKey.trim()) {
    throw new Error('请填写 S3 Secret Access Key');
  }

  const region = effectiveS3Region(cfg.region);
  if (!/^[a-zA-Z0-9-]+$/.test(region)) {
    throw new Error(`非法的 S3 Region：${region}`);
  }

  parseS3PrefixSegments(cfg.prefix);
}

export function buildS3ObjectKey(cfg: S3ClientConfig, relSegments: readonly string[]): string {
  const parts = parseS3PrefixSegments(cfg.prefix);
  for (const seg of relSegments) {
    const pieces = seg.trim().replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
    for (const piece of pieces) {
      if (piece === '.' || piece === '..' || piece.includes('\\') || piece.includes('\0')) {
        throw new Error(`非法的 S3 对象路径：${seg}`);
      }
      parts.push(piece);
    }
  }
  return parts.join('/');
}

export function buildS3Target(cfg: S3ClientConfig, objectKey?: string | null): S3Target {
  let parsed: URL;
  try {
    parsed = new URL(cfg.endpoint.trim());
  } catch {
    throw new Error('S3 Endpoint 地址格式无效，请检查是否以 https:// 或 http:// 开头');
  }
  const scheme = parsed.protocol.replace(/:$/, '');
  const rawHost = parsed.hostname;
  if (!rawHost) {
    throw new Error('S3 Endpoint 缺少有效主机名');
  }

  const port = parsed.port;
  const portSuffix =
    port && !((scheme === 'http' && port === '80') || (scheme === 'https' && port === '443'))
      ? `:${port}`
      : '';

  const bucket = cfg.bucket.trim();
  const cleanedKey = objectKey?.trim().replace(/^\/+/, '') || '';

  let hostHeader: string;
  let canonicalUri: string;

  if (cfg.forcePathStyle) {
    const basePath = parsed.pathname.replace(/\/+$/, '');
    const encodedBucket = awsUriEncode(bucket, true);
    if (cleanedKey) {
      const encodedKey = awsUriEncode(cleanedKey, false);
      canonicalUri = basePath
        ? `${basePath}/${encodedBucket}/${encodedKey}`
        : `/${encodedBucket}/${encodedKey}`;
    } else {
      canonicalUri = basePath ? `${basePath}/${encodedBucket}` : `/${encodedBucket}`;
    }
    hostHeader = `${rawHost}${portSuffix}`;
  } else {
    const bucketPrefix = `${bucket.toLowerCase()}.`;
    const vhHost = rawHost.toLowerCase().startsWith(bucketPrefix)
      ? rawHost
      : `${bucket}.${rawHost}`;
    canonicalUri = cleanedKey ? `/${awsUriEncode(cleanedKey, false)}` : '/';
    hostHeader = `${vhHost}${portSuffix}`;
  }

  const url = `${scheme}://${hostHeader}${canonicalUri}`;
  return { url, hostHeader, canonicalUri };
}

export async function deriveSigningKey(
  secretKey: string,
  dateStamp: string,
  region: string,
  service = 's3',
): Promise<Uint8Array> {
  const kSecret = utf8Encode(`AWS4${secretKey}`);
  const kDate = await hmacSha256(kSecret, utf8Encode(dateStamp));
  const kRegion = await hmacSha256(kDate, utf8Encode(region));
  const kService = await hmacSha256(kRegion, utf8Encode(service));
  return hmacSha256(kService, utf8Encode('aws4_request'));
}

export interface SignAwsV4Params {
  method: string;
  canonicalUri: string;
  canonicalQuery?: string;
  hostHeader: string;
  payload?: Uint8Array;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  unixSecs?: number;
  service?: string;
}

export async function signAwsV4(params: SignAwsV4Params): Promise<SignedV4Headers> {
  const method = params.method.toUpperCase();
  const canonicalQuery = params.canonicalQuery ?? '';
  const payload = params.payload ?? new Uint8Array(0);
  const service = params.service ?? 's3';
  const { dateStamp, amzDate } = formatAmzTimestamps(params.unixSecs ?? currentUnixSecs());
  const payloadHash = await sha256Hex(payload);

  const canonicalHeaders = `host:${params.hostHeader}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';

  const canonicalRequest = [
    method,
    params.canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${params.region}/${service}/aws4_request`;
  const canonicalRequestHash = await sha256Hex(utf8Encode(canonicalRequest));
  const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${credentialScope}\n${canonicalRequestHash}`;

  const signingKey = await deriveSigningKey(params.secretAccessKey, dateStamp, params.region, service);
  const signature = bytesToHex(await hmacSha256(signingKey, utf8Encode(stringToSign)));

  const authorization = `AWS4-HMAC-SHA256 Credential=${params.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return {
    host: params.hostHeader,
    amzDate,
    payloadHash,
    authorization,
  };
}

function buildS3Headers(signed: SignedV4Headers, extra?: Record<string, string>): Record<string, string> {
  return {
    Host: signed.host,
    'x-amz-date': signed.amzDate,
    'x-amz-content-sha256': signed.payloadHash,
    Authorization: signed.authorization,
    ...(extra ?? {}),
  };
}

// ---------------------------------------------------------------------------
// S3 ListObjectsV2 XML 解析（轻量零依赖）
// ---------------------------------------------------------------------------

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function extractXmlTag(block: string, tagName: string): string | undefined {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)</${tagName}>`, 'i');
  const match = block.match(re);
  return match ? decodeXmlEntities(match[1]!.trim()) : undefined;
}

export function parseS3ListObjectsXml(xml: string): S3ListObjectsResult {
  const objects: S3ObjectEntry[] = [];
  const contentsRe = /<Contents(?:\s[^>]*)?>([\s\S]*?)<\/Contents>/gi;
  let match: RegExpExecArray | null;
  while ((match = contentsRe.exec(xml)) !== null) {
    const block = match[1]!;
    const key = extractXmlTag(block, 'Key');
    if (!key) continue;
    const sizeRaw = extractXmlTag(block, 'Size');
    const size = sizeRaw !== undefined && Number.isFinite(Number(sizeRaw)) ? Number(sizeRaw) : 0;
    const etag = extractXmlTag(block, 'ETag');
    const lastModified = extractXmlTag(block, 'LastModified');
    objects.push({
      key,
      size,
      ...(etag ? { etag } : {}),
      ...(lastModified ? { lastModified } : {}),
    });
  }
  const truncatedRaw = extractXmlTag(xml, 'IsTruncated');
  const isTruncated = truncatedRaw?.toLowerCase() === 'true';
  const nextContinuationToken = extractXmlTag(xml, 'NextContinuationToken');
  return {
    objects,
    isTruncated,
    ...(nextContinuationToken ? { nextContinuationToken } : {}),
  };
}

// ---------------------------------------------------------------------------
// S3 核心操作（GET / PUT / DELETE / HEAD / LIST / 连通性测试 / Gzip db.json）
// ---------------------------------------------------------------------------

export async function s3TestConnection(
  cfg: S3ClientConfig,
  transport: WebDavTransport = defaultWebDavTransport,
): Promise<string> {
  validateS3Config(cfg);
  const target = buildS3Target(cfg, null);
  const query = buildCanonicalQueryString({ 'list-type': 2, 'max-keys': 1 });
  const url = `${target.url}?${query}`;
  const region = effectiveS3Region(cfg.region);
  const signed = await signAwsV4({
    method: 'GET',
    canonicalUri: target.canonicalUri,
    canonicalQuery: query,
    hostHeader: target.hostHeader,
    region,
    accessKeyId: cfg.accessKeyId.trim(),
    secretAccessKey: cfg.secretAccessKey.trim(),
  });

  const resp = await transport.request({
    url,
    method: 'GET',
    headers: buildS3Headers(signed),
    responseType: 'text',
  });

  if (isSuccessStatus(resp.status)) {
    const prefixSegs = parseS3PrefixSegments(cfg.prefix);
    const prefixDisplay = prefixSegs.length === 0 ? '根目录' : `/${prefixSegs.join('/')}`;
    return `连接成功，S3 存储桶 ${cfg.bucket.trim()} 已就绪（前缀 ${prefixDisplay}）`;
  }
  if (resp.status === 401 || resp.status === 403) {
    throw new Error('认证或权限失败：请检查 Access Key ID / Secret Access Key、Region 或存储桶读写权限');
  }
  if (resp.status === 404) {
    throw new Error('未找到目标存储桶：请检查 Bucket 名称、Endpoint 或尝试切换 Path-Style 模式');
  }
  if (resp.status === 301 || resp.status === 400) {
    throw new Error(
      `请求被拒绝（HTTP ${resp.status}）：请检查 Endpoint、Region 以及是否需要开启/关闭 Path-Style 模式`,
    );
  }
  throw new Error(`S3 服务器返回异常状态：HTTP ${resp.status}`);
}

export async function s3GetBytes(
  cfg: S3ClientConfig,
  relSegments: readonly string[],
  transport: WebDavTransport = defaultWebDavTransport,
  retryOptions?: RetryOptions,
): Promise<Uint8Array | null> {
  validateS3Config(cfg);
  const key = buildS3ObjectKey(cfg, relSegments);
  const target = buildS3Target(cfg, key);
  const region = effectiveS3Region(cfg.region);

  return withRetry<Uint8Array | null>(async () => {
    const signed = await signAwsV4({
      method: 'GET',
      canonicalUri: target.canonicalUri,
      hostHeader: target.hostHeader,
      region,
      accessKeyId: cfg.accessKeyId.trim(),
      secretAccessKey: cfg.secretAccessKey.trim(),
    });
    const resp = await transport.request({
      url: target.url,
      method: 'GET',
      headers: buildS3Headers(signed),
      responseType: 'bytes',
    });
    if (resp.status === 404) {
      return { done: true, value: null };
    }
    if (isSuccessStatus(resp.status)) {
      return { done: true, value: resp.bytes };
    }
    const errMsg = `S3 拉取对象失败 (${key})：HTTP ${resp.status}`;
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

export async function s3PutBytes(
  cfg: S3ClientConfig,
  relSegments: readonly string[],
  bytes: Uint8Array,
  contentType: string,
  transport: WebDavTransport = defaultWebDavTransport,
  retryOptions?: RetryOptions,
): Promise<void> {
  validateS3Config(cfg);
  const key = buildS3ObjectKey(cfg, relSegments);
  const target = buildS3Target(cfg, key);
  const region = effectiveS3Region(cfg.region);

  await withRetry<void>(async () => {
    const signed = await signAwsV4({
      method: 'PUT',
      canonicalUri: target.canonicalUri,
      hostHeader: target.hostHeader,
      payload: bytes,
      region,
      accessKeyId: cfg.accessKeyId.trim(),
      secretAccessKey: cfg.secretAccessKey.trim(),
    });
    const resp = await transport.request({
      url: target.url,
      method: 'PUT',
      headers: buildS3Headers(signed, { 'Content-Type': contentType }),
      body: bytes,
      responseType: 'text',
    });
    if (isSuccessStatus(resp.status)) {
      return { done: true, value: undefined };
    }
    const errMsg = `S3 上传对象失败 (${key})：HTTP ${resp.status}`;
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

export async function s3DeleteObject(
  cfg: S3ClientConfig,
  relSegments: readonly string[],
  transport: WebDavTransport = defaultWebDavTransport,
  retryOptions?: RetryOptions,
): Promise<boolean> {
  validateS3Config(cfg);
  const key = buildS3ObjectKey(cfg, relSegments);
  const target = buildS3Target(cfg, key);
  const region = effectiveS3Region(cfg.region);

  return withRetry<boolean>(async () => {
    const signed = await signAwsV4({
      method: 'DELETE',
      canonicalUri: target.canonicalUri,
      hostHeader: target.hostHeader,
      region,
      accessKeyId: cfg.accessKeyId.trim(),
      secretAccessKey: cfg.secretAccessKey.trim(),
    });
    const resp = await transport.request({
      url: target.url,
      method: 'DELETE',
      headers: buildS3Headers(signed),
      responseType: 'text',
    });
    if (resp.status === 404) {
      return { done: true, value: false };
    }
    if (isSuccessStatus(resp.status)) {
      return { done: true, value: true };
    }
    const errMsg = `S3 删除对象失败 (${key})：HTTP ${resp.status}`;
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

export async function s3HeadObject(
  cfg: S3ClientConfig,
  relSegments: readonly string[],
  transport: WebDavTransport = defaultWebDavTransport,
  retryOptions?: RetryOptions,
): Promise<S3HeadResult> {
  validateS3Config(cfg);
  const key = buildS3ObjectKey(cfg, relSegments);
  const target = buildS3Target(cfg, key);
  const region = effectiveS3Region(cfg.region);

  return withRetry<S3HeadResult>(async () => {
    const signed = await signAwsV4({
      method: 'HEAD',
      canonicalUri: target.canonicalUri,
      hostHeader: target.hostHeader,
      region,
      accessKeyId: cfg.accessKeyId.trim(),
      secretAccessKey: cfg.secretAccessKey.trim(),
    });
    const resp = await transport.request({
      url: target.url,
      method: 'HEAD',
      headers: buildS3Headers(signed),
      responseType: 'text',
    });
    if (resp.status === 404) {
      return { done: true, value: { exists: false, status: 404, headers: resp.headers } };
    }
    if (isSuccessStatus(resp.status)) {
      return { done: true, value: { exists: true, status: resp.status, headers: resp.headers } };
    }
    const errMsg = `S3 检查对象状态失败 (${key})：HTTP ${resp.status}`;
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

export async function s3ListObjects(
  cfg: S3ClientConfig,
  relPrefixSegments: readonly string[] = [],
  options?: { maxKeys?: number; continuationToken?: string },
  transport: WebDavTransport = defaultWebDavTransport,
  retryOptions?: RetryOptions,
): Promise<S3ListObjectsResult> {
  validateS3Config(cfg);
  const target = buildS3Target(cfg, null);
  const fullPrefix = buildS3ObjectKey(cfg, relPrefixSegments);
  const query = buildCanonicalQueryString({
    'continuation-token': options?.continuationToken,
    'list-type': 2,
    'max-keys': options?.maxKeys ?? 1000,
    prefix: fullPrefix || undefined,
  });
  const url = `${target.url}?${query}`;
  const region = effectiveS3Region(cfg.region);

  return withRetry<S3ListObjectsResult>(async () => {
    const signed = await signAwsV4({
      method: 'GET',
      canonicalUri: target.canonicalUri,
      canonicalQuery: query,
      hostHeader: target.hostHeader,
      region,
      accessKeyId: cfg.accessKeyId.trim(),
      secretAccessKey: cfg.secretAccessKey.trim(),
    });
    const resp = await transport.request({
      url,
      method: 'GET',
      headers: buildS3Headers(signed),
      responseType: 'text',
    });
    if (isSuccessStatus(resp.status)) {
      return { done: true, value: parseS3ListObjectsXml(utf8Decode(resp.bytes)) };
    }
    const errMsg = `S3 列举对象失败 (${cfg.bucket.trim()})：HTTP ${resp.status}`;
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

/** 从 S3 拉取主库快照：优先按 manifest 指示读取 `.lumir/db.json.gz` 并解压，回落 `.lumir/db.json`。 */
export async function s3GetRemoteDb(
  cfg: S3ClientConfig,
  preferCompressed: boolean,
  transport: WebDavTransport = defaultWebDavTransport,
  retryOptions?: RetryOptions,
): Promise<Uint8Array | null> {
  if (preferCompressed) {
    const gzBytes = await s3GetBytes(cfg, ['.lumir', 'db.json.gz'], transport, retryOptions);
    if (gzBytes) {
      return isGzipBytes(gzBytes) ? gzipDecompress(gzBytes) : gzBytes;
    }
  }
  const plainBytes = await s3GetBytes(cfg, ['.lumir', 'db.json'], transport, retryOptions);
  if (plainBytes && isGzipBytes(plainBytes)) {
    return gzipDecompress(plainBytes);
  }
  return plainBytes;
}

/** 推送主库快照到 S3：载荷 >= 4096 字节且环境支持时自动 gzip 压缩为 `.lumir/db.json.gz`。 */
export async function s3PutRemoteDb(
  cfg: S3ClientConfig,
  dbBytes: Uint8Array,
  transport: WebDavTransport = defaultWebDavTransport,
  retryOptions?: RetryOptions,
): Promise<{ compressed: boolean }> {
  if (dbBytes.byteLength >= GZIP_DB_THRESHOLD_BYTES && canUseGzipCompression()) {
    const compressed = await gzipCompress(dbBytes);
    await s3PutBytes(cfg, ['.lumir', 'db.json.gz'], compressed, 'application/gzip', transport, retryOptions);
    return { compressed: true };
  }
  await s3PutBytes(cfg, ['.lumir', 'db.json'], dbBytes, 'application/json', transport, retryOptions);
  return { compressed: false };
}

export interface MobileS3Client {
  readonly config: S3ClientConfig;
  testConnection(): Promise<string>;
  getBytes(relSegments: readonly string[]): Promise<Uint8Array | null>;
  putBytes(relSegments: readonly string[], bytes: Uint8Array, contentType: string): Promise<void>;
  deleteObject(relSegments: readonly string[]): Promise<boolean>;
  headObject(relSegments: readonly string[]): Promise<S3HeadResult>;
  listObjects(
    relPrefixSegments?: readonly string[],
    options?: { maxKeys?: number; continuationToken?: string },
  ): Promise<S3ListObjectsResult>;
  getRemoteDb(preferCompressed: boolean): Promise<Uint8Array | null>;
  putRemoteDb(dbBytes: Uint8Array): Promise<{ compressed: boolean }>;
}

export function createS3Client(
  cfg: S3ClientConfig,
  transport: WebDavTransport = defaultWebDavTransport,
  retryOptions?: RetryOptions,
): MobileS3Client {
  return {
    config: cfg,
    testConnection: () => s3TestConnection(cfg, transport),
    getBytes: (relSegments) => s3GetBytes(cfg, relSegments, transport, retryOptions),
    putBytes: (relSegments, bytes, contentType) =>
      s3PutBytes(cfg, relSegments, bytes, contentType, transport, retryOptions),
    deleteObject: (relSegments) => s3DeleteObject(cfg, relSegments, transport, retryOptions),
    headObject: (relSegments) => s3HeadObject(cfg, relSegments, transport, retryOptions),
    listObjects: (relPrefixSegments, options) =>
      s3ListObjects(cfg, relPrefixSegments, options, transport, retryOptions),
    getRemoteDb: (preferCompressed) => s3GetRemoteDb(cfg, preferCompressed, transport, retryOptions),
    putRemoteDb: (dbBytes) => s3PutRemoteDb(cfg, dbBytes, transport, retryOptions),
  };
}
