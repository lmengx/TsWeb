import { test, before } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import {
  TASK_TEMPLATES,
  normalizeForm,
  formError,
  conditionSummary,
} from "../ui/task-model.js";

const win = new JSDOM(
  '<!doctype html><html><body><div id="tsweb-overlays" class="tsweb-ui"></div></body></html>',
  { url: "http://localhost" },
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
  "location",
  "history",
]) {
  Object.defineProperty(globalThis, key, {
    configurable: true,
    value: key === "window" ? win : win[key],
  });
}
let mount, flushPromises, reactive, Tasks;
before(async () => {
  const { build } = await import("vite");
  const { default: vue } = await import("@vitejs/plugin-vue");
  const root = path.resolve(import.meta.dirname, "../../..");
  await build({
    configFile: false,
    plugins: [vue()],
    resolve: { alias: { "@tsweb/client": path.join(root, "client/sdk.js") } },
    build: {
      outDir: path.join(root, "tmp/task-scheduler-vue-test"),
      emptyOutDir: true,
      lib: {
        entry: path.join(root, "plugins/task-scheduler/ui/Tasks.vue"),
        formats: ["es"],
        fileName: () => "tasks.mjs",
      },
      rollupOptions: { external: ["vue", "vue-router"] },
    },
  });
  ({ mount, flushPromises } = await import("@vue/test-utils"));
  ({ reactive } = await import("vue"));
  ({ default: Tasks } = await import(
    pathToFileURL(path.join(root, "tmp/task-scheduler-vue-test/tasks.mjs"))
  ));
});
const task = (id = "one", enabled = true) =>
  normalizeForm({
    ...TASK_TEMPLATES[2].build(),
    id,
    enabled,
    runCount: 4,
    commandCount: 2,
  });
function fixture(reply = () => ({})) {
  const calls = [],
    host = {
      state: reactive({ serverId: "alpha", notice: "" }),
      leaveGuards: new Set(),
      api: async (url, options = {}) => {
        calls.push([url, options]);
        return await reply(url, options);
      },
    };
  const wrapper = mount(Tasks, {
    attachTo: win.document.body,
    global: { provide: { [Symbol.for("tsweb.vue.host")]: host } },
  });
  return { wrapper, host, calls, close: () => wrapper.unmount() };
}
const dialogs = () => [...win.document.querySelectorAll('[role="dialog"]')];
const clickText = async (label, root = win.document) => {
  const button = [...root.querySelectorAll("button")].find(
    (b) => b.textContent.trim().replace(/^＋\s*/, "") === label,
  );
  assert.ok(button, `missing button: ${label}`);
  button.click();
  await flushPromises();
};
const submit = async () => {
  win.document
    .querySelector("form")
    .dispatchEvent(
      new win.Event("submit", { bubbles: true, cancelable: true }),
    );
  await flushPromises();
};
const input = async (selector, value) => {
  const element = win.document.querySelector(selector);
  element.value = value;
  element.dispatchEvent(
    new win.Event(element.tagName === "SELECT" ? "change" : "input", {
      bubbles: true,
    }),
  );
  await flushPromises();
};

function storeFixture(initial = [task()], override) {
  let savedTasks = structuredClone(initial);
  const f = fixture(async (url, options) => {
    if (override) {
      const result = override(url, options);
      if (result !== undefined) return result;
    }
    if (url.endsWith("/list"))
      return {
        tasks: savedTasks.map(({ commands, ...rest }) => ({
          ...rest,
          commandCount: commands.length,
        })),
      };
    if (url.includes("/get?"))
      return {
        task: savedTasks.find(
          (t) => t.id === new URL(url, "http://local").searchParams.get("id"),
        ),
      };
    if (url.endsWith("/save")) {
      const saved = {
        ...options.json.task,
        id: options.json.task.id || "created",
      };
      const index = savedTasks.findIndex((t) => t.id === saved.id);
      if (index < 0) savedTasks.push(saved);
      else savedTasks[index] = saved;
      return { id: saved.id, task: saved, pushOk: true };
    }
    if (url.endsWith("/delete")) {
      savedTasks = savedTasks.filter((t) => t.id !== options.json.id);
      return {};
    }
    return { logs: [], total: 0 };
  });
  return f;
}
async function startTemplate(f, index) {
  await clickText("新建任务", f.wrapper.element);
  if (index >= 0) {
    dialogs().at(-1).querySelector(`[data-template="${index}"]`).click();
    await flushPromises();
  }
  await clickText("使用所选起点", dialogs().at(-1));
}
const inspector = (f) => f.wrapper.get(".task-inspector").element;

