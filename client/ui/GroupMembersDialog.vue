<script setup>
import { computed, ref } from "vue";
import { useHost } from "@tsweb/client";
import AccountDialog from "./AccountDialog.vue";
import UiSelect from "./UiSelect.vue";
import NavIcon from "./NavIcon.vue";

const props = defineProps({ group: Object, groups: Array, accounts: Array });
const emit = defineEmits(["close", "updated"]);
const host = useHost();
const groupById = computed(() => new Map(props.groups.map((g) => [g.id, g])));
const otherGroups = computed(() => props.groups.filter((g) => g.id !== props.group.id));
const eligible = computed(() =>
  props.accounts.filter((a) => a.role === "subadmin" && a.membershipKey && groupById.value.has(a.groupId)),
);
const current = computed(() => eligible.value.filter((a) => a.groupId === props.group.id));
const adding = ref(!current.value.length);
const query = ref("");
const sourceId = ref("");
const targetId = ref("");
const selected = ref(new Set());
const confirming = ref(false);
const busy = ref(false);
const error = ref("");
const candidates = computed(() =>
  adding.value ? eligible.value.filter((a) => a.groupId !== props.group.id) : current.value,
);
const sourceOptions = computed(() => {
  const counts = new Map();
  for (const a of candidates.value) counts.set(a.groupId, (counts.get(a.groupId) || 0) + 1);
  return [
    { value: "", label: "全部来源" },
    ...otherGroups.value
      .filter((g) => counts.has(g.id))
      .map((g) => ({ value: g.id, label: g.name, detail: counts.get(g.id) + " 人" })),
  ];
});
const filtered = computed(() => {
  const text = query.value.trim().toLocaleLowerCase();
  return candidates.value.filter(
    (a) =>
      (!sourceId.value || a.groupId === sourceId.value) &&
      (!text ||
        [a.username, a.linkedTo, a.qq, groupById.value.get(a.groupId).name].some((t) =>
          String(t || "")
            .toLocaleLowerCase()
            .includes(text),
        )),
  );
});
const chosen = computed(() => candidates.value.filter((a) => selected.value.has(a.username)));
const selectedHere = computed(() => filtered.value.filter((a) => selected.value.has(a.username)).length);
const all = computed(() => !!filtered.value.length && selectedHere.value === filtered.value.length);
const destination = computed(() => (adding.value ? props.group : groupById.value.get(targetId.value)));
const sources = computed(() => {
  const map = new Map();
  for (const a of chosen.value) {
    if (!map.has(a.groupId)) map.set(a.groupId, []);
    map.get(a.groupId).push(a.username);
  }
  return [...map].map(([id, names]) => ({ id, name: groupById.value.get(id).name, names }));
});
const operation = computed(() => (adding.value ? "添加" : "转移"));
const serverNames = computed(() =>
  Object.entries(destination.value?.serverPermissions || {})
    .filter(([, permissions]) => permissions.length)
    .map(([id]) => host.state.servers.find((server) => server.id === id)?.name || id),
);
const summary = computed(() => {
  const g = destination.value;
  if (!g) return "";
  const scopes = Object.values(g.serverPermissions).filter((s) => s.length);
  return (
    "全局 " +
    g.globalPermissions.length +
    " 项 · " +
    scopes.length +
    " 台服务器 / " +
    scopes.reduce((n, s) => n + s.length, 0) +
    " 项分服授权"
  );
});
function changeMode(value) {
  if (adding.value === value) return;
  adding.value = value;
  query.value = sourceId.value = targetId.value = "";
  selected.value.clear();
}
function selectVisible() {
  const clear = all.value;
  for (const a of filtered.value) {
    if (clear) selected.value.delete(a.username);
    else selected.value.add(a.username);
  }
}
function back() {
  if (busy.value) return;
  if (!confirming.value) return emit("close");
  error.value = "";
  confirming.value = false;
}
async function submit() {
  if (busy.value || !destination.value || !chosen.value.length) return;
  if (!confirming.value) {
    confirming.value = true;
    return;
  }
  const group = destination.value;
  busy.value = true;
  error.value = "";
  try {
    const { moved } = await host.api(
      "/api/auth/permission-groups/" + encodeURIComponent(group.id) + "/members",
      {
        method: "POST",
        json: {
          revision: group.revision,
          members: chosen.value.map(({ username, membershipKey }) => ({ username, membershipKey })),
        },
      },
    );
    host.state.notice = "已将 " + moved + " 人" + operation.value + "到「" + group.name + "」";
    emit("updated");
  } catch (err) {
    error.value = err.message;
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <AccountDialog
    :title="confirming ? '确认' + operation + '成员' : '管理成员'"
    :subtitle="group.name"
    icon="users"
    :busy="busy"
    :disabled="!chosen.length || !destination"
    :close-on-backdrop="!chosen.length"
    :submit-label="
      (confirming ? '确认' : '批量') + operation + (chosen.length ? ' ' + chosen.length + ' 人' : '')
    "
    :cancel-label="confirming ? '返回选择' : '关闭'"
    @close="back"
    @submit="submit"
  >
    <div class="membership">
      <template v-if="!confirming">
        <div class="modes" role="group" aria-label="成员操作">
          <button type="button" :aria-pressed="!adding" @click="changeMode(false)">
            <NavIcon name="users" />组内成员 <span>{{ current.length }}</span>
          </button>
          <button type="button" :aria-pressed="adding" @click="changeMode(true)">
            <svg
              viewBox="0 0 20 20"
              fill="none"
              stroke="currentColor"
              stroke-width="1.6"
              stroke-linecap="round"
              aria-hidden="true"
            >
              <path d="M4 10h12M10 4v12" /></svg
            >添加成员
          </button>
        </div>
        <template v-if="candidates.length">
          <div class="filters">
            <label class="search"
              ><NavIcon name="search" /><input
                v-model="query"
                type="search"
                placeholder="用户名、玩家名或 QQ"
                aria-label="搜索成员"
                @keydown.enter.prevent
            /></label>
            <UiSelect
              v-if="adding && sourceOptions.length > 2"
              v-model="sourceId"
              :options="sourceOptions"
              label="来源权限组"
              search-label="搜索来源组"
            />
          </div>
          <div class="roster">
            <div class="list-head">
              <label
                ><input
                  type="checkbox"
                  aria-label="全选筛选结果"
                  :checked="all"
                  :indeterminate="!!selectedHere && !all"
                  :disabled="!filtered.length"
                  @change="selectVisible"
                />全选{{ query.trim() || sourceId ? "匹配项" : "" }} ({{ filtered.length }})</label
              >
              <button v-if="chosen.length" type="button" @click="selected.clear()">
                清空已选 ({{ chosen.length }})
              </button>
            </div>
            <div class="people">
              <label
                v-for="a in filtered"
                :key="a.username"
                class="person"
                :class="{ chosen: selected.has(a.username) }"
              >
                <input
                  v-model="selected"
                  type="checkbox"
                  :value="a.username"
                  :aria-label="'选择 ' + a.username"
                />
                <span class="identity"
                  ><strong>{{ a.username }}</strong
                  ><small v-if="a.qq || a.linkedTo">{{
                    [a.linkedTo && a.linkedTo !== a.username ? a.linkedTo : "", a.qq ? "QQ " + a.qq : ""]
                      .filter(Boolean)
                      .join(" · ")
                  }}</small></span
                >
                <span v-if="adding" class="origin" :title="groupById.get(a.groupId).name">{{
                  groupById.get(a.groupId).name
                }}</span>
              </label>
              <p v-if="!filtered.length" class="empty">无匹配成员</p>
            </div>
          </div>
          <div v-if="!adding && otherGroups.length" class="destination">
            <span>转移至</span>
            <UiSelect
              v-model="targetId"
              label="目标权限组"
              placeholder="选择目标权限组"
              search-label="搜索目标组"
              :options="otherGroups.map((g) => ({ value: g.id, label: g.name }))"
            />
          </div>
          <p v-else-if="!adding" class="hint">暂无其他权限组，请先新建目标组。</p>
          <p v-else class="hint">添加后，成员将离开原组并使用本组权限。</p>
        </template>
        <div v-else class="empty">
          <NavIcon name="users" />
          <strong>{{ adding ? "暂无可添加的成员" : "组内暂无成员" }}</strong>
          <small v-if="adding">仅可添加其他组的服务器管理员。</small>
          <button v-else type="button" @click="changeMode(true)">添加成员</button>
        </div>
      </template>
      <template v-else>
        <div class="review">
          <section v-for="source in sources" :key="source.id">
            <div>
              <strong>{{ source.name }}</strong
              ><small>{{ source.names.length }} 人</small>
            </div>
            <p>{{ source.names.join("、") }}</p>
          </section>
        </div>
        <div class="target">
          <NavIcon name="arrow-right" />
          <div>
            <strong>{{ destination.name }}</strong
            ><small>{{ summary }}</small>
            <small v-if="serverNames.length" class="scope-list">{{ serverNames.join("、") }}</small>
          </div>
        </div>
        <p class="hint">确认后，以上 {{ chosen.length }} 人将立即改用目标组权限，原组授权不再保留。</p>
        <p v-if="error" class="error" role="alert">
          {{ error }} <button type="button" @click="emit('updated')">刷新名单</button>
        </p>
      </template>
    </div>
  </AccountDialog>
</template>
<style scoped>
:global(.tsweb-ui .ui-modal:has(> .account-dialog > .membership)) {
  width: min(544px, 100%);
  padding: clamp(16px, 3vw, 24px);
}
:global(.tsweb-ui .ui-modal:has(.membership) > header) {
  margin-bottom: 18px;
}
.membership {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  margin-bottom: 20px;
  font-size: 13px;
  overflow-wrap: anywhere;
}
.scope-list {
  max-height: 10dvh;
  overflow-y: auto;
}
.membership :is(p, label) {
  margin: 0;
}
.membership :deep(svg) {
  width: 17px;
  height: 17px;
  flex: none;
}
.membership small,
.hint,
.empty,
.search,
.list-head {
  color: var(--muted);
  font-size: 12px;
}
.modes {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
  border-radius: 13px;
  padding: 4px;
  background: var(--input);
  border: 1px solid var(--border);
}
.modes button,
.person,
.list-head,
.list-head label,
.filters,
.search,
.destination,
.target,
.review section > div {
  display: flex;
  gap: 9px;
  align-items: center;
}
.modes button {
  background: transparent;
  border: 1px solid transparent;
  justify-content: center;
  color: var(--muted);
  border-radius: 10px;
  min-height: 36px;
  padding: 5px;
  font-size: 13px;
}
.modes button[aria-pressed="true"] {
  background: color-mix(in srgb, var(--accent) 14%, var(--surface));
  border-color: color-mix(in srgb, var(--accent) 28%, transparent);
  color: var(--accent);
  font-weight: 600;
}
.modes span {
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.search {
  flex: 1;
  min-width: 0;
  justify-content: start;
  gap: 7px;
  padding: 0 10px;
  background: var(--input);
  border: 1px solid var(--border);
  border-radius: 10px;
}
.search:focus-within {
  border-color: var(--accent);
}
.search input[type="search"] {
  width: 100%;
  min-width: 0;
  min-height: 38px;
  padding: 0;
  border: 0;
  box-shadow: none;
  outline: none;
  background: transparent;
  font-size: 13px;
}
.filters :deep(.ui-select) {
  flex: 0 0 35%;
  min-height: 40px;
}
.roster,
.review,
.target {
  border: 1px solid var(--border);
  border-radius: 13px;
  overflow: hidden;
  background: color-mix(in srgb, var(--input) 55%, transparent);
}
.people,
.review {
  max-height: min(32dvh, 285px);
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
}
.person,
.list-head,
.review section {
  padding: 10px 13px;
  min-height: 43px;
  box-sizing: border-box;
}
.person + .person,
.review section + section {
  border-top: 1px solid var(--border-light);
}
.list-head,
.review section > div {
  justify-content: space-between;
}
.list-head {
  background: var(--surface);
  border-bottom: 1px solid var(--border);
  padding-block: 6px;
}
.list-head button,
.error button {
  font-size: 12px;
  border: none;
  color: var(--accent);
  background: transparent;
  padding: 4px;
}
.person,
.list-head label {
  cursor: pointer;
  font-size: 13px;
}
.membership input[type="checkbox"] {
  width: 16px;
  height: 16px;
  margin: 0;
  flex: none;
  accent-color: var(--primary);
  cursor: pointer;
}
.person:hover,
.person.chosen {
  background: color-mix(in srgb, var(--accent) 9%, transparent);
}
.identity,
.target div {
  flex: 1;
  min-width: 0;
  display: grid;
  gap: 2px;
  color: var(--text);
}
.identity strong,
.target strong,
.review strong {
  font-size: 14px;
  font-weight: 550;
}
.origin {
  max-width: 43%;
  color: var(--muted);
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.destination span,
.review small {
  flex: none;
}
.destination :deep(.ui-select) {
  flex: 1;
}
.empty {
  display: grid;
  justify-items: center;
  gap: 10px;
  text-align: center;
  padding: 30px 8px;
}
.empty strong {
  color: var(--text);
  font-size: 14px;
}
.empty :deep(svg) {
  width: 29px;
  height: 29px;
  color: var(--accent);
}
.review p {
  color: var(--muted);
  margin-top: 6px;
  line-height: 1.6;
}
.target {
  padding: 13px;
  background: color-mix(in srgb, var(--accent) 9%, transparent);
  border-color: color-mix(in srgb, var(--accent) 24%, transparent);
}
.target :deep(svg) {
  color: var(--accent);
  width: 21px;
  height: 21px;
}
.hint {
  line-height: 1.6;
}
@media (max-width: 500px) {
  :global(.ui-backdrop:has(.membership)) {
    padding: 10px;
  }
  .membership {
    gap: 10px;
    margin-bottom: 14px;
  }
  .modes button {
    gap: 5px;
  }
  .filters {
    flex-wrap: wrap;
  }
  .filters :deep(.ui-select) {
    flex: 1 0 100%;
  }
  .filters .search {
    flex-basis: 100%;
  }
  .person,
  .list-head {
    padding-inline: 10px;
  }
}
</style>
