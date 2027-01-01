import { before, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
const workspaceRoot = fileURLToPath(new URL("../../../", import.meta.url));
const dom = new JSDOM(
  '<html><body><div id="tsweb-overlays" class="tsweb-ui"></div><div id="vote-overlays"></div></body></html>',
  { url: "http://localhost/vote", pretendToBeVisual: true },
).window;
for (const key of [
  "window",
  "document",
  "Document",
  "ShadowRoot",
  "Element",
  "HTMLElement",
  "SVGElement",
  "Node",
  "Event",
  "localStorage",
  "location",
  "history",
])
  Object.defineProperty(globalThis, key, {
    configurable: true,
    value: key === "window" ? dom : dom[key],
  });
globalThis.confirm = () => true;
globalThis.requestAnimationFrame = dom.requestAnimationFrame.bind(dom);
globalThis.cancelAnimationFrame = dom.cancelAnimationFrame.bind(dom);
// JSDOM has no layout engine; selection geometry is covered by browser checks.
globalThis.ResizeObserver = class ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
};
let mount,
  flushPromises,
  registerVote,
  Manage,
  Voting,
  LegacyImport,
  reactive,
  routerApi;
before(async () => {
  const { build } = await import("vite"),
    { default: vue } = await import("@vitejs/plugin-vue");
  await build({
    root: workspaceRoot,
    configFile: false,
    logLevel: "error",
    plugins: [vue()],
    resolve: {
      alias: { "@tsweb/client": path.join(workspaceRoot, "client/sdk.js") },
    },
    build: {
      outDir: path.join(workspaceRoot, "tmp/vote-ui-test"),
      emptyOutDir: true,
      lib: {
        entry: fileURLToPath(new URL("./ui-entry.js", import.meta.url)),
        formats: ["es"],
        fileName: () => "views.mjs",
      },
      rollupOptions: { external: ["vue", "vue-router"] },
    },
  });
  ({ mount, flushPromises } = await import("@vue/test-utils"));
  ({ reactive } = await import("vue"));
  routerApi = await import("vue-router");
  ({ registerVote, Manage, Voting, LegacyImport } =
    await import("../../../tmp/vote-ui-test/views.mjs"));
});
const round = () => ({
  id: "r1",
  title: "下周期地图",
  description: "选择你喜欢的世界",
  status: "open",
  archived: false,
  createdAt: "2026-10-17",
  endAt: null,
  baseWeight: 1,
  maxVotesPerUser: 1,
  allowProposals: true,
  maxProposalsPerUser: 1,
  allowUnbound: true,
  weightRules: [],
  options: [
    { id: "a", text: "经典", type: "preset", score: 0, votes: 0 },
    { id: "b", text: "专家", type: "preset", score: 0, votes: 0 },
  ],
});

