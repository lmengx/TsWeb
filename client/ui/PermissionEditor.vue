<script setup>
import { ref, computed, watch, nextTick } from "vue";
import UiSelect from "./UiSelect.vue";
import UiScrollArea from "./UiScrollArea.vue";
import NavIcon from "./NavIcon.vue";
import { presentation } from "../core/plugin-presentation.js";

const props = defineProps({
  modules: { type: Array, default: () => [] },
  modelValue: { type: Array, default: () => [] },
  role: String,
  disabled: Boolean,
  scopeLabel: { type: String, default: "当前授权范围" },
  scopeHint: { type: String, default: "更改只保存在草稿中，点击保存权限后生效。" },
});
const emit = defineEmits(["update:modelValue"]);
const search = ref(""),
  activeOwner = ref(""),
  highlighted = ref(""),
  showAllTags = ref(false);
const filter = ref(props.role === "admin" ? "adjustable" : "all");
watch(
  () => props.role,
  (role) => {
    filter.value = role === "admin" ? "adjustable" : "all";
  },
);
const filterOptions = computed(() => [
  { value: "all", label: "全部权限" },
  { value: "selected", label: "已授权" },
  { value: "unselected", label: "未授权" },
  ...(props.role === "admin" ? [{ value: "adjustable", label: "可附加权限" }] : []),
]);
const navigation = ref(null),
  editor = ref(null),
  pane = ref(null),
  nav = ref(null);
const titles = {
  "anti-cheat": "反作弊",
  history: "地图编辑历史",
  house: "房屋管理",
  performance: "性能诊断",
  shopui: "商店",
  "world-info": "世界信息",
  "world-preview": "世界预览",
  "personal-permissions": "个人权限",
  "task-scheduler": "自动任务",
  base: "基础功能",
  "qq-bind": "QQ 绑定",
  "status-panel": "状态面板",
  "online-stats": "在线统计",
  servers: "服务器",
  web: "面板功能",
  promotion: "权限提升",
  market: "插件市场",
  vote: "投票管理",
  "qq-serve": "QQ 控制台",
  "legacy-import": "旧数据导入",
  init: "接入配置",
  patch1458: "兼容补丁",
};
const available = computed(() =>
  props.modules.filter((item) => !item.superadminOnly && item.grantable !== false),
);
const levelOf = (item) =>
  item.level ||
  (item.roles?.includes("subadmin") ? "subadmin" : item.roles?.includes("admin") ? "admin" : "superadmin");
const isBaseline = (item) =>
  props.role === "superadmin" || (props.role === "admin" && levelOf(item) !== "superadmin");
const isSelected = (item) => isBaseline(item) || props.modelValue.includes(item.permission);
const extras = computed(() =>
  available.value.filter((item) => props.modelValue.includes(item.permission) && !isBaseline(item)),
);
const baselineCount = computed(() => available.value.filter(isBaseline).length);
const totalSelected = computed(() => available.value.filter(isSelected).length);
const tags = computed(() => (showAllTags.value ? extras.value : extras.value.slice(0, 5)));
const groups = computed(() => {
  const groups = new Map();
  for (const item of available.value) {
    if (!groups.has(item.owner))
      groups.set(item.owner, {
        owner: item.owner,
        title: titles[item.owner] || presentation({ name: item.owner }).title,
        modules: [],
      });
    groups.get(item.owner).modules.push(item);
  }
  return [...groups.values()];
});
const filtered = computed(() => {
  const query = search.value.trim().toLowerCase();
  return groups.value
    .map((group) => ({
      ...group,
      visible: group.modules.filter((item) => {
        if (filter.value === "selected" && !isSelected(item)) return false;
        if (filter.value === "unselected" && isSelected(item)) return false;
        if (filter.value === "adjustable" && isBaseline(item)) return false;
        return (
          !query ||
          `${group.title} ${group.owner} ${item.title || ""} ${item.permission} ${item.description || ""}`
            .toLowerCase()
            .includes(query)
        );
      }),
    }))
    .filter((group) => group.visible.length);
});
const active = computed(() => filtered.value.find((group) => group.owner === activeOwner.value));
const selectedCount = (group) => group.modules.filter(isSelected).length;
const visibleEditable = computed(() => (active.value?.visible || []).filter((item) => !isBaseline(item)));
const canSelect = computed(() => visibleEditable.value.some((item) => !isSelected(item)));
const canClear = computed(() =>
  visibleEditable.value.some((item) => props.modelValue.includes(item.permission)),
);
watch(
  filtered,
  (groups) => {
    if (!groups.some((group) => group.owner === activeOwner.value))
      activeOwner.value =
        (
          groups.find((group) => group.modules.some((item) => props.modelValue.includes(item.permission))) ||
          groups[0]
        )?.owner || "";
  },
  { immediate: true },
);
watch(activeOwner, async () => {
  highlighted.value = "";
  await nextTick();
  editor.value?.scrollTo(0);
});

