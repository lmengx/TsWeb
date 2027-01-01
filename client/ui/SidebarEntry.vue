<script setup>
import { ref, useId, watch } from "vue";
import NavIcon from "./NavIcon.vue";
import { useHost } from "@tsweb/client";
const props = defineProps({ node: Object, activeKey: String });
defineEmits(["navigate"]);
const host = useHost();
const childrenId = useId();
const storageKey = () =>
  `tsweb-nav:${host.state.user?.username || host.state.user?.name || "user"}:${props.node.key}`;
const stored = localStorage.getItem(storageKey());
const opened = ref(
  stored === null ? !!props.node.defaultOpen : stored === "true",
);
watch(opened, (value) => localStorage.setItem(storageKey(), String(value)));
function containsActive(node) {
  return node.key === props.activeKey || node.children.some(containsActive);
}
watch(
  () => `${props.activeKey}|${containsActive(props.node)}`,
  () => {
    if (containsActive(props.node)) opened.value = true;
  },
  { immediate: true },
);
</script>
<template>
  <div
    v-if="node.type === 'group'"
    class="nav-group"
    :data-sidebar-key="node.key"
  >
    <button
      type="button"
      class="nav-group-toggle"
      :aria-expanded="opened"
      :aria-controls="childrenId"
      @click="opened = !opened"
    >
      <NavIcon :name="node.icon || 'layers'" /><span>{{ node.title }}</span>
      <svg
        class="nav-group-chevron"
        :class="{ expanded: opened }"
        width="16"
        height="16"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="m7 4.5 5.5 5.5L7 15.5" />
      </svg>
    </button>
    <div
      :id="childrenId"
      class="nav-group-content"
      :class="{ expanded: opened }"
      :inert="!opened"
      :aria-hidden="!opened"
    >
      <div class="nav-group-clip">
        <div class="nav-children">
          <SidebarEntry
            v-for="child in node.children"
            :key="child.key"
            :node="child"
            :active-key="activeKey"
            @navigate="(key) => $emit('navigate', key)"
          />
        </div>
      </div>
    </div>
  </div>
  <a
    v-else
    :data-sidebar-key="node.key"
    :href="'#' + node.route.path"
    :class="{ active: node.key === activeKey }"
    :aria-current="node.key === activeKey ? 'page' : undefined"
    @click="$emit('navigate', node.key)"
  >
    <NavIcon :name="node.icon || 'grid'" /><span>{{ node.title }}</span>
  </a>
</template>