test("management routes isolate archives, search, selection and round actions", async (t) => {
  const pages = [];
  registerVote({ page: (page) => pages.push(page) });
  assert.deepEqual(
    pages.map((p) => p.path),
    ["/b/vote", "/b/vote/archive"],
  );
  assert.ok(pages.every((p) => p.feature === "vote:manage"));
  const rounds = [
    { ...round(), id: "old", title: "历史议题", archived: true },
    { ...round(), id: "done", title: "已结束议题", status: "closed" },
    round(),
  ];
  let failRefresh = false;
  const host = {
    state: reactive({ disposing: [] }),
    leaveGuards: new Set(),
    api: async (url) => {
      if (url === "/api/vote/admin/rounds") {
        if (failRefresh) throw new Error("刷新中断");
        return { rounds: structuredClone(rounds) };
      }
      const [, id, verb] = url.match(/rounds\/(\w+)\/(archive|unarchive)$/);
      const item = rounds.find((r) => r.id === id);
      item.archived = verb === "archive";
      item.archivedAt = item.archived ? new Date().toISOString() : null;
      return { success: true };
    },
  };
  const router = routerApi.createRouter({
    history: routerApi.createMemoryHistory(),
    routes: pages,
  });
  await router.push("/b/vote");
  const wrapper = mount(
    { template: "<RouterView />" },
    {
      global: {
        plugins: [router],
        provide: { [Symbol.for("tsweb.vue.host")]: host },
      },
      attachTo: document.body,
    },
  );
  t.after(() => wrapper.unmount());
  const titles = () =>
    wrapper.findAll(".round-nav strong").map((n) => n.text());
  const move = async () => {
    await wrapper
      .findAll(".workspace-footer .compact-button")
      .at(-1)
      .trigger("click");
    document.querySelector(".confirmation .primary").click();
    await flushPromises();
  };
  await flushPromises();
  assert.deepEqual(titles(), ["已结束议题", "下周期地图"]);
  assert.equal(wrapper.get(".workspace-title").text(), "已结束议题");
  assert.doesNotMatch(wrapper.text(), /历史议题/);
  failRefresh = true;
  await move();
  assert.match(wrapper.get('[role="alert"]').text(), /刷新中断/);
  failRefresh = false;
  assert.deepEqual(titles(), ["下周期地图"]);
  assert.equal(wrapper.get(".workspace-title").text(), "下周期地图");
  await router.push("/b/vote/archive");
  await flushPromises();
  assert.deepEqual(titles(), ["已结束议题", "历史议题"]);
  assert.equal(wrapper.findAll(".mobile-round-picker option").length, 2);
  assert.doesNotMatch(wrapper.text(), /下周期地图/);
  const search = wrapper.get('[aria-label="搜索投票"]');
  await search.setValue("下周期");
  assert.equal(wrapper.find(".workspace-title").exists(), false);
  await search.setValue("历史");
  assert.equal(wrapper.get(".workspace-title").text(), "历史议题");
  await search.setValue("");
  await move();
  await move();
  assert.match(wrapper.get(".workspace-empty").text(), /还没有归档投票/);
  await router.push("/b/vote");
  await flushPromises();
  assert.equal(titles().length, 3);
  assert.equal(rounds[1].status, "closed");

  // Another administrator archives this round during editing.
  await wrapper.get(".workspace-tabs button:last-child").trigger("click");
  const titleInput = '[aria-label="投票标题"]';
  await wrapper.get(titleInput).setValue("未保存标题");
  rounds[0].archived = true;
  await wrapper.get('[aria-label="刷新投票"]').trigger("click");
  await flushPromises();
  assert.equal(wrapper.get(titleInput).element.value, "未保存标题");
  assert.match(wrapper.get('[role="alert"]').text(), /草稿/);
  await wrapper.get(".workspace-tabs button:first-child").trigger("click");
  await flushPromises();
  assert.deepEqual(titles(), ["已结束议题", "下周期地图"]);
  assert.equal(wrapper.find('[role="alert"]').exists(), false);
});

