import LegacyImport from "./LegacyImport.vue";
import { SYSTEM_NAV_ORDER } from "@tsweb/client";
export default (ctx) =>
  ctx.page({
    feature: "legacy-import:legacy-import",
    id: "legacy-import",
    sidebar: { order: SYSTEM_NAV_ORDER.IMPORT },
    icon: "file",
    title: "数据导入",
    section: "backend",
    path: "/b/legacy-import",
    component: LegacyImport,
  });
