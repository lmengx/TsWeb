import Bindings from "./Bindings.vue";
import { SYSTEM_NAV_ORDER } from "@tsweb/client";
import PlayerBinding from "./PlayerBinding.vue";
import QqColumn from "./QqColumn.vue";
export default (ctx) => {
  if (!ctx.canFeature?.('qq-serve:settings')) ctx.sidebar({
    id: "qq-bind",
    type: "link",
    page: "qq-bind",
    title: "QQ 绑定",
    section: "backend",
    icon: "message",
    order: SYSTEM_NAV_ORDER.QQ_BIND,
  });
  ctx.page({
    feature: "qq-bind:qq-bind",
    id: "qq-bind",
    icon: "message",
    title: "QQ 绑定",
    section: "backend",
    path: "/b/qq-bind",
    component: Bindings,
    sidebar: false,
  });
  ctx.playerSection({
    feature: "qq-bind:binding",
    id: "binding",
    title: "QQ 绑定",
    order: 10,
    component: PlayerBinding,
  });
  ctx.playerColumn({ feature: "qq-bind:qq",
    id: "qq", title: "QQ", order: 10, component: QqColumn });
};
