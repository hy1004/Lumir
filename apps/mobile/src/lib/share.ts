/**
 * 分享 / 导出 / 导入工具（v3.2 · item 7）。
 *
 * 这一层只放**纯函数与浏览器能力封装**，不放 React：
 * - 文本投影：卡片 / 视图 / 主库 → 可读的 Markdown、大纲、子集 JSON；
 * - 文件出口：原生壳（Capacitor）走 Filesystem + Share 插件；Web 走 Blob 下载 / Web Share；
 * - 图片出口：Canvas 2D 画分享卡（1080 宽暖纸底 PNG，标题 + 摘要 + 时间 + Lumir 水印）；
 * - 打印：Web 注入一次性 `@media print` 样式；原生壳导出独立可打印 HTML（再另存 PDF）。
 *
 * 为什么导出内容单独算：ShareSheet 只负责"按 scope 给按钮"，格式细节（导图缩进 /
 * 白板分区 / 看板列 / 交互卡摘要）都在这里，方便测试与以后换入口复用。
 *
 * 为什么要有原生分支：Capacitor Android WebView 里 `<a download>` 常静默失败、
 * `navigator.share` 不存在、`window.print()` 不可用。原生插件（Filesystem 写 Cache +
 * Share 系统分享）才是唯一可靠出口，所以下面用**懒加载**引入插件——Web 用户不会多下载。
 */

import { Capacitor } from '@capacitor/core';
import { writeClipboard } from '@lumir/core/lib/clipboard';
import type { Card } from '@lumir/core/domain/types';

// ---------------------------------------------------------------------------
// 通用小工具
// ---------------------------------------------------------------------------

/** 分享 / 导出的结果：UI 用它决定 toast 文案。 */
export type ShareOutcome = 'shared' | 'copied' | 'downloaded' | 'cancelled' | 'failed';

/** 实际走通的通道（native-share = Capacitor Share 插件；web-share = navigator.share）。 */
export type ShareVia = 'native-share' | 'web-share' | 'download' | 'copy' | 'none';

/** 分享 / 导出结果：outcome 语义保持不变，额外带 via 与真实失败原因（供 toast 用）。 */
export interface ShareResult {
  outcome: ShareOutcome;
  via: ShareVia;
  error?: string;
}

/** UI 用能力表：原生壳 files/text=true、downloads/print=false（WebView 下载/打印不可靠）。 */
export interface ShareCapabilities {
  native: boolean;
  share: boolean;
  files: boolean;
  text: boolean;
  downloads: boolean;
  print: boolean;
}

/** 是否 Capacitor 原生壳：统一用 @capacitor/core 判断，和 main.tsx / App.tsx 口径一致。 */
export function isNativeRuntime(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function shareCapabilities(): ShareCapabilities {
  const native = isNativeRuntime();
  const webShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  return {
    native,
    share: native || webShare,
    files: native || webShare,
    text: native || webShare,
    downloads: !native,
    print: !native,
  };
}

import {
  cardTitleAndBody,
  cardTitleOf,
  interactiveCardSummary,
  sanitizeFileName,
  timestampOf,
} from '@lumir/core/lib/shareFormat';

export * from '@lumir/core/lib/shareFormat';

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    // 立刻 revoke 在部分浏览器会中断下载：延迟回收（与 store.exportData 相同做法）
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

/** Blob 下载（供 JSON 包等二进制场景复用）。 */
export function downloadFile(blob: Blob, filename: string): void {
  downloadBlob(blob, filename);
}

/** 文本下载；抛错交给调用方决定是否退回系统分享。 */
export function downloadText(text: string, filename: string, mime = 'text/plain;charset=utf-8'): void {
  downloadBlob(new Blob([text], { type: mime }), filename);
}

/** 把各种 reject（CapacitorException / Error / 字符串）收敛成一句人话。 */
function describeError(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message) return message;
  }
  if (typeof error === 'string' && error) return error;
  return '未知错误';
}