test("list workspace loads full selected task; templates appear only in the new-task picker", async () => {
  const f = storeFixture();
  try {
    await flushPromises();
    assert.equal(f.wrapper.findAll(".task-row").length, 1);
    assert.equal(f.wrapper.findAll("[data-template]").length, 0);
    assert.match(inspector(f).textContent, /\/save/);
    assert.ok(f.calls.some(([u]) => u.includes("/get?id=one")));
    assert.equal(dialogs().length, 0);
    await clickText("新建任务", f.wrapper.element);
    assert.equal(dialogs()[0].querySelectorAll("[data-template]").length, 3);
    await clickText("取消", dialogs()[0]);
    assert.equal(f.wrapper.find("form").exists(), false);
  } finally {
    f.close();
  }
});

/**
 * 老原生客户端（client/task-scheduler.js）已移除，此处只保留 Vue 侧断言。
 *
 * 原用例（"all three templates preserve legacy payloads"）拿旧客户端的 TASK_TEMPLATES 当基线，
 * 逐字段比对 ui/task-model.js 的模板。旧客户端删除后，基线改为**冻结的旧版载荷快照**
 * （直接从被删文件 TASK_TEMPLATES[i].build() 的原值抄录，一字未改）—— 用例要守的东西没变：
 * 现役 Vue 模板必须与旧版下发出去的任务完全一致，否则老任务升级后行为会悄悄改变。
 */
const LEGACY_TASK_TEMPLATES = Object.freeze([
  {
    name: "凌晨关服重启",
    enabled: true,
    triggerMode: "daily",
    dailyTime: "03:00",
    condition: { type: "online_count", not: false, params: { min: 0, max: 0, bossNames: [], playerNames: [] } },
    execMode: "sequential",
    commands: ["/bc 服务器即将关闭", "/off confirm"],
  },
  {
    name: "自动清理地面物品",
    enabled: true,
    triggerMode: "interval",
    intervalSeconds: 7200,
    condition: { type: "always", not: false, params: { min: 0, max: 9999, bossNames: [], playerNames: [] } },
    execMode: "sequential",
    commands: ["/bc 1分钟后将清理地面物品", "/wait 60000", "/clear item 9999"],
  },
  {
    name: "定时自动保存",
    enabled: true,
    triggerMode: "interval",
    intervalSeconds: 1800,
    condition: { type: "always", not: false, params: { min: 0, max: 9999, bossNames: [], playerNames: [] } },
    execMode: "sequential",
    commands: ["/bc 正在保存世界", "/save"],
  },
]);

test("all three templates preserve legacy payloads; selection never saves or executes", async () => {
  for (let index = 0; index < 3; index++) {
    const expected = LEGACY_TASK_TEMPLATES[index];
    assert.deepEqual(TASK_TEMPLATES[index].build(), expected);
    const f = storeFixture([]);
    try {
      await flushPromises();
      await startTemplate(f, index);
      assert.equal(dialogs().length, 0, "editor stays beside task list");
      assert.equal(f.calls.filter(([, o]) => o.method === "POST").length, 0);
      assert.equal(
        win.document.querySelector("#task-name").value,
        expected.name,
      );
      await submit();
      const saved = f.calls.find(([u]) => u.endsWith("/save"))[1].json.task;
      for (const key of Object.keys(expected))
        assert.deepEqual(saved[key], expected[key], key);
      assert.equal(saved.id, "");
      assert.equal(
        f.wrapper.get(".task-row").attributes("aria-pressed"),
        "true",
      );
      saved.commands.push("changed");
      assert.deepEqual(
        TASK_TEMPLATES[index].build().commands,
        expected.commands,
      );
    } finally {
      f.close();
    }
  }
});