test("playtime editor uses labelled hour and bonus controls with one inclusive rule, and add/remove/save stay wired", async (t) => {
  const r = round(),
    calls = [];
  r.weightRules = [
    { field: "playtime_hours", op: ">", threshold: 50, weight: 0.5 },
  ];
  const host = {
    state: reactive({ disposing: [] }),
    leaveGuards: new Set(),
    api: async (url, options) => {
      calls.push([url, options]);
      if (options?.method === "PATCH") Object.assign(r, options.json);
      return { rounds: [r], qqBindAvailable: true, playtimeAvailable: true };
    },
  };
  const router = routerApi.createRouter({
    history: routerApi.createMemoryHistory(),
    routes: [{ path: "/", component: Manage }],
  });
  await router.push("/");
  await router.isReady();
  const wrapper = mount(
    { template: "<RouterView />" },
    {
      global: {
        plugins: [router],
        provide: { [Symbol.for("tsweb.vue.host")]: host },
      },
      attachTo: document.body,
    },
  );
  t.after(() => wrapper.unmount());
  await flushPromises();
  await wrapper
    .findAll("button")
    .find((b) => b.text() === "设置与规则")
    .trigger("click");
  await flushPromises();
  assert.equal(wrapper.findAll(".playtime-rule").length, 1);
  assert.equal(wrapper.findAll(".playtime-weights select").length, 0);
  assert.match(wrapper.find(".playtime-weights").text(), /达到门槛即加分/);
  await wrapper.find('[aria-label="规则 1 时长"]').setValue("50.5");
  await wrapper.find('[aria-label="规则 1 附加分值"]').setValue("0.75");
  await wrapper.find(".playtime-add").trigger("click");
  assert.equal(wrapper.findAll(".playtime-rule").length, 2);
  await wrapper.find('[aria-label="删除规则 2"]').trigger("click");
  assert.equal(wrapper.findAll(".playtime-rule").length, 1);
  await wrapper.find(".inline-editor form").trigger("submit");
  await flushPromises();
  const patch = calls.find(([, o]) => o?.method === "PATCH");
  assert.deepEqual(patch[1].json.weightRules, [
    { field: "playtime_hours", op: ">=", threshold: 50.5, weight: 0.75 },
  ]);
});
test("admin component lists rounds, uses host requests, displays details and releases the unsaved guard", async (t) => {
  const calls = [],
    guards = new Set();
  const r = round();
  const host = {
    state: reactive({ disposing: [] }),
    leaveGuards: guards,
    api: async (url, options) => {
      calls.push([url, options]);
      if (url.endsWith("/detail"))
        return {
          success: true,
          round: {
            ...r,
            options: r.options.map((o) => ({
              ...o,
              voters: [
                {
                  username: "Alice",
                  qq: "123456",
                  player: "Alice",
                  nickname: "昵称",
                  weight: 1,
                  at: "2026-10-17",
                },
              ],
            })),
          },
        };
      return { rounds: [r], qqBindAvailable: true, playtimeAvailable: true };
    },
  };
  const router = routerApi.createRouter({
    history: routerApi.createMemoryHistory(),
    routes: [{ path: "/", component: Manage }],
  });
  await router.push("/");
  await router.isReady();
  const wrapper = mount(
    { template: "<RouterView />" },
    {
      global: {
        plugins: [router],
        provide: { [Symbol.for("tsweb.vue.host")]: host },
      },
      attachTo: document.body,
    },
  );
  t.after(() => wrapper.unmount());
  await flushPromises();
  assert.match(wrapper.text(), /下周期地图/);
  assert.ok(
    wrapper
      .findAll("button")
      .every(
        (button) => button.text().trim() || button.attributes("aria-label"),
      ),
    "every action has a visible or accessible label",
  );
  assert.equal(guards.size, 1);
  await wrapper
    .findAll("button")
    .find((b) => b.text().startsWith("参与记录"))
    .trigger("click");
  await flushPromises();
  assert.match(wrapper.find(".workspace-records").text(), /Alice/);
  assert.match(wrapper.find(".workspace-records").text(), /昵称 · 123456/);
  assert.ok(calls.some(([url]) => url.endsWith("/detail")));
  wrapper.unmount();
  assert.equal(guards.size, 0);
  assert.equal(document.querySelector("#tsweb-overlays").textContent, "");
});
test("vote image settings are discoverable, preview drafts, save their own configuration and protect unsaved edits", async (t) => {
  const calls = [],
    config = {
      enabled: true,
      theme: "pixel",
      accent: "",
      optionsPerPage: 20,
      showDescription: true,
    };
  const host = {
    state: reactive({ disposing: [] }),
    leaveGuards: new Set(),
    api: async (url, options) => {
      calls.push([url, options]);
      if (url.endsWith("/preview"))
        return { images: ["data:image/png;base64,iVBOR"], pages: 1 };
      if (url.endsWith("/rendering"))
        return {
          config: options?.json?.config || config,
          revision: options?.method === "POST" ? "rev2" : "rev1",
          engine: { loaded: true, enabled: true },
        };
      return { rounds: [round()] };
    },
  };
  const router = routerApi.createRouter({
    history: routerApi.createMemoryHistory(),
    routes: [{ path: "/", component: Manage }],
  });
  await router.push("/");
  await router.isReady();
  const wrapper = mount(
    { template: "<RouterView />" },
    {
      global: {
        plugins: [router],
        provide: { [Symbol.for("tsweb.vue.host")]: host },
      },
      attachTo: document.body,
    },
  );
  t.after(() => wrapper.unmount());
  await flushPromises();
  await wrapper
    .findAll("button")
    .find((b) => b.text() === "图片样式")
    .trigger("click");
  await flushPromises();
  const panel = document.querySelector(".vote-render-settings");
  assert.ok(panel);
  assert.match(panel.textContent, /data\/vote\/rendering.json/);
  assert.deepEqual(
    [...panel.querySelector("select").options].map((option) => option.value),
    ["mist", "space", "pixel", "cream"],
  );
  assert.deepEqual(
    [...panel.querySelector("select").options].map(
      (option) => option.textContent,
    ),
    ["A · 白纸公报", "B · 午夜信号", "C · 苔原手札", "D · 海盐票根"],
  );
  assert.match(panel.textContent, /投票成功示例/);
  assert.match(panel.textContent, /提案成功示例/);
  const theme = panel.querySelector("select");
  theme.value = "cream";
  theme.dispatchEvent(new Event("change", { bubbles: true }));
  await flushPromises();
  const confirmBefore = globalThis.confirm;
  globalThis.confirm = () => false;
  try {
    assert.ok(
      [...host.leaveGuards].some((check) => check() === false),
      "dirty style settings block leaving",
    );
  } finally {
    globalThis.confirm = confirmBefore;
  }
  panel.querySelector(".preview-actions button").click();
  await flushPromises();
  const preview = calls.find(([url]) => url.endsWith("/preview"));
  assert.equal(preview[1].json.config.theme, "cream");
  assert.equal(preview[1].json.roundId, "r1");
  assert.equal(panel.querySelectorAll("img").length, 1);
  panel
    .querySelector("form")
    .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await flushPromises();
  assert.equal(
    calls.find(
      ([url, options]) =>
        url.endsWith("/rendering") && options.method === "POST",
    )[1].json.revision,
    "rev1",
  );
  assert.match(panel.textContent, /即时生效/);
});

