import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Documentation, sourceFor } from "../documentation.js";
import { renderDocument } from "../ui/markdown.js";
const plugins = [{ assemblyName: "AutoFish" }];
async function folder(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "apm-doc-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}
test("only known assemblies resolve, including external repositories", () => {
  for (const name of [
    "../evil",
    "a/b",
    "x?y",
    "a%2f",
    "https://invalid",
    "a#b",
  ])
    assert.throws(() => sourceFor(name));
  for (const name of ["WorldModify", "FishShop", "PlayerManager"])
    assert.equal(
      sourceFor(name).raw,
      "https://raw.githubusercontent.com/UnrealMultiple/TShock" +
        name +
        "/master/README.md",
    );
  assert.equal(
    sourceFor("Economics.Core").url,
    "https://github.com/UnrealMultiple/TShockPlugin/blob/master/src/Economics.Core/README.md",
  );
  assert.throws(() => new Documentation("").get("Unknown", plugins), {
    status: 404,
  });
});
test("single flight, persistent cache and expired offline fallback", async (t) => {
  const dir = await folder(t);
  let calls = 0;
  const docs = new Documentation(dir, async (url, options) => {
    assert.equal(url, sourceFor("AutoFish").raw);
    assert.equal(options.redirect, "error");
    calls++;
    return new Response("# 自动钓鱼");
  });
  const [a, b] = await Promise.all([
    docs.get("AutoFish", plugins),
    docs.get("AutoFish", plugins),
  ]);
  assert.equal(a.markdown, "# 自动钓鱼");
  assert.equal(a, b);
  assert.equal(calls, 1);
  const offline = new Documentation(dir, async () => {
    throw Error("offline");
  });
  assert.equal((await offline.get("AutoFish", plugins)).stale, undefined);
  await fs.utimes(path.join(dir, (await fs.readdir(dir))[0]), 1, 1);
  const last = await offline.get("AutoFish", plugins);
  assert.equal(last.stale, true);
  assert.equal(last.markdown, a.markdown);
  const blocked = new Documentation(
    dir,
    async () => new Response("<html>blocked</html>"),
  );
  assert.deepEqual(await blocked.get("AutoFish", plugins), last);
});
test("oversize, missing and invalid documents cannot replace cache", async (t) => {
  const dir = await folder(t);
  for (const res of [
    new Response("x".repeat(262145)),
    new Response("missing", { status: 404 }),
    new Response("access denied", {
      headers: { "content-type": "text/html; charset=utf-8" },
    }),
    new Response("<!doctype html><title>Access denied</title>"),
    new Response(""),
  ]) {
    const docs = new Documentation(dir, async () => res);
    assert.ok((await docs.get("AutoFish", plugins)).unavailable);
  }
  assert.deepEqual(await fs.readdir(dir), []);
});
test("markdown renders tables, headings and code without active HTML or auto-loading images", () => {
  const md = [
    "# 插件",
    "## 配置",
    "| 命令 |",
    "| --- |",
    "| /test |",
    "",
    "<img src=x onerror=alert(1)>",
    "[unsafe](javascript:alert(1))",
    "![remote](https://example.org/p.png)",
    "[related](../Back/README.md)",
    "国内社区trhub.cn",
    "```json",
    "<script>foo</script>",
    "```",
  ].join("\n");
  const { html, headings } = renderDocument({
    markdown: md,
    url: sourceFor("AutoFish").url,
  });
  assert.deepEqual(headings, ["插件", "配置"]);
  assert.match(html, /<table>/);
  assert.match(html, /data-copy/);
  assert.doesNotMatch(html, /xn--/);
  assert.match(html, /src\/Back\/README.md/);
  assert.doesNotMatch(html, /<img|<script|href="javascript:/i);
});
