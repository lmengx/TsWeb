<script setup>
import { ref, computed, watch, onUnmounted } from "vue";
import { useHost, useResource, UiModal, UiPager } from "@tsweb/client";
import { permissionMap, getPermissionName } from "./permission-map.js";
const host = useHost(),
  base = "/api/personal-permissions";
const tab = ref("aggregate"),
  keyword = ref(""),
  status = ref("all"),
  actor = ref("");
const from = ref(""),
  to = ref(""),
  player = ref(""),
  permission = ref("");
const sort = ref("createdAt"),
  descending = ref(true),
  page = ref(1),
  pageSize = ref(20);
const selected = ref(new Set()),
  modal = ref(""),
  confirmation = ref(null);
const busy = ref(false),
  error = ref(""),
  message = ref(""),
  failures = ref([]);
const playersInput = ref(""),
  permissionsInput = ref(""),
  note = ref("");
const expiryMode = ref("permanent"),
  expiryDate = ref(""),
  days = ref(0),
  hours = ref(0),
  minutes = ref(0);
const userSearch = ref(""),
  permissionSearch = ref("");
let mutation,
  generation = 0;
const {
  data,
  loading,
  error: loadError,
  refresh,
} = useResource(
  async (signal) => {
    const [list, summary, users, audit] = await Promise.all(
      ["list", "summary", "users", "audit"].map((suffix) =>
        host.api(`${base}/${suffix}`, { signal }),
      ),
    );
    return {
      items: list.items || [],
      summary,
      users: users.users || [],
      audit: audit.items || [],
    };
  },
  { server: true },
);
const keyOf = (row) =>
  JSON.stringify([row.userId ?? row.player, row.permission]);
const expired = (row) =>
  !!row.expireAt && new Date(row.expireAt).getTime() <= clock.value;
const clock = ref(Date.now());
const timer = setInterval(() => {
  clock.value = Date.now();
}, 1000);
onUnmounted(() => {
  clearInterval(timer);
  generation++;
  mutation?.abort();
});
const items = computed(() => data.value?.items || []);
const dateBoundary = (date, nextDay = false) => {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(year, month - 1, day + (nextDay ? 1 : 0)).getTime();
};
const filtered = computed(() => {
  const q = keyword.value.trim().toLowerCase(),
    a = actor.value.trim().toLowerCase();
  return items.value
    .filter(
      (r) =>
        (!player.value || r.player === player.value) &&
        (!permission.value || r.permission === permission.value) &&
        (!q ||
          `${r.player} ${r.permission} ${getPermissionName(r.permission)} ${r.note}`
            .toLowerCase()
            .includes(q)) &&
        (!a || r.grantedBy.toLowerCase().includes(a)) &&
        (status.value === "all" ||
          (status.value === "expired" ? expired(r) : !expired(r))) &&
        (!from.value ||
          new Date(r.createdAt).getTime() >= dateBoundary(from.value)) &&
        (!to.value ||
          new Date(r.createdAt).getTime() < dateBoundary(to.value, true)),
    )
    .sort(
      (a, b) =>
        String(
          a[sort.value] || (sort.value === "expireAt" ? "9999" : ""),
        ).localeCompare(
          String(b[sort.value] || (sort.value === "expireAt" ? "9999" : "")),
        ) * (descending.value ? -1 : 1),
    );
});
const visible = computed(() =>
  filtered.value.slice(
    (page.value - 1) * pageSize.value,
    page.value * pageSize.value,
  ),
);
const selectedRows = computed(() =>
  items.value.filter((r) => selected.value.has(keyOf(r))),
);
const allSelected = computed(
  () =>
    visible.value.length > 0 &&
    visible.value.every((r) => selected.value.has(keyOf(r))),
);
const groupSort = ref(true);
const groups = (field) => {
  const map = new Map();
  for (const row of items.value)
    map.set(row[field], (map.get(row[field]) || 0) + 1);
  return [...map].sort((a, b) => (b[1] - a[1]) * (groupSort.value ? 1 : -1));
};
const playerGroups = computed(() => groups("player")),
  permissionGroups = computed(() => groups("permission"));
