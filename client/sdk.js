import { inject, ref, onMounted, onUnmounted, watch } from "vue";
import { onBeforeRouteLeave } from "vue-router";
export { NAV_ORDER, SYSTEM_NAV_ORDER } from "./core/navigation-order.js";
export { randomId } from "./core/ids.js";
export { default as UiCard } from "./ui/UiCard.vue";
export { default as UiModal } from "./ui/UiModal.vue";
export { default as UiResource } from "./ui/UiResource.vue";
export { default as UiJsonEditor } from "./ui/UiJsonEditor.vue";
export { default as UiPager } from "./ui/UiPager.vue";
export { default as UiInitChoices } from "./ui/UiInitChoices.vue";
export const HostKey = Symbol.for("tsweb.vue.host");
export function useHost() {
  const host = inject(HostKey);
  if (!host) throw new Error("Vue 插件必须挂载在 TSWeb 宿主内");
  return host;
}
export function useResource(load, { server = false } = {}) {
  const host = useHost();
  const data = ref(null),
    loading = ref(false),
    error = ref("");
  let generation = 0,
    controller;
  async function refresh() {
    const current = ++generation;
    controller?.abort();
    controller = new AbortController();
    loading.value = true;
    error.value = "";
    try {
      const value = await load(controller.signal);
      if (current === generation) data.value = value;
    } catch (err) {
      if (current === generation && err.name !== "AbortError")
        error.value = err.message;
    } finally {
      if (current === generation) loading.value = false;
    }
  }
  onMounted(refresh);
  if (server)
    watch(
      () => host.state.serverId,
      () => {
        data.value = null;
        refresh();
      },
    );
  onUnmounted(() => {
    generation++;
    controller?.abort();
  });
  return { data, loading, error, refresh };
}
export function rows(data, ...keys) {
  if (Array.isArray(data)) return data;
  for (const key of keys) if (Array.isArray(data?.[key])) return data[key];
  return [];
}
export function useDirtyGuard(isDirty) {
  const host = useHost();
  const allow = () => !isDirty() || confirm("当前修改尚未保存，确认离开？");
  host.leaveGuards.add(allow);
  onBeforeRouteLeave(() => (host.state.disposing.length ? true : allow()));
  const beforeUnload = (event) => {
    if (isDirty()) {
      event.preventDefault();
      event.returnValue = "";
    }
  };
  onMounted(() => window.addEventListener("beforeunload", beforeUnload));
  onUnmounted(() => {
    host.leaveGuards.delete(allow);
    window.removeEventListener("beforeunload", beforeUnload);
  });
}