const NATIVE_SHARE_DIR = 'lumir-share';

/** Blob → base64：Filesystem 不传 encoding 时要求 data 是 base64。 */
function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error('读取文件失败'));
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.readAsDataURL(blob);
  });
}

/**
 * 原生壳：把数据写进 Cache 目录，再调系统分享。
 *
 * 为什么是 Cache：分享用的临时文件不需要长期保存，系统清理反而正好；
 * `recursive: true` 自动建 `crystal-share/` 目录。插件用动态 import：
 * Web 用户永远不下载这两个 chunk。
 */
async function shareFileNatively(
  data: Blob | string,
  filename: string,
  options: { title?: string; dialogTitle?: string; mime?: string } = {},
): Promise<ShareResult> {
  try {
    const [{ Filesystem, Directory }, { Share }] = await Promise.all([
      import('@capacitor/filesystem'),
      import('@capacitor/share'),
    ]);
    const blob =
      typeof data === 'string' ? new Blob([data], { type: options.mime ?? 'text/plain;charset=utf-8' }) : data;
    const base64 = await blobToBase64(blob);
    const path = `${NATIVE_SHARE_DIR}/${sanitizeFileName(filename, 'lumir-share')}`;
    const written = await Filesystem.writeFile({
      path,
      data: base64,
      directory: Directory.Cache,
      recursive: true,
    });
    if (!written?.uri) throw new Error('写入缓存文件失败（没有返回 uri）');
    await Share.share({
      files: [written.uri],
      title: options.title ?? 'Lumir',
      dialogTitle: options.dialogTitle ?? '分享',
    });
    return { outcome: 'shared', via: 'native-share' };
  } catch (error) {
    return { outcome: 'failed', via: 'none', error: describeError(error) };
  }
}

/** 原生壳：系统分享一段文字（分享面板是原生 UI）。 */
async function shareTextNatively(text: string, title?: string): Promise<ShareResult> {
  try {
    const { Share } = await import('@capacitor/share');
    await Share.share({ title: title ?? 'Lumir', text, dialogTitle: title ?? '分享' });
    return { outcome: 'shared', via: 'native-share' };
  } catch (error) {
    if (isAbortError(error)) return { outcome: 'cancelled', via: 'native-share' };
    // 原生分享失败 → 剪贴板兜底；仍失败就把真实原因交回 UI
    const copied = await copyText(text);
    return {
      outcome: copied ? 'copied' : 'failed',
      via: copied ? 'copy' : 'none',
      error: describeError(error),
    };
  }
}

function isAbortError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { name?: string }).name === 'AbortError');
}

/**
 * 调系统分享并等它落定。
 *
 * 为什么要加超时：部分桌面内核（Chrome / Edge on Windows）存在 `navigator.share` 却没有
 * 真正的分享面板，Promise 既不 resolve 也不 reject，按钮会永远转圈。45 秒后当作"用户取消"
 * 解锁 UI；真正的取消（AbortError）立刻返回。
 */
function systemShare(data: ShareData, timeoutMs = 45_000): Promise<'shared' | 'cancelled' | 'error'> {
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  if (!nav?.share) return Promise.resolve('error');
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: 'shared' | 'cancelled' | 'error') => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(value);
    };
    const timer = window.setTimeout(() => finish('cancelled'), timeoutMs);
    try {
      void nav.share(data).then(
        () => finish('shared'),
        (error: unknown) => finish(isAbortError(error) ? 'cancelled' : 'error'),
      );
    } catch {
      finish('error');
    }
  });
}

