import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadProjectileCatalog, clearProjectileDataCache, withSources } from "../ui/api/projectileDataApi.js";
import { clearItemDataCache } from "../ui/api/itemDataApi.js";

const read = (path) => JSON.parse(readFileSync(new URL("../../" + path, import.meta.url)));
const items = read("data-items/client/ID.json");
const shots = read("data-projectiles/client/ProjectileData.json");
const sources = read("data-projectiles/client/ProjectileSources.json");
test("选弹、喷射偏移和武器转化与普通弹药分开", () => {
  const { byProjectile: ids, compatible } = sources;
  assert.deepEqual(ids[10], [66]);
  assert.ok(compatible[14].includes(533));
  assert.ok(!compatible[14].includes(1254));
  assert.ok(ids[242].includes(1254));
  assert.deepEqual(ids[85], [506, 1910]);
  assert.deepEqual(ids[136], [758, 772]);
  assert.deepEqual(ids[137], [759, 772]);
  assert.deepEqual(ids[138], [760, 772]);
  assert.ok(ids[1017].includes(779) && ids[1017].includes(5134));
  assert.ok(!ids[302] && !ids[610] && !ids[857]);
  assert.deepEqual(ids[1047], [5514]);
  assert.deepEqual(ids[1128], [1226]);
  assert.deepEqual(ids[1130], [3292]);
  for (const [shot, list] of [...Object.entries(ids), ...Object.entries(compatible)]) {
    assert.ok(shots.dict[shot]);
    assert.equal(list.length, new Set(list).size);
    for (const id of list) assert.ok(items.dict[id]);
  }
});
test("按兼容武器检索不会把它标成确定来源，保留敌方弹幕标记", () => {
  const { dict } = withSources(shots, items, sources);
  assert.match(dict[14].search, /巨兽鲨/);
  assert.doesNotMatch(dict[14].label, /巨兽鲨/);
  assert.match(dict[14].detail, /兼容武器/);
  assert.match(dict[1128].search, /叶绿双刃刀/);
  assert.equal(dict[302].label, "敌方狙击弹");
  assert.ok(!shots.dict[1128].sources);
});
test("旧库和半更新时仅回退来源列，两库一致后支持重试", async (t) => {
  let phase = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    const path = url.split("?")[0].slice("/plugins/".length);
    if (!phase && path.endsWith("catalog.json")) return new Response("", { status: 404 });
    const data = read(path);
    if (phase === 1 && path === "data-items/client/catalog.json") data.version = "0.0.0";
    if (phase === 3) {
      if (data.version) data.version = "1.2.0";
      if (path.endsWith("ID.json")) data.dict[1226].chinese = "新版装备名称";
      if (path.endsWith("ProjectileData.json")) data.list.find(x => x.id === 1128).chinese = "新版弹幕名称";
    }
    return Response.json(data);
  });
  t.mock.method(console, "warn", () => {});
  t.after(() => { clearProjectileDataCache(); clearItemDataCache(); });
  for (; phase < 2; phase++) {
    const { dict } = await loadProjectileCatalog();
    assert.equal(dict[1128].chinese, "叶绿孢子");
    assert.equal(dict[1128].label, undefined);
  }
  const result = await loadProjectileCatalog();
  assert.equal(result.dict[1128].label, "叶绿双刃刀");
  assert.equal(result.version, sources.version);
  phase = 3;
  const upgraded = await loadProjectileCatalog();
  assert.equal(upgraded.dict[1128].label, "新版装备名称");
  assert.equal(upgraded.dict[1128].chinese, "新版弹幕名称");
});
