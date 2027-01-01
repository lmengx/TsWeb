import Market from "./Market.vue";
import { SYSTEM_NAV_ORDER } from "@tsweb/client";
export default (ctx) =>
  ctx.page({
    feature: "market:market",
    id: "market",
    // 旧宿主 SDK 的市场顺序为 200；仅更新市场也必须能置顶。
    sidebar: { order: Math.min(SYSTEM_NAV_ORDER.MARKET, -1000) },
    icon: "box",
    title: "插件市场",
    section: "backend",
    path: "/b/market",
    component: Market,
  });
