// Run from the workspace root after pnpm build. Chrome only talks to local build artifacts.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright-core');

const origin = 'http://127.0.0.1:49172';
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const tools = ['web_clipper', 'note_templates', 'ai_gardener', 'toolbar_ai'];

async function verify(browser, platform) {
  const mobile = platform === 'mobile';
  const dist = path.resolve(__dirname, '../..', platform, 'dist');
  const context = await browser.newContext({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1360, height: 858 },
    isMobile: mobile, hasTouch: mobile, locale: 'zh-CN', serviceWorkers: 'block',
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(5500);
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const file = path.join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
    if (!file.startsWith(dist + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      return route.fulfill({ status: 404, body: '' });
    }
    return route.fulfill({ path: file, contentType: mime[path.extname(file)] || 'application/octet-stream' });
  });

  const button = name => page.getByRole('button', { name, exact: true });
  const settings = page.locator('[data-settings-page]');
  const toggle = key => settings.locator(`[data-module-row="${key}"][role="switch"]`);
  const ai = page.locator(mobile ? '[data-ai-trigger]' : '[data-desktop-ai-toggle]');
  async function configure(expected, next) {
    if (mobile) {
      await page.locator('[data-tab="me"]').click();
      await button('设置').click();
    } else {
      await page.keyboard.press('Control+,');
      await button('功能扩展').click();
    }
    for (const [i, key] of tools.entries()) {
      const el = toggle(key);
      assert.equal(await el.getAttribute('aria-checked'), String(expected[i]), key);
      if (expected[i] !== next[i]) await el.click();
      assert.equal(await el.getAttribute('aria-checked'), String(next[i]), key);
    }
    await settings.getByRole('button', { name: mobile ? '返回' : '关闭设置 (Esc)', exact: true }).click();
    if (mobile) await page.locator('[data-tab="cards"]').click();
    // Wait for IndexedDB to confirm the actual change, including mobile navigation.
    const saved = () => page.evaluate(async ({ tools, next, mobile }) => {
      const request = q => new Promise((resolve, reject) => {
        q.onsuccess = () => resolve(q.result);
        q.onerror = () => reject(q.error);
      });
      const db = await request(indexedDB.open('crystal-pkm'));
      try {
        const { value: prefs } = await request(db.transaction('meta').objectStore('meta').get('prefs'));
        return (!mobile || prefs.activeTab === 'cards') &&
          tools.every((key, i) => (prefs.modules?.[key] ?? true) === next[i]);
      } finally {
        db.close();
      }
    }, { tools, next, mobile });
    for (let i = 0; i < 80 && !(await saved()); i++) await page.waitForTimeout(50);
    assert.ok(await saved(), 'Settings did not persist');
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByText('周五读书会', { exact: true }).first().waitFor();
  }

  async function checkEntries(values) {
    assert.equal(await ai.count(), Number(values[3]));
    if (!mobile) {
      assert.ok(await page.locator('[data-desktop-dock-toggle]').isVisible(), 'Keep the right dock independent of AI');
      assert.ok(await page.locator('[data-desktop-layout-toggle]').isVisible());
    }
    let menu;
    if (mobile) {
      await button('页面操作').click();
      menu = page.getByRole('menu', { name: '页面操作' });
    } else {
      const drawer = page.locator('[data-sidebar-tools-toggle]');
      if ((await drawer.getAttribute('aria-expanded')) === 'false') await drawer.click();
      menu = page.locator('[data-sidebar-tools-list]');
    }
    await menu.waitFor();
    for (const [i, term] of ['网页剪藏', mobile ? '从模板新建' : '文档模板库', 'AI 知识园丁'].entries()) {
      assert.equal(await menu.getByText(term, { exact: true }).count(), Number(values[i]), term);
    }
    if (mobile) await button('关闭菜单').click({ position: { x: 15, y: 15 } });
    else {
      await button('更多新建与导入方式').click();
      const create = page.getByRole('menu', { name: '新建与导入' });
      assert.equal(await create.getByText(/网页剪藏/).count(), Number(values[0]));
      assert.equal(await create.getByText(/从模板新建/).count(), Number(values[1]));
      await button('更多新建与导入方式').click();
    }
    if (mobile) await button('搜索').click();
    else await page.keyboard.press('Control+k');
    const search = page.getByLabel('搜索卡片、主库、视图或执行命令');
    for (const [i, term] of ['网页剪藏', '从模板新建', 'AI 知识园丁'].entries()) {
      const query = i === 2 ? 'gardener' : term;
      await search.fill(query);
      const result = page.getByRole('dialog', { name: '全局命令与搜索' })
        .locator('li button').getByText(new RegExp(term)).first();
      if (values[i]) await result.waitFor();
      else {
        await page.getByText('没有找到「' + query + '」', { exact: true }).waitFor();
        assert.equal(await result.isVisible(), false, term);
      }
    }
    await page.keyboard.press('Escape');
    await search.waitFor({ state: 'hidden' });
  }

  try {
    await page.goto(origin, { waitUntil: 'networkidle' });
    if (mobile) {
      const mode = page.getByLabel('切换视图模式');
      for (const value of ['table', 'board', 'stream']) {
        await mode.selectOption(value);
        assert.equal(await mode.inputValue(), value);
      }
      await page.locator('[data-quick-capture]').click();
      await page.locator('textarea[aria-label*="记一条卡片内容"]').fill('周五读书会');
    } else {
      assert.equal(await page.locator('[data-sidebar-tools-list]').count(), 0);
      await page.getByLabel('快速记录', { exact: true }).fill('周五读书会');
    }
    await page.keyboard.press('Control+Enter');
    if (mobile) await page.keyboard.press('Escape');
    await page.getByText('周五读书会', { exact: true }).first().waitFor();
    let current = [true, true, false, false];
    for (const next of [[false, false, false, false], [true, false, true, false], [false, true, false, true], [true, true, true, true]]) {
      await configure(current, next);
      await checkEntries(next);
      console.log('PASS', platform, next);
      current = next;
    }
    for (const [menuName, dialogName] of [
      ['网页剪藏', '网页剪藏'], [mobile ? '从模板新建' : '文档模板库', '笔记模板库'],
      ['AI 知识园丁', 'AI 知识园丁'],
    ]) {
      if (mobile) await button('页面操作').click();
      const host = mobile ? page.getByRole('menu', { name: '页面操作' }) : page.locator('[data-sidebar-tools-list]');
      await host.getByText(menuName, { exact: true }).click();
      const modal = page.getByRole('dialog', { name: dialogName, exact: true });
      await modal.waitFor();
      await modal.getByRole('button', { name: '关闭', exact: true }).first().click();
      await modal.waitFor({ state: 'hidden' });
    }
    if (!mobile) {
      // A note opened today must not appear twice when we return home.
      await page.getByText('周五读书会', { exact: true }).first().click();
      await page.locator('[data-start-view]').waitFor({ state: 'hidden' });
      await page.locator('[data-topbar-home]').click();
      await page.locator('[data-start-view]').waitFor();
      assert.equal(await page.locator('[data-start-view]').getByText('周五读书会', { exact: true }).count(), 1);
    }
    await ai.click();
    await page.locator(mobile ? '[data-ai-sheet]' : '[data-desktop-ai-toggle][aria-pressed="true"]').first().waitFor();
    assert.deepEqual(errors, []);
    console.log('PASS', platform, 'all four shortcuts open');
  } catch (error) {
    console.error(platform, errors);
    throw error;
  } finally {
    await context.close();
  }
}

(async () => {
  const browser = await chromium.launch(process.env.CHROME_PATH
    ? { executablePath: process.env.CHROME_PATH, headless: true }
    : { channel: 'chrome', headless: true });
  try {
    for (const platform of ['desktop', 'mobile']) {
      try { await verify(browser, platform); }
      catch (error) { console.error(error); process.exitCode = 1; }
    }
  } finally {
    await browser.close();
  }
})();
