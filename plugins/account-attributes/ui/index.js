import { SYSTEM_NAV_ORDER } from "@tsweb/client";
import AccountAttributes from "./AccountAttributes.vue";

export default (ctx) => {
  ctx.page({
    id: "analysis",
    feature: "account-attributes:analysis",
    title: "账号属性",
    path: "/b/account-attributes",
    section: "backend",
    icon: "chart",
    sidebar: { order: SYSTEM_NAV_ORDER.QQ_BIND + 10 },
    component: AccountAttributes,
  });
};
