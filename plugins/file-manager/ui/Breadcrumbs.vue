<script setup>
import { computed, ref, watch, onMounted, onUnmounted, nextTick } from "vue";
import { useHost } from "@tsweb/client";
const props = defineProps({ path: String, disabled: Boolean });
const emit = defineEmits(["navigate"]);
const host = useHost(),
  menu = ref(null),
  anchor = ref(null),
  popup = ref(null);
const bar = ref(null);
const children = ref([]),
  loading = ref(false),
  error = ref(""),
  position = ref({});
let controller,
  generation = 0;
const segments = computed(() => [
  { name: "游戏服", path: "" },
  ...(props.path || "")
    .split("/")
    .filter(Boolean)
    .map((name, i, parts) => ({ name, path: parts.slice(0, i + 1).join("/") })),
]);
function close() {
  generation++;
  controller?.abort();
  menu.value = null;
}
async function expand(segment, event) {
  if (menu.value?.path === segment.path) {
    close();
    return;
  }
  close();
  const current = ++generation;
  anchor.value = event.currentTarget;
  const rect = anchor.value.getBoundingClientRect();
  position.value = {
    left: Math.max(8, Math.min(rect.left, window.innerWidth - 292)) + "px",
    top: rect.bottom + 6 + "px",
    maxHeight: Math.max(100, window.innerHeight - rect.bottom - 20) + "px",
  };
  menu.value = segment;
  children.value = [];
  error.value = "";
  loading.value = true;
  controller = new AbortController();
  try {
    const tree = await host.api(
      "/api/file-manager/tree?" +
        new URLSearchParams({ path: segment.path, depth: 1 }),
      { signal: controller.signal },
    );
    if (current !== generation) return;
    children.value = tree.children || [];
    await nextTick();
    popup.value?.querySelector("button")?.focus();
  } catch (err) {
    if (current === generation && err.name !== "AbortError")
      error.value = err.message;
  } finally {
    if (current === generation) loading.value = false;
  }
}
function select(path) {
  close();
  emit("navigate", path);
}
function outside(event) {
  if (
    !popup.value?.contains(event.target) &&
    !anchor.value?.contains(event.target)
  )
    close();
}
function keyboard(event) {
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    close();
    anchor.value?.focus();
  }
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  const buttons = [...popup.value.querySelectorAll("button")];
  if (!buttons.length) return;
  event.preventDefault();
  let index = buttons.indexOf(document.activeElement);
  index =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? buttons.length - 1
        : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) %
          buttons.length;
  buttons[index]?.focus();
}
watch(
  () => [props.path, host.state.serverId],
  async () => {
    close();
    await nextTick();
    if (bar.value) bar.value.scrollLeft = bar.value.scrollWidth;
  },
);
onMounted(() => {
  document.addEventListener("pointerdown", outside);
  window.addEventListener("resize", close);
});
onUnmounted(() => {
  close();
  document.removeEventListener("pointerdown", outside);
  window.removeEventListener("resize", close);
});
</script>
<template>
  <nav
    ref="bar"
    class="file-breadcrumbs"
    aria-label="当前目录"
    :title="'/' + (path || '')"
  >
    <span
      v-for="(segment, index) in segments"
      :key="segment.path"
      class="segment"
    >
      <button
        class="crumb"
        :aria-current="index === segments.length - 1 ? 'location' : undefined"
        :disabled="disabled"
        @click="select(segment.path)"
      >
        {{ segment.name }}
      </button>
      <button
        class="expand"
        :class="{ opened: menu?.path === segment.path }"
        :aria-label="'展开 ' + segment.name + ' 的子目录'"
        aria-haspopup="menu"
        :aria-expanded="menu?.path === segment.path"
        :disabled="disabled"
        @click="expand(segment, $event)"
      >
        ›
      </button>
    </span>
  </nav>
  <Teleport to="#tsweb-overlays">
    <div
      v-if="menu"
      ref="popup"
      class="directory-popup"
      :style="position"
      role="menu"
      :aria-label="menu.name + ' 的子目录'"
      @keydown="keyboard"
    >
      <p v-if="loading" role="status">正在读取子目录…</p>
      <p v-else-if="error" role="alert">{{ error }}</p>
      <p v-else-if="!children.length">此目录下没有子目录</p>
      <button
        v-for="child in children"
        :key="child.path"
        role="menuitem"
        :class="{
          selected: path === child.path || path?.startsWith(child.path + '/'),
        }"
        @click="select(child.path)"
      >
        <span aria-hidden="true">▱</span>{{ child.name }}
      </button>
    </div>
  </Teleport>
</template>
<style scoped>
.file-breadcrumbs {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  min-width: 0;
  gap: 2px;
  flex: 1;
}
.segment {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  max-width: 100%;
}
button {
  font: inherit;
  color: inherit;
  cursor: pointer;
  border: 0;
  background: transparent;
  border-radius: 5px;
}
.crumb {
  padding: 7px 6px;
  overflow-wrap: anywhere;
  text-align: left;
}
.crumb[aria-current] {
  font-weight: 600;
  color: var(--text);
}
.expand {
  padding: 2px 9px;
  font-size: 23px;
  color: var(--muted);
}
button:hover,
button:focus-visible,
.opened {
  background: var(--surface-raised);
  color: var(--accent);
}
.expand.opened {
  transform: rotate(90deg);
}
button:disabled {
  opacity: 0.45;
  cursor: default;
}
.directory-popup {
  position: fixed;
  z-index: 10020;
  box-sizing: border-box;
  width: 280px;
  max-width: calc(100vw - 16px);
  overflow: auto;
  padding: 6px;
  background: var(--surface-solid);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 9px;
  box-shadow: 0 12px 40px #0005;
  font-size: 13px;
}
.directory-popup button {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 10px 12px;
  text-align: left;
  overflow-wrap: anywhere;
}
.directory-popup .selected {
  color: var(--accent);
  background: var(--surface-raised);
}
.directory-popup p {
  margin: 0;
  padding: 12px;
  color: var(--muted);
}
@media (max-width: 700px) {
  .file-breadcrumbs {
    flex-wrap: nowrap;
    overflow-x: auto;
    scrollbar-width: thin;
  }
  .segment {
    flex-shrink: 0;
    max-width: none;
  }
  .crumb {
    white-space: nowrap;
  }
}
</style>
