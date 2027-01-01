<script setup>
import { computed } from 'vue';
import MarketIcon from './MarketIcon.vue';
import MarketPluginArt from './MarketPluginArt.vue';
import MarketCoreArt from './MarketCoreArt.vue';
import { packageSize, presentation } from './presentation.js';

const props = defineProps({ queue: { type: Object, required: true } });
defineEmits(['detail', 'browse']);

const sections = computed(() => [
  { id: 'current', rows: props.queue.runningTasks.filter(job => job.state === 'active') },
  { id: 'next', title: '等待队列', rows: props.queue.runningTasks.filter(job => job.state !== 'active') },
  { id: 'history', title: '处理记录', rows: props.queue.completedTasks },
].filter(section => section.rows.length).map(section => ({
  ...section,
  rows: section.rows.map(job => ({
    job, art: presentation(job), percent: props.queue.taskPercent(job),
    core: ['web', 'base', 'market'].includes(job.name),
  })),
})));
function reservationTime(job) {
  return new Date(job.scheduledAt).toLocaleString('zh-CN', { timeZone: job.timezone || undefined, hour12: false });
}
function action(job) {
  if (job.action === 'host-ui') return '投放前端';
  return job.action === 'install' ? '安装' : '更新';
}
</script>
<template>
  <section class="market-task-page" aria-label="更新任务">
    <header class="queue-heading">
      <h2>更新任务</h2>
      <span v-if="queue.taskState.paused" class="paused">已暂停</span>
      <button v-if="queue.runningTasks.length || queue.taskState.paused" class="secondary"
        :disabled="queue.taskBusy" @click="queue.taskControl(queue.taskState.paused ? 'resume' : 'pause')">
        <MarketIcon :name="queue.taskState.paused ? 'play' : 'pause'"/>{{ queue.taskState.paused ? '继续任务' : '暂停队列' }}
      </button>
    </header>
    <p v-if="queue.taskState.paused && queue.taskActive" class="queue-message" role="status">当前任务会安全完成，后续任务等待继续。</p>
    <section v-if="queue.taskEffects.length" class="queue-effects market-surface market-tone" data-tone="jade" aria-label="待生效更新">
      <MarketIcon name="check" />
      <b>{{ queue.taskEffects.length }} 项更新待生效</b>
      <div class="queue-actions">
        <button v-if="queue.taskRestartServers.length" class="secondary" @click="queue.taskAction = 'restart'">
          查看待重启游戏服 · {{ queue.taskRestartServers.length }}
        </button>
        <button v-if="queue.taskRefresh.length" class="primary" :disabled="queue.taskBusy" @click="queue.taskAction = 'refresh'">
          <MarketIcon name="reload"/>刷新页面 · {{ queue.taskRefresh.length }}
        </button>
      </div>
    </section>
    <p v-if="queue.taskError" class="queue-error" role="alert">{{ queue.taskError }}</p>
    <template v-for="section in sections" :key="section.id">
      <div v-if="section.title" class="queue-section">
        <h3>{{ section.title }} · {{ section.rows.length }}</h3>
        <span v-if="section.id === 'next' && queue.taskWaiting.length > 1" class="queue-sort-hint">拖动手柄或按 ↑ ↓ 排序</span>
        <button v-if="section.id === 'history'" class="queue-clear" :disabled="queue.taskBusy" @click="queue.taskControl('clear')">
          <MarketIcon name="trash"/>清除记录
        </button>
      </div>
      <div class="queue-list">
        <article v-for="({ job, art, core, percent }, i) in section.rows" :key="job.id" class="queue-row market-tone market-surface"
          :class="{ 'is-dragging': queue.draggingId === job.id, 'is-current': job.state === 'active' }"
          :data-tone="job.name === 'web' ? 'blue' : job.name === 'market' ? 'jade' : art.tone"
          :style="{ '--phase': -i * 1.37 + 's', '--offset': -i * 1.37 + 's' }"
          :data-task-id="job.id" :data-task="job.name"
          @dragover="queue.overTask(job, $event)" @drop="queue.finishTaskDrag($event)">
          <div class="queue-art">
            <MarketCoreArt v-if="core" :kind="job.name" :class="{ 'is-active': job.state === 'active' }"/>
            <MarketPluginArt v-else :icon="art.icon" :active="job.state === 'active' || job.state === 'preparing'"/>
          </div>
          <div class="queue-info">
            <div class="queue-name">
              <b>{{ art.title }}</b>
              <span v-if="job.state === 'active'" class="queue-live">正在{{ action(job) }}</span>
              <span v-else class="queue-kind">{{ action(job) }}</span>
            </div>
            <p class="queue-meta" :title="job.name + '-' + job.version + '.tgz'">
              v{{ job.version }}<span v-if="packageSize(job.size) && job.state !== 'active'"> · {{ packageSize(job.size) }}</span>
              <span v-if="job.dependencies?.length"> · 含依赖 {{ job.dependencies.length }} 项</span>
            </p>
          </div>
          <div v-if="job.state === 'active'" class="queue-progress">
            <div class="progress-caption">
              <span>{{ job.progress?.label || '正在准备' }}</span>
              <span v-if="job.progress?.total">{{ packageSize(job.progress.done) || '0 KB' }} / {{ packageSize(job.progress.total) }}</span>
              <b v-if="percent !== null">{{ percent }}%</b>
            </div>
            <div class="progress-track" role="progressbar" :aria-label="art.title + '任务进度'" :aria-valuenow="percent ?? undefined"
              aria-valuemin="0" aria-valuemax="100" :class="{ 'is-indeterminate': percent === null }">
              <i :style="{ width: (percent ?? 30) + '%' }"/>
            </div>
          </div>
          <div v-else class="queue-result">
            <p v-if="job.state === 'preparing'" class="queue-status pending">
              <MarketIcon name="download"/>{{ job.preparationProgress?.label || '正在预下载' }}
              <span v-if="job.preparationProgress?.total">{{ packageSize(job.preparationProgress.done) || '0 KB' }} / {{ packageSize(job.preparationProgress.total) }}</span>
            </p>
            <p v-else-if="job.state === 'scheduled'" class="queue-status pending"><MarketIcon name="clock"/>已下载，等待预约时间</p>
            <p v-else-if="job.state === 'waiting'" class="queue-status"><MarketIcon name="clock"/>等待执行</p>
            <p v-else-if="job.state === 'failed'" class="queue-status queue-error"><MarketIcon name="info"/>{{ job.error || '任务失败' }}</p>
            <p v-else-if="job.state === 'cancelled'" class="queue-status"><MarketIcon name="close"/>已取消</p>
            <p v-else-if="job.refreshRequired || job.restartServerIds?.length" class="queue-status pending">
              <MarketIcon name="clock"/>{{ [job.refreshRequired && '等待刷新页面', job.restartServerIds?.length && '游戏服 DLL 待重启'].filter(Boolean).join(' · ') }}
            </p>
            <p v-else class="queue-status queue-done"><MarketIcon name="check"/>已完成</p>
            <p v-if="job.state === 'done' && job.warning" class="queue-meta">{{ job.warning }}</p>
            <p v-if="job.scheduledAt" class="queue-meta">预约安装 {{ reservationTime(job) }}{{ job.timezone ? ' · ' + job.timezone : '' }}</p>
          </div>
          <div v-if="job.state !== 'active'" class="queue-row-actions">
            <button v-if="job.state === 'waiting'" class="queue-icon queue-drag-handle" draggable="true"
              :disabled="queue.taskBusy" :aria-label="'拖动排序' + art.title" title="拖动或按方向键排序"
              @dragstart="queue.startTaskDrag(job, $event)" @dragend="queue.cancelTaskDrag()"
              @keydown.up.prevent="queue.moveTask(job, -1)" @keydown.down.prevent="queue.moveTask(job, 1)"
              @pointerdown="queue.touchTaskStart(job, $event)" @pointermove="queue.touchTaskMove($event)"
              @pointerup="queue.touchTaskEnd($event)" @pointercancel="queue.cancelTaskDrag()"><MarketIcon name="grip"/></button>
            <button v-if="['waiting', 'preparing', 'scheduled'].includes(job.state)" class="queue-icon cancel"
              :disabled="queue.taskBusy" :aria-label="'取消' + art.title" title="取消任务" @click="queue.taskControl('cancel', { id: job.id })"><MarketIcon name="close"/></button>
            <button v-if="(job.state === 'failed' || job.state === 'cancelled') && !job.scheduledAt"
              class="secondary" :disabled="queue.taskBusy" @click="queue.taskControl('retry', { id: job.id })"><MarketIcon name="refresh"/>重试</button>
            <button v-if="job.state === 'done'" class="queue-icon" :aria-label="'查看' + art.title + '详情'" title="插件详情" @click="$emit('detail', job.name)"><MarketIcon name="file"/></button>
          </div>
        </article>
      </div>
    </template>
    <div v-if="!sections.length && !queue.taskError" class="queue-empty market-surface market-tone">
      <MarketPluginArt icon="box"/>
      <h3>暂无安装或更新任务</h3>
      <button class="primary" @click="$emit('browse')">浏览插件<MarketIcon name="chevron"/></button>
    </div>
    <p v-if="queue.runningTasks.length" class="queue-footer"><MarketIcon name="info"/>离开页面不影响队列。刷新页面或重启游戏服需手动操作。</p>
  </section>
