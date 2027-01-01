<script setup>
import DimensionIcon from './DimensionIcon.vue'
import { computed, ref, onMounted, onUnmounted } from 'vue'
const props = defineProps({ runtime: Object, standalone: Boolean, config: Object, busy: Boolean, dirty: Boolean, connections: Number, startBlocked: String, compact: Boolean, available: Number })
defineEmits(['control', 'edit'])
const now = ref(Date.now()); let timer
onMounted(() => { timer = setInterval(() => { now.value = Date.now() }, 1000) }); onUnmounted(() => clearInterval(timer))
const running = computed(() => props.runtime?.phase === 'running')
const hasProcess = computed(() => !!props.runtime?.pid && !props.runtime.paused && props.runtime.phase !== 'stopped')
const servicePid = computed(() => props.runtime?.servicePid || props.runtime?.pid)
const memoryBytes = computed(() => props.runtime?.rssBytes ?? props.runtime?.rss)
const heartbeat = computed(() => props.runtime?.heartbeatAt ?? props.runtime?.lastHeartbeat)
const transitioning = computed(() => ['starting', 'stopping'].includes(props.runtime?.phase))
const phase = computed(() => props.standalone && props.runtime?.phase === 'stopped' && servicePid.value ? '入口已暂停' : ({ running: '运行中', stopped: '已停止', starting: '启动中', stopping: '停止中', waiting: '等待子服', retrying: '自动恢复中', error: '运行异常' })[props.runtime?.phase] || '正在读取')
const uptime = computed(() => {
  if (!servicePid.value) return '—'
  const elapsed = props.runtime.startedAt ? now.value - new Date(props.runtime.startedAt).getTime() : props.runtime.uptimeMs
  if (!Number.isFinite(elapsed)) return '—'
  const seconds = Math.max(0, Math.floor(elapsed / 1000))
  return `${Math.floor(seconds / 3600)}时 ${Math.floor(seconds % 3600 / 60)}分 ${seconds % 60}秒`
})
const memory = value => Number.isFinite(value) ? (value / 1048576).toFixed(1) : '—'
const address = computed(() => {
  const source = hasProcess.value && props.runtime.listenHost ? props.runtime : props.config
  if (!source) return '—'
  const host = source.listenHost
  return (host?.includes(':') ? '[' + host + ']' : host) + ':' + source.listenPort
})
</script>
<template>
  <section class="process-card" :class="{ compact }" aria-label="维度进程">
    <div class="process-summary">
      <div class="process-heading">
        <h2>维度代理</h2>
        <span class="phase" :class="{ live: running, failed: runtime?.phase === 'error' }">
          <i />
          {{ phase }}
        </span>
      </div>
      <div class="process-address">
        <strong data-testid="process-address" title="玩家连接入口">{{ address }}</strong>
        <small v-if="config?.listenHost === '0.0.0.0' || config?.listenHost === '::'">
          监听全部网卡，玩家请填写服务器实际 IP
        </small>
      </div>
      <div class="process-actions">
        <button
          v-if="!hasProcess"
          type="button"
          data-action="process-start"
          class="start"
          :disabled="busy || dirty || transitioning || !runtime || !!startBlocked"
          :title="startBlocked"
          @click="$emit('control', 'start')"
        >
          <DimensionIcon name="start" />
          {{ standalone && servicePid ? '恢复入口' : '启动' }}
        </button>
        <button
          v-else
          type="button"
          data-action="process-stop"
          class="stop"
          :disabled="busy || dirty || transitioning"
          @click="$emit('control', 'stop')"
        >
          <DimensionIcon name="stop" />
          {{ standalone ? '暂停入口' : '停止' }}
        </button>
        <button
          type="button"
          data-action="edit-entry"
          :disabled="busy"
          aria-label="编辑维度入口"
          @click="$emit('edit')"
        >
          <DimensionIcon name="edit" />
          编辑
        </button>
      </div>
    </div>
    <dl class="live-stats">
      <div>
        <dt>子服可接入</dt>
        <dd>
          {{ available }}
          <small>/ {{ config.targets.length }}</small>
        </dd>
      </div>
      <div>
        <dt>入口在线</dt>
        <dd>
          {{ connections || 0 }}
          <small>人</small>
        </dd>
      </div>
      <div>
        <dt>进程内存</dt>
        <dd>
          {{ memory(memoryBytes) }}
          <small v-if="Number.isFinite(memoryBytes)">MB</small>
        </dd>
      </div>
    </dl>
    <dl v-if="!compact" class="process-details">
      <div>
        <dt>进程 PID</dt>
        <dd>{{ servicePid || '—' }}</dd>
      </div>
      <div>
        <dt>运行时长</dt>
        <dd>{{ uptime }}</dd>
      </div>
      <div>
        <dt>配置版本</dt>
        <dd>r{{ runtime?.appliedRevision ?? '—' }}</dd>
      </div>
      <div>
        <dt>最近心跳</dt>
        <dd>{{ heartbeat ? new Date(heartbeat).toLocaleTimeString() : '—' }}</dd>
      </div>
      <div>
        <dt>日志来源</dt>
        <dd>{{ runtime?.console?.visible ? '本机窗口 · 网页日志同步' : standalone ? '独立服务 · 网页日志' : 'IPC 托管 · 网页日志' }}</dd>
      </div>
    </dl>
    <p v-if="standalone && running && !runtime?.error && runtime?.entryReady === false" class="process-warning" role="status">入口尚未就绪，请核对默认世界、备用大厅和桥接连接。</p>
    <p v-if="runtime?.console?.error" class="process-warning" role="status">{{ runtime.console.error }}</p>
    <p v-if="!hasProcess && startBlocked" class="process-warning" role="status">{{ startBlocked }}</p>
    <p v-if="dirty" class="process-warning">请先保存或撤销配置修改，再操作进程。</p>
  </section>
