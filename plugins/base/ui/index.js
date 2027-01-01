import Console from "./Console.vue";
import OperationAudit from "./OperationAudit.vue";
import { NAV_ORDER } from "@tsweb/client";
import Players from "./original/views/console/PlayersView.vue";
import UserDetail from "./original/views/console/UserDetailView.vue";
import Groups from "./Groups.vue";
import Bans from "./Bans.vue";
import DuplicateIps from "./DuplicateIps.vue";
import registerInitSteps from './init-steps.js';
export default (ctx) => {
  registerInitSteps(ctx);
  // The standalone page is omitted for accounts without terminal access.
  ctx.overviewPanel({
    feature: "web:overview",
    id: "terminal",
    title: "服务器消息",
    component: Console,
  });
  ctx.page({
    feature: "base:audit",
    id: "audit",
    sidebar: { order: 500 },
    icon: "file",
    title: "操作审计",
    section: "backend",
    path: "/b/audit",
    component: OperationAudit,
  });
  ctx.page({
    feature: "base:terminal",
    id: "terminal",
    sidebar: { order: NAV_ORDER.CONSOLE },
    icon: "terminal",
    title: "控制台",
    section: "server",
    path: "/s/terminal",
    component: Console,
  });
  ctx.page({
    feature: "base:players",
    id: "players",
    sidebar: { order: NAV_ORDER.PLAYERS },
    icon: "users",
    ownHeader: true,
    title: "玩家管理",
    section: "server",
    path: "/s/players",
    component: Players,
  });
  ctx.page({
    feature: "base:player-detail",
    id: "player-detail",
    ownHeader: true,
    navId: "players",
    hidden: true,
    title: "玩家详情",
    section: "server",
    path: "/s/players/:username",
    component: UserDetail,
  });
  ctx.page({
    feature: "base:groups",
    id: "groups",
    ownHeader: true,
    sidebar: { order: NAV_ORDER.GROUPS },
    icon: "layers",
    title: "用户组",
    section: "server",
    path: "/s/groups",
    component: Groups,
  });
  ctx.page({
    feature: "base:bans",
    id: "bans",
    sidebar: { order: NAV_ORDER.GROUPS + 25 },
    icon: "shield",
    ownHeader: true,
    title: "封禁管理",
    section: "server",
    path: "/s/bans",
    component: Bans,
  });
  ctx.overviewPanel({
    feature: "base:bans",
    id: "bans",
    title: "封禁记录",
    component: Bans,
  });
  ctx.page({
    feature: "base:duplicateips",
    id: "duplicateips",
    sidebar: { order: NAV_ORDER.GROUPS + 50 },
    icon: "users",
    hidden: true,
    title: "关联账号",
    section: "server",
    path: "/s/duplicateips",
    component: DuplicateIps,
  });
};
