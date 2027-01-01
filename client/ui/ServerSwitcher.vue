<script setup>
import { ref, computed, onMounted, onUnmounted, nextTick, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useHost } from "@tsweb/client";
const props = defineProps({ variant: { type: String, default: "desktop" } });
const host = useHost(),
  route = useRoute(),
  router = useRouter();
const admin = computed(() => host.canFeature("web:servers"));
const canSwitch = computed(() => Boolean(host.state.user));
const hiddenHere = computed(
  () => props.variant === "mobile" && route.path === "/b/servers",
);
const servers = computed(() => host.state.servers);
const currentServer = computed(() =>
  servers.value.find((s) => s.id === host.state.serverId),
);
const currentServerId = computed(() => host.state.serverId);
const open = ref(false),
  triggerRef = ref(null),
  panel = ref(null),
  dropStyle = ref({});
let timer;
const controller = new AbortController();
function close() {
  if (!open.value) return;
  open.value = false;
  triggerRef.value?.focus();
}
async function toggle() {
  open.value = !open.value;
  if (open.value) {
    if (props.variant === "desktop" && triggerRef.value) {
      const rect = triggerRef.value.getBoundingClientRect();
      const width = Math.min(Math.max(rect.width, 208), window.innerWidth - 16);
      const top = Math.min(rect.bottom + 8, window.innerHeight - 120);
      dropStyle.value = {
        top: `${top}px`,
        left: `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`,
        width: `${width}px`,
        maxHeight: `${Math.max(100, Math.min(480, window.innerHeight - top - 12))}px`,
      };
    }
    await nextTick();
    panel.value?.focus();
  }
}
function switchTo(server) {
  host.selectServer(server.id);
  close();
}
function goManage() {
  close();
  router.push("/b/servers");
}
function key(event) {
  if (!open.value) return;
  if (event.key === "Escape") close();
  if (event.key === "Tab") {
    const nodes = [...panel.value.querySelectorAll("button")],
      first = nodes[0],
      last = nodes.at(-1);
    if (
      event.shiftKey &&
      (document.activeElement === first ||
        document.activeElement === panel.value)
    ) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }
}
onMounted(() => {
  document.addEventListener("keydown", key);
  window.addEventListener("resize", close);
  // The desktop instance owns status polling; the mobile instance uses the same host state.
  if (props.variant === "desktop")
    timer = setInterval(
      () => host.refreshServers({ signal: controller.signal }).catch(() => {}),
      15000,
    );
});
onUnmounted(() => {
  controller.abort();
  clearInterval(timer);
  document.removeEventListener("keydown", key);
  window.removeEventListener("resize", close);
});
watch(() => route.fullPath, () => { if (open.value) close(); });
</script>
<template>
  <!-- ═══ 桌面：侧边栏顶部胶囊 ═══ -->
  <div v-if="canSwitch && variant === 'desktop'" class="sw-desktop">
    <button
      ref="triggerRef"
      class="sw-pill"
      data-server-selection-target
      :class="{ open }"
      title="切换服务器"
      :aria-expanded="open"
      aria-haspopup="dialog"
      @click="toggle"
    >
      <span class="sw-dot" :class="{ online: currentServer?.connected }"></span>
      <span class="sw-name">{{ currentServer?.name || "暂无服务器" }}</span>
      <svg
        class="sw-chevron"
        :class="{ rotated: open }"
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2.5"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <polyline points="9 18 15 12 9 6"></polyline>
      </svg>
    </button>
  </div>

  <!-- ═══ 移动：内容区顶部服务器条 ═══ -->
  <button
    v-if="canSwitch && variant === 'mobile' && !hiddenHere"
    ref="triggerRef"
    class="sw-bar"
    :aria-expanded="open"
    :class="{ open }"
    @click="toggle"
  >
    <span class="sw-dot" :class="{ online: currentServer?.connected }"></span>
    <span class="sw-bar-label">当前服务器</span>
    <span class="sw-name">{{ currentServer?.name || "暂无服务器" }}</span>
    <svg
      class="sw-chevron"
      :class="{ rotated: open }"
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2.5"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <polyline points="6 9 12 15 18 9"></polyline>
    </svg>
  </button>

  <!-- ═══ 切换面板（桌面=下拉 / 移动=底部弹层） ═══ -->
  <Teleport to="#tsweb-overlays">
    <Transition name="switcher" :duration="{ enter: 220, leave: 150 }">
    <div
      v-if="open"
      :class="variant === 'desktop' ? 'sw-backdrop' : 'sw-sheet-mask'"
      @click="close"
    >
      <div
        ref="panel"
        role="dialog"
        aria-label="切换服务器"
        aria-modal="true"
        tabindex="-1"
        :class="variant === 'desktop' ? 'sw-dropdown' : 'sw-sheet'"
        :style="variant === 'desktop' ? dropStyle : null"
        @click.stop
      >
        <div class="sw-list">
          <button
            v-for="s in servers"
            :key="s.id"
            class="sw-item"
            :class="{ current: s.id === currentServerId }"
            :aria-pressed="s.id === currentServerId"
            @click="switchTo(s)"
          >
            <span class="sw-dot" :class="{ online: s.connected }"></span>
            <span class="sw-item-name">{{ s.name || s.host }}</span>
            <span v-if="s.id === currentServerId" class="sw-tag current-tag"
              >当前</span
            >
            <span v-else-if="s.enabled === false" class="sw-tag off-tag"
              >已停用</span
            >
          </button>

          <div v-if="servers.length === 0" class="sw-empty">
            {{
              admin
                ? "尚未添加服务器，请到服务器管理页添加"
                : "尚未配置服务器，请联系管理员"
            }}
          </div>
        </div>

        <div v-if="admin" class="sw-footer">
          <button class="sw-manage" @click="goManage">
            <span>服务器管理</span>
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2.5"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <polyline points="9 18 15 12 9 6"></polyline>
            </svg>
          </button>
        </div>
      </div>
    </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