/** 复制到剪贴板；true = 成功。 */
export async function copyText(text: string): Promise<boolean> {
  if (!text.trim()) return false;
  try {
    await writeClipboard(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * 系统分享一段文字；不支持 / 失败时退回剪贴板。
 * - 原生壳：Capacitor Share 插件（Android / iOS 原生分享面板）；
 * - Web：navigator.share（45s 超时兜底），失败复制。
 * 用户主动取消（AbortError）不算失败，也不再偷偷复制。
 */
export async function shareTextToSystem(text: string, title?: string): Promise<ShareResult> {
  if (!text.trim()) return { outcome: 'failed', via: 'none', error: '没有可分享的文字' };
  if (isNativeRuntime()) return shareTextNatively(text, title);
  const shared = await systemShare({ title: title ?? 'Lumir', text });
  if (shared === 'shared') return { outcome: 'shared', via: 'web-share' };
  if (shared === 'cancelled') return { outcome: 'cancelled', via: 'web-share' };
  // 不支持 / 分享面板没接上 → 复制到剪贴板，功能不落空
  return (await copyText(text))
    ? { outcome: 'copied', via: 'copy' }
    : { outcome: 'failed', via: 'none', error: '浏览器既不能分享也不能写剪贴板' };
}

/**
 * 分享 PNG 图片：
 * - 原生壳：**一定**走 Share files（WebView 没有可靠的 navigator.share）；
 * - Web：Web Share files 优先，不支持则下载。
 */
export async function shareImageToSystem(
  blob: Blob,
  filename: string,
  options: { title?: string; text?: string } = {},
): Promise<ShareResult> {
  if (isNativeRuntime()) {
    const native = await shareFileNatively(blob, filename, {
      title: options.title ?? 'Lumir',
      dialogTitle: '分享图片',
      mime: blob.type || 'image/png',
    });
    if (native.outcome !== 'failed') return native;
    // 原生分享失败才尝试一次下载（WebView 可能静默失败，但比什么都不做强），并如实上报原因
    try {
      downloadBlob(blob, filename);
      return { outcome: 'downloaded', via: 'download', error: native.error };
    } catch {
      return native;
    }
  }
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function' && typeof File !== 'undefined') {
    const file = new File([blob], filename, { type: blob.type || 'image/png' });
    let canShareFiles = false;
    try {
      canShareFiles = typeof navigator.canShare === 'function' ? navigator.canShare({ files: [file] }) : false;
    } catch {
      canShareFiles = false;
    }
    if (canShareFiles) {
      const shared = await systemShare({
        files: [file],
        title: options.title ?? 'Lumir',
        ...(options.text ? { text: options.text } : {}),
      });
      if (shared === 'shared') return { outcome: 'shared', via: 'web-share' };
      if (shared === 'cancelled') return { outcome: 'cancelled', via: 'web-share' };
      // 分享失败（无用户激活 / 系统限制）退回下载
    }
  }
  try {
    downloadBlob(blob, filename);
    return { outcome: 'downloaded', via: 'download' };
  } catch (error) {
    return { outcome: 'failed', via: 'none', error: describeError(error) };
  }
}

/**
 * 导出 Markdown 文件：
 * - 原生壳：写 Cache 后系统分享 `.md`（WebView 下载不可靠），失败再复制原文；
 * - 浏览器：触发 `.md` 下载。
 */
export async function exportMarkdownFile(
  text: string,
  filename: string,
  title?: string,
): Promise<ShareResult> {
  if (!text.trim()) return { outcome: 'failed', via: 'none', error: '内容为空' };
  if (isNativeRuntime()) {
    const native = await shareFileNatively(text, filename, {
      title: title ?? 'Lumir',
      dialogTitle: '分享 Markdown 文件',
      mime: 'text/markdown;charset=utf-8',
    });
    if (native.outcome !== 'failed') return native;
    const copied = await copyText(text);
    return {
      outcome: copied ? 'copied' : 'failed',
      via: copied ? 'copy' : 'none',
      error: native.error,
    };
  }
  try {
    downloadText(text, filename, 'text/markdown;charset=utf-8');
    return { outcome: 'downloaded', via: 'download' };
  } catch (error) {
    return { outcome: 'failed', via: 'none', error: describeError(error) };
  }
}

/** 导出 JSON 文件（主库子集 / 完整备份）：原生=系统分享文件，Web=下载。 */
export async function exportJsonFile(text: string, filename: string, title?: string): Promise<ShareResult> {
  if (!text.trim()) return { outcome: 'failed', via: 'none', error: '内容为空' };
  if (isNativeRuntime()) {
    const native = await shareFileNatively(text, filename, {
      title: title ?? 'Lumir',
      dialogTitle: '分享 JSON 备份',
      mime: 'application/json;charset=utf-8',
    });
    if (native.outcome !== 'failed') return native;
    const copied = await copyText(text);
    return {
      outcome: copied ? 'copied' : 'failed',
      via: copied ? 'copy' : 'none',
      error: native.error,
    };
  }
  try {
    downloadText(text, filename, 'application/json;charset=utf-8');
    return { outcome: 'downloaded', via: 'download' };
  } catch (error) {
    return { outcome: 'failed', via: 'none', error: describeError(error) };
  }
}

/** 导出无损完整备份包（.lumir）：原生壳写 Cache + 系统分享；Web / 桌面端直接下载。 */
export async function exportArchiveFile(
  blob: Blob,
  filename: string,
  title?: string,
): Promise<ShareResult> {
  if (!blob || blob.size === 0) return { outcome: 'failed', via: 'none', error: '归档内容为空' };
  const mime = 'application/zip';
  if (isNativeRuntime()) {
    return shareFileNatively(blob, filename, {
      title: title ?? 'Lumir 完整无损备份',
      dialogTitle: '分享 Lumir 完整备份包',
      mime,
    });
  }
  try {
    downloadFile(blob, filename);
    return { outcome: 'downloaded', via: 'download' };
  } catch (error) {
    return { outcome: 'failed', via: 'none', error: describeError(error) };
  }
}

/** 导出 Word (.docx) 文件：原生壳写 Cache + 系统分享；Web 直接下载。 */
export async function exportDocxFile(blob: Blob, filename: string, title?: string): Promise<ShareResult> {
  const mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (isNativeRuntime()) {
    return shareFileNatively(blob, filename, {
      title: title ?? 'Lumir',
      dialogTitle: '分享 Word 文档',
      mime,
    });
  }
  downloadFile(blob, filename);
  return { outcome: 'downloaded', via: 'download' };
}

/**
 * 导出可打印 HTML（原生壳打印兜底）：
 * 独立 HTML 文件里内联打印样式，用户在浏览器 / 文件预览里打开后「打印 / 另存为 PDF」。
 */
export async function exportPrintableHtml(
  html: string,
  filename: string,
  title?: string,
): Promise<ShareResult> {
  if (!html.trim()) return { outcome: 'failed', via: 'none', error: '内容为空' };
  if (isNativeRuntime()) {
    const native = await shareFileNatively(html, filename, {
      title: title ?? 'Lumir',
      dialogTitle: '导出可打印 HTML',
      mime: 'text/html;charset=utf-8',
    });
    if (native.outcome !== 'failed') return native;
    const copied = await copyText(html);
    return {
      outcome: copied ? 'copied' : 'failed',
      via: copied ? 'copy' : 'none',
      error: native.error,
    };
  }
  try {
    downloadText(html, filename, 'text/html;charset=utf-8');
    return { outcome: 'downloaded', via: 'download' };
  } catch (error) {
    return { outcome: 'failed', via: 'none', error: describeError(error) };
  }
}

/** 友好的导出结果文案（toast 用）。 */
export function outcomeMessage(result: ShareResult, action: string): string | null {
  switch (result.outcome) {
    case 'shared':
      return result.via === 'native-share' ? `已通过系统分享（${action}）` : `已打开系统分享（${action}）`;
    case 'copied':
      return `系统分享不可用，已复制${action}到剪贴板`;
    case 'downloaded':
      return `已下载${action}`;
    case 'cancelled':
      return '已取消分享';
    case 'failed':
      return `${action}失败${result.error ? `：${result.error}` : '：当前环境不允许'}`;
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// 分享图片：Canvas 2D 画 1080 宽的暖纸底卡片
// ---------------------------------------------------------------------------

/** 导出图尺寸：版式按 390 设计宽（标题 34px / 摘要 22px），按 1080/390 放大输出。 */
export const SHARE_IMAGE_WIDTH = 1080;
const DESIGN_WIDTH = 390;
const DESIGN_SCALE = SHARE_IMAGE_WIDTH / DESIGN_WIDTH;
const DESIGN_PADDING = 26;
const DESIGN_MIN_HEIGHT = 480;
const DESIGN_MAX_HEIGHT = 900;

export interface CardImageResult {
  blob: Blob;
  width: number;
  height: number;
  title: string;
}

function isCjk(char: string): boolean {
  return /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef\u3000-\u303f]/.test(char);
}

/** 分词：中文按字、拉丁按词、空白单独成 token（自动换行用）。 */
function tokenizeForWrap(text: string): string[] {
  const tokens: string[] = [];
  let buffer = '';
  const flush = () => {
    if (buffer) {
      tokens.push(buffer);
      buffer = '';
    }
  };
  for (const char of text) {
    if (char === '\n') {
      flush();
      tokens.push('\n');
    } else if (/\s/.test(char)) {
      flush();
      tokens.push(' ');
    } else if (isCjk(char)) {
      flush();
      tokens.push(char);
    } else {
      buffer += char;
    }
  }
  flush();
  return tokens;
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const token of tokenizeForWrap(text)) {
    if (token === '\n') {
      lines.push(line.trimEnd());
      line = '';
      continue;
    }
    const candidate = line + token;
    if (!line || ctx.measureText(candidate).width <= maxWidth) {
      // 单个 token 比整行还宽（超长英文 / URL）：按字符硬断
      if (!line && ctx.measureText(token).width > maxWidth) {
        let part = '';
        for (const char of token) {
          if (part && ctx.measureText(part + char).width > maxWidth) {
            lines.push(part);
            part = char;
          } else {
            part += char;
          }
        }
        line = part;
        continue;
      }
      line = candidate;
    } else {
      lines.push(line.trimEnd());
      line = token === ' ' ? '' : token;
    }
  }
  if (line.trim()) lines.push(line.trimEnd());
  return lines;
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('图片编码失败'));
      },
      'image/png',
    );
  });
}