function toggle(permission, enabled) {
  if (props.disabled) return;
  const item = available.value.find((item) => item.permission === permission);
  if (!item || isBaseline(item)) return;
  const values = new Set(props.modelValue);
  enabled ? values.add(permission) : values.delete(permission);
  emit("update:modelValue", [...values]);
}
function batch(enabled) {
  if (props.disabled || !active.value) return;
  const values = new Set(props.modelValue);
  for (const item of active.value.visible)
    if (!isBaseline(item)) enabled ? values.add(item.permission) : values.delete(item.permission);
  emit("update:modelValue", [...values]);
}
async function locate(item) {
  search.value = "";
  filter.value = "all";
  activeOwner.value = item.owner;
  await nextTick();
  highlighted.value = item.permission;
  await nextTick();
  const row = [...(pane.value?.querySelectorAll("[data-permission]") || [])].find(
    (element) => element.dataset.permission === item.permission,
  );
  const button = [...(nav.value?.querySelectorAll("[data-owner]") || [])].find(
    (element) => element.dataset.owner === item.owner,
  );
  navigation.value?.reveal(button);
  editor.value?.reveal(row);
  row?.querySelector("input")?.focus({ preventScroll: true });
}
</script>

<template>
  <section class="permission-editor" aria-label="个人附加权限">
    <div class="permission-toolbar">
      <div class="permission-overview" aria-live="polite" :title="scopeLabel + ' · ' + scopeHint">
        <span
          >已授权 <b>{{ totalSelected }}</b> / {{ available.length
          }}<span v-if="baselineCount"> · 角色自带 {{ baselineCount }} 项</span></span
        >
      </div>
      <label class="permission-search"
        ><NavIcon name="search" /><input
          v-model="search"
          aria-label="搜索权限"
          type="search"
          placeholder="搜索插件或权限"
          :disabled="disabled"
      /></label>
      <UiSelect
        v-model="filter"
        class="permission-filter"
        label="权限筛选"
        :disabled="disabled"
        :options="filterOptions"
      />
    </div>
    <div
      v-if="extras.length"
      class="selected-permissions"
      :class="{ expanded: showAllTags }"
      aria-label="已选附加权限"
    >
      <button
        v-for="item in tags"
        :key="item.permission"
        type="button"
        class="permission-tag"
        :disabled="disabled"
        :aria-label="`定位权限：${item.title}`"
        @click="locate(item)"
      >
        {{ item.title }}<NavIcon name="arrow-right" />
      </button>
      <button
        v-if="extras.length > 5"
        type="button"
        class="tags-toggle"
        :disabled="disabled"
        @click="showAllTags = !showAllTags"
      >
        {{ showAllTags ? "收起" : `其余 ${extras.length - 5} 项` }}
      </button>
    </div>
    <div v-if="filtered.length" class="permission-split">
      <label class="mobile-plugin-picker"
        >选择插件
        <UiSelect
          v-model="activeOwner"
          label="选择权限插件"
          search-label="搜索插件名称"
          :disabled="disabled"
          :options="
            filtered.map((group) => ({
              value: group.owner,
              label: group.title,
              detail: selectedCount(group) + '/' + group.modules.length,
            }))
          "
        />
      </label>
      <UiScrollArea ref="navigation" class="plugin-scroll" label="权限插件列表">
        <nav ref="nav" class="plugin-navigation" aria-label="权限插件">
          <button
            v-for="group in filtered"
            :key="group.owner"
            type="button"
            :data-owner="group.owner"
            :aria-pressed="activeOwner === group.owner"
            :disabled="disabled"
            @click="activeOwner = group.owner"
          >
            <span>{{ group.title }}</span
            ><small :class="{ selected: selectedCount(group) }"
              >{{ selectedCount(group) }} / {{ group.modules.length }}</small
            >
          </button>
        </nav>
      </UiScrollArea>
      <UiScrollArea ref="editor" class="module-scroll" label="插件权限详情">
        <div v-if="active" :key="active.owner" ref="pane" class="permission-pane">
          <div class="plugin-heading">
            <h4 :title="active.owner">{{ active.title }}</h4>
            <div class="permission-batch">
              <button
                type="button"
                :disabled="disabled || !canSelect"
                title="全选当前显示的权限"
                @click="batch(true)"
              >
                全选
              </button>
              <button
                type="button"
                :disabled="disabled || !canClear"
                title="清除当前显示的授权"
                @click="batch(false)"
              >
                清除
              </button>
            </div>
          </div>
          <label
            v-for="item in active.visible"
            :key="item.permission"
            class="permission-row"
            :class="{
              highlighted: highlighted === item.permission,
              baseline: isBaseline(item),
              granted: isSelected(item),
            }"
            :data-permission="item.permission"
          >
            <input
              type="checkbox"
              :checked="isSelected(item)"
              :disabled="disabled || isBaseline(item)"
              @change="toggle(item.permission, $event.target.checked)"
            />
            <span class="permission-copy"
              ><strong>{{ item.title }}</strong
              ><small v-if="item.description && item.description !== item.title">{{
                item.description
              }}</small></span
            >
            <span v-if="isBaseline(item)" class="permission-row-state">角色自带</span>
            <span v-else-if="role === 'admin'" class="permission-row-state">{{
              item.scope === "global" ? "全局模块" : "服务器模块"
            }}</span>
          </label>
        </div>
      </UiScrollArea>
    </div>
    <div v-else class="permission-empty">
      <strong>{{
        search ? "没有匹配的插件或权限" : filter !== "all" ? "当前筛选下没有权限" : "当前没有可授权的插件模块"
      }}</strong>
      <p>
        {{
          available.length ? "试试其他关键词，或查看全部权限。" : "请切换授权范围，或检查对应插件是否已启用。"
        }}
      </p>
      <button
        v-if="search || filter !== 'all'"
        type="button"
        :disabled="disabled"
        @click="
          search = '';
          filter = 'all';
        "
      >
        查看全部权限
      </button>
    </div>
  </section>
