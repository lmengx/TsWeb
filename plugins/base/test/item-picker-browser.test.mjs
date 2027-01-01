import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { mkdir, writeFile } from "node:fs/promises";
import express from "express";

test(
  "give batch: responsive two-panel workspace, one submission, focus and smooth animations without anti-cheat",
  { timeout: 120000 },
  async (t) => {
    const modulePath =
      process.env.TSWEB_PLAYWRIGHT_PATH ||
      path.resolve('node_modules/playwright/index.mjs');
    const { chromium } = await import(pathToFileURL(modulePath).href);
    const { build } = await import("vite"),
      { default: vue } = await import("@vitejs/plugin-vue");
    const out = path.resolve(`tmp/item-picker-browser-${process.pid}`);
    await mkdir(out, { recursive: true });
    await build({
      configFile: false,
      logLevel: "error",
      plugins: [vue()],
      resolve: { alias: { "@tsweb/client": path.resolve("client/sdk.js") } },
      define: {
        "process.env.NODE_ENV": '"production"',
        __VUE_OPTIONS_API__: "true",
        __VUE_PROD_DEVTOOLS__: "false",
        __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: "false",
      },
      build: {
        outDir: out,
        emptyOutDir: true,
        target: "esnext",
        lib: {
          entry: path.resolve(
            "plugins/base/test/fixtures/item-picker-browser-entry.js",
          ),
          formats: ["es"],
          fileName: () => "app.js",
          cssFileName: "style",
        },
      },
    });
    await writeFile(
      path.join(out, "index.html"),
      '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><style>body{padding:16px;box-sizing:border-box}#app{max-width:1200px;margin:auto}</style></head><body><main id="app" class="tsweb-ui"></main><div id="tsweb-overlays" class="tsweb-ui"></div><script type="module" src="/app.js"></script></body></html>',
    );
    const app = express();
    app.use(
      "/plugins/data-items/client",
      express.static(path.resolve("plugins/data-items/client")),
    );
    app.get("/favicon.ico", (_req, res) => res.status(204).end());
    app.use(express.static(out));
    const server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const browser = await chromium.launch({
      headless: true,
      executablePath:
        process.env.TSWEB_CHROME ||
        "C:/Program Files/Google/Chrome/Application/chrome.exe",
    });
    t.after(() => browser.close());
    const errors = [], checks = [];
    for (const theme of ["light", "dark"])
      for (const [width, height] of [[1440, 900], [768, 900], [390, 900], [320, 900], [320, 568]]) {
        const page = await browser.newPage({ viewport: { width, height }, colorScheme: theme });
        page.on("pageerror", error => errors.push(error.message));
        await page.addInitScript(theme => addEventListener("DOMContentLoaded", () => { document.documentElement.dataset.theme = theme; }, { once: true }), theme);
        await page.goto(`http://127.0.0.1:${server.address().port}`);
        await page.locator(".give-btn").click();
        const give = page.getByRole("dialog", { name: "给予物品", exact: true });
        const search = give.getByRole("textbox", { name: "搜索物品", exact: true });
        await give.locator(".picker-card").first().waitFor();
        await page.waitForTimeout(300);
        assert.equal(await search.evaluate(node => node === document.activeElement), true);
        assert.equal(await give.locator(".picker-card").count(), 100);
        const catalog = await give.locator(".picker-catalog").boundingBox(), selection = await give.locator(".picker-selection").boundingBox();
        if (width > 720) assert.ok(catalog.x + catalog.width <= selection.x + 1, "desktop has catalog on the left and selected list on the right");
        else assert.ok(catalog.y + catalog.height <= selection.y + 1, `phone ${theme}/${width}/${height}: ${JSON.stringify({catalog,selection})}`);
        const box = await give.boundingBox();
        assert.ok(box.x >= 0 && box.x + box.width <= width + 1 && box.y >= 0 && box.y + box.height <= height + 1);
        assert.ok(await give.evaluate(node => node.scrollWidth <= node.clientWidth + 1), "no horizontal overflow");
        await search.fill("wood 9");
        await give.locator('[data-item-id="9"]').click();
        await search.fill("19");
        await give.locator('[data-item-id="19"]').click();
        assert.equal(await give.locator(".selection-row").count(), 2);
        await give.getByLabel("木材的数量", { exact: true }).fill("3");
        const prefix = give.getByRole("combobox", { name: "木材的前缀", exact: true });
        const normalStyles = await give.locator('[data-selected-id="9"] .selection-remove').evaluate(node => {
          const css = getComputedStyle(node);
          return { border: css.borderTopWidth, style: css.borderTopStyle, color: css.color, background: css.backgroundColor };
        });
        assert.equal(normalStyles.border, "1px");
        assert.equal(normalStyles.style, "solid");
        assert.notEqual(normalStyles.color, normalStyles.background, "remove button is visible without hover");
        assert.equal(await give.locator('[data-item-id="19"] .picker-selected svg').count(), 1);
        await prefix.click();
        const menu = give.getByRole("listbox", { name: "木材的前缀", exact: true });
        await menu.waitFor();
        const menuBox = await give.locator('.prefix-menu').boundingBox();
        assert.ok(menuBox.x >= box.x && menuBox.x + menuBox.width <= box.x + box.width + 1);
        assert.ok(menuBox.y >= box.y && menuBox.y + menuBox.height <= box.y + box.height + 1, "prefix menu stays inside dialog");
        const menuStyle = await give.locator('.prefix-menu').evaluate(node => ({ background: getComputedStyle(node).backgroundColor, border: getComputedStyle(node).borderTopWidth }));
        assert.notEqual(menuStyle.background, "rgba(0, 0, 0, 0)");
        assert.equal(menuStyle.border, "1px");
        if ([1440, 320].includes(width)) {
          await page.waitForTimeout(160);
          await page.screenshot({ path: path.join(out, `${theme}-${width}-${height}-prefix-menu.png`) });
        }
        const prefixSearch = give.getByRole("combobox", { name: "搜索木材的前缀", exact: true });
        assert.equal(await prefixSearch.evaluate(node => node === document.activeElement), true);
        await prefixSearch.fill("不存在的前缀");
        assert.equal(await menu.getByRole("option").count(), 0);
        assert.match(await give.locator('.prefix-empty').innerText(), /没有匹配/);
        await page.keyboard.press("Enter");
        assert.equal(await give.locator('.prefix-menu').isVisible(), true, "empty results cannot change the prefix");
        await prefixSearch.fill("神话");
        assert.equal(await menu.getByRole("option").count(), 1);
        await page.keyboard.press("Enter");
        assert.match(await prefix.innerText(), /神话/);
        await prefix.click(); await page.keyboard.press("Escape");
        assert.equal(await menu.count(), 0);
        assert.equal(await give.isVisible(), true, "Escape dismisses dropdown before dialog");
        assert.equal(await prefix.evaluate(node => node === document.activeElement), true);
        await prefix.click();
        assert.equal(await prefixSearch.inputValue(), "", "reopening clears the previous search");
        await menu.evaluate(node => { node.scrollTop = node.scrollHeight; });
        assert.equal(await prefixSearch.isVisible(), true, "search remains visible when options scroll");
        await prefixSearch.fill("81");
        assert.equal(await menu.getByRole("option").count(), 1);
        await menu.locator('[data-value="81"]').click();
        await prefix.click();
        await page.keyboard.press("Tab");
        assert.equal(await give.locator('.prefix-menu').count(), 0);
        assert.equal(await give.locator('[data-selected-id="19"] .selection-remove').evaluate(node => node === document.activeElement), true, "Tab leaves prefix search in the original field order");
        await prefix.click();
        await page.keyboard.press("Shift+Tab");
        assert.equal(await give.getByLabel("木材的数量", { exact: true }).evaluate(node => node === document.activeElement), true, "Shift+Tab returns to the amount field");
        await give.locator('[data-selected-id="19"] input').fill("7");
        await search.fill("不存在的物品 xyz");
        assert.match(await give.innerText(), /未找到匹配的物品/);
        assert.equal(await give.locator(".selection-row").count(), 2);
        assert.equal(await page.evaluate(() => qa.calls.filter(([url]) => url === "/api/base/players/command").length), 0);
        if ([1440, 390, 320].includes(width)) await page.screenshot({ path: path.join(out, `${theme}-${width}-${height}-draft.png`) });
        const send = give.locator(".selection-submit");
        await send.scrollIntoViewIfNeeded();
        const sendBox = await send.boundingBox();
        assert.ok(sendBox.y >= 0 && sendBox.y + sendBox.height <= height, "submit remains visible on short phones");
        await send.click();
        await give.locator(".selection-outcome.success").first().waitFor();
        assert.equal(await give.locator(".selection-outcome.success").count(), 2);
        assert.equal(await prefix.isDisabled(), true);
        assert.equal(await send.isDisabled(), true);
        assert.deepEqual(await page.evaluate(() => qa.calls.filter(([url]) => url === "/api/base/players/command")), [
          ["/api/base/players/command", { method: "POST", json: { give: { player: "Alice", items: [{ id: 9, amount: 3, prefix: 81 }, { id: 19, amount: 7, prefix: 0 }] } } }],
        ]);
        const close = give.locator(".base-dialog-close");
        await close.focus(); await page.keyboard.press("Shift+Tab");
        assert.equal(await give.locator(".selection-cancel").evaluate(node => node === document.activeElement), true, "focus wraps within dialog after completion");
        await page.keyboard.press("Tab");
        assert.equal(await close.evaluate(node => node === document.activeElement), true);
        await page.keyboard.press("Escape");
        await give.waitFor({ state: "detached" });
        await page.waitForFunction(() => document.activeElement === document.querySelector(".give-btn"), { }, { timeout: 2000 });
        // Reopen while leaving; an old animation must not retain inert state.
        await page.locator(".give-btn").click();
        await search.focus(); await page.keyboard.press("Escape");
        await page.locator(".give-btn").evaluate(node => node.click());
        await search.waitFor(); await page.waitForTimeout(320);
        assert.equal(await give.evaluate(node => node.closest(".base-dialog-overlay").inert), false);
        assert.equal(await give.locator(".selection-row").count(), 0);
        await give.locator(".picker-more").click();
        assert.equal(await give.locator(".picker-card").count(), 200);
        if ([1440, 390, 320].includes(width)) await page.screenshot({ path: path.join(out, `${theme}-${width}-${height}-catalog.png`) });
        await page.keyboard.press("Escape");
        await page.evaluate(() => { const input = document.createElement("input"); input.id = "next-interaction"; document.body.append(input); input.focus({ preventScroll: true }); });
        await give.waitFor({ state: "detached" });
        assert.equal(await page.locator("#next-interaction").evaluate(node => node === document.activeElement), true, "exit must not steal focus from a new interaction");
        errors.push(...await page.evaluate(() => qa.errors));
        checks.push({ theme, width, height, passed: true });
        await page.close();
      }
    const reduced = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
    await reduced.goto(`http://127.0.0.1:${server.address().port}`);
    await reduced.locator(".give-btn").click();
    await reduced.locator(".picker-card").first().waitFor();
    assert.equal(await reduced.locator(".base-dialog-panel").evaluate(node => getComputedStyle(node).transform), "none");
    await reduced.close();
    assert.deepEqual(errors, []);
    await writeFile(path.join(out, "result.json"), JSON.stringify({ checks, reducedMotion: true, errors }, null, 2));
    console.log(`10 browser layouts plus reduced motion passed; screenshots: ${out}`);
  },
);
