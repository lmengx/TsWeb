import { test, before } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { JSDOM } from "jsdom";
import { groupBans } from "../../../shared/ban-groups.js";
const dom = new JSDOM(
  '<html><body><div id="tsweb-overlays"></div></body></html>',
  { url: "http://localhost/" },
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
  "history",
  "location",
])
  Object.defineProperty(globalThis, key, {
    configurable: true,
    value: key === "window" ? dom : dom[key],
  });
let mount, flushPromises, reactive, Bans;
before(async () => {
  const { build } = await import("vite"),
    { default: vue } = await import("@vitejs/plugin-vue");
  await build({
    configFile: false,
    logLevel: "error",
    plugins: [vue()],
    resolve: { alias: { "@tsweb/client": path.resolve("client/sdk.js") } },
    build: {
      outDir: `tmp/bans-ui-${process.pid}`,
      emptyOutDir: true,
      lib: {
        entry: path.resolve("plugins/base/test/bans-ui-entry.js"),
        formats: ["es"],
        fileName: () => "view.mjs",
      },
      rollupOptions: { external: ["vue", "vue-router"] },
    },
  });
  ({ mount, flushPromises } = await import("@vue/test-utils"));
  ({ reactive } = await import("vue"));
  Bans = (await import(`../../../tmp/bans-ui-${process.pid}/view.mjs`)).default;
});
const bans = [
  {
    ticket: 7,
    identifier: "ip:203.0.113.42",
    reason: "测试封禁",
    operator: "admin",
    startMs: 1000,
    permanent: true,
  },
  {
    ticket: 8,
    identifier: "acc:Alice",
    reason: "另一个账户",
    startMs: 1000,
    endMs: 2000,
    expired: true,
  },
];
const entry = {
  id: "one",
  time: 2000,
  outcome: "connected",
  ip: "203.0.113.42",
  player: "角色名",
  matchedBans: [{ ticket: 7, identifier: "ip:203.0.113.42", startMs: 1000 }],
};
async function fixture(options = {}) {
  const calls = [],
    state = reactive({ serverId: options.serverId ?? "a" });
  const host = {
    state,
    canFeature: id => id !== "base:player-detail" || options.playerAccess !== false,
    canAction: id => id === "base.post.base.bans.duration" ? options.adjust !== false
      : options.allowed !== false || id !== "base.get.base.bans.entries",
    api: async (url, opts) => {
      calls.push({ url, opts, server: state.serverId });
      if (url.endsWith("/duration")) return { ...opts.json, auditTickets: opts.json.tickets.map(ticket => ({ ticket })) };
      if (url.includes("/entries?"))
        return options.entries
          ? options.entries(url, opts)
          : { entries: [entry], total: 1, scope: "all", afterBan: true };
      return { bans: state.serverId === "a" ? [...(options.bans ?? bans)] : [] };
    },
  };
  const { createRouter, createMemoryHistory } = await import("vue-router");
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/s/bans", component: {} }],
  });
  await router.push(options.path || "/s/bans?tab=entries");
  const wrapper = mount(Bans, {
    attachTo: document.body,
    global: {
      plugins: [router],
      provide: { [Symbol.for("tsweb.vue.host")]: host },
    },
  });
  await flushPromises();
  return { wrapper, calls, state, router };
}
const result = (entries = [entry], total = entries.length) => ({
  entries,
  total,
  scope: "all",
  afterBan: true,
});
const tab = (wrapper, text) =>
  wrapper.findAll('[role="tab"]').find((node) => node.text() === text);

const multiIp = ["ip:192.0.2.1", "acc:Alice", "uuid:test", "ip:192.0.2.2"]
  .map((identifier, index) => ({ ...bans[0], ticket: 10 + index, identifier }));

test("ban groups require matching timestamps, status, reason and operator without conflicting accounts", () => {
  const [ip, account] = multiIp;
  for (const change of [
    { startMs: 1001 }, { operator: "other" }, { reason: "不同原因" },
    { expired: true }, { permanent: false, endMs: 5000 }, { identifier: "other:key" },
  ]) assert.equal(groupBans([{ ...ip, ...change }, account]).length, 2);
  for (const change of [{ startMs: null }, { operator: "" }, { permanent: false, endMs: null }])
    assert.equal(groupBans(multiIp.map(row => ({ ...row, ...change }))).length, 4);
  assert.equal(groupBans([...multiIp, { ...account, ticket: 99, identifier: "acc:Bob" }]).length, 5);
  const timed = multiIp.map(row => ({ ...row, permanent: false, endMs: 5000 }));
  assert.equal(groupBans(timed).length, 1);
  assert.equal(groupBans([...timed, { ...timed[0], ticket: 99, endMs: 5001 }]).length, 2);
});

