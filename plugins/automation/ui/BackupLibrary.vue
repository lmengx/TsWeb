<script setup>
import { computed, ref, watch, onBeforeUnmount } from "vue";
import { useHost, UiModal } from "@tsweb/client";
import WorldScene from "./WorldScene.vue";
import Glyph from "./AutomationIcon.vue";
import NavIcon from "../../../client/ui/NavIcon.vue";
import { destination } from "./backup-policy.js";
const host = useHost(),
  server = computed(() => host.state.serverId);
defineProps({ names: { type: Object, required: true }, servers: { type: Array, required: true } });
const emit = defineEmits(["tasks", "busy", "cloud", "submitted"]);
const library = ref(null),
  dialog = ref(null);
const busy = ref(""),
  error = ref(""),
  message = ref(""),
  query = ref(""),
  onlyPinned = ref(false);
watch(busy, value => emit("busy", !!value), { flush: "sync" });
onBeforeUnmount(() => emit("busy", false));
const rows = computed(() => library.value?.items || []);
const filtered = computed(() =>
  rows.value.filter(
    (r) =>
      (!onlyPinned.value || r.protected) &&
      [r.world, r.key, r.path]
        .join(" ")
        .toLowerCase()
        .includes(query.value.trim().toLowerCase()),
  ),
);
const total = computed(() =>
  rows.value.reduce((n, r) => n + (r.bytes ?? 0), 0),
);
function size(n) {
  if (n == null) return "大小未知";
  return n >= 1073741824
    ? (n / 1073741824).toFixed(2) + " GiB"
    : (n / 1048576).toFixed(1) + " MiB";
}
const expanded = ref("");
function stamp(ms) {
  const d = new Date(ms);
  const two = (n) => String(n).padStart(2, "0");
  return (
    [d.getFullYear(), two(d.getMonth() + 1), two(d.getDate())].join(".") +
    "  " +
    two(d.getHours()) +
    ":" +
    two(d.getMinutes())
  );
}
const date = (ms) => new Date(ms).toLocaleString("zh-CN", { hour12: false });
const kinds = { reset: "开档前", backup: "整服备份", rollback: "恢复前" };
function request(endpoint, options = {}, id = server.value) {
  const url = "/api/automation/" + endpoint;
  const headers = { ...options.headers, "x-server-id": id };
  if (!options.method) return host.api(url, { headers });
  return host.api(url, { method: "POST", headers, json: options.json });
}
const post = (endpoint, json) => request(endpoint, { method: "POST", json });
const storage = (action, body = {}) => post("storage", { action, ...body });
watch(message, (value, _, cleanup) => {
  if (!value) return;
  const timer = setTimeout(() => {
    message.value = "";
  }, 4200);
  cleanup(() => clearTimeout(timer));
});
let epoch = 0;
async function run(label, work) {
  if (busy.value) return;
  const current = epoch;
  busy.value = label;
  error.value = message.value = "";
  try {
    await work(() => current === epoch);
  } catch (e) {
    if (current === epoch) error.value = e.message;
  } finally {
    if (current === epoch) busy.value = "";
  }
}
async function list(active) {
  const result = await storage("list");
  if (active()) library.value = result;
}
function reload(note = "") {
  return run("读取中", async (active) => {
    await list(active);
    if (active()) message.value = note;
  });
}
watch(
  server,
  (id) => {
    epoch++;
    expanded.value = "";
    library.value = dialog.value = null;
    onlyPinned.value = false;
    busy.value = query.value = error.value = message.value = "";
    if (id) reload();
  },
  { immediate: true },
);
onBeforeUnmount(() => epoch++);
defineExpose({ reload });
function manage(action, row) {
  return run(
    action === "verify"
      ? "正在校验"
      : action === "delete"
        ? "正在删除"
        : "正在保存",
    async (active) => {
      try {
        await storage(action, {
          key: row.key,
          revision: library.value.revision,
          protected: !row.protected,
          confirm: action === "delete" ? row.key : undefined,
        });
      } catch (e) {
        if (active() && (action === "verify" || action === "delete")) {
          if (action === "delete") dialog.value = null;
          try {
            await list(active);
          } catch {
            if (active()) library.value = null;
          }
        }
        throw e;
      }
      if (!active()) return;
      dialog.value = null;
      message.value =
        action === "verify"
          ? "完整性校验通过"
          : action === "delete"
            ? "已删除备份"
            : row.protected
              ? "已取消保护"
              : row.members > 1
                ? "已保护本服备份，其他成员需分别保护"
                : "已保护，自动清理将跳过此备份";
      await list(active);
    },
  );
}
function preview(row) {
  return run("恢复预检中", async (active) => {
    const plan = await post("preview", {
      kind: "rollback",
      prior: row.key,
      notice: 60,
    });
    if (active())
      dialog.value = { action: "restore", row, plan, title: "确认恢复备份" };
  });
}
function restore() {
  return run("正在提交", async (active) => {
    const job = await post("submit", { token: dialog.value.plan.token, due: null });
    if (active()) {
      dialog.value = null;
      emit("submitted", job);
    }
  });
}
function close() {
  if (!busy.value) {
    dialog.value = null;
    error.value = "";
  }
}
</script>
<template>
  <section class="workbench library" aria-label="备份库">
    <header class="mast">
      <h2>本地备份</h2>
      <div class="page-actions">
        <button
          class="refresh"
          :disabled="!!busy"
          @click="reload()"
          aria-label="刷新备份列表"
          title="刷新"
        >
          <NavIcon name="refresh" />
        </button>
      </div>
    </header>
    <p v-if="error && !dialog" class="feedback err" role="alert">{{ error }}</p>
    <p
      v-if="!dialog && (busy || message)"
      class="feedback"
      :class="{ waiting: busy }"
      role="status"
    >
      {{ busy || message }}
    </p>

    <section v-if="library" class="overview">
      <div v-if="library" class="vault">
        <WorldScene />
        <div class="vault-content">
          <span class="caption"
            ><NavIcon name="layers" />备份总量{{
              rows.some((r) => r.bytes == null) ? " · 仅统计已知大小" : ""
            }}</span
          >
          <div class="amount">
            <strong>{{ size(total).split(" ")[0] }}</strong
            ><span>{{ size(total).split(" ")[1] }}</span>
            <span class="totals"
              >{{ rows.length }} 份备份 <i />
              {{ rows.filter((r) => r.protected).length }} 份受保护</span
            >
          </div>
          <details class="location">
            <summary :title="library.folder">
              <Glyph name="folder" /><span>{{ library.folder }}</span
              ><Glyph name="down" />
            </summary>
            <div>{{ library.folder }}</div>
          </details>
        </div>
      </div>
      <div class="panel runtime">
        <div class="runtime-header">
          <span class="symbol"><NavIcon name="clock" /></span>
          <h2>最近备份</h2>
          <span v-if="rows[0]?.verified && !rows[0]?.failed" class="indicator ready"><i />已校验</span>
        </div>
        <div class="last-backup">
          <strong>{{ rows.length ? stamp(rows[0].created) : "暂无备份" }}</strong>
        </div>
        <div class="last-world">
          <span>{{ rows[0]?.world || names[server] }}</span>
        </div>
      </div>
    </section>
    <section v-if="library" class="panel records">
      <div class="history-tools">
        <div class="heading">
          <h2>历史备份</h2>
          <small>{{
            library.keep
              ? "保留最近 " + library.keep + " 份，跳过受保护项"
              : "保留全部"
          }}</small>
        </div>
        <label class="searchbox"
          ><NavIcon name="search" /><input
            v-model="query"
            type="search"
            aria-label="搜索备份"
            placeholder="搜索世界或编号"
            title="支持世界、路径或编号"
        /></label>
        <button
          class="pinned-filter"
          :aria-pressed="onlyPinned"
          @click="onlyPinned = !onlyPinned"
        >
          <NavIcon name="shield" />仅受保护
        </button>
      </div>
      <div v-if="!filtered.length" class="empty">
        <NavIcon :name="rows.length ? 'search' : 'box'" />
        {{ rows.length ? "没有匹配的备份" : "暂无备份" }}
        <button
          v-if="rows.length"
          @click="
            query = '';
            onlyPinned = false;
          "
        >
          清除筛选
        </button>
        <button v-else class="library-link" @click="emit('tasks')"
          >新建任务 <NavIcon name="arrow-right"
        /></button>
      </div>
      <div v-else class="record-grid column-labels" aria-hidden="true">
        <span>世界 / 类型</span><span>创建时间</span><span>大小</span
        ><span>校验状态</span><span>操作</span>
      </div>
      <article v-for="row in filtered" :key="row.key" class="backup-row">
        <div class="record-grid">
          <button
            class="identity"
            :aria-expanded="expanded === row.key"
            :aria-controls="'detail-' + row.key"
            @click="expanded = expanded === row.key ? '' : row.key"
          >
            <span class="symbol" :class="row.kind"><Glyph name="world" /></span>
            <span class="world">
              <span class="row-name"
                ><strong :title="row.world">{{
                  row.world || "历史备份"
                }}</strong>
                <span
                  v-if="row.protected"
                  class="pin"
                  title="已保护"
                  aria-label="已保护"
                  ><Glyph name="verify" /></span
              ></span>
              <small
                >{{ kinds[row.kind] || "本机备份"
                }}<template v-if="row.members > 1">
                  · 联合 {{ row.members }} 服</template
                ></small
              >
            </span>
            <span class="fold">{{ expanded === row.key ? "收起" : "详情" }}</span>
          </button>
          <time
            :datetime="new Date(row.created).toISOString()"
            :title="date(row.created)"
            >{{ stamp(row.created) }}</time
          >
          <span class="volume">{{ size(row.bytes) }}</span>
          <span v-if="row.unavailable || row.failed" class="health err">{{
            row.failed ? "校验失败" : "不可用"
          }}</span>
          <span
            v-else-if="row.verified"
            class="health completed"
            :title="date(row.verified)"
            ><Glyph name="check" />已校验</span
          >
          <span v-else class="health">未手动校验</span>
          <div class="actions">
            <button
              class="verify"
              title="检查文件是否缺失或损坏，不会停服"
              :disabled="!!busy || row.unavailable"
              @click="manage('verify', row)"
            >
              校验
            </button>
            <button
              class="protect"
              :aria-pressed="row.protected"
              :disabled="!!busy || row.unavailable"
              @click="manage('protect', row)"
            >
              {{ row.protected ? "取消保护" : "保护" }}
            </button>
            <button
              v-if="row.restorable"
              class="restore"
              :disabled="!!busy"
              @click="preview(row)"
            >
              <Glyph name="restore" />恢复
            </button>
            <button
              v-if="row.members === 1"
              class="remove"
              :disabled="
                !!busy || row.protected || row.unavailable || row.failed
              "
              :title="row.protected ? '请先取消保护' : '删除备份'"
              aria-label="删除备份"
              @click="dialog = { action: 'delete', title: '删除备份', row }"
            >
              <Glyph name="trash" />
            </button>
          </div>
        </div>
        <dl
          v-show="expanded === row.key"
          :id="'detail-' + row.key"
          class="detail"
        >
          <dt>存储位置</dt>
          <dd>{{ row.path }}</dd>
          <dt>备份编号</dt>
          <dd>{{ row.key }}</dd>
          <template v-if="!row.unavailable && !row.failed">
            <dt>异地备份</dt>
            <dd><button :disabled="!!busy" @click="emit('cloud', row.key)"><Glyph name="cloud" />在 Cloudflare R2 中上传</button></dd>
          </template>
          <template v-if="row.files != null"
            ><dt>文件数量</dt>
            <dd>{{ row.files }} 个文件</dd></template
          >
          <template v-if="row.verified"
            ><dt>上次校验</dt>
            <dd>{{ date(row.verified) }}</dd></template
          >
        </dl>
      </article>
    </section>
    <UiModal
      v-if="dialog"
      :title="dialog.title"
      :close-on-backdrop="false"
      @close="close"
    >
      <div data-automation class="review library-dialog">
        <template v-if="dialog.action === 'delete'">
          <strong
            >{{ dialog.row.world }} · {{ date(dialog.row.created) }}</strong
          >
          <p>{{ dialog.row.path }}</p>
          <p class="err">将永久删除这份备份，无法撤销。</p>
        </template>
        <template v-else>
          <strong
            >{{ date(dialog.row.created) }} ·
            {{ dialog.plan.targets.length }} 台服务器</strong
          >
          <p>广播 60 秒后停服，先备份当前服，再恢复所选的整服备份。</p>
          <article v-for="t in dialog.plan.targets" :key="t.id">
            <strong>{{ names[t.id] || t.id }}</strong>
            <p>{{ t.old }} → {{ t.world }}</p>
            <small>预计新增 {{ size(t.bytes) }} · {{ t.storage?.folder }}</small>
            <small>Cloudflare R2 · {{ destination(servers.find(s => s.id === t.id)?.cloud, 'rollback') }}</small>
          </article>
          <p v-if="dialog.plan.groups?.length">
            涉及共享组 {{ dialog.plan.groups.join("、") }}
          </p>
        </template>
        <p v-if="error" class="err" role="alert">{{ error }}</p>
        <div class="modal-actions">
          <button :disabled="!!busy" @click="close">取消</button>
          <button
            v-if="dialog.action === 'delete'"
            class="primary destructive"
            :disabled="!!busy"
            @click="manage('delete', dialog.row)"
          >
            {{ busy || "永久删除" }}
          </button>
          <button v-else class="primary" :disabled="!!busy" @click="restore">
            {{ busy || "确认恢复" }}
          </button>
        </div>
      </div>
    </UiModal>
  </section>
