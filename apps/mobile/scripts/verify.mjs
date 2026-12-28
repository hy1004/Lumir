/**
 * Crystal PKM · v10 浏览器验收（Playwright + 本机 Edge）。
 *
 * 覆盖本轮四项反馈：
 *  1. 选库抽屉只列库（不再混白板 / 导图 / 看板）；库内文件夹（文件夹栏 / 管理 / 移动卡片 / 速记落文件夹）；
 *  2. 卡片左滑出操作栏（QQ 式；右滑不再出菜单）；
 *  3. 看板：横向滑动只滚列不拖卡；长按抬升才拖；同列排序；多选一起拖；
 *  4. 「我的」不再铺卡片列表；点热力图直接跳到卡片页并按那天聚焦；导出仍可用。
 *
 * 前置（脚本不负责起服务；统一在**生产构建**上验收）：
 *   pnpm check && pnpm test && pnpm build
 *   node .tmp/static-server.mjs dist 4207
 *   node scripts/verify.mjs http://127.0.0.1:4207
 *
 * 截图写到 `docs/screenshots/v10/`（每次运行先清空该子目录）；
 * 断言明细写到 `.tmp/verify/v10-report.json`。任一断言失败 / 运行期 JS 错误 → 退出码 1。
 */
import { chromium } from 'playwright-core';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const BASE = process.argv[2] ?? 'http://127.0.0.1:4207';
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const OUT = path.resolve(ROOT, '..', '..', 'docs', 'mobile', 'screenshots', 'v10');
const REPORT = path.join(ROOT, '.tmp', 'verify', 'v10-report.json');
const results = [];
const runtimeErrors = [];

function check(name, ok, detail = '') {
  results.push({ name, status: ok ? 'PASS' : 'FAIL', detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

async function shot(page, name) {
  await mkdir(OUT, { recursive: true });
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
}

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
});
const page = await context.newPage();
page.setDefaultTimeout(20000);
page.on('pageerror', (error) => runtimeErrors.push(`pageerror: ${error.message}`));
page.on('console', (message) => {
  if (message.type() === 'error') runtimeErrors.push(`console: ${message.text()}`);
});

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------
const bottomTab = (name) => page.locator(`[data-bottom-nav] button[data-tab="${name}"]`);
const main = page.locator('main');
const vaultTrigger = page.locator('[data-vault-trigger]');
const sheet = page.locator('[data-vault-sheet]');
const sheetPanel = page.locator('[data-vault-sheet-panel]');
const sheetList = page.locator('[data-vault-sheet-list]');
const fab = page.locator('[data-quick-capture]');
const folderBar = page.locator('[data-folder-bar]');
const folderChip = (id) => page.locator(`[data-folder-chip="${id}"]`);

const cdp = await context.newCDPSession(page);
const touch = (type, points) =>
  cdp.send('Input.dispatchTouchEvent', {
    type,
    touchPoints:
      type === 'touchEnd'
        ? []
        : points.map((point) => ({
            x: point.x,
            y: point.y,
            id: 1,
            radiusX: 4,
            radiusY: 4,
            force: 1,
          })),
  });
const center = (box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });

/** 一次触摸拖动（可先 holdMs 再移动），用于左滑 / 看板拖动。 */
async function dragTouch(from, to, { holdMs = 0, steps = 12, stepDelay = 22 } = {}) {
  await touch('touchStart', [from]);
  if (holdMs > 0) await page.waitForTimeout(holdMs);
  for (let index = 1; index <= steps; index += 1) {
    const ratio = index / steps;
    await touch('touchMove', [
      { x: from.x + (to.x - from.x) * ratio, y: from.y + (to.y - from.y) * ratio },
    ]);
    await page.waitForTimeout(stepDelay);
  }
  await touch('touchEnd', []);
}

const columnState = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('section[data-kanban-column]')].map((element) => ({
      key: element.getAttribute('data-kanban-column'),
      cards: [...element.querySelectorAll('[data-kanban-card-item]')].map((card) =>
        card.getAttribute('data-kanban-card-item'),
      ),
    })),
  );

const trackScroll = () =>
  page.evaluate(() => document.querySelector('[aria-label="看板列"]')?.scrollLeft ?? 0);

