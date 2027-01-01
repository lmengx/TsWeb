import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const source = await readFile(
  new URL("../ui/LegacyImport.vue", import.meta.url),
  "utf8",
);
const server = await readFile(new URL("../index.js", import.meta.url), "utf8");
const entry = await readFile(
  new URL("../ui/index.js", import.meta.url),
  "utf8",
);
const host = await readFile(
  new URL("../../../client/App.vue", import.meta.url),
  "utf8",
);
const pkg = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8"),
);
test("Vue 导入页面使用的管理接口均有对应后端路由", () => {
  for (const [method, route] of [
    ["get", "/api/legacy-import/modules"],
    ["post", "/api/legacy-import/run"],
  ]) {
    assert.ok(source.includes(route));
    assert.ok(server.includes(`app.${method}('${route}'`));
  }
});
test("Vue 导入页面声明宿主权限与分区，入口使用 API 2", () => {
  assert.match(entry, /ctx\.page/);
  assert.ok(entry.includes('"backend"'));
  assert.ok(entry.includes('"legacy-import:legacy-import"'));
  assert.ok(host.includes('host.canFeature(page.feature)'));
  assert.equal(pkg.tsweb.clientApi, 2);
  assert.equal(pkg.tsweb.client, "./dist/index.js");
});
