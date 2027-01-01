<script setup>
import NavIcon from "./NavIcon.vue";
defineProps({
  node: Object,
  collapsed: Boolean,
});
defineEmits(["edit", "toggle", "collapse", "drag", "touchDrag"]);
</script>
<template>
  <div
    class="editor-row"
    :class="{ muted: !node.visible, 'group-row': node.type === 'group' }"
    :data-setting-key="node.key"
  >
    <button
      class="drag-handle"
      draggable="true"
      :aria-label="'拖动' + node.title"
      title="拖动排序"
      @dragstart="$emit('drag', $event)"
      @pointerdown="$emit('touchDrag', $event)"
    >
      <svg
        width="16"
        height="20"
        viewBox="0 0 16 20"
        fill="currentColor"
        aria-hidden="true"
      >
        <circle v-for="y in [5, 10, 15]" :key="y" cx="5" :cy="y" r="1.3" />
        <circle
          v-for="y in [5, 10, 15]"
          :key="'r' + y"
          cx="11"
          :cy="y"
          r="1.3"
        />
      </svg>
    </button>
    <button
      v-if="node.type === 'group'"
      class="collapse-button"
      :aria-label="(collapsed ? '展开' : '收起') + node.title"
      :aria-expanded="!collapsed"
      @click="$emit('collapse')"
    >
      <svg
        class="collapse-chevron"
        :class="{ expanded: !collapsed }"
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
    <NavIcon :name="node.icon || (node.type === 'group' ? 'layers' : 'grid')" />
    <button
      class="node-title"
      :aria-label="'编辑' + node.title"
      @click="$emit('edit')"
    >
      <strong>{{ node.title }}</strong
      ><small>{{
        node.type === "group"
          ? `${node.children.length} 个分页`
          : node.route
            ? node.route.owner || "系统"
            : "页面暂不可用"
      }}</small>
    </button>
    <span v-if="!node.visible" class="hidden-tag">已隐藏</span>
    <div class="row-tools">
      <label class="visibility" :title="node.visible ? '隐藏此项' : '显示此项'"
        ><input
          type="checkbox"
          :checked="node.visible"
          :aria-label="'显示' + node.title"
          @change="$emit('toggle', $event.target.checked)"
        /><span>显示</span></label
      >
    </div>
  </div>
</template>
<style scoped>
.editor-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px;
  min-width: 0;
  min-height: 66px;
}
.editor-row.muted {
  background: var(--bg-hover);
}
.muted .node-title,
.muted > :deep(svg) {
  opacity: 0.55;
}
.drag-handle,
.collapse-button {
  display: flex;
  justify-content: center;
  align-items: center;
  padding: 4px;
  width: 24px;
  height: 32px;
  flex-shrink: 0;
  border: 0;
  background: transparent;
  color: var(--muted);
}
.drag-handle {
  cursor: grab;
  touch-action: none;
}
.drag-handle:active {
  cursor: grabbing;
}
.drag-handle svg {
  pointer-events: none;
}
.collapse-button {
  width: 28px;
  height: 28px;
  border-radius: 6px;
  color: var(--muted);
}
.collapse-chevron {
  transition: transform 220ms cubic-bezier(0.2, 0.7, 0.2, 1);
  transform: rotate(0deg);
  pointer-events: none;
}
.collapse-chevron.expanded {
  transform: rotate(90deg);
}
@media (prefers-reduced-motion: reduce) {
  .collapse-chevron {
    transition: none;
  }
}
.node-title {
  display: grid;
  gap: 3px;
  text-align: left;
  border: 0;
  padding: 0;
  background: transparent;
  min-width: 0;
  flex: 1;
}
.node-title strong {
  font-size: 14px;
  overflow-wrap: anywhere;
}
small {
  font-size: 11px;
  color: var(--muted);
  font-weight: normal;
}
.row-tools {
  display: flex;
  align-items: center;
  gap: 6px;
}
.visibility {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  padding: 4px;
  white-space: nowrap;
}
.visibility input {
  width: 15px;
  height: 15px;
  min-height: 15px;
  margin: 0;
}
.hidden-tag {
  font-size: 11px;
  color: var(--muted);
  white-space: nowrap;
}
@media (max-width: 700px) {
  .editor-row {
    padding: 10px 4px;
    gap: 4px;
  }
  .drag-handle {
    width: 16px;
  }
  .collapse-button {
    width: 20px;
  }
  .node-title strong {
    font-size: 12px;
  }
  .visibility {
    min-height: 40px;
    padding: 0;
  }
  .visibility span {
    display: none;
  }
  .hidden-tag {
    display: none;
  }
}
</style>
