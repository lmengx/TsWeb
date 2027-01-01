import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { x as extract, t as list } from "tar";
import { pack, validate } from "../../scripts/pack-plugin.mjs";

test("本地原型不进入清单或归档，保留已发布的演示资源和客户端工具", async (t) => {
  await fs.mkdir(path.resolve("tmp"), { recursive: true });
  const root = await fs.mkdtemp(path.resolve("tmp/pack-preview-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const cases = [
    ["base", ["preview/Curve.vue", "preview/fixtures/list.js"]],
    ["performance", ["demo/build.mjs", "demo/App.vue"]],
    ["vote", ["preview/fixture.js", "demo/App.vue"]],
    ["history", ["preview/server.mjs", "preview/index.html"]],
    ["emote-command", ["tools/export-emotes.py"]],
    ["anti-cheat", [], ["previews/assets/app.js"]],
    ["gameplay-settings", [], ["demos/index.html"]],
    ["traffic-forward", [], ["tools/port-router-client.py"]],
    ["other", [], ["preview/static.png", "demo/data.json"]],
  ];
  for (const [name, skip, keep = []] of cases) {
    const dir = path.join(root, "source-" + name);
    const pkg = { name, version: "1.0.0", type: "module", tsweb: { accessApi: 1 } };
    const expected = ["index.js", "package.json", "assets/preview/icon.png", ...keep].sort();
    for (const rel of [...expected, ...skip]) {
      const file = path.join(dir, rel);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, rel === "package.json" ? JSON.stringify(pkg) : "export function apply() {}");
    }
    const { files } = await validate(dir, name, { build: false });
    assert.deepEqual(files.map(f => f.rel).sort(), expected, name);
    const archive = await pack(dir, name, pkg.version, path.join(root, "out"));
    const actual = [];
    await list({ file: archive, onentry: entry => {
      if (entry.type === "File") actual.push(entry.path);
    } });
    assert.deepEqual(actual.sort(), expected.map(rel => name + "/" + rel), name);
    if (name === "base") {
      pkg.tsweb.dll = ["./preview/*.dll"];
      await fs.writeFile(path.join(dir, "preview/Unused.dll"), "unused");
      await fs.writeFile(path.join(dir, "package.json"), JSON.stringify(pkg));
      await assert.rejects(validate(dir, name, { build: false }), /dll.*未命中/);
      pkg.tsweb = { accessApi: 1, clientApi: 2, client: "./preview/fixtures/list.js" };
      await fs.writeFile(path.join(dir, "package.json"), JSON.stringify(pkg));
      await assert.rejects(validate(dir, name, { build: false }), /被打包规则排除/);
    }
  }
});

test("Vue package includes compiled client and CSS, excludes SFC, legacy client and test sources", async () => {
  await fs.mkdir(path.resolve("tmp"), { recursive: true });
  const dir = await fs.mkdtemp(path.resolve("tmp/vue-package-"));
  try {
    const pluginDir = path.join(dir, "source"),
      out = path.join(dir, "out"),
      unpacked = path.join(dir, "unpacked");
    const files = {
      "package.json": JSON.stringify({
        name: "vue-test",
        version: "2.0.0",
        type: "module",
        tsweb: {
          accessApi: 1,
          clientApi: 2,
          client: "./dist/index.js",
          styles: ["./dist/style.css"],
        },
      }),
      "index.js": "export function apply() {}",
      "dist/index.js": "export default function(ctx) {}",
      "dist/style.css": ".test[data-v-test]{color:red}",
      "ui/index.js":
        'import Page from "./Page.vue"; export default ctx => ctx.page({ id: "page", component: Page })',
      "ui/Page.vue": '<template><div class="test">test</div></template><style scoped>.test { color: red }</style>',
      "client/old.js": "window.tsweb.registerView({})",
      "test/test.mjs": "test source",
    };
    for (const [rel, content] of Object.entries(files)) {
      const file = path.join(pluginDir, rel);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, content);
    }
    await validate(pluginDir, "vue-test", { build: true });
    assert.match(
      await fs.readFile(path.join(pluginDir, "dist/index.js"), "utf8"),
      /vue/,
    );
    await validate(pluginDir, "vue-test", { build: false });
    const tgz = await pack(pluginDir, "vue-test", "2.0.0", out);
    await fs.mkdir(unpacked);
    await extract({ file: tgz, cwd: unpacked });
    const installed = path.join(unpacked, "vue-test");
    assert.deepEqual((await fs.readdir(installed)).sort(), [
      "dist",
      "index.js",
      "package.json",
    ]);
    assert.deepEqual((await fs.readdir(path.join(installed, "dist"))).sort(), [
      "index.js",
      "style.css",
    ]);
    await fs.rm(path.join(pluginDir, "dist/style.css"));
    await assert.rejects(
      validate(pluginDir, "vue-test", { build: false }),
      /缺少插件样式/,
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
