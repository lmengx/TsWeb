<script setup>
import { ref, computed, onMounted, onUnmounted, nextTick } from "vue";
import { onBeforeRouteLeave } from "vue-router";
import { useHost, UiModal, UiCard } from "@tsweb/client";
import {
  sidebarTree,
  normalizeLayout,
  navigationPages,
} from "../core/sidebar.js";
import { emptyLayout } from "../../plugins/web/navigation-model.js";
import { randomId } from "../core/ids.js";
import NavIcon from "./NavIcon.vue";
import IconPicker from "./IconPicker.vue";
import SidebarEditorRow from "./SidebarEditorRow.vue";
const props = defineProps({ entries: Array, pages: Array, embedded: Boolean });
const emit = defineEmits(["close"]);
const host = useHost();
const draft = ref(emptyLayout()),
  baseline = ref(""),
  busy = ref(false),
  ready = ref(false),
  error = ref(""),
  saved = ref("");
const query = ref(""),
  draggedPage = ref(false),
  touchPointer = ref(null),
  editing = ref(false),
  collapsed = ref(new Set()),
  dropHint = ref(""),
  newGroup = ref(""),
  selected = ref(""),
  dragged = ref(""),
  dialog = ref(null),
  preview = ref(false);
let leaveResolve;
const clone = (value) => JSON.parse(JSON.stringify(value));
const serialize = (value) =>
  JSON.stringify({
    nodes: value.nodes,
    overrides: value.overrides,
    childrenOrder: value.childrenOrder,
  });
