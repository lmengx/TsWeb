<script setup>
import {
  ref,
  shallowRef,
  computed,
  onMounted,
  onUnmounted,
  nextTick,
  watch,
} from "vue";
import { useHost, UiModal } from "@tsweb/client";
import { useServerSort } from "../core/server-sort.js";
import UiSelect from "../ui/UiSelect.vue";
import ServerCard from "../ui/ServerCard.vue";
import ServerDetails from "../ui/ServerDetails.vue";
import AddServerWizard from "../ui/AddServerWizard.vue";
import ServerInitModal from "../../plugins/init/ui/ServerInitModal.vue";
import AddServerPack from "../ui/AddServerPack.vue";
import { animateServerSelection } from "../core/server-selection-motion.js";
import { serverColours } from "../core/server-card-colours.js";
import {
  revealServerRemoval,
  animateServerDissolve,
  captureServerGrid,
  animateServerGrid,
} from "../core/server-removal-motion.js";
const host = useHost();
const removedIds = ref(new Set()),
  departing = shallowRef([]),
  removalNotice = ref("");
const servers = computed(() =>
  host.state.servers.filter((server) => !removedIds.value.has(server.id)),
);
const displayedServers = computed(() => {
  const list = [...servers.value];
  for (const { server, index } of departing.value)
    list.splice(Math.min(index, list.length), 0, server);
  return list;
});
const cardColours = computed(() =>
  serverColours().sync(displayedServers.value),
);
const pendingColours = ref({});
const previewColours = ref([]);
const currentServerName = computed(() => {
  const s = servers.value.find((s) => s.id === host.state.serverId);
  return s?.name || s?.host || "未选择";
});
const onlineCount = computed(
  () => servers.value.filter((s) => s.connected).length,
);
const loading = ref(false),
  error = ref(""),
  success = ref(""),
  showAddModal = ref(false);
const editing = ref(null),
  saving = ref(false),
  editError = ref(""),
  deleting = ref(null);
const detailId = ref(null);
const initServer = ref(null);
function initializeServer(server) {
  detailId.value = null;
  initServer.value = { id: server.id, name: server.name || server.host, localRestartId: server.localRestartId || "" };
}
// Switching the selected server re-imports every client plugin. Opening the
// wizard before that pass finishes makes it read a half-rebuilt step registry
// and report a flow change that never happened.
// `token` is addRevision sampled after this add pass settled: a later add bumps
// it, which means the wizard for this server is stale and must not open.
async function openInitialization(server, token) {
  try {
    await host.whenPluginsSettled?.();
  } catch {}
  if (!disposed && token === addRevision) initializeServer(server);
}
function initializationCompleted(result) {
  initServer.value = null;
  flash(result.restartRequested ? "游戏服已重新启动，请检查新窗口，连接恢复后可继续管理" : result.needsRestart ? "初始化设置已保存，SSC 更改需重启游戏服后生效"
    : result.results?.length ? "初始化设置已保存" : "初始化检查完成");
}
const pack = ref(null),
  serverGrid = ref(null),
  addPhase = ref("idle"),
  arrivingId = ref("");
const sort = useServerSort({
  host, grid: serverGrid,
  blocked: () => !!detailId.value || !!initServer.value || !!deleting.value || addPhase.value !== "idle" || !!departing.value.length || !!selectingId.value,
  onError: message => flash(message, true),
});
let addRevision = 0,
  releaseSelection,
  releaseAddSync,
  createdServer = null;