test("search, status filter and pagination combine", async () => {
  const f = storeFixture(
    Array.from({ length: 12 }, (_, i) => ({
      ...task(String(i), i % 2 === 0),
      name: `日常任务 ${i}`,
    })),
  );
  try {
    await flushPromises();
    assert.equal(f.wrapper.findAll(".task-row").length, 9);
    await clickText("下一页", f.wrapper.element);
    assert.equal(f.wrapper.findAll(".task-row").length, 3);
    await f.wrapper.get('[aria-label="任务状态"]').setValue("enabled");
    assert.equal(f.wrapper.findAll(".task-row").length, 6);
    await f.wrapper.get('[aria-label="搜索任务"]').setValue("任务 10");
    assert.equal(f.wrapper.findAll(".task-row").length, 1);
    await f.wrapper.get('[aria-label="搜索任务"]').setValue("不存在");
    assert.match(f.wrapper.text(), /没有匹配的任务/);
  } finally {
    f.close();
  }
});

test("dirty inline draft is protected when selecting another task, cancelling or creating", async () => {
  const f = storeFixture([task(), { ...task("two"), name: "清理" }]);
  try {
    await flushPromises();
    await clickText("编辑任务", inspector(f));
    await input("#task-name", "尚未保存");
    await f.wrapper.findAll(".task-row")[1].trigger("click");
    await flushPromises();
    assert.match(dialogs()[0].textContent, /当前编辑还没有保存/);
    await clickText("继续编辑", dialogs()[0]);
    assert.equal(win.document.querySelector("#task-name").value, "尚未保存");
    await clickText("取消", inspector(f));
    await clickText("继续编辑", dialogs()[0]);
    assert.equal(win.document.querySelector("#task-name").value, "尚未保存");
    await clickText("新建任务", f.wrapper.element);
    await clickText("丢弃修改并继续", dialogs()[0]);
    assert.equal(dialogs()[0].getAttribute("aria-label"), "创建任务");
    await clickText("取消", dialogs()[0]);
    assert.equal(f.wrapper.find("form").exists(), false);
    await f.wrapper.findAll(".task-row")[1].trigger("click");
    await flushPromises();
    assert.equal(
      f.wrapper.findAll(".task-row")[1].attributes("aria-pressed"),
      "true",
    );
  } finally {
    f.close();
  }
});

test("dirty guard blocks server/page departure and unregisters on unmount", async () => {
  const f = storeFixture();
  const original = globalThis.confirm;
  try {
    await flushPromises();
    await clickText("编辑任务", inspector(f));
    const guard = [...f.host.leaveGuards][0];
    assert.equal(guard(), true);
    await input("#task-name", "修改");
    globalThis.confirm = () => false;
    assert.equal(guard(), false);
    globalThis.confirm = () => true;
    assert.equal(guard(), true);
  } finally {
    globalThis.confirm = original;
    f.close();
  }
  assert.equal(f.host.leaveGuards.size, 0);
});

test("editing preserves IDs, unknown metadata and source object; push failure closes saved draft", async () => {
  const full = { ...task(), customMetadata: { keep: true } };
  const f = storeFixture([full], (u) =>
    u.endsWith("/save") ? { id: "one", pushError: "连接未就绪" } : undefined,
  );
  try {
    await flushPromises();
    await clickText("编辑任务", inspector(f));
    await input("#task-commands", "/bc hello\n\n/save");
    await submit();
    const saved = f.calls.find(([u]) => u.endsWith("/save"))[1].json.task;
    assert.equal(saved.id, "one");
    assert.deepEqual(saved.commands, ["/bc hello", "/save"]);
    assert.deepEqual(saved.customMetadata, { keep: true });
    assert.equal(f.wrapper.find("form").exists(), false);
    assert.match(f.wrapper.text(), /任务已保存，下发未完成/);
    assert.deepEqual(full.commands, TASK_TEMPLATES[2].build().commands);
  } finally {
    f.close();
  }
});

test("validation rejects invalid counts and empty commands before saving", async () => {
  const f = storeFixture([]);
  try {
    await flushPromises();
    await startTemplate(f, 0);
    await input("#task-min", "5");
    await input("#task-max", "1");
    await submit();
    assert.match(inspector(f).textContent, /最少人数不能大于最多人数/);
    assert.ok(!f.calls.some(([u]) => u.endsWith("/save")));
    await input("#task-min", "0");
    await input("#task-commands", "   \n");
    await submit();
    assert.match(inspector(f).textContent, /至少添加一条命令/);
    assert.ok(!f.calls.some(([u]) => u.endsWith("/save")));
  } finally {
    f.close();
  }
});