</template>

<style scoped>
.permission-editor {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  gap: 10px;
  min-height: 284px;
}
.permission-overview {
  margin-right: auto;
  color: var(--muted);
  font-size: 12px;
}
.permission-overview b {
  color: var(--accent);
  font-size: 14px;
}
.permission-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
}
.permission-search {
  display: flex;
  flex-direction: row;
  align-items: center;
  flex: 0 1 270px;
  gap: 8px;
  margin: 0;
  min-width: 0;
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 8px 10px;
  background: var(--input);
}
.permission-search:focus-within {
  border-color: var(--accent);
}
.permission-search .nav-icon {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  color: var(--muted);
}
.permission-search input {
  padding: 0;
  margin: 0;
  border: 0;
  border-radius: 0;
  min-height: 22px;
  background: transparent;
  box-shadow: none;
  outline-offset: 4px;
  width: 100%;
  min-width: 0;
}
:deep(.permission-filter) {
  width: 125px;
  flex: 0 0 125px;
  min-height: 40px;
}
.selected-permissions {
  order: 1;
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: 6px;
  flex-shrink: 0;
  max-height: 38px;
  overflow: auto;
}
.selected-permissions.expanded {
  flex-wrap: wrap;
  max-height: 72px;
}
.permission-tag,
.tags-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 8px;
  border: 0;
  border-radius: 5px;
  min-height: 27px;
  background: color-mix(in srgb, var(--accent) 13%, var(--surface-solid));
  color: var(--accent);
  font-size: 12px;
  max-width: 100%;
  white-space: normal;
  text-align: left;
  flex-shrink: 0;
}
.permission-tag .nav-icon {
  width: 12px;
  height: 12px;
}
.tags-toggle {
  background: transparent;
  color: var(--muted);
}
.permission-split {
  display: grid;
  grid-template-columns: minmax(178px, 24%) minmax(0, 1fr);
  min-height: 0;
  flex: 1;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 12px;
}
.mobile-plugin-picker {
  display: none;
}
.plugin-scroll {
  border-right: 1px solid var(--border);
  background: var(--input);
}
.plugin-navigation {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 10px 0 10px 10px;
}
.plugin-navigation button {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  min-height: 38px;
  padding: 8px 9px;
  text-align: left;
  border: 0;
  border-radius: 7px;
  background: transparent;
}
.plugin-navigation button > span {
  min-width: 0;
  overflow-wrap: anywhere;
}
.plugin-navigation button[aria-pressed="true"] {
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 13%, var(--surface-solid));
}
.plugin-navigation small {
  color: var(--muted);
  font-size: 12px;
  white-space: nowrap;
}
.plugin-navigation small.selected {
  color: var(--accent);
}
.permission-pane {
  padding: 8px 0 10px 14px;
}
.plugin-heading,
.permission-batch {
  display: flex;
  align-items: center;
  gap: 6px;
}
.plugin-heading {
  justify-content: space-between;
  padding: 3px 6px 10px;
  margin-bottom: 6px;
  border-bottom: 1px solid var(--border-light);
}
.plugin-heading h4 {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.permission-batch button {
  padding: 5px 10px;
  background: transparent;
  color: var(--accent);
  font-size: 12px;
  white-space: nowrap;
}
.permission-row {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 10px;
  margin: 0;
  padding: 11px 12px;
  border-radius: 8px;
  margin-bottom: 3px;
  transition: background 0.16s;
  cursor: pointer;
}
.permission-row:not(.baseline):hover {
  background: var(--surface-raised);
}
.permission-row.granted:not(.baseline) {
  background: color-mix(in srgb, var(--accent) 6%, var(--surface-solid));
}
.permission-row.baseline {
  cursor: default;
}
.permission-row-state {
  color: var(--muted);
  font-size: 11px;
  text-align: right;
  flex-shrink: 0;
}
.permission-row.highlighted {
  background: color-mix(in srgb, var(--accent) 13%, var(--surface-solid));
  box-shadow: inset 3px 0 var(--accent);
}
.permission-row input {
  width: 16px;
  height: 16px;
  min-height: 0;
  margin: 0;
  flex: 0 0 16px;
  accent-color: var(--primary);
}
.permission-copy {
  flex: 1;
  min-width: 0;
}
.permission-copy strong {
  font-weight: 500;
  color: var(--text);
  overflow-wrap: anywhere;
}
.permission-copy small {
  display: block;
  margin-top: 2px;
  color: var(--muted);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.permission-row.baseline .permission-copy {
  color: var(--muted);
}
.permission-row.baseline .permission-copy strong {
  color: var(--muted);
}
.permission-empty {
  flex: 1;
  padding: 30px 10px;
  margin: 0;
  text-align: center;
  color: var(--muted);
  overflow: auto;
}
.permission-empty strong {
  color: var(--text);
  font-weight: 500;
}
.permission-empty p {
  font-size: 12px;
}
.permission-empty button {
  margin-top: 8px;
}
@media (max-width: 710px) {
  .permission-toolbar {
    gap: 6px;
  }
  :deep(button.permission-filter) {
    width: 112px;
    flex-basis: 112px;
    padding-inline: 6px;
    font-size: 12px;
  }
  .permission-search {
    padding: 7px 8px;
    flex: 1;
  }
  .permission-search input {
    font-size: 12px;
  }
  .permission-overview {
    display: none;
  }
  .permission-split {
    display: flex;
    flex-direction: column;
    gap: 0;
  }
  .plugin-scroll {
    display: none;
  }
  .mobile-plugin-picker {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0;
    padding: 8px 10px;
    background: var(--input);
    flex-shrink: 0;
  }
  .mobile-plugin-picker :deep(.ui-select) {
    flex: 1;
    min-width: 0;
    min-height: 36px;
  }
  .permission-pane {
    padding: 5px 0 0 6px;
  }
  .module-scroll {
    flex: 1;
    height: auto;
  }
  .permission-row {
    padding: 12px 8px;
    gap: 8px;
  }
  .permission-copy {
    flex: 1;
    min-width: 0;
  }
  .permission-batch button {
    padding: 4px 8px;
  }
  .permission-editor {
    min-height: 180px;
  }
  .selected-permissions {
    display: none;
  }
}
@media (prefers-reduced-motion: no-preference) {
  .permission-pane {
    animation: permission-pane-in 170ms var(--ease-out);
  }
  .selected-permissions .permission-tag {
    animation: permission-tag-in 180ms var(--ease-out);
  }
  .permission-row input {
    transition: transform 170ms cubic-bezier(0.2, 1.6, 0.4, 1);
  }
  .permission-row:not(.baseline):active input:enabled {
    transform: scale(0.84);
    transition-duration: 65ms;
  }
}
@keyframes permission-pane-in {
  from {
    opacity: 0.35;
    transform: translateX(5px);
  }
}
@keyframes permission-tag-in {
  from {
    opacity: 0;
    transform: translateY(3px) scale(0.96);
  }
}
@media (prefers-reduced-motion: reduce) {
  .permission-row {
    transition: none;
  }
}
</style>
