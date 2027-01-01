import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { configure } from "../ui/utils/api.js";
import {
  getItemConfig,
  getProjConfig,
  scanItems,
  scanItemById,
} from "../ui/api/antiCheatApi.js";

for (const [name, getConfig] of [
  ["物品", getItemConfig],
  ["弹幕", getProjConfig],
]) {
  test(`${name}配置每次调用宿主当前服接口，兼容包装响应`, async () => {
    let server = "s1",
      calls = 0;
    configure(async () => {
      const config = { server, call: ++calls };
      return {
        status: "200",
        config: calls === 1 ? config : { status: 200, config },
      };
    });
    assert.equal((await getConfig()).server, "s1");
    server = "s2";
    assert.equal((await getConfig()).server, "s2");
    assert.equal((await getConfig()).call, 3);
  });
  test(`${name}配置不会吞掉宿主错误或包装内错误`, async () => {
    configure(async () => {
      throw new Error("连接被拒绝");
    });
    await assert.rejects(getConfig(), /连接被拒绝/);
    for (const [data, expected] of [
      [{ status: 500, error: "业务错误" }, /业务错误/],
      [
        { status: "200", config: { status: 500, error: "包装内错误" } },
        /包装内错误/,
      ],
      [{ config: null }, /响应格式无效/],
      [{ config: [] }, /响应格式无效/],
    ]) {
      configure(async () => data);
      await assert.rejects(getConfig(), expected);
    }
  });
}
test("扫描路径与宿主 POST 路由一致，使用统一 API 并携带 itemId", async () => {
  const calls = [];
  configure(async (url, options) => {
    calls.push({ url, options });
    return { status: 200 };
  });
  await scanItems();
  await scanItemById(42, "all");
  const host = readFileSync(new URL("../index.js", import.meta.url), "utf8");
  assert.deepEqual(
    calls.map((c) => c.url),
    ["/api/tshock/itemscan", "/api/tshock/itemscan-by-id"],
  );
  for (const call of calls) {
    assert.ok(host.includes(`app.post('${call.url}'`));
    assert.equal(call.options.method, "POST");
  }
  assert.deepEqual(calls[1].options.json, { itemId: 42, scope: "all" });
});
