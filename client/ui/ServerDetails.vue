<script setup>
import { ref, computed, watch, onUnmounted, nextTick } from "vue";
import { useHost } from "@tsweb/client";
import ServerConnectionEditor from "./ServerConnectionEditor.vue";
import ServerDetailsLayer from "./ServerDetailsLayer.vue";
import ServerConnectionBadge from "./ServerConnectionBadge.vue";
import ServerRunningTime from "./ServerRunningTime.vue";
import ServerProgress from "./ServerProgress.vue";
const props = defineProps({
  server: { type: Object, required: true },
  origin: Object,
  busy: Boolean,
  selecting: Boolean,
  suspended: Boolean,
  syncFlags: Object,
  syncBusy: Boolean,
  syncError: String,
  syncSaveError: String,
  testResult: Object,
});
const emit = defineEmits([
  "close",
  "edit",
  "remove",
  "test",
  "connection",
  "switch-current",
  "toggle-sync",
  "retry-sync",
  "initialize",
]);
const host = useHost();
const layer = ref(null);
const progressRevision = ref(0);
const editMode = ref("");
const draft = ref({});
const saving = ref(false);
const saveError = ref("");
const saveNotice = ref("");
const editor = ref(null);
const refreshError = ref("");
const refreshing = ref(false);
async function edit(mode) {
  saveError.value = "";
  saveNotice.value = "";
  refreshError.value = "";
  draft.value = {
    name: props.server.name || "",
    host: props.server.host,
    port: props.server.port,
    token: "",
    note: props.server.note || "",
    enabled: props.server.enabled !== false,
  };
  editMode.value = mode;
  await nextTick();
  editor.value?.focus();
}
async function refreshList() {
  if (refreshing.value) return;
  refreshing.value = true;
  refreshError.value = "";
  try {
    await host.refreshServers();
  } catch (err) {
    refreshError.value = `更改已保存，但列表刷新失败：${err.message}`;
  } finally {
    refreshing.value = false;
  }
}
function cancelEdit() {
  if (saving.value) return;
  draft.value.token = "";
  editMode.value = "";
}
async function save() {
  if (saving.value) return;
  if (!draft.value.name?.trim()) { saveError.value = "请填写服务器名称"; return; }
  if (editMode.value === "connection" && (!draft.value.host?.trim() || !Number.isInteger(Number(draft.value.port)) || draft.value.port < 1 || draft.value.port > 65535)) {
    saveError.value = "请填写主机地址和 1–65535 之间的 REST 端口"; return;
  }
  saving.value = true;
  saveError.value = "";
  try {
    const json =
      editMode.value === "rename"
        ? { name: draft.value.name.trim() }
        : { ...draft.value };
    if ("token" in json && !json.token.trim()) delete json.token;
    const id = props.server.id;
    const result = await host.api(`/api/servers/${encodeURIComponent(id)}`, {
      method: "PUT",
      json,
    });
    const server = host.state.servers.find((item) => item.id === id);
    if (server && result.server?.id === id)
      Object.assign(server, result.server);
    saveNotice.value =
      editMode.value === "rename" ? "服务器名称已保存" : "连接属性已保存";
    draft.value.token = "";
    editMode.value = "";
    await refreshList();
  } catch (err) {
    saveError.value = err.message;
  } finally {
    saving.value = false;
  }
}
let pendingAction;
function close(action, value) {
  pendingAction = action ? () => emit(action, value) : null;
  layer.value.close();
}
function afterClose() {
  if (pendingAction) pendingAction();
  else emit("close");
}
const overview = ref(null),
  plugins = ref(null),
  errors = ref({}),
  loading = ref(false);
const hasQq = computed(() => host.canFeature("qq-bind:qq-bind"));
const installed = computed(() =>
  (plugins.value || []).filter(
    (plugin) =>
      plugin.hasDll && (plugin.sync?.runningHash || plugin.state === "loaded"),
  ),
);
let request,
  generation = 0;
