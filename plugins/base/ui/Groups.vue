<script setup>
import UiSelect from "../../../client/ui/UiSelect.vue";
import {
  ref,
  shallowRef,
  computed,
  watch,
  nextTick,
  onMounted,
  onUnmounted,
} from "vue";
import { useHost, useResource, rows, UiResource, UiModal } from "@tsweb/client";
import { getPermissionName, searchPermissions } from "../client/permissions.js";
import GroupDetailsDialog from "./GroupDetailsDialog.vue";
const host = useHost();
const permissionPreviewLimit = 5;
const detailName = ref(null),
  detailOpen = ref(false),
  detailOrigin = ref(null),
  detailDraft = ref(null),
  detailSnapshot = ref(null),
  detailNotice = ref("");
const detailSource = shallowRef(null),
  groupCards = new Map();
function registerCard(element, name) {
  if (element) groupCards.set(name, element);
  else groupCards.delete(name);
}
const detailGroup = computed(
  () =>
    groups.value.find((g) => g.groupName === detailName.value) ||
    detailSnapshot.value,
);
function openDetails(group, event) {
  if (busy.value || detailName.value !== null) return;
  closeDialogs();
  detailSource.value = event.currentTarget;
  detailSource.value.focus({ preventScroll: true });
  const rect = detailSource.value.getBoundingClientRect();
  detailOrigin.value = {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
  };
  detailName.value = group.groupName;
  detailSnapshot.value = group;
  detailDraft.value = {
    groupName: group.groupName,
    parent: group.parent,
    chatColor: group.chatColor,
    prefix: group.prefix,
    suffix: group.suffix,
  };
  detailNotice.value = "";
  detailOpen.value = true;
}
function closeDetails() {
  closeDialogs();
  detailOpen.value = false;
  detailSource.value = groupCards.get(detailName.value) || detailSource.value;
  if (detailSource.value?.isConnected) {
    const rect = detailSource.value.getBoundingClientRect();
    detailOrigin.value = {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    };
  }
}
function clearDetails() {
  detailName.value = null;
  detailSnapshot.value = null;
  detailDraft.value = null;
}
function saveDetails() {
  const payload = { ...detailDraft.value };
  detailNotice.value = "";
  return mutate(async (post, active) => {
    if (await post("update", payload)) {
      if (active()) {
        detailNotice.value = "已保存";
        await refresh();
      }
    }
  });
}
const { data, loading, error, refresh } = useResource(
  (signal) => host.api("/api/base/groups/list", { signal }),
  { server: true },
);
const splitPermissions = (value) =>
  (Array.isArray(value) ? value : String(value || "").split(","))
    .map((p) => p.trim())
    .filter(Boolean);
const groups = computed(() =>
  rows(data.value, "groups").map((g) => ({
    groupName: g.GroupName ?? g.groupName ?? g.Name ?? g.name ?? "",
    parent: g.Parent ?? g.parent ?? "",
    chatColor: g.ChatColor ?? g.chatColor ?? "",
    prefix: g.Prefix ?? g.prefix ?? "",
    suffix: g.Suffix ?? g.suffix ?? "",
    permissions: splitPermissions(
      g.Commands ?? g.commands ?? g.Permissions ?? g.permissions,
    ),
  })),
);
const draft = ref(null),
  creating = ref(false),
  busy = ref(false),
  localError = ref("");
const permissionTarget = ref(null),
  permissionInput = ref(""),
  suggestionsOpen = ref(false);
const suggestions = computed(() =>
  suggestionsOpen.value
    ? searchPermissions(permissionInput.value.trim()).slice(0, 30)
    : [],
);
const deleting = ref(null),
  quickAdd = ref(false),
  quickTarget = ref(""),
  quickTab = ref("normal"),
  selected = ref([]);
const availableGroups = computed(() =>
  groups.value.filter((g) => g.groupName.toLowerCase() !== "guest"),
);
const normalPermissions = [
  "tshock.npc.hurttown",
  "tshock.npc.spawnpets",
  "tshock.npc.startdd2",
  "tshock.npc.startinvasion",
  "tshock.npc.summonboss",
  "tshock.tp.demonconch",
  "tshock.tp.magicconch",
  "tshock.tp.pylon",
  "tshock.tp.rod",
  "tshock.tp.tppotion",
  "tshock.tp.wormhole",
  "tshock.world.movenpc",
  "tshock.world.time.usemoondial",
  "tshock.world.time.usesundial",
  "tshock.world.worldupgrades",
];
const tpPermissions = [
  "tshock.tp.self",
  "tshock.tp.block",
  "tshock.tp.spawn",
  "tshock.tp.home",
];
const quickPermissions = computed(() =>
  quickTab.value === "normal" ? normalPermissions : tpPermissions,
);
const menu = ref(null),
  menuElement = ref(null);
