<script setup>
import Icon from "./Icon.js";
import { ref, computed, nextTick } from "vue";
import { usePlanCatalog } from "./rules.js";
import { groupKey, sameGroup } from "./planData.js";
const { items, noun, projectile, builtIn, matches, groupEdits, groups, icon, names } = usePlanCatalog();
const props = defineProps({ plans: Array });
const emit = defineEmits(["created", "updated"]);
const dialog = ref(null),
  nameField = ref(null);
const editing = ref(null),
  name = ref(""),
  query = ref(""),
  selected = ref(new Set()),
  limit = ref(36),
  removing = ref(false),
  onlySelected = ref(false);
const isBuiltIn = computed(() => Object.hasOwn(builtIn, editing.value));
const customEntries = computed(() =>
  Object.entries(groupEdits.value).filter(
    ([key]) => !Object.hasOwn(builtIn, key),
  ),
);
const sections = computed(() => [
  { title: "自定义" + noun + "组", entries: customEntries.value },
  {
    title: "内置" + noun + "组",
    entries: Object.keys(builtIn).map((key) => [key, groups.value[key]]),
  },
]);
const usages = computed(() => {
  const counts = new Map();
  for (const p of props.plans)
    for (const r of p.rules)
      if (typeof r.target === "string")
        counts.set(r.target, (counts.get(r.target) || 0) + 1);
  return counts;
});
// 打开或恢复默认时把组内成员排在前面，勾选过程中保持位置稳定。
const initialMembers = ref([]);
const orderedItems = computed(() => {
  if (!initialMembers.value.length) return items;
  const first = new Set(initialMembers.value);
  return [
    ...items.filter((i) => first.has(i.id)),
    ...items.filter((i) => !first.has(i.id)),
  ];
});
const results = computed(() => {
  const q = query.value.trim().toLowerCase();
  return orderedItems.value.filter(
    (i) =>
      (!onlySelected.value || selected.value.has(i.id)) && matches(i.id, q),
  );
});
const error = computed(() => {
  if (!name.value.trim()) return "请填写" + noun + "组名称";
  if (
    Object.entries(groups.value).some(
      ([key, g]) =>
        key !== editing.value &&
        g.name.toLowerCase() === name.value.trim().toLowerCase(),
    )
  )
    return "该组名已存在";
  if (!selected.value.size) return "请至少选择一种" + noun;
  return "";
});
function browse() {
  editing.value = null;
  removing.value = false;
}
function edit(key = "") {
  editing.value = key;
  loadDraft(groups.value[key]);
  nextTick(() => nameField.value?.focus());
}
function loadDraft(group) {
  name.value = group?.name || "";
  initialMembers.value = group?.ids || [];
  selected.value = new Set(initialMembers.value);
  removing.value = false;
  onlySelected.value = false;
  query.value = "";
  limit.value = 36;
}
function show(key = null) {
  if (key !== null) edit(key);
  else browse();
  dialog.value.showModal();
}
function toggle(id) {
  if (!selected.value.delete(id)) selected.value.add(id);
}
function save() {
  if (error.value) return;
  const ids = [...selected.value];
  const key = editing.value || groupKey();
  const original = builtIn[key];
  const icon = original?.icon ?? groups.value[key]?.icon;
  const next = {
    name: name.value.trim(),
    ids,
    icon: ids.includes(icon) ? icon : ids[0],
  };
  if (original && sameGroup(original, next)) delete groupEdits.value[key];
  else groupEdits.value[key] = next;
  emit(editing.value ? "updated" : "created", key);
  dialog.value.close();
}
function remove() {
  if (!editing.value || isBuiltIn.value || usages.value.has(editing.value))
    return;
  delete groupEdits.value[editing.value];
  browse();
}
defineExpose({ show });
</script>
<template>
  <dialog
    class="manage groups-manager"
    ref="dialog"
    aria-labelledby="group-title"
    @click.self="dialog.close()"
  >
    <section>
      <header class="panel-title">
        <h2 id="group-title">
          {{
            (editing === null ? "" : editing ? "编辑" : "新建") + noun + "组"
          }}
        </h2>
        <span class="spacer" />
        <button
          class="square"
          :aria-label="'关闭' + noun + '组'"
          @click="dialog.close()"
        >
          <Icon name="close" />
        </button>
      </header>
      <template v-if="editing === null">
        <div class="manage-body">
          <template v-for="(section, index) in sections" :key="section.title">
            <div class="manage-heading">
              <strong>{{ section.title }}</strong>
              <button
                v-if="index === 0"
                class="primary group-new"
                @click="edit()"
              >
                <Icon name="plus" />新建{{ noun }}组
              </button>
              <small v-else>可编辑名称和成员</small>
            </div>
            <p v-if="!section.entries.length" class="muted">
              {{
                projectile
                  ? "把处理方式相同的弹幕放在一组，发射其中任一种即可命中。"
                  : "把常一起限制的物品放在同一组，每种物品逐格判断。"
              }}
            </p>
            <button
              v-for="[id, g] in section.entries"
              class="list-entry group-edit"
              :key="id"
              @click="edit(id)"
            >
              <img :src="icon(id)" alt="" /><strong>{{ g.name }}</strong>
              <small class="group-modified" v-if="builtIn[id] && groupEdits[id]"
                >已修改</small
              >
              <small
                >{{ g.ids.length }} 种 · {{ usages.get(id) || 0 }} 条引用</small
              >
              <Icon name="edit" />
            </button>
          </template>
        </div>
      </template>
      <template v-else>
        <div class="manage-body group-builder">
          <label
            >组名<input
              ref="nameField"
              class="group-name"
              v-model="name"
              maxlength="32"
              placeholder="例如 开荒常用药水"
              @keydown.enter.prevent="save"
          /></label>
          <div v-if="editing" class="hint group-impact">
            <span v-if="usages.has(editing)"
              >更新后，引用此组的
              {{ usages.get(editing) }} 条规则将同步变更。<template
                v-if="!isBuiltIn"
                >移除所有引用后可删除此组。</template
              ></span
            >
            <span v-else>当前没有规则引用此组。</span>
          </div>
          <div class="manage-heading">
            <label class="search"
              ><Icon name="search" /><input
                type="search"
                v-model="query"
                :aria-label="'查找组内' + noun"
                :placeholder="
                  onlySelected ? '搜索已选' + noun : noun + '名或 ID'
                "
                @input="limit = 36"
            /></label>
            <button
              class="secondary group-filter"
              :aria-pressed="onlySelected"
              @click="
                onlySelected = !onlySelected;
                limit = 36;
              "
            >
              {{ onlySelected ? "显示全部" : "已选 " + selected.size + " 种" }}
            </button>
          </div>
          <div
            class="group-items"
            :key="query + onlySelected + initialMembers.join(',')"
          >
            <button
              v-for="item of results.slice(0, limit)"
              :key="item.id"
              :aria-pressed="selected.has(item.id)"
              @click="toggle(item.id)"
            >
              <img :src="icon(item.id)" alt="" /><span
                >{{ names(item.id)
                }}<small class="line">#{{ item.id }}</small></span
              ><Icon v-if="selected.has(item.id)" name="check" />
            </button>
            <p v-if="!results.length" class="muted">没有匹配的{{ noun }}</p>
            <button
              v-if="results.length > limit"
              class="plain"
              @click="limit += 48"
            >
              显示更多
            </button>
          </div>
          <div class="basket" v-if="selected.size">
            <button
              v-for="id in selected"
              :key="id"
              :aria-label="'移除' + names(id)"
              @click="toggle(id)"
            >
              {{ names(id) }}<Icon name="close" />
            </button>
          </div>
          <small class="group-error" v-if="error" role="status">{{
            error
          }}</small>
        </div>
        <div class="manage-end">
          <template v-if="removing"
            ><span>删除这个{{ noun }}组？</span
            ><button class="plain" @click="removing = false">取消</button
            ><button class="primary destructive" @click="remove">
              确认删除
            </button></template
          >
          <template v-else>
            <button
              v-if="isBuiltIn"
              class="plain group-reset"
              @click="loadDraft(builtIn[editing])"
            >
              恢复默认
            </button>
            <button
              v-else-if="editing"
              :disabled="usages.has(editing)"
              class="plain red"
              @click="removing = true"
            >
              删除组
            </button>
            <span class="spacer" />
            <button class="plain" @click="browse">返回列表</button>
            <button
              class="primary group-confirm"
              :disabled="!!error"
              @click="save"
            >
              {{ (editing ? "更新" : "创建") + noun + "组" }}
            </button>
          </template>
        </div>
      </template>
    </section>
  </dialog>
</template>
