/**
 * Lumir Mobile · 界面切换与返回栈端到端验收脚本（Playwright + 本机 Edge）
 *
 * 参照 `d:\projs\pkm desktop\.shots\verify-desktop.mjs` 的自托管静态服务模式，
 * 在桌面平板宽屏 (1280×800) 与手机触屏 (390×844) 下模拟真实用户切换操作，
 * 重点覆盖：
 *  1. 思维导图 → 节点附件浮层 → 打开笔记（Side-Peek）→ 关闭 / 全屏展开 / Esc / 返回视图列表
 *  2. 白板 → 打开卡片（Side-Peek）→ 关闭
 *  3. 进阶演示 → 交互卡（Side-Peek / 全屏 / 关闭）
 *  4. 成文模式（Assemble）→ 侧栏精编 → 关闭 → 返回视图列表 → 再打开新视图复位画布态
 *  5. 卡片全屏编辑 → 分享/导出 Sheet 层级在顶 → Esc 只关一层
 *  6. 卡片全屏编辑 → 关联 → 挂载到空间视图 Sheet 层级在顶 → Esc 只关一层 → 点击挂载视图跳转并关编辑器
 *  7. 知识图谱 → 点击节点 → 打开卡片编辑器层级在顶 → 关闭回图谱 → 关图谱
 *  8. 设置页 → 导出/分享面板层级在顶 → 逐层关闭
 *  9. 手机端：导图打开笔记 → 点顶部 40px 遮罩收起 / 下拉抓手关闭；看板打开卡片关闭；卡片左缘右滑返回
 */
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DIST_DIR = path.join(ROOT, 'dist');
const SHOT_DIR = path.join(ROOT, '.tmp', 'verify', 'nav-shots');
const REPORT_PATH = path.join(ROOT, '.tmp', 'verify', 'nav-report.json');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
};

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  let filePath = path.join(DIST_DIR, urlPath === '/' ? 'index.html' : urlPath);
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(DIST_DIR, 'index.html');
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const BASE = `http://127.0.0.1:${port}`;

await fsp.rm(SHOT_DIR, { recursive: true, force: true });
await fsp.mkdir(SHOT_DIR, { recursive: true });

const results = [];
const runtimeErrors = [];

