import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { mkdir, writeFile } from 'node:fs/promises'
import express from 'express'

test('player filters and batch selection work in desktop/mobile light/dark browsers', { timeout: 120000 }, async t => {
  const modulePath = process.env.TSWEB_PLAYWRIGHT_PATH || path.resolve('node_modules/playwright/index.mjs')
  const { chromium } = await import(pathToFileURL(modulePath).href)
  const { build } = await import('vite'), { default: vue } = await import('@vitejs/plugin-vue')
  const out = path.resolve(`tmp/players-browser-${process.pid}`)
  await mkdir(out, { recursive: true })
  await build({ configFile: false, logLevel: 'error', plugins: [vue()], resolve: { alias: { '@tsweb/client': path.resolve('client/sdk.js') } },
    define: { 'process.env.NODE_ENV': '"production"', __VUE_OPTIONS_API__: 'true', __VUE_PROD_DEVTOOLS__: 'false', __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false' },
    build: { outDir: out, emptyOutDir: true, lib: { entry: path.resolve('plugins/base/test/fixtures/players-browser-entry.js'), formats: ['es'], fileName: () => 'app.js', cssFileName: 'style' } } })
  await writeFile(path.join(out, 'index.html'), '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><style>body{margin:0;padding:16px;background:var(--bg-primary);box-sizing:border-box}#app{height:calc(100dvh - 32px);max-width:1440px;margin:auto;display:flex;flex-direction:column;min-width:0}</style></head><body><main id="app" class="tsweb-ui"></main><div id="tsweb-overlays" class="tsweb-ui"></div><script type="module" src="/app.js"></script></body></html>')
  const app = express(); app.use(express.json())
  const rows = [{ ID: 130, Username: '在线玩家 MixedCase', Usergroup: 'admin', IsOnline: true, HasCharacter: true },
    { ID: 1, Username: '离线玩家 · 很长的账号名称用于检查窄屏表格', Usergroup: 'default', IsOnline: false, HasCharacter: false }]
  app.get('/api/base/players/list', (req, res) => {
    const users = req.query.onlineOnly || req.query.hasCharacter || req.query.qqOnly ? rows.slice(0, 1) : rows
    res.json({ users, total: users.length, onlineCount: 1 })
  })
  app.get('/api/base/players/unverified', (_req, res) => res.json({ players: [] }))
  app.get('/api/dimensions/player-sessions', (_req, res) => res.json({ players: [], bans: [] }))
  app.post('/api/qq-bind/lookup', (_req, res) => res.json({ qq: { [rows[0].Username]: '123456789' }, nickname: { [rows[0].Username]: '测试昵称' } }))
  app.use(express.static(out))
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => server.close(resolve)))
  const browser = await chromium.launch({ headless: true, executablePath: process.env.TSWEB_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe' })
  t.after(() => browser.close())
  const errors = [], checks = []
  for (const theme of ['light', 'dark']) for (const width of [1440, 768, 390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 960 }, colorScheme: theme })
    page.on('pageerror', error => errors.push(error.message))
    page.on('response', response => { if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`) })
    await page.addInitScript(theme => addEventListener('DOMContentLoaded', () => { document.documentElement.dataset.theme = theme }, { once: true }), theme)
    await page.goto(`http://127.0.0.1:${server.address().port}`)
    await page.locator('tbody tr').first().waitFor()
    // 模拟宿主侧边栏占据宽度，筛选锚点靠右时也必须留在视口内。
    if (width === 768) await page.addStyleTag({ content: '#app{max-width:480px;margin-left:auto;margin-right:0;height:auto}' })
    assert.equal(await page.locator('details').evaluate(node => node.open), false)
    assert.equal(await page.locator('.col-select').count(), 0)
    const layout = async stage => {
      const size = await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth }))
      assert.ok(size.scroll <= size.width + 1, `${theme}/${width}/${stage}: ${JSON.stringify(size)}`)
    }
    await layout('collapsed')
    if ([1440, 390].includes(width)) await page.screenshot({ path: path.join(out, `${theme}-${width}-collapsed.png`), fullPage: true })
    await page.locator('summary').click()
    const panel = await page.locator('.filter-options').boundingBox()
    assert.ok(panel.x >= 0 && panel.x + panel.width <= width + 1, `${width}: filter panel stays in viewport`)
    assert.ok(panel.y + panel.height <= 960, `${width}: all filters remain visible`)
    await page.getByLabel('仅显示有角色数据的玩家', { exact: false }).check()
    await page.getByLabel('仅在线玩家', { exact: false }).check()
    await page.getByLabel('仅显示绑定 QQ 的玩家', { exact: false }).check()
    await page.waitForFunction(() => qa.calls.some(url => /hasCharacter=true/.test(url) && /onlineOnly=true/.test(url) && /qqOnly=true/.test(url)))
    assert.equal(await page.locator('.filter-count').innerText(), '3')
    assert.ok((await page.locator('.section-header').boundingBox()).y >= 0, 'filtering must not scroll a clipping ancestor and hide the list header')
    assert.equal(await page.locator('.players-content').evaluate(node => node.scrollTop), 0)
    await layout('expanded')
    if ([1440, 390].includes(width)) await page.screenshot({ path: path.join(out, `${theme}-${width}-expanded.png`), fullPage: true })
    await page.getByRole('button', { name: '清除筛选', exact: true }).click()
    await page.waitForFunction(() => !document.querySelector('.filter-count'))
    await page.locator('summary').focus(); await page.keyboard.press('Escape')
    assert.equal(await page.locator('details').evaluate(node => node.open), false)
    await page.getByRole('button', { name: '批量操作', exact: true }).click()
    await page.locator('tbody .col-select input').first().check()
    assert.match(await page.locator('.batch-bar').innerText(), /已选 1 人/)
    await layout('batch')
    if ([1440, 390].includes(width)) await page.screenshot({ path: path.join(out, `${theme}-${width}-batch.png`), fullPage: true })
    await page.evaluate(() => { qa.state.serverId = 'b' })
    await page.waitForFunction(() => !document.querySelector('.col-select'))
    await page.locator('summary').click()
    await page.evaluate(() => { qa.state.allowed = false })
    assert.equal(await page.getByLabel('仅显示绑定 QQ 的玩家', { exact: false }).isDisabled(), true)
    checks.push({ theme, width, passed: true })
    await page.close()
  }
  assert.deepEqual(errors, [])
  await writeFile(path.join(out, 'result.json'), JSON.stringify({ checks, errors }, null, 2))
  console.log(`8 browser layouts passed; screenshots and results: ${out}`)
})