const dirty = computed(
  () => ready.value && serialize(draft.value) !== baseline.value,
);
const definitions = computed(() => {
  const entries = props.entries.filter((entry) => entry.section !== "backend");
  const parents = new Set(
    [
      ...entries,
      ...Object.values(draft.value.nodes),
      ...Object.values(draft.value.overrides),
    ].map((item) => item.parent),
  );
  // Keep unavailable plugin overrides editable without writing a second page catalog.
  for (const key of Object.keys(draft.value.overrides)) {
    if (!entries.some((entry) => entry.key === key))
      entries.push({
        key,
        owner: key.split(":")[0],
        type: parents.has(key) || key.startsWith("shared:") ? "group" : "link",
        title: key,
        page: key,
        section: "server",
        defaultVisible: true,
        order: 1000,
        unavailable: true,
      });
  }
  return entries;
});
const tree = computed(() =>
  sidebarTree(
    definitions.value,
    props.pages,
    draft.value,
    undefined,
    true,
  ).filter((node) => node.section === "server"),
);
const rows = computed(() =>
  tree.value.flatMap((node) => [
    { ...node, depth: 0 },
    ...node.children.map((child) => ({ ...child, depth: 1 })),
  ]),
);
const groups = computed(() =>
  rows.value.filter((node) => node.type === "group"),
);
const previewTree = computed(() =>
  sidebarTree(definitions.value, props.pages, draft.value).filter(
    (node) => node.section === "server",
  ),
);
const current = computed(() =>
  rows.value.find((node) => node.key === selected.value),
);
const catalog = computed(() =>
  navigationPages(props.pages).filter((page) =>
    `${page.title} ${page.owner || "host"}`
      .toLowerCase()
      .includes(query.value.toLowerCase()),
  ),
);
function change(node, patch) {
  saved.value = "";
  if (node.key.startsWith("custom:"))
    Object.assign(draft.value.nodes[node.key], patch);
  else
    draft.value.overrides[node.key] = {
      ...draft.value.overrides[node.key],
      ...patch,
    };
}
function removeOrder(key) {
  for (const list of Object.values(draft.value.childrenOrder)) {
    const i = list.indexOf(key);
    if (i >= 0) list.splice(i, 1);
  }
}
function reorder(key, parent, before) {
  const source = rows.value.find((row) => row.key === key);
  if (!source || (source.type === "group" && parent)) return;
  const peers = rows.value
    .filter((row) => row.parentKey === (parent || null) && row.key !== key)
    .map((row) => row.key);
  removeOrder(key);
  change(source, { parent: parent || null });
  const index = before ? peers.indexOf(before) : -1;
  peers.splice(index < 0 ? peers.length : index, 0, key);
  draft.value.childrenOrder[parent || "$root"] = peers;
}
const pluginCatalog = computed(() => {
  const byOwner = new Map();
  for (const page of catalog.value) {
    const owner = page.owner || "系统";
    if (!byOwner.has(owner)) byOwner.set(owner, []);
    byOwner.get(owner).push(page);
  }
  return [...byOwner].map(([owner, pages]) => ({ owner, pages }));
});
function clearDrag() {
  dragged.value = "";
  draggedPage.value = false;
  dropHint.value = "";
  touchPointer.value = null;
}
function startDrag(event, node, fromCatalog = false) {
  dragged.value = node.key || `host:${node.id}`;
  draggedPage.value = fromCatalog;
  event.dataTransfer.effectAllowed = fromCatalog ? "copy" : "move";
  event.dataTransfer.setData("text/plain", dragged.value);
}
function beginTouch(event, node, fromCatalog = false) {
  if (event.pointerType === "mouse" || event.button !== 0) return;
  event.preventDefault();
  event.currentTarget.setPointerCapture?.(event.pointerId);
  touchPointer.value = event.pointerId;
  dragged.value = node.key || `host:${node.id}`;
  draggedPage.value = fromCatalog;
}
function touchMove(event) {
  if (event.pointerId !== touchPointer.value) return;
  event.preventDefault();
  const hit = document
    .elementFromPoint(event.clientX, event.clientY)
    ?.closest("[data-drop-parent]");
  dropHint.value = hit?.dataset.dropId || "";
  const scroll = hit?.closest(".panel-scroll");
  if (scroll) {
    const rect = scroll.getBoundingClientRect();
    if (event.clientY < rect.top + 48) scroll.scrollTop -= 16;
    if (event.clientY > rect.bottom - 48) scroll.scrollTop += 16;
  }
}
function finishTouch(event) {
  if (event.pointerId !== touchPointer.value) return;
  const hit = document
    .elementFromPoint(event.clientX, event.clientY)
    ?.closest("[data-drop-parent]");
  if (hit)
    applyDrop(
      hit.dataset.dropParent || null,
      hit.dataset.dropBefore || undefined,
    );
  clearDrag();
}
function canDrop(parent) {
  const source = rows.value.find((row) => row.key === dragged.value);
  return Boolean(
    dragged.value && (!parent || draggedPage.value || source?.type !== "group"),
  );
}
function applyDrop(parent, before) {
  if (!canDrop(parent)) return;
  if (!draggedPage.value && before === dragged.value) return;
  if (draggedPage.value) addPage(dragged.value, parent, before);
  else reorder(dragged.value, parent, before);
  if (parent) collapsed.value.delete(parent);
}
function drop(event, parent = null, before) {
  event.preventDefault();
  event.stopPropagation();
  applyDrop(parent, before);
  clearDrag();
}
function over(event, id, parent = null) {
  if (!canDrop(parent)) return;
  event.preventDefault();
  event.stopPropagation();
  event.dataTransfer.dropEffect = draggedPage.value ? "copy" : "move";
  dropHint.value = id;
}
function toggleGroup(key) {
  if (collapsed.value.has(key)) collapsed.value.delete(key);
  else collapsed.value.add(key);
}
function editNode(node) {
  selected.value = node.key;
  editing.value = true;
  nextTick(() => document.querySelector(".edit-fields input")?.focus());
}
function pageCount(page) {
  return rows.value.filter(
    (row) =>
      row.type === "link" && row.page === (page.key || `host:${page.id}`),
  ).length;
}
const visibleCount = computed(
  () =>
    rows.value.filter(
      (row) =>
        row.type === "link" &&
        row.route &&
        row.visible &&
        (!row.parentKey ||
          rows.value.find((parent) => parent.key === row.parentKey)?.visible),
    ).length,
);
function addGroup() {
  if (!newGroup.value.trim() || newGroup.value.trim().length > 60) return;
  const key = `custom:${randomId()}`;
  draft.value.nodes[key] = {
    type: "group",
    title: newGroup.value.trim(),
    icon: "builtin:layers",
    parent: null,
  };
  reorder(key, null);
  selected.value = key;
  newGroup.value = "";
  saved.value = "";
}
function addPage(pageKey, parent = null, before) {
  const page = navigationPages(props.pages).find(
    (page) => (page.key || `host:${page.id}`) === pageKey,
  );
  if (!page || (parent && !groups.value.some((group) => group.key === parent)))
    return;
  const key = `custom:${randomId()}`;
  draft.value.nodes[key] = { type: "link", page: pageKey, parent };
  reorder(key, parent, before);
  selected.value = key;
  saved.value = "";
}
function remove(node, removeChildren = false) {
  if (node.type === "group") {
    for (const child of rows.value.filter(
      (row) => row.parentKey === node.key,
    )) {
      if (removeChildren) remove(child);
      else reorder(child.key, null);
    }
    delete draft.value.childrenOrder[node.key];
  }
  removeOrder(node.key);
  if (node.key.startsWith("custom:")) delete draft.value.nodes[node.key];
  else change(node, { visible: false });
  selected.value = "";
  saved.value = "";
}
function resetOne(node) {
  delete draft.value.overrides[node.key];
  removeOrder(node.key);
  saved.value = "";
}
async function reload() {
  busy.value = true;
  error.value = "";
  saved.value = "";
  try {
    draft.value = clone(normalizeLayout(await host.refreshSidebar()));
    baseline.value = serialize(draft.value);
    ready.value = true;
  } catch (err) {
    error.value = err.message;
  } finally {
    busy.value = false;
  }
}
async function save() {
  busy.value = true;
  error.value = "";
  saved.value = "";
  try {
    draft.value = clone(
      await host.saveSidebar(clone(draft.value), draft.value.revision),
    );
    baseline.value = serialize(draft.value);
    saved.value = "侧边栏已保存，对所有账户生效。";
  } catch (err) {
    error.value = err.message;
  } finally {
    busy.value = false;
  }
}
function ask(type, node) {
  dialog.value = { type, node };
}
function finishDialog(accept, removeChildren = false) {
  const action = dialog.value;
  dialog.value = null;
  if (action?.type === "leave" || action?.type === "close") {
    if (accept) {
      draft.value = clone(normalizeLayout(host.state.sidebarConfig));
      baseline.value = serialize(draft.value);
      selected.value = "";
      saved.value = "";
      error.value = "";
      if (action.type === "close") emit("close");
    }
    leaveResolve?.(accept);
    leaveResolve = null;
    return;
  }
  if (!accept) return;
  if (action.type === "remove") {
    remove(action.node, removeChildren);
    editing.value = false;
  }
  if (action.type === "reset") {
    draft.value = emptyLayout(draft.value.revision);
    selected.value = "";
    saved.value = "";
  }
  if (action.type === "reload") reload();
}
const guard = () => {
  if (!dirty.value) return true;
  ask("leave");
  return false;
};
host.leaveGuards.add(guard);
onBeforeRouteLeave(() =>
  dirty.value
    ? new Promise((resolve) => {
        leaveResolve = resolve;
        ask("leave");
      })
    : true,
);
function beforeUnload(event) {
  if (dirty.value) {
    event.preventDefault();
    event.returnValue = "";
  }
}
onMounted(() => {
  reload();
  window.addEventListener("beforeunload", beforeUnload);
});
onUnmounted(() => {
  host.leaveGuards.delete(guard);
  window.removeEventListener("beforeunload", beforeUnload);
  leaveResolve?.(false);
});
</script>
<template>
  <component
    :is="embedded ? UiCard : UiModal"
    :title="embedded ? undefined : '侧边栏设置'"
    @close="dirty ? ask('close') : emit('close')"
  >
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-if="saved" class="notice" role="status">{{ saved }}</p>
    <fieldset
      :disabled="busy || !ready"
      class="navigation-editor"
      @dragend="clearDrag"
      @pointermove="touchMove"
      @pointerup="finishTouch"
      @pointercancel="touchPointer === $event.pointerId && clearDrag()"
    >
      <section class="layout-panel" aria-label="现有侧边栏">
        <header class="panel-heading">
          <h2>现有侧边栏</h2>
          <span
            >{{ groups.length }} 个分组 · {{ visibleCount }} 个可见入口</span
          >
          <p>拖动调整顺序；将分页放入分组，或移回顶层。</p>
        </header>
        <div class="panel-scroll layout-scroll">
          <p v-if="!ready" class="empty-state">
            {{ busy ? "正在加载布局…" : "布局加载失败，请重新加载。" }}
          </p>
          <p v-else-if="!tree.length" class="empty-state">
            从右侧拖入分页，或在下方新建分组。
          </p>
          <template v-for="node in tree" :key="node.key">
            <div
              class="insert-zone"
              :class="{
                active: dropHint === 'before:' + node.key,
                available: dragged,
              }"
              :data-drop-id="'before:' + node.key"
              data-drop-parent=""
              :data-drop-before="node.key"
              @dragover="over($event, 'before:' + node.key)"
              @drop="drop($event, null, node.key)"
            >
              <span v-if="dropHint === 'before:' + node.key">放到这里</span>
            </div>
            <section
              class="layout-node"
              :class="{
                'is-group': node.type === 'group',
                dragging: !draggedPage && dragged === node.key,
              }"
            >
              <div
                :data-drop-id="'node:' + node.key"
                :data-drop-parent="node.type === 'group' ? node.key : ''"
                :data-drop-before="node.type === 'group' ? '' : node.key"
                :class="{
                  'drop-into':
                    dropHint === 'node:' + node.key &&
                    canDrop(node.type === 'group' ? node.key : null),
                }"
                @dragover="
                  over(
                    $event,
                    'node:' + node.key,
                    node.type === 'group' ? node.key : null,
                  )
                "
                @drop="
                  drop(
                    $event,
                    node.type === 'group' ? node.key : null,
                    node.type === 'group' ? undefined : node.key,
                  )
                "
              >
                <SidebarEditorRow
                  :node="node"
                  :collapsed="collapsed.has(node.key)"
                  @edit="editNode(node)"
                  @toggle="change(node, { visible: $event })"
                  @collapse="toggleGroup(node.key)"
                  @drag="startDrag($event, node)"
                  @touch-drag="beginTouch($event, node)"
                />
              </div>
              <Transition name="group-expand">
                <div
                  v-if="node.type === 'group' && !collapsed.has(node.key)"
                  class="group-expand"
                >
                  <div class="group-clip">
                    <div class="group-content">
                      <div v-if="!node.visible" class="group-warning">
                        此分组已隐藏，组内入口也不会显示。
                      </div>

                      <div
                        v-for="child in node.children"
                        :key="child.key"
                        class="child-node"
                        :class="{
                          dragging: !draggedPage && dragged === child.key,
                          'drop-before': dropHint === 'before:' + child.key,
                        }"
                        :data-drop-id="'before:' + child.key"
                        :data-drop-parent="node.key"
                        :data-drop-before="child.key"
                        @dragover="
                          over($event, 'before:' + child.key, node.key)
                        "
                        @drop="drop($event, node.key, child.key)"
                      >
                        <SidebarEditorRow
                          :node="child"
                          @edit="editNode(child)"
                          @toggle="change(child, { visible: $event })"
                          @drag="startDrag($event, child)"
                          @touch-drag="beginTouch($event, child)"
                        />
                      </div>

                      <div
                        class="group-drop"
                        :class="{
                          'drop-into': dropHint === 'into:' + node.key,
                        }"
                        :data-drop-id="'into:' + node.key"
                        :data-drop-parent="node.key"
                        @dragover="over($event, 'into:' + node.key, node.key)"
                        @drop="drop($event, node.key)"
                      >
                        {{
                          node.children.length
                            ? "拖入分页，添加到组末尾"
                            : "从右侧拖入分页到此分组"
                        }}
                      </div>
                    </div>
                  </div>
                </div>
              </Transition>
            </section>
          </template>
          <div
            class="root-drop"
            :class="{ 'drop-into': dropHint === '$root' }"
            data-drop-id="$root"
            data-drop-parent=""
            @dragover="over($event, '$root')"
            @drop="drop($event)"
          >
            拖到这里，放到顶层末尾
          </div>
          <form class="create-group" @submit.prevent="addGroup">
            <label class="sr-only" for="sidebar-new-group">新分组名称</label
            ><input
              id="sidebar-new-group"
              v-model="newGroup"
              maxlength="60"
              placeholder="新分组名称"
              aria-label="新分组名称"
            /><button :disabled="!newGroup.trim()">＋ 新建分组</button>
          </form>
        </div>
      </section>
      <section class="catalog-panel" aria-label="插件分页库">
        <header class="panel-heading">
          <h2>插件分页库</h2>
          <span>{{ catalog.length }} 个可添加分页</span>
          <p>拖到左侧任意位置；同一分页可添加多个入口。</p>
          <input
            v-model="query"
            type="search"
            aria-label="搜索分页"
            placeholder="搜索分页或插件"
          />
        </header>
        <div class="panel-scroll catalog-scroll">
          <section
            v-for="plugin in pluginCatalog"
            :key="plugin.owner"
            class="catalog-plugin"
            :aria-label="plugin.owner + ' 的分页'"
          >
            <h3>
              {{ plugin.owner }}<span>{{ plugin.pages.length }}</span>
            </h3>
            <div class="catalog-pages">
              <div
                v-for="page in plugin.pages"
                :key="page.key || page.id"
                class="catalog-page"
                :data-page-key="page.key || `host:${page.id}`"
              >
                <button
                  class="catalog-drag"
                  draggable="true"
                  :aria-label="'拖入' + page.title"
                  title="拖入左侧添加入口"
                  @dragstart="startDrag($event, page, true)"
                  @pointerdown="beginTouch($event, page, true)"
                >
                  <NavIcon :name="page.icon || 'grid'" /><span
                    ><strong>{{ page.title }}</strong
                    ><small>{{
                      pageCount(page)
                        ? "已有 " + pageCount(page) + " 个入口"
                        : "尚未添加"
                    }}</small></span
                  >
                </button>
                <button
                  class="catalog-add"
                  :aria-label="'添加' + page.title + '到顶层末尾'"
                  title="添加到顶层末尾"
                  @click="addPage(page.key || `host:${page.id}`)"
                >
                  ＋
                </button>
              </div>
            </div>
          </section>
          <p v-if="!catalog.length" class="empty-state">没有匹配的分页。</p>
        </div>
      </section>
    </fieldset>
    <div class="sidebar-settings-actions">
      <div class="save-state">
        <strong>{{ dirty ? "有未保存的修改" : "布局已保存" }}</strong
        ><small>仅影响导航，后端设置保持固定。</small>
      </div>
      <div class="toolbar">
        <button :disabled="busy || !ready" @click="preview = true">预览</button>
        <details class="more-actions">
          <summary>更多操作</summary>
          <div>
            <button :disabled="busy || !ready" @click="ask('reset')">
              恢复插件默认布局</button
            ><button :disabled="busy" @click="dirty ? ask('reload') : reload()">
              重新加载
            </button>
          </div>
        </details>
        <button
          class="primary save-button"
          :disabled="busy || !ready || !dirty"
          @click="save"
        >
          {{ busy ? "正在处理…" : "保存布局" }}
        </button>
      </div>
    </div>
  </component>
  <UiModal
    v-if="editing && current"
    :title="current.type === 'group' ? '编辑分组' : '编辑入口'"
    @close="editing = false"
  >
    <div class="edit-fields">
      <label
        >名称<input
          :value="current.title"
          maxlength="60"
          @change="
            change(current, {
              title: $event.target.value.trim() || current.title,
            })
          "
      /></label>
      <label v-if="current.type === 'group'" class="check-label"
        ><input
          type="checkbox"
          :checked="current.defaultOpen"
          @change="change(current, { defaultOpen: $event.target.checked })"
        />默认展开</label
      >
      <details class="icon-settings">
        <summary>
          <NavIcon :name="current.icon || 'grid'" />选择图标
          <span>内置图标、上传或链接导入</span>
        </summary>
        <IconPicker
          :model-value="
            current.icon?.includes(':')
              ? current.icon
              : 'builtin:' + (current.icon || 'grid')
          "
          @update:model-value="change(current, { icon: $event })"
        />
      </details>
      <div class="edit-footer">
        <button class="danger-action" @click="ask('remove', current)">
          {{ current.key.startsWith("custom:") ? "删除" : "移除"
          }}{{ current.type === "group" ? "分组" : "入口" }}</button
        ><button
          v-if="!current.key.startsWith('custom:')"
          @click="resetOne(current)"
        >
          恢复此项默认值</button
        ><button class="primary" @click="editing = false">完成</button>
      </div>
      <small>修改后需点击页面底部的「保存布局」才会对所有账户生效。</small>
    </div>
  </UiModal>
  <UiModal v-if="preview" title="侧边栏预览" @close="preview = false"
    ><div class="sidebar-preview">
      <template v-for="node in previewTree" :key="node.key"
        ><details v-if="node.type === 'group'" open>
          <summary>
            <NavIcon :name="node.icon || 'layers'" />{{ node.title }}
          </summary>
          <p v-for="child in node.children" :key="child.key">
            <NavIcon :name="child.icon || 'grid'" />{{ child.title }}
          </p>
        </details>
        <p v-else>
          <NavIcon :name="node.icon || 'grid'" />{{ node.title }}
        </p></template
      >
      <p v-if="!previewTree.length">没有可显示的分页。</p>
    </div></UiModal
  >
  <UiModal
    v-if="dialog"
    :title="
      dialog.type === 'remove'
        ? '移除栏位'
        : dialog.type === 'reset'
          ? '恢复默认布局'
          : '放弃未保存的修改'
    "
    @close="finishDialog(false)"
  >
    <p v-if="dialog.type === 'remove'">
      {{
        dialog.node.type === "group"
          ? "组内分页可以移至顶层，也可以一并移除入口。"
          : "只移除导航入口，分页仍可重新添加。"
      }}
    </p>
    <p v-else-if="dialog.type === 'reset'">
      将移除自建分组和入口，恢复当前插件的默认排列。保存后生效。
    </p>
    <p v-else>当前修改尚未保存，是否放弃？</p>
    <div class="dialog-actions">
      <button @click="finishDialog(false)">取消</button
      ><button
        v-if="dialog.type === 'remove' && dialog.node.type === 'group'"
        @click="finishDialog(true, true)"
      >
        同时移除组内入口</button
      ><button class="primary" @click="finishDialog(true)">
        {{
          dialog.type === "remove" && dialog.node.type === "group"
            ? "将分页移至顶层"
            : "确认"
        }}
      </button>
    </div>
  </UiModal>