</template>
<style scoped src="./workbench.css"></style>
<style scoped>
.overview {
  display: grid;
  grid-template-columns: minmax(0, 1.9fr) minmax(310px, 1fr);
  gap: 18px;
  margin-bottom: 22px;
}
.vault {
  position: relative;
  color: white;
  isolation: isolate;
  overflow: hidden;
  min-width: 0;
  border-radius: 18px;
  background: linear-gradient(115deg, #24254c, #453f82);
}
.vault canvas {
  z-index: -2;
  width: min(88%, 550px);
  mask-image: linear-gradient(90deg, transparent, #0006 32%, black 72%);
}
.vault::before {
  content: "";
  position: absolute;
  inset: 0;
  z-index: -1;
  background:
    linear-gradient(90deg, #1c1a4299, transparent 77%),
    linear-gradient(0deg, #1213338c, transparent 45%);
  border: 1px solid #c6c5ff26;
  border-radius: inherit;
}
.vault-content {
  padding: 24px 28px;
}
.caption,
.amount,
.totals,
.location summary,
.runtime-header,
.last-backup,
.last-world span,
.history-tools,
.heading,
.searchbox,
.row-name,
.actions,
.health,
.pin,
.symbol {
  display: flex;
  align-items: center;
  gap: 8px;
}
.caption {
  font-size: 13px;
  font-weight: 550;
  color: #e3e3ff;
}
.amount {
  margin: 10px 0 17px;
  line-height: 1.22;
  align-items: baseline;
  font-size: 17px;
  font-weight: 550;
}
.amount strong {
  font-size: 39px;
  letter-spacing: -0.04em;
  font-weight: 650;
}
.totals {
  font-size: 13px;
  color: #f5f3ff;
  margin-left: 9px;
  border-left: 1px solid #ffffff45;
  padding-left: 17px;
  text-shadow: 0 1px 3px #100b36;
}
.totals i {
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: currentColor;
}
.location {
  font-size: 12px;
}
.location summary {
  cursor: pointer;
  color: #f2f2ff;
  border-radius: 8px;
  padding: 6px 10px;
  background: #120e343d;
  width: fit-content;
  max-width: 100%;
  border: 1px solid #ffffff24;
}
.location summary:hover {
  background: #17153880;
}
.location summary span,
.row-name strong {
  white-space: nowrap;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.location summary::-webkit-details-marker {
  display: none;
}
.location .nav-icon,
.actions .nav-icon,
.pin .nav-icon {
  width: 15px;
  height: 15px;
}
.location div {
  margin-top: 8px;
  user-select: all;
}
.location[open] summary span {
  display: none;
}
.location[open] summary::before {
  content: "备份目录";
  order: -1;
}
.location[open] summary svg:last-child {
  transform: rotate(180deg);
}
.runtime {
  padding: 21px 24px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 10px;
}
.runtime-header {
  gap: 12px;
}
.symbol {
  height: 39px;
  width: 39px;
  justify-content: center;
  border-radius: 12px;
  color: var(--accent);
  background: var(--tint);
  flex-shrink: 0;
}
.symbol .nav-icon {
  width: 21px;
  height: 21px;
}
.runtime .symbol {
  background: color-mix(in srgb, var(--cyan) 9%, transparent);
  color: var(--cyan);
}
.runtime .indicator {
  margin-left: auto;
}
.last-backup {
  gap: 13px;
}
.last-backup strong {
  overflow-wrap: anywhere;
  font-size: 25px;
  letter-spacing: -0.025em;
  font-weight: 620;
}
.last-backup small {
  color: var(--muted);
  line-height: 1.15;
  padding-left: 12px;
  border-left: 1px solid var(--border);
}
.last-world span {
  overflow-wrap: anywhere;
  font-size: 13px;
  color: var(--muted);
  gap: 6px;
}
.last-world span .nav-icon {
  color: var(--ok);
}
.solo {
  grid-template-columns: 1fr;
}
.solo .runtime {
  flex-direction: row;
  align-items: center;
  justify-content: flex-start;
  gap: 28px;
  flex-wrap: wrap;
}
.solo .runtime-header {
  gap: 14px;
}
.solo .last-world {
  margin-left: auto;
}
.records {
  overflow: hidden;
}
.history-tools {
  padding: 20px 24px;
  gap: 12px;
  flex-wrap: wrap;
}
.heading {
  gap: 12px;
  margin-right: auto;
}
.heading small {
  line-height: 1.25;
  padding-left: 12px;
  border-left: 1px solid var(--border);
}
.searchbox {
  margin: 0;
  background: var(--input);
  border: 1px solid var(--border);
  border-radius: 10px;
  color: var(--subtle);
  padding: 0 12px;
  width: 242px;
  height: 37px;
}
.searchbox:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--tint);
}
.library .searchbox input {
  flex: 1;
  min-width: 0;
  background: transparent;
  border: 0;
  border-radius: 0;
  padding: 0;
  outline: 0;
  box-shadow: none;
  font-size: 13px;
  color: var(--text);
}
.searchbox input::placeholder {
  color: var(--subtle);
}
.library .pinned-filter {
  height: 37px;
  background: transparent;
  color: var(--muted);
  padding: 0 12px;
}
.library .pinned-filter[aria-pressed="true"] {
  color: var(--accent);
  background: var(--tint);
  border-color: color-mix(in srgb, var(--accent) 40%, transparent);
}
.empty {
  padding: 52px 18px 65px;
  border-top: 1px solid var(--line);
}
.record-grid {
  display: grid;
  grid-template-columns:
    minmax(0, 1.6fr) minmax(128px, 1fr) minmax(84px, 0.62fr)
    minmax(93px, 0.65fr) 248px;
  gap: 18px;
  align-items: center;
  padding: 17px 24px;
}
.column-labels {
  font-size: 12px;
  color: var(--muted);
  padding-block: 11px;
  background: color-mix(in srgb, var(--input) 68%, transparent);
  border-top: 1px solid var(--line);
}
.column-labels span:last-child {
  text-align: right;
  padding-right: 10px;
}
.backup-row {
  border-top: 1px solid var(--line);
  transition: background 0.18s;
}
.backup-row:hover,
.backup-row:focus-within {
  background: color-mix(in srgb, var(--accent) 3.5%, transparent);
}
.library button.identity {
  justify-content: flex-start;
  padding: 0;
  border: 0;
  background: transparent;
  gap: 12px;
  font: inherit;
  text-align: left;
  min-width: 0;
  max-width: 100%;
}
.world {
  display: grid;
  min-width: 0;
  gap: 4px;
}
.row-name {
  gap: 6px;
}
.row-name strong {
  font-weight: 610;
  font-size: 14px;
}
.pin {
  color: var(--accent);
}
.fold {
  color: var(--accent);
  background: var(--tint);
  font-size:12px;
  padding:3px 7px;
  border-radius:6px;
  flex:none;
}
.identity:hover .fold,
.identity:hover strong {
  color: var(--accent);
}
.symbol.reset {
  color: var(--cyan);
  background: color-mix(in srgb, var(--cyan) 10%, transparent);
}
.symbol.rollback {
  color: var(--warn);
  background: color-mix(in srgb, var(--warn) 10%, transparent);
}
.volume,
time {
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
.health {
  font-size: 12px;
  color: var(--muted);
  gap: 4px;
  width: fit-content;
}
.health.completed,
.health.err {
  padding: 4px 9px 4px 7px;
  background: color-mix(in srgb, currentColor 9%, transparent);
  border-radius: 7px;
  color: var(--ok);
}
.health .nav-icon {
  width: 14px;
  height: 14px;
  stroke-width: 2;
}
.actions {
  gap: 4px;
  justify-content: flex-end;
  flex-wrap: wrap;
}
.actions button {
  padding: 7px 9px;
  font-size: 13px;
  white-space: nowrap;
  background: none;
  border-color: transparent;
  color: var(--muted);
}
.actions button:hover:enabled {
  background: var(--tint);
  color: var(--accent);
  border-color: transparent;
}
.actions .restore {
  color: var(--accent);
  background: var(--tint);
  margin-inline: 3px;
  gap: 5px;
}
.actions .restore:hover:enabled {
  border-color: var(--accent);
}
.actions .remove {
  padding: 8px;
}
.actions .remove:hover:enabled {
  color: var(--danger);
  background: color-mix(in srgb, var(--danger) 10%, transparent);
}
.detail {
  margin: 0 24px 18px;
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 7px 18px;
  padding: 16px 18px;
  background: var(--input);
  border-radius: 10px;
  font-size: 12px;
}
.detail dt {
  color: var(--muted);
}
.detail dd {
  margin: 0;
  user-select: all;
  min-width: 0;
}
.review button.destructive {
  background: #bd344e;
}
@container (max-width:925px) {
  .record-grid {
    gap: 10px;
    grid-template-columns: minmax(0, 1fr) 130px 84px 85px 236px;
    padding-inline: 18px;
  }
  .overview {
    grid-template-columns: minmax(0, 1.5fr) minmax(254px, 1fr);
    gap: 14px;
  }
  .vault-content,
  .runtime {
    padding: 21px;
  }
  .totals {
    margin-left: 3px;
    padding-left: 10px;
  }
}
@container (min-width:795px) {
  .actions {
    display: grid;
    grid-template-columns: 42px 70px 80px 34px;
    gap: 2px;
  }
  .actions .remove {
    grid-column: 4;
  }
  .actions button {
    padding-inline: 4px;
  }
}
@container (max-width:794.99px) {
  .overview {
    grid-template-columns: 1fr;
    margin-bottom: 15px;
  }
  .runtime,
  .solo .runtime {
    display: grid;
    grid-template-columns: auto auto;
    gap: 10px 14px;
    align-items: center;
    justify-content: space-between;
    padding: 16px 19px;
  }
  .runtime-header {
    grid-row: 1;
    grid-column: 1;
    gap: 10px;
  }
  .runtime .indicator {
    margin-left: 5px;
  }
  .last-backup {
    grid-column: 1;
    grid-row: 2;
    gap: 9px;
  }
  .last-backup strong {
  overflow-wrap: anywhere;
    font-size: 17px;
  }
  .runtime .last-world {
    grid-column: 2;
    grid-row: 1/3;
    justify-self: end;
  }
  .runtime .symbol {
    width: 28px;
    height: 28px;
    border-radius: 8px;
  }
  .runtime .symbol .nav-icon {
    width: 17px;
    height: 17px;
  }
  .history-tools {
    padding: 17px 19px;
  }
  .heading {
    width: 100%;
  }
  .searchbox {
    flex: 1;
    min-width: 0;
  }
  .record-grid {
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 10px 14px;
    padding: 18px 19px 13px;
  }
  .column-labels {
    display: none;
  }
  .health {
    grid-column: 2;
    grid-row: 1;
    justify-self: end;
  }
  .volume {
    justify-self: end;
  }
  .actions {
    grid-column: 1/-1;
    border-top: 1px solid var(--line);
    margin-top: 3px;
    padding-top: 10px;
  }
  .detail {
    margin: 0 16px 16px;
    padding: 12px;
  }
}
@container (max-width:430px) {
  .vault-content {
    padding: 18px;
  }
  .amount {
    flex-wrap: wrap;
    gap: 5px 8px;
    margin: 6px 0 14px;
  }
  .amount strong {
    font-size: 32px;
  }
  .totals {
    width: 100%;
    padding: 0;
    border: none;
    margin: 2px 0 0;
    font-size: 12px;
  }
  .vault canvas {
    width: 500px;
    right: -83px;
    opacity: 0.95;
    mask-image: linear-gradient(90deg, transparent 28%, #0003 48%, #000 78%);
  }
  .location summary {
    max-width: 100%;
  }
  .runtime,
  .solo .runtime {
    gap: 6px;
    padding: 15px;
  }
  .last-backup small {
    padding-left: 8px;
  }
  .last-world span {
    font-size: 12px;
  }
  .history-tools {
    gap: 12px 8px;
    padding: 16px 14px;
  }
  .library .pinned-filter {
    padding: 0 8px;
    gap: 4px;
  }
  .searchbox {
    padding: 0 9px;
    gap: 5px;
  }
  .record-grid {
    padding: 15px 14px 12px;
    gap: 10px 6px;
  }
  .library button.identity {
    gap: 8px;
  }
  .symbol {
    width: 33px;
    height: 33px;
    border-radius: 10px;
  }
  .actions {
    justify-content: space-between;
  }
  .volume,
  time {
    font-size: 12px;
  }
  .actions button {
    padding: 7px;
  }
}
@container (max-width:345px) {
  .runtime,
  .solo .runtime {
    grid-template-columns: 1fr;
  }
  .runtime .last-world {
    grid-row: auto;
    grid-column: 1;
    justify-self: start;
    margin: 3px 0 0;
  }
}
</style>