async function openAdd() {
  if (addPhase.value !== "idle" || departing.value.length || sort.dragging.value || sort.saving.value) return;
  const revision = ++addRevision;
  previewColours.value = serverColours().chooseMany(servers.value);
  pendingColours.value = previewColours.value[0];
  addPhase.value = "opening";
  releaseSelection = host.deferServerSelection?.();
  releaseAddSync = host.deferServerSync();
  pauseServerRefresh();
  const opened = await pack.value?.open();
  if (disposed || revision !== addRevision || !opened) return;
  addPhase.value = "wizard";
  showAddModal.value = true;
}
function resetAdd() {
  releaseAddSync?.();
  releaseAddSync = null;
  releaseSelection?.();
  releaseSelection = null;
  ++addRevision;
  showAddModal.value = false;
  arrivingId.value = "";
  createdServer = null;
  addPhase.value = "idle";
  pack.value?.reset();
  nextTick(() => {
    if (!disposed) pack.value?.focus();
  });
}
function prepareArrival(server) {
  serverColours().reserve(server.id, pendingColours.value);
  createdServer = server;
  arrivingId.value = server.id;
}
async function completeAdd(server, { warning = "", deferReturn = false } = {}) {
  if (disposed || addPhase.value === "arriving") return;
  createdServer = server;
  if (!servers.value.some((item) => item.id === server.id))
    host.upsertServer(server);
  if (warning || deferReturn) return;
  const revision = ++addRevision;
  arrivingId.value = server.id;
  addPhase.value = "arriving";
  showAddModal.value = false;
  await nextTick();
  const tile = [
    ...(serverGrid.value?.querySelectorAll("[data-server-id]") || []),
  ].find((element) => element.dataset.serverId === server.id);
  const card = tile?.querySelector(".physical-card");
  try {
    await pack.value?.arrive(card, server);
  } finally {
    if (!disposed && revision === addRevision) {
      resetAdd();
      // resetAdd bumps addRevision again; sample it now so a start of another
      // add while waiting invalidates this pass, and this pass alone still opens.
      const token = addRevision;
      card?.style.removeProperty("visibility");
      host.selectServer(server.id);
      verifyServerList(server.baseReady === false ? server.deploymentMessage : "服务器已添加");
      if (server.baseReady !== false) openInitialization(server, token);
    }
  }
}
async function closeAdd() {
  if (addPhase.value === "returning" || addPhase.value === "arriving") return;
  if (createdServer) completeAdd(createdServer);
  else {
    const revision = ++addRevision;
    showAddModal.value = false;
    addPhase.value = "returning";
    try {
      await pack.value?.returnToOrigin();
    } finally {
      if (!disposed && revision === addRevision) resetAdd();
    }
  }
}
const detailOrigin = shallowRef(null);
const selectingId = ref("");
let selectionController;
watch(detailId, () => selectionController?.abort());
async function selectCurrent(id, trigger) {
  if (
    departing.value.length ||
    sort.suppressClick() ||
    selectingId.value ||
    host.state.serverId === id ||
    !host.selectServer(id)
  )
    return;
  selectingId.value = id;
  selectionController = new AbortController();
  const signal = selectionController.signal;
  await nextTick();
  const header = trigger?.closest(".layer-header");
  const source =
    header?.querySelector(".layer-emblem") ||
    trigger?.closest(".server-card")?.querySelector(".physical-card");
  const target = header
    ? trigger
    : [...document.querySelectorAll("[data-server-selection-target]")].find(
        (node) => node.getClientRects().length,
      ) || trigger;
  try {
    await animateServerSelection(source, target, signal);
  } finally {
    selectingId.value = "";
  }
}
function openDetails(server, element) {
  if (departing.value.length || sort.suppressClick()) return;
  const style = element ? window.getComputedStyle(element) : null;
  detailOrigin.value = {
    element,
    physical: element?.querySelector(".physical-card"),
    rect: element?.getBoundingClientRect(),
    colours: Object.fromEntries(
      ["--card-start", "--card-mid", "--card-end"].map((key) => [
        key,
        style?.getPropertyValue(key),
      ]),
    ),
  };
  detailId.value = server.id;
}
const detailServer = computed(() =>
  servers.value.find((server) => server.id === detailId.value),
);
const busy = ref({}),
  testResults = ref({}),
  syncFlags = ref(null),
  syncBusy = ref({}),
  syncError = ref("");
const syncActionError = ref({});
const hasQq = computed(() => host.canFeature("qq-bind:qq-bind"));
const controller = new AbortController();
let timer,
  listController,
  flashTimer,
  disposed = false,
  refreshing = false,
  refreshRevision = 0,
  syncRevision = 0;