watch([keyword, status, actor, from, to, player, permission, pageSize], () => {
  page.value = 1;
});
watch(
  () => filtered.value.length,
  (count) => {
    page.value = Math.min(
      page.value,
      Math.max(1, Math.ceil(count / pageSize.value)),
    );
  },
);
watch(
  () => host.state.serverId,
  () => {
    generation++;
    mutation?.abort();
    busy.value = false;
    modal.value = "";
    confirmation.value = null;
    selected.value = new Set();
    error.value = "";
    message.value = "";
    failures.value = [];
    player.value = "";
    permission.value = "";
    keyword.value = "";
    actor.value = "";
    from.value = "";
    to.value = "";
    page.value = 1;
  },
);
function select(row) {
  const copy = new Set(selected.value),
    key = keyOf(row);
  copy.has(key) ? copy.delete(key) : copy.add(key);
  selected.value = copy;
}
function selectPage() {
  const copy = new Set(selected.value);
  for (const row of visible.value)
    allSelected.value ? copy.delete(keyOf(row)) : copy.add(keyOf(row));
  selected.value = copy;
}
const split = (value) => [
  ...new Set(
    value
      .split(/[,，\n]+/)
      .map((s) => s.trim())
      .filter(Boolean),
  ),
];
function toggleInput(target, value) {
  const values = split(target.value),
    at = values.indexOf(value);
  at < 0 ? values.push(value) : values.splice(at, 1);
  target.value = values.join("\n");
}
const chosenPlayers = computed(() => split(playersInput.value)),
  chosenPermissions = computed(() => split(permissionsInput.value));
const playerOptions = computed(() =>
  (data.value?.users || []).filter((u) =>
    u.name.toLowerCase().includes(userSearch.value.toLowerCase()),
  ),
);
const permissionOptions = computed(() =>
  Object.entries(permissionMap).filter(
    ([key, value]) =>
      !/[*!]/.test(key) &&
      ![
        "tshock.su",
        "tshock.superadmin.user",
        "tshock.admin.group",
        "tshock.admin.tempgroup",
      ].includes(key) &&
      `${key} ${value}`
        .toLowerCase()
        .includes(permissionSearch.value.toLowerCase()),
  ),
);
const togglePlayer = (name) => toggleInput(playersInput, name),
  togglePermission = (name) => toggleInput(permissionsInput, name);
function open(kind, row) {
  modal.value = kind;
  error.value = "";
  playersInput.value = row?.player || "";
  permissionsInput.value = row?.permission || "";
  note.value = row?.note || "";
  userSearch.value = "";
  permissionSearch.value = "";
  expiryMode.value = "permanent";
  expiryDate.value = "";
  days.value = 0;
  hours.value = 0;
  minutes.value = 0;
  if (kind === "renew" && row.expireAt && !expired(row)) {
    expiryMode.value = "absolute";
    const d = new Date(row.expireAt);
    expiryDate.value = new Date(d.getTime() - d.getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 16);
  }
}
function expiry() {
  if (expiryMode.value === "absolute") {
    const time = new Date(expiryDate.value);
    if (
      !expiryDate.value ||
      !Number.isFinite(time.getTime()) ||
      time.getTime() <= Date.now()
    )
      throw new Error("请选择未来的到期时间");
    return { expireAt: time.toISOString() };
  }
  if (expiryMode.value === "duration") {
    const parts = [days.value, hours.value, minutes.value].map(Number);
    if (parts.some((n) => !Number.isInteger(n) || n < 0))
      throw new Error("有效时长须为非负整数");
    const seconds = parts[0] * 86400 + parts[1] * 3600 + parts[2] * 60;
    if (seconds <= 0 || seconds > 315360000)
      throw new Error("有效时长须大于零且不超过十年");
    return { expiresIn: seconds };
  }
  return {};
}
async function run(action, body) {
  if (busy.value) return;
  const current = ++generation,
    serverId = host.state.serverId;
  mutation?.abort();
  mutation = new AbortController();
  busy.value = true;
  error.value = "";
  message.value = "";
  failures.value = [];
  try {
    const result = await host.api(`${base}/${action}`, {
      method: "POST",
      json: body,
      signal: mutation.signal,
    });
    if (current !== generation || serverId !== host.state.serverId) return;
    message.value = result.warning || result.response || "操作完成";
    failures.value = result.failures || [];
    modal.value = "";
    confirmation.value = null;
    selected.value = new Set();
    await refresh();
  } catch (err) {
    if (current === generation && err.name !== "AbortError")
      error.value = err.message + "。如请求已发出，请刷新核对后再重试。";
  } finally {
    if (current === generation) busy.value = false;
  }
}
function submit() {
  try {
    const common = { note: note.value, ...expiry() },
      players = split(playersInput.value),
      permissions = split(permissionsInput.value);
    if (!players.length || !permissions.length)
      throw new Error("请选择玩家和权限");
    if (modal.value === "batch") {
      if (
        players.length > 100 ||
        permissions.length > 100 ||
        players.length * permissions.length > 1000
      )
        throw new Error("一次最多签发 1000 条权限，玩家与权限各不超过 100 项");
      return run("grant-batch", { ...common, players, permissions });
    }
    if (players.length !== 1 || permissions.length !== 1)
      throw new Error("单条签发只允许一位玩家和一个权限");
    return run("grant", {
      ...common,
      player: players[0],
      permission: permissions[0],
    });
  } catch (err) {
    error.value = err.message;
  }
}
function revoke(rows) {
  confirmation.value = {
    action: "revoke-batch",
    body: {
      items: rows.map((r) => ({
        ...(r.userId ? { userId: r.userId } : { player: r.player }),
        permission: r.permission,
      })),
    },
    text: `确认回收选中的 ${rows.length} 条个人权限？用户组赋予的权限仍会保留。`,
  };
}
const displayTime = (value) =>
  value ? new Date(value).toLocaleString("zh-CN", { hour12: false }) : "永久";