async function chooseOption(trigger, value) {
  trigger.click();
  await flushPromises();
  const list = document.getElementById(trigger.getAttribute("aria-controls"));
  const option = [...list.querySelectorAll('[role="option"]')].find(o => o.dataset.value === String(value));
  assert.ok(option);
  option.click();
  await flushPromises();
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
}

test("one ban occupies one row, with account first and every original ticket accessible", async () => {
  const f = await fixture({ path: "/s/bans", bans: multiIp });
  try {
    assert.equal(f.wrapper.findAll("tbody tr").length, 1);
    assert.equal(f.wrapper.find("tbody a").exists(), false);
    assert.match(f.wrapper.find(".ban-group-summary").text(), /2 IP · 1 UUID/);
    await f.wrapper.find(".ban-group-summary").trigger("click");
    assert.equal(f.wrapper.get(".ban-account-link").text(), "Alice");
    assert.equal(f.wrapper.get(".ban-members a").attributes("href"), "#/s/players/Alice");
    assert.equal(f.wrapper.findAll(".ban-members li").length, 4);
    await f.wrapper.find(".ban-members li:nth-child(2) button").trigger("click");
    await flushPromises();
    assert.equal(document.querySelectorAll(".ban-confirm li").length, 1);
    assert.match(document.querySelector(".ban-confirm li").textContent, /192\.0\.2\.1/);
    document.querySelector(".ui-modal .danger").click();
    await flushPromises();
    assert.deepEqual(f.calls.filter(c => c.url.includes("/unban?")).map(c => c.url),
      ["/api/base/players/unban?ticket=10&fullDelete=false"]);
  } finally { f.wrapper.unmount(); }
});

test("clicking a row toggles details without exposing links when player access is denied", async () => {
  const f = await fixture({ path: "/s/bans", bans: multiIp, playerAccess: false });
  try {
    const row = f.wrapper.get("tbody tr");
    await row.get("input").trigger("click");
    assert.equal(f.wrapper.find(".ban-inspector").exists(), false);
    await row.get(".target-copy strong").trigger("click");
    assert.equal(row.get(".entry-button").attributes("aria-expanded"), "true");
    assert.match(f.wrapper.get(".ban-inspector").text(), /Alice/);
    assert.equal(f.wrapper.find(".ban-inspector a").exists(), false);
    await row.get(".ban-reason").trigger("click");
    assert.equal(row.get(".entry-button").attributes("aria-expanded"), "false");
    assert.equal(f.wrapper.find(".ban-inspector").exists(), false);
  } finally { f.wrapper.unmount(); }
});

for (const [filter, tickets] of [["", [11, 10, 13, 12]], ["IP", [10, 13]], ["192.0.2.2", [13]]]) {
  test("group unban includes only matching tickets: " + (filter || "all"), async () => {
    const f = await fixture({ path: "/s/bans", bans: multiIp });
    try {
      await f.wrapper.find("thead input").setValue(true);
      if (filter === "IP") await chooseOption(f.wrapper.get('[aria-label="封禁标识类型"]').element, filter);
      else await f.wrapper.find(".ban-search").setValue(filter);
      assert.match(f.wrapper.find(".ban-selection").text(), new RegExp("已选 " + tickets.length + " 条"));
      await f.wrapper.find(".unban-link").trigger("click");
      await flushPromises();
      assert.equal(f.calls.some(c => c.url.includes("/unban?")), false);
      document.querySelector(".ui-modal .danger").click();
      await flushPromises();
      assert.deepEqual(f.calls.filter(c => c.url.includes("/unban?")).map(c =>
        Number(new URL(c.url, "http://localhost").searchParams.get("ticket"))), tickets);
    } finally { f.wrapper.unmount(); }
  });
}

