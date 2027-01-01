<script setup>
import { ref, computed, watchEffect, onMounted, onUnmounted, onErrorCaptured } from "vue";
import { useRoute, RouterLink, RouterView } from "vue-router";
import { useHost, UiCard } from "@tsweb/client";
import AuthGate from "./ui/AuthGate.vue";
import NavIcon from "./ui/NavIcon.vue";
import ServerSwitcher from "./ui/ServerSwitcher.vue";
import SidebarEntry from "./ui/SidebarEntry.vue";
import ServerInitModal from "../plugins/init/ui/ServerInitModal.vue";
import { builtinPages } from "./core/builtin-pages.js";
import {
  collectSidebar,
  sidebarTree,
  activeSidebarKey,
  selectedSidebarKey,
} from "./core/sidebar.js";
const host = useHost(),
  { state, registry } = host;
function requestLogout() {
  if ([...host.leaveGuards].every((allow) => allow({ type: "logout" })))
    host.logout();
}
const route = useRoute(),
  setup = ref(false),
  checking = ref(true),
  checkFailed = ref(false),
  recovering = ref(false),
  busy = ref(false),
  error = ref(""),
  pageError = ref("");
const pages = computed(() =>
  [...builtinPages, ...registry.pages].filter(
    (p) => !state.disposing.includes(p.owner),
  ),
);
const current = computed(() =>
  pages.value.find(
    (p) => route.path === p.path || (p.key && p.key === route.name),
  ),
);
const mobileNav = ref(false);
const canEditSidebar = computed(() => host.canFeature("web:sidebar"));
const selectedServer = computed(() =>
  state.servers.find((s) => s.id === state.serverId),
);
const currentSection = computed(() =>
  current.value?.section === "server" ? "服务器工作区" : "面板设置",
);
const isManager = computed(() => Boolean(state.user));
const firstVisit = ref(null);
const deferredServer = ref("");
watchEffect(() => {
  const server = selectedServer.value;
  if (!isManager.value || !server?.initializationStep || server.enabled === false) {
    firstVisit.value = null;
    deferredServer.value = "";
    return;
  }
  if (firstVisit.value?.id === server.id) return;
  firstVisit.value = null;
  if (server.id === deferredServer.value || state.pluginsReconciling ||
      state.access?.serverId !== server.id || !host.canAction("servers.put.servers.id")) return;
  const step = registry.initSteps?.find(item => item.key === server.initializationStep);
  if (step?.requires.every(action => host.canAction(action)))
    firstVisit.value = { id: server.id, name: server.name, step: step.key };
});
function deferSetup() {
  deferredServer.value = firstVisit.value.id;
  firstVisit.value = null;
}
async function finishSetup(result) {
  const { id } = firstVisit.value;
  deferSetup();
  try {
    const response = await host.api("/api/servers/" + encodeURIComponent(id), {
      method: "PUT", json: { initializationStep: null },
    });
    if (!response.success || response.server?.initializationStep)
      throw new Error(response.error || "服务器未确认完成状态");
    const server = state.servers.find(item => item.id === id);
    if (server) delete server.initializationStep;
    if (state.serverId === id && result?.success)
      state.notice = result.needsRestart ? "设置已保存，重启游戏服后生效。" : "初始化设置已保存。";
  } catch (err) {
    state.notice = "未能记录初始化完成状态，下次登录会再次提示：" + err.message;
  }
}
const canView = (page) => Boolean(page && host.canFeature(page.feature));
// Keep this backend view mounted while a server switch verifies fresh access.
// Its controls stay inert until verification; a denied or failed context removes it.
const renderablePage = computed((previous) => {
  if (canView(current.value)) return current.value.id || current.value.key;
  return state.accessPending &&
    current.value?.id === "servers" &&
    previous === "servers"
    ? "servers"
    : "";
});
const sidebarEntries = computed(() =>
  collectSidebar(
    pages.value,
    (registry.sidebar || []).filter(
      (entry) => !state.disposing.includes(entry.owner),
    ),
  ),
);
const navigation = computed(() =>
  sidebarTree(sidebarEntries.value, pages.value, state.sidebarConfig, canView),
);
const sectionNodes = (section) =>
  navigation.value.filter((node) => node.section === section);