const actionName = (name) =>
  ({
    grant: "签发／续期",
    "grant-batch": "批量签发",
    revoke: "回收",
    "revoke-batch": "批量回收",
    cleanup: "清理过期",
  })[name] || name;
</script>

<template>
  <section class="pp-page">
    <header class="pp-header">
      <div>
        <h2>个人权限</h2>
        <p>为游戏账号单独追加权限，可设置到期时间。</p>
      </div>
      <div class="pp-actions">
        <button :disabled="busy || loading" @click="refresh">刷新</button
        ><button :disabled="busy || loading || !data" @click="open('batch')">
          批量签发</button
        ><button
          class="pp-primary"
          :disabled="busy || loading || !data"
          @click="open('quick')"
        >
          快速签发
        </button>
      </div>
    </header>
    <p v-if="loadError || error" class="pp-error" role="alert">
      {{ loadError || error }}
    </p>
    <p v-if="message" class="pp-notice" role="status">{{ message }}</p>
    <ul v-if="failures.length" class="pp-error">
      <li v-for="(item, i) in failures" :key="i">
        {{ item.player }} · {{ item.permission || "账号" }}：{{ item.reason }}
      </li>
    </ul>
    <p v-if="loading" role="status">正在读取个人权限…</p>
    <template v-if="data && !loading && !loadError">
      <div class="pp-tabs">
        <button
          v-for="t in [
            ['aggregate', '聚合统计'],
            ['detail', '明细记录'],
            ['audit', '操作记录'],
          ]"
          :key="t[0]"
          :class="{ active: tab === t[0] }"
          @click="tab = t[0]"
        >
          {{ t[1] }}
        </button>
      </div>
      <template v-if="tab !== 'audit'">
        <div v-if="tab === 'aggregate'" class="pp-aggregates">
          <section class="pp-panel">
            <h3>
              玩家 <small>{{ playerGroups.length }} 位</small
              ><button @click="groupSort = !groupSort">
                数量{{ groupSort ? "降序" : "升序" }}
              </button>
            </h3>
            <div class="pp-cloud">
              <button
                v-for="[name, count] in playerGroups"
                :key="name"
                :class="{ active: player === name }"
                @click="player = player === name ? '' : name"
              >
                {{ name }} <b>{{ count }}</b></button
              ><span v-if="!playerGroups.length">暂无授权记录</span>
            </div>
          </section>
          <section class="pp-panel">
            <h3>
              权限 <small>{{ permissionGroups.length }} 项</small>
            </h3>
            <div class="pp-cloud">
              <button
                v-for="[name, count] in permissionGroups"
                :key="name"
                :class="{ active: permission === name }"
                :title="name"
                @click="permission = permission === name ? '' : name"
              >
                {{ getPermissionName(name) }} <b>{{ count }}</b></button
              ><span v-if="!permissionGroups.length">暂无授权记录</span>
            </div>
          </section>
        </div>
        <div class="pp-toolbar">
          <input
            v-model="keyword"
            type="search"
            aria-label="搜索玩家、权限或备注"
            placeholder="搜索玩家、权限或备注"
          /><input
            v-model="actor"
            aria-label="签发人"
            placeholder="签发人"
          /><select v-model="status" aria-label="授权状态">
            <option value="all">全部状态</option>
            <option value="active">生效中</option>
            <option value="expired">已过期</option></select
          ><input v-model="from" type="date" aria-label="签发开始日期" /><input
            v-model="to"
            type="date"
            aria-label="签发结束日期"
          />
        </div>
        <div class="pp-toolbar">
          <span v-if="player || permission"
            >筛选：{{ player }} {{ permission }}
            <button
              @click="
                player = '';
                permission = '';
              "
            >
              清除
            </button></span
          ><span
            >共 {{ filtered.length }} 条 · 已选
            {{ selectedRows.length }} 条</span
          ><button
            :disabled="busy || !selectedRows.length"
            @click="revoke(selectedRows)"
          >
            回收选中</button
          ><button
            :disabled="busy"
            @click="
              confirmation = {
                action: 'cleanup',
                body: {},
                text: '确认清理所有已过期的授权记录？',
              }
            "
          >
            清理过期</button
          ><label
            >排序
            <select v-model="sort">
              <option value="createdAt">签发时间</option>
              <option value="player">玩家</option>
              <option value="permission">权限</option>
              <option value="expireAt">到期时间</option>
              <option value="grantedBy">签发人</option>
            </select></label
          ><button @click="descending = !descending">
            {{ descending ? "降序" : "升序" }}
          </button>
        </div>
        <div class="pp-table">
          <table>
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    aria-label="选择本页全部"
                    :checked="allSelected"
                    @change="selectPage"
                  />
                </th>
                <th>玩家</th>
                <th>权限</th>
                <th>签发人</th>
                <th>签发时间</th>
                <th>到期时间</th>
                <th>备注</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="r in visible"
                :key="keyOf(r)"
                :class="{ 'pp-expired': expired(r) }"
              >
                <td>
                  <input
                    type="checkbox"
                    :aria-label="`选择 ${r.player} 的 ${r.permission}`"
                    :checked="selected.has(keyOf(r))"
                    @change="select(r)"
                  />
                </td>
                <td>{{ r.player }}</td>
                <td>
                  <strong>{{ getPermissionName(r.permission) }}</strong
                  ><code>{{ r.permission }}</code>
                </td>
                <td>{{ r.grantedBy }}</td>
                <td>{{ displayTime(r.createdAt) }}</td>
                <td>
                  {{ displayTime(r.expireAt)
                  }}<span v-if="expired(r)" class="pp-error">（已过期）</span>
                </td>
                <td>{{ r.note || "—" }}</td>
                <td>
                  <div class="pp-actions">
                    <button :disabled="busy" @click="open('renew', r)">
                      续期／改期</button
                    ><button :disabled="busy" @click="revoke([r])">回收</button>
                  </div>
                </td>
              </tr>
              <tr v-if="!visible.length">
                <td colspan="8">
                  {{
                    items.length
                      ? "没有匹配的记录"
                      : "暂无个人权限，点击“快速签发”开始"
                  }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="pp-toolbar">
          <UiPager
            v-model:page="page"
            :total="filtered.length"
            :size="pageSize"
          /><label
            >每页
            <select v-model.number="pageSize">
              <option :value="10">10 条</option>
              <option :value="20">20 条</option>
              <option :value="50">50 条</option>
            </select></label
          >
        </div>
      </template>
      <div v-else class="pp-table">
        <p>显示本服务器最近 100 次操作。</p>
        <table>
          <thead>
            <tr>
              <th>时间</th>
              <th>操作者</th>
              <th>操作</th>
              <th>结果</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(entry, i) in data.audit" :key="i">
              <td>{{ displayTime(entry.at) }}</td>
              <td>{{ entry.actor }}</td>
              <td>{{ actionName(entry.action) }}</td>
              <td>{{ entry.result.response || "操作完成" }}</td>
            </tr>
            <tr v-if="!data.audit.length">
              <td colspan="4">暂无操作记录</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
    <UiModal
      v-if="modal"
      :title="
        modal === 'batch'
          ? '批量签发个人权限'
          : modal === 'renew'
            ? '续期／改期'
            : '快速签发个人权限'
      "
      :close-on-backdrop="!busy"
      @close="!busy && (modal = '')"
    >
      <form class="pp-form" @submit.prevent="submit">
        <p v-if="error" class="pp-error" role="alert">{{ error }}</p>
        <template v-if="modal === 'batch'">
          <div class="pp-choices">
            <section>
              <label
                >选择玩家<input
                  v-model="userSearch"
                  type="search"
                  placeholder="搜索账号"
              /></label>
              <div class="pp-options">
                <label v-for="u in playerOptions" :key="u.name"
                  ><input
                    type="checkbox"
                    :checked="chosenPlayers.includes(u.name)"
                    :disabled="busy"
                    @change="togglePlayer(u.name)"
                  />{{ u.name }}</label
                >
              </div>
              <label
                >玩家名（每行一个）<textarea
                  v-model="playersInput"
                  :disabled="busy"
                  rows="3"
                />
              </label>
            </section>
            <section>
              <label
                >选择权限<input
                  v-model="permissionSearch"
                  type="search"
                  placeholder="搜索权限或中文说明"
              /></label>
              <div class="pp-options">
                <label
                  v-for="[key, title] in permissionOptions"
                  :key="key"
                  :title="key"
                  ><input
                    type="checkbox"
                    :checked="chosenPermissions.includes(key)"
                    :disabled="busy"
                    @change="togglePermission(key)"
                  />{{ title }}</label
                >
              </div>
              <label
                >权限名（每行一个，支持自定义）<textarea
                  v-model="permissionsInput"
                  :disabled="busy"
                  rows="3"
                />
              </label>
            </section>
          </div>
          <p>
            {{ chosenPlayers.length }} 位玩家 ×
            {{ chosenPermissions.length }} 项权限 =
            {{ chosenPlayers.length * chosenPermissions.length }} 条
          </p>
        </template>
        <template v-else
          ><label
            >玩家<input
              v-model="playersInput"
              list="pp-users"
              :disabled="busy || modal === 'renew'"
              required
              maxlength="64" /></label
          ><datalist id="pp-users">
            <option
              v-for="u in data?.users || []"
              :key="u.name"
              :value="u.name"
            /></datalist
          ><label
            >权限<input
              v-model="permissionsInput"
              list="pp-permissions"
              :disabled="busy || modal === 'renew'"
              required
              maxlength="191"
              placeholder="例如 tshock.tp.self" /></label
          ><datalist id="pp-permissions">
            <option
              v-for="[key, title] in permissionOptions"
              :key="key"
              :value="key"
            >
              {{ title }}
            </option>
          </datalist></template
        >
        <label
          >有效期<select v-model="expiryMode" :disabled="busy">
            <option value="permanent">永久</option>
            <option value="absolute">指定到期时间</option>
            <option value="duration">从现在开始计时</option>
          </select></label
        >
        <label v-if="expiryMode === 'absolute'"
          >到期时间（当前时区）<input
            v-model="expiryDate"
            type="datetime-local"
            :disabled="busy"
            required
        /></label>
        <div v-if="expiryMode === 'duration'" class="pp-duration">
          <label
            >天<input
              v-model.number="days"
              type="number"
              min="0"
              step="1"
              :disabled="busy" /></label
          ><label
            >小时<input
              v-model.number="hours"
              type="number"
              min="0"
              max="23"
              step="1"
              :disabled="busy" /></label
          ><label
            >分钟<input
              v-model.number="minutes"
              type="number"
              min="0"
              max="59"
              step="1"
              :disabled="busy"
          /></label>
        </div>
        <label
          >备注<textarea
            v-model="note"
            :disabled="busy"
            maxlength="255"
            rows="2"
            placeholder="可选，最多 255 字符"
          />
        </label>
        <p>
          个人权限只追加授权，回收后用户组赋予的同名权限仍然有效。重复签发会覆盖原到期时间。
        </p>
        <footer class="pp-actions">
          <button type="button" :disabled="busy" @click="modal = ''">
            取消</button
          ><button class="pp-primary" type="submit" :disabled="busy">
            {{ busy ? "正在提交…" : modal === "renew" ? "保存" : "签发" }}
          </button>
        </footer>
      </form>
    </UiModal>
    <UiModal
      v-if="confirmation"
      title="确认操作"
      :close-on-backdrop="!busy"
      @close="!busy && (confirmation = null)"
      ><div class="pp-form">
        <p>{{ confirmation.text }}</p>
        <p v-if="error" class="pp-error">{{ error }}</p>
        <footer class="pp-actions">
          <button :disabled="busy" @click="confirmation = null">取消</button
          ><button
            class="pp-danger"
            :disabled="busy"
            @click="run(confirmation.action, confirmation.body)"
          >
            {{ busy ? "正在提交…" : "确认" }}
          </button>
        </footer>
      </div></UiModal
    >
  </section>
</template>

<style scoped>
.pp-page {
  padding: 24px;
  max-width: 1600px;
  margin: auto;
  color: var(--text);
}
.pp-header,
.pp-toolbar,
.pp-actions,
.pp-tabs {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.pp-header {
  justify-content: space-between;
  margin-bottom: 20px;
}
.pp-header h2 {
  margin: 0;
}
.pp-page p,
.pp-form p {
  color: var(--muted);
  line-height: 1.7;
}
.pp-page button,
.pp-form button {
  padding: 8px 12px;
  border: 1px solid var(--border);
  background: var(--surface-raised);
  color: var(--text);
  border-radius: 8px;
  cursor: pointer;
}
.pp-page button.active {
  border-color: var(--accent);
  color: var(--accent);
}
.pp-page button:disabled,
.pp-form button:disabled {
  opacity: 0.5;
  cursor: default;
}
.pp-page .pp-primary,
.pp-form .pp-primary {
  background: var(--accent);
  color: white;
}
.pp-form .pp-danger {
  background: #b91c1c;
  color: white;
}
.pp-toolbar {
  margin: 14px 0;
}
.pp-tabs {
  border-bottom: 1px solid var(--border);
  padding-bottom: 12px;
}
.pp-aggregates,
.pp-choices {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
  margin-top: 16px;
}
.pp-panel {
  padding: 16px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 12px;
}
.pp-panel h3 {
  display: flex;
  gap: 12px;
  align-items: center;
  margin: 0 0 12px;
}
.pp-panel small {
  font-weight: normal;
  color: var(--muted);
}
.pp-panel h3 button {
  margin-left: auto;
  font-size: 12px;
}
.pp-cloud {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  max-height: 180px;
  overflow: auto;
}
.pp-cloud b {
  margin-left: 6px;
}
.pp-table {
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: 10px;
}
.pp-table table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}
.pp-table th,
.pp-table td {
  text-align: left;
  padding: 12px;
  border-bottom: 1px solid var(--border);
  white-space: nowrap;
}
.pp-table td:nth-child(7) {
  white-space: normal;
  min-width: 100px;
  max-width: 240px;
}
.pp-table code {
  display: block;
  font-size: 11px;
  margin-top: 4px;
  color: var(--muted);
}
.pp-expired td {
  opacity: 0.7;
}
.pp-error {
  color: var(--danger, #ef6464) !important;
}
.pp-notice {
  padding: 10px 14px;
  border: 1px solid var(--accent);
  border-radius: 8px;
}
.pp-form {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  padding: 4px;
  min-width: 0;
}
.pp-form label {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.pp-form input,
.pp-form select,
.pp-form textarea,
.pp-toolbar input,
.pp-toolbar select {
  background: var(--surface-solid);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 9px;
  max-width: 100%;
  box-sizing: border-box;
  min-width: 0;
}
.pp-form textarea {
  resize: vertical;
}
.pp-choices {
  margin: 0;
}
.pp-choices section {
  min-width: 0;
}
.pp-options {
  height: 160px;
  overflow: auto;
  margin: 10px 0;
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 8px;
}
.pp-options label {
  flex-direction: row;
  align-items: center;
  padding: 6px;
  font-size: 13px;
  overflow-wrap: anywhere;
}
.pp-form input[type="checkbox"] {
  flex: none;
}
.pp-duration {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}
.pp-form footer {
  justify-content: flex-end;
  padding-top: 12px;
  border-top: 1px solid var(--border);
}
@media (max-width: 700px) {
  .pp-page {
    padding: 14px;
  }
  .pp-aggregates,
  .pp-choices {
    grid-template-columns: 1fr;
  }
  .pp-toolbar input {
    width: 100%;
  }
  .pp-header > .pp-actions {
    width: 100%;
  }
  .pp-form {
    padding: 0;
  }
  .pp-page button {
    padding: 8px;
  }
  .pp-panel h3 {
    flex-wrap: wrap;
  }
}
</style>
