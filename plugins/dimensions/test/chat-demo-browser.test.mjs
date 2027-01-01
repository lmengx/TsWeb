import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { mkdir } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import express from 'express'

test(
  'three chat demos support visual editing, independent drafts and modal apply/cancel',
  { timeout: 120000 },
  async (t) => {
    await promisify(execFile)(process.execPath, [
      'scripts/serve-dimensions-chat-demo.mjs',
      '--build-only',
    ])
    const modulePath =
      process.env.TSWEB_PLAYWRIGHT_PATH ||
      path.resolve('node_modules/playwright/index.mjs')
    const { chromium } = await import(pathToFileURL(modulePath).href)
    const app = express()
    app.use(
      '/plugins/data-items/client',
      express.static(path.resolve('plugins/data-items/client')),
    )
    app.use(express.static(path.resolve('tmp/dimensions-chat-demo')))
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s))
    })
    let browser
    t.after(async () => {
      await browser?.close()
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    })
    browser = await chromium.launch({
      headless: true,
      executablePath:
        process.env.TSWEB_CHROME ||
        'C:/Program Files/Google/Chrome/Application/chrome.exe',
    })
    const page = await browser.newPage({
      viewport: { width: 1366, height: 900 },
    })
    const errors = [],
      failed = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('response', (response) => {
      if (response.status() >= 400) failed.push(response.url())
    })
    const out = path.resolve('tmp/chat-three-demos-proof')
    await mkdir(out, { recursive: true })
    await page.goto(`http://127.0.0.1:${server.address().port}/?demo=a`)
    const choose = async (id) =>
      page.locator('.demo-choices > button').nth('abc'.indexOf(id)).click()
    const openC = async () =>
      page.getByRole('button', { name: '编辑前缀', exact: false }).click()
    const visibleEditor = () =>
      page.locator('.demo-rich-editor:visible').first()
    const source = () => visibleEditor().locator('textarea')
    const visual = () => visibleEditor().locator('.affix-visual')

    for (const id of ['a', 'b', 'c']) {
      await choose(id)
      if (id === 'c') await openC()
      await source().fill('[i:29]泰拉')
      assert.equal(await visual().innerText(), '泰拉')
      assert.equal(await visual().locator('img').count(), 1)
      await visual().press('Control+a')
      await visibleEditor()
        .getByRole('button', { name: '文字颜色', exact: false })
        .click()
      await visibleEditor()
        .getByRole('button', { name: '使用金色', exact: true })
        .click()
      assert.equal(await source().inputValue(), '[i:29][c/ffd166:泰拉]')
      await visual().press('Control+a')
      await visibleEditor()
        .getByRole('button', { name: '彩虹预设', exact: false })
        .click()
      await visibleEditor()
        .getByRole('button', { name: '应用彩虹渐变', exact: true })
        .click()
      assert.match(
        await source().inputValue(),
        /^\[i:29\]\[c\/[a-f0-9]{6}:泰\]\[c\/[a-f0-9]{6}:拉\]$/,
      )
      await visibleEditor()
        .getByRole('button', { name: '撤销', exact: true })
        .click()
      assert.equal(await source().inputValue(), '[i:29][c/ffd166:泰拉]')
      await visibleEditor()
        .getByRole('button', { name: '重做', exact: true })
        .click()
      assert.equal((await source().inputValue()).match(/\[c\//g).length, 2)

      await source().fill('泰拉')
      await visual().press('Control+End')
      await visibleEditor()
        .getByRole('button', { name: '物品图标', exact: false })
        .click()
      await visibleEditor().getByLabel('搜索物品名称或 ID').fill('29')
      await visibleEditor().locator('.item-choice').first().click()
      assert.equal(await source().inputValue(), '泰拉[i:29]')
      await visual().locator('[data-chat-item]').click()
      await visual().press('Backspace')
      assert.equal(await source().inputValue(), '泰拉')
      await visual().fill('直接编辑')
      assert.equal(await source().inputValue(), '直接编辑')
      await source().fill(`[i:29][c/67e8d0:方案${id.toUpperCase()}] `)
      if (id === 'b') {
        await page.locator('.studio-fields button').nth(1).click()
        assert.match(await source().inputValue(), /欢迎/)
        await source().fill('后缀试用')
        await page.locator('.studio-fields button').nth(0).click()
        assert.equal(await source().inputValue(), '[i:29][c/67e8d0:方案B] ')
      }
      if (id === 'c')
        await page
          .getByRole('button', { name: '应用前缀', exact: true })
          .click()
    }

    await openC()
    await source().fill('取消后的文字不应保存')
    await page.getByRole('button', { name: '取消', exact: true }).click()
    await openC()
    assert.equal(await source().inputValue(), '[i:29][c/67e8d0:方案C] ')
    await page.keyboard.press('Escape')
    assert.equal(await page.locator('dialog[open]').count(), 0)
    await page.reload()
    for (const id of ['a', 'b', 'c']) {
      await choose(id)
      if (id === 'c') await openC()
      assert.equal(
        await source().inputValue(),
        `[i:29][c/67e8d0:方案${id.toUpperCase()}] `,
      )
      if (id === 'c')
        await page.getByRole('button', { name: '取消', exact: true }).click()
      await page.getByRole('button', { name: '恢复示例', exact: true }).click()
    }

    for (const theme of ['dark', 'light']) {
      if (theme === 'light') await page.locator('.theme-button').click()
      for (const width of [390, 740, 1024, 1366]) {
        await page.setViewportSize({ width, height: 900 })
        for (const id of ['a', 'b', 'c']) {
          await choose(id)
          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth > innerWidth + 1,
          )
          assert.equal(
            overflow,
            false,
            `${id} ${theme} at ${width}px must not overflow`,
          )
          if (id === 'c') await openC()
          await source().fill('[i:29]泰拉')
          await visual().press('Control+a')
          await visibleEditor()
            .getByRole('button', { name: '彩虹预设', exact: false })
            .click()
          const bounds = await visibleEditor()
            .locator('.demo-inspector')
            .evaluate((el) => {
              const rect = el.getBoundingClientRect()
              return {
                left: rect.left,
                right: rect.right,
                width: innerWidth,
                scroll: el.scrollWidth,
                client: el.clientWidth,
              }
            })
          assert.ok(
            bounds.left >= -1 &&
              bounds.right <= bounds.width + 1 &&
              bounds.scroll <= bounds.client + 1,
            `${id} tools ${theme} at ${width}px must fit: ${JSON.stringify(bounds)}`,
          )
          await visibleEditor()
            .getByRole('button', { name: '应用彩虹渐变', exact: true })
            .click()
          assert.equal(await visual().locator('[data-chat-item]').count(), 1)
          if (id === 'c')
            await page
              .getByRole('button', { name: '取消', exact: true })
              .click()
          await page
            .getByRole('button', { name: '恢复示例', exact: true })
            .click()
          if (width === 1366 && theme === 'dark') {
            await page.screenshot({
              path: path.join(out, `demo-${id}.png`),
              fullPage: true,
            })
            if (id === 'c') {
              await openC()
              await page.screenshot({
                path: path.join(out, 'demo-c-editor.png'),
                fullPage: true,
              })
              await page
                .getByRole('button', { name: '取消', exact: true })
                .click()
            }
          }
        }
      }
    }
    assert.deepEqual(errors, [])
    assert.deepEqual(failed, [])
    console.log(
      `Three workflows and 24 responsive/theme states passed. Screenshots: ${out}`,
    )
  },
)
