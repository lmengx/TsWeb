import {
  onActivated,
  onDeactivated,
  onMounted,
  onUnmounted,
  shallowRef,
  watch,
} from "vue";

// 只读取游戏服快照。切服、挂起或保存时作废旧请求，避免旧世界的状态覆盖新页面。
export function useSeedRules(host, kind, ready) {
  const report = shallowRef(null);
  let active = false,
    generation = 0,
    timer;
  function stop() {
    generation++;
    clearTimeout(timer);
    report.value = null;
  }
  async function refresh() {
    clearTimeout(timer);
    const serverId = host.state.serverId;
    if (
      !active ||
      !serverId ||
      !ready() ||
      document.visibilityState === "hidden"
    )
      return stop();
    const request = ++generation;
    let delay = 30000;
    try {
      const data = await host.api(
        "/api/anticheat/" + kind + "-config?seedRules=1",
        {
          headers: { "x-server-id": serverId },
          cache: "no-store",
        },
      );
      if (request !== generation) return;
      report.value = data?.report ?? null;
      if (data?.loading) delay = 5000;
      else if (!report.value) delay = 120000;
    } catch {
      if (request !== generation) return;
      report.value = null;
      delay = 60000;
    }
    timer = setTimeout(refresh, delay);
  }
  function start() {
    if (active) return;
    active = true;
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    refresh();
  }
  function pause() {
    active = false;
    document.removeEventListener("visibilitychange", refresh);
    window.removeEventListener("focus", refresh);
    stop();
  }
  watch([() => host.state.serverId, ready], () => {
    stop();
    refresh();
  });
  onMounted(start);
  onActivated(start);
  onDeactivated(pause);
  onUnmounted(pause);
  return { report, refresh };
}