</template>

<style scoped>
.market-task-page { margin-top: 21px; }
.market-task-page :is(h2,h3,p) { margin: 0; overflow-wrap: anywhere; }
.market-task-page h2 { font-size: 18px; }
.market-task-page h3 { font-size: 15px; font-weight: 600; }
.queue-heading, .queue-actions, .queue-section, .queue-row-actions, .queue-name, .queue-effects, .queue-footer {
  display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
}
.market-task-page button { display: inline-flex; gap: 6px; align-items: center; justify-content: center; font-size: 13px; padding: 6px 12px; min-height: 34px; border-radius: 9px; }
.market-task-page button svg, .queue-status svg, .queue-footer svg { width: 16px; height: 16px; flex: none; }
.queue-heading { margin-bottom: 14px; }
.queue-heading button, .queue-actions, .queue-section button, .queue-sort-hint { margin-left: auto; }
.queue-effects { --spot: 0%; padding: 14px 18px; margin-bottom: 14px; }
.queue-effects > svg { color: var(--ok); width: 21px; height: 21px; }
.queue-effects b { font-size: 14px; font-weight: 550; }
.queue-section { margin: 20px 0 11px; }
.queue-sort-hint, .queue-footer { color: var(--subtle); font-size: 12px; }
.market-task-page .queue-footer { margin-top: 18px; flex-wrap: nowrap; line-height: 1.6; }
.queue-list { display: grid; gap: 10px; }
.queue-row {
  --spot: 0%; --spread: 200px;
  display: grid; grid-template-areas: "art info status controls"; grid-template-columns: 70px minmax(0,1fr) minmax(0,1fr) 98px;
  align-items: center; gap: 12px; padding: 8px 18px 8px 12px;
}
.queue-row.is-current {
  --spot: 96%; --spread: 58%;
  grid-template-areas: "info art" "progress art"; grid-template-columns: minmax(0,1fr) 20%; gap: 12px 6%;
  padding: 14px 20px 14px 26px;
}
.queue-art { grid-area: art; width: 100%; pointer-events: none; justify-self: center; }
.is-current .queue-art { max-width: 154px; }
.queue-info { grid-area: info; min-width: 0; }
.queue-name { gap: 4px 9px; overflow-wrap: anywhere; }
.queue-name b { font-size: 15px; font-weight: 625; }
.queue-kind { font-size: 11px; background: var(--surface-raised); color: var(--muted); padding: 1px 7px; border-radius: 6px; }
.is-current .queue-info { align-self: end; }
.is-current .queue-name b { font-size: 21px; }
.queue-live { display: flex; align-items: center; gap: 6px; font-size: 12px; color: light-dark(var(--ink),var(--ice)); }
.queue-live::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: var(--glow); }
.market-task-page .queue-meta { margin-top: 4px; color: var(--subtle); font-size: 12px; line-height: 1.55; }
.queue-result { grid-area: status; min-width: 0; }
.queue-status { color: var(--muted); display: flex; align-items: center; gap: 6px; font-size: 13px; }
.queue-status.pending { color: var(--accent); }
.queue-status.queue-done { color: var(--ok); }
.queue-status.queue-error, .queue-error { color: var(--danger); }
.market-task-page > .queue-error, .market-task-page .queue-message { margin-bottom: 12px; }
.paused, .queue-message { font-size: 13px; color: var(--warn); }
.queue-row-actions { grid-area: controls; gap: 5px; justify-content: flex-end; }
.market-task-page .queue-clear, .market-task-page .queue-icon { color: var(--muted); background: transparent; border: 1px solid transparent; }
.market-task-page .queue-clear { font-size: 12px; padding: 3px 6px; min-height: 28px; }
.market-task-page .queue-icon { padding: 0; width: 36px; height: 36px; }
.market-task-page .queue-icon svg { width: 18px; height: 18px; pointer-events: none; }
.queue-icon:hover:not(:disabled) { color: var(--accent); background: var(--market-tint); }
.queue-clear:hover:not(:disabled), .cancel:hover:not(:disabled) { color: var(--danger); background: color-mix(in srgb,var(--danger) 10%,transparent); }
.queue-drag-handle { touch-action: none; cursor: grab; }
.queue-drag-handle:active { cursor: grabbing; }
.market-task-page .queue-row.is-dragging { border-color: var(--accent); box-shadow: inset 4px 0 var(--accent); }
.queue-progress { grid-area: progress; align-self: start; }
.progress-caption { display: flex; align-items: baseline; flex-wrap: wrap; gap: 3px 12px; color: var(--muted); font-size: 13px; font-variant-numeric: tabular-nums; }
.progress-caption b { margin-left: auto; font-size: 19px; font-weight: 625; color: light-dark(var(--ink),var(--ice)); }
.progress-track { height: 8px; border-radius: 8px; margin-top: 7px; background: color-mix(in srgb,var(--glow) 16%,var(--surface-solid)); overflow: hidden; }
.progress-track i { display: block; height: 100%; border-radius: inherit; overflow: hidden; background: linear-gradient(95deg,var(--ink),var(--glow)); }
.queue-empty { --phase: 0s; --spot: 50%; --spread: 42%; display: grid; justify-items: center; gap: 18px; padding: 50px 10px; }
.queue-empty .plugin-art { width: 135px; }
@media (prefers-reduced-motion:no-preference) {
  .progress-track i { transition: width .45s ease; }
  .progress-track i::after { content: ""; display: block; height: 100%; background: linear-gradient(100deg,transparent 30%,#fff7,transparent 70%); animation: shine 2.6s linear infinite; }
  .is-indeterminate i { animation: search 1.65s ease-in-out infinite alternate; }
  .queue-live::before { animation: pulse 2.4s infinite; }
  .queue-art { transition: transform .32s ease; }
  .queue-row:hover .queue-art { transform: scale(1.065); }
  @keyframes shine { from { transform: translateX(-75%); } to { transform: translateX(75%); } }
  @keyframes search { to { transform: translateX(233%); } }
  @keyframes pulse { 45% { box-shadow: 0 0 0 4px color-mix(in srgb,var(--glow) 20%,transparent); } }
}
@container market (max-width: 735px) {
  .queue-row { grid-template-columns: 58px minmax(0,1fr) auto; grid-template-areas: "art info controls" "art status controls"; gap: 5px 9px; padding: 12px 10px; }
  .queue-row.is-current { grid-template-columns: minmax(0,1fr) 94px; grid-template-areas: "info art" "progress progress"; gap: 8px; padding: 12px 18px 20px; }
  .queue-heading h2 { font-size: 16px; }
  .is-current .queue-info { align-self: center; }
  .queue-actions { width: 100%; justify-content: flex-end; }
  .queue-status { font-size: 12px; flex-wrap: wrap; gap: 4px; }
  .queue-status svg { width: 14px; height: 14px; }
}
@container market (max-width: 420px) {
  .queue-actions button { flex: 1 0 auto; min-height: 40px; }
  .queue-row { grid-template-columns: 49px minmax(0,1fr) auto; gap: 5px; padding-inline: 6px; --spread: 120px; }
  .queue-row-actions { gap: 0; }
  .queue-name b { font-size: 14px; }
  .queue-sort-hint { font-size: 11px; }
  .progress-caption { font-size: 12px; gap: 4px; }
  .progress-caption b { font-size: 16px; }
  .is-current .queue-name b { font-size: 18px; }
  .queue-heading { gap: 6px; }
}
</style>