const preferredEntry = ref("");
const activeKey = computed(() =>
  selectedSidebarKey(
    navigation.value,
    activeSidebarKey(current.value),
    preferredEntry.value,
  ),
);
function hashChange() {
  pageError.value = "";
  mobileNav.value = false;
}
onErrorCaptured((err) => {
  pageError.value = err.message;
  return false;
});
async function submit({ username, password }) {
  if (checking.value || busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    await host.login(username, password, setup.value);
    setup.value = false;
  } catch (err) {
    if (err.authenticated) {
      setup.value = false;
      recovering.value = Boolean(state.token);
      error.value = state.token
        ? `${err.accountCreated ? "管理员已创建。" : "登录已成功。"}加载面板失败：${err.message}`
        : "账号已验证，但会话已失效，请重新登录。";
    } else if (setup.value && err.status === 409) {
      setup.value = false;
      error.value = "管理员已在其他窗口创建，请使用已有账号登录。";
    } else error.value = err.message;
  } finally {
    busy.value = false;
  }
}
async function resume() {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    await host.resumeLogin();
    recovering.value = false;
  } catch (err) {
    recovering.value = Boolean(state.token);
    error.value = state.token
      ? `加载面板失败：${err.message}`
      : "会话已失效，请重新登录。";
  } finally {
    busy.value = false;
  }
}
async function returnToLogin() {
  await host.logout();
  setup.value = false;
  recovering.value = false;
  error.value = "";
}
async function checkEntry() {
  checking.value = true;
  checkFailed.value = false;
  error.value = "";
  let checked = false;
  try {
    const status = await host.api("/api/setup/check", { anonymous: true });
    if (typeof status.hasAccounts !== "boolean")
      throw new Error("无法确认面板账户状态，请重试。");
    checked = true;
    setup.value = !status.hasAccounts;
    if (setup.value) await host.logout();
    else if (state.token) await host.resumeLogin();
  } catch (err) {
    if (!checked) {
      checkFailed.value = true;
      error.value = `无法连接面板：${err.message}`;
    } else if (err.status === 401 || !state.token) {
      await host.logout();
      // A stale session is not an administrator-creation failure.
    } else {
      recovering.value = true;
      error.value = `加载面板失败：${err.message}`;
    }
  } finally {
    checking.value = false;
  }
}
const refreshOnFocus = () => {
  if (state.user && !checking.value && !busy.value && !recovering.value)
    host.syncPlugins().catch((err) => {
      state.notice = err.message;
    });
};
let timer;
onMounted(async () => {
  window.addEventListener("hashchange", hashChange);
  window.addEventListener("focus", refreshOnFocus);
  await checkEntry();
  timer = setInterval(() => {
    if (isManager.value && !checking.value && !busy.value && !recovering.value)
      host.syncPlugins().catch((err) => {
        state.notice = err.message;
      });
  }, 15000);
});
onUnmounted(() => {
  window.removeEventListener("hashchange", hashChange);
  window.removeEventListener("focus", refreshOnFocus);
  clearInterval(timer);
  host.manager.clear();
});
const theme = ref(localStorage.getItem("tsweb_theme") || "dark");
function toggleTheme() {
  const light =
    theme.value === "light" ||
    (theme.value === "system" &&
      matchMedia("(prefers-color-scheme: light)").matches);
  theme.value = light ? "dark" : "light";
  applyTheme();
}
function applyTheme() {
  document.documentElement.dataset.theme = theme.value;
  localStorage.setItem("tsweb_theme", theme.value);
}
applyTheme();
</script>
<template>
  <div class="tsweb-ui">
    <AuthGate
      v-if="checking || checkFailed || recovering || busy || !state.user"
      :setup="setup"
      :checking="checking"
      :check-failed="checkFailed"
      :recovering="recovering"
      :busy="busy"
      :error="error"
      :theme="theme"
      @submit="submit"
      @retry="checkEntry"
      @resume="resume"
      @login="returnToLogin"
      @toggle-theme="toggleTheme"
    />
    <div v-else class="shell" :class="{ 'nav-open': mobileNav }">
      <header class="topbar">
        <button
          class="icon-button mobile-menu"
          :aria-expanded="mobileNav"
          aria-controls="main-sidebar"
          :aria-label="mobileNav ? '关闭导航' : '打开导航'"
          :title="mobileNav ? '关闭导航' : '打开导航'"
          @click="mobileNav = !mobileNav"
        >
          <NavIcon :name="mobileNav ? 'close' : 'menu'" />
        </button>
        <RouterLink class="brand topbar-brand" to="/s/overview">
          <span class="brand-logo"><NavIcon name="layers" /></span>
          <span class="brand-title">TSWeb</span>
        </RouterLink>
        <div v-if="current" class="workspace-location">
          <span>{{ currentSection }}</span>
          <span class="location-divider" aria-hidden="true">/</span>
          <strong>{{ current.title }}</strong>
        </div>
        <div class="topbar-actions">
          <span class="connection-label"
            ><i
              class="status-dot"
              :class="{ online: selectedServer?.connected }"
            />{{ selectedServer?.connected ? "已连接" : "未连接" }}</span
          >
          <button
            class="icon-button"
            aria-label="切换主题"
            title="切换主题"
            @click="toggleTheme"
          >
            <NavIcon :name="theme === 'light' ? 'moon' : 'sun'" />
          </button>
          <span class="user-name">{{ state.user.username }}</span>
          <button
            class="icon-button"
            aria-label="退出登录"
            title="退出登录"
            @click="requestLogout"
          >
            <NavIcon name="logout" />
          </button>
        </div>
      </header>
      <Transition name="scrim">
        <button
          v-if="mobileNav"
          class="nav-scrim"
          aria-label="关闭导航"
          @click="mobileNav = false"
        />
      </Transition>
      <aside id="main-sidebar">
        <RouterLink class="brand sidebar-brand" to="/s/overview" @click="mobileNav = false">
          <span class="brand-logo"><NavIcon name="layers" /></span>
          <span class="brand-title">TSWeb</span>
        </RouterLink>
        <span class="sidebar-server-label">当前服务器</span>
        <ServerSwitcher />
        <nav v-if="isManager" aria-label="主导航">
          <template v-for="section in ['server', 'backend']" :key="section">
            <h2 v-if="sectionNodes(section).length">
              {{
                section === "server"
                  ? "服务器设置"
                  : canEditSidebar
                    ? "后端设置"
                    : "我的账户"
              }}
            </h2>
            <SidebarEntry
              v-for="node in sectionNodes(section)"
              :key="node.key"
              :node="node"
              :active-key="activeKey"
              @navigate="
                (key) => {
                  preferredEntry = key;
                  mobileNav = false;
                }
              "
            />
          </template>
        </nav>
        <div v-if="canEditSidebar" class="sidebar-bottom">
          <a
            class="sidebar-settings-link"
            :class="{ active: route.path === '/b/sidebar' }"
            :aria-current="route.path === '/b/sidebar' ? 'page' : undefined"
            href="#/b/sidebar"
            @click="mobileNav = false"
          >
            <NavIcon name="layers" /><span>侧边栏设置</span>
          </a>
        </div>
      </aside>
      <main
        class="workspace"
        :class="{
          'servers-workspace': current?.id === 'servers',
          'plugins-workspace': current?.id === 'plugins',
          'world-workspace': current?.id === 'world-info',
          'bans-workspace': current?.owner === 'base' && current?.id === 'bans',
        }"
        :aria-label="current?.title || '页面不可用'"
      >
        <ServerSwitcher variant="mobile" />
        <p v-if="state.notice" class="notice" role="status">
          {{ state.notice }} <button @click="state.notice = ''">关闭</button>
        </p>
        <p
          v-for="(message, name) in state.errors"
          :key="name"
          class="error"
          role="alert"
        >
          {{ name }}：{{ message }}
        </p>
        <p v-if="!renderablePage">当前功能尚未就绪或当前账户没有管理权限。</p>
        <p v-else-if="pageError" class="error" role="alert">{{ pageError }}</p>
        <RouterView v-else-if="current" v-slot="{ Component }">
          <component
            :is="Component"
            :inert="
              current.id === 'servers' && state.accessPending ? true : undefined
            "
            :aria-busy="
              current.id === 'servers' && state.accessPending ? true : undefined
            "
            :key="
              (current.key || current.id) +
              (route.params.username || '') +
              (current.section === 'server' ? state.serverId : '') +
              (current.id === 'servers' ? '' : state.access?.revision || '')
            " />
        </RouterView>
        <UiCard v-else title="页面不可用"
          >该页面所属插件可能已被禁用。请选择其他页面。</UiCard
        >
      </main>
      <ServerInitModal v-if="firstVisit" :key="firstVisit.id" show
        :server-id="firstVisit.id" :server-name="firstVisit.name"
        :first-step="firstVisit.step" @close="deferSetup"
        @completed="finishSetup" @skip="finishSetup" />
    </div>
  </div>
</template>
