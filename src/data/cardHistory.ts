/**
 * 单卡本地版本快照历史 + 行级 Diff 算法（零后端依赖、配额安全）。
 *
 * - 每张卡最多保留 20 份快照，全局最多追踪 60 张近期活跃卡（LRU 自动淘汰）；
 * - 自动快照（auto）带节流：内容未变跳过；距上次快照 >= 120s 或字数变化 >= 40 字时才记录；
 * - 手动 / AI 改写前 / 恢复前（manual / before_ai / before_restore）立即记录，保障任意误改可一键回溯。
 */

export type CardSnapshotReason = 'auto' | 'manual' | 'before_restore' | 'before_ai';

export interface CardSnapshot {
  id: string;
  cardId: string;
  savedAt: number;
  title: string;
  markdown: string;
  charCount: number;
  reason: CardSnapshotReason;
}

export interface DiffLine {
  kind: 'same' | 'add' | 'del';
  text: string;
}

export const CARD_HISTORY_STORAGE_KEY = 'lumir_card_history_v1';
const MAX_SNAPSHOTS_PER_CARD = 20;
const MAX_TRACKED_CARDS = 60;
const AUTO_THROTTLE_MS = 120_000;
const AUTO_DELTA_CHARS = 40;
const MAX_LCS_LINES = 800;

type HistoryBucket = Record<string, CardSnapshot[]>;

