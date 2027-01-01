import penaltyPages from "./components/penalties/pages.js";
import Item from "./views/console/ItemPlansView.vue";
import { NAV_ORDER } from "@tsweb/client";
import Projectile from "./views/console/ProjectilePlansView.vue";
import Bugfix from "./views/console/BugfixSettingsView.vue";
import Logs from "./views/console/AntiCheatLogView.vue";
import registerInitSteps from './init-steps.js';
import { configure } from "./utils/api.js";
import "./restriction-layout.css";
import "./controls.css";
export default (ctx, preview=false) => {
  const {wrap,editor} = penaltyPages(ctx,preview===true);
  registerInitSteps(ctx);
  configure(ctx.api, () => ctx.state?.serverId || "");
  const group = ctx.navigation.group({
    id: "tools",
    title: "反作弊",
    icon: "shield",
    defaultVisible: true,
    order: NAV_ORDER.AFTER_BASE,
  });
  ctx.page({
    feature: "anti-cheat:items",
    id: "items",
    title: "物品限制",
    sidebar: false,
    section: "server",
    path: "/s/item-restrict",
    component: wrap({id:"items",component:Item}),
  });
  ctx.page({
    feature: "anti-cheat:projectiles",
    id: "projectiles",
    title: "弹幕限制",
    sidebar: false,
    section: "server",
    path: "/s/proj-restrict",
    component: wrap({id:"projectiles",component:Projectile}),
  });
  ctx.page({
    feature: "anti-cheat:bugfix",
    id: "bugfix",
    title: "杂项",
    sidebar: false,
    section: "server",
    path: "/s/bugfix",
    component: Bugfix,
  });
  ctx.page({
    feature: "anti-cheat:logs",
    id: "logs",
    title: "反作弊日志",
    sidebar: false,
    section: "server",
    path: "/s/anticheat-log",
    component: wrap({id:"logs",component:Logs}),
  });
  ctx.page({ feature:"anti-cheat:penalties", id:"penalties",title:"分级处罚", sidebar:false, section:"server", path:"/s/penalties",component:editor });
  for (const [id, icon, order] of [
    ["items", "box", 10],
    ["projectiles", "shield", 20],
    ["penalties","layers",25],
    ["bugfix", "shield", 30],
    ["logs", "file", 40],
  ]) {
    ctx.navigation.link({ id, page: id, parent: group, icon, order });
  }
  ctx.onDispose(() => configure(null));
};
