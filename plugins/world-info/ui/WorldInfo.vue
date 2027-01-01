<script setup>
import { computed, inject, ref, watch, onUnmounted, nextTick } from "vue";
import { routeLocationKey } from "vue-router";
import { useHost, useResource, useDirtyGuard, UiModal } from "@tsweb/client";
import WorldIcon from "./WorldIcon.vue";
import WorldOverview from "./WorldOverview.vue";
import WorldParameters from "./WorldParameters.vue";
import NpcSpawner from "./NpcSpawner.vue";
import {
  fieldError,
  fieldLabel,
  changes,
  reconcile,
  parameterGroup,
  bossKeys,
  eventKeys,
} from "./model.js";
const page = ref(null),
  overview = ref(null),
  query = ref("");
// Wait for the asynchronous world read. Reloading or revisiting the overview
// within this page should not take focus away from the user's controls.
const route = inject(routeLocationKey, null);
if (route?.query.section === "bosses") {
  watch(overview, (view) => {
    if (route.query.section === "bosses") view?.focusBossJournal();
  }, { flush: "post", once: true });
}
const discarded = ref(null);
const reviewing = ref(false),
  readTime = ref("");
const host = useHost();
const workspaceMode = ref("overview"),
  spawnBusy = ref(false);
const snapshot = ref(null),
  draft = ref({}),
  category = ref("");
const saving = ref(false),
  errors = ref({}),
  message = ref(""),
  saveError = ref(""),
  uncertain = ref(false);
const confirming = ref(false);
let generation = 0,
  alive = true,
  controller;
