/**
 * 混合语义检索引擎（Hybrid Semantic Engine）：
 *
 * 双层架构，兼顾「零配置离线可用」与「真语义向量 RAG」：
 * - Tier 1（默认离线）：基于 `CrystalDb` WeakMap 缓存的 TF-IDF 稀疏概念向量（CJK Bigram + 英文词元 + 标题/标签加权）；
 * - Tier 2（可选增强）：支持 OpenAI 兼容 `/embeddings` 或本地 Ollama `/v1/embeddings`，向量缓存在 localStorage；
 * - 统一输出：
 *   1. `findRelatedCards`：静默上下文联想（共享概念词、已链状态、潜在冲突/互补提示）；
 *   2. `hybridSearchCards`：BM25 + 语义向量 RRF（Reciprocal Rank Fusion）融合检索。
 */

import { extractDocCardRefsCached, getDbIndex } from '@/domain/dbIndex';
import { searchIndexedCards, tokenizeSearchText } from '@/domain/searchIndex';
import { selectCardTags } from '@/domain/selectors';
import { cardLabel, isNoteCard, type AiPrefs, type Card, type CrystalDb } from '@/domain/types';
import type { AiScopeKind, AiWorkspaceContext } from './retrieval';
import { getProviderProfile } from './providers';

export interface EmbeddingVectorRecord {
  cardId: string;
  hash: string;
  model: string;
  vector: number[];
  updatedAt: number;
}

export const VECTOR_CACHE_STORAGE_KEY = 'lumir_vector_cache_v1';
const MAX_CACHED_VECTORS = 1500;
const STOP_TERMS = new Set([
  '的', '了', '和', '是', '在', '我', '有', '与', '对', '及', '或', '将', '为', '把', '被',
  '也', '都', '就', '而', '但', '并', '等', '个', '这', '那', '中', '上', '下', '到', '从',
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'are', 'was', 'were', 'not', 'but',
  'have', 'has', 'had', 'can', 'will', 'all', 'one', 'two', 'into', 'more', 'about',
]);

// ---------------------------------------------------------------------------
// 通用数学与安全工具
// ---------------------------------------------------------------------------

