<script setup>
import { ref, nextTick, onMounted, onUnmounted } from "vue";
import ExplorerIcon from "./ExplorerIcon.vue";
const props = defineProps({
  x: Number,
  y: Number,
  server: Boolean,
  single: Boolean,
  folder: Boolean,
  editable: Boolean,
  filesOnly: Boolean,
  disabled: Boolean,
});
const emit = defineEmits(["action", "close"]);
const popup = ref(null),
  sendButton = ref(null),
  submenu = ref(null),
  sending = ref(false),
  ready = ref(false),
  sendReady = ref(false);
const position = ref({ left: props.x + "px", top: props.y + "px" }),
  sendPosition = ref({});
const target =
  typeof document !== "undefined" && document.querySelector("#tsweb-overlays")
    ? "#tsweb-overlays"
    : "body";
function action(value) {
  emit("action", value);
  emit("close", "action");
}
function buttons(container) {
  return [...(container?.querySelectorAll("button:not(:disabled)") || [])];
}
async function expand(focus = false) {
  if (props.disabled || !props.filesOnly) return;
  sendReady.value = false;
  sending.value = true;
  await nextTick();
  if (!submenu.value || !sendButton.value) return;
  const anchor = sendButton.value.getBoundingClientRect(),
    box = submenu.value.getBoundingClientRect();
  sendPosition.value = {
    left:
      Math.max(
        8,
        Math.min(
          window.innerWidth - box.width - 8,
          anchor.right + box.width + 8 <= window.innerWidth
            ? anchor.right + 3
            : anchor.left - box.width - 3,
        ),
      ) + "px",
    top:
      Math.max(8, Math.min(anchor.top, window.innerHeight - box.height - 8)) +
      "px",
  };
  sendReady.value = true;
  await nextTick();
  if (focus) buttons(submenu.value)[0]?.focus({ preventScroll: true });
}
function keydown(event) {
  if (event.key === "Escape") {
    event.preventDefault();
    emit("close", "keyboard");
    return;
  }
  if (event.key === "Tab") {
    emit("close");
    return;
  }
  const inside = !!event.target.closest(".context-submenu");
  if (event.key === "ArrowRight" && event.target === sendButton.value) {
    event.preventDefault();
    expand(true);
    return;
  }
  if (event.key === "ArrowLeft" && inside) {
    event.preventDefault();
    sending.value = false;
    sendButton.value.focus({ preventScroll: true });
    return;
  }
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  const items = buttons(inside ? submenu.value : popup.value).filter(
    (el) => inside || !el.closest(".context-submenu"),
  );
  const current = items.indexOf(event.target),
    step = event.key === "ArrowUp" ? -1 : 1;
  const index =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? items.length - 1
        : (current + step + items.length) % items.length;
  items[index]?.focus({ preventScroll: true });
}
function outside(event) {
  if (!event.target.closest(".file-context-menu")) emit("close");
}
function dismiss() {
  emit("close");
}
function scrolled(event) {
  if (!event.target.closest?.(".file-context-menu")) dismiss();
}
onMounted(async () => {
  await nextTick();
  if (!popup.value) return;
  const box = popup.value.getBoundingClientRect();
  position.value = {
    left:
      Math.max(8, Math.min(props.x, window.innerWidth - box.width - 8)) + "px",
    top:
      Math.max(8, Math.min(props.y, window.innerHeight - box.height - 8)) +
      "px",
  };
  ready.value = true;
  await nextTick();
  if (!popup.value) return;
  buttons(popup.value)[0]?.focus({ preventScroll: true });
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("scroll", scrolled, true);
  window.addEventListener("resize", dismiss);
});
onUnmounted(() => {
  document.removeEventListener("pointerdown", outside, true);
  document.removeEventListener("scroll", scrolled, true);
  window.removeEventListener("resize", dismiss);
});
</script>
<template>
  <Teleport :to="target">
    <div
      ref="popup"
      class="file-context-menu"
      :style="[position, { visibility: ready ? 'visible' : 'hidden' }]"
      role="menu"
      aria-label="文件右键菜单"
      @keydown.stop="keydown"
      @contextmenu.prevent
    >
      <button
        role="menuitem"
        :disabled="disabled || !single || (!folder && !editable) || !server"
        @mouseenter="sending = false"
        @click="action(folder ? 'open' : 'edit')"
      >
        <ExplorerIcon :name="folder ? 'folder' : 'edit'" /><span>{{
          folder ? "打开" : "编辑"
        }}</span
        ><kbd>Enter</kbd>
      </button>
      <div
        class="context-send"
        @mouseenter="expand()"
        @mouseleave="sending = false"
      >
        <button
          ref="sendButton"
          role="menuitem"
          aria-haspopup="menu"
          :aria-expanded="sending"
          :disabled="disabled || !filesOnly"
          @click="expand(true)"
        >
          <ExplorerIcon name="share" /><span>发送到</span
          ><ExplorerIcon class="submenu-arrow" name="chevron" />
        </button>
        <div
          v-if="sending && filesOnly && !disabled"
          ref="submenu"
          class="file-context-menu context-submenu"
          :style="[
            sendPosition,
            { visibility: sendReady ? 'visible' : 'hidden' },
          ]"
          role="menu"
          aria-label="发送到"
        >
          <button role="menuitem" @click="action('download')">
            <ExplorerIcon name="download" /><span>浏览器</span>
          </button>
          <button
            role="menuitem"
            :disabled="!server"
            @click="action('transfer')"
          >
            <ExplorerIcon name="share" /><span>后端转存</span>
          </button>
        </div>
      </div>
      <div class="context-separator" role="separator" />
      <button
        role="menuitem"
        :disabled="disabled || !server"
        @mouseenter="sending = false"
        @click="action('cut')"
      >
        <ExplorerIcon name="cut" /><span>剪切</span><kbd>Ctrl+X</kbd>
      </button>
      <button
        role="menuitem"
        :disabled="disabled || !server || !filesOnly"
        @mouseenter="sending = false"
        @click="action('copy')"
      >
        <ExplorerIcon name="copy" /><span>复制</span><kbd>Ctrl+C</kbd>
      </button>
      <button
        role="menuitem"
        :disabled="disabled"
        @mouseenter="sending = false"
        @click="action('delete')"
      >
        <ExplorerIcon name="delete" /><span>删除</span><kbd>Delete</kbd>
      </button>
      <button
        role="menuitem"
        :disabled="disabled || !server || !single"
        @mouseenter="sending = false"
        @click="action('rename')"
      >
        <ExplorerIcon name="rename" /><span>重命名</span><kbd>F2</kbd>
      </button>
      <div class="context-separator" role="separator" />
      <button
        role="menuitem"
        @mouseenter="sending = false"
        @click="action('properties')"
      >
        <ExplorerIcon name="properties" /><span>属性</span><kbd>Alt+Enter</kbd>
      </button>
    </div>
  </Teleport>