const pending = computed(() =>
  changes(snapshot.value?.fields || {}, draft.value, snapshot.value?.meta),
);
const count = computed(() => Object.keys(pending.value).length);
const countInSettings = computed(
  () =>
    Object.keys(pending.value).filter((k) =>
      parameterGroup(k, snapshot.value.meta[k]),
    ).length,
);
const validation = computed(() => {
  const problems = {};
  for (const [key, value] of Object.entries(pending.value)) {
    const error = fieldError(key, value, snapshot.value.meta[key]);
    if (error) problems[key] = error;
  }
  return problems;
});
const invalid = computed(() => Object.keys(validation.value)[0]);
async function locate(key, npc) {
  reviewing.value = false;
  const group = parameterGroup(key, snapshot.value.meta[key]);
  if (group) navigate(group);
  else workspaceMode.value = "overview";
  await nextTick();
  const target = group
    ? page.value?.querySelector("#world-" + key)
    : await overview.value?.editorFor(key, npc);
  target?.scrollIntoView?.({ block: "center", inline: "nearest" });
  target?.focus({ preventScroll: true });
}
const dangerKeys = computed(() =>
  Object.keys(pending.value).filter(
    (k) =>
      snapshot.value.meta[k].danger ||
      [
        "hardMode",
        "worldId",
        "uuid",
        "moonPhase",
        "moonType",
        "worldSurface",
        "rockLayer",
      ].includes(k),
  ),
);
function cancel() {
  generation++;
  controller?.abort();
  saving.value = false;
  confirming.value = false;
  reviewing.value = false;
}
const { loading, error, refresh } = useResource(
  async (signal) => {
    cancel();
    if (!host.state.serverId) return null;
    const value = await host.api("/api/world-info/status", { signal });
    if (signal.aborted || !alive) return;
    clearWorld();
    snapshot.value = value;
    markRead();
    draft.value = { ...value.fields };
    return value;
  },
  { server: true },
);
function clearWorld() {
  snapshot.value = null;
  draft.value = {};
  discarded.value = null;
  query.value = "";
  errors.value = {};
  message.value = saveError.value = "";
  uncertain.value = false;
}
watch(
  () => host.state.serverId,
  () => {
    cancel();
    clearWorld();
    category.value = "";
  },
  { flush: "sync" },
);
onUnmounted(() => {
  alive = false;
  cancel();
});
useDirtyGuard(() => count.value > 0 || spawnBusy.value);
function markRead() {
  readTime.value = new Date().toLocaleTimeString("zh-CN", { hour12: false });
}
function revert(key) {
  if (saving.value) return;
  draft.value[key] = snapshot.value.fields[key];
  delete errors.value[key];
  message.value = "";
  if (!count.value) reviewing.value = false;
}
function reset() {
  discarded.value = { draft: draft.value, errors: errors.value };
  draft.value = { ...snapshot.value.fields };
  errors.value = {};
  message.value = "";
}
function recover() {
  if (!discarded.value || saving.value) return;
  draft.value = discarded.value.draft;
  errors.value = discarded.value.errors;
  discarded.value = null;
}
async function reload() {
  if (count.value && !confirm("重新读取成功后会清空当前草稿，是否继续？"))
    return;
  await refresh();
}
function requestApply() {
  if (!count.value || invalid.value || saving.value || uncertain.value) return;
  if (dangerKeys.value.length) confirming.value = true;
  else save();
}
async function save() {
  if (saving.value || uncertain.value || !count.value || invalid.value) return;
  confirming.value = false;
  saving.value = true;
  saveError.value = "";
  message.value = "";
  const current = ++generation,
    serverId = host.state.serverId;
  const fields = { ...pending.value },
    previous = { ...draft.value };
  const expected = Object.fromEntries(
    Object.keys(fields).map((k) => [k, snapshot.value.fields[k]]),
  );
  controller = new AbortController();
  try {
    const value = await host.api("/api/world-info/apply", {
      method: "POST",
      signal: controller.signal,
      json: { fields, expected, worldToken: snapshot.value.worldToken },
    });
    if (!alive || current !== generation || host.state.serverId !== serverId)
      return;
    snapshot.value = value.snapshot;
    markRead();
    draft.value = reconcile(value.snapshot, previous, value.results);
    errors.value = Object.fromEntries(
      Object.entries(value.results).filter(([, v]) => v !== "ok"),
    );
    message.value =
      `已应用 ${value.applied} 项修改` +
      (Object.keys(errors.value).length
        ? "，失败项已保留，请核对后重试。"
        : "，已同步在线玩家。");
  } catch (err) {
    if (
      alive &&
      current === generation &&
      host.state.serverId === serverId &&
      err.name !== "AbortError"
    ) {
      uncertain.value = true;
      saveError.value = err.message + "。草稿已保留，请重新读取核对后再提交。";
    }
  } finally {
    if (current === generation) saving.value = false;
  }
}
function displayValue(key, value) {
  if (value === "" || value == null) return "（空）";
  if (Object.values(bossKeys).includes(key) && key !== "hardMode")
    return value ? "已击败" : "未击败";
  if (Object.values(eventKeys).includes(key) && key !== "eclipse")
    return value ? "已完成" : "未完成";
  return typeof value === "boolean"
    ? value
      ? "开启"
      : "关闭"
    : (snapshot.value.meta[key]?.options?.[value] ?? value);
}
function editField(key, value) {
  if (
    saving.value ||
    !snapshot.value.meta[key] ||
    snapshot.value.meta[key].readonly
  )
    return;
  discarded.value = null;
  draft.value[key] = value;
  delete errors.value[key];
  message.value = "";
}
function navigate(id) {
  query.value = "";
  category.value = id;
  workspaceMode.value = "world";
}
</script>
<template>
  <div ref="page" class="world-page">
    <header class="page-heading">
      <h1 v-if="!snapshot">世界信息</h1>
      <nav v-if="snapshot" class="workspace-modes" aria-label="世界管理工作区">
        <button
          :aria-pressed="workspaceMode === 'overview'"
          :disabled="spawnBusy"
          @click="workspaceMode = 'overview'"
        >
          <WorldIcon name="basic" />世界总览<span
            v-if="count - countInSettings"
            >{{ count - countInSettings }}</span
          >
        </button>
        <button
          :aria-pressed="workspaceMode === 'world'"
          :disabled="spawnBusy"
          @click="workspaceMode = 'world'"
        >
          <WorldIcon name="settings" />世界参数<span v-if="countInSettings">{{
            countInSettings
          }}</span>
        </button>
        <button
          :aria-pressed="workspaceMode === 'generator'"
          :disabled="saving"
          @click="workspaceMode = 'generator'"
        >
          <WorldIcon name="npc" />NPC 生成器
        </button>
      </nav>
      <span class="timestamp" v-if="snapshot">{{ readTime }} 读取</span>
      <button
        class="button reload"
        aria-label="重新读取"
        :disabled="loading || saving || spawnBusy || !host.state.serverId"
        @click="reload"
      >
        <WorldIcon name="refresh" /><span>重新读取</span>
      </button>
    </header>
    <div v-if="!host.state.serverId" class="empty">请先选择一台服务器。</div>
    <div v-else-if="loading" class="empty" role="status">正在读取世界信息…</div>
    <div v-else-if="error && !snapshot" class="notice error" role="alert">
      {{ error }} <button class="button" @click="refresh">重试</button>
    </div>
    <template v-else-if="snapshot">
      <div v-if="error" class="notice error" role="alert">
        重新读取失败，已保留上次数据和草稿。{{ error }}
      </div>
      <NpcSpawner
        v-if="workspaceMode === 'generator'"
        @busy="spawnBusy = $event"
      />
      <template v-else>
        <WorldOverview
          ref="overview"
          v-if="workspaceMode === 'overview'"
          :snapshot="snapshot"
          :draft="draft"
          :pending="pending"
          :saving="saving"
          @navigate="navigate"
          @edit="editField"
        />
        <WorldParameters
          v-model:query="query"
          @locate="locate"
          v-else
          v-model:category="category"
          :snapshot="snapshot"
          :draft="draft"
          :pending="pending"
          :saving="saving"
          :errors="{ ...errors, ...validation }"
          @edit="editField"
        />
        <div v-if="message" class="notice" role="status">{{ message }}</div>
        <div v-if="saveError" class="notice error" role="alert">
          {{ saveError }}
        </div>
        <div
          v-if="Object.keys(errors).length"
          class="notice error"
          role="alert"
        >
          <div v-for="(value, key) in errors" :key="key">
            <button class="issue" @click="locate(key)">
              {{ snapshot.meta[key]?.label || key }} · {{ value }}
              <WorldIcon name="right" />
            </button>
          </div>
        </div>

        <div v-if="discarded" class="restore" role="status">
          <WorldIcon name="undo" />已撤销本次修改<button @click="recover">
            恢复草稿</button
          ><button
            class="dismiss"
            aria-label="关闭恢复提示"
            @click="discarded = null"
          >
            ×
          </button>
        </div>
        <footer v-if="count || (uncertain && !discarded)" class="apply-bar">
          <button
            v-if="count"
            class="review-link"
            @click="reviewing = true"
            :disabled="saving"
          >
            <strong>{{ count }}</strong> 项待应用 <WorldIcon name="right" />
          </button>
          <span v-else class="synced"
            ><WorldIcon :name="uncertain ? 'info' : 'check'" />{{
              uncertain ? "请重新读取" : "暂无更改"
            }}</span
          >
          <button v-if="invalid" class="invalid issue" @click="locate(invalid)">
            {{ fieldLabel(invalid, snapshot.meta[invalid]) }} ·
            {{ validation[invalid] }}<WorldIcon name="right" />
          </button>
          <div>
            <button class="button" :disabled="!count || saving" @click="reset">
              <WorldIcon name="undo" />撤销更改
            </button>
            <button
              class="button primary"
              :disabled="!count || saving || invalid || uncertain"
              @click="requestApply"
            >
              <WorldIcon name="check" />{{ saving ? "正在应用…" : "应用更改" }}
            </button>
          </div>
        </footer>
      </template></template
    >
    <UiModal
      v-if="(reviewing || confirming) && snapshot"
      :title="confirming ? '确认世界修改' : '待应用的修改'"
      @close="reviewing = confirming = false"
    >
      <p class="modal-hint">
        {{ snapshot.fields.name }} · 共 {{ count }} 项修改{{
          confirming
            ? "，应用后将立即影响游戏世界。"
            : "，撤销单项不会影响其他草稿。"
        }}
      </p>
      <ul class="review">
        <li v-for="(_, key) in pending" :key="key">
          <div>
            <button
              v-if="reviewing"
              class="locate"
              :aria-label="'定位' + snapshot.meta[key].label"
              @click="locate(key)"
            >
              {{ snapshot.meta[key].label }}<WorldIcon name="right" />
            </button>
            <strong v-else>{{ snapshot.meta[key].label }}</strong>
            <small v-if="dangerKeys.includes(key)">谨慎修改</small>
            <div class="comparison">
              <del>{{ displayValue(key, snapshot.fields[key]) }}</del>
              →
              <b>{{ displayValue(key, draft[key]) }}</b>
              <div class="invalid" v-if="validation[key]">
                {{ validation[key] }}
              </div>
            </div>
          </div>
          <button
            v-if="reviewing"
            class="button"
            :aria-label="'撤销' + snapshot.meta[key].label"
            @click="revert(key)"
          >
            撤销
          </button>
        </li>
      </ul>
      <p v-if="Object.hasOwn(pending, 'hardMode')" class="danger-note">
        开启困难模式会启动地形转换；关闭开关不会恢复原地形。
      </p>
      <p
        v-if="
          Object.hasOwn(pending, 'moonType') ||
          Object.hasOwn(pending, 'moonPhase')
        "
        class="danger-note"
      >
        修改月亮会切换至夜晚并将时间归零。
      </p>

      <div class="modal-actions">
        <button class="button" @click="reviewing = confirming = false">
          {{ confirming ? "返回检查" : "继续编辑" }}
        </button>
        <button v-if="confirming" class="button primary" @click="save">
          确认应用 {{ count }} 项
        </button>
        <button
          v-else
          class="button primary"
          :disabled="invalid || uncertain || saving"
          @click="
            reviewing = false;
            requestApply();
          "
        >
          应用更改
        </button>
      </div>
    </UiModal>
  </div>
