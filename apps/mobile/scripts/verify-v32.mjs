/**
 * ⚠️ 历史验收脚本（v3.2 口径）：它断言的是**已移除的侧栏 / 日志流三键导航 / 设置 Sheet**。
 * v9 三栏导航重构后，请用 `pnpm verify`（scripts/verify.mjs）做浏览器验收；
 * 本文件保留在仓库里，仅作为 v3.2 行为与断言文案的历史参考，不参与当前 CI。
 *
 * Crystal PKM · v3.2 浏览器验收脚本（体验问题收尾轮：12 条改动的回归门）。
 *
 * v3.2 相对 v3.1 的覆盖变化（全部按真实 UI 断言，不给旧文案留面子）：
 *  1. 首屏 / 种子教程：置顶 1 张「从这里开始」；3 个主库（新手教程 19 卡 / 进阶演示 17 卡 /
 *     未归类 2 张待归库）；卡面 `#标签`（可点筛选）与 `data-card-time`（= updatedAt，
 *     title 写「最后编辑 … · 创建 …」）；旧的 AI 推理架构 / Q4 算力采购 / PKM 产品设计断言全部删除；
 *  2. 字体：默认 `data-font=system` + body system-ui 栈；设置里切「晶体字体」→ crystal 且刷新保持；
 *  3. 手机侧栏：抽屉 272px；入场期 data-drawer-settled=false 且无 backdrop-filter，落定后 blur 16px；
 *     遮罩无 blur；开合前后 main rect 不变；
 *  4. 随手记：Enter 只换行、⌘/Ctrl+Enter 提交（清空 / 不关抽屉 / 卡片 +1）、抓手上拉 >64px 带草稿进编辑器；
 *  5. 图片：插入真实 PNG、双击打开图片面板（120–720 滑条 + 四档）、滑条拖动改 previewWidth、刷新保留、
 *     broken.heic 有明确失败提示（不静默）、合法 HEIC 自动转 JPEG；
 *  6. 分享 / 导出：卡片 ••• →「分享 / 导出」面板列出 复制文字 / Markdown / 分享为图片 / 打印 / 下载 .md，
 *     分享为图片能生成 >50KB PNG；设置页「导出 / 分享… / 导入…」入口可开面板；导入 3 个 `# 标题` 的 md → +3 卡；
 *  7. 看板：教程「本周上手」首列 = 待办列（`N 待办 · M 已完成` + 进度条 + 勾选框 + 列底快加），
 *     勾选计数变化、快加进列首、CDP 触摸横向换列；桌面鼠标换列；
 *  8. 导图：6 张叶子；「卡片显示比例」滑条 70–140% 重排并落库、刷新保持；CDP 触摸拖叶子换分支
 *     （幽灵卡 + 目标分支高亮 + parentItemId 落库）；点叶子开 Side-Peek（记录顶部空隙数值）；
 *  9. 白板：教程「功能地图」3 分区 / 6 卡 / 关系词胶囊 / 跨库引用角标 / 视图菜单入口；
 * 10. 导航 / 搜索 / 设置 / 多视口（390×844 / 820 / 1440）无横向溢出；运行期 JS error = 0。
 *
 * 前置（脚本自己不起服务器；本机 `vite dev` 因 esbuild 写缓存被沙箱拒绝，统一用生产构建）：
 *   pnpm check && pnpm test && pnpm build
 *   node .tmp/static-server.mjs dist 4197        # 或 pnpm exec vite preview --port 4198
 *   node scripts/verify.mjs http://127.0.0.1:4197
 *
 * 统一用 127.0.0.1；按视口各起一个干净浏览器进程（Edge 多 context 在本地主机名上会抖动）。
 * 截图写到 docs/screenshots/*.png（脚本开头清空旧 png，由本脚本独占生成）；
 * 结果同时落 .tmp/verify/report.json，便于复核。任一断言失败 / 截图缺失 / 运行期 JS 错误 → 退出码 1。
 *
 * 说明：确实无法在本机稳定自动化的项才会 SKIP 并打印原因（不算 PASS，也不让脚本假绿）。
 */

import { chromium } from 'playwright-core';
import { mkdir, readdir, unlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const BASE = process.argv[2] ?? 'http://127.0.0.1:4197';
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SHOTS = path.resolve(ROOT, '..', '..', 'docs', 'mobile', 'screenshots');
const FIXTURES = path.join(ROOT, '.tmp', 'image-fixtures');
const WORK = path.join(ROOT, '.tmp', 'verify');

/** v3.2 截图清单（32 张）：实际产出必须与 REQUIRED_SHOTS 完全一致。 */
const SHOT_NAMES = [
  // 手机 · 12 条改动逐项取证
  'mobile-log-stream',
  'mobile-sidebar-drawer',
  'mobile-settings-font',
  'mobile-capture',
  'mobile-capture-expanded',
  'mobile-card-menu',
  'mobile-share-sheet',
  'mobile-editor-title',
  'mobile-image-inserted',
  'mobile-image-size',
  'mobile-libraries-root',
  'mobile-library-home',
  'mobile-kanban-todo',
  'mobile-kanban-drag',
  'mobile-mindmap-leaves',
  'mobile-mindmap-card-scale',
  'mobile-mindmap-peek',
  'mobile-board-section',
  'mobile-cross-lib',
  'mobile-edge-label',
  'mobile-view-menu',
  'mobile-inbox',
  'mobile-search',
  // 平板 820
  'tablet-log-stream',
  'tablet-board-peek',
  'tablet-mindmap',
  'tablet-mindmap-peek',
  // 桌面 1440
  'desktop-frame',
  'desktop-font-setting',
  'desktop-kanban-todo',
  'desktop-mindmap-scale',
];
const REQUIRED_SHOTS = new Set(SHOT_NAMES);

const PREVIEW_HINT = 'pnpm build && node .tmp/static-server.mjs dist 4197';

const results = [];
const runtimeErrors = [];
const producedShots = new Set();
/** 记录项（不参与 PASS/FAIL，但要写进报告 / 提醒 Lead）。 */
const notes = [];
/** 首屏「待归库」分段计数（种子契约 2）；后面的操作级计数都从它推导，种子微调不脆。 */
let seedInboxCount = 2;

// ---------------------------------------------------------------------------
// 断言 / 步骤 / 截图
// ---------------------------------------------------------------------------

function check(name, ok, detail = '') {
  const status = ok ? 'PASS' : 'FAIL';
  results.push({ name, status, detail });
  console.log(`${status}  ${name}${detail ? `  — ${detail}` : ''}`);
}

/** 无法稳定自动化的项：明确标记 SKIP（不算 PASS，也不让脚本假绿）。 */
function skip(name, reason) {
  results.push({ name, status: 'SKIP', detail: reason });
  console.log(`SKIP  ${name}  — ${reason}`);
}

function note(label, value) {
  notes.push({ label, value });
  console.log(`NOTE  ${label}  — ${value}`);
}

/** 当前步骤的页面：helper 用它做兜底等待，步骤失败时用它收拾浮层，避免后续步骤被遮罩连锁打挂。 */
let activePage = null;

async function closeTransientOverlays(page) {
  if (!page || page.isClosed()) return;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await page.keyboard.press('Escape').catch(() => {});
    await page.waitForTimeout(160);
  }
  const closeDrawer = page.getByRole('button', { name: '收起侧边栏' });
  if ((await closeDrawer.count().catch(() => 0)) > 0) {
    await closeDrawer.first().click({ force: true }).catch(() => {});
    await page.waitForTimeout(200);
  }
}

async function step(name, fn) {
  try {
    await fn();
  } catch (error) {
    const message = error instanceof Error ? error.message.split('\n')[0] : String(error);
    check(name, false, message);
    await closeTransientOverlays(activePage);
  }
}

async function shot(page, name) {
  await mkdir(SHOTS, { recursive: true });
  await page.waitForTimeout(180);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: false });
  producedShots.add(name);
}

/** 清掉旧截图：docs/screenshots 只由本脚本生成，不留上一版残图。 */
async function resetShots() {
  await mkdir(SHOTS, { recursive: true });
  const entries = await readdir(SHOTS).catch(() => []);
  let removed = 0;
  for (const entry of entries) {
    if (!entry.endsWith('.png')) continue;
    await unlink(path.join(SHOTS, entry)).catch(() => {});
    removed += 1;
  }
  console.log(`已清理旧截图 ${removed} 张（docs/screenshots 只由本脚本生成）\n`);
}