</template>
<style scoped>
.navigation-editor {
  display: grid;
  grid-template-columns: 320px minmax(0, 1fr);
  gap: 20px;
  padding: 0;
  margin: 0;
  border: 0;
  min-width: 0;
}
.layout-panel,
.catalog-panel {
  border: 1px solid var(--border);
  border-radius: 12px;
  min-width: 0;
  background: var(--surface-solid);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  height: min(68dvh, 720px);
  min-height: 360px;
}
.panel-heading {
  padding: 18px;
  border-bottom: 1px solid var(--border);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 12px;
}
.panel-heading h2 {
  font-size: 15px;
  margin: 0;
}
.panel-heading > span {
  font-size: 11px;
  color: var(--muted);
  margin-left: auto;
}
.panel-heading p {
  width: 100%;
  color: var(--muted);
  font-size: 12px;
  margin: 6px 0 0;
  line-height: 1.6;
}
.panel-heading input {
  width: 100%;
  margin-top: 8px;
}
.panel-scroll {
  overflow: auto;
  flex: 1;
  min-height: 0;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  padding: 12px;
}
.layout-node {
  border: 1px solid var(--border);
  border-radius: 8px;
  position: relative;
  min-width: 0;
}
.group-expand {
  display: grid;
  grid-template-rows: 1fr;
  opacity: 1;
}
.group-clip {
  min-height: 0;
  overflow: hidden;
}
.group-expand-enter-active,
.group-expand-leave-active {
  transition:
    grid-template-rows 240ms cubic-bezier(0.2, 0.7, 0.2, 1),
    opacity 180ms ease;
}
.group-expand-enter-from,
.group-expand-leave-to {
  grid-template-rows: 0fr;
  opacity: 0;
}
.group-expand-leave-active {
  pointer-events: none;
}
@media (prefers-reduced-motion: reduce) {
  .group-expand-enter-active,
  .group-expand-leave-active {
    transition: none;
  }
}
.group-content {
  margin: 0 8px 8px 26px;
  border-left: 2px solid var(--border);
  padding-left: 6px;
}
.child-node {
  border-top: 1px solid var(--border);
  position: relative;
}
.group-drop,
.root-drop {
  padding: 12px 8px;
  border: 1px dashed var(--border);
  border-radius: 6px;
  color: var(--muted);
  font-size: 11px;
  text-align: center;
  margin-top: 6px;
}
.root-drop {
  margin-top: 12px;
}
.group-warning {
  color: var(--muted);
  font-size: 11px;
  padding: 8px;
}
.insert-zone {
  height: 18px;
  position: relative;
  border-radius: 4px;
  text-align: center;
  color: var(--accent);
  font-size: 10px;
}
.insert-zone.available {
  border-top: 1px dashed var(--border);
}
.insert-zone.active {
  background: var(--bg-hover);
  outline: 1px solid var(--accent);
}
.drop-before::before {
  content: "";
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 3px;
  border-radius: 3px;
  background: var(--accent);
  z-index: 1;
}
.drop-into {
  outline: 2px dashed var(--accent);
  outline-offset: -2px;
  background: var(--bg-hover);
}
.dragging {
  opacity: 0.45;
}
.create-group {
  display: flex;
  gap: 8px;
  padding: 16px 0 4px;
  margin: 0;
}
.create-group input {
  width: 0;
  flex: 1;
}
.create-group button {
  font-size: 12px;
  white-space: nowrap;
}
.catalog-plugin + .catalog-plugin {
  margin-top: 20px;
}
.catalog-plugin h3 {
  margin: 0 0 8px;
  font-size: 12px;
  color: var(--muted);
  display: flex;
  justify-content: space-between;
}
.catalog-plugin h3 span {
  font-size: 11px;
}
.catalog-pages {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 180px), 1fr));
  gap: 8px;
}
.catalog-page {
  display: flex;
  align-items: center;
  gap: 8px;
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 8px;
  margin: 0;
}
.catalog-drag {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: 1;
  min-width: 0;
  text-align: left;
  border: 0;
  padding: 4px;
  background: transparent;
  cursor: grab;
  touch-action: none;
}
.catalog-drag > * {
  pointer-events: none;
}
.catalog-drag > span {
  display: grid;
  gap: 4px;
  min-width: 0;
}
.catalog-drag strong {
  font-size: 13px;
  overflow-wrap: anywhere;
}
.catalog-add {
  width: 32px;
  height: 32px;
  padding: 0;
  font-size: 18px;
  flex-shrink: 0;
}
small {
  color: var(--muted);
  font-size: 11px;
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}
.toolbar,
.sidebar-settings-actions,
.edit-footer,
.dialog-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.sidebar-settings-actions {
  justify-content: space-between;
  margin-top: 18px;
  padding-top: 16px;
  border-top: 1px solid var(--border);
}
.save-state {
  display: grid;
  gap: 4px;
}
.save-state strong {
  font-size: 13px;
}
.save-button {
  min-width: 100px;
}
.more-actions {
  position: relative;
}
.more-actions summary {
  cursor: pointer;
  list-style: none;
  padding: 8px 10px;
  color: var(--muted);
  font-size: 12px;
}
.more-actions[open] > div {
  position: absolute;
  bottom: 100%;
  right: 0;
  padding: 8px;
  display: grid;
  gap: 6px;
  width: 180px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface-solid);
  z-index: 6;
}
.more-actions button {
  text-align: left;
}
.edit-fields {
  width: 100%;
  display: grid;
  gap: 18px;
}
.edit-fields > label:not(.check-label) {
  display: grid;
  gap: 7px;
  font-size: 13px;
}
.edit-fields input {
  min-width: 0;
  max-width: 100%;
}
.check-label {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
}
.check-label input {
  width: 16px;
  height: 16px;
  min-height: 16px;
  margin: 0;
}
.icon-settings summary {
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
}
.icon-settings summary span {
  font-size: 11px;
  color: var(--muted);
  margin-left: auto;
}
.icon-settings[open] summary {
  margin-bottom: 16px;
}
.edit-footer {
  padding-top: 16px;
  border-top: 1px solid var(--border);
}
.edit-footer .primary {
  margin-left: auto;
}
.danger-action {
  color: var(--danger);
}
.empty-state {
  padding: 28px 12px;
  text-align: center;
  color: var(--muted);
  font-size: 13px;
}
.sidebar-preview {
  width: min(320px, calc(100vw - 90px));
}
.sidebar-preview p,
.sidebar-preview summary {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px;
}
.sidebar-preview details p {
  padding-left: 32px;
}
:global(.tsweb-ui .ui-modal[aria-label="编辑分组"]),
:global(.tsweb-ui .ui-modal[aria-label="编辑入口"]) {
  width: min(600px, 100%);
}
@media (max-width: 1000px) {
  .navigation-editor {
    grid-template-columns: 280px minmax(0, 1fr);
    gap: 12px;
  }
  .panel-scroll {
    padding: 8px;
  }
  .panel-heading {
    padding: 12px;
  }
}
@media (max-width: 820px) {
  .navigation-editor {
    grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.1fr);
  }
}
@media (max-width: 650px) {
  .navigation-editor {
    grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.1fr);
    gap: 8px;
  }
  .panel-heading {
    padding: 10px;
  }
  .panel-heading > span {
    width: 100%;
    margin: 0;
  }
  .panel-scroll {
    padding: 5px;
  }
  .layout-panel,
  .catalog-panel {
    height: 60dvh;
  }
  .panel-heading h2 {
    font-size: 13px;
  }
  .panel-heading p {
    font-size: 11px;
  }
  .create-group {
    flex-wrap: wrap;
  }
  .create-group input {
    flex-basis: 100%;
    width: 100%;
  }
  .create-group button {
    width: 100%;
  }
  .catalog-page {
    padding: 6px;
    gap: 5px;
  }
  .catalog-add {
    margin-left: auto;
  }
  .catalog-drag {
    gap: 5px;
  }
  .catalog-drag strong {
    font-size: 12px;
  }
  .group-content {
    margin-left: 8px;
    margin-right: 3px;
    padding-left: 3px;
  }
  .sidebar-settings-actions > .toolbar {
    width: 100%;
    justify-content: space-between;
  }
  .icon-settings summary {
    flex-wrap: wrap;
  }
}
</style>
