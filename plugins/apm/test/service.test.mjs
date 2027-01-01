import test from "node:test";
import assert from "node:assert/strict";
import {
  ApmService,
  compareVersions,
  dependencyClosure,
  externalKey,
} from "../service.js";
import { parseManifest } from "../catalog.js";
import { zip, meta, archive, manifestRow } from "./fixtures.mjs";

function fixture() {
  let runtime = [],
    installed,
    binding;
  const plugins = parseManifest(
    Buffer.from(
      JSON.stringify([
        manifestRow("Probe", ["Dependency"]),
        manifestRow("Dependency"),
      ]),
    ),
  );
  const release = { meta, bytes: zip, plugins, source: meta };
  const ctx = {
    servers: { getRaw: (id) => (["a", "b"].includes(id) ? { id } : null) },
    configAnything: {
      listPlugins: async () => ({
        plugins: runtime,
        observation: { hooks: 30 },
      }),
      installPlugin: async (id, input) => {
        installed = { id, input };
        runtime = [
          native("Probe", {
            loadContext: `tsweb:${externalKey("Probe")}:test`,
          }),
        ];
        return { loaded: true };
      },
      registerConfiguration: async (input) => {
        binding = input;
        return { ...input, id: "binding" };
      },
      listConfigurations: () =>
        binding ? [binding, { slot: "main", id: "other" }] : [],
      unregisterConfiguration: async (id) => ({ removed: id }),
    },
  };
  const catalog = { get: async () => release, dispose() {} };
  const service = new ApmService(ctx, catalog);
  return {
    service,
    ctx,
    release,
    runtime: (rows) => (runtime = rows),
    installed: () => installed,
    binding: () => binding,
  };
}
const native = (name, extra = {}) => ({
  id: `${name}-id`,
  name,
  assemblyName: name,
  version: "1.0.0",
  assemblyVersion: "1.0.0.0",
  reads: [],
  ...extra,
});
const input = (extra) => ({
  assemblyName: "Probe",
  assetId: meta.assetId,
  sha256: meta.sha256,
  ...extra,
});

test("logical package ownership permits uninstalling the first consumer while retaining its framework", async () => {
  const f = fixture();
  f.release.plugins[1].hotReload = false;
  const loadContext = `tsweb:${externalKey("Probe")}:legacy`;
  f.runtime([
    native("Probe", { loadContext, packageKey: externalKey("Probe") }),
    native("Dependency", { loadContext, packageKey: externalKey("Dependency"), version: "1.2.0.0" }),
  ]);
  const rows = (await f.service.list("a")).plugins;
  assert.equal(rows[0].uninstallable, true);
  assert.equal(rows[1].managed, true);
  assert.equal(rows[1].uninstallable, false);
  f.ctx.configAnything.unloadPlugin = async (id, fields) => {
    assert.deepEqual(fields.reloadableAssemblies, ["Probe"]);
    return { unloaded: true };
  };
  await f.service.uninstall("a", { assemblyName: "Probe" });
  await f.service.install("a", input({ replace: true }));
  assert.deepEqual(f.installed().input.files.map(file => file.fileName), ["Probe.dll"]);
  assert.equal(f.installed().input.reloadable, true);
});