test("run/delete require confirmation; execution keeps force=false and opens selected-task records", async () => {
  const f = storeFixture();
  try {
    await flushPromises();
    await clickText("执行一次", inspector(f));
    assert.equal(f.calls.filter(([, o]) => o.method === "POST").length, 0);
    await clickText("取消", dialogs()[0]);
    await clickText("删除", inspector(f));
    await clickText("取消", dialogs()[0]);
    assert.equal(f.calls.filter(([, o]) => o.method === "POST").length, 0);
    await clickText("执行一次", inspector(f));
    await clickText("确认", dialogs()[0]);
    assert.deepEqual(f.calls.find(([u]) => u.endsWith("/run"))[1].json, {
      id: "one",
      force: false,
    });
    assert.ok(f.calls.some(([u]) => u.includes("/logs?taskId=one")));
    assert.equal(f.wrapper.get(".task-logs").exists(), true);
  } finally {
    f.close();
  }
});

test("pause and resume save complete task definitions without dropping commands or metadata", async () => {
  const f = storeFixture([{ ...task(), customMetadata: { keep: true } }]);
  try {
    await flushPromises();
    await clickText("暂停任务", inspector(f));
    const paused = f.calls.find(([u]) => u.endsWith("/save"))[1].json.task;
    assert.equal(paused.enabled, false);
    assert.deepEqual(paused.commands, TASK_TEMPLATES[2].build().commands);
    assert.deepEqual(paused.customMetadata, { keep: true });
    await clickText("启用任务", inspector(f));
    const resumed = f.calls.filter(([u]) => u.endsWith("/save")).at(-1)[1]
      .json.task;
    assert.equal(resumed.enabled, true);
    assert.match(f.wrapper.text(), /任务已启用并下发/);
  } finally {
    f.close();
  }
});

test("deleting selected task selects the remaining task and clears its predecessor's logs", async () => {
  const f = storeFixture([task(), { ...task("two"), name: "剩余任务" }]);
  try {
    await flushPromises();
    await clickText("删除", inspector(f));
    await clickText("确认", dialogs()[0]);
    assert.equal(f.wrapper.findAll(".task-row").length, 1);
    assert.match(inspector(f).textContent, /剩余任务/);
    assert.match(inspector(f).textContent, /\/save/);
  } finally {
    f.close();
  }
});

test("inline log pagination uses taskId/page/pageSize; details show command output", async () => {
  const f = storeFixture([task()], (u) =>
    u.includes("/logs/detail?")
      ? {
          log: {
            status: "success",
            commands: [
              { command: "/save", success: true, output: "世界已保存" },
            ],
          },
        }
      : u.includes("/logs?")
        ? {
            logs: [
              {
                id: 1,
                status: "success",
                triggeredAt: "2026-10-23 10:00:00",
                durationMs: 200,
              },
            ],
            total: 21,
          }
        : undefined,
  );
  try {
    await flushPromises();
    await clickText("执行记录", inspector(f));
    assert.equal(dialogs().length, 0);
    await clickText("下一页", inspector(f));
    assert.ok(
      f.calls.some(([u]) => u.includes("taskId=one&page=2&pageSize=20")),
    );
    await f.wrapper.get(".log-row").trigger("click");
    await flushPromises();
    assert.match(inspector(f).textContent, /世界已保存/);
    await clickText("任务配置", inspector(f));
    assert.equal(f.wrapper.find(".task-logs").exists(), false);
  } finally {
    f.close();
  }
});

