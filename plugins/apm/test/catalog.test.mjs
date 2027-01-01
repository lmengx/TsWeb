import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { GithubCatalog, parseManifest, extractArchive } from "../catalog.js";
import {
  archive,
  manifestRow,
  zip,
  meta,
  github,
  upstreamFetch,
} from "./fixtures.mjs";

async function fixture(t, options = {}) {
  await fs.mkdir("tmp", { recursive: true });
  const dir = await fs.mkdtemp(path.resolve("tmp/apm-cache-test-"));
  const catalog = new GithubCatalog(dir, {
    fetcher: upstreamFetch,
    ...options,
  });
  t.after(async () => {
    catalog.dispose();
    await fs.rm(dir, { force: true, recursive: true });
  });
  await catalog.init();
  return { catalog, dir };
}
test("catalog is read from the verified release ZIP and recovers an identical cache", async (t) => {
  const { catalog, dir } = await fixture(t);
  const first = await catalog.get();
  assert.equal(first.plugins.length, 2);
  assert.equal(first.source.sha256, meta.sha256);
  assert.equal(first.plugins[0].description, "Probe 说明");
  assert.equal(first.source.digestVerified, true);
  assert.equal((await catalog.get()).bytes, first.bytes);
  const restored = new GithubCatalog(dir, {
    fetcher: async () => {
      throw Error("offline");
    },
  });
  t.after(() => restored.dispose());
  await restored.init();
  const cached = await restored.get();
  assert.equal(cached.source.stale, true);
  assert.match(cached.source.error, /offline/);
  assert.equal(cached.plugins[0].version, first.plugins[0].version);
  await assert.rejects(restored.get({ strict: true }), /offline/);
});
test("digest failure preserves prior release and strict installs cannot use failed refresh", async (t) => {
  let corrupt = false;
  const { catalog } = await fixture(t, {
    fetcher: async (url) => {
      if (!corrupt) return upstreamFetch(url);
      const data = github();
      data.assets[0].id++;
      return new Response(
        String(url).includes("/releases/tags/")
          ? JSON.stringify(data)
          : Buffer.from("corrupted"),
      );
    },
  });
  await catalog.get();
  corrupt = true;
  const result = await catalog.get({ force: true });
  assert.equal(result.source.stale, true);
  assert.match(result.source.error, /SHA-256/);
  assert.equal(result.source.assetId, meta.assetId);
  await assert.rejects(catalog.get({ strict: true }), /SHA-256/);
});
test("untrusted redirects, oversized responses and wrong asset URLs are rejected", async (t) => {
  const { catalog } = await fixture(t, {
    fetcher: async () =>
      new Response(null, {
        status: 302,
        headers: { location: "http://127.0.0.1/private" },
      }),
  });
  await assert.rejects(catalog.get(), /地址无效/);
  const huge = await fixture(t, {
    fetcher: async () =>
      new Response("", {
        headers: { "content-length": String(100 * 1024 * 1024) },
      }),
  });
  await assert.rejects(huge.catalog.get(), /过大/);
  const invalid = await fixture(t, {
    fetcher: async () => {
      const data = github();
      data.assets[0].browser_download_url = "https://other.example/plugins.zip";
      return Response.json(data);
    },
  });
  await assert.rejects(invalid.catalog.get(), /元数据无效/);
});

test("asset downloads use the selected GitHub API asset and official CDN without the browser host", async (t) => {
  const calls = [];
  const { catalog } = await fixture(t, {
    fetcher: async (url, options) => {
      const address = new URL(url);
      calls.push(address.hostname);
      if (address.pathname.includes("/releases/tags/"))
        return Response.json(github());
      assert.equal(options.headers.Accept, "application/octet-stream");
      if (address.hostname === "api.github.com") {
        assert.equal(
          address.pathname,
          `/repos/UnrealMultiple/TShockPlugin/releases/assets/${meta.assetId}`,
        );
        return new Response(null, {
          status: 302,
          headers: {
            location: "https://release-assets.githubusercontent.com/test.zip",
          },
        });
      }
      assert.equal(address.hostname, "release-assets.githubusercontent.com");
      return new Response(zip);
    },
  });
  assert.equal((await catalog.get()).plugins.length, 2);
  assert.deepEqual(calls, [
    "api.github.com",
    "api.github.com",
    "release-assets.githubusercontent.com",
  ]);
});
test("ZIP extraction selects DLLs, rejects traversal and case-insensitive duplicates", async () => {
  const selected = await extractArchive(zip, new Set(["Plugins/Probe.dll"]));
  assert.deepEqual([...selected.keys()], ["Plugins/Probe.dll"]);
  await assert.rejects(
    extractArchive(archive([["../evil.dll", "x"]]), new Set()),
    /invalid|无效/i,
  );
  await assert.rejects(
    extractArchive(
      archive([
        ["Plugins/A.dll", "x"],
        ["Plugins/a.dll", "y"],
      ]),
      new Set(),
    ),
    /重复/,
  );
});
test("manifest rejects unsafe DLL names, malformed dependencies, duplicate identities and invalid versions", () => {
  for (const patch of [
    { Path: "../Probe.dll" },
    { Dependencies: [null] },
    { AssemblyName: null },
    { Version: "1.0-beta" },
    { HotReload: "false" },
    { Path: "Wrong.dll" },
  ])
    assert.throws(
      () =>
        parseManifest(
          Buffer.from(JSON.stringify([manifestRow("Probe", [], patch)])),
        ),
      /字段无效/,
    );
  assert.throws(
    () =>
      parseManifest(
        Buffer.from(
          JSON.stringify([manifestRow("Probe"), manifestRow("probe")]),
        ),
      ),
    /字段无效/,
  );
  assert.equal(
    parseManifest(Buffer.from(JSON.stringify([manifestRow("中文.插件")])))[0]
      .assemblyName,
    "中文.插件",
  );
});
test("disposal aborts in-progress upstream requests", async (t) => {
  const { catalog } = await fixture(t, {
    fetcher: async (url, { signal }) =>
      new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
      }),
  });
  const pending = catalog.get();
  catalog.dispose();
  await assert.rejects(pending, /abort/i);
});
