/**
 * 内存仓储：单元测试、以及 IndexedDB 不可用时的降级实现。
 * 用 structuredClone 隔离，避免测试之间互相污染（也模拟真实存储的序列化语义）。
 */

import type { CrystalDb } from '@lumir/core/domain/types';
import { IndexedDbAssetStore, MemoryAssetStore, setAssetStore } from '@lumir/core/data/assets';
import type { CrystalRepository } from '@lumir/core/data/repository';

function clone<T>(value: T): T {
  if (typeof structuredClone === 'function') return structuredClone(value);
  return JSON.parse(JSON.stringify(value)) as T;
}

export class MemoryRepository implements CrystalRepository {
  readonly kind = 'memory' as const;

  private snapshot: CrystalDb | null = null;

  constructor(initial: CrystalDb | null = null) {
    this.snapshot = initial ? clone(initial) : null;
  }

  async init(): Promise<void> {
    // 内存实现无需初始化
  }

  async loadAll(): Promise<CrystalDb | null> {
    return this.snapshot ? clone(this.snapshot) : null;
  }

  async replaceAll(db: CrystalDb): Promise<void> {
    this.snapshot = clone(db);
  }

  async clear(): Promise<void> {
    this.snapshot = null;
  }
}

/** 浏览器 / 移动端统一入口：优先 IndexedDB，失败回退内存并给出原因。 */
export async function createRepository(): Promise<{
  repository: CrystalRepository;
  fallbackReason: string | null;
  vaultPath: string | null;
}> {
  try {
    const { IndexedDbRepository } = await import('@lumir/core/data/idb');
    const repository = new IndexedDbRepository();
    await repository.init();
    setAssetStore(new IndexedDbAssetStore());
    return { repository, fallbackReason: null, vaultPath: null };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    setAssetStore(new MemoryAssetStore());
    return { repository: new MemoryRepository(), fallbackReason: reason, vaultPath: null };
  }
}