let generation = 0,
  controller;
function invalidate() {
  generation++;
  controller?.abort();
  busy.value = false;
  localError.value = "";
}
function closeDialogs() {
  invalidate();
  draft.value = null;
  permissionTarget.value = null;
  deleting.value = null;
  quickAdd.value = false;
  menu.value = null;
  suggestionsOpen.value = false;
}
function edit(group) {
  closeDialogs();
  creating.value = !group;
  draft.value = group
    ? {
        groupName: group.groupName,
        parent: group.parent,
        chatColor: group.chatColor,
        prefix: group.prefix,
        suffix: group.suffix,
      }
    : {
        groupName: "",
        parent: "",
        chatColor: "255,255,255",
        prefix: "",
        suffix: "",
        commands: "",
      };
}
// Capture the server once. Closing, switching or unmounting cancels follow-up mutations.
async function mutate(run) {
  if (busy.value) return;
  busy.value = true;
  localError.value = "";
  const current = ++generation,
    serverId = host.state.serverId;
  controller = new AbortController();
  const signal = controller.signal;
  const active = () =>
    current === generation &&
    serverId === host.state.serverId &&
    !signal.aborted;
  const post = async (path, json) => {
    if (!active()) return false;
    const result = await host.api("/api/base/groups/" + path, {
      method: "POST",
      json,
      signal,
      headers: { "x-server-id": serverId },
    });
    if (!active()) return false;
    if (result?.error || Number(result?.status) >= 400)
      throw new Error(result.error || result.response || "操作失败");
    return true;
  };
  try {
    await run(post, active);
  } catch (err) {
    if (active() && err.name !== "AbortError") localError.value = err.message;
  } finally {
    if (active()) busy.value = false;
  }
}
function save() {
  const payload = { ...draft.value },
    path = creating.value ? "create" : "update";
  return mutate(async (post, active) => {
    if (await post(path, payload)) {
      draft.value = null;
      if (active()) await refresh();
    }
  });
}
function openPermission(group) {
  closeDialogs();
  permissionTarget.value = group.groupName;
  permissionInput.value = "";
}
function choosePermission(key) {
  permissionInput.value = key;
  suggestionsOpen.value = false;
}
function addPermission() {
  const permission = permissionInput.value.trim(),
    groupName = permissionTarget.value;
  if (!permission) return;
  return mutate(async (post, active) => {
    if (await post("permission/add", { groupName, permission })) {
      permissionTarget.value = null;
      if (active()) await refresh();
    }
  });
}
function removePermission() {
  const { groupName, permission } = menu.value;
  menu.value = null;
  return mutate(async (post, active) => {
    if (
      (await post("permission/remove", { groupName, permission })) &&
      active()
    )
      await refresh();
  });
}
function removeGroup() {
  const groupName = deleting.value;
  return mutate(async (post, active) => {
    if (await post("delete", { groupName })) {
      deleting.value = null;
      if (active()) await refresh();
      if (active() && detailName.value === groupName) closeDetails();
    }
  });
}
function switchTab(tab) {
  quickTab.value = tab;
  selected.value = [...quickPermissions.value];
}
function openQuickAdd() {
  closeDialogs();
  quickTarget.value = "";
  switchTab("normal");
  quickAdd.value = true;
}
function addQuickPermissions() {
  const groupName = quickTarget.value,
    permissions = [...selected.value];
  if (!groupName || !permissions.length) return;
  return mutate(async (post, active) => {
    const failed = [];
    let succeeded = 0;
    for (const permission of permissions) {
      if (!active()) return;
      try {
        if (!(await post("permission/add", { groupName, permission }))) return;
        succeeded++;
      } catch (err) {
        if (!active()) return;
        failed.push({ permission, message: err.message });
      }
    }
    if (!active()) return;
    if (failed.length) {
      selected.value = failed.map((item) => item.permission);
      localError.value = `成功添加 ${succeeded} 个权限，失败 ${failed.length} 个：${failed[0].message}`;
    } else quickAdd.value = false;
    await refresh();
  });
}
async function openMenu(event, groupName, permission) {
  event.preventDefault();
  event.stopPropagation();
  if (busy.value) return;
  menu.value = { groupName, permission, x: event.clientX, y: event.clientY };
  await nextTick();
  if (!menu.value || !menuElement.value) return;
  const rect = menuElement.value.getBoundingClientRect();
  menu.value.x = Math.max(
    8,
    Math.min(menu.value.x, window.innerWidth - rect.width - 8),
  );
  menu.value.y = Math.max(
    8,
    Math.min(menu.value.y, window.innerHeight - rect.height - 8),
  );
  menuElement.value.querySelector("button")?.focus();
}
async function copyPermission() {
  const permission = menu.value.permission;
  menu.value = null;
  try {
    await navigator.clipboard.writeText(permission);
  } catch {
    localError.value = "复制失败，请手动复制权限名称：" + permission;
  }
}
function dismissMenu(event) {
  if (event.key === "Escape" && menu.value) {
    menu.value = null;
    event.stopImmediatePropagation();
    return;
  }
  if (event.type === "keydown" && event.key !== "Escape") return;
  if (event.key === "Escape" || !menuElement.value?.contains(event.target))
    menu.value = null;
}
watch(
  () => host.state.serverId,
  () => {
    closeDialogs();
    detailOpen.value = false;
    clearDetails();
  },
  { flush: "sync" },
);
onMounted(() => {
  document.addEventListener("click", dismissMenu);
  document.addEventListener("keydown", dismissMenu);
});
onUnmounted(() => {
  invalidate();
  document.removeEventListener("click", dismissMenu);
  document.removeEventListener("keydown", dismissMenu);
});
</script>
<template>
  <div class="group-manager">
    <div class="header">
      <h2>组管理</h2>
      <div class="header-actions">
        <button
          class="btn-quick"
          :disabled="busy || loading"
          @click="openQuickAdd"
        >
          <svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" /></svg
          >快速添加权限
        </button>
        <button class="btn-primary" :disabled="busy" @click="edit()">
          <svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" /></svg>创建组
        </button>
      </div>
    </div>
    <p
      v-if="
        localError &&
        !detailOpen &&
        !draft &&
        permissionTarget === null &&
        !quickAdd &&
        !deleting
      "
      class="error-message"
      role="alert"
    >
      {{ localError }}
    </p>
    <UiResource :loading="loading" :error="error" @retry="refresh">
      <div class="groups-grid">
        <article
          v-for="group in groups"
          :key="group.groupName"
          :ref="(el) => registerCard(el, group.groupName)"
          class="group-card"
          :class="{ 'detail-source': detailName === group.groupName }"
          role="button"
          tabindex="0"
          aria-haspopup="dialog"
          :aria-label="'查看 ' + group.groupName + ' 的组详情'"
          :aria-expanded="detailName === group.groupName"
          @click="openDetails(group, $event)"
          @keydown.enter.self.prevent="openDetails(group, $event)"
          @keydown.space.self.prevent="openDetails(group, $event)"
        >
          <div class="group-header">
            <h3>{{ group.groupName }}</h3>
            <span class="group-count"
              >{{ group.permissions.length }} 项权限</span
            >
          </div>
          <div class="group-info">
            <div v-if="group.parent" class="info-row">
              <span class="label">父组</span><span>{{ group.parent }}</span>
            </div>
            <div v-if="group.chatColor" class="info-row">
              <span class="label">颜色</span><span>{{ group.chatColor }}</span>
            </div>
            <div v-if="group.prefix" class="info-row">
              <span class="label">前缀</span><span>{{ group.prefix }}</span>
            </div>
            <div v-if="group.suffix" class="info-row">
              <span class="label">后缀</span><span>{{ group.suffix }}</span>
            </div>
          </div>
          <div class="group-permissions">
            <div class="permissions-header">
              <span class="label">权限</span>
            </div>
            <div class="permissions-list">
              <span
                v-for="perm in group.permissions.slice(
                  0,
                  permissionPreviewLimit,
                )"
                :key="perm"
                class="permission-tag"
                :class="{ negated: perm.startsWith('!') }"
                :title="
                  perm + ' (' + getPermissionName(perm.replace(/^!/, '')) + ')'
                "
                >{{ perm }} ({{
                  getPermissionName(perm.replace(/^!/, ""))
                }})</span
              ><span v-if="!group.permissions.length" class="no-permissions"
                >无权限</span
              >
            </div>
          </div>
          <div class="group-card-footer">
            <span>{{
              group.permissions.length > permissionPreviewLimit
                ? `还有 ${group.permissions.length - permissionPreviewLimit} 项权限`
                : "查看组详情"
            }}</span
            ><svg aria-hidden="true" viewBox="0 0 24 24">
              <path d="M7 17 17 7M7 7h10v10" />
            </svg>
          </div>
        </article>
        <div v-if="!groups.length" class="empty-state">
          <svg viewBox="0 0 24 24">
            <circle cx="12" cy="12" r="10" />
            <path d="M12 8v4M12 16h.01" />
          </svg>
          <p>暂无组数据</p>
        </div>
      </div>
    </UiResource>
    <GroupDetailsDialog
      v-if="detailGroup"
      :open="detailOpen"
      :title="detailGroup.groupName"
      :origin="detailOrigin"
      :return-focus="detailSource"
      @close="closeDetails"
      @closed="clearDetails"
    >
      <div class="group-detail-content">
        <section class="group-detail-info">
          <h3>组信息</h3>
          <form
            class="group-form group-detail-form"
            @submit.prevent="saveDetails"
          >
            <fieldset :disabled="busy">
              <label
                >组名<input :value="detailDraft.groupName" disabled
              /></label>
              <label
                >父组<input
                  v-model="detailDraft.parent"
                  placeholder="输入父组名称"
              /></label>
              <label
                >聊天颜色<input
                  v-model="detailDraft.chatColor"
                  placeholder="例如: 255,255,255"
              /></label>
              <label
                >前缀<input v-model="detailDraft.prefix" placeholder="输入前缀"
              /></label>
              <label
                >后缀<input v-model="detailDraft.suffix" placeholder="输入后缀"
              /></label>
            </fieldset>
            <p v-if="detailNotice" role="status" class="detail-notice">
              {{ detailNotice }}
            </p>
            <div class="detail-form-actions">
              <button class="btn-primary" :disabled="busy">
                {{ busy ? "保存中…" : "保存修改" }}</button
              ><button
                type="button"
                class="danger"
                title="删除"
                :disabled="busy"
                @click="
                  closeDialogs();
                  deleting = detailName;
                "
              >
                删除组
              </button>
            </div>
          </form>
        </section>
        <section class="group-detail-permissions">
          <div class="permissions-header">
            <h3>
              权限
              <span class="group-count">{{
                detailGroup.permissions.length
              }}</span>
            </h3>
            <button
              class="btn-add-small"
              :disabled="busy"
              @click="openPermission(detailGroup)"
            >
              添加权限
            </button>
          </div>
          <div class="permissions-list expanded">
            <button
              v-for="perm in detailGroup.permissions"
              :key="perm"
              class="permission-tag"
              :class="{ negated: perm.startsWith('!') }"
              :disabled="busy"
              @click="openMenu($event, detailGroup.groupName, perm)"
              @contextmenu="openMenu($event, detailGroup.groupName, perm)"
            >
              {{ perm }} ({{
                getPermissionName(perm.replace(/^!/, ""))
              }})</button
            ><span v-if="!detailGroup.permissions.length" class="no-permissions"
              >无权限</span
            >
          </div>
        </section>
      </div>
      <p
        v-if="localError && !draft && permissionTarget === null && !deleting"
        class="error-message"
        role="alert"
      >
        {{ localError }}
      </p>
    </GroupDetailsDialog>
    <Teleport to="#tsweb-overlays"
      ><div
        v-if="menu"
        ref="menuElement"
        class="context-menu"
        role="menu"
        :style="{ left: menu.x + 'px', top: menu.y + 'px' }"
      >
        <button role="menuitem" @click="copyPermission">复制权限名称</button
        ><button class="danger" role="menuitem" @click="removePermission">
          删除权限
        </button>
      </div></Teleport
    >
    <UiModal
      v-if="draft"
      :title="creating ? '创建组' : '编辑组'"
      @close="closeDialogs"
    >
      <form class="group-form group-edit-form" @submit.prevent="save">
        <fieldset :disabled="busy">
          <label
            >组名<input
              v-model="draft.groupName"
              :disabled="!creating"
              placeholder="输入组名"
              required
          /></label>
          <label
            >父组<input v-model="draft.parent" placeholder="输入父组名称"
          /></label>
          <label
            >聊天颜色<input
              v-model="draft.chatColor"
              placeholder="例如: 255,255,255"
          /></label>
          <label
            >前缀<input v-model="draft.prefix" placeholder="输入前缀"
          /></label>
          <label
            >后缀<input v-model="draft.suffix" placeholder="输入后缀"
          /></label>
          <label v-if="creating"
            >权限<input
              v-model="draft.commands"
              placeholder="用逗号分隔的权限列表"
          /></label>
        </fieldset>
        <p v-if="localError" class="error-message" role="alert">
          {{ localError }}
        </p>
        <div class="modal-footer">
          <button type="button" @click="closeDialogs">取消</button
          ><button class="btn-primary" :disabled="busy">
            {{ busy ? "保存中…" : creating ? "创建" : "保存" }}
          </button>
        </div>
      </form>
    </UiModal>
    <UiModal
      v-if="permissionTarget !== null"
      :title="'添加权限 - ' + permissionTarget"
      @close="closeDialogs"
    >
      <form
        class="group-form group-permission-form"
        @submit.prevent="addPermission"
      >
        <label
          >权限名称<input
            v-model="permissionInput"
            :disabled="busy"
            aria-label="权限名称"
            placeholder="输入权限名称或中文描述..."
            autocomplete="off"
            @input="suggestionsOpen = true"
            @keydown.escape="suggestionsOpen = false"
        /></label>
        <div
          v-if="suggestions.length"
          class="suggestions-dropdown"
          aria-label="权限建议"
        >
          <button
            v-for="item in suggestions"
            :key="item.key"
            type="button"
            class="suggestion-item"
            @click="choosePermission(item.key)"
          >
            <span>{{ item.key }}</span
            ><span>{{ item.value }}</span>
          </button>
        </div>
        <p v-if="localError" class="error-message" role="alert">
          {{ localError }}
        </p>
        <div class="modal-footer">
          <button type="button" @click="closeDialogs">取消</button
          ><button
            class="btn-primary"
            :disabled="busy || !permissionInput.trim()"
          >
            {{ busy ? "添加中…" : "添加" }}
          </button>
        </div>
      </form>
    </UiModal>
    <UiModal v-if="quickAdd" title="快速添加合理权限" @close="closeDialogs">
      <form
        class="group-form group-quick-form"
        @submit.prevent="addQuickPermissions"
      >
        <fieldset :disabled="busy">
          <label>
            选择目标组
            <UiSelect
              v-model="quickTarget"
              label="选择目标组"
              placeholder="请选择组"
              search-label="搜索用户组"
              :disabled="busy"
              :options="availableGroups.map(({ groupName }) => ({ value: groupName, label: groupName }))"
            />
          </label>
          <div class="quick-add-tabs" role="tablist" aria-label="权限分类">
            <button
              type="button"
              role="tab"
              :aria-selected="quickTab === 'normal'"
              :class="{ active: quickTab === 'normal' }"
              @click="switchTab('normal')"
            >
              常规权限</button
            ><button
              type="button"
              role="tab"
              :aria-selected="quickTab === 'tp'"
              :class="{ active: quickTab === 'tp' }"
              @click="switchTab('tp')"
            >
              TP系列权限
            </button>
          </div>
          <p class="quick-add-desc">
            {{
              quickTab === "normal"
                ? "选择需要添加的合理权限（默认全选）:"
                : "选择需要添加的TP权限（默认全选）:"
            }}
          </p>
          <div class="permission-grid">
            <label
              v-for="perm in quickPermissions"
              :key="perm"
              class="permission-card"
              :class="{ selected: selected.includes(perm) }"
              ><input v-model="selected" type="checkbox" :value="perm" /><span
                ><strong>{{ getPermissionName(perm) }}</strong
                ><code>{{ perm }}</code></span
              ></label
            >
          </div>
        </fieldset>
        <p v-if="localError" class="error-message" role="alert">
          {{ localError }}
        </p>
        <div class="modal-footer">
          <span class="selection-count"
            >已选择 {{ selected.length }} 个权限</span
          ><button type="button" @click="closeDialogs">取消</button
          ><button
            class="btn-quick"
            :disabled="busy || !quickTarget || !selected.length"
          >
            {{ busy ? "添加中…" : "添加所选权限" }}
          </button>
        </div>
      </form>
    </UiModal>
    <UiModal v-if="deleting" title="删除组" @close="closeDialogs"
      ><p>确定要删除组「{{ deleting }}」吗？</p>
      <p v-if="localError" class="error-message" role="alert">
        {{ localError }}
      </p>
      <div class="modal-footer">
        <button @click="closeDialogs">取消</button
        ><button class="danger" :disabled="busy" @click="removeGroup">
          删除
        </button>
      </div></UiModal
    >
  </div>
