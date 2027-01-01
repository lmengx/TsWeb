import { computed, ref, onMounted, onUnmounted, nextTick } from "vue";
import { captureServerGrid, animateServerGrid } from "./server-removal-motion.js";

// A hold is deliberately separate from a click or scrolling gesture. Only a
// completed drop writes the order, without changing the selected server.
export function useServerSort({ host, grid, blocked, onError }) {
  const holding = ref(""), dragging = ref(""), saving = ref(false);
  const allowed = computed(() => host.canAction?.("servers.post.servers.order") === true);
  let press, timer, ghost, releaseSync, disposed = false, suppressUntil = 0;
  const controller = new AbortController();
  function clear() {
    clearTimeout(timer);
    const previous = press;
    press = null;
    holding.value = dragging.value = "";
    ghost?.remove(); ghost = null;
    grid.value?.querySelectorAll(".server-sort-target").forEach(node => node.classList.remove("server-sort-target"));
    if (previous?.element.hasPointerCapture?.(previous.pointerId))
      previous.element.releasePointerCapture(previous.pointerId);
  }
  function release() { releaseSync?.(); releaseSync = null; }
  function cancel() {
    if (dragging.value) suppressUntil = performance.now() + 600;
    clear();
    if (!saving.value) release();
  }
  function down(event, id) {
    if (!allowed.value || blocked() || saving.value || press || event.button !== 0 ||
        event.target.closest("button,input,select,textarea,a")) return;
    const element = event.currentTarget;
    press = { id, element, pointerId: event.pointerId, x: event.clientX, y: event.clientY, target: null };
    holding.value = id;
    timer = setTimeout(() => {
      if (!press || blocked() || disposed) { cancel(); return; }
      releaseSync = host.deferServerSync?.();
      dragging.value = id;
      suppressUntil = performance.now() + 1000;
      element.setPointerCapture?.(event.pointerId);
      const rect = element.getBoundingClientRect();
      ghost = element.cloneNode(true);
      ghost.removeAttribute("data-server-id");
      ghost.removeAttribute("tabindex");
      ghost.removeAttribute("role");
      ghost.setAttribute("aria-hidden", "true");
      ghost.querySelectorAll("button").forEach(button => button.disabled = true);
      ghost.classList.remove("server-sort-held", "server-sort-dragging");
      ghost.classList.add("server-sort-ghost");
      Object.assign(ghost.style, { position: "fixed", left: rect.left + "px", top: rect.top + "px", width: rect.width + "px", height: rect.height + "px", margin: "0", zIndex: "10006", pointerEvents: "none", transform: "rotate(-2deg) scale(1.025)" });
      (document.getElementById("tsweb-overlays") || document.body).appendChild(ghost);
    }, 420);
  }
  function move(event) {
    if (!press || event.pointerId !== press.pointerId) return;
    const dx = event.clientX - press.x, dy = event.clientY - press.y;
    if (!dragging.value) {
      if (Math.hypot(dx, dy) > 9) { suppressUntil = performance.now() + 600; cancel(); }
      return;
    }
    event.preventDefault();
    ghost.style.transform = `translate(${dx}px,${dy}px) rotate(-2deg) scale(1.025)`;
    const target = document.elementFromPoint?.(event.clientX, event.clientY)?.closest("[data-server-id]");
    grid.value?.querySelectorAll(".server-sort-target").forEach(node => node.classList.remove("server-sort-target"));
    press.target = target && grid.value.contains(target) ? target.dataset.serverId : null;
    if (press.target && press.target !== press.id) target.classList.add("server-sort-target");
  }
  function applyOrder(ids) {
    const records = new Map(host.state.servers.map(server => [server.id, server]));
    const ordered = ids.map(id => records.get(id)).filter(Boolean);
    const included = new Set(ids);
    ordered.push(...host.state.servers.filter(server => !included.has(server.id)));
    host.state.servers.splice(0, host.state.servers.length, ...ordered);
  }
  async function commit(from, to) {
    if (from < 0 || to < 0 || from === to || saving.value || disposed) { release(); return; }
    saving.value = true;
    releaseSync ||= host.deferServerSync?.();
    const before = host.state.servers.map(server => server.id), ids = [...before];
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    const positions = captureServerGrid(grid.value);
    applyOrder(ids);
    await nextTick();
    const motion = animateServerGrid(grid.value, positions, controller.signal).catch(() => {});
    try {
      await host.api("/api/servers/order", { method: "POST", json: { ids }, signal: controller.signal });
    } catch (error) {
      if (!disposed) {
        const rollbackPositions = captureServerGrid(grid.value);
        applyOrder(before);
        await nextTick();
        await animateServerGrid(grid.value, rollbackPositions, controller.signal).catch(() => {});
        onError(`顺序保存失败，已恢复：${error.message}`);
      }
    } finally {
      await motion;
      saving.value = false;
      release();
    }
  }
  function up(event) {
    if (!press || event.pointerId !== press.pointerId) return;
    const from = host.state.servers.findIndex(server => server.id === press.id);
    const to = host.state.servers.findIndex(server => server.id === press.target);
    const active = !!dragging.value;
    if (active) { event.preventDefault(); suppressUntil = performance.now() + 600; }
    clear();
    if (active) return commit(from, to);
    release();
  }
  function key(event, id) {
    if (!event.altKey || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key) ||
        !allowed.value || blocked() || saving.value || press || event.target.closest("input,textarea,select")) return;
    event.preventDefault(); event.stopPropagation();
    const from = host.state.servers.findIndex(server => server.id === id);
    const to = from + (["ArrowLeft", "ArrowUp"].includes(event.key) ? -1 : 1);
    if (to < 0 || to >= host.state.servers.length) return;
    return commit(from, to);
  }
  function touchMove(event) { if (dragging.value && event.cancelable) event.preventDefault(); }
  function escape(event) { if (event.key === "Escape" && press) { event.preventDefault(); cancel(); } }
  onMounted(() => {
    document.addEventListener("touchmove", touchMove, { passive: false });
    document.addEventListener("keydown", escape);
    window.addEventListener("blur", cancel);
  });
  onUnmounted(() => {
    disposed = true;
    controller.abort(); cancel(); release();
    document.removeEventListener("touchmove", touchMove);
    document.removeEventListener("keydown", escape);
    window.removeEventListener("blur", cancel);
  });
  return { holding, dragging, saving, allowed, down, move, up, cancel, key, suppressClick: () => !!dragging.value || performance.now() < suppressUntil };
}