/* ── 状态点 ── */
.sw-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--accent-error);
  flex-shrink: 0;
  box-shadow: 0 0 0 2px rgba(244, 63, 94, 0.15);
}
.sw-dot.online {
  background: var(--accent-secondary);
  box-shadow: 0 0 8px rgba(16, 185, 129, 0.7);
}

.sw-name {
  flex: 1;
  min-width: 0;
  text-align: left;
  font-size: 0.86rem;
  font-weight: 700;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sw-chevron {
  color: var(--accent-primary);
  flex-shrink: 0;
  transition: transform 0.25s var(--ease-out);
}
.sw-chevron.rotated {
  transform: rotate(180deg);
}
/* 桌面胶囊是右向箭头（原「进管理页」语义），展开时转成下向而非反向 */
.sw-pill .sw-chevron.rotated {
  transform: rotate(90deg);
}

/* ═══ 桌面胶囊 ═══ */
.sw-desktop {
  margin: 0 0 12px;
  padding: 0 0 12px;
  border-bottom: 1px solid var(--border-light);
}
.sw-pill {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 11px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  cursor: pointer;
  background: var(--input);
  color: var(--text-primary);
  transition: border-color var(--dur-fast), background-color var(--dur-fast);
}
.sw-pill:hover,
.sw-pill.open {
  border-color: var(--accent-primary);
  box-shadow: var(--glow-primary);
}

/* ═══ 移动服务器条 ═══ */
.sw-bar {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  margin-bottom: 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--input);
  color: var(--text-primary);
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  transition: border-color var(--dur-fast), background-color var(--dur-fast);
}
.sw-bar.open {
  border-color: var(--accent-primary);
  box-shadow: var(--glow-primary);
}
.sw-bar-label {
  font-size: 0.7rem;
  font-weight: 700;
  letter-spacing: 0.5px;
  color: var(--text-muted);
  flex-shrink: 0;
}
.sw-bar .sw-name {
  text-align: right;
  font-size: 0.84rem;
}

/* ═══ 桌面下拉遮罩（透明，仅拦截外部点击；不得加 blur/transform，否则会改变 fixed 子元素定位基准） ═══ */
.sw-backdrop {
  position: fixed;
  inset: 0;
  z-index: 2000;
  background: transparent;
}
.sw-dropdown {
  position: fixed;
  max-height: 60vh;
  overflow-y: auto;
  background: var(--bg-primary);
  border: 1px solid var(--border-light);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-lg);
}

/* ═══ 移动底部弹层（复用现有底部面板视觉） ═══ */
.sw-sheet-mask {
  position: fixed;
  inset: 0;
  z-index: 10000;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: flex-end;
}
.sw-sheet {
  width: 100%;
  max-height: 58vh;
  overflow-y: auto;
  background: var(--bg-primary);
  border: 1px solid var(--border-light);
  border-radius: var(--radius-xl) var(--radius-xl) 0 0;
  padding-bottom: env(safe-area-inset-bottom, 0);
  box-shadow: 0 -8px 40px rgba(0, 0, 0, 0.4);
}

.switcher-enter-active,
.switcher-leave-active {
  transition: opacity var(--dur-med) var(--ease-out);
}
.switcher-enter-active :is(.sw-dropdown, .sw-sheet),
.switcher-leave-active :is(.sw-dropdown, .sw-sheet) {
  transition: transform var(--dur-med) var(--ease-out);
}
.switcher-leave-active,
.switcher-leave-active :is(.sw-dropdown, .sw-sheet) {
  transition-duration: var(--dur-fast);
  pointer-events: none;
}
.switcher-enter-from,
.switcher-leave-to { opacity: 0; }
.switcher-enter-from .sw-dropdown,
.switcher-leave-to .sw-dropdown { transform: translateY(-5px); }
.switcher-enter-from .sw-sheet,
.switcher-leave-to .sw-sheet { transform: translateY(14px); }

/* ═══ 面板内容 ═══ */
.sw-list {
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.sw-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 14px;
  border-radius: var(--radius-sm);
  color: var(--text-primary);
  font-size: 0.88rem;
  font-weight: 500;
  cursor: pointer;
  text-align: left;
  width: 100%;
  background: transparent;
  transition: background 0.15s;
  -webkit-tap-highlight-color: transparent;
}
.sw-item:hover {
  background: var(--bg-hover);
}
.sw-item.current {
  background: rgba(99, 102, 241, 0.14);
  color: var(--accent-primary);
}
.sw-item-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sw-tag {
  flex-shrink: 0;
  font-size: 0.68rem;
  font-weight: 700;
  padding: 2px 8px;
  border-radius: 999px;
}
.current-tag {
  color: var(--accent-primary);
  background: rgba(99, 102, 241, 0.16);
}
.off-tag {
  color: var(--text-muted);
  background: var(--bg-tertiary);
}

.sw-empty {
  padding: 18px 14px;
  text-align: center;
  font-size: 0.82rem;
  color: var(--text-muted);
}

.sw-footer {
  padding: 6px 10px 12px;
  border-top: 1px solid var(--border-light);
}
.sw-manage {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 14px;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-secondary);
  font-size: 0.88rem;
  font-weight: 600;
  cursor: pointer;
  transition:
    background 0.15s,
    color 0.15s;
}
.sw-manage:hover {
  background: var(--bg-hover);
  color: var(--accent-primary);
}

.sw-mobile {
  display: none;
}
@media (min-width: 761px) {
  .sw-bar {
    display: none;
  }
}
</style>