</template>
<style scoped>
.group-manager {
  padding: 24px;
  min-width: 0;
}
.header,
.header-actions,
.group-header,
.group-actions,
.permissions-header,
.modal-footer {
  display: flex;
  align-items: center;
}
.header {
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 24px;
  flex-wrap: wrap;
}
.header h2 {
  margin: 0;
  font-size: 1.5rem;
  font-weight: 600;
}
.header-actions {
  gap: 12px;
  flex-wrap: wrap;
}
.group-manager svg {
  width: 16px;
  height: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
  flex-shrink: 0;
}
.btn-primary,
.btn-quick,
.btn-add-small {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  background: var(--primary);
  color: white;
  border: none;
  font-weight: 500;
}
.btn-primary,
.btn-quick {
  padding: 10px 18px;
}
.btn-quick {
  background: var(--ok);
  color: var(--bg);
}
.groups-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(340px, 100%), 1fr));
  gap: 20px;
  align-items: start;
}
.group-card {
  cursor: pointer;
  background: var(--surface);
  border: 1px solid var(--border-light);
  border-radius: 12px;
  padding: 20px;
  min-width: 0;
  transition:
    border-color 0.2s,
    box-shadow 0.2s;
}
.group-card:hover {
  border-color: var(--accent);
  box-shadow: var(--shadow-md);
}
.group-card:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 4px;
}
.group-card.detail-source {
  opacity: 0;
  pointer-events: none;
}
.group-count {
  color: var(--subtle);
  font-size: 12px;
  font-weight: 400;
}
.group-card-footer {
  display: flex;
  justify-content: space-between;
  color: var(--accent);
  font-size: 12px;
  margin-top: 18px;
  padding-top: 12px;
  border-top: 1px solid var(--border-light);
}
.group-detail-content {
  display: grid;
  grid-template-columns: minmax(220px, 0.8fr) minmax(0, 1.4fr);
  gap: 28px;
}
.group-detail-content h3 {
  margin: 0 0 18px;
  font-size: 15px;
}
.group-detail-permissions {
  min-width: 0;
}
.group-detail-permissions .permissions-header h3 {
  margin: 0;
}
.group-detail-permissions .permissions-list {
  align-content: start;
}
.group-detail-permissions .permission-tag {
  padding: 6px 12px;
  text-align: left;
  font-size: 0.85rem;
  background: var(--surface-raised);
  border: 1px solid transparent;
  border-radius: 6px;
}
.group-detail-permissions .permission-tag.negated {
  border-color: var(--danger);
}
.detail-form-actions {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}
.detail-notice {
  color: var(--ok);
}
.group-header {
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
}
.group-header h3 {
  margin: 0;
  font-size: 1.1rem;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.group-actions {
  gap: 8px;
  flex-shrink: 0;
}
.group-manager .btn-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  background: transparent;
  color: var(--muted);
  border-radius: 6px;
}
.btn-icon:hover {
  color: var(--accent);
  border-color: var(--accent);
}
.btn-danger-icon:hover {
  color: var(--danger);
  border-color: var(--danger);
}
.group-info {
  margin-bottom: 16px;
}
.info-row {
  display: flex;
  gap: 8px;
  margin-bottom: 8px;
  font-size: 0.9rem;
  overflow-wrap: anywhere;
}
.label {
  color: var(--subtle);
  font-weight: 500;
  flex-shrink: 0;
}
.group-permissions {
  margin-bottom: 8px;
}
.permissions-header {
  justify-content: space-between;
  margin-bottom: 12px;
}
.btn-add-small {
  padding: 6px 12px;
  font-size: 0.85rem;
  border-radius: 6px;
}
.permissions-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.group-manager .permission-tag {
  padding: 6px 12px;
  background: var(--surface-raised);
  border: 1px solid transparent;
  border-radius: 6px;
  font-size: 0.85rem;
  text-align: left;
  max-width: min(240px, 100%);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.permissions-list.expanded .permission-tag {
  max-width: 100%;
  white-space: normal;
  overflow-wrap: anywhere;
}
.group-manager .permission-tag:hover {
  background: var(--primary);
  color: white;
}
.permission-tag.negated {
  border-color: var(--danger);
}
.no-permissions {
  color: var(--subtle);
  padding: 6px 0;
}
.empty-state {
  grid-column: 1 / -1;
  display: grid;
  justify-items: center;
  padding: 48px;
  color: var(--subtle);
  gap: 12px;
}
.empty-state svg {
  width: 48px;
  height: 48px;
  opacity: 0.5;
}
.error-message {
  padding: 12px 16px;
  color: var(--danger);
  background: color-mix(in srgb, var(--danger) 10%, transparent);
  border: 1px solid color-mix(in srgb, var(--danger) 20%, transparent);
  border-radius: 8px;
  overflow-wrap: anywhere;
}
.context-menu {
  position: fixed;
  z-index: 10020;
  min-width: 180px;
  max-width: calc(100vw - 16px);
  background: var(--surface-solid);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 4px;
  box-shadow: var(--shadow-md);
}
.context-menu button {
  display: block;
  width: 100%;
  border: none;
  background: transparent;
  padding: 10px 12px;
  text-align: left;
}
.context-menu button:hover {
  background: var(--surface-raised);
}
:global(.ui-modal:has(.group-edit-form)) {
  width: min(450px, 100%);
}
:global(.ui-modal:has(.group-permission-form)) {
  width: min(500px, 100%);
}
:global(.ui-modal:has(.group-quick-form)) {
  width: min(650px, 100%);
}
.group-form fieldset {
  padding: 0;
  margin: 0;
  border: none;
  min-width: 0;
}
.group-form label {
  display: block;
  margin-bottom: 20px;
  color: var(--muted);
  font-size: 0.9rem;
  font-weight: 500;
}
.group-form label > input:not([type="checkbox"]) {
  display: block;
}
.group-form label > input:not([type="checkbox"]),
.group-form :deep(.ui-select) {
  width: 100%;
  padding: 12px 16px;
  margin-top: 8px;
  background: var(--surface-raised);
}
.modal-footer {
  justify-content: flex-end;
  gap: 12px;
  border-top: 1px solid var(--border-light);
  padding-top: 20px;
  margin-top: 24px;
  flex-wrap: wrap;
}
.selection-count {
  margin-right: auto;
  color: var(--muted);
}
.suggestions-dropdown {
  max-height: 240px;
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: 8px;
  margin-top: -12px;
}
.suggestion-item {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  border: none;
  border-bottom: 1px solid var(--border-light);
  background: var(--surface-solid);
  text-align: left;
  padding: 12px 16px;
  overflow-wrap: anywhere;
}
.suggestion-item span:first-child {
  font-family: var(--mono);
  min-width: 0;
}
.suggestion-item span:last-child {
  color: var(--subtle);
}
.suggestion-item:hover {
  background: var(--surface-raised);
}
.quick-add-tabs {
  display: flex;
  gap: 8px;
  margin-bottom: 16px;
  background: var(--surface-raised);
  padding: 4px;
  border-radius: 8px;
}
.quick-add-tabs button {
  flex: 1;
  background: transparent;
  border: none;
  padding: 10px 16px;
}
.quick-add-tabs button.active {
  background: var(--surface-solid);
  color: var(--accent);
  box-shadow: var(--shadow-sm);
}
.quick-add-desc {
  color: var(--muted);
}
.permission-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.group-form .permission-card {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 0;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface-raised);
  cursor: pointer;
  min-width: 0;
}
.permission-card.selected {
  border-color: var(--primary);
  background: color-mix(in srgb, var(--primary) 10%, var(--surface-solid));
}
.permission-card input {
  flex-shrink: 0;
  accent-color: var(--primary);
}
.permission-card span {
  min-width: 0;
}
.permission-card strong {
  display: block;
  color: var(--text);
  font-weight: 500;
}
.permission-card code {
  display: block;
  font-size: 0.75rem;
  color: var(--subtle);
  overflow-wrap: anywhere;
}
@media (max-width: 600px) {
  .group-detail-content {
    grid-template-columns: 1fr;
    gap: 24px;
  }
  .group-manager {
    padding: 12px 0;
  }
  .permission-grid {
    grid-template-columns: 1fr;
  }
  .header-actions {
    gap: 8px;
  }
}
</style>
