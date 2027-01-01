<script setup>
import { cloneJson } from "../../../client/core/clone-json.js";
import { ref, computed, watch } from "vue";
import {
  useHost,
  useDirtyGuard,
  useResource,
  UiCard,
  UiResource,
  UiModal,
  UiPager,
  rows,
} from "@tsweb/client";
import PlayerTools from "./PlayerTools.vue";
import IpDetails from "./IpDetails.vue";
const accountLabels = {
  id: "账号编号",
  username: "玩家名称",
  group: "用户组",
  registered: "注册时间",
  lastAccess: "最后登录",
  uuid: "UUID",
  knownIPs: "已知 IP",
};
const host = useHost(),
  keyword = ref(""),
  onlineOnly = ref(false),
  page = ref(1),
  detail = ref(null),
  original = ref(null),
  selected = ref(""),
  localError = ref(""),
  busy = ref(false),
  tab = ref("account"),
  fileInput = ref(null);
const { data, loading, error, refresh } = useResource(
  (signal) =>
    host.api(
      "/api/base/players/list?" +
        new URLSearchParams({
          keyword: keyword.value,
          page: page.value,
          pageSize: 20,
          onlineOnly: onlineOnly.value,
        }),
      { signal },
    ),
  { server: true },
);
useDirtyGuard(
  () =>
    !!detail.value &&
    !!original.value &&
    JSON.stringify({
      stats: detail.value.stats,
      inventory: detail.value.inventory,
    }) !==
      JSON.stringify({
        stats: original.value.stats,
        inventory: original.value.inventory,
      }),
);
const users = computed(() => rows(data.value, "users", "players"));
const sections = computed(() =>
  host.registry.sections
    .filter((s) => !host.state.disposing.includes(s.owner))
    .sort((a, b) => (a.order || 0) - (b.order || 0)),
);
const columns = computed(() =>
  host.registry.columns
    .filter((s) => !host.state.disposing.includes(s.owner))
    .sort((a, b) => (a.order || 0) - (b.order || 0)),
);
watch([page, onlineOnly], refresh);
watch(
  () => host.state.serverId,
  () => {
    detailGeneration++;
    detail.value = null;
    page.value = 1;
  },
);
let detailGeneration = 0;
async function open(user) {
  const current = ++detailGeneration;
  selected.value = user.Username || user.username;
  localError.value = "";
  try {
    const result = await host.api(
      "/api/base/players/" + encodeURIComponent(selected.value),
    );
    if (current !== detailGeneration) return;
    detail.value = result.document || result;
    original.value = cloneJson(result.document || result);
    tab.value = "account";
  } catch (err) {
    host.state.notice = err.message;
  }
}
function close() {
  detailGeneration++;
  detail.value = null;
}
async function save() {
  busy.value = true;
  try {
    const ops = [];
    for (const [key, value] of Object.entries(detail.value.stats || {}))
      if (value !== original.value.stats?.[key])
        ops.push({ op: "replace", path: "/stats/" + key, value });
    for (const item of detail.value.inventory || []) {
      const old = original.value.inventory?.find((x) => x.slot === item.slot);
      if (old)
        for (const key of ["netID", "stack", "prefix", "favorited"])
          if (item[key] !== old[key])
            ops.push({
              op: "replace",
              path: `/inventory/${item.slot}/${key}`,
              value: item[key],
            });
    }
    await host.api("/api/base/players/" + encodeURIComponent(selected.value), {
      method: "PATCH",
      json: { ops },
    });
    await open({ username: selected.value });
    host.state.notice = "已保存";
  } catch (err) {
    localError.value = err.message;
  } finally {
    busy.value = false;
  }
}
async function action(name) {
  const fields = {
    kick: ["原因", "reason"],
    ban: ["原因", "reason"],
    group: ["目标用户组", "group"],
    password: ["新密码", "password"],
    rename: ["新名称", "newName"],
    uuid: ["UUID（留空清除）", "uuid"],
  };
  const params = new URLSearchParams({ player: selected.value });
  if (fields[name]) {
    const value = prompt(fields[name][0]);
    if (value === null) return;
    params.set(fields[name][1], value);
  } else if (
    !confirm(
      `确认${name === "delete" ? "删除账号" : "清空角色"} ${selected.value}？`,
    )
  )
    return;
  try {
    await host.api(`/api/base/players/${name}?${params}`);
    host.state.notice = "操作已完成";
    close();
    await refresh();
  } catch (err) {
    localError.value = err.message;
  }
}
async function exportPlr() {
  try {
    const result = await host.api(
      "/api/base/players/export?" +
        new URLSearchParams({ player: selected.value, to: "download" }),
    );
    const data = result.plrBase64 || result.base64 || result.data?.base64;
    if (!data) throw new Error("未收到存档");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(
      new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))]),
    );
    a.download = selected.value + ".plr";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  } catch (err) {
    localError.value = err.message;
  }
}
async function importPlr(event) {
  const file = event.target.files[0];
  if (!file) return;
  if (!confirm("导入会覆盖该玩家的角色，继续？")) return;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let encoded = "";
    for (let i = 0; i < bytes.length; i += 8192)
      encoded += String.fromCharCode(...bytes.subarray(i, i + 8192));
    await host.api("/api/base/players/import", {
      method: "POST",
      json: {
        player: selected.value,
        plrBase64: btoa(encoded),
      },
    });
    await open({ username: selected.value });
  } catch (err) {
    localError.value = err.message;
  }
}
</script>
<template>
  <UiCard title="玩家"
    ><form
      class="toolbar"
      @submit.prevent="
        page = 1;
        refresh();
      "
    >
      <input
        v-model="keyword"
        placeholder="搜索玩家"
        aria-label="搜索玩家"
      /><button>搜索</button
      ><label class="filter"
        >仅在线<input v-model="onlineOnly" type="checkbox"
      /></label>
    </form>
    <UiResource :loading="loading" :error="error" @retry="refresh"
      ><div class="table-scroll">
        <table>
          <thead>
            <tr>
              <th>玩家</th>
              <th>用户组</th>
              <th>状态</th>
              <th v-for="column in columns" :key="column.key">
                {{ column.title }}
              </th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="user in users" :key="user.ID || user.username">
              <td>{{ user.Username || user.username }}</td>
              <td>{{ user.Usergroup || user.group }}</td>
              <td>{{ user.IsOnline ? "在线" : "离线" }}</td>
              <td v-for="column in columns" :key="column.key">
                <component :is="column.component" :account="user" />
              </td>
              <td><button @click="open(user)">查看详情</button></td>
            </tr>
          </tbody>
        </table>
        <p v-if="!users.length" class="muted">没有匹配的玩家。</p>
      </div>
      <UiPager
        v-model:page="page"
        :total="Number(data?.total || 0)" /></UiResource
  ></UiCard>
  <UiModal v-if="detail" :title="selected" @close="close"
    ><div class="toolbar">
      <button
        v-for="item in [
          { id: 'account', title: '账号' },
          { id: 'stats', title: '角色属性' },
          { id: 'inventory', title: '背包' },
          { id: 'tools', title: '导入与预设' },
        ]"
        :key="item.id"
        :class="{ primary: tab === item.id }"
        @click="tab = item.id"
      >
        {{ item.title }}
      </button>
    </div>
    <p v-if="localError" class="error" role="alert">{{ localError }}</p>
    <div v-if="tab === 'account'" class="stack">
      <dl>
        <template v-for="(value, key) in detail.account" :key="key"
          ><dt>{{ accountLabels[key] || key }}</dt>
          <dd>{{ value }}</dd></template
        >
      </dl>
      <IpDetails :account="detail.account" />
      <div class="actions">
        <button
          v-for="item in [
            { id: 'kick', title: '踢出' },
            { id: 'ban', title: '封禁' },
            { id: 'group', title: '修改用户组' },
            { id: 'password', title: '修改密码' },
            { id: 'rename', title: '重命名' },
            { id: 'uuid', title: '修改 UUID' },
            { id: 'clearcharacter', title: '清空角色' },
            { id: 'delete', title: '删除账号' },
          ]"
          :key="item.id"
          :class="{
            danger: ['kick', 'ban', 'clearcharacter', 'delete'].includes(
              item.id,
            ),
          }"
          @click="action(item.id)"
        >
          {{ item.title }}</button
        ><button @click="exportPlr">导出 PLR</button
        ><button @click="fileInput.click()">导入 PLR</button
        ><input
          ref="fileInput"
          hidden
          type="file"
          accept=".plr"
          @change="importPlr"
        />
      </div>
      <UiCard
        v-for="section in sections"
        :key="section.key"
        :title="section.title"
        ><component
          :is="section.component"
          :account="detail.account"
          :document="detail"
      /></UiCard>
    </div>
    <PlayerTools
      v-else-if="tab === 'tools'"
      :document="detail"
      :username="selected"
      @refresh="open({ username: selected })"
    />
    <div v-else-if="detail.exists === false">
      该账号尚无角色数据。可导入 PLR 存档创建角色。
    </div>
    <div v-else-if="tab === 'stats'" class="grid">
      <label v-for="(value, key) in detail.stats" :key="key"
        >{{ key
        }}<input
          v-if="typeof value === 'boolean'"
          v-model="detail.stats[key]"
          type="checkbox" /><input
          v-else
          v-model.number="detail.stats[key]"
          type="number"
      /></label>
    </div>
    <div v-else>
      <div class="inventory">
        <button
          v-for="item in detail.inventory"
          :key="item.slot"
          :class="{ occupied: item.netID }"
          @click="detail.editSlot = item.slot"
        >
          {{ item.netID || "—"
          }}<small v-if="item.stack">×{{ item.stack }}</small>
        </button>
      </div>
      <template v-for="item in detail.inventory" :key="item.slot"
        ><div v-if="item.slot === detail.editSlot" class="grid">
          <label
            >物品 ID<input
              v-model.number="item.netID"
              type="number"
              min="0" /></label
          ><label
            >数量<input
              v-model.number="item.stack"
              type="number"
              min="0" /></label
          ><label
            >前缀<input
              v-model.number="item.prefix"
              type="number"
              min="0" /></label
          ><label
            >收藏<input v-model="item.favorited" type="checkbox"
          /></label></div
      ></template>
    </div>
    <button
      v-if="['stats', 'inventory'].includes(tab) && detail.exists !== false"
      class="primary"
      :disabled="busy"
      @click="save"
    >
      保存修改
    </button></UiModal
  >
</template>
<style scoped>
.filter {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
}
dl {
  display: grid;
  grid-template-columns: 100px 1fr;
  gap: 8px;
}
dt {
  color: var(--muted);
}
dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.inventory {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(58px, 1fr));
  gap: 6px;
  margin-bottom: 20px;
}
.inventory button {
  height: 58px;
  padding: 4px;
  font-size: 12px;
}
.inventory small {
  display: block;
}
.occupied {
  border-color: var(--accent) !important;
}
</style>