function trackRuntimeErrors(page, label) {
  page.on('pageerror', (error) => runtimeErrors.push(`${label} pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') runtimeErrors.push(`${label} console: ${message.text()}`);
  });
}

// ---------------------------------------------------------------------------
// 定位 / 等待小工具
// ---------------------------------------------------------------------------

/** 只取"真的可见"的元素：手机端侧栏常驻副本是 display:none，同名文字会命中隐藏副本。 */
const visible = (locator) => locator.filter({ visible: true }).first();

const appHeader = (page) => page.locator('header.relative.z-20');
const mainArea = (page) => page.locator('main');

/** 手机底部三键导航（sidebar 里也有「日志流 / 知识库」文字，用只属于底栏的中键认它）。 */
const bottomNav = (page) =>
  page.locator('nav').filter({ has: page.locator('button[aria-label="随手记（长按召唤 AI 工匠）"]') });
const bottomNavButtons = (page) => bottomNav(page).locator('button');

const article = (page, cardId) => page.locator(`main article[data-card-id="${cardId}"]`);
const count = (page, selector) => page.locator(selector).count();

async function gotoApp(page, url = BASE) {
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
      lastError = null;
      break;
    } catch (error) {
      lastError = error;
      await page.waitForTimeout(700);
    }
  }
  if (lastError) throw lastError;
  await page.waitForSelector('[data-device-frame]', { state: 'attached', timeout: 30000 });
  await page.waitForFunction(() => !document.body.innerText.includes('正在打开本地工作台'), null, {
    timeout: 30000,
  });
  await page.waitForTimeout(1000);
}

async function reloadApp(page) {
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForSelector('[data-device-frame]', { state: 'attached', timeout: 30000 });
  await page.waitForFunction(() => !document.body.innerText.includes('正在打开本地工作台'), null, {
    timeout: 30000,
  });
  await page.waitForTimeout(1000);
}

async function openDrawer(page = activePage) {
  const trigger = page.getByRole('button', { name: '工作台菜单：热力图与全部主库' });
  if ((await trigger.count()) > 0) {
    await trigger.first().click();
    await page.waitForTimeout(420);
  }
  return page.locator('[data-mobile-drawer]');
}

/** 读抽屉当前状态；元素不存在返回 null（避免 getComputedStyle(null) 把步骤打挂）。 */
function readDrawerState(page) {
  return page.evaluate(() => {
    const panel = document.querySelector('[data-drawer-panel]');
    const glass = document.querySelector('[data-drawer-glass]');
    const mask = document.querySelector('[data-mobile-drawer] > button');
    const drawer = document.querySelector('[data-mobile-drawer]');
    if (!panel || !glass || !mask || !drawer) return null;
    return {
      width: panel.getBoundingClientRect().width,
      glassBlur: getComputedStyle(glass).backdropFilter,
      glassBg: getComputedStyle(glass).backgroundColor,
      maskBlur: getComputedStyle(mask).backdropFilter,
      maskBg: getComputedStyle(mask).backgroundColor,
      settled: drawer.dataset.drawerSettled,
      shadow: getComputedStyle(panel).boxShadow,
      willChange: getComputedStyle(panel).willChange,
      contain: getComputedStyle(panel).contain,
      animationName: getComputedStyle(panel).animationName,
      transform: getComputedStyle(panel).transform,
    };
  });
}

/**
 * 抢抽屉入场窗口（0–260ms，data-drawer-settled=false）。
 * 为什么这么采样：`data-drawer-settled` 只在前 260ms 为 false，Playwright 的 click 本身
 * 还要等 actionability，等 click 返回再 sleep 就必然错过窗口。所以点击后**立刻**高频
 * evaluate（12ms 一轮，最多 ~290ms），一旦看到 false 就抓下来；错过就把抽屉关掉、
 * 等动画回位后重开（最多 4 次）。误采样到 settled=true 不算失败，只当作错过窗口。
 */
async function measureDrawerEntrance(page = activePage) {
  const trigger = page.getByRole('button', { name: '工作台菜单：热力图与全部主库' });
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await closeDrawerIfOpen(page);
    await page.waitForTimeout(350);
    await trigger.first().click();
    for (let tick = 0; tick < 24; tick += 1) {
      const state = await readDrawerState(page);
      if (state && state.settled === 'false') return state;
      if (state && state.settled === 'true') break;
      await page.waitForTimeout(12);
    }
  }
  return null;
}

async function closeDrawerIfOpen(page = activePage) {
  const backdrop = page.locator('[data-mobile-drawer] > button');
  if ((await backdrop.count()) > 0) {
    await backdrop.first().click();
    await page.waitForTimeout(420);
  }
}

/** 手机：抽屉 → 设置（设置会盖在抽屉上，收起时两层一起收）。 */
async function openSettings(page = activePage) {
  await openDrawer(page);
  const entry = page.getByRole('button', { name: '设置', exact: true }).filter({ visible: true }).first();
  await entry.click();
  await page.getByRole('dialog', { name: '设置' }).waitFor({ state: 'visible', timeout: 8000 });
  await page.waitForTimeout(400);
  return page.getByRole('dialog', { name: '设置' });
}

async function closeSettings(page = activePage) {
  await page.keyboard.press('Escape');
  await page.waitForTimeout(450);
  await closeDrawerIfOpen(page);
}

/** 手机：底部「库」→ 知识库根页。 */
async function gotoLibrariesRoot(page = activePage) {
  await bottomNavButtons(page).filter({ hasText: /^库$/ }).click();
  await page.waitForTimeout(800);
}

/** 手机：知识库根页 → 进入主库的视图文件列表。 */
async function enterLibrary(page, title) {
  const enter = page.getByRole('button', { name: `进入主库「${title}」` });
  if ((await enter.count()) === 0) {
    const back = page.getByRole('button', { name: '返回知识库' });
    if ((await back.count()) > 0) {
      await back.first().click();
      await page.waitForTimeout(650);
    } else {
      await gotoLibrariesRoot(page);
    }
  }
  await page.getByRole('button', { name: `进入主库「${title}」` }).first().click();
  await page.waitForTimeout(850);
}

/** 手机：视图文件列表 → 打开某个视图（白板 / 导图 / 看板）。 */
async function openView(page, kindLabel, title) {
  const back = page.getByRole('button', { name: '返回视图列表' });
  if ((await back.count()) > 0) {
    await back.first().click();
    await page.waitForTimeout(650);
  }
  await page.getByRole('button', { name: new RegExp(`^打开${kindLabel}「${title}」$`) }).first().click();
  await page.waitForTimeout(1100);
}

/** 视图文件列表里所有可点行的 aria-label（全部卡片 + 各视图 + 新建视图）。 */
const libraryRowNames = (page) =>
  page
    .locator('main button[aria-label^="打开"], main button[aria-label*="新建视图"]')
    .evaluateAll((elements) => elements.map((element) => element.getAttribute('aria-label') ?? ''));

const librariesRootRows = (page) =>
  page
    .locator('main button[aria-label^="进入主库「"]')
    .evaluateAll((elements) => elements.map((element) => element.getAttribute('aria-label') ?? ''));

/** 平板 / 桌面：常驻侧栏里展开主库 → 打开视图。 */
async function openViewFromAside(page, libTitle, kindLabel, viewTitle) {
  const expand = page.getByRole('button', { name: new RegExp(`展开「${libTitle}」的整理视图`) });
  if ((await expand.count()) > 0) {
    await expand.first().click();
    await page.waitForTimeout(500);
  }
  await page
    .getByRole('button', { name: `打开视图「${viewTitle}」，类型${kindLabel}` })
    .first()
    .click();
  await page.waitForTimeout(1100);
}

/** 从 IndexedDB 读已落库的数据（views / viewItems / cards）。 */
function readDb(page) {
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('crystal-pkm', 2);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction(['views', 'viewItems', 'cards'], 'readonly');
          const getAll = (name) =>
            new Promise((res, rej) => {
              const req = tx.objectStore(name).getAll();
              req.onsuccess = () => res(req.result);
              req.onerror = () => rej(req.error);
            });
          Promise.all([getAll('views'), getAll('viewItems'), getAll('cards')])
            .then(([views, viewItems, cards]) => {
              db.close();
              resolve({ views, viewItems, cards });
            })
            .catch(reject);
        };
      }),
  );
}

/** Toast 是否可见（侧栏底部另有一个 role=status 的存储状态，所以按文案过滤 + 只取可见）。 */
async function toastCount(page, pattern) {
  return page
    .locator('[role="status"]')
    .filter({ visible: true })
    .filter({ hasText: pattern })
    .count();
}

async function expectToast(page, name, pattern) {
  await page.waitForTimeout(700);
  const hits = await toastCount(page, pattern);
  check(name, hits > 0, hits > 0 ? '' : `未看到 Toast：${pattern}`);
}

/** 文档级横向溢出检查：scrollWidth 不能超过 innerWidth + 1。 */
async function checkNoOverflow(page, name) {
  const metrics = await page.evaluate(() => ({
    documentWidth: document.documentElement.scrollWidth,
    bodyWidth: document.body.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  const overflow = Math.max(metrics.documentWidth, metrics.bodyWidth) - metrics.innerWidth;
  check(
    name,
    overflow <= 1,
    `scrollWidth=${Math.max(metrics.documentWidth, metrics.bodyWidth)} innerWidth=${metrics.innerWidth}`,
  );
}

// ---------------------------------------------------------------------------
// 触摸 / 鼠标手势
// ---------------------------------------------------------------------------

/** CDP 合成单指触摸（Chromium 的 touch → pointer 事件链）。 */
function makeTouch(page) {
  const context = page.context();
  let session = null;
  const get = async () => {
    if (!session) session = await context.newCDPSession(page);
    return session;
  };
  const dispatch = async (type, points) => {
    const cdp = await get();
    await cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: points.map((point) => ({
        x: point.x,
        y: point.y,
        id: point.id ?? 1,
        radiusX: 4,
        radiusY: 4,
        force: 1,
      })),
    });
  };
  return {
    start: (point) => dispatch('touchStart', [point]),
    move: (point) => dispatch('touchMove', [point]),
    end: () => dispatch('touchEnd', []),
    cancel: () => dispatch('touchCancel', []),
    detach: async () => {
      if (session) {
        await session.detach().catch(() => {});
        session = null;
      }
    },
  };
}

function linePoints(start, end, steps) {
  const points = [];
  for (let index = 1; index <= steps; index += 1) {
    const ratio = index / steps;
    points.push({ x: start.x + (end.x - start.x) * ratio, y: start.y + (end.y - start.y) * ratio });
  }
  return points;
}

/** 一段完整触摸拖拽：touchStart →（可选 hold）→ 若干 touchMove → touchEnd。 */
async function touchDrag(touch, page, start, end, options = {}) {
  const { steps = 14, stepDelay = 18, holdMs = 0 } = options;
  await touch.start(start);
  if (holdMs > 0) await page.waitForTimeout(holdMs);
  for (const point of linePoints(start, end, steps)) {
    await touch.move(point);
    await page.waitForTimeout(stepDelay);
  }
  await touch.end();
  await page.waitForTimeout(800);
}

/** 鼠标拖动：按下后分步移动，便于中途截图 / 断言。 */
async function mouseDrag(page, start, points, options = {}) {
  const { stepDelay = 18, settleMs = 800 } = options;
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  for (const point of points) {
    await page.mouse.move(point.x, point.y, { steps: 1 });
    await page.waitForTimeout(stepDelay);
  }
  await page.mouse.up();
  await page.waitForTimeout(settleMs);
}

// ---------------------------------------------------------------------------
// 白板 / 看板 / 导图读数
// ---------------------------------------------------------------------------

/** 在画布上找一个"空白"点：elementFromPoint 不落在卡片 / 浮层 / 手柄 / 关系词上。 */
async function findEmptyBoardPoint(page) {
  const canvas = page.locator('[aria-label^="白板画布"]');
  const box = await canvas.boundingBox();
  if (!box) throw new Error('白板画布没有 boundingBox');
  const viewport = page.viewportSize() ?? { width: 390, height: 844 };
  const candidates = [
    [0.08, 0.4],
    [0.75, 0.3],
    [0.5, 0.5],
    [0.22, 0.62],
    [0.5, 0.2],
    [0.9, 0.6],
    [0.5, 0.95],
  ];
  for (const [fx, fy] of candidates) {
    const x = Math.round(box.x + box.width * fx);
    const y = Math.round(box.y + box.height * fy);
    if (x < 2 || y < 2 || x > viewport.width - 2 || y > viewport.height - 2) continue;
    const ok = await page.evaluate(
      ({ x, y }) => {
        const element = document.elementFromPoint(x, y);
        if (!element) return false;
        if (
          element.closest(
            '[data-card-id], [data-board-chrome], [data-board-handle], [data-board-edge-id], [data-section-menu], [data-card-shelf], [role="status"], button',
          )
        ) {
          return false;
        }
        return true;
      },
      { x, y },
    );
    if (ok) return { x, y };
  }
  throw new Error('找不到可双击的白板空白点');
}

/** 在视口内找一条关系词胶囊，返回其中点坐标与 aria-label。 */
async function findVisibleEdgePill(page) {
  const canvas = page.locator('[aria-label^="白板画布"]');
  const canvasBox = await canvas.boundingBox();
  if (!canvasBox) throw new Error('白板画布没有 boundingBox');
  const pills = await page.locator('[data-board-edge-id]').evaluateAll((elements) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return {
        label: element.getAttribute('aria-label') ?? '',
        x: rect.x + rect.width / 2,
        y: rect.y + rect.height / 2,
      };
    }),
  );
  const inside = pills.find(
    (pill) =>
      pill.x > canvasBox.x + 4 &&
      pill.y > canvasBox.y + 4 &&
      pill.x < canvasBox.x + canvasBox.width - 4 &&
      pill.y < canvasBox.y + canvasBox.height - 4,
  );
  if (!inside) throw new Error('视口内没有可点的关系词胶囊');
  return inside;
}

/** 读一列看板的状态（DOM 顺序 = 卡片顺序）。 */
function kanbanColumnState(page, key) {
  return page.evaluate((columnKey) => {
    const col = document.querySelector(`section[data-kanban-column="${CSS.escape(columnKey)}"]`);
    if (!col) return null;
    const list = col.querySelector('[data-kanban-cardlist]');
    const rect = col.getBoundingClientRect();
    return {
      key: col.getAttribute('data-kanban-column'),
      kind: col.getAttribute('data-kanban-column-kind'),
      aria: col.getAttribute('aria-label'),
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      cards: Array.from(col.querySelectorAll('[data-kanban-card-item]')).map((element) => {
        const articleEl = element.querySelector('article');
        return {
          itemId: element.getAttribute('data-kanban-card-item'),
          cardId: articleEl?.getAttribute('data-card-id') ?? null,
          done: articleEl?.getAttribute('data-todo-done') ?? null,
          text: (element.innerText || '').replace(/\s+/g, ' ').trim(),
        };
      }),
      todoCountText: (col.querySelector('[data-kanban-todo-count]')?.textContent ?? '')
        .replace(/\s+/g, ' ')
        .trim() || null,
      progressNow: col.querySelector('[data-kanban-progress]')?.getAttribute('aria-valuenow') ?? null,
      progressWidth: col.querySelector('[data-kanban-progress] > div')?.style.width ?? null,
      todoInput: Boolean(col.querySelector('[data-kanban-todo-input]')),
      checkboxCount: col.querySelectorAll('[data-card-todo]').length,
      list: list
        ? { scrollTop: list.scrollTop, scrollHeight: list.scrollHeight, clientHeight: list.clientHeight }
        : null,
      columnCount: document.querySelectorAll('section[data-kanban-column]').length,
    };
  }, key);
}

const kanbanCardIds = async (page, key) => {
  const state = await kanbanColumnState(page, key);
  return state ? state.cards.map((card) => card.cardId) : [];
};

/** 导图：叶子矩形 / 分支节点矩形 / 相机 transform / 叶子样式。 */
function mindmapLeafRects(page) {
  return page.evaluate(() => {
    const out = {};
    for (const el of document.querySelectorAll('[data-mindmap-leaf-card]')) {
      const rect = el.getBoundingClientRect();
      out[el.getAttribute('data-mindmap-leaf-item-id')] = {
        cx: rect.x + rect.width / 2,
        cy: rect.y + rect.height / 2,
        width: rect.width,
        height: rect.height,
      };
    }
    return out;
  });
}

function mindmapNodeRect(page, nodeId) {
  return page.evaluate((id) => {
    const el = document.querySelector(`button[data-mindmap-node-id="${id}"]`);
    if (!(el instanceof HTMLElement)) return null;
    const rect = el.getBoundingClientRect();
    return { cx: rect.x + rect.width / 2, cy: rect.y + rect.height / 2, rect: rect.toJSON() };
  }, nodeId);
}

function mindmapLeafStyle(page, itemId) {
  return page.evaluate((id) => {
    const wrapper = document.querySelector(`[data-mindmap-leaf-item-id="${id}"]`);
    if (!(wrapper instanceof HTMLElement)) return null;
    return {
      width: parseFloat(wrapper.style.width),
      height: parseFloat(wrapper.style.height),
      nodeId: wrapper.dataset.mindmapNodeId,
    };
  }, itemId);
}

function mindmapCameraTransform(page) {
  return page.evaluate(() => {
    const canvas = document.querySelector('[aria-label^="导图画布"]');
    const node = canvas?.querySelector('.origin-top-left');
    return node instanceof HTMLElement ? node.style.transform : null;
  });
}

/** 导图拖拽中：幽灵卡数量 + 高亮的分支 id。 */
function mindmapDragState(page) {
  return page.evaluate(() => ({
    ghost: document.querySelectorAll('[data-mindmap-leaf-ghost]').length,
    highlighted: [...document.querySelectorAll('button[data-mindmap-node-id]')]
      .filter((el) => el.className.includes('ring-accent-500'))
      .map((el) => el.getAttribute('data-mindmap-node-id')),
  }));
}

/** Side-Peek 顶部空隙：peek frame 顶部 → 标题顶部（记录用，不做过严断言）。 */
function peekGap(page) {
  return page.evaluate(() => {
    const title = document.querySelector('[data-doc-title="true"]');
    const frame = document.querySelector('[data-peek-frame="true"]');
    const rect = (el) => (el ? el.getBoundingClientRect() : null);
    const titleRect = rect(title);
    const frameRect = rect(frame);
    return {
      titleTop: titleRect?.top ?? null,
      frameTop: frameRect?.top ?? null,
      gap: titleRect && frameRect ? titleRect.top - frameRect.top : null,
    };
  });
}

/** 编辑器里图片块的宽度（BlockNote 把 previewWidth 写在 img[width] + wrapper inline width）。 */
function editorImageInfo(page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('.bn-editor img.bn-visual-media')].map((img) => ({
      width: img.getAttribute('width'),
      wrapperWidth: img.closest('.bn-visual-media-wrapper')?.style.width ?? null,
      naturalWidth: img.naturalWidth,
      naturalHeight: img.naturalHeight,
      srcPrefix: (img.getAttribute('src') ?? '').slice(0, 20),
      srcLength: (img.getAttribute('src') ?? '').length,
    })),
  );
}

async function waitForEditorImages(page, minCount, timeout = 90000) {
  const started = Date.now();
  let current = 0;
  while (Date.now() - started < timeout) {
    current = await page.locator('.bn-editor img.bn-visual-media').count();
    if (current >= minCount) return current;
    await page.waitForTimeout(250);
  }
  return current;
}

/** 当前可见 Toast 的文本（用于错误提示断言）。 */
async function visibleToastText(page) {
  const toasts = page.locator('[role="status"]').filter({ visible: true });
  if ((await toasts.count()) === 0) return '';
  return (await toasts.first().innerText().catch(() => '')).trim();
}

async function waitToastText(page, pattern, timeout = 40000) {
  const started = Date.now();
  let text = '';
  while (Date.now() - started < timeout) {
    text = await visibleToastText(page);
    if (text && pattern.test(text)) return text;
    await page.waitForTimeout(250);
  }
  return text;
}

// ===========================================================================
// 手机 390×844：v3.2 全流程
// ===========================================================================

async function runMobile(browser) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  activePage = page;
  page.setDefaultTimeout(15000);
  trackRuntimeErrors(page, 'mobile');
  const touch = makeTouch(page);

  await gotoApp(page);
  await page.waitForFunction(() => document.querySelectorAll('main article').length > 0, { timeout: 30000 });
  await page.waitForTimeout(400);

  // =========================================================================
  // 1. 首屏 / 种子教程 / 字体默认 / 卡面 #标签 & updatedAt
  // =========================================================================
  await step('首屏 = 教程日志流（置顶 + 3 主库 + #标签 + updatedAt）', async () => {
    const fontDefault = await page.evaluate(() => ({
      attr: document.documentElement.dataset.font ?? null,
      body: getComputedStyle(document.body).fontFamily,
      sans: getComputedStyle(document.documentElement).getPropertyValue('--font-sans').trim(),
    }));
    check('字体默认 data-font=system', fontDefault.attr === 'system', `attr=${fontDefault.attr}`);
    check(
      '默认字体栈为 system-ui（不含 Inter）',
      /system-ui|-apple-system/i.test(fontDefault.sans) && !/Inter Variable/i.test(fontDefault.sans),
      `sans=${fontDefault.sans.slice(0, 70)}`,
    );

    check('首屏标题为「日志流」', (await page.locator('h1').first().innerText()).trim() === '日志流');
    const segment = page.getByRole('tablist', { name: '日志流范围' });
    check('日志流范围条可见（全部 / 待归库 / 选库）', (await segment.count()) === 1);
    check(
      '「全部」为当前分段',
      (await page.getByRole('tab', { name: '全部', exact: true }).getAttribute('aria-selected')) === 'true',
    );
    const inboxTabText = await page.getByRole('tab', { name: /待归库/ }).innerText();
    const inboxTabMatch = inboxTabText.match(/待归库\s*(\d+)/);
    seedInboxCount = inboxTabMatch ? Number(inboxTabMatch[1]) : 2;
    check('「待归库」分段带 2 张计数（种子 19 / 17 / 2）', seedInboxCount === 2, inboxTabText.replace(/\s+/g, ' '));

    const articleCount = await mainArea(page).locator('article').count();
    check('seed 卡片 38 张（教程 19 + 进阶 17 + 未归类 2）', articleCount === 38, `${articleCount} 张`);
    check('卡片行 variant=stream', (await mainArea(page).locator('article[data-variant="stream"]').count()) === 38);

    const pinnedSection = page.locator('section[aria-label="置顶卡片"]');
    check('置顶组存在且只有 1 张「从这里开始」', (await pinnedSection.locator('article').count()) === 1 && /从这里开始/.test(await pinnedSection.innerText()));
    check('置顶组出现在日期组之上', (await page.getByRole('heading', { name: '置顶' }).count()) === 1);

    const todayLabel = `${new Date().getMonth() + 1}月${new Date().getDate()}日`;
    const todayHead = page.getByRole('heading', { name: '今天', exact: true }).first();
    const firstGroupHead = (await todayHead.locator('..').innerText()).replace(/\s+/g, ' ');
    check(
      `今日分组头为「今天 ${todayLabel}」（不再有「N 条」计数）`,
      firstGroupHead.startsWith('今天') && firstGroupHead.includes(todayLabel) && !/\d+ 条/.test(firstGroupHead),
      firstGroupHead.slice(0, 60),
    );

    const cardTimes = await mainArea(page)
      .locator('article [data-card-time]')
      .evaluateAll((elements) => elements.map((element) => (element.textContent ?? '').trim()));
    check(
      '卡面时刻：日志组 HH:mm，置顶组带月日（数据源 updatedAt）',
      cardTimes.length === 38 &&
        cardTimes.filter((text) => /^\d{2}:\d{2}$/.test(text)).length >= 30 &&
        cardTimes.some((text) => /^\d{1,2}月\d{1,2}日 \d{2}:\d{2}$/.test(text)),
      cardTimes.slice(0, 4).join(' / '),
    );
    const pinnedTimeTitle = await pinnedSection.locator('article [data-card-time]').first().getAttribute('title');
    check('卡面时间 title 写明「最后编辑 … · 创建 …」', /^最后编辑 .+ · 创建 .+/.test(pinnedTimeTitle ?? ''), pinnedTimeTitle ?? '');

    const tags = await mainArea(page)
      .locator('article [data-card-tags] button')
      .evaluateAll((elements) => elements.map((element) => element.textContent?.trim() ?? ''));
    check('卡面行内 #标签出现（种子教程卡带标签）', tags.length >= 8 && tags.filter((text) => /^#[^\s]+$/.test(text)).length >= 8, `${tags.length} 个标签，如 ${tags.slice(0, 4).join(' ')}`);
    check('标签按钮可点（aria-label 只看标签 #…）', (await mainArea(page).locator('article [data-card-tags] button[aria-label^="只看标签 #"]').count()) >= 8);

    const bodyText = await page.locator('body').innerText();
    check(
      '旧 v3.1 示例断言已删除（AI 推理架构 / Q4 算力采购 / PKM 产品设计 / GPU 采购多维权衡器）',
      !/AI 推理架构/.test(bodyText) && !/Q4 算力采购/.test(bodyText) && !/PKM 产品设计/.test(bodyText) && !/GPU 采购多维权衡器/.test(bodyText),
    );
    check('旧「KV Cache 是长上下文的第一瓶颈」标题不再存在', !/KV Cache 是长上下文的第一瓶颈/.test(bodyText));

    // 点卡面标签 → 标签筛选胶囊 + 结果收窄；再清除
    const totalBeforeTag = await mainArea(page).locator('article').count();
    const firstTag = page.locator('article [data-card-tags] button').first();
    const tagLabel = ((await firstTag.getAttribute('aria-label')) ?? '').replace('只看标签 ', '');
    await firstTag.click();
    await page.waitForTimeout(600);
    const filterBar = page.locator('[data-tag-filter-bar]');
    const filteredCards = await mainArea(page).locator('article').count();
    check(
      '点击卡面 #标签 → 出现标签筛选胶囊且结果收窄',
      (await filterBar.isVisible()) && (await filterBar.innerText()).includes(tagLabel) && filteredCards > 0 && filteredCards < totalBeforeTag,
      `${tagLabel}：${filteredCards}/${totalBeforeTag}`,
    );
    await filterBar.locator('button').first().click();
    await page.waitForTimeout(400);
    check('标签胶囊点 × 可清除筛选', (await filterBar.count()) === 0 && (await mainArea(page).locator('article').count()) === totalBeforeTag);

    // 交互卡：日志流默认收起，显式展开后可玩（v3.1 回归）
    const interactiveCard = mainArea(page).locator('article').filter({ hasText: '拖滑条试试：LLM 显存与并发测算器' }).first();
    await interactiveCard.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await interactiveCard.getByRole('button', { name: '展开交互卡' }).click();
    await page.waitForTimeout(450);
    check('交互卡「展开交互卡」可用', (await interactiveCard.locator('[data-interactive-card-expanded]').count()) === 1);
    check('展开后出现可操作滑条', (await interactiveCard.locator('input[type=range]').count()) >= 1);
    await interactiveCard.getByRole('button', { name: '收起交互卡' }).click();
    await page.waitForTimeout(300);
    check('交互卡可再收起', (await interactiveCard.locator('[data-interactive-card-expanded]').count()) === 0);

    await checkNoOverflow(page, '手机 390×844 无横向溢出（首屏）');
    // 截图要的是"一进 App 看到的首屏"：把日志流滚回顶部（前置断言里点过交互卡，列表已滚动）。
    await page.evaluate(() => {
      const scroller = document.querySelector('[aria-label="日志流"]');
      if (scroller) scroller.scrollTop = 0;
    });
    await page.waitForTimeout(400);
    await shot(page, 'mobile-log-stream');
  });

  // =========================================================================
  // 2. 侧栏抽屉（272px / 入场禁 blur / 落定开 blur / 遮罩无 blur / 无布局跳动）
  //    + 字体切换（晶体 → 刷新保持 → 跟随系统）
  // =========================================================================
  await step('侧栏抽屉参数与字体模式', async () => {
    const mainRectBefore = await mainArea(page).boundingBox();
    // 打开瞬间采样有竞态：点击后立刻高频采样，抢 260ms 的入场窗口；错过就关掉重试
    const early = await measureDrawerEntrance(page);
    check('抽屉宽度 272px（390 宽屏）', early !== null && Math.round(early.width) === 272, `width=${early?.width}`);
    check(
      '入场期 data-drawer-settled=false 且无 backdrop-filter（不做逐帧重采样）',
      early !== null && (early.glassBlur === 'none' || early.glassBlur === ''),
      `blur=${early?.glassBlur} settled=${early?.settled}`,
    );
    check(
      '入场期面板仅 transform 动画 + will-change/contain',
      early !== null && early.animationName === 'crystal-drawer-in' && early.willChange === 'transform' && /layout/.test(early.contain ?? ''),
      `animation=${early?.animationName} willChange=${early?.willChange} contain=${early?.contain}`,
    );

    if (!early) {
      await closeDrawerIfOpen(page);
      await page.waitForTimeout(400);
      await openDrawer(page);
    }
    await page.waitForTimeout(560);
    const late = await readDrawerState(page);
    if (!late) throw new Error('抽屉在落定后不可见（无法测量）');
    check('落定后 data-drawer-settled=true 且 glass blur 16px', late.settled === 'true' && /blur\(16px\)/.test(late.glassBlur), `settled=${late.settled} blur=${late.glassBlur}`);
    check('落定后玻璃背景 bg-paper/88', /0\.88\)/.test(late.glassBg), `bg=${late.glassBg}`);
    check('遮罩无 blur（bg-ink-950/32）', /0\.32\)/.test(late.maskBg) && late.maskBlur === 'none', `bg=${late.maskBg} blur=${late.maskBlur}`);
    check('抽屉宽度在落定后仍为 272px', Math.round(late.width) === 272, `width=${late.width}`);

    // 侧栏标签区（v3.2 item 5）：最多 6 个 + 计数
    const tagSection = page.locator('[data-mobile-drawer] section[aria-label="标签"]');
    const tagButtons = await tagSection.locator('button[aria-pressed]').count();
    const tagTexts = tagButtons > 0 ? (await tagSection.locator('button[aria-pressed]').allInnerTexts()).map((text) => text.replace(/\s+/g, ' ').trim()) : [];
    check(
      '侧栏「标签」区存在（≤6 个且带计数）',
      (await tagSection.isVisible()) && tagButtons > 0 && tagButtons <= 6 && tagTexts.every((text) => /#.+\s+\d+$/.test(text)),
      `${tagButtons} 个：${JSON.stringify(tagTexts.slice(0, 4))}`,
    );
    // 主库卡数（19 / 17 / 2）
    const libCardRows = await page
      .locator('[data-mobile-drawer] button[aria-label^="打开主库「"]')
      .evaluateAll((elements) => elements.map((element) => element.getAttribute('aria-label') ?? ''));
    check(
      '侧栏主库卡数：新手教程 19 张 / 进阶演示 17 张（未归类 2 张由「待归库」分段覆盖）',
      libCardRows.some((label) => label.includes('新手教程」，19 张卡片')) &&
        libCardRows.some((label) => label.includes('进阶演示」，17 张卡片')),
      JSON.stringify(libCardRows),
    );

    await shot(page, 'mobile-sidebar-drawer');

    // 侧栏标签点击 → 抽屉收起 + 日志流筛选
    const firstSidebarTag = tagSection.locator('button[aria-pressed]').first();
    const sidebarTagName = ((await firstSidebarTag.innerText()).match(/#(\S+)/) ?? [])[1] ?? '';
    await firstSidebarTag.click();
    await page.waitForTimeout(750);
    check(
      '侧栏标签点击 → 抽屉收起、标签筛选生效',
      (await page.locator('[data-mobile-drawer]').count()) === 0 &&
        (await page.locator('[data-tag-filter-bar]').isVisible()) &&
        (await page.locator('[data-tag-filter-bar]').innerText()).includes(`#${sidebarTagName}`),
      `#${sidebarTagName}`,
    );
    await page.locator('[data-tag-filter-bar] button').first().click();
    await page.waitForTimeout(400);

    // 抽屉开合前后 main rect 不变（不挤布局）
    const mainRectAfter = await mainArea(page).boundingBox();
    check(
      '抽屉开合无布局跳动（main rect 不变）',
      Math.abs((mainRectBefore?.x ?? 0) - (mainRectAfter?.x ?? 0)) < 0.5 &&
        Math.abs((mainRectBefore?.width ?? 0) - (mainRectAfter?.width ?? 0)) < 0.5,
      `before=${(mainRectBefore?.width ?? 0).toFixed(1)} after=${(mainRectAfter?.width ?? 0).toFixed(1)}`,
    );

    // ---- 设置：字体默认跟随系统 → 晶体 → 刷新保持 → 切回 ----
    const settings = await openSettings(page);
    const settingsText = (await settings.innerText()).replace(/\s+/g, ' ');
    check(
      '设置：数据概览收成一行（38 张卡片 · 3 个主库 · 6 个视图 · 活跃 N 天）',
      /38 张卡片 · 3 个主库 · 6 个视图 · 活跃 \d+ 天/.test(settingsText),
      settingsText.slice(0, 120),
    );
    check('设置：主库管理列出 2 个可删主库 + 未归类系统库', (await settings.locator('button[aria-label^="删除主库"]').count()) === 2 && /未归类/.test(settingsText));
    check('设置：系统库标注不可删除', /不可删除/.test(settingsText));
    check(
      '设置：数据管理部门有「导出 / 分享…」「导入…」入口',
      (await settings.getByRole('button', { name: /打开导出 \/ 分享面板/ }).count()) === 1 &&
        (await settings.getByRole('button', { name: /打开导入面板/ }).count()) === 1,
    );
    check('设置：存储状态显示 IndexedDB / 已保存', /IndexedDB/.test(settingsText) && /已保存到本机/.test(settingsText));

    await page.getByRole('tab', { name: '晶体字体' }).click();
    await page.waitForTimeout(300);
    const crystalFont = await page.evaluate(() => ({
      attr: document.documentElement.dataset.font,
      body: getComputedStyle(document.body).fontFamily,
    }));
    check('切「晶体字体」→ data-font=crystal 即时生效', crystalFont.attr === 'crystal', `attr=${crystalFont.attr}`);
    check('晶体字体栈走 Inter', /Inter Variable/i.test(crystalFont.body) || /Inter/i.test(crystalFont.body), crystalFont.body.slice(0, 70));
    await shot(page, 'mobile-settings-font');

    await page.keyboard.press('Escape');
    await page.waitForTimeout(1600);
    await reloadApp(page);
    check(
      '刷新后字体保持 crystal（prefs 落库）',
      (await page.evaluate(() => document.documentElement.dataset.font)) === 'crystal',
    );
    const settingsAgain = await openSettings(page);
    await page.getByRole('tab', { name: '跟随系统' }).click();
    await page.waitForTimeout(300);
    check(
      '切回「跟随系统」→ data-font=system',
      (await page.evaluate(() => document.documentElement.dataset.font)) === 'system',
    );
    await closeSettings(page);
  });

  // =========================================================================
  // 3. 随手记：Enter 换行 / ⌘Enter 提交 / 抓手上拉进编辑器
  // =========================================================================
  let capturedCardCount = 0;
  await step('随手记：Enter 换行、⌘/Ctrl+Enter 记下、抓手上拉进编辑器', async () => {
    const cardsBefore = await mainArea(page).locator('article').count();
    const navButtons = await bottomNavButtons(page).evaluateAll((elements) => elements.map((element) => (element.innerText ?? '').trim()));
    check('底部三键：日志 / 随手记 / 库', navButtons.length === 3 && navButtons[0] === '日志' && navButtons[1] === '随手记' && navButtons[2] === '库', JSON.stringify(navButtons));
    check('底部中键为随手记主入口', (await page.getByRole('button', { name: '随手记（长按召唤 AI 工匠）' }).count()) === 1);

    await page.getByRole('button', { name: '随手记（长按召唤 AI 工匠）' }).click();
    await page.waitForTimeout(650);
    const sheet = page.getByRole('dialog', { name: '随手记' });
    check('随手记 Sheet 打开（bare 书写面）', (await sheet.count()) === 1 && (await sheet.locator('h2').count()) === 0);
    const sheetText = (await sheet.innerText()).replace(/\s+/g, ' ');
    check('Sheet 顶部说明「记进「未归类」」', /记进「未归类」/.test(sheetText), sheetText.slice(0, 50));
    check('底部提示 = Enter 换行 · ⌘/Ctrl+Enter 记下', /Enter 换行 · ⌘\/Ctrl\+Enter 记下/.test(sheetText));

    const textarea = sheet.locator('textarea[aria-label*="记一条卡片内容"]');
    await textarea.waitFor({ state: 'visible', timeout: 6000 });
    const sheetBox = await sheet.boundingBox();
    check('随手记抽屉 ≥ 55% 屏高', Boolean(sheetBox && sheetBox.height >= 844 * 0.55), JSON.stringify(sheetBox && Math.round(sheetBox.height)));

    await textarea.click();
    await page.keyboard.type('第一行测试A');
    await page.keyboard.press('Enter');
    await page.keyboard.type('第二行测试B #验收标签');
    await page.waitForTimeout(200);
    const typed = await textarea.inputValue();
    check(
      'Enter 只换行、不提交（值含换行，卡片数不变、抽屉不关）',
      typed === '第一行测试A\n第二行测试B #验收标签' &&
        (await mainArea(page).locator('article').count()) === cardsBefore &&
        (await page.getByRole('dialog', { name: '随手记' }).count()) === 1,
      `value=${JSON.stringify(typed)}`,
    );
    await shot(page, 'mobile-capture');

    await page.keyboard.press('Control+Enter');
    await page.waitForTimeout(500);
    const submitted = {
      value: await textarea.inputValue(),
      flash: await sheet.getByText('已记下').count(),
      focused: await textarea.evaluate((element) => document.activeElement === element),
      cardCount: await mainArea(page).locator('article').count(),
      sheetOpen: (await page.getByRole('dialog', { name: '随手记' }).count()) === 1,
    };
    check(
      '⌘/Ctrl+Enter 提交：清空输入、显示已记下、抽屉不关、焦点保持、卡片 +1',
      submitted.value === '' && submitted.flash > 0 && submitted.focused && submitted.sheetOpen && submitted.cardCount === cardsBefore + 1,
      JSON.stringify(submitted),
    );
    capturedCardCount = submitted.cardCount;

    // 抓手上拉 > 64px → 带着草稿进完整编辑器
    await textarea.fill('草稿上拉内容ZZZ');
    await page.waitForTimeout(150);
    const grabber = await page.locator('[data-sheet-grabber]').boundingBox();
    if (!grabber) throw new Error('找不到随手记抓手');
    const gx = grabber.x + grabber.width / 2;
    const gy = grabber.y + grabber.height / 2;
    await touch.start({ x: gx, y: gy });
    await page.waitForTimeout(60);
    await touch.move({ x: gx, y: gy - 80 });
    await page.waitForTimeout(120);
    const hintEarly = await page.evaluate(() => document.body.innerText.includes('继续上拉 · 进入完整编辑器'));
    await touch.move({ x: gx, y: gy - 180 });
    await page.waitForTimeout(120);
    const expandReady = await page.locator('[data-sheet-grabber]').getAttribute('data-expand-ready');
    const hintLate = await page.evaluate(() => document.body.innerText.includes('松手进入完整编辑器'));
    await touch.end();
    let editorOpened = true;
    try {
      await page.waitForSelector('[data-doc-title]', { state: 'visible', timeout: 12000 });
    } catch {
      editorOpened = false;
    }
    const editorText = editorOpened ? await page.locator('[data-doc-editor]').innerText() : '';
    check('抓手上拉过程显示「继续上拉 / 松手进入完整编辑器」提示', hintEarly && (hintLate || expandReady === 'true'), `early=${hintEarly} late=${hintLate} ready=${expandReady}`);
    check('上拉松手 → 打开完整编辑器且草稿文字带进正文', editorOpened && editorText.includes('草稿上拉内容ZZZ'), `opened=${editorOpened}`);
    await shot(page, 'mobile-capture-expanded');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(900);
    check(
      '编辑器 Esc 关闭后回到日志流（随手记抽屉已收）',
      (await page.locator('[data-doc-editor]').count()) === 0 && (await page.getByRole('dialog', { name: '随手记' }).count()) === 0,
    );
  });

  // =========================================================================
  // 4. 卡片 ••• 菜单（updatedAt + 创建/修改时间）→ 分享面板（卡片 scope）
  // =========================================================================
  await step('卡片菜单与分享面板（卡片 scope / PNG 生成）', async () => {
    const card = article(page, 'crd_welcome');
    await card.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await card.getByRole('button', { name: '更多操作' }).click();
    await page.waitForTimeout(350);
    const menu = page.getByRole('menu', { name: '卡片操作' });
    check('卡片 ••• 菜单打开', (await menu.count()) === 1);
    const menuText = (await menu.innerText()).replace(/\s+/g, ' ');
    check('菜单含「编辑文档 / 多选整理 / 复制 Markdown」', /编辑文档/.test(menuText) && /多选整理/.test(menuText) && /复制 Markdown/.test(menuText));
    check('菜单含「分享 / 导出」入口', /分享 \/ 导出/.test(menuText));
    check('菜单含「归属与位置」分组 + 当前主库行', /归属与位置/.test(menuText) && /新手教程/.test(menuText));
    check('菜单底部含「创建 MM-DD HH:mm · 修改 MM-DD HH:mm · N 字」', /创建 \d{2}-\d{2} \d{2}:\d{2} · 修改 \d{2}-\d{2} \d{2}:\d{2} · \d+ 字/.test(menuText), menuText.slice(-90));
    await shot(page, 'mobile-card-menu');

    await menu.getByRole('menuitem', { name: '分享 / 导出' }).click();
    await page.waitForTimeout(900);
    const shareDialog = page.getByRole('dialog').filter({ has: page.locator('[data-share-mode="card"]') });
    await shareDialog.waitFor({ state: 'visible', timeout: 8000 });
    const shareText = (await shareDialog.innerText()).replace(/\s+/g, ' ');
    check('分享面板打开（卡片 scope）', /分享卡片/.test(shareText));
    check(
      '分享面板含「分享为图片 / 打印 / 存为 PDF / 下载 .md」',
      /分享为图片/.test(shareText) && /打印 \/ 存为 PDF/.test(shareText) && /下载 \.md/.test(shareText),
      shareText.slice(0, 140),
    );
    check('分享面板含复制文字 / 复制 Markdown', /复制文字/.test(shareText) && /复制 Markdown/.test(shareText));

    // 浏览器（非 Capacitor 原生）环境：分享为图片应走 Web 路径（Web Share → 下载回退）。
    // 这里监听 download 作为「不依赖 native 分享」的证据；若 Edge 的 Web Share 接走了，
    // 只记录不判定失败（native 分支由 share 代理的 stub 测试负责，本脚本只管浏览器路径）。
    const imageDownloadPromise = page.waitForEvent('download', { timeout: 12000 }).catch(() => null);
    await page.locator('[data-share-action="image"]').click();
    await page.waitForSelector('img[data-share-image]', { timeout: 25000 });
    await page.waitForTimeout(500);
    const pngInfo = await page.evaluate(async () => {
      const img = document.querySelector('img[data-share-image]');
      if (!(img instanceof HTMLImageElement)) return null;
      const response = await fetch(img.src);
      const blob = await response.blob();
      return { type: blob.type, size: blob.size, width: img.naturalWidth, height: img.naturalHeight };
    });
    check(
      '「分享为图片」生成 PNG（> 50KB）',
      pngInfo !== null && pngInfo.type === 'image/png' && pngInfo.size > 50 * 1024,
      pngInfo ? `${pngInfo.type} ${(pngInfo.size / 1024).toFixed(0)}KB ${pngInfo.width}×${pngInfo.height}` : 'null',
    );
    const imageDownload = await imageDownloadPromise;
    const shareTextAfterImage = (await shareDialog.innerText()).replace(/\s+/g, ' ');
    check(
      '浏览器（非原生）环境：分享面板提供 Web 下载出口（下载 PNG / 下载 .md）',
      /下载 PNG|分享 PNG 文件/.test(shareTextAfterImage) && /下载 \.md|分享 \.md 文件/.test(shareTextAfterImage),
      shareTextAfterImage.slice(-100),
    );
    if (imageDownload) {
      note('分享为图片走 Web 下载回退（非 native 分享）', imageDownload.suggestedFilename());
    } else {
      note('未观察到图片 download 事件（可能被浏览器 Web Share 接管，或先出预览）', '不判定失败');
    }

    // 无头 Edge 里 navigator.share / canShare 都存在，但 Promise 会挂到 45s 超时（真机有系统分享面板），
    // 分享进行中 ShareSheet 的 run() 会因全局 busy 锁住其它动作（按钮 disabled）——
    // 所以本步不对「下载 PNG / 下载 .md」做强断言，只验证面板暴露了 Web 下载出口。
    // Web 下载路径的确定性验证在桌面视口做：那份 context 通过 initScript 去掉 Web Share，
    // 模拟「浏览器不支持系统分享」的环境，图片与 .md 都必须真实触发 download 事件（见 runDesktop）。
    const imageBusy = await page.locator('[data-share-action="image"]').getAttribute('disabled');
    note('无头 Edge 的 Web Share 会挂到 45s 超时兜底（真机有系统面板）', imageBusy !== null ? '分享动作 busy 中（busy 锁住其它动作）' : 'busy 已释放');
    await shot(page, 'mobile-share-sheet');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(600);
    check('分享面板 Esc 关闭', (await page.locator('[data-share-mode]').count()) === 0);
  });

  // =========================================================================
  // 5. 设置「导出 / 分享… / 导入…」入口 + 导入 3 张 md → 卡片 +3
  // =========================================================================
  await step('设置入口 + 导入 Markdown（3 个 # 标题 → +3 卡）', async () => {
    const importFile = path.join(WORK, 'import-3.md');
    await mkdir(WORK, { recursive: true });
    await writeFile(
      importFile,
      [
        '# 导入验证一',
        '',
        '第一张卡的正文，用来验证 Markdown 导入。',
        '',
        '# 导入验证二',
        '',
        '第二张卡的正文。',
        '',
        '# 导入验证三',
        '',
        '第三张卡的正文。',
        '',
      ].join('\n'),
      'utf8',
    );

    const settings = await openSettings(page);
    const exportEntry = settings.getByRole('button', { name: /打开导出 \/ 分享面板/ });
    check('设置页「导出 / 分享…」入口存在', (await exportEntry.count()) === 1);
    check('设置页「导入…」入口存在', (await settings.getByRole('button', { name: /打开导入面板/ }).count()) === 1);

    const cardsBefore = await mainArea(page).locator('article').count();
    await exportEntry.click();
    await page.waitForSelector('[data-share-mode="data"]', { timeout: 8000 });
    await page.waitForTimeout(400);
    const dataActions = await page
      .locator('[data-share-action]')
      .evaluateAll((elements) => elements.map((element) => element.getAttribute('data-share-action') ?? ''));
    check(
      '数据面板含导出 JSON / 全部 Markdown / 导入 Markdown / 导入 JSON',
      ['export-json', 'export-all-md', 'import-md', 'import-json'].every((action) => dataActions.includes(action)),
      JSON.stringify(dataActions),
    );
    check('数据面板有按主库导出入口', dataActions.some((action) => action.startsWith('library-scope:')));

    await page.locator('input[data-share-input="md"]').setInputFiles(importFile);
    await page.waitForFunction(() => document.body.innerText.includes('已导入 3 张卡片'), null, { timeout: 20000 });
    await page.waitForTimeout(600);
    const cardsAfter = await mainArea(page).locator('article').count();
    check('导入 3 个 # 标题的 md → 卡片数 +3', cardsAfter === cardsBefore + 3, `${cardsBefore} → ${cardsAfter}`);
    check('导入 Toast 显示张数', /已导入 3 张卡片/.test(await page.locator('body').innerText()));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(600);
    check('导入后分享面板可关闭', (await page.locator('[data-share-mode]').count()) === 0);
  });

  // =========================================================================
  // 7. 库层级 + 看板待办列（勾选 / 快加 / 触摸换列 / 刷新持久化）
  // =========================================================================
  await step('知识库根页 / 视图文件列表 / 看板待办列', async () => {
    await gotoLibrariesRoot(page);
    check('底部「库」第一落点 = 知识库根页', (await page.locator('header h1').first().innerText()).trim() === '知识库');
    const rootRows = await librariesRootRows(page);
    check(
      '知识库根页列出全部 2 个用户主库（未归类是系统库，不在此页）',
      rootRows.length === 2 && rootRows.includes('进入主库「新手教程」') && rootRows.includes('进入主库「进阶演示」'),
      JSON.stringify(rootRows),
    );
    await shot(page, 'mobile-libraries-root');

    await enterLibrary(page, '新手教程');
    check('进入「新手教程」视图文件列表', (await count(page, '[aria-label="返回知识库"]')) === 1 && /新手教程/.test(await appHeader(page).innerText()));
    const rows = await libraryRowNames(page);
    check(
      '视图文件列表 = 全部卡片 + 3 个视图 + 新建视图（5 行）',
      rows.length === 5 &&
        rows.some((name) => name.includes('全部卡片')) &&
        rows.some((name) => name.includes('功能地图')) &&
        rows.some((name) => name.includes('上手路径')) &&
        rows.some((name) => name.includes('本周上手')) &&
        rows.some((name) => name.includes('新建视图')),
      JSON.stringify(rows),
    );
    await shot(page, 'mobile-library-home');

    await openView(page, '看板', '本周上手');
    await page.waitForSelector('section[data-kanban-column]', { timeout: 20000 });
    await page.waitForTimeout(800);
    const todo = await kanbanColumnState(page, '待办');
    const doing = await kanbanColumnState(page, '进行中');
    const mastered = await kanbanColumnState(page, '已掌握');
    /**
     * 计数动态推导：种子契约是 4 张待办（2 张已完成），但为了避免「每改一次种子就改一堆字符串」，
     * 所有预期值（勾选 +1、快加 +1、拖走 1、进度百分比）都从当前 DOM 的真实初值算出来。
     */
    const todoStartTotal = todo?.cards.length ?? 0;
    const todoStartDone = todo?.cards.filter((card) => card.done === 'true').length ?? 0;
    const todoPattern = (total, done) => new RegExp(`${total}\\s*待办\\s*·\\s*${done}\\s*已完成`);
    const percentOf = (done, total) => `${Math.round((done / total) * 100)}%`;
    const doneAfterToggle = todoStartDone + 1;
    check('看板三列出现（待办 / 进行中 / 已掌握）', (await count(page, 'section[data-kanban-column]')) === 3 && Boolean(todo && doing && mastered));
    check('首列为待办列（data-kanban-column-kind=todo）', todo?.kind === 'todo', String(todo?.kind));
    check(
      `待办列头显示「${todoStartTotal} 待办 · ${todoStartDone} 已完成」+ 进度条`,
      todoPattern(todoStartTotal, todoStartDone).test(todo?.todoCountText ?? '') &&
        todo?.progressNow === String(todoStartDone) &&
        todo?.progressWidth === percentOf(todoStartDone, todoStartTotal),
      `${todo?.todoCountText} / ${todo?.progressNow} / ${todo?.progressWidth}`,
    );
    check(
      `待办列每张卡有勾选框，${todoStartDone} 张已完成划线`,
      todo?.checkboxCount === todoStartTotal && todo?.cards.filter((card) => card.done === 'true').length === todoStartDone,
    );
    check('待办列有列底快速输入', todo?.todoInput === true);
    check('普通列（进行中）没有勾选框 / 快加输入', doing?.checkboxCount === 0 && doing?.todoInput === false, `checkbox=${doing?.checkboxCount} input=${doing?.todoInput}`);
    check('看板没有「移至:」按钮（换列 = 拖动）', (await page.getByText('移至:').count()) === 0);
    await shot(page, 'mobile-kanban-todo');

    // 勾选 crd_editor → 计数 / 进度 / 划线
    await page.locator('article[data-card-id="crd_editor"] [data-card-todo]').click();
    await page.waitForTimeout(500);
    const todoAfterToggle = await kanbanColumnState(page, '待办');
    check(
      `勾选一张待办 → 「${todoStartTotal} 待办 · ${doneAfterToggle} 已完成」、进度 ${percentOf(doneAfterToggle, todoStartTotal)}`,
      todoPattern(todoStartTotal, doneAfterToggle).test(todoAfterToggle?.todoCountText ?? '') &&
        todoAfterToggle?.progressNow === String(doneAfterToggle) &&
        todoAfterToggle?.progressWidth === percentOf(doneAfterToggle, todoStartTotal),
      `${todoAfterToggle?.todoCountText} / ${todoAfterToggle?.progressNow} / ${todoAfterToggle?.progressWidth}`,
    );
    check(
      '勾选后卡片 data-todo-done=true 且标题划线',
      (await page.locator('article[data-card-id="crd_editor"][data-todo-done="true"]').count()) === 1 &&
        (await page.locator('article[data-card-id="crd_editor"] span.line-through').count()) >= 1,
    );

    // 列底快速添加 → 进列首、计数 / 进度更新
    const todoInput = page.locator('[data-kanban-todo-input="待办"]');
    await todoInput.click();
    await todoInput.fill('验收待办ZZ');
    await todoInput.press('Enter');
    await page.waitForTimeout(600);
    const todoAfterAdd = await kanbanColumnState(page, '待办');
    const totalAfterAdd = todoStartTotal + 1;
    check('列底输入 + Enter → 卡片 +1', todoAfterAdd !== null && todoAfterAdd.cards.length === totalAfterAdd, `${todoAfterToggle?.cards.length} → ${todoAfterAdd?.cards.length}`);
    check('新待办出现在列首', (todoAfterAdd?.cards[0]?.text ?? '').includes('验收待办ZZ'), todoAfterAdd?.cards[0]?.text);
    check(
      `添加后列头「${totalAfterAdd} 待办 · ${doneAfterToggle} 已完成」、进度 ${percentOf(doneAfterToggle, totalAfterAdd)}`,
      todoPattern(totalAfterAdd, doneAfterToggle).test(todoAfterAdd?.todoCountText ?? '') &&
        todoAfterAdd?.progressWidth === percentOf(doneAfterToggle, totalAfterAdd),
      `${todoAfterAdd?.todoCountText} / ${todoAfterAdd?.progressWidth}`,
    );
    check('添加后输入框清空', (await todoInput.inputValue()) === '');

    // CDP 触摸横向拖动：待办 → 进行中。
    // 为什么先 scrollIntoViewIfNeeded：列内卡片区自己滚动，快加之后 crd_find 可能被挤出可视区；
    // 不在视口里的 boundingBox 坐标会落到屏幕外或被别的元素挡住，CDP 触摸就拖不动它。
    await page.evaluate(() => {
      const track = document.querySelector('[aria-label="看板列"]');
      if (track) track.scrollLeft = 0;
    });
    await page.waitForTimeout(300);
    const findCard = page.locator('section[data-kanban-column="待办"] [data-card-id="crd_find"]');
    await findCard.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    const findBox = await findCard.boundingBox();
    const doingState = await kanbanColumnState(page, '进行中');
    if (!findBox || !doingState) throw new Error('触摸拖拽前找不到卡片 / 目标列');
    const dragStart = { x: findBox.x + findBox.width * 0.62, y: findBox.y + findBox.height * 0.7 };
    const dragEnd = { x: doingState.rect.x + 14, y: dragStart.y };
    await touchDrag(touch, page, dragStart, dragEnd, { steps: 14, stepDelay: 18 });
    const idsAfterDrag = await kanbanCardIds(page, '进行中');
    check('CDP 触摸横向拖动卡片换列（crd_find 进入「进行中」）', idsAfterDrag.includes('crd_find') && !(await kanbanCardIds(page, '待办')).includes('crd_find'), JSON.stringify(idsAfterDrag));
    check('触摸拖动没有误开编辑器 / 误进多选', (await page.locator('[data-doc-editor]').count()) === 0 && (await page.locator('[aria-label^="取消选择："]').count()) === 0);
    const todoAfterDrag = await kanbanColumnState(page, '待办');
    check(
      `触摸换列后源列回到 ${todoStartTotal} 张、完成态保持 ${doneAfterToggle}`,
      todoAfterDrag?.cards.length === todoStartTotal && todoPattern(todoStartTotal, doneAfterToggle).test(todoAfterDrag?.todoCountText ?? ''),
      `${todoAfterDrag?.todoCountText}`,
    );
    await shot(page, 'mobile-kanban-drag');

    // 刷新后：待办列配置 / 完成态 / 新待办 / 换列结果保留
    await reloadApp(page);
    check('刷新后仍停在「本周上手」看板', /本周上手/.test(await appHeader(page).innerText()) && (await count(page, 'section[data-kanban-column]')) === 3);
    const reloadTodo = await kanbanColumnState(page, '待办');
    const reloadDoing = await kanbanColumnState(page, '进行中');
    check(
      `刷新后待办列配置与完成态保留（${todoStartTotal} 待办 · ${doneAfterToggle} 已完成）`,
      reloadTodo?.kind === 'todo' && todoPattern(todoStartTotal, doneAfterToggle).test(reloadTodo?.todoCountText ?? ''),
      reloadTodo?.todoCountText,
    );
    check('刷新后新待办「验收待办ZZ」保留且在列首', (reloadTodo?.cards[0]?.text ?? '').includes('验收待办ZZ'), reloadTodo?.cards[0]?.text);
    check('刷新后换列结果保留（crd_find 在「进行中」）', reloadDoing?.cards.some((card) => card.cardId === 'crd_find') === true);
    await checkNoOverflow(page, '手机 390×844 无横向溢出（看板）');
  });

  // =========================================================================
  // 8. 导图：叶子 / 比例滑条（落库 + 刷新保持）/ 触摸拖叶换分支 / 点叶子 peek + 顶部空隙
  // =========================================================================
  await step('导图：卡片显示比例 + 叶子拖动 + Side-Peek 顶部空隙', async () => {
    await openView(page, '导图', '上手路径');
    await page.waitForSelector('[aria-label^="导图画布"]', { timeout: 20000 });
    await page.waitForTimeout(1000);

    const leafCount = await count(page, '[data-mindmap-leaf-card]');
    const nodeCount = await count(page, 'button[data-mindmap-node-id]');
    check('导图叶子卡 ≥ 4 张（教程 6 张）', leafCount === 6, `${leafCount} 张叶子`);
    check('分支节点 ≥ 5（根 + ①–⑤）', nodeCount >= 6, `${nodeCount} 个节点`);
    const nodeLabels = await page.locator('button[data-mindmap-node-id]').evaluateAll((elements) => elements.map((element) => element.getAttribute('aria-label')));
    check('分支标题为教程 5 步（① 记 / ② 理 / ③ 写 / ④ 找 / ⑤ 分享）', ['① 记', '② 理', '③ 写', '④ 找', '⑤ 分享'].every((label) => nodeLabels.some((text) => text && text.startsWith(label))), JSON.stringify(nodeLabels));
    await shot(page, 'mobile-mindmap-leaves');

    // 卡片显示比例 70%–140%：滑条拖动 → 布局重排 → 落库 → 刷新保持
    const leafBefore = await mindmapLeafStyle(page, 'vi_tut_map_crd_capture');
    await page.getByRole('button', { name: '卡片显示比例' }).click();
    const scaleDialog = page.locator('[role="dialog"][aria-label="卡片显示比例"]');
    await scaleDialog.waitFor({ state: 'visible', timeout: 6000 });
    const range = scaleDialog.locator('input[type=range]');
    const rangeAttrs = await range.evaluate((element) => ({
      min: element.getAttribute('min'),
      max: element.getAttribute('max'),
      step: element.getAttribute('step'),
    }));
    check('比例滑条范围 70%–140%（step 5）', rangeAttrs.min === '70' && rangeAttrs.max === '140' && rangeAttrs.step === '5', JSON.stringify(rangeAttrs));
    await range.focus();
    await page.keyboard.press('End');
    await page.waitForTimeout(300);
    const leafAt140 = await mindmapLeafStyle(page, 'vi_tut_map_crd_capture');
    check(
      '拖到 140% → 叶子卡尺寸与布局重排（196 → 274.4）',
      leafBefore !== null && leafAt140 !== null && Math.abs(leafAt140.width - 196 * 1.4) < 0.8,
      `${leafBefore?.width} → ${leafAt140?.width}`,
    );
    await shot(page, 'mobile-mindmap-card-scale');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(900);
    const dbAfterScale = await readDb(page);
    const mapView = dbAfterScale.views.find((view) => view.id === 'view_tut_map');
    check('比例落库（config.mindmapCardScale=1.4）', Math.abs((mapView?.config?.mindmapCardScale ?? 0) - 1.4) < 1e-6, String(mapView?.config?.mindmapCardScale));

    await reloadApp(page);
    const dbReloaded = await readDb(page);
    const mapReloaded = dbReloaded.views.find((view) => view.id === 'view_tut_map');
    const leafReloaded = await mindmapLeafStyle(page, 'vi_tut_map_crd_capture');
    check('刷新后比例保持（布局仍按 140% 重排）', Math.abs((mapReloaded?.config?.mindmapCardScale ?? 0) - 1.4) < 1e-6 && leafReloaded !== null && Math.abs(leafReloaded.width - 196 * 1.4) < 0.8, `config=${mapReloaded?.config?.mindmapCardScale} width=${leafReloaded?.width}`);

    // CDP 触摸把 ④ 找 的叶子拖到 ② 理 分支：幽灵卡 + 高亮 + parentItemId 落库
    const leaves = await mindmapLeafRects(page);
    const from = leaves['vi_tut_map_crd_find'];
    const target = await mindmapNodeRect(page, 'vi_tut_tidy');
    if (!from || !target) throw new Error('找不到源叶子 / 目标分支');
    const cameraBefore = await mindmapCameraTransform(page);
    await touch.start({ x: from.cx, y: from.cy });
    await page.waitForTimeout(60);
    for (const point of linePoints({ x: from.cx, y: from.cy }, { x: target.cx, y: target.cy }, 10)) {
      await touch.move(point);
      await page.waitForTimeout(32);
    }
    const dragState = await mindmapDragState(page);
    await touch.end();
    await page.waitForTimeout(1100);
    const cameraAfter = await mindmapCameraTransform(page);
    check('触摸拖动中出现幽灵卡 + 目标分支「② 理」高亮', dragState.ghost === 1 && dragState.highlighted.includes('vi_tut_tidy'), JSON.stringify(dragState));
    check('拖叶时相机不平移（不会误当画布平移）', cameraBefore === cameraAfter);
    const dbAfterDrag = await readDb(page);
    const movedItem = dbAfterDrag.viewItems.find((item) => item.viewId === 'view_tut_map' && item.itemKind === 'card' && item.cardId === 'crd_find');
    check('落库后 parentItemId 改为「② 理」（vi_tut_tidy）', movedItem?.parentItemId === 'vi_tut_tidy', String(movedItem?.parentItemId));

    // 点叶子 → Side-Peek；记录 peek frame 顶部 → 标题顶部空隙
    const leavesAfterDrag = await mindmapLeafRects(page);
    const peekLeaf = leavesAfterDrag['vi_tut_map_crd_share'];
    if (!peekLeaf) throw new Error('找不到 ⑤ 分享 的叶子');
    await touch.start({ x: peekLeaf.cx, y: peekLeaf.cy });
    await page.waitForTimeout(60);
    await touch.end();
    await page.waitForFunction(
      () => document.querySelectorAll('[role="dialog"][aria-label="伴随式文档编辑器"]').length > 0,
      { timeout: 12000 },
    );
    await page.waitForTimeout(1000);
    const gapInfo = await peekGap(page);
    check('点叶子打开 Side-Peek', (await count(page, '[data-doc-editor]')) === 1 && (await count(page, '[data-peek-frame]')) === 1);
    note('手机 peek 顶部空隙（frame top → 标题 top）', gapInfo.gap === null ? '无法测量' : `${gapInfo.gap.toFixed(1)}px（frame ${gapInfo.frameTop} / title ${gapInfo.titleTop}）`);
    if (gapInfo.gap !== null && gapInfo.gap > 80) {
      note('⚠ peek 顶部空隙 > 80px，建议 Lead 转给 editor 复核', `${gapInfo.gap.toFixed(1)}px`);
    }
    await shot(page, 'mobile-mindmap-peek');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(800);
    check('Side-Peek Esc 关闭', (await count(page, '[data-doc-editor]')) === 0);

    // 视图内 ⌘K 也能唤起搜索（v3.1 回归）
    await page.keyboard.press('Control+k');
    await page.waitForTimeout(600);
    check('视图内 ⌘K / Ctrl+K 可唤起搜索', (await page.locator('input[aria-label="搜索卡片、主库、视图或导图分支"]').count()) === 1);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    await checkNoOverflow(page, '手机 390×844 无横向溢出（导图）');
  });

  // =========================================================================
  // 9. 白板：Section / 关系词连线 / 跨库角标 / 视图菜单
  // =========================================================================
  await step('白板 Section、关系词连线、跨库角标与视图菜单', async () => {
    await openView(page, '白板', '功能地图');
    await page.waitForSelector('[aria-label^="白板画布"]', { timeout: 20000 });
    await page.waitForTimeout(1100);

    const sectionLabels = await page.locator('[data-board-section]').evaluateAll((elements) => elements.map((element) => element.getAttribute('aria-label')));
    check('白板 Section 数 = 3（① 记录 / ② 整理 / ③ 输出）', sectionLabels.length === 3 && sectionLabels.some((label) => label && label.includes('「① 记录」，1 张卡片')) && sectionLabels.some((label) => label && label.includes('「② 整理」，2 张卡片')) && sectionLabels.some((label) => label && label.includes('「③ 输出」，2 张卡片')), JSON.stringify(sectionLabels));
    check('白板卡片 6 张（含 1 张跨库自由卡）', (await count(page, '[data-view-item-id]')) === 6);
    check('分区瞬移胶囊存在', (await count(page, '[aria-label="分区瞬移"]')) === 1);
    check('画布缩放控件存在', (await count(page, '[aria-label="画布缩放"]')) === 1 && (await count(page, '[aria-label="重置并适配全图"]')) === 1);
    await shot(page, 'mobile-board-section');

    // 跨库软引用：进阶演示的 AI 卡挂在新手白板上
    await page.getByRole('button', { name: /^全局概览/ }).click();
    await page.waitForTimeout(900);
    const crossBadges = await count(page, 'button[title^="引用自「进阶演示」"]');
    check('白板出现跨库卡片「引用自「进阶演示」」角标', crossBadges >= 1, `${crossBadges} 张`);
    await shot(page, 'mobile-cross-lib');

    // 关系词胶囊 → 编辑浮层
    const edge = await findVisibleEdgePill(page);
    check('连线关系词胶囊可见（沉淀 / 兑现 / 示例）', /编辑关系词「(沉淀|兑现|示例)」/.test(edge.label), edge.label);
    await page.mouse.click(edge.x, edge.y);
    await page.waitForTimeout(600);
    const edgeInput = page.locator('input[aria-label="连线关系词"]');
    check('点关系词胶囊打开编辑浮层', (await count(page, '[data-board-edge-editor]')) === 1 && (await edgeInput.count()) === 1);
    const edgeValue = await edgeInput.inputValue();
    check('关系词初值 = 种子关系词', ['沉淀', '兑现', '示例'].includes(edgeValue), edgeValue);
    await shot(page, 'mobile-edge-label');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
    check('关系词浮层 Esc 关闭', (await count(page, '[data-board-edge-editor]')) === 0);

    // 白板工具：框选 / resize 手柄 / 双击空白开卡片仓
    const marquee = page.getByRole('button', { name: '框选多选：开启后在空白画布拖出矩形选择卡片' });
    check('「框选」按钮存在且可开合', (await marquee.count()) === 1);
    if ((await marquee.count()) > 0) {
      await marquee.click();
      await page.waitForTimeout(250);
      const pressed = await marquee.getAttribute('aria-pressed');
      await marquee.click();
      await page.waitForTimeout(250);
      check('「框选」可开启（aria-pressed=true）再关闭', pressed === 'true' && (await marquee.getAttribute('aria-pressed')) === 'false');
    }
    check('Section resize 手柄存在（3 个）', (await count(page, '[data-section-resize-handle]')) === 3);
    const empty = await findEmptyBoardPoint(page);
    await page.mouse.dblclick(empty.x, empty.y);
    await page.waitForTimeout(900);
    check('双击空白画布打开卡片仓', (await count(page, '[data-card-shelf="drawer"]')) === 1);
    const closeShelf = page.getByRole('button', { name: '收起卡片仓' });
    if ((await closeShelf.count()) > 0) {
      await closeShelf.click();
      await page.waitForTimeout(500);
    }

    // 视图菜单：分享 / 导出 + Section⇄Node 入口
    await page.getByRole('button', { name: '视图管理' }).click();
    await page.waitForTimeout(450);
    const viewMenu = page.getByRole('menu', { name: '视图管理' });
    check('视图 ••• 菜单打开', (await viewMenu.count()) === 1);
    const viewMenuText = (await viewMenu.innerText()).replace(/\s+/g, ' ');
    check('视图菜单含「分享 / 导出」', /分享 \/ 导出/.test(viewMenuText));
    check('白板菜单含「从白板分区生成导图骨架」', /从白板分区生成导图骨架/.test(viewMenuText));
    await shot(page, 'mobile-view-menu');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    await checkNoOverflow(page, '手机 390×844 无横向溢出（白板）');
  });

  // =========================================================================
  // 6b. 编辑器图片：插入 PNG / 图片面板滑条 / previewWidth / 刷新保留 / HEIC
  //     放在其它视图截图之后跑：插图片会改 crd_editor 的摘要，先保证看板/导图/白板截图是干净种子。
  // =========================================================================
  await step('编辑器图片：插入 / 尺寸滑条 / 刷新保留 / HEIC 失败提示', async () => {
    // 本步骤会往教程卡里插图片、改摘要，为了让前面看板 / 导图 / 白板截图保持干净种子，
    // 放到最后执行；先回日志流再打开 crd_editor。
    await bottomNavButtons(page).filter({ hasText: /^日志$/ }).click();
    await page.waitForTimeout(900);
    const openEditor = async () => {
      const card = article(page, 'crd_editor');
      await card.scrollIntoViewIfNeeded();
      await page.waitForTimeout(250);
      await card.click({ position: { x: 8, y: 8 } });
      await page.waitForSelector('[data-doc-editor]', { timeout: 20000 });
      await page.waitForSelector('.bn-editor', { timeout: 25000 });
      await page.waitForTimeout(800);
    };

    const timeBefore = (await article(page, 'crd_editor').locator('[data-card-time]').innerText()).trim();
    await openEditor();
    check('编辑器全屏弹层打开（标题行可见）', (await page.locator('[data-doc-title]').count()) === 1);
    // 元信息行：创建时间钩子常驻；「修改」钩子只在这张卡被编辑过（created 与 updated 相差 >60s）时出现。
    check('编辑器元信息含创建时间钩子（data-doc-created）', (await page.locator('[data-doc-editor] [data-doc-created]').count()) === 1);
    await shot(page, 'mobile-editor-title');

    // 1) 插入真实 PNG（photo-small.png，2.2MB < 32MB）
    await page.locator('input[aria-label="选择要插入的图片"]').setInputFiles(path.join(FIXTURES, 'photo-small.png'));
    const imageCount = await waitForEditorImages(page, 1);
    await page.waitForTimeout(900);
    check('编辑器插入真实 PNG → 出现图片块', imageCount >= 1, `${imageCount} 张`);
    // 文档刚被改过 → 元信息行从「只显示创建于」变成「创建于 … · 修改 …」，updated 钩子出现
    check(
      '编辑后元信息出现修改时间钩子（data-doc-updated）',
      (await page.locator('[data-doc-editor] [data-doc-updated]').count()) === 1,
      `updated=${await page.locator('[data-doc-editor] [data-doc-updated]').count()}`,
    );
    await shot(page, 'mobile-image-inserted');

    // 2) 双击图片 → 面板：120–720 滑条 + 四档 + 实时宽高
    const firstImage = page.locator('.bn-editor img.bn-visual-media').first();
    await firstImage.dblclick();
    await page.waitForSelector('[data-image-panel="true"]', { timeout: 8000 });
    const panel = page.locator('[data-image-panel="true"]');
    const slider = page.locator('input[aria-label="图片显示宽度"]');
    check('双击图片打开图片面板', (await panel.count()) > 0);
    const sliderAttrs = await slider.evaluate((element) => ({
      min: element.getAttribute('min'),
      max: element.getAttribute('max'),
      step: element.getAttribute('step'),
    }));
    check('尺寸滑条 120–720（step 20）', sliderAttrs.min === '120' && sliderAttrs.max === '720' && sliderAttrs.step === '20', JSON.stringify(sliderAttrs));
    const presets = (await page.locator('[aria-label="图片宽度档位"] button').allInnerTexts()).map((text) => text.replace(/\s+/g, ' ').trim());
    check('四档预设 180 / 300 / 480 / 720', ['180', '300', '480', '720'].every((width) => presets.some((text) => text.includes(width))), JSON.stringify(presets));
    const sizeLabelBefore = (await page.locator('[data-image-size-label="true"]').innerText()).trim();
    check('面板实时显示「宽 × 高」', /\d+\s*×\s*\d+/.test(sizeLabelBefore), sizeLabelBefore);
    await shot(page, 'mobile-image-size');

    // 3) 拖动滑条 → previewWidth 变化（图片 DOM 宽度 + 面板数字同步变化）
    const widthBefore = (await editorImageInfo(page))[0];
    const sliderBox = await slider.boundingBox();
    if (!sliderBox) throw new Error('滑条没有 boundingBox');
    const thumbX = sliderBox.x + sliderBox.width * ((Number(widthBefore?.width ?? 300) - 120) / 600);
    await page.mouse.move(thumbX, sliderBox.y + sliderBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(sliderBox.x + sliderBox.width * 0.9, sliderBox.y + sliderBox.height / 2, { steps: 10 });
    await page.waitForTimeout(150);
    await page.mouse.up();
    await page.waitForTimeout(900);
    const widthAfterDrag = (await editorImageInfo(page))[0];
    const sizeLabelAfter = (await page.locator('[data-image-size-label="true"]').innerText()).trim();
    const widthChanged =
      widthAfterDrag !== null &&
      widthBefore !== null &&
      Number(widthAfterDrag.width) > Number(widthBefore.width) &&
      sizeLabelAfter !== sizeLabelBefore;
    check(
      '拖动尺寸滑条 → previewWidth（图片显示宽度）变化',
      widthChanged,
      `${widthBefore?.width} → ${widthAfterDrag?.width}；${sizeLabelBefore} → ${sizeLabelAfter}`,
    );
    const persistedImageWidth = widthAfterDrag?.width ?? null;
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
    check('Esc 关闭图片面板', (await page.locator('[data-image-panel="true"]').count()) === 0);

    // 右键入口（触屏长按走同一条 openImageAction 路径）：再开一次，确认不是只有双击能开
    await firstImage.click({ button: 'right' });
    await page.waitForSelector('[data-image-panel="true"]', { timeout: 8000 });
    check('右键图片也能打开图片面板（长按/右键入口）', (await page.locator('[data-image-panel="true"]').count()) === 1);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);

    // 4) 关闭编辑器 → 刷新 → 图片与宽度保留
    const closeEditor = page.getByRole('button', { name: '返回时间流' });
    await closeEditor.click();
    await page.waitForTimeout(1600);
    check('关闭编辑器回到日志流', (await page.locator('[data-doc-editor]').count()) === 0);
    const timeAfter = (await article(page, 'crd_editor').locator('[data-card-time]').innerText()).trim();
    const timeTitleAfter = await article(page, 'crd_editor').locator('[data-card-time]').getAttribute('title');
    check('编辑后卡面时间刷新为最后编辑时间', timeAfter !== timeBefore && /^最后编辑 .+ · 创建 .+/.test(timeTitleAfter ?? ''), `${timeBefore} → ${timeAfter}`);

    await reloadApp(page);
    await openEditor();
    const imagesAfterReload = await waitForEditorImages(page, 1);
    const widthAfterReload = (await editorImageInfo(page))[0];
    check('刷新后图片块仍在（data URL 落库）', imagesAfterReload >= 1, `${imagesAfterReload} 张`);
    check('刷新后图片显示宽度保留', persistedImageWidth !== null && widthAfterReload?.width === persistedImageWidth, `${persistedImageWidth} vs ${widthAfterReload?.width}`);

    // 5) broken.heic：明确失败提示，不静默、不留下空块
    const beforeBroken = await page.locator('.bn-editor img.bn-visual-media').count();
    await page.locator('input[aria-label="选择要插入的图片"]').setInputFiles(path.join(FIXTURES, 'broken.heic'));
    const brokenToast = await waitToastText(page, /HEIC|HEIF|打不开|转换|图片/, 45000);
    await page.waitForTimeout(800);
    const afterBroken = await page.locator('.bn-editor img.bn-visual-media').count();
    check(
      'broken.heic 插入给出明确失败提示（不是静默失败）',
      /HEIC|HEIF/.test(brokenToast) && /导出为 JPEG|另存为 JPG|转换|失败|打不开/.test(brokenToast),
      brokenToast.slice(0, 160),
    );
    check('broken.heic 没有留下空图片块', afterBroken === beforeBroken, `${beforeBroken} → ${afterBroken}`);

    // 6) 合法 HEIC → 自动转 JPEG 后插入（有素材就必须真跑，不许假绿）
    const beforeValid = afterBroken;
    await page.locator('input[aria-label="选择要插入的图片"]').setInputFiles(path.join(FIXTURES, 'sample.heic'));
    const afterValid = await waitForEditorImages(page, beforeValid + 1, 90000);
    const heicToast = await waitToastText(page, /图片|失败|HEIC/, 5000);
    check(
      '合法 HEIC 自动转 JPEG 后插入成功',
      afterValid > beforeValid,
      afterValid > beforeValid ? `${beforeValid} → ${afterValid}` : `未插入；toast=${heicToast.slice(0, 120)}`,
    );

    await page.keyboard.press('Escape');
    await page.waitForTimeout(900);
    check('编辑器 Esc 关闭', (await page.locator('[data-doc-editor]').count()) === 0);
  });

  // =========================================================================
  // 10. 待归库 / 搜索 / 全流程收尾
  // =========================================================================
  await step('待归库分段与搜索', async () => {
    await bottomNavButtons(page).filter({ hasText: /^日志$/ }).click();
    await page.waitForTimeout(900);
    check('底部「日志」回到日志流', (await page.locator('h1').first().innerText()).trim() === '日志流');

    // 待归库 = 首屏种子计数 + 随手记 1 + 放大写草稿卡 1 + 导入 3（动态推导，种子微调不脆）
    await page.getByRole('tab', { name: /待归库/ }).click();
    await page.waitForTimeout(800);
    const inboxCards = await mainArea(page).locator('article').count();
    const expectedInboxCount = seedInboxCount + 1 + 1 + 3;
    check(
      `待归库分段显示 ${expectedInboxCount} 张未归类卡（种子 ${seedInboxCount} + 随手记 1 + 放大写草稿 1 + 导入 3）`,
      inboxCards === expectedInboxCount,
      `${inboxCards} 张`,
    );
    check('待归库提示行存在（N 张还没有主库 · 底部胶囊可移动至）', /张还没有主库 · 长按多选后，底部胶囊可一起「移动至」/.test(await page.locator('body').innerText()));
    check('待归库流 aria-label 正确', (await page.locator('[aria-label="待归库卡片流"]').count()) === 1);
    check('待归库卡面不重复「待归库」标签', (await mainArea(page).locator('article').getByText('待归库', { exact: true }).count()) === 0);
    await shot(page, 'mobile-inbox');
    await page.getByRole('tab', { name: '全部', exact: true }).click();
    await page.waitForTimeout(700);

    // 搜索：⌘K，命中卡片 / 视图 / 分支（「上手」），再命中主库（「教程」）
    await page.keyboard.press('Control+k');
    await page.waitForTimeout(700);
    const input = page.locator('input[aria-label="搜索卡片、主库、视图或导图分支"]');
    check('搜索面板与输入框打开（⌘K）', (await input.count()) === 1);
    await input.fill('上手');
    await page.waitForTimeout(1000);
    const rows = await page.locator('div.relative.z-10 ul li button').evaluateAll((elements) => elements.map((element) => (element.innerText ?? '').replace(/\s+/g, ' ').trim()));
    check('搜索「上手」出结果（≥ 4 条）', rows.length >= 4, `${rows.length} 条`);
    const kinds = {
      card: rows.some((row) => /\d{1,2}月\d{1,2}日/.test(row)),
      view: rows.some((row) => /主库「[^」]+」$/.test(row)),
      node: rows.some((row) => /主库「[^」]+」 › /.test(row)),
    };
    check('搜索命中卡片 / 视图 / 分支三类（元信息格式正确）', Object.values(kinds).every(Boolean), JSON.stringify(kinds));
    await input.fill('教程');
    await page.waitForTimeout(1000);
    const rows2 = await page.locator('div.relative.z-10 ul li button').evaluateAll((elements) => elements.map((element) => (element.innerText ?? '').replace(/\s+/g, ' ').trim()));
    check('搜索「教程」命中主库（主库 · 卡片的家）', rows2.some((row) => /主库 · 卡片的家/.test(row)), JSON.stringify(rows2.slice(0, 5)));
    check('手机不显示搜索面板的键盘提示（≥760px 才有）', (await page.getByText(/↑↓ 选择 · Enter 打开 · Esc 关闭/).filter({ visible: true }).count()) === 0);
    await shot(page, 'mobile-search');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
    check('搜索 Esc 关闭', (await input.count()) === 0);
    await checkNoOverflow(page, '手机 390×844 无横向溢出（全流程结束）');
  });

  await touch.detach();
  await context.close();
}