</template>
<style scoped>
.world-page {
  container: world / inline-size;
  display: flex;
  flex-direction: column;
  gap: clamp(10px, 1.8vh, 18px);
  flex: 1;
  min-height: 0;
  width: 100%;
  max-width: 1380px;
  margin: 0 auto;
  color: var(--text);
}
.world-page > :not(.workbench):not(.spawner):not(.overview) {
  flex-shrink: 0;
}
.page-heading,
.workspace-modes,
.button,
.workspace-modes button,
.apply-bar,
.apply-bar > div,
.review-link,
.synced,
.review li,
.modal-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
h1,
h2,
p {
  margin: 0;
}
h1 {
  font-size: 22px;
  letter-spacing: 0.2px;
  margin-right: 12px;
}
h2 {
  font-size: 16px;
}
p {
  color: var(--muted);
  font-size: 13px;
  line-height: 1.7;
}
.timestamp {
  margin-left: auto;
  color: var(--subtle);
  font-size: 12px;
}
.button {
  background: var(--surface-solid);
  font-size: 13px;
  justify-content: center;
  white-space: nowrap;
  min-height: 36px;
  padding: 7px 14px;
}
.button svg {
  width: 16px;
  height: 16px;
}
.button.primary {
  background: var(--gradient-primary);
  color: white;
}
.page-heading h1 + .reload {
  margin-left: auto;
}
.page-heading {
  border-bottom: 1px solid var(--border);
  padding-bottom: 10px;
}
.workspace-modes {
  gap: clamp(18px, 2.4cqw, 36px);
}
.workspace-modes button,
.review-link {
  border: 0;
  background: transparent;
  color: var(--muted);
  font-size: 13px;
}
.workspace-modes button {
  position: relative;
  padding: 6px 0;
  white-space: nowrap;
  font-size: 15px;
  border-radius: 0;
}
.workspace-modes svg {
  width: 16px;
}
.workspace-modes button:hover:not(:disabled) {
  background: transparent;
  color: var(--accent);
}
.workspace-modes button[aria-pressed="true"] {
  color: var(--text);
  font-weight: 650;
}
.workspace-modes button[aria-pressed="true"]:after {
  content: "";
  position: absolute;
  inset: auto 0 -11px;
  height: 3px;
  background: var(--accent);
  border-radius: 4px;
}
.workspace-modes span {
  background: var(--primary);
  color: white;
  padding: 0 5px;
  border-radius: 12px;
  font-size: 11px;
}
.apply-bar {
  justify-content: space-between;
  font-size: 13px;
  min-height: 38px;
}
.apply-bar > div {
  margin-left: auto;
}
.synced {
  color: var(--muted);
}
.synced svg {
  color: var(--ok);
}
.review-link {
  color: var(--accent);
  padding: 6px 0;
  gap: 4px;
}
.review-link strong {
  font-size: 15px;
}
.notice {
  padding: 8px 12px;
  border-radius: 8px;
  color: var(--ok);
  background: var(--surface-raised);
  overflow-wrap: anywhere;
  max-height: 12vh;
  overflow: auto;
}
.notice.error,
.invalid {
  color: var(--danger);
}
.empty {
  grid-column: 1/-1;
  text-align: center;
  color: var(--muted);
  padding: 36px 12px;
}
.modal-hint,
.danger-note {
  margin: 12px 0;
  overflow-wrap: anywhere;
}
.danger-note {
  color: var(--warn);
  background: color-mix(in srgb, var(--warn) 8%, transparent);
  padding: 12px;
  border-radius: 8px;
}
.modal-actions {
  justify-content: flex-end;
  margin-top: 20px;
}
.review {
  list-style: none;
  padding: 0;
  max-height: 40vh;
  overflow: auto;
}
.review li {
  justify-content: space-between;
  padding: 12px 0;
  border-bottom: 1px solid var(--border);
  overflow-wrap: anywhere;
}
.review small {
  margin-left: 8px;
  color: var(--warn);
}
.review button {
  flex-shrink: 0;
}
.comparison {
  margin-top: 4px;
  color: var(--muted);
}
.comparison b {
  color: var(--accent);
}
@container world (max-width:650px) {
  .timestamp,
  .page-heading h1,
  .apply-bar .button svg,
  .review-link svg {
    display: none;
  }
  .page-heading {
    justify-content: space-between;
  }
  .button {
    padding: 6px 10px;
    font-size: 12px;
    gap: 5px;
  }
  .apply-bar {
    gap: 4px;
    font-size: 12px;
    flex-wrap: wrap;
  }
  .invalid {
    order: -1;
    width: 100%;
  }
  .review-link {
    font-size: 12px;
  }
}
@container world (max-width:370px) {
  .synced svg {
    display: none;
  }
  .button {
    padding: 6px 8px;
  }
}
@container world (max-width:650px) {
  .workspace-modes {
    gap: clamp(10px, 4cqw, 22px);
  }
  .workspace-modes button {
    font-size: clamp(11px, 3.6cqw, 13px);
    gap: 4px;
  }
  .workspace-modes svg,
  .reload span {
    display: none;
  }
  .reload {
    padding: 6px;
    width: 34px;
    min-height: 32px;
  }
}
@media (max-height: 680px) {
  .world-page {
    gap: 8px;
  }
}
@media (max-height: 470px) {
  .world-page {
    overflow-y: auto;
  }
  .workbench,
  .world-page > .spawner {
    min-height: 300px;
  }
}
.restore {
  display: flex;
  gap: 10px;
  align-items: center;
  font-size: 13px;
  color: var(--muted);
  padding: 6px 10px;
  border-radius: 10px;
  background: var(--surface-solid);
}
.restore button,
.review .locate,
.issue {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 4px 0;
  background: transparent;
  border: 0;
  color: var(--accent);
  font-size: 13px;
  text-align: left;
  overflow-wrap: anywhere;
}
.restore .dismiss {
  margin-left: auto;
  color: var(--muted);
  font-size: 18px;
  padding: 0 6px;
}
.review .locate {
  font-weight: 600;
  font-size: 14px;
}
.review .locate svg,
.issue svg {
  flex: none;
  width: 14px;
}
.issue {
  color: var(--danger);
  font-size: 12px;
}
.issue:hover,
.locate:hover,
.restore button:hover {
  text-decoration: underline;
}
.world-page :deep([id^="world-"]:focus),
.world-page :deep(.portrait:focus),
.world-page :deep(.phases button:focus) {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
@container world (max-width:850px) {
  .apply-bar:has(.invalid) {
    flex-wrap: wrap;
  }
  .apply-bar .invalid {
    order: -1;
    width: 100%;
  }
}
</style>