async function load() {
  progressRevision.value++;
  request?.abort();
  request = new AbortController();
  const current = ++generation;
  loading.value = true;
  errors.value = {};
  overview.value = null;
  plugins.value = null;
  const id = encodeURIComponent(props.server.id);
  await Promise.all(
    [
      ["overview", `/api/servers/${id}/details`, overview],
      ["plugins", `/api/plugins/servers/${id}`, plugins],
    ].map(async ([key, url, target]) => {
      try {
        const data = await host.api(url, { signal: request.signal });
        if (current !== generation) return;
        if (key === "plugins") {
          if (!Array.isArray(data.plugins)) throw new Error("未能读取插件列表");
          target.value = data.plugins;
        } else {
          target.value = data;
          if (data.errors?.length)
            errors.value.overview = data.errors.join("；");
        }
      } catch (err) {
        if (current === generation) errors.value[key] = err.message;
      }
    }),
  );
  if (current === generation) loading.value = false;
}
watch(() => props.server.id, load, { immediate: true });
watch(
  () => props.server.connected,
  (connected, previous) => {
    if (connected && previous === false) load();
  },
);
onUnmounted(() => {
  generation++;
  request?.abort();
});
const syncOptions = [
  ["syncCredentials", "同步 QQ 绑定角色的登录凭据", "已绑定角色可使用密码或已验证设备登录，断线时仍可登录。"],
  [
    "kickDuplicate",
    "踢出重复登录",
    "同一账号在其他服务器登录时，踢出此服的重复会话。",
  ],
];
const formatTime = (value) =>
  value ? new Date(value).toLocaleString("zh-CN") : "—";