test("adjustment only changes matching tickets and never falls back to unban", async () => {
  const endMs = Date.now() + 86400000;
  const f = await fixture({ path: "/s/bans", bans: multiIp.map(m => ({ ...m, permanent: false, endMs })) });
  try {
    await chooseOption(f.wrapper.get('[aria-label="封禁标识类型"]').element, "IP");
    await f.wrapper.get(".entry-button").trigger("click");
    await f.wrapper.get(".inspector-duration").trigger("click");
    const form = document.querySelector(".duration-form");
    assert.match(form.textContent, /匹配的 2 条标识/);
    assert.equal(form.querySelector("[type=submit]").disabled, true);
    const modes = [...form.querySelectorAll(".mode-switch button")];
    assert.equal(modes.find(b => b.getAttribute("aria-pressed") === "true").textContent.trim(), "延长至");
    modes.find(b => b.textContent.trim() === "延长").click();
    await flushPromises();
    form.querySelector(".duration-presets button").click();
    await flushPromises();
    form.querySelector("[type=submit]").click();
    await flushPromises();
    assert.deepEqual(f.calls.filter(c => c.opts?.method === "POST").map(c => [c.url, c.opts.json]),
      [["/api/base/bans/duration", { tickets: [10, 13], startMs: 1000, endMs, mode: "extend", permanent: false, durationSeconds: 3600 }]]);
    assert.ok(!f.calls.some(c => c.url.includes("unban")));
    assert.equal(document.querySelector(".duration-form"), null);
  } finally { f.wrapper.unmount(); }
});