function check(name, ok, detail = '') {
  results.push({ name, status: ok ? 'PASS' : 'FAIL', detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

async function shot(page, name) {
  await page.waitForTimeout(220);
  await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`) });
}

async function waitAppReady(page) {
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-device-frame]', { state: 'attached', timeout: 30000 });
  await page.waitForFunction(() => !document.body.innerText.includes('正在打开本地工作台'), null, {
    timeout: 30000,
  });
  await page.waitForTimeout(800);
}

/** 检测指定选择器元素的中心是否真的在最顶层（不被其他元素遮挡） */
async function isOnTop(page, selector) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return { ok: false, reason: `未找到 ${sel}` };
    const rect = el.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return { ok: false, reason: `尺寸为 0: ${sel}` };
    const cx = rect.left + rect.width / 2;
    const cy = Math.min(rect.top + Math.min(80, rect.height / 2), rect.bottom - 10);
    const hit = document.elementFromPoint(cx, cy);
    const inside = Boolean(hit && el.contains(hit));
    return {
      ok: inside,
      reason: inside ? 'top' : `被遮挡，elementFromPoint=${hit?.tagName}.${hit?.className?.toString().slice(0, 60)}`,
    };
  }, selector);
}

async function loadDemoDataIfNeeded(page) {
  const triggerText = await page.locator('[data-vault-trigger="true"]').innerText();
  if (triggerText.includes('新手教程')) return;
  await page.locator('[data-bottom-nav] button[data-tab="me"]').click();
  await page.waitForTimeout(250);
  await page.getByRole('button', { name: '设置' }).first().click();
  await page.waitForSelector('[data-settings-page="true"]', { state: 'visible' });
  await page.waitForTimeout(250);
  const demoBtn = page.getByRole('button', { name: /载入完整演示数据/ }).first();
  await demoBtn.scrollIntoViewIfNeeded();
  await demoBtn.click();
  await page.waitForTimeout(200);
  await page.getByRole('button', { name: /再点一次确认载入演示数据/ }).first().click();
  await page.waitForTimeout(700);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
}

async function openMindmapNotePeek(page) {
  const trigger = page.locator('[data-mindmap-attach-trigger="true"]').first();
  await trigger.waitFor({ state: 'visible', timeout: 10000 });
  await trigger.click();
  await page.waitForTimeout(300);
  const popover = page.locator('[data-mindmap-popover-scroll]');
  await popover.waitFor({ state: 'visible', timeout: 8000 });
  const firstEntry = popover.locator('> div').first();
  await firstEntry.click();
  await page.waitForSelector('[data-peek-frame="true"]', { state: 'visible', timeout: 15000 });
  await page.waitForSelector('[data-doc-editor="true"]', { state: 'visible', timeout: 15000 });
  await page.waitForTimeout(350);
}

const browser = await chromium.launch({ channel: 'msedge', headless: true });

try {
  // =========================================================================
  // Part A: 桌面 / 平板宽屏 (1280×800)
  // =========================================================================
  const deskCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const desk = await deskCtx.newPage();
  desk.setDefaultTimeout(15000);
  desk.on('pageerror', (e) => runtimeErrors.push(`[desktop pageerror] ${e.message}`));
  desk.on('console', (m) => {
    if (m.type() === 'error') runtimeErrors.push(`[desktop console] ${m.text()}`);
  });

  await waitAppReady(desk);
  await loadDemoDataIfNeeded(desk);

  // 1. 导图 → 打开笔记（Side-Peek）→ 关闭按钮退回导图
  await desk.locator('[data-bottom-nav] button[data-tab="views"]').click();
  await desk.getByRole('button', { name: /打开.*导图「上手路径」/ }).click();
  await desk.waitForSelector('[aria-label^="导图画布"]', { state: 'visible' });
  await desk.waitForTimeout(500);

  await openMindmapNotePeek(desk);
  check(
    '桌面·导图打开笔记后附件浮层自动关闭',
    (await desk.locator('[data-mindmap-popover-scroll]').count()) === 0,
  );
  check(
    '桌面·导图 Peek 显示关闭按钮与全屏展开按钮',
    (await desk.locator('[data-peek-close="true"]').isVisible()) &&
      (await desk.locator('[data-peek-expand="true"]').isVisible()),
  );
  await shot(desk, '01-desk-mindmap-peek');

  await desk.locator('[data-peek-close="true"]').click();
  await desk.waitForTimeout(350);
  check(
    '桌面·点击 Peek 关闭按钮可退回导图画布',
    (await desk.locator('[data-peek-frame="true"]').count()) === 0 &&
      (await desk.locator('[aria-label^="导图画布"]').isVisible()),
  );

  // 2. 导图 → Peek → 全屏展开 → 返回按钮退回导图
  await openMindmapNotePeek(desk);
  await desk.locator('[data-peek-expand="true"]').click();
  await desk.waitForTimeout(350);
  check(
    '桌面·Peek 点全屏展开后进入全屏编辑器',
    (await desk.locator('[data-peek-frame="true"]').count()) === 0 &&
      (await desk.locator('[data-doc-editor="true"]').isVisible()) &&
      (await desk.locator('[data-editor-close="true"]').isVisible()),
  );
  await shot(desk, '02-desk-mindmap-full-editor');

  await desk.locator('[data-editor-close="true"]').click();
  await desk.waitForTimeout(350);
  check(
    '桌面·全屏编辑器点击返回后回到导图',
    (await desk.locator('[data-doc-editor="true"]').count()) === 0 &&
      (await desk.locator('[aria-label^="导图画布"]').isVisible()),
  );

  // 3. 导图 → Peek → 两次 Esc（先关 Peek，再回视图列表）
  await openMindmapNotePeek(desk);
  await desk.keyboard.press('Escape');
  await desk.waitForTimeout(350);
  check(
    '桌面·导图 Peek 按第一次 Esc 只关预览并留在导图',
    (await desk.locator('[data-peek-frame="true"]').count()) === 0 &&
      (await desk.locator('[aria-label^="导图画布"]').isVisible()),
  );
  await desk.keyboard.press('Escape');
  await desk.waitForTimeout(350);
  check(
    '桌面·导图按第二次 Esc 返回视图列表并恢复底栏',
    (await desk.locator('[data-views-tab="true"]').isVisible()) &&
      (await desk.locator('[data-bottom-nav="true"]').isVisible()),
  );

  // 4. 导图 → Peek → 直接点顶栏「返回视图列表」同步清掉 Peek 与画布
  await desk.getByRole('button', { name: /打开.*导图「上手路径」/ }).click();
  await desk.waitForSelector('[aria-label^="导图画布"]', { state: 'visible' });
  await desk.waitForTimeout(400);
  await openMindmapNotePeek(desk);
  await desk.getByRole('button', { name: '返回视图列表' }).click();
  await desk.waitForTimeout(400);
  check(
    '桌面·导图开着 Peek 直接返回视图列表，编辑器与画布一并收起',
    (await desk.locator('[data-peek-frame="true"]').count()) === 0 &&
      (await desk.locator('[data-doc-editor="true"]').count()) === 0 &&
      (await desk.locator('[data-views-tab="true"]').isVisible()) &&
      (await desk.locator('[data-bottom-nav="true"]').isVisible()),
  );

  // 5. 白板 → 打开卡片（Peek）→ 关闭
  await desk.getByRole('button', { name: /打开.*白板「功能地图」/ }).click();
  await desk.waitForSelector('[aria-label^="白板画布"]', { state: 'visible' });
  await desk.waitForTimeout(500);
  await desk.locator('[aria-label^="白板画布"] article[data-card-id]').first().dblclick();
  await desk.waitForSelector('[data-peek-frame="true"]', { state: 'visible', timeout: 15000 });
  await desk.waitForTimeout(300);
  check('桌面·白板卡片可打开 Peek 且含关闭按钮', await desk.locator('[data-peek-close="true"]').isVisible());
  await desk.locator('[data-peek-close="true"]').click();
  await desk.waitForTimeout(300);
  check('桌面·白板 Peek 点击关闭可退回白板', (await desk.locator('[data-peek-frame="true"]').count()) === 0);

  // 6. 成文模式（Assemble）→ 侧栏精编 → 关闭 → 返回列表 → 再进视图复位画布模式
  await desk.getByRole('button', { name: /拼装成文/ }).click();
  await desk.waitForTimeout(400);
  const sideEditBtn = desk.getByRole('button', { name: '侧栏精编' }).first();
  await sideEditBtn.hover({ force: true });
  await sideEditBtn.click({ force: true });
  await desk.waitForSelector('[data-peek-frame="true"]', { state: 'visible', timeout: 15000 });
  await desk.locator('[data-peek-close="true"]').click();
  await desk.waitForTimeout(300);
  await desk.getByRole('button', { name: '返回视图列表' }).click();
  await desk.waitForTimeout(350);
  await desk.getByRole('button', { name: /打开.*白板「功能地图」/ }).click();
  await desk.waitForTimeout(450);
  check(
    '桌面·成文模式退出后再进视图恢复画布模式',
    (await desk.locator('[aria-label^="白板画布"]').isVisible()) &&
      (await desk.getByRole('button', { name: /拼装成文/ }).isVisible()),
  );
  await desk.getByRole('button', { name: '返回视图列表' }).click();
  await desk.waitForTimeout(350);

  // 7. 进阶演示 → 交互卡 Peek 关闭与全屏展开
  await desk.locator('[data-vault-trigger="true"]').click();
  await desk.waitForSelector('[data-vault-sheet]', { state: 'visible' });
  await desk.getByRole('button', { name: /切换到主库「进阶演示」/ }).click();
  await desk.waitForTimeout(450);
  await desk.locator('[data-bottom-nav] button[data-tab="cards"]').click();
  await desk.waitForTimeout(400);
  const interactiveArticle = desk.locator('main article[data-card-type="interactive"]').first();
  if ((await interactiveArticle.count()) > 0) {
    await interactiveArticle.click();
    await desk.waitForSelector('[data-interactive-sheet="true"]', { state: 'visible', timeout: 10000 });
    await desk.getByRole('button', { name: /侧栏预览/ }).click();
    await desk.waitForTimeout(300);
    check(
      '桌面·交互卡侧栏预览含关闭与全屏按钮',
      (await desk.locator('[data-peek-close="true"]').isVisible()) &&
        (await desk.locator('[data-peek-expand="true"]').isVisible()),
    );
    await desk.locator('[data-peek-close="true"]').click();
    await desk.waitForTimeout(300);
    check('桌面·交互卡侧栏预览可正常关闭', (await desk.locator('[data-interactive-sheet="true"]').count()) === 0);
  } else {
    // 兜底：若卡片流 article 无 data-card-type，直接按卡片标题找显存测算卡
    const vramCard = desk.locator('main article').filter({ hasText: /显存|KV Cache|决策/ }).first();
    await vramCard.click();
    await desk.waitForTimeout(400);
    const hasInteractive = (await desk.locator('[data-interactive-sheet="true"]').count()) > 0;
    check('桌面·进阶演示打开卡片正常', hasInteractive || (await desk.locator('[data-doc-editor="true"]').count()) > 0);
    await desk.keyboard.press('Escape');
    await desk.waitForTimeout(300);
  }

  // 切回新手教程
  await desk.locator('[data-vault-trigger="true"]').click();
  await desk.waitForSelector('[data-vault-sheet]', { state: 'visible' });
  await desk.getByRole('button', { name: /切换到主库「新手教程」/ }).click();
  await desk.waitForTimeout(450);

  // 8. 卡片全屏编辑 → 分享/导出 Sheet 在顶层 → Esc 只关 Sheet
  await desk.locator('[data-bottom-nav] button[data-tab="cards"]').click();
  await desk.waitForTimeout(400);
  await desk.locator('main article').first().click();
  await desk.waitForSelector('[data-doc-editor="true"]', { state: 'visible', timeout: 15000 });
  await desk.waitForTimeout(300);

  await desk.getByRole('button', { name: '分享 / 导出' }).click();
  await desk.waitForSelector('[data-share-mode="card"]', { state: 'visible', timeout: 8000 });
  await desk.waitForTimeout(250);
  const shareTop = await isOnTop(desk, '[data-share-mode="card"]');
  check('桌面·全屏编辑器内打开分享 Sheet 处于最顶层', shareTop.ok, shareTop.reason);
  await shot(desk, '03-desk-editor-share-top');
  await desk.keyboard.press('Escape');
  await desk.waitForTimeout(300);
  check(
    '桌面·分享 Sheet 按 Esc 只关 Sheet、保留编辑器',
    (await desk.locator('[data-share-mode="card"]').count()) === 0 &&
      (await desk.locator('[data-doc-editor="true"]').isVisible()),
  );

  // 9. 全屏编辑器 → 关联 → 挂载到空间视图 Sheet 在顶层 → Esc 只关 Sheet → 点击挂载视图跳转并关编辑器
  await desk.locator('[data-dock-context="true"]').click();
  await desk.waitForSelector('[data-editor-sheet="context"]', { state: 'visible' });
  await desk.getByRole('button', { name: '挂载到空间视图' }).click();
  await desk.waitForSelector('[role="dialog"][aria-label="挂载到整理视图"]', { state: 'visible', timeout: 8000 });
  await desk.waitForTimeout(250);
  const mountTop = await isOnTop(desk, '[role="dialog"][aria-label="挂载到整理视图"]');
  check('桌面·全屏编辑器内打开挂载视图 Sheet 处于最顶层', mountTop.ok, mountTop.reason);
  await desk.keyboard.press('Escape');
  await desk.waitForTimeout(300);
  check(
    '桌面·挂载视图 Sheet 按 Esc 只关 Sheet、保留编辑器',
    (await desk.locator('[role="dialog"][aria-label="挂载到整理视图"]').count()) === 0 &&
      (await desk.locator('[data-doc-editor="true"]').isVisible()),
  );

  // 再开一次「关联」点击挂载的视图 pill → 跳转并关闭编辑器
  await desk.locator('[data-dock-context="true"]').click();
  await desk.waitForSelector('[data-editor-sheet="context"]', { state: 'visible' });
  const locSection = desk.locator('section[aria-label="反向链接与出现位置"]');
  const locBtn = locSection.locator('button').filter({ hasText: /白板|导图|看板/ }).first();
  if ((await locBtn.count()) > 0) {
    await locBtn.click();
    await desk.waitForTimeout(450);
    check(
      '桌面·关联面板点击视图胶囊跳转并收起编辑器',
      (await desk.locator('[data-doc-editor="true"]').count()) === 0 &&
        (await desk.locator('[data-view-host="true"]').isVisible()),
    );
    await desk.getByRole('button', { name: '返回视图列表' }).click();
    await desk.waitForTimeout(350);
  } else {
    await desk.keyboard.press('Escape');
    await desk.keyboard.press('Escape');
    await desk.waitForTimeout(300);
  }

  // 10. 设置页 → 开启知识图谱 → 导出/分享 Sheet 在顶层 → 返回
  await desk.locator('[data-bottom-nav] button[data-tab="me"]').click();
  await desk.waitForTimeout(350);
  await desk.getByRole('button', { name: '设置' }).first().click();
  await desk.waitForSelector('[data-settings-page="true"]', { state: 'visible' });
  await desk.waitForTimeout(300);

  await desk.getByRole('button', { name: '打开导出 / 分享面板' }).click();
  await desk.waitForSelector('[data-share-mode="data"]', { state: 'visible', timeout: 8000 });
  await desk.waitForTimeout(250);
  const settingsShareTop = await isOnTop(desk, '[data-share-mode="data"]');
  check('桌面·设置页内打开导出/分享 Sheet 处于最顶层', settingsShareTop.ok, settingsShareTop.reason);
  await desk.keyboard.press('Escape');
  await desk.waitForTimeout(300);
  check(
    '桌面·设置页分享 Sheet 按 Esc 只关 Sheet、保留设置页',
    (await desk.locator('[data-share-mode="data"]').count()) === 0 &&
      (await desk.locator('[data-settings-page="true"]').isVisible()),
  );

  // 设置页内打开回收站 → 必须盖在设置页上方（z-[76] > z-[75]）→ Esc 只关回收站保留设置页
  await desk.locator('[data-settings-page="true"]').getByRole('button', { name: /回收站/ }).first().click();
  await desk.waitForSelector('[data-trash-page="true"]', { state: 'visible', timeout: 8000 });
  await desk.waitForTimeout(250);
  const trashTop = await isOnTop(desk, '[data-trash-page="true"]');
  check('桌面·设置页内打开回收站处于设置页上方', trashTop.ok, trashTop.reason);
  await desk.keyboard.press('Escape');
  await desk.waitForTimeout(300);
  check(
    '桌面·回收站按 Esc 只关回收站、保留设置页',
    (await desk.locator('[data-trash-page="true"]').count()) === 0 &&
      (await desk.locator('[data-settings-page="true"]').isVisible()),
  );

  // 开启知识图谱开关（如未开）
  const graphRowBtn = desk
    .locator('[data-settings-page="true"] button[role="switch"]')
    .locator('xpath=ancestor::div[1]')
    .filter({ hasText: /知识图谱/ })
    .locator('button[role="switch"]')
    .first();
  if ((await graphRowBtn.count()) > 0 && (await graphRowBtn.getAttribute('aria-checked')) !== 'true') {
    await graphRowBtn.scrollIntoViewIfNeeded();
    await graphRowBtn.click();
    await desk.waitForTimeout(250);
  }
  const graphChecked = (await graphRowBtn.count()) > 0 && (await graphRowBtn.getAttribute('aria-checked')) === 'true';
  check('桌面·设置页知识图谱开关可开启', graphChecked, `count=${await graphRowBtn.count()}`);
  await desk.keyboard.press('Escape');
  await desk.waitForTimeout(300);
  check('桌面·设置页按 Esc 返回「我的」', (await desk.locator('[data-settings-page="true"]').count()) === 0);

  // 11. 知识图谱 → 选节点 → 打开卡片编辑器层级在最顶层 → 关编辑器回图谱 → 关图谱
  const graphEntry = desk.locator('[data-me-page="true"]').getByRole('button', { name: /知识图谱/ });
  check('桌面·「我的」页出现知识图谱入口', (await graphEntry.count()) > 0);
  await graphEntry.click();
  await desk.waitForSelector('[data-graph-view="true"]', { state: 'visible', timeout: 10000 });
  await desk.waitForTimeout(800);
  // 点击画布寻找节点
  const canvasBox = await desk.locator('[data-graph-view="true"] canvas').boundingBox();
  if (canvasBox) {
    const offsets = [
      [0, 0],
      [-80, -40], [80, -40], [-80, 40], [80, 40],
      [-140, 0], [140, 0], [0, -90], [0, 90],
      [-60, 0], [60, 0], [0, -50], [0, 50],
      [-110, -70], [110, 70], [-110, 70], [110, -70],
    ];
    for (const [dx, dy] of offsets) {
      await desk.mouse.click(canvasBox.x + canvasBox.width / 2 + dx, canvasBox.y + canvasBox.height / 2 + dy);
      await desk.waitForTimeout(160);
      if ((await desk.locator('[data-graph-preview="true"]').count()) > 0) break;
    }
  }
  const hasPreview = (await desk.locator('[data-graph-preview="true"]').count()) > 0;
  if (hasPreview) {
    await desk.locator('[data-graph-preview="true"]').getByRole('button', { name: '打开' }).click();
    await desk.waitForSelector('[data-doc-editor="true"]', { state: 'visible', timeout: 15000 });
    await desk.waitForTimeout(300);
    const editorTop = await isOnTop(desk, '[data-doc-editor="true"]');
    check('桌面·知识图谱打开卡片编辑器处于图谱最顶层', editorTop.ok, editorTop.reason);
    await shot(desk, '04-desk-graph-editor-top');
    await desk.locator('[data-editor-close="true"]').click();
    await desk.waitForTimeout(300);
    check(
      '桌面·从图谱打开的编辑器关闭后回到图谱',
      (await desk.locator('[data-doc-editor="true"]').count()) === 0 &&
        (await desk.locator('[data-graph-view="true"]').isVisible()),
    );
  }
  await desk.keyboard.press('Escape');
  await desk.waitForTimeout(300);
  check('桌面·图谱按 Esc 可关闭', (await desk.locator('[data-graph-view="true"]').count()) === 0);

  const deskOverflow = await desk.evaluate(
    () => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth,
  );
  check('桌面·无横向溢出', deskOverflow <= 1, `overflow=${deskOverflow}`);
  await deskCtx.close();

  // =========================================================================
  // Part B: 手机触屏 (390×844)
  // =========================================================================
  const mobCtx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  const mob = await mobCtx.newPage();
  mob.setDefaultTimeout(15000);
  mob.on('pageerror', (e) => runtimeErrors.push(`[mobile pageerror] ${e.message}`));
  mob.on('console', (m) => {
    if (m.type() === 'error') runtimeErrors.push(`[mobile console] ${m.text()}`);
  });
  const cdp = await mobCtx.newCDPSession(mob);
  const touch = (type, points) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints:
        type === 'touchEnd'
          ? []
          : points.map((p) => ({ x: p.x, y: p.y, id: 1, radiusX: 4, radiusY: 4, force: 1 })),
    });

  await waitAppReady(mob);
  await loadDemoDataIfNeeded(mob);

  // 12. 手机导图打开笔记 → 点击顶部 40px 露出遮罩关闭
  await mob.locator('[data-bottom-nav] button[data-tab="views"]').click();
  await mob.waitForTimeout(350);
  await mob.getByRole('button', { name: /打开.*导图「上手路径」/ }).click();
  await mob.waitForSelector('[aria-label^="导图画布"]', { state: 'visible' });
  await mob.waitForTimeout(450);

  await openMindmapNotePeek(mob);
  check(
    '手机·导图打开笔记后 Peek 显示关闭按钮与顶部遮罩',
    (await mob.locator('[data-peek-close="true"]').isVisible()) &&
      (await mob.locator('[data-peek-backdrop="true"]').isVisible()),
  );
  await shot(mob, '05-mobile-mindmap-peek');

  const backdropBox = await mob.locator('[data-peek-backdrop="true"]').boundingBox();
  await mob.mouse.click(backdropBox.x + backdropBox.width / 2, backdropBox.y + 18);
  await mob.waitForTimeout(350);
  check(
    '手机·点击 Peek 顶部露出区域可收起预览',
    (await mob.locator('[data-peek-frame="true"]').count()) === 0 &&
      (await mob.locator('[aria-label^="导图画布"]').isVisible()),
  );

  // 13. 手机导图重开笔记 → 抓手向下拖动超过阈值收起
  await openMindmapNotePeek(mob);
  const grabberBox = await mob.locator('[data-peek-grabber="true"]').boundingBox();
  const gx = grabberBox.x + grabberBox.width / 2;
  const gy = grabberBox.y + grabberBox.height / 2;
  await touch('touchStart', [{ x: gx, y: gy }]);
  for (let i = 1; i <= 10; i += 1) {
    await touch('touchMove', [{ x: gx, y: gy + i * 18 }]);
    await mob.waitForTimeout(18);
  }
  await touch('touchEnd', []);
  await mob.waitForTimeout(400);
  check(
    '手机·导图 Peek 下拉抓手超过阈值可收起',
    (await mob.locator('[data-peek-frame="true"]').count()) === 0 &&
      (await mob.locator('[aria-label^="导图画布"]').isVisible()),
  );

  // 14. 手机看板打开卡片 → 点击关闭按钮退回看板
  await mob.getByRole('button', { name: '返回视图列表' }).click();
  await mob.waitForTimeout(350);
  await mob.getByRole('button', { name: /打开.*看板「本周上手」/ }).click();
  await mob.waitForSelector('section[data-kanban-column]', { state: 'visible' });
  await mob.waitForTimeout(400);
  await mob.locator('section[data-kanban-column] [data-kanban-card-item] article').first().click();
  await mob.waitForSelector('[data-peek-frame="true"]', { state: 'visible', timeout: 15000 });
  await mob.waitForTimeout(300);
  await mob.locator('[data-peek-close="true"]').click();
  await mob.waitForTimeout(350);
  check(
    '手机·看板卡片 Peek 可通过关闭按钮退回看板',
    (await mob.locator('[data-peek-frame="true"]').count()) === 0 &&
      (await mob.locator('section[data-kanban-column]').first().isVisible()),
  );

  // 15. 手机卡片流全屏编辑器 → 左缘右滑返回
  await mob.getByRole('button', { name: '返回视图列表' }).click();
  await mob.waitForTimeout(350);
  await mob.locator('[data-bottom-nav] button[data-tab="cards"]').click();
  await mob.waitForTimeout(350);
  await mob.locator('main article').first().click();
  await mob.waitForSelector('[data-doc-editor="true"]', { state: 'visible', timeout: 15000 });
  await mob.waitForTimeout(350);
  await touch('touchStart', [{ x: 8, y: 420 }]);
  for (let i = 1; i <= 10; i += 1) {
    await touch('touchMove', [{ x: 8 + i * 16, y: 422 }]);
    await mob.waitForTimeout(18);
  }
  await touch('touchEnd', []);
  await mob.waitForTimeout(400);
  check(
    '手机·全屏编辑器支持左缘右滑返回并恢复底栏',
    (await mob.locator('[data-doc-editor="true"]').count()) === 0 &&
      (await mob.locator('[data-bottom-nav="true"]').isVisible()),
  );

  const mobOverflow = await mob.evaluate(
    () => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth,
  );
  check('手机·无横向溢出', mobOverflow <= 1, `overflow=${mobOverflow}`);
  check('无运行期 JS 错误', runtimeErrors.length === 0, runtimeErrors.slice(0, 3).join(' | '));
  await mobCtx.close();
} finally {
  await browser.close();
  server.close();
}

await fsp.mkdir(path.dirname(REPORT_PATH), { recursive: true });
await fsp.writeFile(
  REPORT_PATH,
  JSON.stringify({ ranAt: new Date().toISOString(), results, runtimeErrors }, null, 2),
  'utf8',
);
const failed = results.filter((r) => r.status === 'FAIL');
console.log(`\n${results.length - failed.length}/${results.length} 通过；失败 ${failed.length}`);
console.log(`截图：${SHOT_DIR}`);
console.log(`报告：${REPORT_PATH}`);
process.exit(failed.length > 0 || runtimeErrors.length > 0 ? 1 : 0);
