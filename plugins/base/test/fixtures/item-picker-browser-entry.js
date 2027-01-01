import { createApp, reactive } from "vue";
import { createRouter, createMemoryHistory, RouterView } from "vue-router";
import PlayerDetail from "../../ui/original/views/console/UserDetailView.vue";
import "../../../../client/theme.css";

const calls = [],
  errors = [];
const host = {
  state: reactive({ serverId: "alpha", disposing: [] }),
  registry: { pages: [] },
  leaveGuards: new Set(),
  canFeature: () => false,
  canAction: () => true,
  api: async (url, options = {}) => {
    calls.push([url, options]);
    if (url.startsWith("/api/base/players/list"))
      return { users: [{ Username: "Alice", IsOnline: true }] };
    if (url === "/api/base/players/by-name/detail?player=Alice")
      return {
        document: {
          account: { id: 1, username: "Alice", group: "default", knownIPs: [] },
          exists: true,
          stats: { maxHealth: 100, maxMana: 20 },
          inventory: [],
        },
      };
    if (url === "/api/base/players/command") return { results: options.json.give.items.map(row => ({ ...row, status: "success", message: "已给予" })) };
    if (url === "/api/base/bans/list") return { bans: [] };
    if (url.startsWith("/api/online-stats/")) return { days: [], hours: [] };
    throw new Error(`Unexpected request: ${url}`);
  },
};
const router = createRouter({
  history: createMemoryHistory(),
  routes: [{ path: "/s/players/:username", component: PlayerDetail }],
});
await router.push("/s/players/Alice");
const app = createApp(RouterView);
app.use(router);
app.provide(Symbol.for("tsweb.vue.host"), host);
app.config.errorHandler = (error) => errors.push(error.message);
app.mount("#app");
window.qa = { calls, errors, unmount: () => app.unmount() };
