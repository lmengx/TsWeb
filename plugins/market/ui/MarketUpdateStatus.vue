<script setup>
import { computed, ref, watch, onUnmounted } from 'vue';
import { UiModal } from '@tsweb/client';
import MarketIcon from './MarketIcon.vue';
const props = defineProps({ queue: { type: Object, required: true }, submitted: Object, showSummary: Boolean });
const emit = defineEmits(['dismiss', 'tasks']);
const visible = ref(false);
let timer;
watch(() => props.submitted, value => {
  clearTimeout(timer); visible.value = !!value;
  if (value) timer = setTimeout(() => { visible.value = false; emit('dismiss'); }, 5500);
}, { immediate: true });
onUnmounted(() => clearTimeout(timer));
const submittedJob = computed(() => [...props.queue.taskJobs].reverse().find(job => job.name === props.submitted?.name));
const submittedLabel = computed(() => {
  const job = submittedJob.value, verb = props.submitted?.action === 'install' ? '安装' : '更新';
  if (job?.state === 'failed') return `${verb}未完成`;
  if (job?.state === 'cancelled') return '任务已取消';
  if (job?.state === 'preparing') return '正在预下载，预约时间到达后安装';
  if (job?.state === 'scheduled') return '已下载，等待预约时间';
  if (job?.state === 'active') return `正在${verb}`;
  return props.queue.taskState.paused ? '任务已添加，队列已暂停' : `已安排${verb}`;
});
const serverUpdate = computed(() => props.queue.taskRefresh.some(job => job.name === 'servers'));
function close() { if (!props.queue.taskBusy) props.queue.taskAction = ''; }
</script>
<template>
  <section v-if="showSummary && queue.taskRestartServers.length" class="update-ready" aria-label="待重启游戏服">
    <button class="secondary" aria-label="查看游戏服" :title="`${queue.taskRestartServers.length} 台游戏服需要手动重启`"
      aria-haspopup="dialog" @click="queue.taskAction = 'restart'">
      <MarketIcon name="server" /><span>查看游戏服</span>
    </button>
  </section>
  <Transition name="update-toast">
    <div v-if="visible && submitted && submittedJob?.state !== 'done'" class="update-toast" role="status" aria-live="polite">
      <span class="update-symbol"><MarketIcon :name="submittedJob?.state === 'failed' ? 'clock' : 'check'" /></span>
      <div class="update-toast-copy"><b>{{ submitted.title }}</b><span>{{ submittedLabel }}</span></div>
      <button class="update-text-button" @click="emit('tasks'); visible = false; emit('dismiss')">查看任务</button>
      <button class="update-close" aria-label="关闭任务提示" @click="visible = false; emit('dismiss')">×</button>
    </div>
  </Transition>
  <UiModal v-if="queue.taskAction" :title="queue.taskAction === 'refresh' ? '更新已准备好' : '待重启的游戏服'" :close-on-backdrop="!queue.taskBusy" @close="close">
    <div class="market-refresh-dialog">
      <template v-if="queue.taskAction === 'refresh'">
        <div class="update-dialog-intro"><span class="update-symbol"><MarketIcon name="reload" /></span><div><h3>{{ serverUpdate ? '刷新并重新连接面板' : '刷新以载入新界面' }}</h3><p>{{ serverUpdate ? '服务器管理已更新，刷新后会重新建立面板连接，游戏服继续运行。' : '更新已安装完成，刷新浏览器即可使用新版本。' }}</p></div></div>
        <ul class="update-package-list" aria-label="本次生效的更新"><li v-for="job in queue.taskRefresh" :key="job.id"><span>{{ queue.taskName(job) }}</span><code>v{{ job.version }}</code></li></ul>
        <p class="update-save-note">请先保存正在编辑的内容，未保存的输入可能丢失。后台更新任务会继续执行。</p>
        <p v-if="queue.taskError" class="update-dialog-error" role="alert">{{ queue.taskError }}</p>
        <footer class="update-dialog-actions"><button class="secondary" :disabled="queue.taskBusy" @click="close">稍后再说</button><button class="primary" :disabled="queue.taskBusy || !queue.taskRefresh.length" @click="queue.applyTaskAction()"><MarketIcon name="reload" />{{ queue.taskBusy ? '正在刷新…' : '保存好了，刷新页面' }}</button></footer>
      </template>
      <template v-else>
        <div class="update-dialog-intro"><span class="update-symbol"><MarketIcon name="clock" /></span><div><h3>请在合适的时间重启游戏服</h3><p>以下游戏服已收到 DLL，但需要重启才能生效。请先安排玩家下线。</p></div></div>
        <div class="update-server-list"><div v-for="server in queue.taskRestartServers" :key="server.id"><span>{{ server.name }}</span><button v-if="queue.canOpenConsole" class="secondary" @click="queue.openServerConsole(server)">前往控制台</button></div></div>
        <p class="update-save-note">刷新面板页面不会重启游戏服，此处也不会自动执行重启。</p>
        <footer class="update-dialog-actions"><button class="secondary" @click="close">知道了</button></footer>
      </template>
    </div>
  </UiModal>