test("player two-click confirmation posts once, updates totals, and preserves server rejection feedback", async (t) => {
  const previous = globalThis.fetch,
    r = round(),
    calls = [];
  const my = {
    votesLeft: 1,
    proposalsLeft: 1,
    votedOptions: [],
    weight: 1,
    baseWeight: 1,
    weightRules: [],
  };
  let reject = false;
  globalThis.fetch = async (url, options = {}) => {
    calls.push([url, options]);
    const data = url.endsWith("/player/me")
      ? { username: "Alice", qq: "123456" }
      : url.endsWith("/cast")
        ? { error: "投票冲突，请重试" }
        : { rounds: [{ ...r, my: { ...my } }], loginAvailable: true };
    const status = url.endsWith("/cast") && reject ? 400 : 200;
    return { ok: status === 200, status, json: async () => data };
  };
  const wrapper = mount(Voting, { attachTo: document.body });
  t.after(() => {
    wrapper.unmount();
    globalThis.fetch = previous;
  });
  await flushPromises();
  const button = wrapper.findAll("button.option-main")[0];
  await button.trigger("click");
  assert.equal(calls.filter(([u]) => u.endsWith("/cast")).length, 0);
  reject = true;
  await button.trigger("click");
  await flushPromises();
  assert.equal(calls.filter(([u]) => u.endsWith("/cast")).length, 1);
  assert.match(wrapper.text(), /投票冲突，请重试/);
  assert.equal(
    calls.find(([u]) => u.endsWith("/cast"))[1].credentials,
    "same-origin",
  );
});
test("player without QQ support still shows results and disables login", async (t) => {
  const previous = globalThis.fetch;
  globalThis.fetch = async (url) => ({
    ok: !url.endsWith("/player/me"),
    status: url.endsWith("/player/me") ? 401 : 200,
    json: async () =>
      url.endsWith("/player/me")
        ? { error: "请先登录" }
        : { rounds: [round()], loginAvailable: false },
  });
  const wrapper = mount(Voting);
  t.after(() => {
    wrapper.unmount();
    globalThis.fetch = previous;
  });
  await flushPromises();
  assert.match(wrapper.text(), /下周期地图/);
  assert.equal(
    wrapper
      .findAll("button")
      .find((b) => b.text() === "登录以参加投票")
      .attributes("disabled"),
    "",
  );
});