test("late task details cannot replace a newer selection", async () => {
  let resolveFirst;
  const second = {
    ...task("two"),
    name: "第二个任务",
    commands: ["/bc 第二个"],
  };
  const f = storeFixture([task(), second], (u) =>
    u.includes("/get?id=one")
      ? new Promise((resolve) => {
          resolveFirst = resolve;
        })
      : undefined,
  );
  try {
    await flushPromises();
    await f.wrapper.findAll(".task-row")[1].trigger("click");
    await flushPromises();
    resolveFirst({ task: task() });
    await flushPromises();
    assert.match(inspector(f).textContent, /第二个任务/);
    assert.match(inspector(f).textContent, /第二个/);
    assert.doesNotMatch(inspector(f).textContent, /正在保存世界/);
  } finally {
    f.close();
  }
});

test("late detail/log/save responses from previous server cannot restore its UI", async () => {
  let resolveDetail, resolveLog, resolveSave;
  let delayDetail = true;
  const f = storeFixture([task()], (u) =>
    u.includes("/get?") && delayDetail
      ? new Promise((resolve) => {
          resolveDetail = resolve;
        })
      : u.includes("/logs?")
        ? new Promise((resolve) => {
            resolveLog = resolve;
          })
        : u.endsWith("/save")
          ? new Promise((resolve) => {
              resolveSave = resolve;
            })
          : undefined,
  );
  try {
    await flushPromises();
    delayDetail = false;
    f.host.state.serverId = "beta";
    await flushPromises();
    resolveDetail({ task: { ...task(), name: "旧服务器" } });
    await flushPromises();
    assert.doesNotMatch(inspector(f).textContent, /旧服务器/);
    await clickText("执行记录", inspector(f));
    f.host.state.serverId = "gamma";
    await flushPromises();
    resolveLog({ logs: [{ id: 9, errorSummary: "旧记录" }], total: 1 });
    await flushPromises();
    assert.equal(f.wrapper.find(".task-logs").exists(), false);
    await clickText("编辑任务", inspector(f));
    await submit();
    f.host.state.serverId = "delta";
    await flushPromises();
    resolveSave({ id: "old", pushError: "旧下发" });
    await flushPromises();
    assert.equal(f.wrapper.find("form").exists(), false);
    assert.doesNotMatch(f.wrapper.text(), /旧下发/);
  } finally {
    f.close();
  }
});

test("detail failure can retry; runtime failures remain visible and never report fabricated runs", async () => {
  let fail = true;
  const f = storeFixture([{ ...task(), runtimeAvailable: false }], (u) =>
    u.includes("/get?") && fail
      ? Promise.reject(new Error("详情连接失败"))
      : undefined,
  );
  try {
    await flushPromises();
    assert.match(inspector(f).textContent, /详情连接失败/);
    fail = false;
    await clickText("重试", inspector(f));
    assert.match(inspector(f).textContent, /运行状态未知/);
    assert.match(inspector(f).textContent, /\/save/);
    assert.doesNotMatch(f.wrapper.get(".task-row").text(), /已执行 4 次/);
  } finally {
    f.close();
  }
});

test("partial old tasks get complete nested defaults without shared references", () => {
  assert.equal(
    conditionSummary(TASK_TEMPLATES[0].build().condition),
    "无人在线",
  );
  const input = {
    condition: { type: "online_count", params: { min: 2 } },
    commands: ["/save"],
  };
  const first = normalizeForm(input),
    second = normalizeForm(input);
  assert.equal(first.condition.params.max, 9999);
  first.commands.push("/bc hello");
  first.condition.params.bossNames.push("月亮领主");
  assert.equal(second.condition.params.bossNames.length, 0);
  assert.equal(input.commands.length, 1);
  assert.equal(
    formError({ ...task(), triggerMode: "daily", dailyTime: "25:00" }),
    "请选择有效的每日执行时间。",
  );
});
test("pausing must retain commands changed by another administrator", async () => {
  let latest = task();
  const f = storeFixture([latest], (url) =>
    url.includes("/get?") ? { task: structuredClone(latest) } : undefined,
  );
  try {
    await flushPromises();
    latest = {
      ...latest,
      commands: ["/bc 已更新的命令", "/save"],
      intervalSeconds: 3600,
    };
    await clickText("暂停任务", inspector(f));
    const payload = f.calls.find(([u]) => u.endsWith("/save"))[1].json.task;
    assert.deepEqual(
      payload.commands,
      latest.commands,
      "pause must not overwrite newer commands",
    );
    assert.equal(payload.intervalSeconds, latest.intervalSeconds);
  } finally {
    f.close();
  }
});