/** 当前字体模式下的字体栈（画布不吃 CSS 变量，但读得到 var() 的最终值）。 */
function canvasFontStack(): string {
  if (typeof window === 'undefined') return 'system-ui, sans-serif';
  const value = getComputedStyle(document.documentElement).getPropertyValue('--font-sans').trim();
  return value || 'system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
}

/**
 * 卡片 → 分享图片（PNG）。
 *
 * 版式（设计宽 390，输出按 1080/390 ≈ 2.77 放大）：
 * - 暖纸底 #FAF9F6，顶部品牌行（C 徽标 + CRYSTAL PKM）；
 * - 标题 34px 粗（最多 3 行，超出省略）；
 * - 摘要 22px 自动换行（最多约 16 行，超出省略）；
 * - 底部：最后编辑时间 + 「Crystal」水印，中间一条细分隔线。
 */
export async function renderCardImage(card: Card): Promise<CardImageResult> {
  if (typeof document === 'undefined') throw new Error('当前环境不能生成图片');
  // 等字体就绪再画：否则 system / crystal 两种模式下首张图可能落到回落字体
  try {
    await document.fonts?.ready;
  } catch {
    /* 字体 API 不可用就用当前字体画 */
  }

  const { title, body } = cardTitleAndBody(card);
  const summarySource =
    card.cardType === 'interactive'
      ? [interactiveCardSummary(card), card.payload.prompt?.trim() ? `指令：${card.payload.prompt.trim()}` : '']
          .filter(Boolean)
          .join('\n')
      : body;
  const summary = summarySource.length > 620 ? `${summarySource.slice(0, 620)}…` : summarySource;

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('当前环境不支持 Canvas 2D');

  const fontStack = canvasFontStack();
  const scale = DESIGN_SCALE;
  const padding = DESIGN_PADDING;
  const contentWidth = DESIGN_WIDTH - padding * 2;

  // 先按设计宽排版测量，再决定画布高度（480–900 设计 px 之间）
  const titleFont = `700 ${34}px ${fontStack}`;
  const summaryFont = `400 ${22}px ${fontStack}`;
  const brandFont = `600 10px ui-monospace, "SFMono-Regular", Menlo, monospace`;
  const footerFont = `500 12px ${fontStack}`;
  const watermarkFont = `italic 600 16px Georgia, "Songti SC", serif`;

  ctx.font = titleFont;
  const titleLines = wrapText(ctx, title || '无标题', contentWidth).slice(0, 3);
  const titleTrimmed =
    wrapText(ctx, title || '无标题', contentWidth).length > 3 ? `${titleLines[2] ?? ''}…` : titleLines[2];
  if (titleLines.length === 3 && titleTrimmed !== undefined) titleLines[2] = titleTrimmed;

  ctx.font = summaryFont;
  const summaryLineLimit = 12;
  const summaryWrapped = summary ? wrapText(ctx, summary, contentWidth) : [];
  const summaryLines = summaryWrapped.slice(0, summaryLineLimit);
  if (summaryWrapped.length > summaryLineLimit) {
    summaryLines[summaryLineLimit - 1] = `${summaryLines[summaryLineLimit - 1] ?? ''}…`;
  }

  const titleLineHeight = 34 * 1.28;
  const summaryLineHeight = 22 * 1.62;
  const headerHeight = 46;
  const dividerGap = 22;
  const summaryGap = summaryLines.length > 0 ? 18 : 0;
  /** 底部固定区：一条分隔线 + 时间 / 水印，摘要再长也不会压到它。 */
  const footerZone = 64;
  const titleStartBaseline = padding + headerHeight + 34 * 0.86;
  const titleBlockBottom = titleStartBaseline + Math.max(1, titleLines.length) * titleLineHeight;
  const dividerY = titleBlockBottom + dividerGap;
  const summaryStartY = dividerY + summaryGap;
  const summaryBaselineOffset = 22 * 0.82;
  const summaryBottom = summaryStartY + summaryLines.length * summaryLineHeight;
  const contentBottom = Math.max(titleBlockBottom, summaryBottom, dividerY + 14);
  const contentHeight = contentBottom + footerZone + padding;
  const designHeight = Math.max(DESIGN_MIN_HEIGHT, Math.min(DESIGN_MAX_HEIGHT, Math.ceil(contentHeight)));
  const width = SHARE_IMAGE_WIDTH;
  const height = Math.round(designHeight * scale);
  canvas.width = width;
  canvas.height = height;

  // 背景：暖纸底（与应用的 --color-paper 一致）
  ctx.fillStyle = '#FAF9F6';
  ctx.fillRect(0, 0, width, height);
  // 顶部一条极浅的 accent 细线，给纯色底一点"卡片被托起"的层次
  ctx.fillStyle = '#E9E4D8';
  ctx.fillRect(0, 0, width, Math.max(1, Math.round(1.5 * scale)));

  ctx.save();
  ctx.scale(scale, scale);

  // 顶部品牌行：晨光落影 Lumir 徽标 + LUMIR
  const padTop = padding;
  const logoSize = 22;
  ctx.fillStyle = '#161513';
  const radius = 6;
  ctx.beginPath();
  ctx.moveTo(padding + radius, padTop);
  ctx.arcTo(padding + logoSize, padTop, padding + logoSize, padTop + logoSize, radius);
  ctx.arcTo(padding + logoSize, padTop + logoSize, padding, padTop + logoSize, radius);
  ctx.arcTo(padding, padTop + logoSize, padding, padTop, radius);
  ctx.arcTo(padding, padTop, padding + logoSize, padTop, radius);
  ctx.closePath();
  ctx.fill();
  // 在 22×22 徽标内绘制微缩「晨光落影 L」
  ctx.save();
  ctx.translate(padding, padTop);
  ctx.scale(logoSize / 120, logoSize / 120);
  const shaftGrad = ctx.createLinearGradient(0, 20, 0, 94);
  shaftGrad.addColorStop(0, '#FFFFFF');
  shaftGrad.addColorStop(1, '#F6DFB3');
  ctx.fillStyle = shaftGrad;
  ctx.beginPath();
  ctx.moveTo(32, 20);
  ctx.lineTo(52, 20);
  ctx.lineTo(52, 76);
  ctx.lineTo(32, 94);
  ctx.closePath();
  ctx.fill();
  const floorGrad = ctx.createLinearGradient(32, 85, 96, 85);
  floorGrad.addColorStop(0, '#FCE8C0');
  floorGrad.addColorStop(0.6, '#E7C284');
  floorGrad.addColorStop(1, 'rgba(201, 154, 84, 0.25)');
  ctx.fillStyle = floorGrad;
  ctx.beginPath();
  ctx.moveTo(52, 76);
  ctx.lineTo(96, 76);
  ctx.lineTo(86, 94);
  ctx.lineTo(32, 94);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  ctx.textAlign = 'left';
  ctx.font = brandFont;
  ctx.fillStyle = '#8C8578';
  const brand = card.cardType === 'interactive' ? 'LUMIR · 互动卡片' : 'LUMIR · 笔记';
  // 手写 letter-spacing：canvas.letterSpacing 在旧内核没有，逐字测宽 + 固定字距
  let brandAdvance = 0;
  for (const char of brand) {
    ctx.fillText(char, padding + logoSize + 12 + brandAdvance, padTop + logoSize / 2 + 0.5);
    brandAdvance += ctx.measureText(char).width + 1.7;
  }

  // 标题
  ctx.font = titleFont;
  ctx.fillStyle = '#1F2328';
  titleLines.forEach((line, index) => {
    ctx.fillText(line, padding, titleStartBaseline + index * titleLineHeight);
  });

  // 分隔线
  ctx.strokeStyle = '#E4DFD2';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padding, dividerY);
  ctx.lineTo(DESIGN_WIDTH - padding, dividerY);
  ctx.stroke();

  // 摘要（逐行；底部固定区不参与滚动，绝不会被长摘要压住）
  ctx.font = summaryFont;
  ctx.fillStyle = '#4A4F55';
  summaryLines.forEach((line, index) => {
    ctx.fillText(line, padding, summaryStartY + index * summaryLineHeight + summaryBaselineOffset);
  });

  // 底部：时间 + 水印（固定在卡片底边上方，摘要再多也不会压住）
  const footerY = designHeight - padding - 12;
  ctx.strokeStyle = '#ECE8DE';
  ctx.beginPath();
  ctx.moveTo(padding, footerY - 26);
  ctx.lineTo(DESIGN_WIDTH - padding, footerY - 26);
  ctx.stroke();

  ctx.font = footerFont;
  ctx.fillStyle = '#9A9385';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(timestampOf(card.updatedAt), padding, footerY + 2);

  ctx.font = watermarkFont;
  ctx.fillStyle = '#B4AC9C';
  ctx.textAlign = 'right';
  ctx.fillText('Lumir', DESIGN_WIDTH - padding, footerY + 3);

  ctx.restore();

  const blob = await canvasToBlob(canvas);
  return { blob, width, height, title };
}

