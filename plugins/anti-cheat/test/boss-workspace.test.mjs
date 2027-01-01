import test from "node:test";
import assert from "node:assert/strict";
import { fixture, views, flushPromises } from "./vue-fixture.mjs";

const makeConfig = (kind) => ({
  启用: true,
  自动扫描: false,
  扫描间隔: 60,
  伤害上限: 12345,
  限制列表: [
    {
      进度: "始终生效",
      [kind === "item" ? "限制物品" : "限制弹幕"]: [
        { id: 1, ...(kind === "item" ? { stack: 5 } : {}), method: "log" },
      ],
    },
    {
      进度: "史莱姆王",
      [kind === "item" ? "限制物品" : "限制弹幕"]: [
        { id: 2, ...(kind === "item" ? { stack: 7 } : {}), method: "kick" },
      ],
    },
  ],
});
const boss = (wrapper, name) => wrapper.get(`[data-progress="${name}"]`);

for (const kind of ["item", "proj"]) {
  const component = kind === "item" ? views.ItemRestrict : views.ProjRestrict;
  const listKey = kind === "item" ? "限制物品" : "限制弹幕";
  const modalName =
    kind === "item" ? "ItemSearchDialog" : "ProjectileSearchDialog";

  test(`${kind}: locate every matching rule across progresses without editing the draft`, async (t) => {
    const live = makeConfig(kind);
    const list = live.限制列表[1][listKey];
    list.push({ ...list[0], id: 1 }, { ...list[0], id: 1 }, { ...list[0], id: 10 });
    const { wrapper } = fixture(t, component, async () => structuredClone(live));
    await flushPromises();
    document.body.append(wrapper.element);
    t.after(() => wrapper.element.remove());
    const search = wrapper.get(".rule-locator input");
    const results = () => wrapper.findAll('.rule-locator [role="option"]');
    const focusedId = () => document.activeElement.querySelector(".rule-id").value;
    const terms = kind === "item"
      ? ["COPPER SHORT", "coppershortsword", " 短剑 "]
      : ["WOODEN ARROW", "woodenarrowfriendly", "铜短剑", "木箭"];
    for (const term of terms) {
      await search.setValue(term);
      assert.equal(results().length, 3);
    }
    await search.trigger("keydown", { key: "Enter", isComposing: true });
    assert.equal(results().length, 3, "IME confirmation does not jump to a rule");
    assert.match(results()[2].text(), /史莱姆王 · 第 3 条/);
    await results()[2].trigger("click");
    await flushPromises();
    assert.equal(boss(wrapper, "史莱姆王").attributes("aria-current"), "true");
    assert.equal(document.activeElement, wrapper.findAll(".rule-card")[2].element);
    assert.equal(results().length, 0);
    assert.equal(wrapper.find(".save-state.dirty").exists(), false);
    assert.equal(wrapper.findComponent({ name: modalName }).props("show"), false);

    await search.trigger("focus");
    await search.setValue("#1");
    assert.equal(results().length, 3, "ID search must not include 10");
    await search.trigger("keydown", { key: "ArrowDown" });
    await search.trigger("keydown", { key: "Enter" });
    await flushPromises();
    assert.equal(document.activeElement, wrapper.findAll(".rule-card")[1].element);
    await wrapper.get(".rule-id").setValue("9999");
    await search.setValue("9999");
    assert.equal(results().length, 1, "an unsaved ID absent from the catalog is searchable");
    await search.trigger("keydown", { key: "Enter" });
    await flushPromises();
    assert.equal(focusedId(), "9999");
    await wrapper.get(".remove-rule").trigger("click");
    await search.trigger("focus");
    assert.match(wrapper.get(".locator-popup").text(), /没有匹配/);
    await search.trigger("keydown", { key: "Escape" });
    assert.equal(search.element.value, "");
    assert.equal(wrapper.find(".locator-popup").exists(), false);
    assert.equal(wrapper.find(".save-state.dirty").exists(), true);
  });

  test(`${kind}: ban duration defaults to permanent, all buttons save and reload, custom units persist`, async (t) => {
    let live = makeConfig(kind);
    live.限制列表[0][listKey][0].method = "ban";
    let saved;
    const request = async (_, options) => {
      if (options.method === "POST") { saved = structuredClone(options.json); live = structuredClone(saved); return {}; }
      return structuredClone(live);
    };
    const f = fixture(t, component, request);
    await flushPromises();
    assert.equal(f.wrapper.get('[data-duration="permanent"]').attributes("aria-pressed"), "true");
    for (const [button, minutes] of [["hour", 60], ["day", 1440], ["permanent", 0]]) {
      await f.wrapper.get(`[data-duration="${button}"]`).trigger("click");
      await f.wrapper.get(".save-btn").trigger("click"); await flushPromises();
      assert.equal(saved.限制列表[0][listKey][0].banDurationMinutes, minutes);
    }
    await f.wrapper.get('[data-duration="custom"]').trigger("click");
    await f.wrapper.get('[aria-label="自定义封禁时长"]').setValue(3);
    await f.wrapper.get('[aria-label="封禁时长单位"]').setValue("1440");
    await f.wrapper.get(".save-btn").trigger("click"); await flushPromises();
    assert.equal(saved.限制列表[0][listKey][0].banDurationMinutes, 4320);
    await boss(f.wrapper, "史莱姆王").trigger("click");
    await boss(f.wrapper, "始终生效").trigger("click");
    assert.equal(f.wrapper.get('[aria-label="自定义封禁时长"]').element.value, "3");
    assert.equal(f.wrapper.get('[aria-label="封禁时长单位"]').element.value, "1440");
    await f.wrapper.get('[data-action="log"]').trigger("click");
    assert.equal(f.wrapper.find(".ban-duration-picker").exists(), false);
    await f.wrapper.get('[data-action="ban"]').trigger("click");
    assert.equal(f.wrapper.get('[aria-label="自定义封禁时长"]').element.value, "3");
  });

  test(`${kind}: invalid custom duration in a hidden Boss blocks saving and selects the offending rule`, async (t) => {
    let writes = 0;
    const f = fixture(t, component, async (_, options) => {
      if (options.method === "POST") writes++;
      return makeConfig(kind);
    });
    await flushPromises();
    await f.wrapper.get('[data-action="ban"]').trigger("click");
    await f.wrapper.get('[data-duration="custom"]').trigger("click");
    for (const value of ["", "0", "-1", "1.5", "5256001"]) {
      await f.wrapper.get('[aria-label="封禁时长单位"]').setValue("1");
      await f.wrapper.get('[aria-label="自定义封禁时长"]').setValue(value);
      await boss(f.wrapper, "史莱姆王").trigger("click");
      await f.wrapper.get(".save-btn").trigger("click"); await flushPromises();
      assert.equal(writes, 0);
      assert.equal(boss(f.wrapper, "始终生效").attributes("aria-current"), "true");
      assert.match(f.wrapper.get(".error-message").text(), /封禁时长无效/);
    }
  });

  test(`${kind}: batch duration defaults to permanent and survives selection into the rule and API`, async (t) => {
    let saved;
    const f = fixture(t, component, async (_, options) => {
      if (options.method === "POST") { saved = options.json; return {}; }
      return makeConfig(kind);
    });
    await flushPromises();
    await boss(f.wrapper, "克苏鲁之眼").trigger("click");
    await f.wrapper.get(".workspace-heading .add-rule").trigger("click");
    const picker = f.wrapper.findComponent({ name: modalName });
    const { DOMWrapper } = await import("@vue/test-utils");
    const dialog = new DOMWrapper(document.body);
    await dialog.get(".plan-ban").trigger("click");
    assert.equal(dialog.get('[data-duration="permanent"]').attributes("aria-pressed"), "true");
    await dialog.get('[data-duration="custom"]').trigger("click");
    await dialog.get('[aria-label="自定义封禁时长"]').setValue(0);
    assert.equal(dialog.get(".multi-confirm").element.disabled, true);
    await dialog.get('[aria-label="自定义封禁时长"]').setValue(2);
    await dialog.get('[aria-label="封禁时长单位"]').setValue("60");
    const cards = dialog.findAll(".item-card");
    assert.ok(cards.length > 0);
    await cards[0].trigger("click");
    await dialog.get(".multi-confirm").trigger("click");
    picker.vm.$emit("close"); await flushPromises();
    assert.equal(f.wrapper.get('[data-duration="custom"]').attributes("aria-pressed"), "true");
    await f.wrapper.get(".save-btn").trigger("click"); await flushPromises();
    assert.equal(saved.限制列表.find(r => r.进度 === "克苏鲁之眼")[listKey][0].banDurationMinutes, 120);
  });

  test(`${kind}: detection settings stay visible without expansion and persist their values`, async (t) => {
    let saved;
    const f = fixture(t, component, async (_, options) => {
      if (options.method === "POST") {
        saved = options.json;
        return {};
      }
      return makeConfig(kind);
    });
    await flushPromises();
    assert.equal(f.wrapper.find("details.rule-settings").exists(), false);
    assert.equal(f.wrapper.get(".settings-title").text(), "检测设置");
    await f.wrapper.get(`#${kind}-detection-enabled`).setValue(false);
    if (kind === "item") {
      assert.ok(f.wrapper.find(".scan-toolbar").exists());
      await f.wrapper.get("#review-held-items").setValue(true);
      await f.wrapper.get("#item-auto-scan").setValue(true);
      await f.wrapper.get("#item-confiscate-items").setValue(true);
      await f.wrapper.get("#item-scan-interval").setValue("120");
    }
    await f.wrapper.get(".save-btn").trigger("click");
    await flushPromises();
    assert.equal(saved.启用, false);
    if (kind === "item") {
      assert.equal(saved.实时审查手持物品, true);
      assert.equal(saved.自动扫描, true);
      assert.equal(saved.没收违禁物品, true);
      assert.equal(saved.扫描间隔, 120);
    }
  });

  test(`${kind}: selected Boss owns its rules, visible counts and removal dirty state`, async (t) => {
    const posts = [];
    let reads = 0;
    const f = fixture(t, component, async (_, options) => {
      if (options.method === "POST") {
        posts.push(options.json);
        return {};
      }
      reads++;
      return { ...makeConfig(kind), 伤害上限: reads > 1 ? 54321 : 12345 };
    });
    await flushPromises();
    assert.equal(f.wrapper.findAll(".boss-card").length, 23);
    for (const name of ["任意邪恶Boss", "任意三王", "全部三王"]) {
      assert.match(boss(f.wrapper, name).get("img").attributes("src"), /Item_\d+\.png$/);
    }
    assert.equal(f.wrapper.findAll(".rule-card").length, 1);
    assert.equal(f.wrapper.get(".rule-id").element.value, "1");
    await boss(f.wrapper, "史莱姆王").trigger("click");
    assert.equal(f.wrapper.get(".rule-id").element.value, "2");
    await f.wrapper.get(".remove-rule").trigger("click");
    assert.match(boss(f.wrapper, "史莱姆王").text(), /未保存/);
    assert.equal(boss(f.wrapper, "史莱姆王").get(".boss-count").text(), "0");
    assert.ok(f.wrapper.find(".current-modified").exists());
    assert.match(f.wrapper.get(".save-state").text(), /有修改未保存/);
    await f.wrapper.get(".save-btn").trigger("click");
    await flushPromises();
    assert.equal(posts.length, 1);
    assert.equal(posts[0].限制列表.length, 1);
    assert.equal(posts[0].限制列表[0].进度, "始终生效");
    if (kind === "proj") assert.equal(posts[0].伤害上限, 54321);
    assert.equal(f.wrapper.findAll(".boss-modified").length, 0);
    assert.equal(
      f.wrapper.findComponent({ name: "SuccessModal" }).props("show"),
      true,
    );
  });

  test(`${kind}: undoing an edit clears the indicators and single replacement keeps the old picker`, async (t) => {
    const f = fixture(t, component, async () => makeConfig(kind));
    await flushPromises();
    await f.wrapper.get(".rule-id").setValue("9");
    assert.ok(f.wrapper.find(".boss-modified").exists());
    await f.wrapper.get(".rule-id").setValue("1");
    assert.equal(f.wrapper.find(".boss-modified").exists(), false);
    assert.equal(f.wrapper.find(".save-state.dirty").exists(), false);
    await f.wrapper.get(".rule-identity").trigger("click");
    const picker = f.wrapper.findComponent({ name: modalName });
    assert.equal(picker.props("show"), true);
    assert.equal(picker.props("multi"), false);
    picker.vm.$emit("select", { id: 2 });
    picker.vm.$emit("close");
    await flushPromises();
    assert.equal(f.wrapper.get(".rule-id").element.value, "2");
    assert.equal(boss(f.wrapper, "始终生效").get(".boss-count").text(), "1");
  });

  test(`${kind}: adding then removing a rule at an empty Boss restores clean state`, async (t) => {
    const f = fixture(t, component, async () => makeConfig(kind));
    await flushPromises();
    await boss(f.wrapper, "克苏鲁之眼").trigger("click");
    await f.wrapper.get(".workspace-heading .add-rule").trigger("click");
    const picker = f.wrapper.findComponent({ name: modalName });
    picker.vm.$emit("select", {
      multi: true,
      items: [{ id: 2 }],
      method: "log",
      stack: 1,
    });
    picker.vm.$emit("close");
    await flushPromises();
    await f.wrapper.get(".remove-rule").trigger("click");
    assert.equal(f.wrapper.find(".boss-modified").exists(), false);
    assert.equal(f.wrapper.find(".save-state.dirty").exists(), false);
  });

  test(`${kind}: keeps old picker, adds to selected Boss and saves hidden Boss drafts too`, async (t) => {
    let saved;
    const f = fixture(t, component, async (_, options) => {
      if (options.method === "POST") {
        saved = options.json;
        return {};
      }
      return makeConfig(kind);
    });
    await flushPromises();
    await f.wrapper.get(".rule-id").setValue("9");
    await boss(f.wrapper, "克苏鲁之眼").trigger("click");
    await f.wrapper.get(".workspace-heading .add-rule").trigger("click");
    const picker = f.wrapper.findComponent({ name: modalName });
    assert.equal(picker.props("show"), true);
    assert.equal(picker.props("multi"), true);
    assert.equal(picker.props("plan"), true);
    picker.vm.$emit("select", {
      multi: true,
      items: [{ id: 2 }],
      stack: 8,
      method: "ban",
    });
    picker.vm.$emit("close");
    await flushPromises();
    assert.equal(f.wrapper.get(".rule-id").element.value, "2");
    assert.equal(boss(f.wrapper, "克苏鲁之眼").get(".boss-count").text(), "1");
    await f.wrapper.get(".save-btn").trigger("click");
    await flushPromises();
    assert.equal(
      saved.限制列表.find((row) => row.进度 === "始终生效")[listKey][0].id,
      9,
    );
    assert.equal(
      saved.限制列表.find((row) => row.进度 === "克苏鲁之眼")[listKey][0]
        .method,
      "ban",
    );
    if (kind === "item")
      assert.equal(
        saved.限制列表.find((row) => row.进度 === "克苏鲁之眼")[listKey][0]
          .stack,
        8,
      );
  });

  test(`${kind}: command templates and caret insertion preserve custom drafts across action switches`, async (t) => {
    const f = fixture(t, component, async () => makeConfig(kind));
    await flushPromises();
    await f.wrapper.get('[data-action="command"]').trigger("click");
    assert.equal(f.wrapper.get(".command-input").element.value, "");
    const template = f.wrapper.get(".command-template option:nth-child(2)")
      .element.value;
    await f.wrapper.get(".command-template").setValue(template);
    assert.equal(f.wrapper.get(".command-input").element.value, template);
    const input = f.wrapper.get(".command-input");
    await input.setValue('/bc "hello"');
    input.element.setSelectionRange(5, 10);
    await input.trigger("select");
    await f.wrapper.findAll(".parameter-chip")[0].trigger("click");
    await flushPromises();
    const command = '/bc "{playername}"';
    assert.equal(input.element.value, command);
    await f.wrapper.get('[data-action="kick"]').trigger("click");
    await f.wrapper.get('[data-action="command"]').trigger("click");
    assert.equal(f.wrapper.get(".command-input").element.value, command);
    await boss(f.wrapper, "史莱姆王").trigger("click");
    await boss(f.wrapper, "始终生效").trigger("click");
    assert.equal(f.wrapper.get(".command-input").element.value, command);
    assert.equal(
      f.wrapper.findAll(".parameter-chip").length,
      kind === "item" ? 4 : 2,
    );
  });

  test(`${kind}: saving uses a snapshot, retains in-flight edits, and preserves a failed draft`, async (t) => {
    let release;
    let fail = false;
    const posts = [];
    const f = fixture(t, component, async (_, options) => {
      if (options.method !== "POST") return makeConfig(kind);
      posts.push(options.json);
      await new Promise((resolve) => {
        release = resolve;
      });
      if (fail) throw new Error("写入失败");
      return {};
    });
    await flushPromises();
    await f.wrapper.get(".rule-id").setValue("8");
    await f.wrapper.get(".save-btn").trigger("click");
    await flushPromises();
    await f.wrapper.get(".rule-id").setValue("9");
    release();
    await flushPromises();
    assert.equal(posts[0].限制列表[0][listKey][0].id, 8);
    assert.equal(f.wrapper.get(".rule-id").element.value, "9");
    assert.match(f.wrapper.get(".save-state").text(), /有修改未保存/);
    fail = true;
    await f.wrapper.get(".save-btn").trigger("click");
    await flushPromises();
    release();
    await flushPromises();
    assert.match(f.wrapper.get(".error-message").text(), /写入失败/);
    assert.match(f.wrapper.get(".save-state").text(), /有修改未保存/);
  });

  test(`${kind}: saving finds an empty command in a hidden Boss and blocks the invalid write`, async (t) => {
    let writes = 0;
    const f = fixture(t, component, async (_, options) => {
      if (options.method === "POST") writes++;
      return makeConfig(kind);
    });
    await flushPromises();
    await f.wrapper.get('[data-action="command"]').trigger("click");
    await boss(f.wrapper, "史莱姆王").trigger("click");
    await f.wrapper.get(".save-btn").trigger("click");
    await flushPromises();
    assert.equal(writes, 0);
    assert.equal(
      boss(f.wrapper, "始终生效").attributes("aria-current"),
      "true",
    );
    assert.match(f.wrapper.get(".error-message").text(), /未填写的命令/);
  });
}
