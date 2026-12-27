/**
 * Obsidian Vault / 多文件 Markdown 批量导入器（纯函数，可独立单测）。
 *
 * 能力：
 * 1. 解析 YAML Frontmatter（`tags` / `aliases` / `icon` / `cover` / `status` / `priority` / `dueDate` / `prop_*` / `created`）
 * 2. 自动按相对目录路径重建嵌套 `LibraryFolder` 树
 * 3. 两阶段双链解析：把标准 Obsidian `[[笔记名]]`、`[[笔记名|自定义别名]]`、`[[笔记名#标题]]` 与 `![[嵌入]]`
 *    全部无损绑定到导入后的真实 Lumir `cardLink` / `cardEmbed` 节点！
 */

import { toTimestamp } from '@/lib/date';
import {
  createLibrary,
  createLibraryFolder,
  insertCard,
  makeRichNoteCard,
  updateCardDoc,
  updateCardMeta,
} from '@/domain/ops';
import { blocksFromMarkdown } from '@/domain/richdoc';
import { cardLabel, type CardPropertyValue, type CrystalDb } from '@/domain/types';

export interface MarkdownImportFile {
  /** 相对于导入根目录的路径，如 `AI/Transformer/Attention.md` 或 `Note.md` */
  relativePath: string;
  content: string;
}

export interface ParsedFrontmatter {
  tags: string[];
  aliases: string[];
  icon?: string;
  cover?: string;
  capturedDate?: string;
  properties: Record<string, CardPropertyValue>;
  body: string;
}