test("numeric .NET versions support 2–4 components without lexicographic mistakes", () => {
  assert.equal(compareVersions("1.10.0", "1.9.9"), 1);
  assert.equal(compareVersions("1.2", "1.2.0.0"), 0);
  assert.equal(compareVersions("999999999999999999.0", "2.0"), 1);
  assert.equal(compareVersions("bad", "1.0"), null);
});
test("dependency order resolves transitive libraries once and rejects cycles", () => {
  const rows = parseManifest(
    Buffer.from(
      JSON.stringify([
        manifestRow("A", ["B", "Library"]),
        manifestRow("B", ["Library"]),
      ]),
    ),
  );
  assert.deepEqual(
    dependencyClosure(rows, "A").map((p) => p.assemblyName),
    ["Library", "B", "A"],
  );
  rows[1].dependencies = ["A"];
  assert.throws(() => dependencyClosure(rows, "A"), /循环/);
  assert.throws(() => dependencyClosure(rows, "Missing"), /不在/);
});
test("catalog matches assembly identity but compares Plugin.Version like upstream APM", async () => {
  const f = fixture();
  f.runtime([
    native("Probe", {
      version: "1.0",
      assemblyVersion: "9.0",
      loadContext: `tsweb:${externalKey("Probe")}:x`,
    }),
    native("Dependency", { version: "2.0", assemblyVersion: "0.0.0" }),
  ]);
  const result = await f.service.list("a");
  assert.equal(result.plugins[0].status, "update");
  assert.equal(result.plugins[0].managed, true);
  assert.equal(result.plugins[1].status, "newer");
});
test("installation delegates exact release main and dependency bytes to config-anything", async () => {
  const f = fixture();
  const result = await f.service.install("a", input());
  assert.equal(result.loaded, true);
  assert.equal(result.instances[0].id, "Probe-id");
  assert.equal(f.installed().input.mainFile, "Probe.dll");
  assert.deepEqual(
    f.installed().input.files.map((p) => p.fileName),
    ["Dependency.dll", "Probe.dll"],
  );
  assert.equal(f.installed().input.files[1].bytes.toString(), "probe bytes");
  await assert.rejects(
    f.service.install("a", input({ sha256: "0".repeat(64) })),
    /已变化/,
  );
});
test("native and foreign managed plugins cannot be overwritten; own updates require explicit intent", async () => {
  const f = fixture();
  for (const loadContext of [
    "Default",
    `tsweb:${externalKey("Other")}:x`,
    undefined,
  ]) {
    f.runtime([native("Probe", { loadContext })]);
    await assert.rejects(
      f.service.install("a", input({ replace: true })),
      /其他加载器/,
    );
  }
  f.runtime([
    native("Probe", { loadContext: `tsweb:${externalKey("Probe")}:x` }),
  ]);
  await assert.rejects(f.service.install("a", input()), /明确选择更新/);
  assert.equal(
    (await f.service.install("a", input({ replace: true }))).loaded,
    true,
  );
});
test("dependencies from native and foreign external packages are shared only when sufficiently new", async () => {
  const f = fixture();
  f.release.plugins[1].hotReload = false;
  for (const loadContext of [
    "Default",
    `tsweb:${externalKey("Other")}:instance`,
  ]) {
    f.runtime([
      native("Dependency", {
        loadContext,
        version: "1.2.0.0",
        assemblyVersion: "1.0.0.0",
      }),
    ]);
    await f.service.install("a", input());
    assert.deepEqual(
      f.installed().input.files.map((p) => p.fileName),
      ["Probe.dll"],
    );
    assert.deepEqual(f.installed().input.sharedDependencies, [
      { assemblyName: "Dependency", minimumVersion: "1.2.0.0" },
    ]);
    assert.equal(f.installed().input.reloadable, true);
  }
  f.runtime([
    native("Dependency", {
      loadContext: "Default",
      version: "1.0",
      assemblyVersion: "99.0",
    }),
  ]);
  await assert.rejects(f.service.install("a", input()), /版本过旧/);
});

test("dependencies owned by the target package remain owned during updates", async () => {
  const f = fixture();
  const loadContext = `tsweb:${externalKey("Probe")}:instance`;
  f.runtime([
    native("Probe", { loadContext }),
    native("Dependency", { loadContext }),
  ]);
  await f.service.install("a", input({ replace: true }));
  assert.deepEqual(f.installed().input.sharedDependencies, []);
  assert.deepEqual(
    f.installed().input.files.map((p) => p.fileName),
    ["Dependency.dll", "Probe.dll"],
  );
});

test("dependencies absent from the catalog may reuse an existing external provider", async () => {
  const f = fixture();
  f.release.plugins = f.release.plugins.filter(
    (row) => row.assemblyName === "Probe",
  );
  f.runtime([
    native("Dependency", {
      loadContext: `tsweb:${externalKey("Other")}:instance`,
    }),
  ]);
  await f.service.install("a", input());
  assert.deepEqual(
    f.installed().input.files.map((p) => p.fileName),
    ["Probe.dll"],
  );
  assert.equal(
    f.installed().input.sharedDependencies[0].assemblyName,
    "Dependency",
  );
  assert.equal(
    f.installed().input.sharedDependencies[0].minimumVersion,
    undefined,
  );
});
test("non-reloadable dependencies block replacing an active package", async () => {
  const f = fixture();
  f.release.plugins[1].hotReload = false;
  f.runtime([
    native("Probe", { loadContext: `tsweb:${externalKey("Probe")}:x` }),
  ]);
  await assert.rejects(
    f.service.install("a", input({ replace: true })),
    /不支持热更新/,
  );
});
test("missing dependency DLL fails before loader invocation", async () => {
  const f = fixture();
  f.release.bytes = archive([["Plugins/Probe.dll", "x"]]);
  await assert.rejects(f.service.install("a", input()), /缺少依赖/);
  assert.equal(f.installed(), undefined);
});
test("configuration confirmation delegates a stable APM slot and hides the duplicate foundation sidebar entry", async () => {
  const f = fixture();
  f.runtime([native("Probe")]);
  await f.service.bind("a", {
    assemblyName: "Probe",
    pluginId: "Probe-id",
    path: "Probe.json",
    title: "Probe 配置",
  });
  assert.equal(f.binding().slot, "apm");
  assert.equal(f.binding().sidebar, false);
  assert.equal(f.service.pages("a").length, 1);
  await assert.rejects(
    f.service.bind("b", {
      assemblyName: "Other",
      pluginId: "Probe-id",
      path: "x",
    }),
    /目标插件/,
  );
  await assert.rejects(f.service.remove("a", "other"), /不存在/);
});
test("concurrent installs are rejected per server, aborted requests never invoke loader", async () => {
  const f = fixture();
  let resolve;
  f.ctx.configAnything.installPlugin = () => new Promise((r) => (resolve = r));
  const pending = f.service.install("a", input());
  await assert.rejects(f.service.install("a", input()), /已有插件操作任务/);
  while (!resolve) await new Promise((r) => setImmediate(r));
  f.runtime([native("Probe")]);
  resolve({ loaded: true });
  await pending;
  const signal = AbortSignal.abort();
  f.runtime([]);
  await assert.rejects(f.service.install("a", input(), { signal }), /abort/i);
  f.service.dispose();
  await assert.rejects(f.service.list("a"), /停用/);
});

