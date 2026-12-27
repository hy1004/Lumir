/**
 * Cloudflare Workers + R2 极简 WebDAV 网关（兼容 Lumir 及任意 RFC 4918 客户端）。
 *
 * 所需环境变量（请通过 `wrangler secret put` 注入）：
 * - WEBDAV_USER
 * - WEBDAV_PASS
 * 所需 R2 Binding：
 * - LUMIR_BUCKET
 */

interface R2ObjectLike {
  key: string;
  size: number;
  uploaded: Date;
  httpMetadata?: { contentType?: string };
  etag?: string;
}

interface R2ObjectBodyLike extends R2ObjectLike {
  body: ReadableStream;
}

interface R2BucketLike {
  get(key: string): Promise<R2ObjectBodyLike | null>;
  head(key: string): Promise<R2ObjectLike | null>;
  put(
    key: string,
    value: ReadableStream | ArrayBuffer | string,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<R2ObjectLike>;
  delete(key: string): Promise<void>;
  list(options?: { prefix?: string; delimiter?: string; limit?: number }): Promise<{
    objects: R2ObjectLike[];
    delimitedPrefixes: string[];
  }>;
}

interface Env {
  LUMIR_BUCKET: R2BucketLike;
  WEBDAV_USER: string;
  WEBDAV_PASS: string;
}

const DAV_HEADERS: Record<string, string> = {
  DAV: '1, 2',
  Allow: 'OPTIONS, PROPFIND, MKCOL, GET, HEAD, PUT, DELETE',
};

function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  const len = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < len; i += 1) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

function isAuthorized(request: Request, env: Env): boolean {
  if (!env.WEBDAV_USER || !env.WEBDAV_PASS) return false;
  const auth = request.headers.get('Authorization') || '';
  if (!auth.startsWith('Basic ')) return false;
  try {
    const decoded = atob(auth.slice(6));
    const idx = decoded.indexOf(':');
    if (idx < 0) return false;
    const user = decoded.slice(0, idx);
    const pass = decoded.slice(idx + 1);
    return timingSafeEqual(user, env.WEBDAV_USER) && timingSafeEqual(pass, env.WEBDAV_PASS);
  } catch {
    return false;
  }
}