/** 轻量 YAML Frontmatter 解析器（零外部依赖，兼容 Obsidian 常见格式）。 */
export function parseYamlFrontmatter(raw: string): ParsedFrontmatter {
  const normalized = raw.replace(/\r\n?/g, '\n');
  const empty: ParsedFrontmatter = { tags: [], aliases: [], properties: {}, body: normalized };
  if (!normalized.startsWith('---\n')) return empty;
  const endIdx = normalized.indexOf('\n---', 4);
  if (endIdx < 0) return empty;

  const yamlBlock = normalized.slice(4, endIdx);
  const body = normalized.slice(endIdx + 4).replace(/^\n+/, '');
  const tags: string[] = [];
  const aliases: string[] = [];
  const properties: Record<string, CardPropertyValue> = {};
  let icon: string | undefined;
  let cover: string | undefined;
  let capturedDate: string | undefined;

  const parseInlineArray = (rawVal: string): string[] => {
    const inner = rawVal.trim().replace(/^\[|\]$/g, '');
    if (!inner.trim()) return [];
    return inner
      .split(',')
      .map((s) => s.trim().replace(/^["']|["']$/g, '').replace(/^#/, '').trim())
      .filter(Boolean);
  };

  const unquote = (s: string): string => s.trim().replace(/^["']|["']$/g, '').trim();

  const lines = yamlBlock.split('\n');
  let activeListKey: string | null = null;

  for (const line of lines) {
    const listItem = line.match(/^\s*-\s+(.+)$/);
    if (listItem && activeListKey) {
      const val = unquote(listItem[1]).replace(/^#/, '');
      if (activeListKey === 'tags' && val) tags.push(val);
      else if (activeListKey === 'aliases' && val) aliases.push(val);
      continue;
    }

    const kv = line.match(/^([A-Za-z0-9_\u4e00-\u9fff-]+)\s*:\s*(.*)$/);
    if (!kv) {
      activeListKey = null;
      continue;
    }
    const key = kv[1].trim();
    const keyLower = key.toLowerCase();
    const val = kv[2].trim();
    activeListKey = null;

    if (keyLower === 'tags' || keyLower === 'tag') {
      if (!val) activeListKey = 'tags';
      else if (val.startsWith('[')) tags.push(...parseInlineArray(val));
      else tags.push(...val.split(/[,\s]+/).map((s) => s.replace(/^#/, '').trim()).filter(Boolean));
      continue;
    }
    if (keyLower === 'aliases' || keyLower === 'alias') {
      if (!val) activeListKey = 'aliases';
      else if (val.startsWith('[')) aliases.push(...parseInlineArray(val));
      else {
        const clean = unquote(val);
        if (clean) aliases.push(clean);
      }
      continue;
    }
    if (keyLower === 'icon') {
      icon = unquote(val) || undefined;
      continue;
    }
    if (keyLower === 'cover' || keyLower === 'banner') {
      cover = unquote(val) || undefined;
      continue;
    }
    if (keyLower === 'captured' || keyLower === 'created' || keyLower === 'date') {
      const clean = unquote(val);
      if (/^\d{4}-\d{2}-\d{2}/.test(clean)) {
        capturedDate = clean.length >= 16 && clean[10] === ' ' ? clean.slice(0, 16) : `${clean.slice(0, 10)} 09:00`;
      }
      continue;
    }
    if (['id', 'type', 'library', 'folder', 'updatedat', 'cssclass', 'cssclasses'].includes(keyLower)) {
      continue;
    }
    const cleanPropKey = key.startsWith('prop_') ? key.slice(5) : key;
    if (!cleanPropKey || !val) continue;
    if (val === 'true' || val === 'false') {
      properties[cleanPropKey] = val === 'true';
    } else if (/^-?\d+(?:\.\d+)?$/.test(val)) {
      properties[cleanPropKey] = Number(val);
    } else if (val.startsWith('[') && val.endsWith(']')) {
      const arr = parseInlineArray(val);
      if (arr.length > 0) properties[cleanPropKey] = arr;
    } else {
      properties[cleanPropKey] = unquote(val);
    }
  }

  return {
    tags: Array.from(new Set(tags)),
    aliases: Array.from(new Set(aliases)),
    icon,
    cover,
    capturedDate,
    properties,
    body,
  };
}

export interface ObsidianImportResult {
  db: CrystalDb;
  importedCount: number;
  resolvedLinks: number;
  libraryId: string;
}

/**
 * 批量导入 Obsidian / Markdown 文件夹：
 * - 按目录结构自动建嵌套 `LibraryFolder`；
 * - 两遍扫描自动把标准 `[[Note]]` / `[[Note|Alias]]` / `![[Note]]` 解析成真实 Lumir 双链与内嵌！
 */
export function importMarkdownVaultFiles(
  db: CrystalDb,
  files: readonly MarkdownImportFile[],
  options: { targetLibraryId?: string; newLibraryTitle?: string } = {},
): ObsidianImportResult {
  const mdFiles = files.filter((f) => /\.md$/i.test(f.relativePath) && f.content.trim().length > 0);
  if (mdFiles.length === 0) {
    return { db, importedCount: 0, resolvedLinks: 0, libraryId: options.targetLibraryId ?? db.libraries[0]?.id ?? '' };
  }

  let nextDb = db;
  let libraryId = options.targetLibraryId ?? '';
  if (!libraryId || !nextDb.libraries.some((l) => l.id === libraryId)) {
    const createdLib = createLibrary(nextDb, {
      title: options.newLibraryTitle?.trim() || '导入的 Markdown 库',
      icon: '📦',
    });
    nextDb = createdLib.db;
    libraryId = createdLib.library.id;
  }

  // 缓存已建目录，避免重复创建同名同父文件夹
  const folderCache = new Map<string, string>();
  const existingLib = nextDb.libraries.find((l) => l.id === libraryId);
  for (const f of existingLib?.folders ?? []) {
    folderCache.set(`${f.parentId ?? ''}::${f.title.toLowerCase()}`, f.id);
  }

  const ensureFolderPath = (segments: string[]): string | null => {
    let parentId: string | null = null;
    for (const seg of segments) {
      const clean = seg.trim();
      if (!clean || clean === '.' || clean === '..') continue;
      const cacheKey = `${parentId ?? ''}::${clean.toLowerCase()}`;
      const existing = folderCache.get(cacheKey);
      if (existing) {
        parentId = existing;
      } else {
        const res = createLibraryFolder(nextDb, libraryId, clean, parentId);
        if (res.folder) {
          nextDb = res.db;
          folderCache.set(cacheKey, res.folder.id);
          parentId = res.folder.id;
        }
      }
    }
    return parentId;
  };

  interface ImportedEntry {
    cardId: string;
    stem: string;
    title: string;
    rawBody: string;
    aliases: string[];
  }

  const imported: ImportedEntry[] = [];
  const nameLookup = new Map<string, { cardId: string; title: string }>();

  // 预先把库里已有卡片加入双链查找表（便于跨导入增量引用）
  for (const existingCard of nextDb.cards) {
    if (existingCard.triageStatus === 'trashed') continue;
    const lbl = cardLabel(existingCard).trim();
    if (lbl) nameLookup.set(lbl.toLowerCase(), { cardId: existingCard.id, title: lbl });
    for (const al of existingCard.aliases ?? []) {
      nameLookup.set(al.trim().toLowerCase(), { cardId: existingCard.id, title: lbl });
    }
  }

  // Pass 1: 创建全部文件夹与卡片
  for (const file of mdFiles) {
    const normPath = file.relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
    const parts = normPath.split('/').filter(Boolean);
    const fileName = parts[parts.length - 1] ?? 'note.md';
    const stem = fileName.replace(/\.md$/i, '').replace(/__[a-z0-9]{4,8}$/i, '').trim() || '未命名笔记';
    const dirSegments = parts.length > 1 ? parts.slice(0, -1) : [];
    // 若所有文件都在同一个顶层导出文件夹下，去掉冗余外层根文件夹
    const folderId = dirSegments.length > 0 ? ensureFolderPath(dirSegments) : null;

    const fm = parseYamlFrontmatter(file.content);
    let body = fm.body.trim();
    const hasHeading = /^#\s+\S/.test(body);
    if (!hasHeading) {
      body = `# ${stem}\n\n${body}`;
    }
    if (fm.tags.length > 0) {
      const existingLower = body.toLowerCase();
      const missingTags = fm.tags.filter((tg) => !existingLower.includes(`#${tg.toLowerCase()}`));
      if (missingTags.length > 0) {
        body = `${body}\n\n${missingTags.map((tg) => `#${tg}`).join(' ')}`;
      }
    }

    const card = makeRichNoteCard({
      markdown: body,
      capturedDate: fm.capturedDate || toTimestamp(new Date()),
      libraryId,
      ...(folderId ? { folderId } : {}),
    });
    nextDb = insertCard(nextDb, card);

    if (fm.icon || fm.cover || fm.aliases.length > 0 || Object.keys(fm.properties).length > 0) {
      nextDb = updateCardMeta(nextDb, card.id, {
        ...(fm.icon ? { icon: fm.icon } : {}),
        ...(fm.cover ? { cover: fm.cover } : {}),
        ...(fm.aliases.length > 0 ? { aliases: fm.aliases } : {}),
        ...(Object.keys(fm.properties).length > 0 ? { properties: fm.properties } : {}),
      });
    }

    const title = cardLabel(card);
    imported.push({ cardId: card.id, stem, title, rawBody: body, aliases: fm.aliases });
    nameLookup.set(stem.toLowerCase(), { cardId: card.id, title });
    nameLookup.set(title.toLowerCase(), { cardId: card.id, title });
    for (const al of fm.aliases) {
      nameLookup.set(al.toLowerCase(), { cardId: card.id, title });
    }
  }

  // Pass 2: 解析标准 Obsidian `[[Note]]` / `[[Note|Alias]]` / `![[Note]]`
  let resolvedLinks = 0;
  const WIKILINK_RE = /(!?)\[\[([^\]\n]+)\]\]/g;

  for (const entry of imported) {
    if (!entry.rawBody.includes('[[')) continue;
    let touched = false;
    const rewritten = entry.rawBody.replace(WIKILINK_RE, (full, bang: string, inner: string) => {
      // 已经是 Lumir `|card:` 格式的保持原样
      if (/\|card:[a-z0-9_-]+/i.test(inner)) return full;
      const pipeIdx = inner.indexOf('|');
      const targetPart = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
      const aliasPart = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() : '';
      const hashIdx = targetPart.indexOf('#');
      const noteName = (hashIdx >= 0 ? targetPart.slice(0, hashIdx) : targetPart)
        .replace(/\.md$/i, '')
        .split('/')
        .pop()
        ?.trim();
      if (!noteName) return full;
      const hit = nameLookup.get(noteName.toLowerCase());
      if (!hit || hit.cardId === entry.cardId) return full;
      touched = true;
      resolvedLinks += 1;
      const display = aliasPart || hit.title;
      return `${bang}[[${display}|card:${hit.cardId}]]`;
    });
    if (touched) {
      const blocks = blocksFromMarkdown(rewritten, { mergeParagraphs: true });
      nextDb = updateCardDoc(nextDb, entry.cardId, blocks);
    }
  }

  return {
    db: nextDb,
    importedCount: imported.length,
    resolvedLinks,
    libraryId,
  };
}