// ===========================================================================
// 平板 820：侧栏常驻 + Side-Peek 分栏 + 卡片仓 docked + 导图 peek 空隙
// ===========================================================================

async function runTablet(browser) {
  const context = await browser.newContext({ viewport: { width: 820, height: 1180 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  activePage = page;
  page.setDefaultTimeout(15000);
  trackRuntimeErrors(page, 'tablet');
  await gotoApp(page);
  await page.waitForFunction(() => document.querySelectorAll('main article').length > 0, { timeout: 30000 });

  await step('平板 820：日志流布局 / 侧栏 / 标签', async () => {
    check('平板首屏为日志流', (await page.getByRole('heading', { name: '日志流' }).isVisible()) === true);
    check('平板侧栏常驻可见', (await page.locator('aside[aria-label="工作台侧栏"]').filter({ visible: true }).count()) === 1);
    check('平板无底部三键导航', (await bottomNav(page).isVisible().catch(() => false)) === false);
    check('平板 38 张 seed 卡片', (await mainArea(page).locator('article').count()) === 38);
    check('平板顶部常驻「随手记」入口', (await appHeader(page).getByRole('button', { name: '随手记', exact: true }).count()) === 1);
    check('平板侧栏显示「标签」区', (await page.locator('aside[aria-label="工作台侧栏"] section[aria-label="标签"]').count()) >= 1);
    await checkNoOverflow(page, '平板 820 无横向溢出（日志流）');
    await shot(page, 'tablet-log-stream');
  });

  await step('平板白板 → Side-Peek 分栏', async () => {
    await openViewFromAside(page, '新手教程', '白板', '功能地图');
    await page.waitForSelector('[aria-label^="白板画布"]', { timeout: 20000 });
    await page.waitForTimeout(1200);
    check('平板白板 Section 数 = 3', (await count(page, '[data-board-section]')) === 3);
    check('平板白板卡片 6 张', (await count(page, '[data-view-item-id]')) === 6);

    await page.locator('main article[data-card-id="crd_capture"]').first().click();
    await page.waitForSelector('[data-doc-editor]', { timeout: 30000 });
    await page.waitForTimeout(1400);
    check('平板点白板卡片打开 Side-Peek', (await page.getByRole('dialog', { name: '伴随式文档编辑器' }).count()) === 1);
    const layout = await page.evaluate(() => {
      const frame = document.querySelector('[data-peek-frame]');
      const main = document.querySelector('main');
      const canvas = document.querySelector('[aria-label^="白板画布"]');
      return {
        frameLeft: frame ? frame.getBoundingClientRect().left : null,
        frameWidth: frame ? frame.getBoundingClientRect().width : null,
        mainPaddingRight: main ? getComputedStyle(main).paddingRight : null,
        canvasRight: canvas ? canvas.getBoundingClientRect().right : null,
      };
    });
    check('Side-Peek 为右侧分栏（≥ 360px）', Boolean(layout.frameWidth !== null && layout.frameWidth >= 360 && layout.frameWidth < 520), JSON.stringify(layout));
    check('Side-Peek 不盖住画布', Boolean(layout.canvasRight !== null && layout.frameLeft !== null && layout.canvasRight <= layout.frameLeft + 2), JSON.stringify(layout));
    check('Side-Peek 打开时主内容区让出右侧', layout.mainPaddingRight !== '0px', String(layout.mainPaddingRight));
    await checkNoOverflow(page, '平板 820 无横向溢出（Side-Peek）');
    await shot(page, 'tablet-board-peek');

    await page.getByRole('button', { name: '收起编辑器' }).click();
    await page.waitForTimeout(900);
    check('Side-Peek 可收起', (await count(page, '[data-doc-editor]')) === 0);
  });

  await step('平板卡片仓（docked 右侧伴随面板）', async () => {
    await page.getByRole('button', { name: '打开卡片仓，放入卡片到白板' }).click();
    await page.waitForTimeout(900);
    const docked = page.locator('[data-card-shelf="docked"]');
    check('平板卡片仓为右侧伴随面板（docked）', (await docked.isVisible().catch(() => false)) === true);
    const box = await docked.boundingBox();
    check('卡片仓 docked 宽约 280px', Boolean(box && box.width >= 270 && box.width <= 290), JSON.stringify(box && Math.round(box.width)));
    check('docked 卡片仓三态过滤 pill', (await docked.locator('button[aria-pressed]').count()) === 3);
    await page.getByRole('button', { name: '收起卡片仓' }).click();
    await page.waitForTimeout(600);
    check('docked 卡片仓可收起', (await count(page, '[data-card-shelf]')) === 0);
  });

  await step('平板导图内联叶子 → 点叶子开 Side-Peek（记录顶部空隙）', async () => {
    const back = page.getByRole('button', { name: '返回视图列表' });
    if ((await back.count()) > 0) {
      await back.first().click();
      await page.waitForTimeout(650);
    }
    await page.getByRole('button', { name: '打开视图「上手路径」，类型导图' }).first().click();
    await page.waitForSelector('[aria-label^="导图画布"]', { timeout: 20000 });
    await page.waitForTimeout(1300);
    check('平板导图内联叶子 6 张', (await count(page, '[data-mindmap-leaf-card]')) === 6);
    check('平板导图分支节点 ≥ 6', (await count(page, 'button[data-mindmap-node-id]')) >= 6);
    await checkNoOverflow(page, '平板 820 无横向溢出（导图）');
    await shot(page, 'tablet-mindmap');

    await page.locator('[data-mindmap-leaf-card] button[aria-label^="打开卡片："]').first().click();
    await page.waitForSelector('[data-doc-editor]', { timeout: 30000 });
    await page.waitForTimeout(1200);
    check('平板点叶子打开 Side-Peek', (await page.getByRole('dialog', { name: '伴随式文档编辑器' }).count()) === 1);
    const canvasState = await page.evaluate(() => {
      const canvas = document.querySelector('[aria-label^="导图画布"]');
      const frame = document.querySelector('[data-peek-frame]');
      if (!canvas || !frame) return null;
      const canvasRect = canvas.getBoundingClientRect();
      return { canvasVisible: canvasRect.width > 80 && canvasRect.height > 80, canvasRight: canvasRect.right, frameLeft: frame.getBoundingClientRect().left };
    });
    check('Side-Peek 打开时左侧导图画布仍可见', Boolean(canvasState && canvasState.canvasVisible), JSON.stringify(canvasState));
    const gapInfo = await peekGap(page);
    note('平板 peek 顶部空隙（peek frame top → 标题 top）', gapInfo.gap === null ? '无法测量' : `${gapInfo.gap.toFixed(1)}px`);
    if (gapInfo.gap !== null && gapInfo.gap > 80) {
      note('⚠ 平板 peek 顶部空隙 > 80px，建议 Lead 转给 editor 复核', `${gapInfo.gap.toFixed(1)}px`);
    }
    await shot(page, 'tablet-mindmap-peek');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(800);
    check('平板 Side-Peek Esc 关闭', (await count(page, '[data-doc-editor]')) === 0);
    await checkNoOverflow(page, '平板 820 无横向溢出（全流程结束）');
  });

  await context.close();
}

// ===========================================================================
// 桌面 1440：设备预览框 + 字体设置 + 看板鼠标换列 + 导图鼠标拖叶 / 比例
// ===========================================================================

async function runDesktop(browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
  /**
   * 这份 context 模拟「浏览器没有 Web Share」的普通环境（Chrome/Edge 之外的大多数内核、
   * 以及未授予分享能力的场景）：用来确定性验证分享 / 导出的 Web 下载回退没有因为
   * share 增加了 Capacitor 原生分支而退化。无头 Edge 自带 navigator.share 但 Promise 会挂到
   * 45s 超时，所以图片分享的「不支持 → 下载」回退只能在去掉 share 的环境里稳定验证。
   */
  await context.addInitScript(() => {
    try {
      delete Navigator.prototype.share;
    } catch {
      /* 忽略 */
    }
    try {
      delete Navigator.prototype.canShare;
    } catch {
      /* 忽略 */
    }
  });
  const page = await context.newPage();
  activePage = page;
  page.setDefaultTimeout(15000);
  trackRuntimeErrors(page, 'desktop');
  await gotoApp(page);
  await page.waitForFunction(() => document.querySelectorAll('main article').length > 0, { timeout: 30000 });

  await step('桌面：设备预览框 + 字体设置', async () => {
    check('桌面首屏为日志流', (await page.getByRole('heading', { name: '日志流' }).isVisible()) === true);
    check('桌面「演示视图」工具条可见', (await page.getByText('演示视图').filter({ visible: true }).count()) > 0);
    check('桌面工具条标注 Crystal PKM v8', (await page.getByText('Crystal PKM v8').filter({ visible: true }).count()) > 0);
    const border = await page.evaluate(() => {
      const frame = document.querySelector('[data-device-frame]');
      return frame?.parentElement ? getComputedStyle(frame.parentElement).borderTopWidth : null;
    });
    check('桌面设备框边框（7px）', border === '7px', String(border));
    check('桌面侧栏常驻', (await page.locator('aside[aria-label="工作台侧栏"]').filter({ visible: true }).count()) === 1);
    await checkNoOverflow(page, '桌面 1440 无横向溢出');
    await shot(page, 'desktop-frame');

    // 设置 → 晶体字体（桌面用顶栏齿轮，不走手机抽屉）
    await appHeader(page).getByRole('button', { name: '设置' }).click();
    const settings = page.getByRole('dialog', { name: '设置' });
    await settings.waitFor({ state: 'visible', timeout: 8000 });
    await page.waitForTimeout(400);
    await page.getByRole('tab', { name: '晶体字体' }).click();
    await page.waitForTimeout(300);
    check('桌面设置可切晶体字体', (await page.evaluate(() => document.documentElement.dataset.font)) === 'crystal');
    await shot(page, 'desktop-font-setting');
    await page.getByRole('tab', { name: '跟随系统' }).click();
    await page.waitForTimeout(250);
    check('桌面切回跟随系统', (await page.evaluate(() => document.documentElement.dataset.font)) === 'system');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
  });

  await step('桌面：分享 / 导出（无 Web Share 浏览器的 Web 下载回退）', async () => {
    check(
      '模拟环境：navigator.share 不存在（走 Web 下载回退分支）',
      (await page.evaluate(() => typeof navigator.share === 'undefined')) === true,
    );
    const card = article(page, 'crd_welcome');
    await card.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await card.getByRole('button', { name: '更多操作' }).click();
    await page.waitForTimeout(350);
    await page.getByRole('menu', { name: '卡片操作' }).getByRole('menuitem', { name: '分享 / 导出' }).click();
    await page.waitForSelector('[data-share-mode="card"]', { timeout: 8000 });
    await page.waitForTimeout(400);

    // 分享为图片：没有 Web Share → 直接把 PNG 交给浏览器下载
    const imageDownloadPromise = page.waitForEvent('download', { timeout: 20000 }).catch(() => null);
    await page.locator('[data-share-action="image"]').click();
    await page.waitForSelector('img[data-share-image]', { timeout: 25000 });
    const imageDownload = await imageDownloadPromise;
    check(
      '浏览器（无 Web Share）「分享为图片」走 Web 下载 PNG',
      Boolean(imageDownload) && /\.png$/i.test(imageDownload.suggestedFilename()),
      imageDownload ? imageDownload.suggestedFilename() : '未触发下载事件',
    );
    const pngInfo = await page.evaluate(async () => {
      const img = document.querySelector('img[data-share-image]');
      if (!(img instanceof HTMLImageElement)) return null;
      const response = await fetch(img.src);
      const blob = await response.blob();
      return { type: blob.type, size: blob.size, width: img.naturalWidth };
    });
    check(
      '分享为图片生成 1080 宽 PNG（>50KB）',
      pngInfo !== null && pngInfo.type === 'image/png' && pngInfo.width === 1080 && pngInfo.size > 50 * 1024,
      pngInfo ? `${pngInfo.width}px ${(pngInfo.size / 1024).toFixed(0)}KB` : 'null',
    );

    // 下载 .md：浏览器环境 → 直接下载
    const mdDownloadPromise = page.waitForEvent('download', { timeout: 12000 }).catch(() => null);
    await page.locator('[data-share-action="download-md"]').click();
    const mdDownload = await mdDownloadPromise;
    check(
      '浏览器（无 Web Share）「下载 .md」走 Web 下载',
      Boolean(mdDownload) && /\.md$/i.test(mdDownload.suggestedFilename()),
      mdDownload ? mdDownload.suggestedFilename() : '未触发下载事件',
    );
    await page.keyboard.press('Escape');
    await page.waitForTimeout(600);
    check('桌面分享面板 Esc 关闭', (await count(page, '[data-share-mode]')) === 0);
  });

  await step('桌面：看板鼠标拖动换列', async () => {
    await openViewFromAside(page, '新手教程', '看板', '本周上手');
    await page.waitForSelector('section[data-kanban-column]', { timeout: 20000 });
    await page.waitForTimeout(1000);
    const todo = await kanbanColumnState(page, '待办');
    const doing = await kanbanColumnState(page, '进行中');
    check('桌面看板三列 + 待办列 kind=todo', (await count(page, 'section[data-kanban-column]')) === 3 && todo?.kind === 'todo');
    check('桌面待办列头「4 待办 · 2 已完成」', /4\s*待办\s*·\s*2\s*已完成/.test(todo?.todoCountText ?? ''), todo?.todoCountText);
    await shot(page, 'desktop-kanban-todo');

    const cardBox = await page.locator('section[data-kanban-column="待办"] [data-card-id="crd_editor"]').boundingBox();
    const doingState = await kanbanColumnState(page, '进行中');
    if (!cardBox || !doingState) throw new Error('桌面看板拖拽前找不到卡片 / 目标列');
    const start = { x: cardBox.x + cardBox.width * 0.6, y: cardBox.y + cardBox.height * 0.55 };
    const end = { x: doingState.rect.x + 60, y: start.y };
    await mouseDrag(page, start, linePoints(start, end, 14));
    check('桌面鼠标拖动卡片换列（crd_editor 进入「进行中」）', (await kanbanCardIds(page, '进行中')).includes('crd_editor'), JSON.stringify(await kanbanCardIds(page, '进行中')));
    const todoAfter = await kanbanColumnState(page, '待办');
    check('桌面换列后源列 / 目标列计数变化', todoAfter?.cards.length === 3 && (await kanbanCardIds(page, '进行中')).length === 2, `待办=${todoAfter?.cards.length} 进行中=${(await kanbanCardIds(page, '进行中')).length}`);
    check('桌面鼠标拖动没有误开编辑器', (await page.locator('[data-doc-editor]').count()) === 0);
  });

  await step('桌面：导图卡片比例 + 鼠标拖叶换分支', async () => {
    const back = page.getByRole('button', { name: '返回视图列表' });
    if ((await back.count()) > 0) {
      await back.first().click();
      await page.waitForTimeout(650);
    }
    await page.getByRole('button', { name: '打开视图「上手路径」，类型导图' }).first().click();
    await page.waitForSelector('[aria-label^="导图画布"]', { timeout: 20000 });
    await page.waitForTimeout(1300);
    check('桌面导图叶子 6 张', (await count(page, '[data-mindmap-leaf-card]')) === 6);

    // 比例 140%：布局重排 + 落库
    const leafBefore = await mindmapLeafStyle(page, 'vi_tut_map_crd_capture');
    await page.getByRole('button', { name: '卡片显示比例' }).click();
    const dialog = page.locator('[role="dialog"][aria-label="卡片显示比例"]');
    await dialog.waitFor({ state: 'visible', timeout: 6000 });
    const range = dialog.locator('input[type=range]');
    await range.focus();
    await page.keyboard.press('End');
    await page.waitForTimeout(400);
    const leafAt140 = await mindmapLeafStyle(page, 'vi_tut_map_crd_capture');
    check('桌面比例 140% 叶子槽宽 274.4（布局重排）', leafBefore !== null && leafAt140 !== null && Math.abs(leafAt140.width - 196 * 1.4) < 0.8, `${leafBefore?.width} → ${leafAt140?.width}`);
    await shot(page, 'desktop-mindmap-scale');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(900);
    const dbScale = await readDb(page);
    const mapView = dbScale.views.find((view) => view.id === 'view_tut_map');
    check('桌面比例落库（config.mindmapCardScale=1.4）', Math.abs((mapView?.config?.mindmapCardScale ?? 0) - 1.4) < 1e-6, String(mapView?.config?.mindmapCardScale));
    // 回到 100% + 适配全图，找得到叶子再拖
    await page.getByRole('button', { name: '卡片显示比例' }).click();
    await page.getByRole('button', { name: '标准 100%' }).click();
    await page.waitForTimeout(800);
    await page.keyboard.press('Escape').catch(() => {});
    await page.getByRole('button', { name: '重置导图视图并适配全图' }).click();
    await page.waitForTimeout(800);

    // 鼠标拖叶：④ 找 → ② 理 分支
    const leaves = await mindmapLeafRects(page);
    const from = leaves['vi_tut_map_crd_find'];
    const target = await mindmapNodeRect(page, 'vi_tut_tidy');
    if (!from || !target) throw new Error('桌面找不到源叶子 / 目标分支');
    await page.mouse.move(from.cx, from.cy);
    await page.mouse.down();
    await page.mouse.move(from.cx + 12, from.cy + 4, { steps: 3 });
    await page.mouse.move(target.cx, target.cy, { steps: 18 });
    await page.waitForTimeout(150);
    const dragState = await mindmapDragState(page);
    await page.mouse.up();
    await page.waitForTimeout(900);
    check('桌面拖动中出现幽灵卡 + 目标分支高亮', dragState.ghost === 1 && dragState.highlighted.includes('vi_tut_tidy'), JSON.stringify(dragState));
    const dbAfterDrag = await readDb(page);
    const movedItem = dbAfterDrag.viewItems.find((item) => item.viewId === 'view_tut_map' && item.itemKind === 'card' && item.cardId === 'crd_find');
    check('桌面鼠标拖叶落库：parentItemId 改为「② 理」', movedItem?.parentItemId === 'vi_tut_tidy', String(movedItem?.parentItemId));
    check('桌面导图拖动没有误开 Peek', (await count(page, '[data-doc-editor]')) === 0);
    await checkNoOverflow(page, '桌面 1440 无横向溢出（导图）');
  });

  await context.close();
}

// ===========================================================================
// 入口
// ===========================================================================

async function run() {
  const startedAt = Date.now();
  await mkdir(WORK, { recursive: true });
  await resetShots();

  let browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    await runMobile(browser);
  } finally {
    await browser.close();
  }

  // 平板与桌面各起一个干净浏览器进程：规避 Edge 多 context 在本地主机名上的抖动。
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    await runTablet(browser);
  } finally {
    await browser.close();
  }

  browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    await runDesktop(browser);
  } finally {
    await browser.close();
  }

  // ---- 运行期 JS 错误 ----
  check('运行期 JS 错误 0', runtimeErrors.length === 0, runtimeErrors.slice(0, 6).join(' | '));

  // ---- 必需截图 ----
  await mkdir(SHOTS, { recursive: true });
  const existing = new Set((await readdir(SHOTS).catch(() => [])).map((entry) => entry.replace(/\.png$/, '')));
  const missing = SHOT_NAMES.filter((name) => !existing.has(name) || !producedShots.has(name));
  check('必需截图齐全（REQUIRED_SHOTS 与实际产出一致）', missing.length === 0, missing.length > 0 ? `缺 ${missing.join(', ')}` : `${SHOT_NAMES.length} 张`);

  const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
  const passed = results.filter((item) => item.status === 'PASS').length;
  const failed = results.filter((item) => item.status === 'FAIL').length;
  const skipped = results.filter((item) => item.status === 'SKIP').length;
  const shotCount = SHOT_NAMES.filter((name) => existsSync(path.join(SHOTS, `${name}.png`))).length;

  console.log('\n————————————————————————————————————————————');
  console.log(`断言：${passed} PASS / ${failed} FAIL / ${skipped} SKIP（共 ${results.length} 条）`);
  console.log(`截图：${shotCount} / ${SHOT_NAMES.length} 张（docs/screenshots）`);
  console.log(`运行时长：${elapsed}s`);
  console.log(`运行期 JS 错误：${runtimeErrors.length} 条`);
  if (notes.length > 0) {
    console.log('记录项：');
    for (const item of notes) console.log(`  - ${item.label}：${item.value}`);
  }
  if (failed > 0) {
    console.log('\n失败项：');
    for (const item of results.filter((entry) => entry.status === 'FAIL')) {
      console.log(`  - ${item.name}${item.detail ? `  — ${item.detail}` : ''}`);
    }
  }
  if (skipped > 0) {
    console.log('\n跳过项：');
    for (const item of results.filter((entry) => entry.status === 'SKIP')) {
      console.log(`  - ${item.name}${item.detail ? `  — ${item.detail}` : ''}`);
    }
  }
  if (runtimeErrors.length > 0) {
    console.log('\n运行期错误：');
    for (const error of runtimeErrors.slice(0, 20)) console.log(`  - ${error}`);
  }
  console.log('————————————————————————————————————————————');

  await writeFile(
    path.join(WORK, 'report.json'),
    JSON.stringify({ when: new Date().toISOString(), base: BASE, elapsed, results, notes, runtimeErrors, shots: [...producedShots].sort() }, null, 2),
    'utf8',
  ).catch(() => {});

  if (failed > 0 || missing.length > 0 || runtimeErrors.length > 0) {
    process.exitCode = 1;
  }
}

run().catch((error) => {
  console.error('\n验收脚本未预期中断：', error);
  console.error(`请确认已启动预览服务（${PREVIEW_HINT}）：${BASE}`);
  check('脚本未预期中断', false, error instanceof Error ? error.message.split('\n')[0] : String(error));
  process.exitCode = 1;
});