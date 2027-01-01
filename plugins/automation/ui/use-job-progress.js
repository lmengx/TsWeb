import { onScopeDispose, ref, shallowRef } from "vue";

export function useJobProgress(request) {
  const job = shallowRef(null), upload = shallowRef(null), syncError = ref("");
  let timer, controller;
  function close() {
    clearTimeout(timer);
    controller?.abort();
    job.value = upload.value = null;
    syncError.value = "";
  }
  function open(summary, initialUpload = null) {
    close();
    if (!summary?.id) return;
    job.value = summary;
    upload.value = initialUpload;
    const endpoint = "workspace?job=" + encodeURIComponent(summary.id);
    controller = new AbortController();
    const { signal } = controller;
    async function poll() {
      let delay = 1000;
      try {
        const deadline = typeof AbortSignal.any === "function" && typeof AbortSignal.timeout === "function"
          ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : signal;
        const result = await request(endpoint, { signal: deadline, cache: "no-store" });
        if (signal.aborted) return;
        if (result.job?.id !== summary.id) throw Error("未收到当前任务的进度");
        job.value = result.job;
        upload.value = result.upload ?? null;
        syncError.value = "";
        const { status, due } = result.job;
        if (status === "scheduled" && due - Date.now() > 10000) delay = 5000;
        if (["cancelled", "expired", "failed", "restored"].includes(status)) return;
        if (status === "completed") {
          // The server includes waiting automatic uploads before the first receipt.
          if (!result.upload || ["done", "failed"].includes(result.upload.status)) return;
          if (result.upload.status === "queued") delay = 3000;
        }
      } catch (e) {
        if (signal.aborted) return;
        if ([401, 403, 404].includes(e.status)) {
          job.value = { id: summary.id };
          upload.value = null;
          syncError.value = "任务不存在或已失去查看权限";
          return;
        }
        syncError.value = "进度同步中断，正在重试";
        delay = 3000;
      }
      if (!signal.aborted) timer = setTimeout(poll, delay);
    }
    poll();
  }
  onScopeDispose(close);
  return { job, upload, syncError, open, close };
}
