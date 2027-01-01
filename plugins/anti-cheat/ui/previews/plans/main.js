import "../../../../../client/theme.css";
import { createApp } from "vue";
import { previewReport } from "../seedDemo.js";
import App from "../../components/plans/Plans.vue";
import { createCatalog, readRule } from "../../components/plans/rules.js";
import { createDefaultPlans } from "../../utils/itemPlanDefaults.js";
import data from "../../../../data-items/client/ID.json";
import "../../controls.css";
const source = createCatalog(data, window.sprites);
const previousKey = "tsweb.anticheat.plans.preview.world.v2";
const v3Key = "tsweb.anticheat.plans.preview.world.v3";
const query = new URLSearchParams(location.search);
// 新模板预览单独保存，避免用户原有的本地草稿覆盖演示数据。
const layout = query.get("layout");
const previewDefaults = ["defaults", "equipment", "stages"].includes(layout);
const storageKey = previewDefaults
  ? `tsweb.anticheat.plans.preview.${layout}.v1`
  : "tsweb.anticheat.plans.preview.world.v4";
let initial;
try {
  const saved = localStorage.getItem(storageKey);
  initial = JSON.parse(
    previewDefaults
      ? saved
      : (saved ??
          localStorage.getItem(v3Key) ??
          localStorage.getItem(previousKey)),
  );
  if (Array.isArray(initial))
    initial = {
      plans: initial.map((p) => ({ ...p, rules: p.rules.map(readRule) })),
    };
} catch {
  initial = null;
}

if (!initial?.plans?.length) initial = { plans: createDefaultPlans() };
document.body.classList.add("tsweb-ui");
if (query.get("theme") === "dark")
  document.documentElement.dataset.theme = "dark";
document
  .getElementById("app")
  .insertAdjacentHTML("beforebegin", '<div id="tsweb-overlays"></div>');
createApp(App, {
  source,
  initial,
  local: true,
  previewReport,
  persist: async (data) =>
    localStorage.setItem(storageKey, JSON.stringify(data)),
}).mount("#app");