</script>
<template>
  <ServerDetailsLayer
    ref="layer"
    :title="server.name || server.host"
    :origin="origin"
    :suspended="suspended || !!editMode"
    @close="afterClose"
  >
    <template #title-action>
      <button
        type="button"
        class="rename-server-icon"
        aria-label="重命名服务器"
        title="重命名服务器"
        :disabled="saving"
        @click="edit('rename')"
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.7"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="m16 4 4 4M4 20l4-1L20 7a2.8 2.8 0 0 0-4-4L4 15l-1 6 6-1" />
        </svg>
      </button>
    </template>
    <template #connection>
      <button
        type="button"
        class="server-endpoint"
        aria-label="调整连接属性"
        title="点击编辑连接属性"
        :disabled="saving"
        @click="edit('connection')"
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.7"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <rect x="3" y="3" width="18" height="7" rx="2" />
          <rect x="3" y="14" width="18" height="7" rx="2" />
          <path d="M7 6.5h.01M7 17.5h.01" />
        </svg>
        <span>{{ server.host }}:{{ server.port }}</span><span class="endpoint-edit-label">编辑连接</span>
      </button>
    </template>
    <template #selection>
      <button
        class="server-context"
        :class="{ current: host.state.serverId === server.id }"
        :disabled="selecting || host.state.serverId === server.id"
        @click="emit('switch-current', server.id, $event.currentTarget)"
      >
        <i />{{ host.state.serverId === server.id ? "当前服务器" : "设为当前" }}
      </button>
    </template>
    <template #status><ServerConnectionBadge :server="server" /></template>
    <div class="server-details">
      <p v-if="saveNotice" class="detail-feedback" role="status">
        {{ saveNotice }}
      </p>
      <p v-if="refreshError" class="detail-refresh-warning" role="status">
        {{ refreshError }}
        <button
          type="button"
          class="text-button"
          :disabled="refreshing"
          @click="refreshList"
        >
          {{ refreshing ? "刷新中…" : "重试刷新" }}
        </button>
      </p>
      <div class="detail-top-grid">
        <div class="detail-summary">
          <div class="detail-intro">
            <span class="summary-label">运行概览</span>
          </div>
          <p v-if="server.note" class="detail-note">{{ server.note }}</p>
          <div class="detail-stats" :aria-busy="loading">
            <div>
              <strong
                >{{ overview?.status?.playercount ?? "—"
                }}<small v-if="overview?.status?.maxplayers">
                  / {{ overview.status.maxplayers }}</small
                ></strong
              ><span>在线玩家</span>
            </div>
            <div>
              <strong>{{ overview?.registeredCount ?? "—" }}</strong
              ><span>注册人数</span>
            </div>
            <div>
              <strong>{{ plugins === null ? "—" : installed.length }}</strong
              ><span>已装插件</span>
            </div>
          </div>
        </div>
      </div>
      <div class="detail-grid">
        <section class="detail-section overview-section">
          <div class="section-title">
            <h3>服务器概况</h3>
            <button class="text-button" :disabled="loading" @click="load">
              {{ loading ? "读取中…" : "刷新详情" }}
            </button>
          </div>
          <p v-if="errors.overview" class="detail-error" role="alert">
            {{ errors.overview }}
          </p>
          <dl class="detail-fields">
            <div>
              <dt>世界名称</dt>
              <dd>{{ overview?.status?.world || "—" }}</dd>
            </div>
            <div>
              <dt>游戏版本</dt>
              <dd>{{ overview?.status?.serverversion || "—" }}</dd>
            </div>
            <div>
              <dt>TShock 版本</dt>
              <dd>{{ overview?.status?.tshockversion || "—" }}</dd>
            </div>
          </dl>
          <ServerRunningTime
            :started-at="overview?.status?.startedAt"
            :active="server.connected !== false"
          />
        </section>
        <section class="detail-section plugins-section">
          <div class="section-title">
            <h3>已安装插件</h3>
            <span class="section-meta">此面板管理的游戏插件</span>
          </div>
          <p v-if="loading && plugins === null" class="detail-empty">
            正在读取插件…
          </p>
          <p v-else-if="errors.plugins" class="detail-error" role="alert">
            插件读取失败：{{ errors.plugins }}
          </p>
          <div v-else-if="installed.length" class="installed-plugins">
            <div
              v-for="plugin in installed"
              :key="plugin.name"
              class="plugin-row"
            >
              <span class="plugin-mark" aria-hidden="true">{{
                plugin.name.slice(0, 1).toUpperCase()
              }}</span
              ><strong>{{ plugin.name }}</strong
              ><span class="plugin-version">{{
                !plugin.sync || plugin.sync.state === "synced"
                  ? plugin.version
                  : "版本待确认"
              }}</span
              ><span class="plugin-state">{{
                plugin.sync?.state === "synced" ? "已同步" : "已加载"
              }}</span>
            </div>
          </div>
          <p v-else class="detail-empty">暂无已确认加载的插件</p>
        </section>
        <section class="detail-section account-section">
          <div class="section-title">
            <h3>账号与登录</h3>
            <span class="section-meta">更改后自动保存</span>
          </div>
          <p v-if="!hasQq" class="detail-empty">
            启用 QQ 绑定插件后，可设置账号和登录同步。
          </p>
          <template v-else>
            <p v-if="syncSaveError" class="detail-error" role="alert">
              保存失败：{{ syncSaveError }}
            </p>
            <p v-if="syncError" class="detail-error" role="alert">
              {{ syncError }}
              <button class="text-button" @click="emit('retry-sync')">
                重试
              </button>
            </p>
            <p v-else-if="!syncFlags" class="detail-empty">正在读取同步设置…</p>
            <div v-else class="card-sync">
              <label
                v-for="[field, title, hint] in syncOptions"
                :key="field"
                class="sync-item"
                ><span
                  ><strong>{{ title }}</strong
                  ><small>{{ hint }}</small></span
                ><input
                  type="checkbox"
                  role="switch"
                  class="sync-check"
                  :aria-label="title"
                  :checked="syncFlags[field] === true"
                  :disabled="syncBusy"
                  @change="
                    emit('toggle-sync', server, field, $event.target.checked)
                  "
              /></label>
            </div>
          </template>
        </section>
        <section class="detail-section connection-section">
          <div class="section-title">
            <h3>连接配置</h3>
          </div>
          <dl class="detail-fields">
            <div>
              <dt>服务器地址</dt>
              <dd>{{ server.host }}</dd>
            </div>
            <div>
              <dt>REST API 端口</dt>
              <dd>{{ server.port }}</dd>
            </div>
            <div>
              <dt>API Key</dt>
              <dd>{{ server.hasToken ? "已配置" : "未配置" }}</dd>
            </div>
            <div>
              <dt>启用状态</dt>
              <dd>{{ server.enabled === false ? "已停用" : "已启用" }}</dd>
            </div>
            <div>
              <dt>最近连接</dt>
              <dd>{{ formatTime(server.connectedAt) }}</dd>
            </div>
          </dl>
          <div class="connection-actions" aria-label="连接操作">
            <button :disabled="busy || server.enabled === false" @click="close('initialize', server)">初始化设置</button>
            <button :disabled="busy" @click="emit('test', server.id)">
              {{ busy ? "处理中…" : "测试连接" }}
            </button>
            <button
              :class="{ 'disconnect-action': server.connected }"
              :disabled="busy || server.enabled === false"
              @click="emit('connection', server)"
            >
              {{ server.connected ? "断开连接" : "重新连接" }}
            </button>
          </div>
          <p
            v-if="testResult"
            class="detail-feedback"
            :class="{ failed: !testResult.success }"
            role="status"
          >
            {{ testResult.success ? "连接成功" : testResult.error }}
          </p>
          <p v-if="server.lastError" class="detail-error" role="alert">
            {{ server.lastError }}
          </p>
        </section>
        <ServerProgress
          class="progress-section"
          :server-id="server.id"
          :revision="progressRevision"
        />
      </div>
      <div class="detail-footer">
        <button
          class="danger"
          :disabled="busy"
          @click="emit('remove', server)"
        >
          删除服务器</button
        ><button @click="close()">完成</button>
      </div>
    </div>
  </ServerDetailsLayer>
  <ServerConnectionEditor v-if="editMode" ref="editor" :server="server" :draft="draft" :mode="editMode" :saving="saving" :error="saveError" @save="save" @close="cancelEdit" />
