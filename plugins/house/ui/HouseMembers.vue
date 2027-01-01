<script setup>
import { computed, ref, watch } from "vue";
import { UiPager } from "@tsweb/client";
const props = defineProps({
  house: Object,
  busy: Boolean,
  ready: Boolean,
  saved: Number,
});
const emit = defineEmits(["change"]);
const search = ref(""),
  role = ref("all"),
  page = ref(1),
  accountName = ref(""),
  addRole = ref("user"),
  transferOpen = ref(false),
  newAuthor = ref("");
const rows = computed(() => [
  ...(props.house.owners || []).map((id, i) => ({
    id,
    name: props.house.ownerNames?.[i] || `账号 #${id}`,
    role: "owner",
  })),
  ...(props.house.users || []).map((id, i) => ({
    id,
    name: props.house.userNames?.[i] || `账号 #${id}`,
    role: "user",
  })),
]);
const filtered = computed(() =>
  rows.value.filter(
    (r) =>
      (role.value === "all" || role.value === r.role) &&
      `${r.name} ${r.id}`.toLowerCase().includes(search.value.toLowerCase()),
  ),
);
const visible = computed(() =>
  filtered.value.slice((page.value - 1) * 8, page.value * 8),
);
watch([search, role], () => (page.value = 1));
watch(
  () => filtered.value.length,
  (n) => (page.value = Math.max(1, Math.min(page.value, Math.ceil(n / 8)))),
);
watch(
  () => props.saved,
  () => {
    accountName.value = "";
    newAuthor.value = "";
    transferOpen.value = false;
  },
);
function add() {
  if (props.busy || !props.ready || !accountName.value.trim()) return;
  emit("change", {
    role: addRole.value,
    action: "add",
    accountName: accountName.value.trim(),
  });
}
function remove(row) {
  if (
    props.busy ||
    !props.ready ||
    !confirm(
      `移除「${row.name}」的${row.role === "owner" ? "共有者" : "共享成员"}权限？`,
    )
  )
    return;
  emit("change", { role: row.role, action: "remove", accountId: row.id });
}
function transfer() {
  if (
    props.busy ||
    !props.ready ||
    !newAuthor.value.trim() ||
    !confirm(
      `将房屋「${props.house.name}」的房主改为「${newAuthor.value.trim()}」？原房主将不再自动拥有房主权限。`,
    )
  )
    return;
  emit("change", {
    role: "author",
    action: "transfer",
    accountName: newAuthor.value.trim(),
  });
}
</script>
<template>
  <section class="members-editor" aria-label="房主与共享成员配置">
    <div class="author-card">
      <div>
        <small>房主</small
        ><strong>{{ house.authorName || `账号 #${house.author}` }}</strong
        ><span>账号 #{{ house.author }}</span>
      </div>
      <button
        :disabled="busy || !ready"
        :aria-expanded="transferOpen"
        @click="transferOpen = !transferOpen"
      >
        更换房主
      </button>
    </div>
    <form
      v-if="transferOpen"
      class="author-transfer"
      @submit.prevent="transfer"
    >
      <label
        >新房主游戏账号<input
          v-model="newAuthor"
          :disabled="busy || !ready"
          maxlength="100"
          autocomplete="off"
          placeholder="输入完整游戏账号名"
      /></label>
      <p>确认后立即生效；原房主不会自动保留权限。</p>
      <div>
        <button type="button" :disabled="busy" @click="transferOpen = false">
          取消</button
        ><button
          class="primary"
          :disabled="busy || !ready || !newAuthor.trim()"
        >
          确认更换
        </button>
      </div>
    </form>
    <form class="member-add" @submit.prevent="add">
      <h3>添加成员</h3>
      <div>
        <label
          >游戏账号<input
            v-model="accountName"
            :disabled="busy || !ready"
            maxlength="100"
            placeholder="完整游戏账号名"
            autocomplete="off"
        /></label>
        <label
          >权限角色<select v-model="addRole" :disabled="busy || !ready">
            <option value="user">共享成员</option>
            <option value="owner">共有者</option>
          </select></label
        >
        <button
          class="primary"
          :disabled="busy || !ready || !accountName.trim()"
        >
          添加
        </button>
      </div>
      <p>
        共有者可管理房屋及共享成员；共享成员可使用房屋。添加、移除均立即保存。
      </p>
    </form>
    <div class="member-list-tools">
      <label
        >查找成员<input
          v-model="search"
          placeholder="搜索账号名或编号"
          aria-label="查找成员" /></label
      ><label
        >角色<select v-model="role" aria-label="筛选成员角色">
          <option value="all">全部角色</option>
          <option value="owner">共有者</option>
          <option value="user">共享成员</option>
        </select></label
      >
    </div>
    <p class="member-count">共 {{ filtered.length }} 项 · 每页 8 项</p>
    <ul v-if="visible.length" class="member-rows">
      <li v-for="row in visible" :key="`${row.role}:${row.id}`">
        <span class="member-name"
          ><strong>{{ row.name }}</strong
          ><small>账号 #{{ row.id }}</small></span
        >
        <span class="member-role">{{
          row.role === "owner" ? "共有者" : "共享成员"
        }}</span>
        <button
          class="danger"
          :disabled="busy || !ready"
          :aria-label="`移除${row.name}的${row.role === 'owner' ? '共有者' : '共享成员'}权限`"
          @click="remove(row)"
        >
          移除
        </button>
      </li>
    </ul>
    <p v-else class="member-empty">
      {{ rows.length ? "没有匹配的成员" : "尚未添加共有者或共享成员" }}
    </p>
    <UiPager
      :page="page"
      :total="filtered.length"
      :size="8"
      @update:page="page = $event"
    />
  </section>
