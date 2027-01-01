import { createApp, h, reactive } from "vue";
import { HostKey } from "@tsweb/client";
import "../../../../../client/theme.css";
import "../../controls.css";
import Log from "../../views/console/AntiCheatLogView.vue";
import { configure } from "../../utils/api.js";
import "./preview.css";

const now = Date.now() - 2000;
const names = ["清风", "松子", "南瓜派", "星河"];
const examples = [
  [0, "slot", 3261, 0, 69, 17, "inventory", "verified"],
  [0, "craft_material", 1508, 23, 0, -1, "", "observed"],
  [
    1,
    "delivery",
    188,
    0,
    12,
    3,
    "ShopUI",
    "review",
    { price: 32500, paid: 32500, authorized: 10, delivered: 12 },
  ],
  [1, "slot", 73, 9, 6, 51, "inventory", "verified"],
  [
    2,
    "delivery",
    40,
    22,
    99,
    54,
    "Challenger/quiver",
    "committed",
    { authorized: 77, delivered: 77 },
  ],
  [3, "pickup", 2675, 2, 0, 192, "", "observed"],
  [3, "fishing", 2675, 0, 0, 5, "", "accepted"],
  [1, "chest", 9, 98, 47, 4, "", "accepted", { container: 7 }],
  [1, "slot", 9, 0, 51, 16, "inventory", "verified"],
  [
    2,
    "delivery",
    75,
    0,
    3,
    10,
    "/give",
    "committed",
    { authorized: 3, delivered: 3 },
  ],
  [3, "slot", 71, 0, 12850, 50, "inventory", "verified", { npc: 17 }],
  [3, "slot", 8, 20, 0, 1, "inventory", "accepted", { npc: 17 }],
  [0, "slot", 9, 1, 0, 49, "trash", "verified"],
  [0, "slot", 3261, 69, 0, 17, "inventory", "verified"],
  [1, "action", 74, 0, 0, -1, "item", "log"],
  [
    2,
    "delivery",
    3507,
    0,
    1,
    1,
    "/item",
    "committed",
    { authorized: 1, delivered: 1 },
  ],
];
const rows = Array.from({ length: 112 }, (_, i) => {
  const [n, kind, type, b, a, slot, source, result, extra] =
    examples[i % examples.length];
  const stack = (count) => ({
    type: count || kind === "fishing" || kind === "action" ? type : 0,
    count,
    prefix: 0,
  });
  return {
    id: 18329 - i,
    account: n + 41,
    player: names[n],
    session: "demo-" + n,
    ms: now - Math.floor(i / 16) * 3600000 - (i % 16) * 7319,
    seq: 112 - i,
    tick: 8071 - i,
    data: JSON.stringify({
      kind,
      before: stack(b),
      after: stack(a),
      source,
      result,
      slot,
      ...extra,
    }),
  };
});
const api = async (path) => {
  const url = new URL(path, location.href),
    q = url.searchParams;
  if (url.pathname.endsWith("/events")) {
    const focus = rows.find((r) => r.id === Number(q.get("focus")));
    if (q.get("focus") && !focus)
      throw new Error("找不到该事件，请尝试 E18327");
    const end = focus
        ? Math.min(now, focus.ms + 30000)
        : Number(q.get("end")) || now,
      start = focus
        ? focus.ms - 30000
        : Number(q.get("start")) || end - Number(q.get("minutes")) * 60000;
    const player = focus?.player || q.get("player");
    const list = rows.filter(
      (r) => r.ms >= start && r.ms <= end && (!player || r.player === player),
    );
    return {
      status: "200",
      active: true,
      lost: 0,
      world: 1,
      server: "demo",
      player,
      start,
      end,
      upper: list[0]?.id || 0,
      total: list.length,
      rows: list
        .filter((r) => !q.get("before") || r.id < Number(q.get("before")))
        .slice(0, Number(q.get("size"))),
    };
  }
  return {
    status: "200",
    rows: [],
    total: 0,
    facets: { players: [], categories: [] },
    byCategory: {},
    byMethod: {},
  };
};
const host = { api, state: reactive({ serverId: "demo" }) };
configure(api, () => host.state.serverId);
const dark = () => document.documentElement.dataset.theme === "dark";
function toggle() {
  document.documentElement.dataset.theme = dark() ? "light" : "dark";
}
createApp({
  render: () => [
    h("header", { class: "mockbar" }, [
      h("strong", "反作弊日志"),
      h("span", "开荒服 · 本地示例数据"),
      h("button", { onClick: toggle }, "切换明暗"),
    ]),
    h(Log, { initialAudit: true }),
  ],
})
  .provide(HostKey, host)
  .mount("#app");