const openVaultSheet = async () => {
  await vaultTrigger.click();
  await sheet.waitFor({ state: 'visible' });
  await page.waitForTimeout(380);
};

// ---------------------------------------------------------------------------
// 0. 装载
// ---------------------------------------------------------------------------
await page.goto(BASE, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('[data-device-frame]', { state: 'attached', timeout: 30000 });
await page.waitForFunction(() => !document.body.innerText.includes('正在打开本地工作台'), null, {
  timeout: 30000,
});
await page.waitForTimeout(1200);

// ---------------------------------------------------------------------------
// 1. 外壳：无侧栏 / 三栏 / 默认卡片 / 文件夹栏
// ---------------------------------------------------------------------------
check('旧侧栏抽屉不存在', (await page.locator('[data-mobile-drawer]').count()) === 0);
check('没有 aside 侧栏', (await page.locator('aside').count()) === 0);
check(
  '没有 ☰ / 工作台菜单按钮',
  (await page.getByRole('button', { name: /工作台菜单|收起侧边栏|展开侧栏/ }).count()) === 0,
);
const tabLabels = await page.locator('[data-bottom-nav] button[data-tab]').allInnerTexts();
check(
  '底部三栏 = 卡片 / 视图 / 我的',
  tabLabels.length === 3 && JSON.stringify(tabLabels.map((text) => text.trim())) === JSON.stringify(['卡片', '视图', '我的']),
  JSON.stringify(tabLabels),
);
check('默认停在「卡片」', (await bottomTab('cards').getAttribute('data-active')) === 'true');
check('顶栏显示当前库名', (await vaultTrigger.innerText()).includes('新手教程'));
check('全局速记在卡片页可见', (await fab.getAttribute('data-visible')) === 'true');
check('文件夹栏存在', (await folderBar.count()) === 1);
const folderLabels = (await folderBar.innerText()).replace(/\s+/g, ' ');
check(
  '文件夹栏只列文件夹，不混视图',
  /全部/.test(folderLabels) &&
    /记录方法/.test(folderLabels) &&
    /结构整理/.test(folderLabels) &&
    !/白板|导图|看板/.test(folderLabels),
  folderLabels,
);
const initialCardCount = await main.locator('article').count();
check('首屏卡片流有内容', initialCardCount > 0, `${initialCardCount} 张`);
await shot(page, '01-cards');

// ---------------------------------------------------------------------------
// 2. 文件夹：筛选 / 速记落文件夹 / 卡片移动
// ---------------------------------------------------------------------------
await folderChip('fold_tut_capture').click();
await page.waitForTimeout(500);
const filteredCount = await main.locator('article').count();
check('点文件夹 → 卡片流按文件夹筛选（2 张）', filteredCount === 2, `${filteredCount} 张`);
check(
  '文件夹 chip 处于选中态（当前文件夹只由文件夹栏表达）',
  (await folderChip('fold_tut_capture').getAttribute('aria-pressed')) === 'true' &&
    (await folderChip('all').getAttribute('aria-pressed')) === 'false',
);

await page.locator('[data-quick-capture]').click();
await page.waitForSelector('[role="dialog"][aria-label="随手记"]');
await page.locator('textarea[aria-label*="记一条卡片内容"]').fill('v10 文件夹内速记');
await page.keyboard.press('Control+Enter');
await page.waitForTimeout(500);
await page.keyboard.press('Escape');
await page.waitForTimeout(600);
const captureChipText = (await folderChip('fold_tut_capture').innerText()).replace(/\s+/g, ' ');
check('文件夹内速记 → 卡片数 +1 且落在当前文件夹', (await main.locator('article').count()) === 3, captureChipText);
check('文件夹角标同步 +1', /3/.test(captureChipText), captureChipText);
await shot(page, '02-folder-filter');

// 卡片 ••• → 文件夹 → 移动到「结构整理」
const firstCard = main.locator('article').first();
await firstCard.getByRole('button', { name: '更多操作' }).click();
await page.waitForTimeout(300);
const cardMenu = page.getByRole('menu', { name: '卡片操作' });
check('卡片菜单有「文件夹」入口', /文件夹/.test(await cardMenu.innerText()));
await cardMenu.getByRole('menuitem', { name: /文件夹/ }).click();
await page.waitForTimeout(500);
const folderDialog = page.getByRole('dialog', { name: '移动到文件夹' });
check('「移动到文件夹」弹层打开', (await folderDialog.count()) === 1);
check(
  '文件夹弹层包含目标库 / 不放入文件夹 / 新建提示',
  /把 1 张卡片放进「新手教程」/.test((await folderDialog.innerText()).replace(/\s+/g, ' ')),
);
await shot(page, '03-folder-sheet');
await folderDialog.getByRole('button', { name: /结构整理/ }).first().click();
await page.waitForTimeout(700);
check(
  '移动卡片后两个文件夹计数联动',
  /2/.test((await folderChip('fold_tut_capture').innerText())) &&
    /6/.test((await folderChip('fold_tut_structure').innerText())),
  `${(await folderChip('fold_tut_capture').innerText()).replace(/\s+/g, ' ')} / ${(await folderChip('fold_tut_structure').innerText()).replace(/\s+/g, ' ')}`,
);

// 切到结构整理，把刚移进来的卡「不放入文件夹」
await folderChip('fold_tut_structure').click();
await page.waitForTimeout(500);
await main.locator('article').first().getByRole('button', { name: '更多操作' }).click();
await page.waitForTimeout(300);
await page.getByRole('menu', { name: '卡片操作' }).getByRole('menuitem', { name: /文件夹/ }).click();
await page.waitForTimeout(500);
const picker2 = page.getByRole('dialog', { name: '移动到文件夹' });
await picker2.getByRole('button', { name: '不放入文件夹' }).click();
await page.waitForTimeout(700);
check(
  '「不放入文件夹」可移出文件夹',
  /5/.test((await folderChip('fold_tut_structure').innerText())),
  (await folderChip('fold_tut_structure').innerText()).replace(/\s+/g, ' '),
);
await folderChip('all').click();
await page.waitForTimeout(400);

// 文件夹管理：新建 → 重命名 → 删除（整条 UI 链路）
await folderBar.getByRole('button', { name: '新建文件夹' }).click();
const manageDialog = page.getByRole('dialog', { name: '文件夹' });
await manageDialog.waitFor({ state: 'visible', timeout: 8000 });
await manageDialog.getByRole('textbox', { name: '新文件夹名称' }).fill('验收文件夹');
await manageDialog.getByRole('button', { name: '新建', exact: true }).click();
await page.waitForTimeout(700);
check(
  '文件夹栏可新建文件夹并自动选中',
  (await page.locator('[data-folder-chip="all"]').getAttribute('aria-pressed')) === 'false' &&
    (await page.locator('[data-folder-bar]').innerText()).replace(/\s+/g, ' ').includes('验收文件夹'),
);
await folderBar.getByRole('button', { name: '管理文件夹' }).click();
await page.waitForTimeout(400);
const manageDialog2 = page.getByRole('dialog', { name: '文件夹' });
await manageDialog2.getByRole('button', { name: '管理文件夹「验收文件夹」' }).click();
await page.waitForTimeout(250);
await manageDialog2.getByRole('button', { name: '重命名' }).click();
const folderNameInput = manageDialog2.getByRole('textbox', { name: '重命名文件夹「验收文件夹」' });
await folderNameInput.fill('验收文件夹2');
await folderNameInput.press('Enter');
await page.waitForTimeout(600);
check('文件夹可在管理弹层里重命名', (await folderBar.innerText()).replace(/\s+/g, ' ').includes('验收文件夹2'));
await manageDialog2.getByRole('button', { name: '管理文件夹「验收文件夹2」' }).click();
await page.waitForTimeout(250);
await manageDialog2.getByRole('button', { name: '删除文件夹「验收文件夹2」' }).click();
await page.waitForTimeout(200);
await manageDialog2.getByRole('button', { name: '确认删除文件夹「验收文件夹2」' }).click();
await page.waitForTimeout(700);
check(
  '删除文件夹后 chip 消失、回到全部卡片（卡片不删）',
  (await page.locator('[data-folder-chip="验收文件夹2"]').count()) === 0 &&
    (await page.locator('[data-folder-chip="all"]').getAttribute('aria-pressed')) === 'true' &&
    (await main.locator('article').count()) > 0,
);
await page.keyboard.press('Escape');
await page.waitForTimeout(300);
await folderChip('all').click();
await page.waitForTimeout(300);

// ---------------------------------------------------------------------------
// 3. 卡片左滑出操作栏；右滑不出
// ---------------------------------------------------------------------------
const swipeCard = main.locator('article').nth(2);
await swipeCard.scrollIntoViewIfNeeded();
await page.waitForTimeout(300);
const swipeBox = await swipeCard.boundingBox();
const swipeStart = { x: swipeBox.x + swipeBox.width * 0.72, y: swipeBox.y + swipeBox.height / 2 };
await dragTouch(swipeStart, { x: swipeStart.x - 130, y: swipeStart.y }, { steps: 10, stepDelay: 18 });
await page.waitForTimeout(350);
check('卡片左滑出操作栏', (await page.locator('[data-swipe-shell][data-swipe-open="true"]').count()) === 1);
await shot(page, '04-swipe-open');
// 点卡片收起
await swipeCard.click();
await page.waitForTimeout(400);
const rightSwipeCard = main.locator('article').nth(3);
await rightSwipeCard.scrollIntoViewIfNeeded();
await page.waitForTimeout(200);
const rightBox = await rightSwipeCard.boundingBox();
const rightStart = { x: rightBox.x + rightBox.width * 0.3, y: rightBox.y + rightBox.height / 2 };
await dragTouch(rightStart, { x: rightStart.x + 130, y: rightStart.y }, { steps: 10, stepDelay: 18 });
await page.waitForTimeout(400);
check('右滑不再出操作栏', (await page.locator('[data-swipe-shell][data-swipe-open="true"]').count()) === 0);

// ---------------------------------------------------------------------------
// 4. 选库抽屉：只列库 / 高度 / 内部滚动语义 / 下拉关闭 / 切库关闭
// ---------------------------------------------------------------------------
await openVaultSheet();
const vaultBox = await sheetPanel.boundingBox();
const ratio = vaultBox ? vaultBox.height / 844 : 0;
check(
  '选库抽屉高度在 55%–70%',
  ratio >= 0.54 && ratio <= 0.71,
  `height=${Math.round(vaultBox?.height ?? 0)} (${(ratio * 100).toFixed(1)}%)`,
);
const vaultText = (await sheet.innerText()).replace(/\s+/g, ' ');
check('抽屉只列库，不出现白板 / 导图 / 看板', !/白板|导图|看板/.test(vaultText), vaultText.slice(0, 120));
check('抽屉保留库管理入口', (await sheet.getByRole('button', { name: /管理主库「新手教程」/ }).count()) === 1);
const listOverflow = await sheetList.evaluate((element) => ({
  overflowY: getComputedStyle(element).overflowY,
  overscroll: getComputedStyle(element).overscrollBehaviorY,
}));
check(
  '库列表是独立滚动容器（不与下拉关闭抢手势）',
  listOverflow.overflowY === 'auto' || listOverflow.overflowY === 'scroll',
  JSON.stringify(listOverflow),
);
// 在列表上纵向拖动：抽屉不能被关掉
const listBox = await sheetList.boundingBox();
await dragTouch(
  { x: listBox.x + listBox.width / 2, y: listBox.y + listBox.height - 60 },
  { x: listBox.x + listBox.width / 2, y: listBox.y + listBox.height - 160 },
  { steps: 8, stepDelay: 18 },
);
await page.waitForTimeout(350);
check('列表纵向拖动不会误关抽屉', (await sheet.count()) === 1);
await shot(page, '05-vault-sheet');

// 切库 → 抽屉关闭 + 顶栏 / 文件夹栏更新
await sheet.getByRole('button', { name: /切换到主库「进阶演示」/ }).click();
await page.waitForTimeout(600);
check('选库后抽屉关闭', (await sheet.count()) === 0);
check('选库后顶栏切到新库', (await vaultTrigger.innerText()).includes('进阶演示'));
const demoFolderLabels = (await folderBar.innerText()).replace(/\s+/g, ' ');
check('切库后文件夹栏换成新库的文件夹', /方法沉淀/.test(demoFolderLabels) && /内容流水线/.test(demoFolderLabels), demoFolderLabels);

// 重新打开抽屉，用抓手下拉关闭
await openVaultSheet();
const grabber = await page.locator('[data-vault-sheet-grabber]').boundingBox();
await dragTouch(center(grabber), { x: center(grabber).x, y: center(grabber).y + 220 }, { steps: 8, stepDelay: 16 });
await page.waitForTimeout(450);
check('抓手下拉可关闭抽屉', (await sheet.count()) === 0);

// 切回新手教程（后面的看板用「本周上手」）
await openVaultSheet();
await sheet.getByRole('button', { name: /切换到主库「新手教程」/ }).click();
await page.waitForTimeout(500);

// ---------------------------------------------------------------------------
// 5. 视图 Tab → 看板：滑动滚列 / 长按拖 / 同列排序 / 多选拖
// ---------------------------------------------------------------------------
await bottomTab('views').click();
await page.waitForTimeout(500);
check('视图 Tab 显示视图文件列表', (await page.locator('[data-views-tab]').count()) === 1);
await page.getByRole('button', { name: /打开看板「本周上手」/ }).click();
await page.waitForTimeout(1000);
check('看板画布打开且隐藏底部导航', (await page.locator('section[data-kanban-column]').count()) === 3 && (await page.locator('[data-bottom-nav]').count()) === 0);
await shot(page, '06-kanban');

const initialColumns = await columnState();
check('看板初始列状态（待办 4 / 进行中 1 / 已掌握 1）', JSON.stringify(initialColumns.map((column) => column.cards.length)) === JSON.stringify([4, 1, 1]), JSON.stringify(initialColumns.map((c) => c.cards.length)));

// 横向滑动：只滚列，不移动卡片
const firstKanbanCard = page.locator('section[data-kanban-column]').first().locator('[data-kanban-card-item]').first();
const firstKanbanBox = await firstKanbanCard.boundingBox();
const scrollStart = await trackScroll();
const swipeFrom = center(firstKanbanBox);
await dragTouch(swipeFrom, { x: swipeFrom.x - 150, y: swipeFrom.y }, { steps: 12, stepDelay: 20 });
await page.waitForTimeout(500);
const scrollAfter = await trackScroll();
check('看板横向滑动只滚动列容器', scrollAfter > scrollStart, `${scrollStart} → ${scrollAfter}`);
check('横向滑动不会误移卡片', JSON.stringify(await columnState()) === JSON.stringify(initialColumns));

// 复位列滚动，长按抬升后拖到第二列（可见边缘）
await page.evaluate(() => {
  const track = document.querySelector('[aria-label="看板列"]');
  if (track) track.scrollLeft = 0;
});
await page.waitForTimeout(300);
const beforeSingle = await columnState();
const sourceCard = page.locator('section[data-kanban-column]').first().locator('[data-kanban-card-item]').first();
const sourceBox = await sourceCard.boundingBox();
const secondColumnBox = await page.locator('section[data-kanban-column]').nth(1).boundingBox();
const dragFrom = center(sourceBox);
const dragTo = { x: Math.min(376, secondColumnBox.x + 28), y: secondColumnBox.y + 120 };
await dragTouch(dragFrom, dragTo, { holdMs: 300, steps: 14, stepDelay: 24 });
await page.waitForTimeout(700);
const afterSingle = await columnState();
check('长按抬升后可拖到另一列', JSON.stringify(afterSingle) !== JSON.stringify(beforeSingle), JSON.stringify(afterSingle.map((c) => c.cards.length)));
check('拖动过程中没有误开编辑器', (await page.locator('[data-doc-editor]').count()) === 0);

// 同列排序：第一列现在 3 张，把第一张拖到第二张之后
await page.evaluate(() => {
  const track = document.querySelector('[aria-label="看板列"]');
  if (track) track.scrollLeft = 0;
});
await page.waitForTimeout(300);
const colCards = page.locator('section[data-kanban-column]').first().locator('[data-kanban-card-item]');
const beforeReorder = await columnState();
const box0 = await colCards.nth(0).boundingBox();
const box1 = await colCards.nth(1).boundingBox();
const reorderFrom = center(box0);
const reorderTo = { x: reorderFrom.x, y: box1.y + box1.height * 0.8 };
await dragTouch(reorderFrom, reorderTo, { holdMs: 300, steps: 10, stepDelay: 22 });
await page.waitForTimeout(700);
const afterReorder = await columnState();
const firstColBefore = beforeReorder[0].cards.join(',');
const firstColAfter = afterReorder[0].cards.join(',');
check('看板支持同列排序', firstColBefore !== firstColAfter, `${beforeReorder[0].cards.slice(0, 2)} → ${afterReorder[0].cards.slice(0, 2)}`);

// 多选一起拖：长按选中第一张，点第二张，再长按第一张拖到第二列
const colCards2 = page.locator('section[data-kanban-column]').first().locator('[data-kanban-card-item]');
const selectA = center(await colCards2.nth(0).boundingBox());
const selectB = center(await colCards2.nth(1).boundingBox());
await touch('touchStart', [selectA]);
await page.waitForTimeout(620);
await touch('touchEnd', []);
await page.waitForTimeout(800);
const selectedOne = (await main.innerText()).replace(/\s+/g, ' ').match(/已选\s*(\d+)/)?.[1] ?? '0';
await touch('touchStart', [selectB]);
await page.waitForTimeout(60);
await touch('touchEnd', []);
await page.waitForTimeout(700);
const selectedTwo = (await main.innerText()).replace(/\s+/g, ' ').match(/已选\s*(\d+)/)?.[1] ?? '0';
check('长按 + 轻点可进入多选（2 张）', selectedOne === '1' && selectedTwo === '2', `${selectedOne} → ${selectedTwo}`);

const beforeMulti = await columnState();
const multiSource = center(await colCards2.nth(0).boundingBox());
const multiCol2 = await page.locator('section[data-kanban-column]').nth(1).boundingBox();
const multiTo = { x: Math.min(376, multiCol2.x + 28), y: multiCol2.y + 160 };
await dragTouch(multiSource, multiTo, { holdMs: 300, steps: 14, stepDelay: 24 });
await page.waitForTimeout(800);
const afterMulti = await columnState();
const movedCount = beforeMulti[0].cards.length - afterMulti[0].cards.length;
check('多选拖动一次移动 2 张', movedCount === 2, `${beforeMulti.map((c) => c.cards.length)} → ${afterMulti.map((c) => c.cards.length)}`);
await shot(page, '07-kanban-after-drag');

// 返回视图列表 / 底部导航恢复
await page.getByRole('button', { name: '返回视图列表' }).click();
await page.waitForTimeout(500);
check('画布返回后底部导航恢复', (await page.locator('[data-bottom-nav]').count()) === 1);

// ---------------------------------------------------------------------------
// 6. 编辑器隐藏导航 / 滚动位置保持
// ---------------------------------------------------------------------------
await bottomTab('cards').click();
await page.waitForTimeout(500);
await main.locator('article').first().click();
await page.waitForSelector('[data-doc-editor]', { state: 'visible', timeout: 20000 });
await page.waitForTimeout(400);
check('打开卡片编辑器时隐藏底部导航', (await page.locator('[data-bottom-nav]').count()) === 0);
await page.keyboard.press('Escape');
await page.waitForTimeout(900);
check('关闭编辑器后底部导航恢复', (await page.locator('[data-bottom-nav]').count()) === 1);

// 关闭日期 / 文件夹筛选，滚到中间再切 Tab
const clearDate = page.getByRole('button', { name: '清除日期聚焦' });
if ((await clearDate.count()) > 0) await clearDate.first().click();
await folderChip('all').click();
await page.waitForTimeout(400);
await page.evaluate(() => {
  const list = document.querySelector('[data-cards-tab] .overflow-y-auto');
  if (list) list.scrollTop = 300;
});
await page.waitForTimeout(300);
const scrollTop = await page.evaluate(
  () => document.querySelector('[data-cards-tab] .overflow-y-auto')?.scrollTop ?? 0,
);
await bottomTab('me').click();
await page.waitForTimeout(300);
await bottomTab('cards').click();
await page.waitForTimeout(500);
const restoredTop = await page.evaluate(
  () => document.querySelector('[data-cards-tab] .overflow-y-auto')?.scrollTop ?? 0,
);
check('切 Tab 再回来保留卡片流滚动位置', restoredTop > 200 && Math.abs(restoredTop - scrollTop) < 40, `${scrollTop} → ${restoredTop}`);

// ---------------------------------------------------------------------------
// 7. 我的：不放卡片；热力图跳卡片页；导出
// ---------------------------------------------------------------------------
await bottomTab('me').click();
await page.waitForTimeout(600);
check('「我的」不再铺卡片动态流', (await page.locator('[data-me-activity]').count()) === 0 && (await page.locator('[data-me-page] article').count()) === 0);
const meText = (await page.locator('[data-me-page]').innerText()).replace(/\s+/g, ' ');
check('我的保留统计 / 热力图 / 导出', /今日已记/.test(meText) && /连续记录/.test(meText) && /导出今日/.test(meText) && /热力图|点格子/.test(meText));
check('「我的」页速记隐藏', (await fab.getAttribute('data-visible')) === 'false');
await shot(page, '08-me');

const yesterday = await page.evaluate(() => {
  const date = new Date();
  date.setDate(date.getDate() - 1);
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
});
await page.locator(`[data-heatmap-day="${yesterday}"]`).click();
await page.waitForTimeout(700);
check('点热力图历史日期 → 跳到卡片页', (await bottomTab('cards').getAttribute('data-active')) === 'true');
check(
  '跳转后带日期聚焦胶囊',
  (await page.locator('main').innerText()).replace(/\s+/g, ' ').includes('来自「我的」页的日期聚焦'),
);
check('跳到卡片页后速记恢复', (await fab.getAttribute('data-visible')) === 'true');

// 回到我的 → 导出这天
await bottomTab('me').click();
await page.waitForTimeout(500);
const downloadPromise = page.waitForEvent('download', { timeout: 15000 }).catch(() => null);
await page.getByRole('button', { name: /导出 .* 的记录/ }).click();
const download = await downloadPromise;
check('我的页可导出当天 Markdown', Boolean(download && download.suggestedFilename().endsWith('.md')), download?.suggestedFilename() ?? 'no download');

// ---------------------------------------------------------------------------
// 8. 设置：全屏 / 隐藏导航 / 边缘右滑返回
// ---------------------------------------------------------------------------
await page.getByRole('button', { name: '设置' }).first().click();
await page.waitForSelector('[data-settings-page]', { state: 'visible' });
await page.waitForTimeout(400);
const settingsText = (await page.locator('[data-settings-page]').innerText()).replace(/\s+/g, ' ');
check('设置是二级全屏页且隐藏底部导航', (await page.locator('[data-settings-page]').count()) === 1 && (await page.locator('[data-bottom-nav]').count()) === 0);
check('设置分组齐全', /外观与编辑/.test(settingsText) && /本地数据与存储/.test(settingsText) && /主库与视图/.test(settingsText) && /AI 工匠/.test(settingsText) && /关于/.test(settingsText));
await shot(page, '09-settings');
// 左缘右滑返回
await touch('touchStart', [{ x: 8, y: 420 }]);
for (let index = 1; index <= 8; index += 1) {
  await touch('touchMove', [{ x: 8 + index * 16, y: 424 }]);
  await page.waitForTimeout(18);
}
await touch('touchEnd', []);
await page.waitForTimeout(500);
check('设置页左缘右滑可返回', (await page.locator('[data-settings-page]').count()) === 0 && (await page.locator('[data-bottom-nav]').count()) === 1);

// ---------------------------------------------------------------------------
// 9. 溢出 / 运行期错误
// ---------------------------------------------------------------------------
const overflow = await page.evaluate(
  () => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth,
);
check('无横向溢出', overflow <= 1, `overflow=${overflow}`);
check('无运行期 JS 错误', runtimeErrors.length === 0, runtimeErrors.slice(0, 3).join(' | '));

await mkdir(path.dirname(REPORT), { recursive: true });
await writeFile(
  REPORT,
  JSON.stringify({ base: BASE, ranAt: new Date().toISOString(), results, runtimeErrors }, null, 2),
  'utf8',
);
const failed = results.filter((entry) => entry.status === 'FAIL');
console.log(`\n${results.length - failed.length}/${results.length} 通过；失败 ${failed.length}`);
console.log(`截图：${OUT}`);
console.log(`报告：${REPORT}`);
await browser.close();
process.exit(failed.length > 0 ? 1 : 0);