test("saving a new task preserves its selection while the old list is still present", async () => {
  const f = storeFixture([task("one", false)]);
  try {
    await flushPromises();
    await startTemplate(f, 1);
    await submit();
    const selectedRow = f.wrapper
      .findAll(".task-row")
      .find((row) => row.attributes("aria-pressed") === "true");
    assert.match(selectedRow.text(), /自动清理地面物品/);
    assert.match(inspector(f).textContent, /暂停任务/);
    await clickText("暂停任务", inspector(f));
    assert.equal(
      f.calls.filter(([u]) => u.endsWith("/save")).at(-1)[1].json.task.id,
      "created",
    );
  } finally {
    f.close();
  }
});

test("cancel a creation opened before initial list response must show selected task details", async () => {
  let resolveList;
  const f = fixture((url) =>
    url.endsWith("/list")
      ? new Promise((resolve) => {
          resolveList = resolve;
        })
      : { task: task() },
  );
  try {
    await flushPromises();
    await startTemplate(f, 2);
    resolveList({ tasks: [task()] });
    await flushPromises();
    await clickText("取消", inspector(f));
    assert.ok(
      [...inspector(f).querySelectorAll("button")].some(
        (b) => b.textContent.trim() === "编辑任务",
      ),
      "cancel must restore actionable task details",
    );
  } finally {
    f.close();
  }
});

test("switching from inverted condition to always must clear the hidden negation", async () => {
  const initial = {
    ...task(),
    condition: {
      type: "online_count",
      not: true,
      params: { min: 0, max: 0, bossNames: [], playerNames: [] },
    },
  };
  const f = storeFixture([initial]);
  try {
    await flushPromises();
    await clickText("编辑任务", inspector(f));
    await input("#task-condition", "always");
    await submit();
    const payload = f.calls.find(([u]) => u.endsWith("/save"))[1].json.task;
    assert.equal(
      payload.condition.not,
      false,
      "unconditional task must not retain invisible negation",
    );
  } finally {
    f.close();
  }
});

test("failed refresh after successful pause must not permit posting the same pause again", async () => {
  let listRequests = 0;
  const f = storeFixture([task()], (url) => {
    if (url.endsWith("/list") && ++listRequests > 1)
      return Promise.reject(new Error("列表刷新失败"));
  });
  try {
    await flushPromises();
    await clickText("暂停任务", inspector(f));
    assert.match(f.wrapper.text(), /列表刷新失败/);
    assert.match(f.wrapper.get(".task-row").text(), /已停用/);
    assert.doesNotMatch(inspector(f).textContent, /暂停任务/);
    await clickText("启用任务", inspector(f));
    const writes = f.calls.filter(([u]) => u.endsWith("/save"));
    assert.deepEqual(
      writes.map(([, o]) => o.json.task.enabled),
      [false, true],
    );
    assert.match(f.wrapper.get(".task-row").text(), /已启用/);
  } finally {
    f.close();
  }
});

test("pause never saves when fresh task lookup fails or returns no task", async () => {
  for (const response of [
    () => Promise.reject(new Error("读取失败")),
    () => ({}),
  ]) {
    let fail = false;
    const f = storeFixture([task()], (url) =>
      fail && url.includes("/get?") ? response() : undefined,
    );
    try {
      await flushPromises();
      fail = true;
      await clickText("暂停任务", inspector(f));
      assert.equal(f.calls.filter(([u]) => u.endsWith("/save")).length, 0);
      assert.match(f.wrapper.text(), /读取失败|任务详情不可用/);
      assert.match(inspector(f).textContent, /暂停任务/);
    } finally {
      f.close();
    }
  }
});

test("changing server while pause fetches latest task cannot save on the new server", async () => {
  let delay = false,
    resolveLatest;
  const f = storeFixture([task()], (url) =>
    delay && url.includes("/get?")
      ? new Promise((resolve) => {
          resolveLatest = resolve;
        })
      : undefined,
  );
  try {
    await flushPromises();
    delay = true;
    await clickText("暂停任务", inspector(f));
    delay = false;
    f.host.state.serverId = "beta";
    await flushPromises();
    resolveLatest({ task: task() });
    await flushPromises();
    assert.equal(f.calls.filter(([u]) => u.endsWith("/save")).length, 0);
    assert.doesNotMatch(f.wrapper.text(), /任务已暂停/);
    await clickText("暂停任务", inspector(f));
    assert.equal(f.calls.filter(([u]) => u.endsWith("/save")).length, 1);
  } finally {
    f.close();
  }
});

