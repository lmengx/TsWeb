import { SYSTEM_NAV_ORDER } from "@tsweb/client";
import Workbench from "./Workbench.vue";

export default (ctx) => {
  const feature = ["automation:reset", "automation:backup", "automation:r2", "automation:manage"]
    .find(key => ctx.canFeature?.(key)) || "automation:manage";
  ctx.page({
    id: "automation",
    feature,
    title: "开档与备份",
    path: "/b/automation",
    section: "backend",
    icon: "clock",
    sidebar: { order: SYSTEM_NAV_ORDER.QQ_BIND + 20 },
    component: Workbench,
  });
};