</template>
<style scoped>
.update-ready { display: flex; }
.update-ready button { min-height: 36px; padding: 6px 13px; border-radius: 10px; font-size: 13px; }
.update-ready button svg { width: 16px; height: 16px; }
.update-symbol{display:grid;place-items:center;flex:none;width:36px;height:36px;border-radius:10px;background:color-mix(in srgb,var(--accent) 10%,transparent);color:var(--accent)}
.update-toast-copy{flex:1;min-width:0}.update-toast-copy b{display:block;font-size:13px;font-weight:600;overflow-wrap:anywhere}
.update-ready button,.update-dialog-actions button{display:inline-flex;align-items:center;justify-content:center;gap:7px;white-space:nowrap}
.update-text-button{padding:6px 4px!important;background:transparent!important;border-color:transparent!important;color:var(--accent)!important;font-size:12px!important;white-space:nowrap}
.update-close{display:grid;place-items:center;width:28px;height:28px;min-height:28px;padding:0!important;border:0!important;background:transparent!important;color:var(--muted)!important;font-size:20px!important;flex:none}
.update-toast{position:fixed;z-index:10000;right:24px;bottom:24px;display:flex;align-items:center;gap:12px;box-sizing:border-box;width:min(390px,calc(100vw - 32px));padding:14px;border:1px solid var(--border);border-radius:14px;background:var(--surface-solid);box-shadow:var(--shadow-lg)}
.update-toast-copy span{display:block;color:var(--muted);font-size:12px;margin-top:4px;line-height:1.5}.update-toast-copy b{max-height:3em;overflow:hidden}
:global(.ui-modal:has(> .market-refresh-dialog)){width:min(480px,100%);padding:24px;border-radius:18px}
:global(.ui-modal:has(> .market-confirm)){width:min(520px,100%)}
.update-dialog-intro{display:flex;gap:12px;align-items:flex-start}.update-dialog-intro h3{font-size:16px;line-height:1.5;margin:0 0 6px;font-weight:600}.update-dialog-intro p{font-size:13px;line-height:1.75;margin:0;color:var(--muted)}
.update-package-list{list-style:none;margin:20px 0 16px;padding:0 14px;border:1px solid var(--border);border-radius:10px;max-height:200px;overflow:auto}.update-package-list li{display:flex;justify-content:space-between;gap:16px;align-items:center;padding:11px 0;font-size:13px}.update-package-list li+li{border-top:1px solid var(--border)}.update-package-list li span{min-width:0;overflow-wrap:anywhere}.update-package-list code{flex:none;color:var(--muted);font-size:12px}
.update-save-note{font-size:12px;line-height:1.75;color:var(--muted);margin:16px 0 0;padding-left:12px;border-left:2px solid var(--border)}.update-dialog-actions{display:flex;justify-content:flex-end;gap:10px;margin-top:24px;padding-top:18px;border-top:1px solid var(--border)}.update-dialog-error{color:var(--danger);font-size:12px;overflow-wrap:anywhere}
.update-server-list{max-height:240px;overflow:auto;margin-top:16px}.update-server-list>div{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 0;border-bottom:1px solid var(--border);font-size:13px}.update-server-list span{min-width:0;overflow-wrap:anywhere}
.update-toast-enter-active,.update-toast-leave-active{transition:opacity .18s ease,transform .18s ease}.update-toast-enter-from,.update-toast-leave-to{opacity:0;transform:translateY(8px)}
@container market (max-width: 760px) {
  .update-ready button { padding: 0; width: 32px; min-height: 32px; border: 0; background: transparent; color: var(--warn, var(--accent)); }
  .update-ready button span { display: none; }
}
@media(max-width:600px){.update-toast{right:16px;bottom:16px;gap:8px}.update-toast .update-symbol{width:30px;height:30px}.update-dialog-actions{flex-wrap:wrap}.update-dialog-actions button{flex:1 1 auto}:global(.ui-modal:has(> .market-refresh-dialog)){padding:20px}.update-dialog-intro h3{font-size:15px}}
@media(prefers-reduced-motion:reduce){.update-toast-enter-active,.update-toast-leave-active{transition:none}}
</style>