</template>
<style scoped>
.members-editor {
  min-width: 0;
  padding-bottom: 8px;
}
.author-card {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 16px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--surface);
}
.author-card small,
.author-card span {
  display: block;
  color: var(--muted);
  font-size: 11px;
}
.author-card strong {
  display: block;
  margin: 6px 0;
  font-size: 15px;
  overflow-wrap: anywhere;
}
h3 {
  font-size: 14px;
  margin: 0 0 12px;
}
.member-add {
  margin: 22px 0;
}
.member-add > div {
  display: flex;
  align-items: flex-end;
  gap: 10px;
}
.member-add label:first-child {
  flex: 1;
}
label {
  display: grid;
  gap: 7px;
  font-size: 12px;
  color: var(--muted);
  min-width: 0;
}
input,
select {
  width: 100%;
  box-sizing: border-box;
  padding: 9px 10px;
  color: var(--text);
  background: var(--input);
  border: 1px solid var(--border);
  border-radius: 4px;
  min-width: 0;
}
input:focus-visible,
select:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
p {
  font-size: 12px;
  color: var(--muted);
  line-height: 1.6;
}
.author-transfer {
  padding: 16px;
  margin-top: 8px;
  border: 1px solid var(--border);
  border-radius: 7px;
}
.author-transfer > div {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.member-list-tools {
  display: flex;
  gap: 12px;
  align-items: flex-end;
}
.member-list-tools label:first-child {
  flex: 1;
}
.member-rows {
  list-style: none;
  padding: 0;
  margin: 0;
}
.member-rows li {
  display: flex;
  align-items: center;
  gap: 12px;
  border-bottom: 1px solid var(--border);
  padding: 13px 0;
}
.member-name {
  flex: 1;
  min-width: 0;
}
.member-name strong {
  font-size: 13px;
  display: block;
  overflow-wrap: anywhere;
}
.member-name small {
  display: block;
  color: var(--muted);
  font-size: 10px;
  margin-top: 4px;
}
.member-role {
  color: var(--muted);
  font-size: 11px;
  white-space: nowrap;
}
.member-empty {
  text-align: center;
  padding: 32px 12px;
  border: 1px dashed var(--border);
  border-radius: 6px;
}
.danger {
  color: var(--danger, #c74c4c);
}
.primary {
  background: var(--accent);
  color: white;
  border-color: var(--accent);
}
@media (max-width: 680px) {
  .member-add > div {
    flex-wrap: wrap;
  }
  .member-add label:first-child {
    flex-basis: 100%;
  }
  .member-add label:nth-child(2) {
    flex: 1;
  }
  .member-rows li {
    gap: 8px;
  }
  .member-rows button {
    padding: 6px 8px;
  }
}
</style>