function getSafeStorage(storage?: Storage): Storage | undefined {
  if (storage) return storage;
  if (typeof window === 'undefined') return undefined;
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

function loadAllHistory(storage?: Storage): HistoryBucket {
  const store = getSafeStorage(storage);
  if (!store) return {};
  try {
    const raw = store.getItem(CARD_HISTORY_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as HistoryBucket;
  } catch {
    return {};
  }
}

function persistHistory(bucket: HistoryBucket, storage?: Storage): void {
  const store = getSafeStorage(storage);
  if (!store) return;

  // 按每张卡最新快照时间排序执行 LRU 淘汰
  const entries = Object.entries(bucket)
    .filter(([, list]) => Array.isArray(list) && list.length > 0)
    .sort((a, b) => (b[1][0]?.savedAt ?? 0) - (a[1][0]?.savedAt ?? 0))
    .slice(0, MAX_TRACKED_CARDS);

  let keepCount = entries.length;
  while (keepCount >= 0) {
    const nextBucket: HistoryBucket = {};
    for (let i = 0; i < keepCount; i += 1) {
      nextBucket[entries[i][0]] = entries[i][1].slice(0, MAX_SNAPSHOTS_PER_CARD);
    }
    try {
      store.setItem(CARD_HISTORY_STORAGE_KEY, JSON.stringify(nextBucket));
      return;
    } catch {
      // 配额不足时逐步淘汰最旧的卡片历史，绝不抛错阻塞编辑
      if (keepCount <= 1) {
        if (keepCount === 1) {
          try {
            const single = entries[0][1].slice(0, 5);
            store.setItem(CARD_HISTORY_STORAGE_KEY, JSON.stringify({ [entries[0][0]]: single }));
          } catch {
            // 彻底无空间则静默放弃
          }
        }
        return;
      }
      keepCount = Math.floor(keepCount * 0.7);
    }
  }
}

export function listCardSnapshots(cardId: string, storage?: Storage): CardSnapshot[] {
  const bucket = loadAllHistory(storage);
  const list = bucket[cardId];
  return Array.isArray(list) ? list : [];
}

export interface RecordSnapshotOptions {
  now?: number;
  storage?: Storage;
}

/** 记录一份卡片快照；返回新快照或 null（去重或节流跳过）。 */
export function recordCardSnapshot(
  cardId: string,
  title: string,
  markdown: string,
  reason: CardSnapshotReason,
  opts: RecordSnapshotOptions = {},
): CardSnapshot | null {
  if (!cardId || !markdown.trim()) return null;
  const now = opts.now ?? Date.now();
  const bucket = loadAllHistory(opts.storage);
  const current = Array.isArray(bucket[cardId]) ? bucket[cardId] : [];
  const latest = current[0];

  // 与上一份内容完全一致时跳过
  if (latest && latest.markdown === markdown && latest.title === title) {
    return null;
  }

  // 自动快照节流：未满 2 分钟且篇幅变化不足 40 字则跳过
  if (reason === 'auto' && latest) {
    const elapsed = now - latest.savedAt;
    const delta = Math.abs(markdown.length - latest.markdown.length);
    if (elapsed < AUTO_THROTTLE_MS && delta < AUTO_DELTA_CHARS) {
      return null;
    }
  }

  const snapshot: CardSnapshot = {
    id: `snap_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    cardId,
    savedAt: now,
    title: title.trim() || '未命名卡片',
    markdown,
    charCount: markdown.replace(/\s/g, '').length,
    reason,
  };

  bucket[cardId] = [snapshot, ...current].slice(0, MAX_SNAPSHOTS_PER_CARD);
  persistHistory(bucket, opts.storage);
  return snapshot;
}

export function deleteCardSnapshot(
  cardId: string,
  snapshotId: string,
  storage?: Storage,
): CardSnapshot[] {
  const bucket = loadAllHistory(storage);
  const current = Array.isArray(bucket[cardId]) ? bucket[cardId] : [];
  const next = current.filter((s) => s.id !== snapshotId);
  if (next.length > 0) bucket[cardId] = next;
  else delete bucket[cardId];
  persistHistory(bucket, storage);
  return next;
}

export function clearCardSnapshots(cardId: string, storage?: Storage): void {
  const bucket = loadAllHistory(storage);
  if (!(cardId in bucket)) return;
  delete bucket[cardId];
  persistHistory(bucket, storage);
}

/**
 * 行级差异对比（LCS 算法，针对超长文档自动切换 O(N) 首尾裁剪回退）。
 */
export function computeLineDiff(oldText: string, newText: string): DiffLine[] {
  if (oldText === newText) {
    return oldText ? oldText.split('\n').map((text) => ({ kind: 'same' as const, text })) : [];
  }
  const a = oldText ? oldText.split('\n') : [];
  const b = newText ? newText.split('\n') : [];

  // 先剥离公共前缀与公共后缀，显著缩小 LCS 矩阵规模
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const head: DiffLine[] = a.slice(0, prefix).map((text) => ({ kind: 'same', text }));
  const tail: DiffLine[] = a.slice(a.length - suffix).map((text) => ({ kind: 'same', text }));
  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);

  if (midA.length === 0 && midB.length === 0) return head;
  if (midA.length === 0) {
    return [...head, ...midB.map((text) => ({ kind: 'add' as const, text })), ...tail];
  }
  if (midB.length === 0) {
    return [...head, ...midA.map((text) => ({ kind: 'del' as const, text })), ...tail];
  }

  // 超大文档安全回退（O(N) 块 diff）
  if (midA.length > MAX_LCS_LINES || midB.length > MAX_LCS_LINES || midA.length * midB.length > 250_000) {
    return [
      ...head,
      ...midA.map((text) => ({ kind: 'del' as const, text })),
      ...midB.map((text) => ({ kind: 'add' as const, text })),
      ...tail,
    ];
  }

  const m = midA.length;
  const n = midB.length;
  const stride = n + 1;
  const dp = new Int32Array((m + 1) * stride);
  for (let i = m - 1; i >= 0; i -= 1) {
    const rowOff = i * stride;
    const nextRowOff = (i + 1) * stride;
    for (let j = n - 1; j >= 0; j -= 1) {
      if (midA[i] === midB[j]) {
        dp[rowOff + j] = dp[nextRowOff + j + 1] + 1;
      } else {
        const down = dp[nextRowOff + j];
        const right = dp[rowOff + j + 1];
        dp[rowOff + j] = down >= right ? down : right;
      }
    }
  }

  const middle: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (midA[i] === midB[j]) {
      middle.push({ kind: 'same', text: midA[i] });
      i += 1;
      j += 1;
    } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
      middle.push({ kind: 'del', text: midA[i] });
      i += 1;
    } else {
      middle.push({ kind: 'add', text: midB[j] });
      j += 1;
    }
  }
  while (i < m) {
    middle.push({ kind: 'del', text: midA[i] });
    i += 1;
  }
  while (j < n) {
    middle.push({ kind: 'add', text: midB[j] });
    j += 1;
  }

  return [...head, ...middle, ...tail];
}
