import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { mkdir, writeFile } from 'node:fs/promises'
import express from 'express'

test('import review keeps the list tall beside summaries and supports mobile, filtering and UUID choices', { timeout: 120000 }, async t => {
  const modulePath = process.env.TSWEB_PLAYWRIGHT_PATH || path.resolve('node_modules/playwright/index.mjs')
  const { chromium } = await import(pathToFileURL(modulePath).href)
  const { build } = await import('vite'), { default: vue } = await import('@vitejs/plugin-vue')
  const out = path.resolve(`tmp/import-layout-browser-${process.pid}`)
  await mkdir(out, { recursive: true })
  await build({ configFile: false, logLevel: 'error', plugins: [vue()], resolve: { alias: { '@tsweb/client': path.resolve('client/sdk.js') } },
    define: { 'process.env.NODE_ENV': '"production"', __VUE_OPTIONS_API__: 'true', __VUE_PROD_DEVTOOLS__: 'false' },
    build: { outDir: out, emptyOutDir: true, lib: { entry: path.resolve('plugins/dimensions/test/fixtures/import-browser-entry.js'), formats: ['es'], fileName: () => 'app.js', cssFileName: 'style' } } })
  await writeFile(path.join(out, 'index.html'), '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"></head><body><div id="app" class="tsweb-ui"></div><script type="module" src="/app.js"></script></body></html>')
  const app = express(); app.use(express.static(out))
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  let browser
  t.after(async () => {
    await browser?.close()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  })
  browser = await chromium.launch({ headless: true, executablePath: process.env.TSWEB_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe' })
  const errors = [], results = []
  for (const theme of ['dark', 'light']) for (const [width, height] of [[1440, 900], [1280, 720], [1024, 768], [768, 900], [390, 844], [320, 720]]) {
    const page = await browser.newPage({ viewport: { width, height }, colorScheme: theme })
    page.on('pageerror', e => errors.push(e.message))
    await page.addInitScript(theme => addEventListener('DOMContentLoaded', () => { document.documentElement.dataset.theme = theme }, { once: true }), theme)
    await page.goto(`http://127.0.0.1:${server.address().port}`)
    await page.locator('[data-account-action=import]').click()
    await page.locator('.import-dialog select').selectOption('kh')
    await page.getByRole('button', { name: '读取导入预览 →', exact: true }).click()
    await page.locator('.review-table tbody tr').first().waitFor()
    const sidebar = await page.locator('.review-sidebar').boundingBox(), table = await page.locator('.review-table').boundingBox()
    assert.ok(table.height >= (width > 850 ? 350 : 270), `${width}x${height}: list too short: ${JSON.stringify(table)}`)
    if (width > 850) {
      assert.ok(sidebar.x + sidebar.width <= table.x, `${width}: summaries must be left of the list`)
      assert.ok(table.y < sidebar.y + 70, `${width}: notices push the list downward`)
    }
    const overflow = await page.locator('.ui-modal').evaluate(el => el.scrollWidth > el.clientWidth + 1)
    assert.equal(overflow, false, `${width}: modal horizontal overflow`)
    assert.deepEqual(await page.locator('.review-table tbody tr .preview-name').allTextContents().then(a => a.slice(0, 4)), ['server', '*', '玩\\u000A家', '玩\\u200B家'])
    assert.equal(await page.locator('.reject-action').count(), 4)
    assert.equal(await page.locator('.uuid-choice input:checked').count(), 0)
    await page.getByRole('button', { name: 'UUID 异常 · 待选', exact: false }).click()
    await page.locator('.uuid-choice input').first().check()
    await page.getByRole('button', { name: '正常账号', exact: false }).click()
    await page.getByRole('searchbox', { name: '搜索导入账号' }).fill('玩*家')
    assert.equal(await page.locator('.review-table .preview-name').innerText(), '玩*家')
    assert.equal(await page.locator('.review-table .reject-action').count(), 0)
    await page.getByRole('searchbox', { name: '搜索导入账号' }).fill('')
    await page.getByRole('button', { name: '全部账号', exact: false }).click()
    assert.equal(await page.locator('.uuid-choice input:checked').count(), 1)
    await page.locator('.review-table').evaluate(el => { el.scrollTop = 0 })
    await page.screenshot({ path: path.join(out, `${theme}-${width}-${height}.png`), fullPage: true })
    if (width > 850) {
      await page.locator('.review-table').evaluate(el => { el.scrollTop = el.scrollHeight })
      const header = await page.locator('.review-table th').first().boundingBox()
      assert.ok(Math.abs(header.y - table.y) < 3, 'table header must stay visible when scrolling')
    }
    assert.equal(await page.evaluate(() => qa.imports.length), 0)
    results.push({ theme, width, height, listHeight: table.height, sidebarWidth: sidebar.width })
    await page.close()
  }
  assert.deepEqual(errors, [])
  await writeFile(path.join(out, 'results.json'), JSON.stringify({ results, errors }, null, 2))
  console.log(`12 browser layouts passed; screenshots and results: ${out}`)
})