</template>
<style scoped>
.file-context-menu {
  position: fixed;
  z-index: 10030;
  width: 242px;
  max-width: calc(100vw - 16px);
  max-height: calc(100dvh - 16px);
  overflow: visible;
  box-sizing: border-box;
  padding: 6px;
  background: var(--surface-solid, #fff);
  color: var(--text, #202020);
  border: 1px solid var(--border, #ddd);
  border-radius: 9px;
  box-shadow:
    0 8px 32px #0003,
    0 2px 6px #0001;
  font-size: 13px;
}
.file-context-menu button {
  display: flex;
  align-items: center;
  gap: 12px;
  box-sizing: border-box;
  width: 100%;
  min-height: 35px;
  padding: 7px 10px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  outline-offset: -2px;
}
.file-context-menu button:hover:not(:disabled),
.file-context-menu button:focus-visible {
  background: var(--surface-raised, #f0f0f0);
}
.file-context-menu button:disabled {
  opacity: 0.35;
  cursor: default;
}
.file-context-menu button span {
  flex: 1;
}
.file-context-menu kbd {
  font:
    11px "Segoe UI",
    sans-serif;
  color: var(--muted, #777);
}
.context-separator {
  height: 1px;
  background: var(--border, #ddd);
  margin: 5px 3px;
}
.context-send {
  position: relative;
}
.context-send:has([aria-expanded="true"]) > button {
  background: var(--surface-raised, #f0f0f0);
}
.submenu-arrow {
  width: 12px;
  height: 12px;
}
.context-submenu {
  width: 190px;
}
.context-submenu::before {
  content: "";
  position: absolute;
  inset: -4px;
  z-index: -1;
}
</style>