test("pause keeps clicked target state when fresh task is already paused; downlink failure stays visible", async () => {
  let latest = task();
  const f = storeFixture([task()], (url, options) => {
    if (url.includes("/get?")) return { task: structuredClone(latest) };
    if (url.endsWith("/save")) {
      latest = structuredClone(options.json.task);
      return { task: latest, pushError: "连接未就绪" };
    }
    if (url.endsWith("/list") && !latest.enabled)
      return Promise.reject(new Error("列表刷新失败"));
  });
  try {
    await flushPromises();
    latest = {
      ...latest,
      enabled: false,
      commands: ["/bc 最新定义"],
      intervalSeconds: 3600,
    };
    await clickText("暂停任务", inspector(f));
    assert.equal(
      f.calls.find(([u]) => u.endsWith("/save"))[1].json.task.enabled,
      false,
    );
    assert.match(f.wrapper.text(), /任务已暂停，下发未完成：连接未就绪/);
    assert.match(inspector(f).textContent, /最新定义/);
    assert.match(f.wrapper.get(".task-row").text(), /已执行 4 次/);
    await clickText("启用任务", inspector(f));
    const resumed = f.calls.filter(([u]) => u.endsWith("/save")).at(-1)[1]
      .json.task;
    assert.equal(resumed.enabled, true);
    assert.deepEqual(resumed.commands, ["/bc 最新定义"]);
    assert.equal(resumed.intervalSeconds, 3600);
  } finally {
    f.close();
  }
});

test("condition inversion stays editable for conditional tasks and resets when choosing always", async () => {
  const initial = {
    ...task(),
    condition: { ...task().condition, type: "online_count", not: true },
  };
  const f = storeFixture([initial]);
  try {
    await flushPromises();
    await clickText("编辑任务", inspector(f));
    await input("#task-condition", "boss_defeated");
    assert.equal(f.wrapper.get("#task-condition-not").element.checked, true);
    await input("#task-condition", "always");
    assert.equal(f.wrapper.find("#task-condition-not").exists(), false);
    await input("#task-condition", "online_count");
    assert.equal(f.wrapper.get("#task-condition-not").element.checked, false);
    await f.wrapper.get("#task-condition-not").setValue(true);
    await submit();
    assert.equal(
      f.calls.find(([u]) => u.endsWith("/save"))[1].json.task.condition.not,
      true,
    );
  } finally {
    f.close();
  }
});

test("editing a historical always+not task clears hidden inversion without making the draft dirty", async () => {
  const f = storeFixture([
    { ...task(), condition: { ...task().condition, not: true } },
  ]);
  try {
    await flushPromises();
    await clickText("编辑任务", inspector(f));
    assert.doesNotMatch(inspector(f).textContent, /非\(无条件\)/);
    assert.equal([...f.host.leaveGuards][0](), true);
    await submit();
    assert.equal(
      f.calls.find(([u]) => u.endsWith("/save"))[1].json.task.condition.not,
      false,
    );
  } finally {
    f.close();
  }
});

test("cancelling creation restores detail retry after a delayed initial list and failed detail lookup", async () => {
  let resolveList,
    fail = true;
  const f = fixture((url) => {
    if (url.endsWith("/list"))
      return new Promise((resolve) => {
        resolveList = resolve;
      });
    if (fail) return Promise.reject(new Error("详情连接失败"));
    return { task: task() };
  });
  try {
    await flushPromises();
    await startTemplate(f, 2);
    resolveList({ tasks: [task()] });
    await flushPromises();
    await clickText("取消", inspector(f));
    assert.match(inspector(f).textContent, /详情连接失败/);
    fail = false;
    await clickText("重试", inspector(f));
    await clickText("编辑任务", inspector(f));
    assert.ok(f.wrapper.find("form").exists());
  } finally {
    f.close();
  }
});