// ---------------------------------------------------------------------------
// 打印：注入一次性 @media print 样式（应用主体全部隐藏，只留打印容器）
// ---------------------------------------------------------------------------

const PRINT_STYLE_ID = 'crystal-share-print-styles';

/**
 * 打印样式：
 * - 打印时 `body > *` 全部隐藏（应用外壳 / Toast / 弹层都不进纸面），只显示挂在
 *   `body` 下的 `.share-print-root`；
 * - A4、15mm 边距，标题 / 元信息 / 正文 / 水印在纸面上排版；
 * - 图片、表格不跨页断开，标题不与正文分家。
 */
const PRINT_STYLES = `
.share-print-root { display: none; }
@media print {
  @page { size: A4; margin: 16mm 15mm 20mm; }
  html, body {
    height: auto !important;
    min-height: 0 !important;
    background: #ffffff !important;
    overflow: visible !important;
  }
  body > * { display: none !important; }
  body > .share-print-root { display: block !important; }
  .share-print-root {
    display: block;
    font-family: var(--font-sans, system-ui, sans-serif);
    color: #1F2328;
  }
  .share-print-doc { max-width: 100%; }
  .share-print-title {
    margin: 0;
    font-size: 21pt;
    line-height: 1.28;
    font-weight: 700;
  }
  .share-print-meta {
    margin: 4pt 0 14pt;
    padding-bottom: 8pt;
    border-bottom: 0.75pt solid #E4DFD2;
    color: #8C8578;
    font-size: 9pt;
    letter-spacing: 0.02em;
  }
  .share-print-body { font-size: 10.5pt; line-height: 1.7; }
  .share-print-body .rich-text { font-size: 10.5pt; line-height: 1.7; color: #1F2328; }
  .share-print-body .rich-text h3,
  .share-print-body .rich-text h4,
  .share-print-body .rich-text h5 { color: #1F2328; }
  .share-print-outline {
    margin: 0;
    white-space: pre-wrap;
    word-break: break-word;
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: 9.5pt;
    line-height: 1.65;
    color: #2A2F35;
  }
  .share-print-watermark {
    position: fixed;
    right: 15mm;
    bottom: 9mm;
    color: #B4AC9C;
    font-size: 9pt;
    letter-spacing: 0.12em;
  }
  .share-print-doc img { max-width: 100% !important; height: auto !important; }
  .share-print-doc table { max-width: 100% !important; }
  .share-print-doc pre { white-space: pre-wrap; word-break: break-word; }
  .share-print-doc h1, .share-print-doc h2, .share-print-doc h3,
  .share-print-doc h4, .share-print-doc h5, .share-print-doc h6 { break-after: avoid; }
  .share-print-doc img, .share-print-doc table, .share-print-doc figure { break-inside: avoid; }
}
`;

/** 幂等注入打印样式（第一次打印前调用即可，重复调用不会叠 style）。 */
export function ensureSharePrintStyles(doc: Document = document): void {
  if (typeof document === 'undefined') return;
  if (doc.getElementById(PRINT_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = PRINT_STYLE_ID;
  style.textContent = PRINT_STYLES;
  doc.head.appendChild(style);
}

/** 等打印容器里的图片加载完（最多等 1.2s），否则打印出来会缺图。 */
export function waitForPrintAssets(root: ParentNode, timeoutMs = 1200): Promise<void> {
  const images = Array.from(root.querySelectorAll('img'));
  const pending = images.filter((image) => !image.complete);
  if (pending.length === 0) return Promise.resolve();
  return new Promise((resolve) => {
    let remaining = pending.length;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const timer = window.setTimeout(finish, timeoutMs);
    for (const image of pending) {
      const done = () => {
        remaining -= 1;
        if (remaining <= 0) {
          window.clearTimeout(timer);
          finish();
        }
      };
      image.addEventListener('load', done, { once: true });
      image.addEventListener('error', done, { once: true });
    }
  });
}