test("player keeps rules folded, uses a compact quota and never exposes anonymous proposal identity", async (t) => {
  const previous = globalThis.fetch,
    r = round();
  r.options.push({
    id: "secret",
    text: "隐藏署名的提案",
    type: "custom",
    anonymous: true,
    proposerDisplay: "must-not-display",
    score: 0,
    votes: 0,
  });
  r.my = { votesLeft: 1, proposalsLeft: 1, votedOptions: [], weight: 1.5 };
  globalThis.fetch = async (url) => ({
    ok: true,
    status: 200,
    json: async () =>
      url.endsWith("/player/me")
        ? { username: "Alice", qq: "private-qq" }
        : { rounds: [r], loginAvailable: true },
  });
  const wrapper = mount(Voting);
  t.after(() => {
    wrapper.unmount();
    globalThis.fetch = previous;
  });
  await flushPromises();
  assert.match(wrapper.find(".participation").text(), /还可投 1 项/);
  assert.match(wrapper.find(".participation").text(), /每票 1.5 分/);
  assert.equal(
    wrapper.find(".vote-footer details").attributes("open"),
    undefined,
  );
  assert.doesNotMatch(
    wrapper.text(),
    /must-not-display|private-qq|开始时间|每票权重/,
  );
  assert.match(wrapper.text(), /匿名提案/);
});

test("elapsed rounds lock voting and proposals before the next server refresh, highlighting only final leaders", async (t) => {
  const previous = globalThis.fetch,
    calls = [],
    r = round();
  r.endAt = new Date(Date.now() - 1000).toISOString();
  r.options[0].score = 2;
  r.my = { votesLeft: 1, proposalsLeft: 1, votedOptions: [], weight: 1 };
  globalThis.fetch = async (url) => {
    calls.push(url);
    return {
      ok: true,
      status: 200,
      json: async () =>
        url.endsWith("/player/me")
          ? { username: "Alice" }
          : { rounds: [r], loginAvailable: true },
    };
  };
  const wrapper = mount(Voting);
  t.after(() => {
    wrapper.unmount();
    globalThis.fetch = previous;
  });
  await flushPromises();
  assert.match(wrapper.find(".participation").text(), /投票已结束/);
  assert.equal(
    wrapper
      .findAll(".option-main")
      .every((b) => b.attributes("disabled") !== undefined),
    true,
  );
  assert.equal(wrapper.find(".proposal").exists(), false);
  assert.equal(wrapper.findAll(".winner-mark").length, 1);
  assert.equal(
    calls.some((url) => /\/cast$|\/propose$/.test(url)),
    false,
  );
});

test("login dialog takes focus, cycles keyboard focus and restores the login entry", async (t) => {
  const previous = globalThis.fetch;
  globalThis.fetch = async (url) => ({
    ok: !url.endsWith("/player/me"),
    status: url.endsWith("/player/me") ? 401 : 200,
    json: async () =>
      url.endsWith("/player/me")
        ? { error: "请先登录" }
        : { rounds: [round()], loginAvailable: true },
  });
  const wrapper = mount(Voting, { attachTo: document.body });
  t.after(() => {
    wrapper.unmount();
    globalThis.fetch = previous;
  });
  await flushPromises();
  const entry = wrapper.find(".participation button");
  entry.element.focus();
  await entry.trigger("click");
  await flushPromises();
  const dialog = document.querySelector(".modal"),
    account = dialog.querySelector("input");
  assert.equal(document.activeElement, account);
  const last = dialog.querySelector('button[type="submit"]');
  last.focus();
  last.dispatchEvent(
    new dom.KeyboardEvent("keydown", {
      key: "Tab",
      bubbles: true,
      cancelable: true,
    }),
  );
  assert.equal(document.activeElement, dialog.querySelector("button"));
  dialog.querySelector(".modal-close").click();
  await flushPromises();
  assert.equal(document.activeElement, entry.element);
});