test("uninstall removes only package APM pages after native success and includes bundled components", async () => {
  const f = fixture(),
    events = [];
  const loadContext = `tsweb:${externalKey("Probe")}:instance`;
  f.runtime([
    native("Probe", { loadContext }),
    native("Dependency", { loadContext }),
  ]);
  f.ctx.configAnything.listConfigurations = () => [
    { id: "apm", slot: "apm", pluginId: "Probe-id" },
    { id: "main", slot: "main", pluginId: "Probe-id" },
    { id: "foreign", slot: "apm", pluginId: "Other-id" },
  ];
  f.ctx.configAnything.unloadPlugin = async (id, fields) => {
    assert.equal(id, "a");
    assert.deepEqual(fields, {
      assemblyName: "Probe",
      reloadableAssemblies: ["Probe", "Dependency"],
    });
    events.push("unload");
    return { unloaded: true };
  };
  f.ctx.configAnything.unregisterConfiguration = async (id, server) => {
    assert.equal(server, "a");
    events.push(id);
  };
  const row = (await f.service.list("a")).plugins[0];
  assert.equal(row.uninstallable, true);
  assert.deepEqual(row.uninstallPluginNames, ["Probe", "Dependency"]);
  const result = await f.service.uninstall("a", { assemblyName: "Probe" });
  assert.deepEqual(events, ["unload", "apm"]);
  assert.equal(result.removedPages, 1);
  assert.deepEqual(result.cleanupErrors, []);
});

test("uninstall rejects foreign loaders and non-reloadable bundled plugins", async () => {
  const f = fixture();
  for (const loadContext of ["Default", `tsweb:${externalKey("Other")}:x`]) {
    f.runtime([native("Probe", { loadContext })]);
    assert.equal((await f.service.list("a")).plugins[0].uninstallable, false);
    await assert.rejects(
      f.service.uninstall("a", { assemblyName: "Probe" }),
      /其他加载器/,
    );
  }
  const loadContext = `tsweb:${externalKey("Probe")}:x`;
  f.runtime([
    native("Probe", { loadContext }),
    native("Dependency", { loadContext }),
  ]);
  f.release.plugins[1].hotReload = false;
  await assert.rejects(
    f.service.uninstall("a", { assemblyName: "Probe" }),
    /Dependency/,
  );
});

test("native refusal preserves pages; cleanup failure reports completed unload accurately", async () => {
  const f = fixture();
  f.runtime([
    native("Probe", { loadContext: `tsweb:${externalKey("Probe")}:x` }),
  ]);
  f.ctx.configAnything.listConfigurations = () => [
    { id: "page", slot: "apm", pluginId: "Probe-id" },
  ];
  let cleanup = 0;
  f.ctx.configAnything.unregisterConfiguration = async () => {
    cleanup++;
    throw new Error("disk full");
  };
  f.ctx.configAnything.unloadPlugin = async () => {
    throw new Error("Consumer 正在共享依赖");
  };
  await assert.rejects(
    f.service.uninstall("a", { assemblyName: "Probe" }),
    /Consumer/,
  );
  assert.equal(cleanup, 0);
  f.ctx.configAnything.unloadPlugin = async () => ({ unloaded: true });
  const result = await f.service.uninstall("a", { assemblyName: "Probe" });
  assert.equal(result.unloaded, true);
  assert.equal(result.removedPages, 0);
  assert.match(result.cleanupErrors[0], /disk full/);
});

test("uninstall shares install queue and aborted requests never invoke native unload", async () => {
  const f = fixture();
  f.runtime([
    native("Probe", { loadContext: `tsweb:${externalKey("Probe")}:x` }),
  ]);
  let complete,
    calls = 0;
  f.ctx.configAnything.unloadPlugin = () => {
    calls++;
    return new Promise((r) => (complete = r));
  };
  const pending = f.service.uninstall("a", { assemblyName: "Probe" });
  await assert.rejects(f.service.install("a", input()), /已有插件操作任务/);
  while (!complete) await new Promise((r) => setImmediate(r));
  complete({ unloaded: true });
  await pending;
  await assert.rejects(
    f.service.uninstall(
      "a",
      { assemblyName: "Probe" },
      { signal: AbortSignal.abort() },
    ),
    /abort/i,
  );
  assert.equal(calls, 1);
});
