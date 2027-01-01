import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdir, writeFile } from 'node:fs/promises';
import express from 'express';

test('history map keeps its space while settings, diagnostics and filters open as overlays', { timeout: 120000 }, async t => {
  const { chromium } = await import(pathToFileURL(process.env.TSWEB_PLAYWRIGHT || path.resolve('node_modules/playwright/index.mjs')).href);
  const { build } = await import('vite'), { default: vue } = await import('@vitejs/plugin-vue');
  const out = path.resolve('tmp/history-search-20261111/browser');
  await mkdir(out, { recursive: true });
  await build({ configFile: false, logLevel: 'error', plugins: [vue()], resolve: { alias: { '@tsweb/client': path.resolve('client/sdk.js') } },
    define: { 'process.env.NODE_ENV': '"production"', __VUE_OPTIONS_API__: 'true', __VUE_PROD_DEVTOOLS__: 'false' },
    build: { outDir: out, emptyOutDir: true, lib: { entry: path.resolve('plugins/history/test/fixtures/layout-browser-entry.js'), formats: ['es'], fileName: () => 'app.js', cssFileName: 'style' } } });
  await writeFile(path.join(out, 'index.html'), '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><style>body{margin:0;padding:16px;background:var(--bg);color:var(--text);box-sizing:border-box}#app{max-width:1600px;margin:auto}</style><main id="app" class="tsweb-ui"></main><script type="module" src="/app.js"></script></html>');
  const app = express();
  app.get('/plugins/data-items/client/ID.json', (_req, res) => res.json({ dict: {} }));
  app.use(express.static(out));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const browser = await chromium.launch({ headless: true, executablePath: process.env.TSWEB_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
  t.after(() => browser.close());
  const errors = [], results = [];
  for (const width of [1440, 768, 390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.locator('.we-map-stage').waitFor();
    // The pending indicator is also absent before the first query starts.
    // Measure only after the fixture's empty result has occupied its space.
    await page.locator('.hc-empty-query').waitFor();
    await page.waitForFunction(() => !document.querySelector('.hc-pending'));
    const map = page.locator('.we-map-stage');
    // Allow the workspace ResizeObserver to account for the empty-state message.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const before = await map.boundingBox();
    assert.ok(before.height >= 350, `${width}: map too short: ${JSON.stringify(before)}`);
    assert.equal(await page.locator('.history-settings-panel').count(), 0);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
    assert.equal(overflow, false, `${width}: horizontal overflow`);
    await page.screenshot({ path: path.join(out, `${width}-map.png`), fullPage: true });
    await page.locator('.we-statistics > summary').click();
    assert.equal((await map.boundingBox()).height, before.height, 'statistics expansion cannot shrink map');
    await page.locator('.we-statistics > summary').click();
    await page.locator('.world-query-options > summary').click();
    assert.equal((await map.boundingBox()).height, before.height, 'query expansion cannot shrink map');
    const panel = page.locator('.history-query-panel');
    assert.equal(await panel.locator('[data-facet]:visible').count(), 1);
    await panel.getByRole('button', {name:'玩家',exact:true}).click();
    assert.equal(await panel.locator('[data-facet=players]').isVisible(), true);
    await panel.getByRole('button', {name:'操作',exact:true}).click();
    assert.equal(await panel.getByLabel('忽略世界自身变动').isVisible(), true);
    await panel.getByRole('button', {name:'方块与墙',exact:true}).click();
    const search = page.getByRole('textbox', {name: '搜索玩家或方块', exact: true});
    await search.fill('85');
    await search.press('Enter');
    await page.waitForFunction(() => qa.calls.filter(c => c.url === '/api/history/query').at(-1)?.json?.blocks?.[0]?.tile === 84);
    await page.locator('.hd-time summary').click();
    assert.equal(await panel.isVisible(), false);
    assert.equal(await page.locator('.ht-times').evaluate(node => node.scrollWidth > node.clientWidth + 1), false);
    await page.getByRole('button', {name: '近 15 分钟', exact: true}).click();
    await page.waitForFunction(() => { const q = qa.calls.filter(c => c.url === '/api/history/query').at(-1)?.json; return q && q.to - q.from === 900000; });
    await page.locator('.world-query-options > summary').click();
    await search.fill('测试方块');
    await page.getByRole('button', {name: '下一页物品', exact: true}).click();
    assert.match(await page.locator('[data-facet="blocks"]').innerText(), /测试方块 25/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `${width}: open query overflow`);
    assert.equal((await map.boundingBox()).height, before.height, 'item search and time filters preserve map height');
    await page.screenshot({path: path.join(out, `${width}-search.png`), fullPage: true});

    await page.locator('.world-query-options > summary').click();
    await page.getByRole('button', { name: '设置与诊断', exact: true }).click();
    assert.equal((await map.boundingBox()).height, before.height, 'settings cannot shrink map');
    const dialog = page.getByRole('dialog');
    assert.equal(await dialog.locator(".storage-usage progress").count(), 2);
    assert.equal(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth + 1), true, "dual storage controls fit settings panel");
    await page.screenshot({ path: path.join(out, `${width}-storage.png`), fullPage: true });
    const bounds = await dialog.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width + 1 && bounds.height <= 900, `${width}: settings outside viewport`);
    assert.equal(await dialog.locator('.history-diagnostics').isVisible(), false);
    await dialog.getByRole('button', { name: '运行诊断' }).click();
    assert.equal(await dialog.locator('.history-retention').isVisible(), false);
    await page.getByRole('button', { name: '刷新并恢复使用', exact: true }).click();
    await page.locator('.history-retry-result').waitFor();
    assert.match(await page.locator('.history-retry-result').innerText(), /恢复成功/);
    assert.equal(await page.locator('.history-audit-gap').count(), 0);
    assert.equal(await page.locator('.history-health-summary').count(), 0);
    assert.equal(await page.locator('.health').innerText(), '正在记录');
    await page.screenshot({ path: path.join(out, `${width}-settings.png`), fullPage: true });
    await page.keyboard.press('Escape');
    assert.equal(await dialog.count(), 0);
    assert.equal(await page.getByRole('button', { name: '设置与诊断', exact: true }).evaluate(node => node === document.activeElement), true);
    assert.equal(await page.evaluate(() => qa.calls.filter(c => c.url === '/api/history/map').length), 1);
    results.push({ width, mapHeight: before.height, settingsWidth: bounds.width });
    await page.close();
  }
  assert.deepEqual(errors, []);
  await writeFile(path.join(out, 'results.json'), JSON.stringify(results, null, 2));
});