test("scope search limits the duration update to the selected ticket", async () => {
  const endMs = Date.now() + 86400000;
  const bans = Array.from({ length: 8 }, (_, i) => ({
    ...multiIp[0], ticket: i === 3 ? 1 : 110 + i, identifier: "ip:192.0.2." + (i + 1), permanent: false, endMs,
  }));
  const f = await fixture({ path: "/s/bans", bans });
  try {
    assert.equal(f.wrapper.find("select").exists(), false);
    await f.wrapper.get(".entry-button").trigger("click");
    await f.wrapper.get(".inspector-duration").trigger("click");
    const form = document.querySelector(".duration-form");
    const trigger = form.querySelector('[role="combobox"][aria-label="调整范围"]');
    trigger.click();
    await flushPromises();
    const input = document.querySelector('[aria-label="搜索标识或票号"]');
    input.value = "#1";
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    await flushPromises();
    const options = document.querySelectorAll('[aria-label="调整范围"] [role="option"]');
    assert.equal(options.length, 1);
    assert.match(options[0].textContent, /192\.0\.2\.4/);
    options[0].click();
    await flushPromises();
    assert.match(form.querySelector(".single-target").textContent, /#1 ·/);
    form.querySelector(".mode-switch button:last-child").click();
    await flushPromises();
    form.querySelector("[type=submit]").click();
    await flushPromises();
    assert.deepEqual(f.calls.find(c => c.url === "/api/base/bans/duration").opts.json.tickets, [1]);
  } finally { f.wrapper.unmount(); }
});

test("temporary bans can become permanent without a deadline or relative duration", async () => {
  const endMs = Date.now() + 86400000;
  const f = await fixture({ path: "/s/bans", bans: multiIp.map(m => ({ ...m, permanent: false, endMs })) });
  try {
    await f.wrapper.get(".entry-button").trigger("click");
    await f.wrapper.get(".inspector-duration").trigger("click");
    const form = document.querySelector(".duration-form");
    const permanent = [...form.querySelectorAll(".mode-switch button")].find(b => b.textContent.trim() === "永久");
    permanent.click();
    await flushPromises();
    assert.equal(form.querySelector("input"), null);
    assert.match(form.textContent, /4 条标识/);
    assert.equal(form.querySelector("[type=submit]").textContent.trim(), "确认永久封禁");
    form.querySelector("[type=submit]").click();
    await flushPromises();
    assert.deepEqual(f.calls.filter(c => c.opts?.method === "POST").map(c => c.opts.json),
      [{ tickets: [11, 10, 13, 12], startMs: 1000, endMs, mode: "until", permanent: true }]);
  } finally { f.wrapper.unmount(); }
});

test("duration changes respect permissions, expiration and server switches", async () => {
  for (const [adjust, row] of [[false, bans[0]], [true, bans[1]], [true, bans[0]]]) {
    const f = await fixture({ path: "/s/bans", bans: [row], adjust });
    try {
      await f.wrapper.get(".entry-button").trigger("click");
      const button = f.wrapper.find(".inspector-duration");
      assert.equal(button.exists(), adjust);
      if (button.exists()) {
        await button.trigger("click");
        assert.equal(document.querySelector(".mode-switch"), null);
        assert.ok(document.querySelector(".date-field"));
        if (row.expired) assert.equal(f.wrapper.find(".inspector-unban").exists(), false);
        f.state.serverId = "b";
        await flushPromises();
        assert.equal(document.querySelector(".duration-form"), null);
      }
    } finally { f.wrapper.unmount(); }
  }
});

test("ban-list tab comes first and the default entry opens the ban list", async () => {
  const f = await fixture({ path: "/s/bans" });
  try {
    assert.deepEqual(
      f.wrapper.findAll('[role="tab"]').map((node) => node.text()),
      ["封禁名单", "封禁后进入记录"],
    );
    assert.equal(
      tab(f.wrapper, "封禁名单").attributes("aria-selected"),
      "true",
    );
    assert.equal(f.wrapper.find(".ban-workspace").exists(), true);
    assert.equal(
      f.calls.some((call) => call.url.includes("/entries?")),
      false,
    );
  } finally {
    f.wrapper.unmount();
  }
});

test("entry query, tab clicks and browser back select the matching module", async () => {
  const f = await fixture({ path: "/s/bans?tab=bans" });
  try {
    await f.router.push("/s/bans?tab=entries");
    await flushPromises();
    assert.equal(
      tab(f.wrapper, "封禁后进入记录").attributes("aria-selected"),
      "true",
    );
    await tab(f.wrapper, "封禁名单").trigger("click");
    await flushPromises();
    assert.equal(f.router.currentRoute.value.query.tab, "bans");
    assert.equal(f.wrapper.find(".ban-workspace").exists(), true);
    f.router.back();
    await flushPromises();
    assert.equal(f.router.currentRoute.value.query.tab, "entries");
    assert.equal(f.wrapper.find(".combined-entries").exists(), true);
  } finally {
    f.wrapper.unmount();
  }
});

test("history entry opens a combined strictly post-ban feed without selecting a player or showing a time toggle", async () => {
  const f = await fixture();
  try {
    assert.match(f.wrapper.find(".combined-entries").text(), /角色名/);
    assert.match(f.wrapper.find(".combined-entries").text(), /ip:203.0.113.42/);
    assert.match(f.wrapper.find(".combined-status").text(), /尝试进入/);
    assert.equal(f.wrapper.find(".entry-filter input").exists(), false);
    assert.equal(f.wrapper.find(".ban-inspector").exists(), false);
    const query = new URL(
      f.calls.find((call) => call.url.includes("/entries?")).url,
      "http://localhost",
    ).searchParams;
    assert.equal(query.get("scope"), "all");
    assert.equal(query.get("afterBan"), "true");
    assert.equal(query.has("ticket"), false);
    assert.equal(query.has("identifier"), false);
  } finally {
    f.wrapper.unmount();
  }
});
test("multiple players appear together and pagination preserves global post-ban scope", async () => {
  const f = await fixture({
    entries: () =>
      result(
        [
          entry,
          { ...entry, id: "two", player: "另一位玩家", ip: "203.0.113.2" },
        ],
        12,
      ),
  });
  try {
    assert.equal(f.wrapper.findAll(".combined-entry").length, 2);
    assert.match(f.wrapper.find(".combined-entry-list").text(), /另一位玩家/);
    await f.wrapper
      .find(".combined-entries .ui-pager button:last-child")
      .trigger("click");
    await flushPromises();
    const query = new URL(
      f.calls.filter((call) => call.url.includes("/entries?")).at(-1).url,
      "http://localhost",
    ).searchParams;
    assert.equal(query.get("page"), "2");
    assert.equal(query.get("scope"), "all");
    assert.equal(query.get("afterBan"), "true");
  } finally {
    f.wrapper.unmount();
  }
});
test("server switch aborts old request and discards a late previous-server response", async () => {
  let finish;
  const f = await fixture({
    entries: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  try {
    const oldFinish = finish;
    const call = f.calls.find((call) => call.url.includes("/entries?"));
    f.state.serverId = "b";
    await flushPromises();
    assert.equal(call.opts.signal.aborted, true);
    oldFinish(result());
    await flushPromises();
    assert.equal(f.wrapper.find(".combined-entry").exists(), false);
    finish(result([], 0));
    await flushPromises();
    assert.match(f.wrapper.text(), /暂无封禁后的进入记录/);
  } finally {
    f.wrapper.unmount();
  }
});
test("collector errors show retry and do not claim the history is empty", async () => {
  let fails = true;
  const f = await fixture({
    entries: () => {
      if (fails) throw new Error("采集暂不可用");
      return result([], 0);
    },
  });
  try {
    assert.match(f.wrapper.find(".entry-error").text(), /采集暂不可用/);
    assert.doesNotMatch(
      f.wrapper.find(".combined-entries").text(),
      /暂无封禁后/,
    );
    fails = false;
    await f.wrapper.find(".entry-error button").trigger("click");
    await flushPromises();
    assert.match(f.wrapper.text(), /暂无封禁后的进入记录/);
  } finally {
    f.wrapper.unmount();
  }
});
test("permission denial and missing server never request entry data", async () => {
  for (const options of [{ allowed: false }, { serverId: "" }]) {
    const f = await fixture(options);
    try {
      assert.equal(
        f.calls.some((call) => call.url.includes("/entries?")),
        false,
      );
    } finally {
      f.wrapper.unmount();
    }
  }
});
test("ban details contain only ban information and do not filter the combined feed", async () => {
  const f = await fixture();
  try {
    await tab(f.wrapper, "封禁名单").trigger("click");
    await f.wrapper.find(".entry-button").trigger("click");
    assert.match(f.wrapper.find(".ban-inspector").text(), /ip:203.0.113.42/);
    assert.equal(f.wrapper.find(".entry-timeline").exists(), false);
    await f.wrapper.find(".close-inspector").trigger("click");
    assert.equal(f.wrapper.find(".ban-inspector").exists(), false);
    await tab(f.wrapper, "封禁后进入记录").trigger("click");
    await flushPromises();
    assert.match(f.wrapper.find(".combined-entries").text(), /角色名/);
  } finally {
    f.wrapper.unmount();
  }
});
test("server changes dismiss unban confirmation", async () => {
  const f = await fixture();
  try {
    await tab(f.wrapper, "封禁名单").trigger("click");
    await f.wrapper.find(".unban-link").trigger("click");
    await flushPromises();
    assert.match(document.body.textContent, /确认解封/);
    f.state.serverId = "b";
    await flushPromises();
    assert.equal(document.querySelector('[role="dialog"]'), null);
    assert.equal(
      f.calls.some((call) => call.url.includes("/unban?")),
      false,
    );
  } finally {
    f.wrapper.unmount();
  }
});

test("entry evidence expands within its row without changing the global feed", async () => {
  const f = await fixture();
  try {
    assert.equal(
      f.wrapper.find(".entry-evidence").element.style.display,
      "none",
    );
    await f.wrapper.find(".entry-expand").trigger("click");
    assert.notEqual(
      f.wrapper.find(".entry-evidence").element.style.display,
      "none",
    );
    assert.match(f.wrapper.find(".entry-evidence").text(), /ip:203.0.113.42/);
    assert.equal(f.wrapper.findAll(".combined-entry").length, 1);
    await f.wrapper.find(".entry-expand").trigger("click");
    assert.equal(
      f.wrapper.find(".entry-evidence").element.style.display,
      "none",
    );
    assert.equal(
      f.calls.filter((call) => call.url.includes("/entries?")).length,
      1,
    );
  } finally {
    f.wrapper.unmount();
  }
});

test("解封后按原期限合组，可按解封账号和状态查询，历史不参与批量解封", async () => {
  const released = multiIp.map((row, i) => ({ ...row, permanent: false, expired: true,
    releasedBy: "复核员", originalEndMs: null, endMs: 5000+i, releasedAt: 5000+i }));
  assert.equal(groupBans(released).length, 1);
  assert.equal(groupBans(released)[0].releasedAt, 5003);
  assert.equal(groupBans([...released, { ...released[0], ticket: 202, releasedBy: "另一人" }]).length, 2);
  const f = await fixture({ path: "/s/bans", bans: [...released, ...bans] });
  try {
    const w = f.wrapper;
    assert.equal(w.findAll('tbody tr').length, 3);
    await w.find("thead input").setValue(true);
    assert.match(w.find(".ban-selection").text(), /已选 1 条/);
    await w.find('.ban-search').setValue("#13");
    assert.match(w.find('tbody').text(), /已解封/);
    await w.find('.ban-search').setValue("复核员");
    assert.equal(w.findAll('tbody tr').length, 1);
    assert.match(w.find('tbody').text(), /已解封/);
    assert.equal(w.find('thead input').element.disabled, true);
    assert.equal(w.find('.unban-link').exists(), false);
    await w.find('.entry-button').trigger('click');
    assert.match(w.find('.ban-inspector').text(), /原到期时间永久解封人复核员/);
    assert.equal(w.findAll('.ban-members li').length, 4);
    assert.equal(w.findAll('.ban-members button, .inspector-unban').length, 0);
    await w.find('.ban-search').setValue('');
    const status = w.find('[aria-label="封禁状态"]');
    for (const [filter, label] of [['expired','已过期'], ['released','已解封'], ['active','永久封禁']]) {
      await chooseOption(status.element, filter);
      assert.equal(w.findAll('tbody tr').length, 1);
      assert.equal(w.find('tbody .status-badge').text(), label);
    }
  } finally { f.wrapper.unmount(); }
});