function sanitizeObjectKey(pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const parts = decoded.split('/').filter((p) => p.length > 0);
  for (const part of parts) {
    if (part === '.' || part === '..' || part.includes('\\') || part.includes('\0')) {
      return null;
    }
  }
  return parts.join('/');
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function buildPropfindXml(hrefs: Array<{ href: string; isCollection: boolean; size?: number; modified?: Date }>): string {
  const responses = hrefs
    .map((entry) => {
      const resourceType = entry.isCollection ? '<D:collection/>' : '';
      const contentLength =
        !entry.isCollection && entry.size !== undefined
          ? `<D:getcontentlength>${entry.size}</D:getcontentlength>`
          : '';
      const lastModified = entry.modified
        ? `<D:getlastmodified>${entry.modified.toUTCString()}</D:getlastmodified>`
        : '';
      return `<D:response>
  <D:href>${escapeXml(entry.href)}</D:href>
  <D:propstat>
    <D:prop>
      <D:resourcetype>${resourceType}</D:resourcetype>
      ${contentLength}
      ${lastModified}
    </D:prop>
    <D:status>HTTP/1.1 200 OK</D:status>
  </D:propstat>
</D:response>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="utf-8"?>
<D:multistatus xmlns:D="DAV:">
${responses}
</D:multistatus>`;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: DAV_HEADERS });
    }

    if (!isAuthorized(request, env)) {
      return new Response('Unauthorized', {
        status: 401,
        headers: {
          'WWW-Authenticate': 'Basic realm="Lumir WebDAV"',
          ...DAV_HEADERS,
        },
      });
    }

    const url = new URL(request.url);
    const key = sanitizeObjectKey(url.pathname);
    if (key === null) {
      return new Response('Invalid path', { status: 400, headers: DAV_HEADERS });
    }

    switch (request.method) {
      case 'MKCOL': {
        return new Response(null, { status: 201, headers: DAV_HEADERS });
      }

      case 'PROPFIND': {
        const depth = request.headers.get('Depth') ?? '0';
        const isRoot = key === '';
        if (depth === '0') {
          if (isRoot) {
            const xml = buildPropfindXml([{ href: '/', isCollection: true }]);
            return new Response(xml, {
              status: 207,
              headers: { 'Content-Type': 'application/xml; charset=utf-8', ...DAV_HEADERS },
            });
          }
          const head = await env.LUMIR_BUCKET.head(key);
          const href = `/${key}${head ? '' : '/'}`;
          const xml = buildPropfindXml([
            head
              ? { href, isCollection: false, size: head.size, modified: head.uploaded }
              : { href, isCollection: true },
          ]);
          return new Response(xml, {
            status: 207,
            headers: { 'Content-Type': 'application/xml; charset=utf-8', ...DAV_HEADERS },
          });
        }

        const prefix = isRoot ? '' : `${key}/`;
        const listed = await env.LUMIR_BUCKET.list({ prefix, delimiter: '/', limit: 500 });
        const entries: Array<{ href: string; isCollection: boolean; size?: number; modified?: Date }> = [
          { href: isRoot ? '/' : `/${key}/`, isCollection: true },
        ];
        for (const dir of listed.delimitedPrefixes) {
          entries.push({ href: `/${dir}`, isCollection: true });
        }
        for (const obj of listed.objects) {
          entries.push({
            href: `/${obj.key}`,
            isCollection: false,
            size: obj.size,
            modified: obj.uploaded,
          });
        }
        return new Response(buildPropfindXml(entries), {
          status: 207,
          headers: { 'Content-Type': 'application/xml; charset=utf-8', ...DAV_HEADERS },
        });
      }

      case 'HEAD': {
        if (!key) return new Response(null, { status: 200, headers: DAV_HEADERS });
        const obj = await env.LUMIR_BUCKET.head(key);
        if (!obj) return new Response('Not Found', { status: 404, headers: DAV_HEADERS });
        return new Response(null, {
          status: 200,
          headers: {
            'Content-Length': String(obj.size),
            'Content-Type': obj.httpMetadata?.contentType || 'application/octet-stream',
            'Last-Modified': obj.uploaded.toUTCString(),
            ...DAV_HEADERS,
          },
        });
      }

      case 'GET': {
        if (!key) return new Response('Lumir WebDAV Ready', { status: 200, headers: DAV_HEADERS });
        const obj = await env.LUMIR_BUCKET.get(key);
        if (!obj) return new Response('Not Found', { status: 404, headers: DAV_HEADERS });
        return new Response(obj.body, {
          status: 200,
          headers: {
            'Content-Length': String(obj.size),
            'Content-Type': obj.httpMetadata?.contentType || 'application/octet-stream',
            'Last-Modified': obj.uploaded.toUTCString(),
            ...DAV_HEADERS,
          },
        });
      }

      case 'PUT': {
        if (!key) return new Response('Cannot PUT to root', { status: 400, headers: DAV_HEADERS });
        const contentType = request.headers.get('Content-Type') || 'application/octet-stream';
        const body = await request.arrayBuffer();
        await env.LUMIR_BUCKET.put(key, body, {
          httpMetadata: { contentType },
        });
        return new Response(null, { status: 201, headers: DAV_HEADERS });
      }

      case 'DELETE': {
        if (!key) return new Response('Cannot DELETE root', { status: 400, headers: DAV_HEADERS });
        await env.LUMIR_BUCKET.delete(key);
        return new Response(null, { status: 204, headers: DAV_HEADERS });
      }

      default:
        return new Response('Method Not Allowed', { status: 405, headers: DAV_HEADERS });
    }
  },
};