</template>
<style scoped>
.server-details {
  color: var(--text);
  display: flex;
  flex-direction: column;
  min-height: 100%;
}
.rename-server-icon {
  display: inline-grid;
  place-items: center;
  flex-shrink: 0;
  width: 34px;
  height: 34px;
  padding: 7px;
  border-color: transparent;
  background: transparent;
  color: var(--muted);
  border-radius: 8px;
}
.rename-server-icon:hover:not(:disabled) {
  background: var(--surface-raised);
  color: var(--text);
  border-color: var(--border);
}
.rename-server-icon svg,
.server-endpoint svg {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
}
.server-endpoint {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  padding: 10px 12px;
  font: 14px var(--mono);
  background: var(--surface-raised);
  color: var(--text);
  border-radius: 10px;
  text-align: left;
  min-width: 0;
  max-width: 300px;
}
.server-endpoint span {
  overflow-wrap: anywhere;
  min-width: 0;
}
.server-endpoint:hover:not(:disabled) {
  border-color: var(--accent);
}
@media (pointer: coarse) {
  .rename-server-icon {
    width: 44px;
    height: 44px;
  }
}
.detail-summary {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px 24px;
  margin-bottom: 20px;
}
.server-context {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 6px 10px;
  border: 1px solid var(--border);
  border-radius: 20px;
  font-size: 11px;
  background: transparent;
  color: var(--muted);
  white-space: nowrap;
}
.server-context i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--subtle);
}
.server-context.current {
  opacity: 1;
  cursor: default;
  color: var(--text);
  background: color-mix(in srgb, var(--card-start) 10%, var(--surface-solid));
  border-color: color-mix(in srgb, var(--card-start) 30%, var(--border));
}
.server-context.current i {
  background: var(--ok);
}
.connection-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding-top: 14px;
  margin-top: 18px;
  border-top: 1px solid var(--border);
}
.connection-actions button {
  font-size: 11px;
  padding: 7px 11px;
}
.connection-actions .disconnect-action {
  background: transparent;
  color: var(--muted);
}
.connection-actions .disconnect-action:hover:not(:disabled) {
  color: var(--danger);
  border-color: var(--danger);
  background: color-mix(in srgb, var(--danger) 6%, transparent);
}
.detail-intro {
  grid-column: 1 / -1;
}
.summary-label {
  order: -1;
  color: var(--muted);
  font-size: 12px;
  font-weight: 600;
}
.detail-summary > .detail-note {
  grid-column: 1 / -1;
  margin: -5px 0 0;
}
.detail-summary > .detail-error,
.detail-summary > .detail-feedback {
  grid-column: 1 / -1;
  margin: 0;
}
.detail-grid {
  display: grid;
  grid-template-columns: 1fr 1fr 1.12fr;
  gap: 16px;
  align-items: stretch;
}
.overview-section {
  grid-column: 1;
  grid-row: 1;
}
.connection-section {
  grid-column: 2;
  grid-row: 1;
}
.account-section {
  grid-column: 1 / 3;
  grid-row: 2;
}
.plugins-section {
  grid-column: 3;
  grid-row: 1 / 3;
}
.card-sync {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 18px;
}
.detail-intro {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}
.detail-note {
  color: var(--muted);
  font-size: 13px;
  line-height: 1.7;
}
.detail-stats {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 12px;
  margin: 0;
}
.detail-stats > div {
  padding: 14px 18px;
  border: 1px solid var(--border);
  background: var(--surface-raised);
  border-radius: 12px;
  display: grid;
  gap: 8px;
}
.detail-stats strong {
  font-size: 26px;
  font-weight: 650;
}
.detail-stats small {
  font-size: 12px;
  color: var(--muted);
  font-weight: 400;
}
.detail-stats span {
  color: var(--muted);
  font-size: 11px;
}
.detail-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-content: center;
  justify-content: flex-end;
  max-width: 310px;
}
.detail-actions button {
  font-size: 12px;
}
.detail-section {
  min-width: 0;
  border: 1px solid var(--border);
  background: var(--surface-solid);
  border-radius: 14px;
  padding: 18px;
}
.section-title {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  margin-bottom: 18px;
}
.section-title h3 {
  font-size: 13px;
  margin: 0;
}
.section-meta {
  font-size: 10px;
  color: var(--subtle);
}
.text-button {
  font-size: 11px;
  color: var(--accent);
  border: 0;
  background: transparent;
  padding: 2px;
}
.detail-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 18px 16px;
  margin: 0;
}
.detail-fields > div {
  min-width: 0;
}
.detail-fields dt {
  color: var(--subtle);
  font-size: 11px;
  margin-bottom: 5px;
}
.detail-fields dd {
  font-size: 12px;
  margin: 0;
  overflow-wrap: anywhere;
}
.detail-empty {
  color: var(--muted);
  font-size: 12px;
  padding: 8px 0;
}
.detail-error {
  color: var(--danger);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.detail-feedback {
  font-size: 12px;
  color: var(--ok);
}
.detail-feedback.failed {
  color: var(--danger);
}
.plugin-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 11px 0;
  border-bottom: 1px solid var(--border);
  font-size: 12px;
}
.plugin-row:last-child {
  border: 0;
}
.plugin-row strong {
  font-weight: 500;
  overflow-wrap: anywhere;
  min-width: 0;
}
.plugin-mark {
  display: grid;
  place-items: center;
  background: var(--surface-raised);
  color: var(--accent);
  width: 28px;
  height: 28px;
  flex-shrink: 0;
  border-radius: 8px;
  font-size: 11px;
}
.plugin-version {
  margin-left: auto;
  color: var(--muted);
  font: 10px var(--mono);
}
.plugin-state {
  color: var(--ok);
  font-size: 10px;
  white-space: nowrap;
}
.sync-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 0 16px 0 0;
  align-items: flex-start;
  margin: 0;
  border-right: 1px solid var(--border);
  cursor: pointer;
}
.sync-item:last-child {
  border: 0;
}
.sync-item strong {
  display: block;
  font-size: 12px;
  color: var(--text);
  font-weight: 500;
}
.sync-item small {
  display: block;
  font-size: 11px;
  line-height: 1.6;
  margin-top: 5px;
  color: var(--subtle);
}
.sync-item .sync-check {
  appearance: none;
  width: 34px;
  min-width: 34px;
  height: 20px;
  min-height: 0;
  padding: 0;
  border: 0;
  border-radius: 20px;
  background: var(--subtle);
  position: relative;
  cursor: pointer;
  transition: background 0.2s;
}
.sync-check::after {
  content: "";
  position: absolute;
  width: 14px;
  height: 14px;
  top: 3px;
  left: 3px;
  border-radius: 50%;
  background: white;
  transition: transform 0.2s;
}
.sync-item .sync-check:checked {
  background: var(--primary);
}
.sync-check:checked::after {
  transform: translateX(14px);
}
.sync-check:disabled {
  opacity: 0.45;
  cursor: wait;
}
.detail-footer {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  border-top: 1px solid var(--border);
  padding-top: 14px;
  margin-top: auto;
}
.detail-grid {
  margin-bottom: 18px;
}
.detail-footer button {
  font-size: 12px;
}
.detail-top-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 20px;
  margin-bottom: 22px;
  align-items: start;
}
.detail-summary {
  margin: 0;
  gap: 16px;
  padding: 20px;
  border: 1px solid var(--border);
  border-radius: 14px;
  background: var(--surface-solid);
}
.detail-top-grid > :deep(.server-progress) {
  margin: 0;
  min-width: 0;
}
.summary-label {
  font-size: 15px;
}
.detail-stats > div {
  padding: 18px 20px;
}
.detail-stats strong {
  font-size: 34px;
}
.detail-stats span,
.detail-stats small {
  font-size: 14px;
}
.detail-grid {
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) 340px;
  gap: 20px;
  align-items: start;
}
.detail-grid .plugins-section {
  grid-column: 1;
  grid-row: 2;
}
.detail-grid .account-section {
  grid-column: 2;
  grid-row: 2;
}
.detail-grid .card-sync {
  grid-template-columns: 1fr;
  gap: 16px;
}
.detail-grid .sync-item {
  border-right: 0;
  padding: 0;
}
.detail-grid > .progress-section {
  grid-column: 3;
  grid-row: 1/3;
  margin: 0;
  min-width: 0;
}
.detail-section {
  min-width: 0;
  padding: 22px;
}
.section-title h3 {
  font-size: 20px;
  margin: 0;
}
.section-meta,
.text-button {
  font-size: 13px;
}
.section-title {
  gap: 12px;
  margin-bottom: 20px;
}
.detail-fields {
  gap: 22px 18px;
}
.detail-fields dt {
  font-size: 14px;
  color: var(--muted);
  margin-bottom: 8px;
}
.detail-fields dd {
  font-size: 16px;
  line-height: 1.5;
}
.server-context {
  padding: 9px 14px;
  font-size: 14px;
}
.connection-actions button,
.detail-footer button {
  font-size: 14px;
  padding: 10px 16px;
}
.sync-item strong {
  font-size: 16px;
}
.sync-item small {
  font-size: 14px;
}
.plugin-row {
  font-size: 15px;
  padding-block: 15px;
}
.plugin-mark {
  width: 34px;
  height: 34px;
  font-size: 14px;
}
.plugin-version,
.plugin-state {
  font-size: 12px;
}
.detail-empty,
.detail-error,
.detail-feedback {
  font-size: 14px;
}
.detail-editor {
  border: 1px solid var(--accent);
  background: var(--surface-solid);
  border-radius: 14px;
  padding: 22px;
  margin-bottom: 22px;
}
.detail-refresh-warning {
  color: var(--muted);
  font-size: 14px;
  line-height: 1.6;
}
.detail-editor fieldset {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 18px;
  margin: 0;
  padding: 0;
  border: 0;
  min-width: 0;
}
.detail-editor label {
  display: grid;
  gap: 8px;
  font-size: 14px;
  min-width: 0;
  color: var(--muted);
}
.detail-editor input,
.detail-editor select {
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  font-size: 16px;
  padding: 11px 12px;
}
.editor-actions {
  display: flex;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 10px;
  grid-column: 1/-1;
}
.detail-editor .detail-error {
  grid-column: 1/-1;
}
@media (max-width: 1050px) {
  .detail-top-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .server-details .detail-grid > .progress-section {
    grid-column: 2;
    grid-row: 1/3;
  }
  .detail-editor fieldset {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .server-details .detail-grid > .detail-section {
    grid-column: auto;
    grid-row: auto;
  }
  .server-details .account-section {
    grid-column: 1/-1;
  }
  .server-details .card-sync {
    grid-template-columns: 1fr;
  }
  .detail-grid {
    grid-template-columns: 1fr 1fr;
  }
  .overview-section {
    grid-column: 1;
    grid-row: 1;
  }
  .connection-section {
    grid-column: 1;
    grid-row: 2;
  }
  .plugins-section {
    grid-column: 2;
    grid-row: 1 / 3;
  }
  .account-section {
    grid-column: 1 / -1;
    grid-row: 3;
  }
  .detail-summary {
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
  }
  .detail-actions {
    max-width: none;
    justify-content: flex-start;
  }
}
@media (max-width: 680px) {
  .detail-top-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .detail-editor fieldset {
    grid-template-columns: minmax(0, 1fr);
  }
  .server-details .detail-grid > .detail-section {
    grid-column: 1;
    grid-row: auto;
  }
  .server-details .detail-grid > .progress-section {
    grid-column: 1;
    grid-row: auto;
  }
  .detail-grid {
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
  }
  .detail-section {
    grid-column: 1;
    grid-row: auto;
    padding: 16px;
  }
  .overview-section {
    order: 0;
  }
  .connection-section {
    order: 1;
  }
  .account-section {
    order: 2;
  }
  .plugins-section {
    order: 3;
  }
  .card-sync {
    grid-template-columns: minmax(0, 1fr);
    gap: 0;
  }
  .sync-item {
    align-items: center;
    padding: 12px 0;
    border-right: 0;
    border-bottom: 1px solid var(--border);
  }
  .sync-item:first-child {
    padding-top: 0;
  }
  .sync-item:last-child {
    padding-bottom: 0;
  }
  .detail-summary {
    margin-bottom: 14px;
  }
  .detail-intro {
    flex-wrap: wrap;
  }
  .detail-actions {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .detail-actions button {
    padding-inline: 8px;
  }
}
@media (max-width: 480px) {
  .detail-stats {
    gap: 6px;
  }
  .detail-stats > div {
    padding: 12px 9px;
  }
  .detail-stats strong {
    font-size: 22px;
  }
  .detail-fields {
    gap: 16px;
  }
  .section-meta {
    font-size: 9px;
  }
}
.endpoint-edit-label { font-size:11px;color:var(--accent);border-left:1px solid var(--border);padding-left:8px;white-space:nowrap; }
</style>
