import { ref, computed, onMounted, onUnmounted } from 'vue';
import { presentation } from './presentation.js';
const REFRESH_RECEIPT = 'tsweb:market:refresh';
// 同一文档内取消刷新或切换页面，不应被当作已经加载了新界面。
const pageStartedAt = globalThis.performance?.timeOrigin ?? Date.now();
const pageAge = () => globalThis.performance?.now() ?? Date.now() - pageStartedAt;

export function useMarketTasks(host, onCompleted) {
  const taskState = ref({ jobs: [], paused: false, revision: 0 });
  const recentlyCompleted = ref(new Set());
  let completionTimer;
  const taskError = ref(''), taskBusy = ref(false), taskAction = ref('');
  const taskServers = ref([]), draggingId = ref(''), taskOrder = ref(null);
  let disposed = false, timer, reloadTimer, controller, dragRevision = 0, dragOriginal = [], touchStart, errorSource = '', serverReadAt = 0;
  // 队列的确认记录是共享的。别的标签页刷新后，本页仍需加载在本页打开后完成的更新。
  let earliestStart = 0, latestStart = Infinity;
  const taskJobs = computed(() => taskState.value.jobs.map(job =>
    job.state === 'done' && job.refreshAcknowledged && job.finishedAt > latestStart
      ? { ...job, refreshRequired: true } : job));
  const taskActive = computed(() => taskJobs.value.find(job => job.state === 'active'));
  const taskWaiting = computed(() => {
    const waiting = taskJobs.value.filter(job => job.state === 'waiting');
    return taskOrder.value ? taskOrder.value.map(id => waiting.find(job => job.id === id)).filter(Boolean) : waiting;
  });
  const reservedTasks = computed(() => taskJobs.value.filter(job => ['preparing', 'scheduled'].includes(job.state)).slice().sort((a, b) => a.scheduledAt - b.scheduledAt));
  const runningTasks = computed(() => [...(taskActive.value ? [taskActive.value] : []), ...taskWaiting.value, ...reservedTasks.value]);
  const completedTasks = computed(() => taskJobs.value.filter(job => !['active', 'waiting', 'preparing', 'scheduled'].includes(job.state)).slice().reverse());
  const taskEffects = computed(() => taskJobs.value.filter(job => job.state === 'done' && (job.refreshRequired || job.restartServerIds?.length)));
  const taskRefresh = computed(() => taskEffects.value.filter(job => job.refreshRequired));
  const taskRestartServers = computed(() => [...new Set(taskEffects.value.flatMap(job => job.restartServerIds || []))].map(id => taskServers.value.find(server => server.id === id) || { id, name: id }));
  const taskBlocked = name => runningTasks.value.some(job => job.name === name);
  const taskName = job => presentation(job).title;
  const taskLabel = (plugin, fallback = '更新') => {
    const job = runningTasks.value.find(job => job.name === plugin.name);
    if (!job) return fallback === '更新' && (plugin.hostUi || plugin.name === 'web') ? '投放前端' : fallback;
    if (job.state === 'preparing') return '预下载中…';
    if (job.state === 'scheduled') return '已预约';
    const verb = job.name === 'web' ? '投放' : job.action === 'install' ? '安装' : '更新';
    return job.state === 'active' ? `${verb}中…` : `等待${verb}`;
  };
  const taskPercent = job => job.state === 'done' ? 100 : job.progress?.total && ['download', 'deps'].includes(job.progress.phase)
    ? Math.max(0, Math.min(100, Math.round(job.progress.done / job.progress.total * 100))) : null;
  const taskSummaryPercent = computed(() => {
    const current = taskActive.value;
    return current ? taskPercent(current) : 0;
  });

  // 入队、控制和轮询都会带回队列快照。只提示本次观察到的完成事件，首次载入不重播历史。
  function applySnapshot(next) {
    if (disposed || next.revision < taskState.value.revision) return;
    const previous = new Map(taskState.value.jobs.map(job => [job.id, job.state]));
    const jobs = next.jobs || [];
    const completed = jobs.filter(job => job.state === 'done' && previous.get(job.id) !== 'done' &&
      (previous.has(job.id) || job.id === next.task?.id));
    taskState.value = { ...next, jobs };
    if (!completed.length) return;
    for (const job of completed) recentlyCompleted.value.add(job.name);
    clearTimeout(completionTimer);
    completionTimer = setTimeout(() => recentlyCompleted.value.clear(), 4300);
    onCompleted();
  }

  async function pollTasks() {
    if (disposed) return;
    controller = new AbortController();
    try {
      const requestedAt = pageAge();
      const next = await host.api('/api/market/tasks', { signal: controller.signal });
      if (disposed || next.revision < taskState.value.revision) return;
      // 快照生成于请求与响应之间。仅用首次往返推算文档启动时间的上下界，
      // 避免客户端时钟偏差或后续设备休眠导致本页的新任务被自动确认。
      if (latestStart === Infinity && Number.isFinite(next.serverNow)) {
        earliestStart = next.serverNow - Math.ceil(pageAge());
        latestStart = next.serverNow - Math.floor(requestedAt);
      }
      // 确认成功后用控制接口返回的新快照，避免刚加载就闪现一批过时的刷新提示。
      const acknowledged = await acknowledgeLoadedUpdates(next);
      if (disposed) return;
      if (!acknowledged) applySnapshot(next);
      if (errorSource === 'read') { taskError.value = ''; errorSource = ''; }
      if (taskRestartServers.value.length && Date.now() - serverReadAt > 10000) {
        const installed = await host.api('/api/market/installed', { signal: controller.signal });
        if (!disposed) { taskServers.value = installed.servers || []; serverReadAt = Date.now(); }
      }
    } catch (error) {
      if (!disposed && error.name !== 'AbortError' && errorSource !== 'action') { taskError.value = error.message || '更新任务读取失败'; errorSource = 'read'; }
    } finally {
      if (!disposed) timer = setTimeout(pollTasks, runningTasks.value.length ? 850 : 3000);
    }
  }
  onMounted(() => {
    window.addEventListener('pagehide', saveRefreshReceipt);
    pollTasks();
  });
  onUnmounted(() => {
    window.removeEventListener('pagehide', saveRefreshReceipt);
    disposed = true; clearTimeout(timer); clearTimeout(reloadTimer); clearTimeout(completionTimer); controller?.abort(); cancelTaskDrag();
  });

  async function taskControl(action, extra = {}) {
    if (taskBusy.value) return false;
    taskBusy.value = true;
    try {
      const next = await host.api('/api/market/tasks/control', { method: 'POST', json: { action, ...extra } });
      if (!disposed) { applySnapshot(next); taskError.value = ''; errorSource = ''; }
      return true;
    } catch (error) {
      if (!disposed) { taskError.value = error.message || '任务操作失败'; errorSource = 'action'; }
      return false;
    } finally { taskBusy.value = false; }
  }
  async function enqueueTask(plugin, action, installDeps = false, extra = {}) {
    if (plugin.hostUi || plugin.name === 'web') action = 'host-ui';
    const next = await host.api('/api/market/tasks', { method: 'POST', json: { name: plugin.name, action, installDeps, ...extra } });
    if (!disposed) { applySnapshot(next); taskError.value = ''; errorSource = ''; }
    return next;
  }
  async function applyTaskAction() {
    if (taskAction.value !== 'refresh' || taskBusy.value || !taskRefresh.value.length) return;
    taskBusy.value = true;
    try {
      saveRefreshReceipt();
      window.location.reload();
    } finally {
      // 浏览器的未保存确认可能取消导航，此时允许用户再次操作。
      reloadTimer = setTimeout(() => { taskBusy.value = false; }, 1200);
    }
  }
  // 浏览器直接刷新也记录已完成任务，兼容尚未返回 serverNow 的市场后端。
  function saveRefreshReceipt() {
    if (!taskRefresh.value.length) return;
    const jobs = taskRefresh.value.map(({ id, name, version, finishedAt }) => ({ id, name, version, finishedAt }));
    try { sessionStorage.setItem(REFRESH_RECEIPT, JSON.stringify({ pageStartedAt, jobs })); } catch { /* 可依靠服务器时间 */ }
  }
  async function acknowledgeLoadedUpdates(snapshot) {
    if (host.state.pluginsReconciling) return false;
    let receipt;
    try { receipt = JSON.parse(sessionStorage.getItem(REFRESH_RECEIPT) || 'null'); } catch { /* 存储不可用 */ }
    const previousPage = Number.isFinite(receipt?.pageStartedAt) && receipt.pageStartedAt < pageStartedAt && Array.isArray(receipt.jobs);
    const ids = (snapshot.jobs || []).filter(job => {
      if (job.state !== 'done' || !job.refreshRequired || host.state.errors?.[job.name]) return false;
      if (Number.isFinite(job.finishedAt) && job.finishedAt > 0 && job.finishedAt < earliestStart) return true;
      return previousPage && receipt.jobs.some(saved => saved?.id === job.id && saved.name === job.name &&
        saved.version === job.version && saved.finishedAt === job.finishedAt);
    }).map(job => job.id);
    const acknowledged = ids.length > 0 && await taskControl('acknowledge-refresh', { ids });
    if (previousPage && (!ids.length || acknowledged)) {
      try { sessionStorage.removeItem(REFRESH_RECEIPT); } catch { /* 无存储权限 */ }
    }
    return acknowledged;
  }
  async function openServerConsole(server) {
    if (await host.selectServer(server.id) === false) return;
    await host.whenPluginsSettled?.();
    window.location.hash = '#/s/terminal';
    taskAction.value = '';
  }
  function startTaskDrag(job, event) {
    if (job.state !== 'waiting' || taskBusy.value) { event?.preventDefault(); return; }
    draggingId.value = job.id;
    dragRevision = taskState.value.revision;
    dragOriginal = taskWaiting.value.map(job => job.id);
    taskOrder.value = [...dragOriginal];
    if (event?.dataTransfer) { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', job.id); }
  }
  function overTask(job, event) {
    if (!draggingId.value || job.state !== 'waiting') return;
    event?.preventDefault();
    if (event?.dataTransfer) event.dataTransfer.dropEffect = 'move';
    const order = [...(taskOrder.value || [])];
    const from = order.indexOf(draggingId.value), to = order.indexOf(job.id);
    if (from < 0 || to < 0 || from === to) return;
    order.splice(from, 1); order.splice(to, 0, draggingId.value); taskOrder.value = order;
  }
  async function finishTaskDrag(event) {
    event?.preventDefault();
    if (!draggingId.value) return;
    const ids = [...(taskOrder.value || [])];
    draggingId.value = '';
    if (ids.join(',') !== dragOriginal.join(',')) await taskControl('reorder', { ids, revision: dragRevision });
    taskOrder.value = null;
  }
  function removePointerListeners() {
    document.removeEventListener('pointermove', touchTaskMove, true);
    document.removeEventListener('pointerup', touchTaskEnd, true);
    document.removeEventListener('pointercancel', cancelTaskDrag, true);
  }
  function cancelTaskDrag() { removePointerListeners(); draggingId.value = ''; taskOrder.value = null; touchStart = null; }
  function touchTaskStart(job, event) {
    if (event.button !== 0 || taskBusy.value) return;
    event.preventDefault();
    startTaskDrag(job);
    event.currentTarget.setPointerCapture(event.pointerId);
    touchStart = { id: event.pointerId, y: event.clientY };
    // Vue moves the row during preview, which can release pointer capture.
    // Listen on the document so releasing over another row still saves order.
    document.addEventListener('pointermove', touchTaskMove, true);
    document.addEventListener('pointerup', touchTaskEnd, true);
    document.addEventListener('pointercancel', cancelTaskDrag, true);
  }
  function touchTaskMove(event) {
    if (!touchStart || touchStart.id !== event.pointerId) return;
    const row = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-task-id]');
    const job = taskWaiting.value.find(job => job.id === row?.dataset.taskId);
    if (job) overTask(job, event);
  }
  function touchTaskEnd(event) {
    if (!touchStart || touchStart.id !== event.pointerId) return;
    touchStart = null;
    removePointerListeners();
    finishTaskDrag(event);
  }
  async function moveTask(job, direction) {
    if (taskBusy.value) return;
    const ids = taskWaiting.value.map(job => job.id), from = ids.indexOf(job.id), to = from + direction;
    if (from < 0 || to < 0 || to >= ids.length) return;
    [ids[from], ids[to]] = [ids[to], ids[from]];
    await taskControl('reorder', { ids, revision: taskState.value.revision });
  }
  const canOpenConsole = computed(() => host.canFeature?.('base:terminal') === true);
  return { canOpenConsole, taskState, taskJobs, taskActive, taskWaiting, runningTasks, completedTasks, taskEffects, taskRefresh,
    taskRestartServers, taskSummaryPercent, taskError, taskBusy, taskAction, draggingId, recentlyCompleted,
    taskBlocked, taskName, taskLabel, taskPercent, taskControl, enqueueTask, applyTaskAction, openServerConsole,
    startTaskDrag, overTask, finishTaskDrag, cancelTaskDrag, touchTaskStart, touchTaskMove, touchTaskEnd, moveTask };
}