function flash(message, failed = false) {
  if (disposed) return;
  success.value = failed ? "" : message;
  error.value = failed ? message : "";
  clearTimeout(flashTimer);
  if (!failed)
    flashTimer = setTimeout(() => {
      success.value = "";
    }, 3000);
}
async function loadServers({ force = false, quiet = false } = {}) {
  if (
    disposed ||
    (!force &&
      (refreshing ||
        deleting.value ||
        departing.value.length ||
        sort.dragging.value || sort.saving.value ||
        addPhase.value !== "idle"))
  )
    return;
  const revision = ++refreshRevision;
  listController?.abort();
  const request = new AbortController();
  listController = request;
  refreshing = true;
  loading.value = !displayedServers.value.length;
  try {
    await host.refreshServers({ signal: request.signal });
    if (!disposed && revision === refreshRevision && removedIds.value.size) {
      host.state.servers = host.state.servers.filter(
        (server) => !removedIds.value.has(server.id),
      );
      if (
        !host.state.servers.some((server) => server.id === host.state.serverId)
      )
        host.selectServer(host.state.servers[0]?.id || "");
    }
  } catch (err) {
    if (request.signal.aborted || disposed) return;
    if (!quiet && !disposed && revision === refreshRevision)
      flash(`加载服务器失败：${err.message}`, true);
    return err;
  } finally {
    if (revision === refreshRevision) {
      refreshing = false;
      loading.value = false;
    }
  }
}
function pauseServerRefresh() {
  ++refreshRevision;
  listController?.abort();
  refreshing = false;
  loading.value = false;
}
function verifyServerList(message) {
  const token = host.state.token;
  // Never put verification on the animation's critical path or show a loader.
  host.refreshServers().catch((error) => {
    if (token === host.state.token)
      host.state.notice = `${message}，后台核对暂未完成：${error.message}`;
  });
}
function requestDelete(server) {
  pauseServerRefresh();
  deleting.value = server;
}
async function finishDelete(id) {
  const index = displayedServers.value.findIndex((server) => server.id === id);
  const server = displayedServers.value[index];
  if (server) departing.value = [...departing.value, { server, index }];
  removedIds.value = new Set([...removedIds.value, id]);
  host.removeServer(id);
  detailId.value = null;
  deleting.value = null;
  await nextTick();
  const tile = [
    ...(serverGrid.value?.querySelectorAll("[data-server-id]") || []),
  ].find((element) => element.dataset.serverId === id);
  try {
    await revealServerRemoval(tile, controller.signal);
    await animateServerDissolve(tile, controller.signal).catch(() => {});
  } finally {
    if (!disposed) {
      const before = captureServerGrid(serverGrid.value);
      departing.value = departing.value.filter((item) => item.server.id !== id);
      await nextTick();
      await animateServerGrid(
        serverGrid.value,
        before,
        controller.signal,
      ).catch(() => {});
      if (!disposed) {
        removalNotice.value = "服务器已删除";
        pack.value?.focus();
      }
    }
  }
  // Switching the current server clears capabilities and can unmount this page.
  // The removed tile is a temporary visual slot; other host records stay intact.
  removedIds.value = new Set(
    [...removedIds.value].filter((value) => value !== id),
  );
  if (host.state.serverId === id) host.selectServer(servers.value[0]?.id || "");
}
async function loadFlags() {
  const revision = ++syncRevision;
  syncFlags.value = null;
  syncError.value = "";
  if (!hasQq.value) return;
  try {
    const result = await host.api("/api/qq-bind/config", {
      signal: controller.signal,
    });
    if (!disposed && revision === syncRevision && hasQq.value)
      syncFlags.value = result.config.servers || {};
  } catch (err) {
    if (!disposed && revision === syncRevision)
      syncError.value = `QQ 同步设置加载失败：${err.message}`;
  }
}
watch(hasQq, loadFlags);
async function toggleSync(server, field, value) {
  if (!syncFlags.value || syncBusy.value[server.id]) return;
  syncActionError.value[server.id] = "";
  syncBusy.value[server.id] = true;
  const previous = syncFlags.value[server.id]?.[field] === true;
  syncFlags.value[server.id] ||= {};
  syncFlags.value[server.id][field] = value;
  try {
    await host.api("/api/qq-bind/config", {
      method: "POST",
      signal: controller.signal,
      json: { updates: { [`servers.${server.id}.${field}`]: value } },
    });
    flash("同步设置已保存");
  } catch (err) {
    if (syncFlags.value?.[server.id])
      syncFlags.value[server.id][field] = previous;
    syncActionError.value[server.id] = err.message;
    flash(err.message, true);
  } finally {
    syncBusy.value[server.id] = false;
  }
}
function openEdit(server) {
  detailId.value = null;
  editError.value = "";
  editing.value = {
    id: server.id,
    name: server.name,
    host: server.host,
    port: server.port,
    token: "",
    note: server.note || "",
    enabled: server.enabled !== false,
  };
}
async function saveEdit() {
  if (saving.value) return;
  saving.value = true;
  editError.value = "";
  const value = { ...editing.value };
  delete value.id;
  if (!value.token.trim()) delete value.token;
  try {
    await host.api(`/api/servers/${encodeURIComponent(editing.value.id)}`, {
      method: "PUT",
      signal: controller.signal,
      json: value,
    });
    editing.value = null;
    flash("服务器已更新");
    await loadServers({ force: true });
  } catch (err) {
    if (!disposed) editError.value = err.message;
  } finally {
    saving.value = false;
  }
}
async function run(id, action) {
  if (busy.value[id]) return;
  const token = host.state.token;
  busy.value[id] = true;
  const releaseSync = action === "delete" ? host.deferServerSync() : null;
  const releaseCurrent =
    action === "delete" ? host.deferServerSelection?.() : null;
  let deleted = false;
  if (action === "delete") {
    pauseServerRefresh();
    error.value = success.value = removalNotice.value = "";
  }
  try {
    const result = await host.api(
      `/api/servers/${encodeURIComponent(id)}${action === "delete" ? "" : "/" + action}`,
      {
        method: action === "delete" ? "DELETE" : "POST",
        signal: controller.signal,
      },
    );
    if (token !== host.state.token) return;
    if (action === "delete") {
      deleted = true;
      if (disposed) {
        host.removeServer(id);
        if (host.state.serverId === id)
          host.selectServer(host.state.servers[0]?.id || "");
        return result;
      }
    }
    if (disposed) return;
    if (action === "test") testResults.value[id] = { success: true };
    if (action === "delete") {
      await finishDelete(id);
      return result;
    }
    flash(
      {
        test: "连接成功",
        connect: "已发起连接",
        disconnect: "连接已断开",
      }[action],
    );
    await loadServers({ force: true });
    return result;
  } catch (err) {
    if (action === "test" && !disposed)
      testResults.value[id] = { success: false, error: err.message };
    flash(err.message, true);
  } finally {
    releaseSync?.();
    releaseCurrent?.();
    if (deleted) verifyServerList("服务器已删除");
    busy.value[id] = false;
  }
}
onMounted(() => {
  loadServers();
  loadFlags();
  timer = setInterval(loadServers, 15000);
});
onUnmounted(() => {
  releaseSelection?.();
  releaseAddSync?.();
  if (createdServer) verifyServerList("服务器已添加");
  selectionController?.abort();
  disposed = true;
  ++addRevision;
  pack.value?.reset();
  controller.abort();
  listController?.abort();
  syncRevision++;
  clearInterval(timer);
  clearTimeout(flashTimer);
});
</script>
<template>
  <div class="servers-page">
    <div class="servers-content">
      <header class="section-header"><h1>服务器管理</h1></header>
      <span class="removal-notice" role="status" aria-live="polite">{{
        removalNotice
      }}</span>
      <div v-if="success" class="flash success" role="status">
        {{ success }}
      </div>
      <div v-if="error" class="flash error" role="alert">
        {{ error }} <button @click="loadServers">刷新</button>
      </div>
      <div class="stats-bar">
        <div class="stat-item">
          <span class="stat-num">{{ servers.length }}</span
          ><span class="stat-label">服务器总数</span>
        </div>
        <div class="stat-item">
          <span class="stat-num online">{{ onlineCount }}</span
          ><span class="stat-label">在线中</span>
        </div>
        <div class="stat-item">
          <span class="stat-num current" data-server-selection-target>{{
            currentServerName
          }}</span
          ><span class="stat-label">当前服务器</span>
        </div>
      </div>
      <div class="server-toolbar">
        <span
          >我的服务器
          <span class="server-count">{{ servers.length }}</span></span
        >
        <span v-if="sort.allowed.value" class="server-order-icon" :title="sort.dragging.value ? '松手即应用' : '长按卡片拖动排序；键盘 Alt + 方向键'" aria-label="长按卡片拖动排序"><span v-for="n in 6" :key="n" /></span>
      </div>
      <div v-if="syncError" class="flash error" role="alert">
        {{ syncError }} <button @click="loadFlags">重试</button>
      </div>
      <div v-if="loading" class="server-grid" aria-label="正在加载服务器">
        <div v-for="i in 3" :key="i" class="skeleton-card">
          <div class="sk-line w60" />
          <div class="sk-line w80" />
          <div class="sk-line w50" />
        </div>
      </div>
      <div v-else ref="serverGrid" class="server-grid" :class="{ 'server-grid-sorting': sort.dragging.value }">
        <ServerCard
          v-for="server in displayedServers"
          :key="server.id"
          :server="server"
          :colours="cardColours.get(server.id)"
          :data-server-id="server.id"
          :class="{ 'server-arriving': server.id === arrivingId, 'server-sort-held': sort.holding.value === server.id, 'server-sort-dragging': sort.dragging.value === server.id }"
          :sortable="sort.allowed.value"
          @pointerdown="sort.down($event, server.id)"
          @pointermove="sort.move"
          @pointerup="sort.up"
          @pointercancel="sort.cancel"
          @lostpointercapture="sort.cancel"
          @contextmenu.prevent
          @keydown.capture="sort.key($event, server.id)"
          :is-current="server.id === host.state.serverId"
          :selecting="!!selectingId || !!sort.dragging.value"
          @open="openDetails"
          @switch-current="selectCurrent"
        />
        <AddServerPack
          ref="pack"
          :colours="pendingColours"
          :preview-colours="previewColours"
          :busy="addPhase !== 'idle' || !!departing.length || !!sort.dragging.value || sort.saving.value"
          @open="openAdd"
          @cancel="closeAdd"
        />
      </div>
    </div>
    <AddServerWizard
      :show="showAddModal"
      defer-selection
      :colours="pendingColours"
      @ready="pack?.attach($event)"
      @progress="pack?.update($event)"
      @close="closeAdd"
      @created="prepareArrival"
      @added="completeAdd"
    />
    <ServerDetails
      v-if="detailServer"
      :server="detailServer"
      :selecting="!!selectingId"
      :origin="detailOrigin"
      :suspended="!!deleting"
      :busy="busy[detailServer.id]"
      :sync-flags="syncFlags ? syncFlags[detailServer.id] || {} : null"
      :sync-busy="syncBusy[detailServer.id]"
      :sync-error="syncError"
      :test-result="testResults[detailServer.id]"
      :sync-save-error="syncActionError[detailServer.id]"
      @close="detailId = null"
      @edit="openEdit"
      @remove="requestDelete"
      @switch-current="selectCurrent"
      @test="(id) => run(id, 'test')"
      @toggle-sync="toggleSync"
      @retry-sync="loadFlags"
      @connection="(s) => run(s.id, s.connected ? 'disconnect' : 'connect')"
      @initialize="initializeServer"
    />
    <ServerInitModal
      v-if="initServer"
      :show="true"
      :server-id="initServer.id"
      :server-name="initServer.name"
      :local-restart-id="initServer.localRestartId"
      @close="initServer = null"
      @completed="initializationCompleted"
    />
    <UiModal
      v-if="editing"
      title="编辑服务器"
      @close="!saving && (editing = null)"
    >
      <form class="edit-form" @submit.prevent="saveEdit">
        <fieldset :disabled="saving">
          <label>服务器名称<input v-model="editing.name" required /></label>
          <label>地址<input v-model="editing.host" required /></label>
          <label
            >REST 端口<input
              v-model.number="editing.port"
              type="number"
              min="1"
              max="65535"
              required
          /></label>
          <label
            >API Key（留空保持不变）<input
              v-model="editing.token"
              type="password"
              autocomplete="new-password"
              placeholder="留空则保持不变"
          /></label>
          <label>备注<input v-model="editing.note" /></label>
          <label>状态
            <UiSelect v-model="editing.enabled" label="服务器状态" :disabled="saving"
              :options="[{ value: true, label: '启用' }, { value: false, label: '停用' }]" />
          </label>
          <p v-if="editError" class="error" role="alert">{{ editError }}</p>
          <div class="modal-actions">
            <button type="button" @click="editing = null">取消</button
            ><button class="primary">{{ saving ? "保存中…" : "保存" }}</button>
          </div>
        </fieldset>
      </form>
    </UiModal>
    <UiModal
      v-if="deleting"
      title="删除服务器"
      @close="!busy[deleting.id] && (deleting = null)"
    >
      <p>
        确定删除服务器「{{ deleting.name || deleting.host }}」？此操作不可撤销。
      </p>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <div class="modal-actions">
        <button :disabled="busy[deleting.id]" @click="deleting = null">
          取消</button
        ><button
          class="danger"
          :disabled="busy[deleting.id]"
          @click="run(deleting.id, 'delete')"
        >
          {{ busy[deleting.id] ? "删除中…" : "确认删除" }}
        </button>
      </div>
    </UiModal>
  </div>
