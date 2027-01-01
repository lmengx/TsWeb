import "../../../../../client/theme.css";
import "../../controls.css";
import { createApp } from "vue";
import Preview from "./Preview.vue";
import { loadProjectileCatalog } from "../../api/projectileDataApi.js";
import { createCatalog } from "../../components/plans/rules.js";
import { projectileProfile } from "./defaults.js";
async function start() {
  const data = __LOCAL_CATALOG__ || await loadProjectileCatalog();
  if (!data.list.length) throw new Error("无法读取 TSWeb 弹幕库");
  const source = createCatalog(data, window.sprites, { ...projectileProfile, version: data.version });
  document.body.classList.add("tsweb-ui");
  document.documentElement.dataset.theme =
    new URLSearchParams(location.search).get("theme") === "light"
      ? "light"
      : "dark";
  document
    .getElementById("app")
    .insertAdjacentHTML("beforebegin", '<div id="tsweb-overlays"></div>');
  createApp(Preview, { source }).mount("#app");
}
start().catch((error) => { document.getElementById("app").textContent = error.message; });