</template>
<style scoped>
.process-card {
  position: relative;
  isolation: isolate;
  overflow: hidden;
  display: grid;
  grid-template-columns: minmax(230px, 28%) minmax(340px, 36%) 1fr;
  align-items: center;
  gap: 16px;
  padding: 22px 28px;
  color: white;
  background: linear-gradient(108deg, #191d48 0%, #282862 46%, #4b409f 100%);
  border-radius: 16px;
  box-shadow: 0 6px 18px #17154214;
  font-variant-numeric: tabular-nums;
}
.process-card::before {
  content: '';
  position: absolute;
  inset: 0;
  z-index: -1;
  background: url('./portal.svg') right top / auto min(100%, 190px) no-repeat;
  mask-image: linear-gradient(90deg, transparent 57%, black 74%);
}
.process-heading, .process-actions, .process-actions button, .phase { display: flex; align-items: center; gap: 10px; }
.process-heading h2 { color: inherit; font-size: 17px; font-weight: 650; margin: 0; }
.phase { color: #e1e3ff; background: #ffffff17; border-radius: 6px; padding: 4px 8px; font-size: 11px; gap: 6px; }
.phase.live { color: #82fadc; background: #48e7ad20; }
.phase.failed { color: #ffb7b7; }
.phase i { width: 6px; height: 6px; background: currentColor; border-radius: 50%; }
.process-address { margin: 9px 0 15px; }
.process-address strong { font: 500 16px var(--mono, monospace); color: #e1e2ff; overflow-wrap: anywhere; }
.process-address small { display: block; margin-top: 5px; color: #d0d2f0; font-size: 11px; }
.process-actions button { padding: 7px 14px; font: inherit; font-size: 12px; cursor: pointer; border-radius: 8px; gap: 6px; background: #ffffff12; border: 1px solid #ffffff42; color: white; }
.process-actions .dim-icon { width: 14px; height: 14px; }
.process-actions .start { color: #172058; background: #fff; }
.process-actions .stop { color: #ffc2ce; background: #f05a8021; border-color: #ffadc53d; }
.process-actions button:hover:enabled { box-shadow: 0 0 0 2px #ffffff73; }
.process-actions button:disabled { opacity: .55; cursor: not-allowed; }
dl { margin: 0; display: flex; }
.live-stats { justify-content: space-between; gap: 12px; }
dt { font-size: 12px; color: #ced0f2; }
dd { margin: 7px 0 0; font-size: 27px; font-weight: 600; }
dd small { color: #ced0f2; font-size: 13px; font-weight: 450; }
.process-details, .process-warning { grid-column: 1 / -1; border-radius: 10px; background: #161940df; padding: 14px 18px; }
.process-details { flex-wrap: wrap; justify-content: space-between; gap: 14px; }
.process-details dd { font-size: 13px; }
.process-warning { font-size: 12px; margin: 0; line-height: 1.7; color: #ffe1a9; overflow-wrap: anywhere; }
@container dimensions (max-width: 960px) {
  .process-card { grid-template-columns: minmax(200px, 30%) minmax(275px, 43%) 1fr; padding: 18px 20px; }
  .process-card::before { background-position: right -52px center; mask-image: linear-gradient(90deg, transparent 72%, black 84%); }
  dd { font-size: 23px; }
}
@container dimensions (max-width: 735px) {
  .process-card { grid-template-columns: minmax(0,1fr); padding: 18px; }
  .process-card::before { background-size: auto 150px; background-position: right -60px top; mask-image: linear-gradient(90deg, transparent 38%, black 74%); }
  .process-summary { max-width: 65%; }
  .live-stats { padding-top: 14px; border-top: 1px solid #ffffff29; justify-content: space-around; }
  .process-address strong { font-size: 14px; }
  .process-heading { flex-wrap: wrap; gap: 6px; }
  .process-actions button { padding: 7px 10px; }
}
@container dimensions (max-width: 400px) {
  .process-card::before { background-position: right -76px top; mask-image: linear-gradient(90deg, transparent 46%, black 75%); }
  .process-card { padding: 16px 12px; }
  .process-summary { max-width: 61%; }
  dd { font-size: 20px; }
  dt, dd small { font-size: 11px; }
}
</style>
