import { reactive, shallowReactive, markRaw, nextTick } from "vue";
import { PluginManager, createStyleLoader } from "./core/plugin-manager.js";
import { emptyLayout } from "../plugins/web/navigation-model.js";
import { createServerListSync } from "./core/server-list-sync.js";
import { encryptLoginPassword } from "./core/login-crypto.js";

export function createHost(router) {
  const state = reactive({
    token: localStorage.getItem("tsweb_token") || "",
    user: null,
    access: { features: {}, actions: {}, revision: "", serverId: "" },
    accessPending: false,
    serverId: localStorage.getItem("tsweb_server") || "",
    servers: [],
    notice: "",
    errors: {},
    disposing: [],
    pluginsReconciling: false,
    sidebarConfig: emptyLayout(),
  });
  const registry = shallowReactive({
    pages: shallowReactive([]),
    sections: shallowReactive([]),
    columns: shallowReactive([]),
    overviewPanels: shallowReactive([]),
    initSteps: shallowReactive([]),
    sidebar: shallowReactive([]),
  });
  const leaveGuards = new Set();
  const canFeature = (id) => state.access.features[id] === true;
  const canAction = (id) => state.access.actions[id] === true;
  let accessGeneration = 0;
  function clearAccess() {
    accessGeneration++;
    state.accessPending = false;
    state.access = {
      features: {},
      actions: {},
      revision: "",
      serverId: state.serverId,
    };
  }
  async function refreshAccess() {
    const generation = ++accessGeneration,
      token = state.token,
      serverId = state.serverId;
    state.accessPending = true;
    try {
      const access = await api("/api/ui/context", {
        method: "POST",
        json: { serverId },
      });
      if (
        generation !== accessGeneration ||
        token !== state.token ||
        serverId !== state.serverId
      )
        return false;
      if (access.schema !== 1 || access.serverId !== serverId)
        throw new Error("权限上下文版本不兼容，请刷新页面");
      state.access = access;
      return true;
    } catch (error) {
      if (generation === accessGeneration) clearAccess();
      throw error;
    } finally {
      if (generation === accessGeneration) state.accessPending = false;
    }
  }
  async function api(url, options = {}) {
    const { anonymous = false, ...requestOptions } = options;
    const requestToken = anonymous ? "" : state.token;
    const headers = new Headers(options.headers);
    if (anonymous) {
      headers.delete("Authorization");
      headers.delete("x-server-id");
    } else if (state.token)
      headers.set("Authorization", `Bearer ${state.token}`);
    if (!anonymous && state.serverId && !headers.has("x-server-id"))
      headers.set("x-server-id", state.serverId);
    let body = options.body;
    if (options.json !== undefined) {
      headers.set("Content-Type", "application/json");
      body = JSON.stringify(options.json);
    }
    const response = await fetch(url, { ...requestOptions, headers, body });
    if (
      response.status === 401 &&
      requestToken &&
      requestToken === state.token
    ) {
      clearAccess();
      state.user = null;
      state.token = "";
      localStorage.removeItem("tsweb_token");
    }
    let data;
    try {
      data = await response.json();
    } catch {
      throw Object.assign(
        new Error(
          response.status === 404
            ? "当前功能暂不可用，请刷新页面后重试"
            : `请求失败，请稍后重试 (${response.status})`,
        ),
        { status: response.status },
      );
    }
    if (
      response.status === 403 &&
      requestToken &&
      requestToken === state.token &&
      !url.startsWith("/api/ui/context")
    ) {
      clearAccess();
      refreshAccess().catch(() => {});
    }
    if (
      !response.ok ||
      data.ok === false ||
      data.success === false ||
      (data.status && Number(data.status) >= 400)
    )
      throw Object.assign(
        new Error(
          data.error ||
            data.message ||
            data.response ||
            `请求失败 (${response.status})`,
        ),
        {
          status:
            Number(data.status) >= 400 ? Number(data.status) : response.status,
          pending: data.pending === true,
          serverId: data.serverId,
        },
      );
    return data;
  }
  async function apiAction(id, { params = {}, query = {}, ...options } = {}) {
    if (!canAction(id)) throw new Error("当前账号无权执行此操作");
    const endpoint = state.access.endpoints?.[id];
    if (!endpoint) throw new Error("API 权限声明不可用，请刷新页面");
    const path = endpoint.path.replace(/:([a-zA-Z0-9_]+)/g, (_, name) => {
      if (params[name] == null) throw new Error(`缺少路径参数: ${name}`);
      return encodeURIComponent(params[name]);
    });
    const search = new URLSearchParams(query).toString();
    return api(path + (search ? "?" + search : ""), {
      ...options,
      method: endpoint.method,
    });
  }
  async function action(fn, success = "操作已完成") {
    state.notice = "";
    try {
      const value = await fn();
      state.notice = success;
      return value;
    } catch (error) {
      state.notice = error.message;
      throw error;
    }
  }
  const manager = new PluginManager({
    registry,
    loadStyle: createStyleLoader(document),
    context: {
      api,
      state,
      canFeature,
      canAction,
      apiAction,
      accessSignature: () =>
        JSON.stringify([
          state.access.serverId,
          state.access.features,
          state.access.actions,
        ]),
      registerComponent: markRaw,
      addRoute: (page) =>
        router.addRoute({
          path: page.path,
          name: page.key,
          component: page.component,
          meta: { owner: page.owner, feature: page.feature },
        }),
    },
    beforeDispose: async (owner) => {
      state.disposing.push(owner);
      await nextTick();
      if (
        router.currentRoute.value.meta.owner === owner &&
        !canFeature(router.currentRoute.value.meta.feature)
      )
        await router.replace("/b/accounts");
    },
    onError: (name, error) => {
      state.errors[name] = error.message;
    },
  });
  // Store Vue component definitions outside deep proxies.
  const originalImport = manager.importModule;
  manager.importModule = async (url) => {
    const mod = await originalImport(url);
    return {
      default: async (context) =>
        mod.default({
          ...context,
          page: (item) =>
            context.page({ ...item, component: markRaw(item.component) }),
          playerSection: (item) =>
            context.playerSection({
              ...item,
              component: markRaw(item.component),
            }),
          playerColumn: (item) =>
            context.playerColumn({
              ...item,
              component: markRaw(item.component),
            }),
          overviewPanel: (item) =>
            context.overviewPanel({
              ...item,
              component: markRaw(item.component),
            }),
        }),
    };
  };
  let pluginsSettled = Promise.resolve();
  async function syncPlugins() {
    pluginsSettled = runPluginSync();
    return pluginsSettled;
  }
  // Resolves when the latest plugin reconciliation has finished. Switching the
  // selected server re-imports every client plugin, so anything that reads the
  // plugin registry right after a switch (the initialization wizard) must wait
  // for this instead of observing the half-rebuilt registry.
  function whenPluginsSettled() {
    return pluginsSettled.catch(() => {});
  }
  async function runPluginSync() {
    if (!(await refreshAccess())) return;
    const token = state.token,
      serverId = state.serverId;
    const [result] = await Promise.all([api("/api/plugins"), refreshSidebar()]);
    if (token !== state.token || serverId !== state.serverId) return;
    state.errors = {};
    await manager.sync(result.plugins || []);
    state.disposing = [];
    // addRoute does not rematch a URL already open in the browser.
    await router.replace(router.currentRoute.value.fullPath);
  }
  async function refreshSidebar() {
    const token = state.token;
    const config = await api("/api/web/sidebar");
    if (
      token === state.token &&
      config.revision >= state.sidebarConfig.revision
    )
      state.sidebarConfig = config;
    return config;
  }
  async function saveSidebar(layout, revision) {
    const token = state.token;
    const config = await api("/api/web/sidebar", {
      method: "PUT",
      json: { ...layout, revision },
    });
    if (
      token === state.token &&
      config.revision >= state.sidebarConfig.revision
    )
      state.sidebarConfig = config;
    return config;
  }
  const serverList = createServerListSync(state);
  let selectionDeferrals = 0;
  function deferServerSelection() {
    selectionDeferrals++;
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      selectionDeferrals--;
    };
  }
  async function refreshServers(options = {}) {
    const { preserveSelection = false, ...requestOptions } = options;
    const revision = serverList.begin();
    if (revision === null) return false;
    const result = await api("/api/servers", requestOptions);
    if (!serverList.current(revision) || options.signal?.aborted) return false;
    serverList.reconcile(result.servers || []);
    if (
      !preserveSelection &&
      !selectionDeferrals &&
      !state.servers.some((s) => s.id === state.serverId)
    ) {
      const nextServerId = state.servers[0]?.id || "";
      if (nextServerId !== state.serverId) {
        clearAccess();
        state.serverId = nextServerId;
      }
    }
    localStorage.setItem("tsweb_server", state.serverId);
    return true;
  }
  function selectServer(id) {
    if (id === state.serverId) return true;
    if ([...leaveGuards].every((allow) => allow({ type: "server", serverId: id }))) {
      clearAccess();
      state.serverId = id;
      localStorage.setItem("tsweb_server", id);
      if (state.user)
        syncPlugins().catch((error) => {
          state.notice = error.message;
        });
      return true;
    }
    return false;
  }
  async function login(username, password, setup = false) {
    let result;
    if (setup)
      result = await api("/api/auth/create-admin", {
        method: "POST",
        anonymous: true,
        json: { username, password },
      });
    else {
      const challenge = await api("/api/auth/get-server-key", {
        anonymous: true,
      });
      const encryptedPassword = await encryptLoginPassword(
        challenge.publicKey,
        password,
      );
      result = await api("/api/auth/login", {
        method: "POST",
        anonymous: true,
        json: {
          username,
          keyId: challenge.keyId,
          encryptedPassword,
        },
      });
    }
    if (typeof result.token !== "string" || !result.token)
      throw new Error("服务器未返回有效会话，请重试登录");
    state.token = result.token;
    localStorage.setItem("tsweb_token", result.token);
    try {
      await resumeLogin();
    } catch (error) {
      // Account creation is already committed. Retrying entry must restore this
      // session, never submit a second administrator-creation request.
      throw Object.assign(error, {
        authenticated: true,
        accountCreated: setup,
      });
    }
  }
  async function openLandingPage(requestedPath) {
    const currentFeature = router.currentRoute?.value?.meta?.feature;
    if (
      !state.servers.length &&
      canFeature("web:servers") &&
      (requestedPath === "/" ||
        requestedPath.startsWith("/s/") ||
        !canFeature(currentFeature))
    )
      await router.replace("/b/servers");
    else if (!canFeature(currentFeature) && canFeature("accounts:self"))
      await router.replace("/b/accounts");
  }
  async function resumeLogin() {
    const route = router.currentRoute?.value;
    const requestedPath = route?.path || route?.fullPath || "/";
    await restore();
    await openLandingPage(requestedPath);
  }
  async function restore() {
    state.user = await api("/api/me");
    if (state.user) {
      await refreshServers();
      await syncPlugins();
    }
  }
  async function logout() {
    serverList.invalidate();
    clearAccess();
    state.user = null;
    state.token = "";
    state.servers = [];
    state.sidebarConfig = emptyLayout();
    localStorage.removeItem("tsweb_token");
    await manager.clear();
  }
  return {
    state,
    registry,
    canFeature,
    canAction,
    refreshAccess,
    apiAction,
    leaveGuards,
    api,
    resumeLogin,
    action,
    manager,
    syncPlugins,
    whenPluginsSettled,
    refreshSidebar,
    saveSidebar,
    refreshServers,
    deferServerSync: serverList.defer,
    upsertServer: serverList.upsert,
    removeServer: serverList.remove,
    deferServerSelection,
    selectServer,
    login,
    logout,
    restore,
  };
}
