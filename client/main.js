import { createApp } from "vue";
import { HostKey } from "@tsweb/client";
import App from "./App.vue";
import { createHost } from "./host.js";
import { createRouter, createWebHashHistory } from "vue-router";
import Overview from "./views/Overview.vue";
import Servers from "./views/Servers.vue";
import Plugins from "./views/Plugins.vue";
import Accounts from "./views/Accounts.vue";
import Sidebar from "./views/Sidebar.vue";
import { builtinPages } from "./core/builtin-pages.js";
import "./theme.css";
const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: "/", redirect: "/s/overview" },
    ...builtinPages.map((page) => ({
      path: page.path,
      meta: { feature: page.feature },
      component: {
        overview: Overview,
        servers: Servers,
        plugins: Plugins,
        accounts: Accounts,
        sidebar: Sidebar,
      }[page.id],
    })),
    { path: "/:pathMatch(.*)*", component: Overview },
  ],
});
const host = createHost(router);
router.beforeEach((to) => {
  if (
    host.state.user &&
    to.meta.feature &&
    !host.canFeature(to.meta.feature) &&
    to.path !== "/b/accounts"
  )
    return "/b/accounts";
  if (to.meta.owner && host.state.disposing.includes(to.meta.owner))
    return "/b/accounts";
});
createApp(App).provide(HostKey, host).use(router).mount("#app");