export function computeContentHash(text: string): string {
  // 确定性 FNV-1a 32-bit 哈希（零依赖、浏览器/Node 通用）
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i += 1) {
    const va = a[i];
    const vb = b[i];
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function cardPlainForEmbedding(card: Card): string {
  const title = cardLabel(card);
  const tags = selectCardTags(card).join(' ');
  const body = isNoteCard(card)
    ? card.payload.text || ''
    : `${card.payload.prompt ?? ''} ${(card.payload.customConfig?.items ?? []).map((i) => i.name).join(' ')}`;
  return `${title}\n${tags}\n${body}`.trim().slice(0, 6000);
}

function isBlockedMetadataHost(hostname: string): boolean {
  const clean = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (clean === 'metadata.google.internal' || clean === 'metadata.goog') return true;
  if (clean === '169.254.169.254' || clean.startsWith('169.254.')) return true;
  if (clean === 'fd00:ec2::254' || clean.startsWith('fe80:')) return true;
  if (clean.startsWith('::ffff:169.254.')) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Tier 1：离线 TF-IDF 稀疏概念向量（WeakMap 按 db 引用缓存）
// ---------------------------------------------------------------------------

export interface LocalSemanticIndex {
  vectors: Map<string, Map<string, number>>;
  norms: Map<string, number>;
  idf: Map<string, number>;
}

const localSemanticCache = new WeakMap<CrystalDb, LocalSemanticIndex>();

function extractWeightedTermCounts(title: string, tags: readonly string[], body: string): Map<string, number> {
  const counts = new Map<string, number>();
  const addTokens = (text: string, weight: number) => {
    const tokens = tokenizeSearchText(text);
    for (const raw of tokens) {
      const tok = raw.trim().toLowerCase();
      if (tok.length < 2 || STOP_TERMS.has(tok)) continue;
      if (/^\d+$/.test(tok)) continue;
      counts.set(tok, (counts.get(tok) ?? 0) + weight);
    }
  };
  addTokens(title, 2.2);
  if (tags.length > 0) addTokens(tags.join(' '), 1.8);
  addTokens(body.slice(0, 3500), 1.0);
  return counts;
}

export function buildLocalSemanticVectors(db: CrystalDb): LocalSemanticIndex {
  const cached = localSemanticCache.get(db);
  if (cached) return cached;

  const active = db.cards.filter((c) => c.triageStatus !== 'trashed');
  const rawDocs = new Map<string, Map<string, number>>();
  const df = new Map<string, number>();

  for (const card of active) {
    const title = cardLabel(card);
    const tags = selectCardTags(card);
    const body = isNoteCard(card) ? card.payload.text || '' : card.payload.title || '';
    const tf = extractWeightedTermCounts(title, tags, body);
    rawDocs.set(card.id, tf);
    for (const term of tf.keys()) {
      df.set(term, (df.get(term) ?? 0) + 1);
    }
  }

  const N = Math.max(1, active.length);
  const idf = new Map<string, number>();
  for (const [term, count] of df.entries()) {
    idf.set(term, Math.log((N + 1) / (count + 1)) + 1);
  }

  const vectors = new Map<string, Map<string, number>>();
  const norms = new Map<string, number>();
  for (const [cardId, tf] of rawDocs.entries()) {
    const vec = new Map<string, number>();
    let sq = 0;
    for (const [term, weight] of tf.entries()) {
      const val = (1 + Math.log(weight)) * (idf.get(term) ?? 1);
      vec.set(term, val);
      sq += val * val;
    }
    vectors.set(cardId, vec);
    norms.set(cardId, Math.sqrt(sq));
  }

  const index: LocalSemanticIndex = { vectors, norms, idf };
  localSemanticCache.set(db, index);
  return index;
}

export function localSparseCosine(
  vecA: Map<string, number>,
  vecB: Map<string, number>,
  normA?: number,
  normB?: number,
): number {
  if (vecA.size === 0 || vecB.size === 0) return 0;
  const [small, large] = vecA.size <= vecB.size ? [vecA, vecB] : [vecB, vecA];
  let dot = 0;
  for (const [term, val] of small.entries()) {
    const other = large.get(term);
    if (other !== undefined) dot += val * other;
  }
  if (dot === 0) return 0;
  const nA = normA ?? Math.sqrt([...vecA.values()].reduce((s, v) => s + v * v, 0));
  const nB = normB ?? Math.sqrt([...vecB.values()].reduce((s, v) => s + v * v, 0));
  if (nA === 0 || nB === 0) return 0;
  return dot / (nA * nB);
}

export function sharedConceptTerms(
  vecA: Map<string, number>,
  vecB: Map<string, number>,
  limit = 3,
): string[] {
  const scored: Array<{ term: string; score: number }> = [];
  const [small, large] = vecA.size <= vecB.size ? [vecA, vecB] : [vecB, vecA];
  for (const [term, val] of small.entries()) {
    const other = large.get(term);
    if (other !== undefined) {
      scored.push({ term, score: val * other });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((s) => s.term);
}

// ---------------------------------------------------------------------------
// Tier 2：可选远程 / 本地 Ollama Embedding API + localStorage 缓存
// ---------------------------------------------------------------------------

export interface ResolvedEmbeddingEndpoint {
  url: string;
  model: string;
  apiKey: string;
}

export function resolveEmbeddingEndpoint(settings: AiPrefs | undefined): ResolvedEmbeddingEndpoint | null {
  if (!settings || !settings.embeddingEnabled) return null;

  const customBase = settings.embeddingBaseUrl?.trim() ?? '';
  let rawBase = customBase;
  let apiKey = '';
  let defaultModel = 'text-embedding-3-small';

  if (settings.mode === 'ollama') {
    const prof = getProviderProfile(settings, 'ollama');
    if (!rawBase) rawBase = prof.baseUrl?.trim() || 'http://127.0.0.1:11434/v1';
    apiKey = prof.apiKey?.trim() || '';
    defaultModel = 'nomic-embed-text';
  } else if (settings.mode === 'openai') {
    const prof = getProviderProfile(settings, 'openai');
    if (!rawBase) rawBase = prof.baseUrl?.trim() || 'https://api.openai.com/v1';
    apiKey = prof.apiKey?.trim() || '';
    defaultModel = 'text-embedding-3-small';
  } else if (customBase) {
    if (settings.mode !== 'local') {
      apiKey = getProviderProfile(settings, settings.mode).apiKey?.trim() || '';
    }
    defaultModel = 'text-embedding-3-small';
  } else {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(rawBase);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (isBlockedMetadataHost(parsed.hostname)) return null;

  // 非本机回环地址且无 API Key 时不发请求
  const host = parsed.hostname.toLowerCase();
  const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  if (!isLoopback && !apiKey) return null;

  const cleanedPath = parsed.pathname.replace(/\/+$/, '');
  const endpointPath = cleanedPath.endsWith('/embeddings')
    ? cleanedPath
    : cleanedPath.endsWith('/v1')
      ? `${cleanedPath}/embeddings`
      : `${cleanedPath}/v1/embeddings`;
  parsed.pathname = endpointPath;

  const model = settings.embeddingModel?.trim() || defaultModel;
  return { url: parsed.toString(), model, apiKey };
}

function getSafeStorage(storage?: Storage): Storage | undefined {
  if (storage) return storage;
  if (typeof window === 'undefined') return undefined;
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

let memoryVectorCache: Record<string, EmbeddingVectorRecord> = {};

export function loadVectorCache(storage?: Storage): Record<string, EmbeddingVectorRecord> {
  const store = getSafeStorage(storage);
  if (!store) return { ...memoryVectorCache };
  try {
    const raw = store.getItem(VECTOR_CACHE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, EmbeddingVectorRecord>;
  } catch {
    return {};
  }
}

export function saveVectorCache(
  cache: Record<string, EmbeddingVectorRecord>,
  storage?: Storage,
): void {
  const entries = Object.entries(cache)
    .sort((a, b) => (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0))
    .slice(0, MAX_CACHED_VECTORS);
  const trimmed = Object.fromEntries(entries);
  memoryVectorCache = trimmed;

  const store = getSafeStorage(storage);
  if (!store) return;
  let keep = entries.length;
  while (keep >= 0) {
    try {
      store.setItem(
        VECTOR_CACHE_STORAGE_KEY,
        JSON.stringify(Object.fromEntries(entries.slice(0, keep))),
      );
      return;
    } catch {
      if (keep <= 10) return;
      keep = Math.floor(keep * 0.7);
    }
  }
}

export function getCachedCardVector(
  cardId: string,
  model?: string,
  storage?: Storage,
): EmbeddingVectorRecord | null {
  const cache = loadVectorCache(storage);
  const rec = cache[cardId];
  if (!rec || !Array.isArray(rec.vector) || rec.vector.length === 0) return null;
  if (model && rec.model !== model) return null;
  return rec;
}

export async function fetchEmbeddings(
  texts: string[],
  settings: AiPrefs,
  opts: { fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<{ vectors: number[][]; model: string }> {
  const endpoint = resolveEmbeddingEndpoint(settings);
  if (!endpoint) {
    throw new Error('尚未配置有效的 Embedding 接口（需开启语义向量并提供 OpenAI / Ollama / 自定义兼容地址）');
  }
  const fetchFn = opts.fetchImpl ?? globalThis.fetch;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (endpoint.apiKey) headers.Authorization = `Bearer ${endpoint.apiKey}`;

  const response = await fetchFn(endpoint.url, {
    method: 'POST',
    headers,
    signal: opts.signal,
    body: JSON.stringify({
      model: endpoint.model,
      input: texts.map((t) => t.slice(0, 4000)),
    }),
  });
  if (!response.ok) {
    throw new Error(`Embedding 请求失败（HTTP ${response.status}）`);
  }
  const json = (await response.json()) as {
    data?: Array<{ embedding?: number[]; index?: number }>;
    model?: string;
  };
  if (!Array.isArray(json.data)) {
    throw new Error('Embedding 响应格式无效');
  }
  const sorted = [...json.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  const vectors = sorted.map((item) => (Array.isArray(item.embedding) ? item.embedding : []));
  return { vectors, model: json.model || endpoint.model };
}

export interface VectorIndexStats {
  totalCards: number;
  indexedCards: number;
  staleCards: number;
  model: string | null;
  ready: boolean;
}

export function getVectorIndexStats(
  db: CrystalDb,
  settings: AiPrefs | undefined,
  storage?: Storage,
): VectorIndexStats {
  const endpoint = resolveEmbeddingEndpoint(settings);
  const active = db.cards.filter((c) => c.triageStatus !== 'trashed');
  if (!endpoint) {
    return { totalCards: active.length, indexedCards: 0, staleCards: active.length, model: null, ready: false };
  }
  const cache = loadVectorCache(storage);
  let indexedCards = 0;
  let staleCards = 0;
  for (const card of active) {
    const rec = cache[card.id];
    if (!rec || rec.model !== endpoint.model) {
      staleCards += 1;
      continue;
    }
    const hash = computeContentHash(cardPlainForEmbedding(card));
    if (rec.hash === hash) indexedCards += 1;
    else staleCards += 1;
  }
  return {
    totalCards: active.length,
    indexedCards,
    staleCards,
    model: endpoint.model,
    ready: true,
  };
}

export async function indexCardsEmbeddings(
  db: CrystalDb,
  settings: AiPrefs,
  opts: {
    onProgress?: (done: number, total: number) => void;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
    storage?: Storage;
    batchSize?: number;
  } = {},
): Promise<{ indexed: number; skipped: number; model: string }> {
  const endpoint = resolveEmbeddingEndpoint(settings);
  if (!endpoint) {
    throw new Error('请先开启语义向量并配置 OpenAI / Ollama / 兼容接口');
  }
  const active = db.cards.filter((c) => c.triageStatus !== 'trashed');
  const cache = loadVectorCache(opts.storage);
  const pending: Array<{ cardId: string; hash: string; text: string }> = [];
  let skipped = 0;

  for (const card of active) {
    const text = cardPlainForEmbedding(card);
    if (!text) {
      skipped += 1;
      continue;
    }
    const hash = computeContentHash(text);
    const existing = cache[card.id];
    if (existing && existing.model === endpoint.model && existing.hash === hash) {
      skipped += 1;
      continue;
    }
    pending.push({ cardId: card.id, hash, text });
  }

  const batchSize = Math.max(1, Math.min(64, opts.batchSize ?? 16));
  let done = 0;
  for (let i = 0; i < pending.length; i += batchSize) {
    if (opts.signal?.aborted) break;
    const chunk = pending.slice(i, i + batchSize);
    const res = await fetchEmbeddings(
      chunk.map((c) => c.text),
      settings,
      { fetchImpl: opts.fetchImpl, signal: opts.signal },
    );
    const now = Date.now();
    for (let j = 0; j < chunk.length; j += 1) {
      const vec = res.vectors[j];
      if (!vec || vec.length === 0) continue;
      cache[chunk[j].cardId] = {
        cardId: chunk[j].cardId,
        hash: chunk[j].hash,
        model: endpoint.model,
        vector: vec,
        updatedAt: now,
      };
    }
    done += chunk.length;
    opts.onProgress?.(done, pending.length);
  }

  saveVectorCache(cache, opts.storage);
  return { indexed: done, skipped, model: endpoint.model };
}

// ---------------------------------------------------------------------------
// 静默上下文联想（Ambient Context） & 混合 RRF 检索
// ---------------------------------------------------------------------------

export interface RelatedCardHit {
  card: Card;
  score: number;
  sharedTerms: string[];
  alreadyLinked: boolean;
  mode: 'neural' | 'local_semantic';
  contrastHint?: string;
}

const CON_MARKERS = /(缺点|风险|局限|瓶颈|问题|反对|弊端|不适用|警告|pitfall|risk|con|drawback|limitation)/i;
const PRO_MARKERS = /(优势|方案|建议|结论|解决|突破|推荐|好处|收益|pro|benefit|solution|recommend)/i;

function detectContrastHint(source: Card, candidate: Card, score: number): string | undefined {
  if (score < 0.28) return undefined;
  const srcText = isNoteCard(source) ? source.payload.text : source.payload.title;
  const dstText = isNoteCard(candidate) ? candidate.payload.text : candidate.payload.title;
  const srcCon = CON_MARKERS.test(srcText);
  const srcPro = PRO_MARKERS.test(srcText);
  const dstCon = CON_MARKERS.test(dstText);
  const dstPro = PRO_MARKERS.test(dstText);
  if ((srcPro && !srcCon && dstCon && !dstPro) || (srcCon && !srcPro && dstPro && !dstCon)) {
    return '视角互补/潜在对照';
  }
  if (source.libraryId !== candidate.libraryId && score >= 0.42) {
    return '跨库强关联';
  }
  return undefined;
}

export function findRelatedCards(
  db: CrystalDb,
  sourceCardId: string,
  opts: {
    limit?: number;
    minScore?: number;
    settings?: AiPrefs;
    storage?: Storage;
  } = {},
): RelatedCardHit[] {
  const limit = opts.limit ?? 6;
  const minScore = opts.minScore ?? 0.14;
  const idx = getDbIndex(db);
  const source = idx.cardsById.get(sourceCardId);
  if (!source || source.triageStatus === 'trashed') return [];

  const localIdx = buildLocalSemanticVectors(db);
  const srcVec = localIdx.vectors.get(sourceCardId);
  const srcNorm = localIdx.norms.get(sourceCardId);

  const endpoint = resolveEmbeddingEndpoint(opts.settings);
  const vectorCache = endpoint ? loadVectorCache(opts.storage) : null;
  const srcNeural =
    vectorCache && endpoint
      ? vectorCache[sourceCardId]?.model === endpoint.model
        ? vectorCache[sourceCardId].vector
        : null
      : null;

  // 构建已链接集合（出链 + 反链）
  const linkedIds = new Set<string>();
  const backlinks = idx.getBacklinksMap().get(sourceCardId);
  if (backlinks) {
    for (const entry of backlinks) linkedIds.add(entry.sourceCard.id);
  }
  if (isNoteCard(source)) {
    for (const ref of extractDocCardRefsCached(source.payload.doc)) {
      linkedIds.add(ref.cardId);
    }
  }

  const hits: RelatedCardHit[] = [];
  for (const candidate of db.cards) {
    if (candidate.id === sourceCardId || candidate.triageStatus === 'trashed') continue;
    const dstVec = localIdx.vectors.get(candidate.id);
    const localSim =
      srcVec && dstVec
        ? localSparseCosine(srcVec, dstVec, srcNorm, localIdx.norms.get(candidate.id))
        : 0;

    let finalScore = localSim;
    let mode: 'neural' | 'local_semantic' = 'local_semantic';

    if (srcNeural && vectorCache && endpoint) {
      const rec = vectorCache[candidate.id];
      if (rec && rec.model === endpoint.model) {
        const neuralSim = Math.max(0, cosineSimilarity(srcNeural, rec.vector));
        finalScore = neuralSim * 0.65 + localSim * 0.35;
        mode = 'neural';
      }
    }

    if (finalScore < minScore) continue;
    const shared = srcVec && dstVec ? sharedConceptTerms(srcVec, dstVec, 3) : [];
    const contrastHint = detectContrastHint(source, candidate, finalScore);

    hits.push({
      card: candidate,
      score: Math.round(finalScore * 1000) / 1000,
      sharedTerms: shared,
      alreadyLinked: linkedIds.has(candidate.id),
      mode,
      ...(contrastHint ? { contrastHint } : {}),
    });
  }

  hits.sort((a, b) => b.score - a.score);
  return hits.slice(0, limit);
}

export interface HybridSearchHit {
  card: Card;
  score: number;
  lexicalScore: number;
  semanticScore: number;
  title: string;
  snippet: string;
  mode: 'hybrid' | 'lexical' | 'semantic';
}

export function hybridSearchCards(
  db: CrystalDb,
  query: string,
  opts: {
    allowedCardIds?: Set<string> | null;
    libraryId?: string | null;
    folderId?: string | null;
    tag?: string | null;
    limit?: number;
    queryVector?: readonly number[];
    settings?: AiPrefs;
    storage?: Storage;
  } = {},
): HybridSearchHit[] {
  const trimmed = query.trim();
  const limit = Math.min(30, Math.max(1, opts.limit ?? 10));
  if (!trimmed) return [];

  const RRF_K = 60;
  const idx = getDbIndex(db);
  const bm25Hits = searchIndexedCards(db, trimmed, {
    allowedCardIds: opts.allowedCardIds ?? null,
    libraryId: opts.libraryId ?? null,
    folderId: opts.folderId ?? null,
    tag: opts.tag ?? null,
    limit: Math.max(limit * 2, 20),
    allowSubstringFallback: false,
  });

  const localIdx = buildLocalSemanticVectors(db);
  const queryTf = extractWeightedTermCounts(trimmed, [], trimmed);
  const queryVec = new Map<string, number>();
  let qSq = 0;
  for (const [term, w] of queryTf.entries()) {
    const val = (1 + Math.log(w)) * (localIdx.idf.get(term) ?? 1);
    queryVec.set(term, val);
    qSq += val * val;
  }
  const qNorm = Math.sqrt(qSq);

  const endpoint = resolveEmbeddingEndpoint(opts.settings);
  const vectorCache = opts.queryVector && endpoint ? loadVectorCache(opts.storage) : null;

  const semanticRanked: Array<{ cardId: string; score: number }> = [];
  for (const card of db.cards) {
    if (card.triageStatus === 'trashed') continue;
    if (opts.allowedCardIds && !opts.allowedCardIds.has(card.id)) continue;
    if (opts.libraryId && card.libraryId !== opts.libraryId) continue;
    if (opts.folderId && card.folderId !== opts.folderId) continue;
    if (opts.tag) {
      const targetTag = opts.tag.replace(/^#/, '').toLowerCase();
      if (!selectCardTags(card).some((t) => t.toLowerCase() === targetTag || t.toLowerCase().startsWith(`${targetTag}/`))) {
        continue;
      }
    }

    const docVec = localIdx.vectors.get(card.id);
    const localSim = docVec ? localSparseCosine(queryVec, docVec, qNorm, localIdx.norms.get(card.id)) : 0;

    let sim = localSim;
    if (opts.queryVector && vectorCache && endpoint) {
      const rec = vectorCache[card.id];
      if (rec && rec.model === endpoint.model) {
        const neuralSim = Math.max(0, cosineSimilarity(opts.queryVector, rec.vector));
        sim = neuralSim * 0.65 + localSim * 0.35;
      }
    }
    if (sim > 0.08) {
      semanticRanked.push({ cardId: card.id, score: sim });
    }
  }
  semanticRanked.sort((a, b) => b.score - a.score);

  const merged = new Map<
    string,
    { card: Card; rrf: number; lexicalScore: number; semanticScore: number; snippet: string }
  >();

  bm25Hits.forEach((hit, rank) => {
    const id = hit.record.card.id;
    merged.set(id, {
      card: hit.record.card,
      rrf: 1 / (RRF_K + rank + 1),
      lexicalScore: hit.score,
      semanticScore: 0,
      snippet: hit.snippet,
    });
  });

  semanticRanked.slice(0, Math.max(limit * 2, 20)).forEach((hit, rank) => {
    const existing = merged.get(hit.cardId);
    const boost = 0.85 / (RRF_K + rank + 1);
    if (existing) {
      existing.rrf += boost;
      existing.semanticScore = hit.score;
    } else {
      const card = idx.cardsById.get(hit.cardId);
      if (!card) return;
      const body = isNoteCard(card) ? card.payload.text.replace(/\s+/g, ' ').trim() : card.payload.title;
      merged.set(hit.cardId, {
        card,
        rrf: boost,
        lexicalScore: 0,
        semanticScore: hit.score,
        snippet: body.slice(0, 140),
      });
    }
  });

  return [...merged.values()]
    .sort((a, b) => b.rrf - a.rrf)
    .slice(0, limit)
    .map((item) => ({
      card: item.card,
      score: Math.round(item.rrf * 10000) / 10000,
      lexicalScore: item.lexicalScore,
      semanticScore: Math.round(item.semanticScore * 1000) / 1000,
      title: cardLabel(item.card),
      snippet: item.snippet,
      mode:
        item.lexicalScore > 0 && item.semanticScore > 0
          ? 'hybrid'
          : item.lexicalScore > 0
            ? 'lexical'
            : 'semantic',
    }));
}