test("migration UI shows the old file location, requires preview, submits the votes module and invalidates changed input", async (t) => {
  const calls = [],
    host = {
      state: reactive({ disposing: [], notice: "" }),
      api: async (url, options) => {
        calls.push([url, options]);
        if (url.endsWith("/modules"))
          return {
            modules: [
              {
                id: "votes",
                title: "旧版投票",
                available: true,
                description: "仅空库导入",
                sourceHint:
                  "旧版后端 backend/data/votes.json；环境变量 TSWeb_VOTES_PATH",
              },
            ],
          };
        return {
          imported: [{ title: "旧轮次" }],
          skipped: [],
          conflicts: [],
          applied: options.json.dryRun === false,
          counts: { rounds: 1, votes: 0 },
        };
      },
    };
  const wrapper = mount(LegacyImport, {
    global: { provide: { [Symbol.for("tsweb.vue.host")]: host } },
  });
  t.after(() => wrapper.unmount());
  await flushPromises();
  await wrapper.find("select").setValue("votes");
  assert.match(wrapper.text(), /backend\/data\/votes.json/);
  assert.match(wrapper.text(), /TSWeb_VOTES_PATH/);
  const input = JSON.stringify({ rounds: [], votes: [] });
  await wrapper.find("textarea").setValue(input);
  const preview = wrapper
    .findAll("button")
    .find((b) => b.text().includes("预览导入"));
  const apply = wrapper
    .findAll("button")
    .find((b) => b.text().includes("确认导入"));
  assert.equal(apply.attributes("disabled"), "");
  await preview.trigger("click");
  await flushPromises();
  assert.equal(apply.attributes("disabled"), undefined);
  assert.equal(calls.at(-1)[1].json.module, "votes");
  assert.equal(calls.at(-1)[1].json.dryRun, true);
  await wrapper.find("textarea").setValue(input + " ");
  assert.equal(apply.attributes("disabled"), "");
  await preview.trigger("click");
  await flushPromises();
  await apply.trigger("click");
  await flushPromises();
  assert.equal(calls.at(-1)[1].json.dryRun, false);
  assert.equal(host.state.notice, "导入已完成");
  assert.equal(apply.attributes("disabled"), "");
});

test("player login on HTTP uses an encrypted challenge without SubtleCrypto", async t => {
  const { generateKeyPairSync, privateDecrypt, webcrypto } = await import("node:crypto");
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const publicKey = pair.publicKey.export({ type: "spki", format: "pem" });
  const previous = globalThis.fetch;
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  Object.defineProperty(globalThis, "crypto", {
    configurable: true, value: { getRandomValues: webcrypto.getRandomValues.bind(webcrypto) },
  });
  let sent;
  globalThis.fetch = async (url, opts) => {
    const ok = data => ({ ok: true, status: 200, json: async () => data });
    if (url.endsWith("/player/me")) return { ok: false, status: 401, json: async () => ({ error: "请先登录" }) };
    if (url.endsWith("/player/key")) return ok({ publicKey, keyId: "fixture" });
    if (url.endsWith("/player/login")) {
      sent = JSON.parse(opts.body);
      return ok({ player: { name: "测试" } });
    }
    return ok({ rounds: [round()], loginAvailable: true });
  };
  const wrapper = mount(Voting, { attachTo: document.body });
  t.after(() => {
    wrapper.unmount();
    globalThis.fetch = previous;
    Object.defineProperty(globalThis, "crypto", descriptor);
  });
  await flushPromises();
  await wrapper.get(".participation button").trigger("click");
  await flushPromises();
  const form = document.querySelector(".modal form");
  const password = "测试登录🔒";
  for (const [i, el] of [...form.querySelectorAll("input")].entries()) {
    el.value = i ? password : "test";
    el.dispatchEvent(new dom.Event("input", { bubbles: true }));
  }
  form.dispatchEvent(new dom.Event("submit", { bubbles: true, cancelable: true }));
  for (let i = 0; i < 30 && !sent; i++) await new Promise(r => setTimeout(r, 10));
  assert.ok(sent, form.textContent);
  assert.deepEqual(Object.keys(sent).sort(), ["account", "encryptedPassword", "keyId"]);
  assert.equal(sent.keyId, "fixture");
  assert.equal(privateDecrypt({ key: pair.privateKey, oaepHash: "sha256" },
    Buffer.from(sent.encryptedPassword, "base64")).toString(), password);
});