</template>
<style scoped>
.servers-page {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.removal-notice {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.servers-content {
  width: 100%;
  box-sizing: border-box;
  margin-inline: auto;
  padding: 0 0 28px;
}
.section-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 20px;
}
.section-header h1 {
  margin: 0;
  color: var(--text);
  font-size: 28px;
  line-height: 1.25;
  font-weight: 680;
}
.flash {
  padding: 10px 14px;
  border-radius: 10px;
  margin-bottom: 12px;
  font-size: 12px;
  overflow-wrap: anywhere;
}
.flash.success {
  background: color-mix(in srgb, var(--ok) 10%, transparent);
  color: var(--ok);
}
.flash.error,
.error {
  color: var(--danger);
}
.flash.error {
  background: color-mix(in srgb, var(--danger) 10%, transparent);
}
.stats-bar {
  display: flex;
  gap: 28px;
  flex-wrap: wrap;
  margin-bottom: 22px;
  padding: 16px 0;
  border-block: 1px solid var(--border);
}
.stat-item {
  flex: 1;
  min-width: 110px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.stat-item + .stat-item {
  border-left: 1px solid var(--border);
  padding-left: 28px;
}
.stat-num {
  font-size: 24px;
  font-weight: 650;
  color: var(--text);
  line-height: 1.2;
}
.stat-num.online {
  color: var(--ok);
}
.stat-num.current {
  font-size: 17px;
  margin-block: 4px;
  color: var(--text);
  overflow-wrap: anywhere;
}
.stat-label {
  font-size: 10px;
  color: var(--subtle);
}
.server-toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  margin-bottom: 20px;
  color: var(--text);
  font-size: 13px;
  font-weight: 500;
}
.server-count {
  margin-left: 8px;
  background: var(--surface-raised);
  color: var(--muted);
  font-size: 10px;
  padding: 3px 7px;
  border-radius: 5px;
}
.server-arriving :deep(.physical-card) {
  visibility: hidden;
  transition: none;
  transform: perspective(650px) rotateY(-16deg) rotateX(12deg) rotateZ(20deg) !important;
}
.server-arriving {
  pointer-events: none;
  transform: none !important;
  transition: none;
}
.server-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(310px, 100%), 1fr));
  gap: 18px;
}
.skeleton-card {
  background: var(--surface-solid);
  border: 1px solid var(--border);
  border-radius: 20px;
  min-height: 280px;
  padding: 24px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.sk-line {
  height: 14px;
  border-radius: 6px;
  background: var(--surface-raised);
  animation: pulse 1.4s ease-in-out infinite;
}
.w60 {
  width: 60%;
}
.w80 {
  width: 80%;
}
.w50 {
  width: 50%;
}
@keyframes pulse {
  50% {
    opacity: 0.45;
  }
}
.edit-form fieldset {
  padding: 0;
  border: 0;
  min-width: 0;
  display: grid;
  gap: 12px;
}
.edit-form label {
  display: grid;
  gap: 5px;
}
.modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 18px;
}
@media (max-width: 600px) {
  .servers-content {
    padding: 0 0 24px;
  }
  .stats-bar {
    gap: 12px;
    margin-bottom: 26px;
  }
  .stat-item {
    min-width: 70px;
  }
  .stat-item + .stat-item {
    padding-left: 12px;
  }
  .stat-num {
    font-size: 22px;
  }
  .stat-num.current {
    font-size: 13px;
  }
  .server-grid {
    gap: 16px;
  }
  .section-header h1 {
    font-size: 23px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .sk-line {
    animation: none;
  }
}
.server-order-icon { display:grid;grid-template-columns:repeat(2,3px);grid-template-rows:repeat(3,3px);gap:3px;place-content:center;width:30px;height:30px;color:var(--subtle); }
.server-order-icon > span { width:3px;height:3px;border-radius:50%;background:currentColor; }
.server-grid :deep(.server-card) { touch-action:pan-y;user-select:none;-webkit-touch-callout:none; }
.server-grid-sorting :deep(.server-card) { touch-action:none;cursor:grab; }
.server-sort-held:not(.server-sort-dragging) { animation:server-sort-hold .42s ease-out forwards; }
.server-sort-dragging { opacity:.22; }
.server-sort-target { outline:2px dashed var(--accent);outline-offset:4px; }
.server-sort-ghost { outline:2px solid var(--accent);outline-offset:2px;filter:drop-shadow(0 20px 25px #0005); }
@keyframes server-sort-hold { to { box-shadow:0 0 0 2px color-mix(in srgb,var(--accent) 70%,transparent);transform:scale(.992); } }
@media(prefers-reduced-motion:reduce) { .server-sort-held { animation:none; } }
</style>
