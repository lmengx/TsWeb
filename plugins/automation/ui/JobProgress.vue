<script setup>
import { computed } from "vue";
import { UiModal } from "@tsweb/client";
import NavIcon from "../../../client/ui/NavIcon.vue";
import Glyph from "./AutomationIcon.vue";
import { uploadStatus } from "./backup-policy.js";

const props = defineProps({
  job: { type: Object, required: true },
  names: { type: Object, default: () => ({}) },
  upload: Object,
  server: String,
  syncError: String,
});
const emit = defineEmits(["close", "history"]);

const kinds = { reset: "开档", backup: "整服备份", rollback: "恢复备份" };
const states = {
  scheduled: "等待执行", running: "执行中", opening: "正在开放",
  held: "等待处理", recovering: "恢复中", reopening: "正在开放旧服",
  completed: "已完成", restored: "旧服已恢复", failed: "执行失败",
  expired: "已过期", cancelled: "已取消",
};
const serverName = id => props.names[id] || id;
const stepText = value => value?.split(" · ").map(part => props.names[part] || part).join(" · ");
const clock = at => new Date(at).toLocaleTimeString("zh-CN", { hour12: false });
const dateTime = at => new Date(at).toLocaleString("zh-CN", {
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
});

const title = computed(() => (kinds[props.job.kind] || "任务") + "进度");
const scheduled = computed(() => props.job.status === "scheduled" && props.job.due > Date.now());
const label = computed(() => {
  if (scheduled.value) return "已预约";
  if (props.job.status === "completed" && props.upload) return (kinds[props.job.kind] || "任务") + "完成";
  return states[props.job.status] || (props.syncError ? "无法获取进度" : "正在同步");
});
const busy = computed(() => ["running", "opening", "recovering", "reopening"].includes(props.job.status));
const current = computed(() => {
  const { step, due, status } = props.job;
  if (scheduled.value) return dateTime(due) + " 开始";
  if (["completed", "cancelled", "failed", "held"].includes(status)) return "";
  return step && step !== label.value ? stepText(step) : "";
});
// The server logs steps as they start. A row is not a receipt for success.
const timeline = computed(() => [...(props.job.history || [])].reverse());
const uploadPercent = computed(() => {
  const n = props.upload?.percent;
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
});
</script>

<template>
  <UiModal :title="title" @close="emit('close')">
    <div class="job-progress">
      <div class="progress-status" :data-status="job.status || 'syncing'" role="status" aria-atomic="true">
        <span v-if="busy && !syncError" class="spinner" aria-hidden="true" />
        <Glyph v-else-if="job.status === 'completed'" name="check" />
        <Glyph v-else-if="job.status === 'restored'" name="restore" />
        <NavIcon v-else :name="job.status === 'scheduled' ? 'clock' : 'activity'" />
        <div>
          <strong>{{ label }}</strong>
          <span v-if="current" class="current-step">{{ current }}</span>
        </div>
        <time v-if="job.updated && !scheduled" :title="dateTime(job.updated)">{{ clock(job.updated) }}</time>
      </div>
      <p v-if="syncError" class="sync-error" role="alert">{{ syncError }}</p>
      <p v-if="job.error" class="job-error" role="alert">{{ job.error }}</p>

      <ul v-if="job.targets?.length" class="progress-targets" aria-label="目标服务器">
        <li v-for="t in job.targets" :key="t.id">
          <NavIcon name="server" />
          <div>
            <strong>{{ serverName(t.id) }}</strong>
            <span v-if="t.old || t.world">{{ t.old || t.world }}<template v-if="t.old && t.world && t.world !== t.old"> → {{ t.world }}</template></span>
          </div>
          <small v-if="t.removed">备份已移除</small>
          <small v-else-if="Number.isFinite(t.backup?.bytes)">备份 {{ (t.backup.bytes / 1048576).toFixed(1) }} MiB</small>
        </li>
      </ul>

      <div v-if="upload" class="progress-cloud" :data-status="upload.status" role="status">
        <Glyph name="cloud" />
        <span>Cloudflare R2<template v-if="job.targets?.length > 1"> · {{ serverName(server) }}</template></span>
        <strong>{{ upload.status === "uploading" && uploadPercent === null ? "上传中" : uploadStatus(upload) }}</strong>
        <progress v-if="upload.status === 'uploading'" :value="uploadPercent" max="100" aria-label="上传进度" />
      </div>

      <ol v-if="timeline.length" class="progress-timeline" aria-label="任务时间线，最新步骤在前" tabindex="0">
        <li v-for="(row, index) in timeline" :key="row.at + '-' + (timeline.length - index)">
          <time :title="dateTime(row.at)">{{ clock(row.at) }}</time>
          <span>{{ stepText(row.step) }}</span>
        </li>
      </ol>

      <div class="progress-actions">
        <button class="progress-history" @click="emit('history')">执行记录<NavIcon name="arrow-right"/></button>
        <button class="progress-close" @click="emit('close')">{{ busy || job.status === "scheduled" ? "收起进度" : "关闭窗口" }}</button>
      </div>
    </div>
  </UiModal>
</template>

<style scoped>
:global(.ui-modal[role="dialog"]:has(> .job-progress)) { width:min(510px,100%); border-radius:18px; outline:none; }
.job-progress {
  font-size:14px;
  line-height:1.5;
  font-variant-numeric:tabular-nums;
  overflow-wrap:anywhere;
  container-type:inline-size;
}
.progress-status,.progress-targets li,.progress-actions,.progress-actions button {
  display:flex;
  align-items:center;
  gap:11px;
}
.nav-icon,.spinner,time { flex:none; }
.progress-status {
  --tone:var(--ok);
  color:var(--tone);
  background:color-mix(in srgb,var(--tone) 9%,transparent);
  padding:13px 15px;
  border-radius:12px;
}
.progress-status:is([data-status="expired"],[data-status="failed"]) { --tone:var(--danger); }
.progress-status:is([data-status="held"],[data-status="recovering"],[data-status="reopening"]) { --tone:var(--warn); }
.progress-status:is([data-status="scheduled"],[data-status="cancelled"],[data-status="syncing"]) { --tone:var(--muted); }
.progress-status strong { font-size:16px; }
.current-step,.progress-targets span { display:block; font-size:13px; margin-top:2px; }
.current-step { color:var(--text); }
.spinner { width:16px; height:16px; border:2px solid; border-right-color:transparent; border-radius:50%; }
@media(prefers-reduced-motion:no-preference) {
  .spinner { animation:job-spin .9s linear infinite; }
}
@keyframes job-spin { to { transform:rotate(360deg); } }
.job-error,.sync-error { margin:10px 0 0; font-size:13px; color:var(--danger); }
.sync-error { color:var(--warn); }
.progress-targets,.progress-timeline { list-style:none; margin:0; padding:0; overflow:auto; }
.progress-targets { max-height:24dvh; }
.progress-targets li { padding:13px 2px; }
.progress-targets li+li { border-top:1px solid var(--border); }
.progress-targets .nav-icon,.progress-targets span,time,small { color:var(--muted); }
time,small { font-size:12px; white-space:nowrap; }
.progress-status time,.progress-targets small { margin-left:auto; }
.progress-cloud {
  display:grid;
  align-items:center;
  grid-template-columns:auto minmax(0,1fr) auto;
  gap:8px 11px;
  padding:13px 2px;
  font-size:13px;
  border-top:1px solid var(--border);
}
.progress-cloud .nav-icon,.progress-cloud strong { color:var(--ok); }
.progress-cloud[data-status="failed"] strong { color:var(--danger); }
.progress-cloud progress { width:100%; height:7px; grid-column:2/-1; accent-color:var(--ok); }
.progress-timeline {
  max-height:min(28dvh,215px);
  padding:10px 15px;
  border-radius:11px;
  background:var(--input);
}
.progress-timeline li {
  position:relative;
  display:grid;
  grid-template-columns:10px auto minmax(0,1fr);
  align-items:baseline;
  gap:10px;
  padding:6px 0;
  color:var(--muted);
  font-size:13px;
}
.progress-timeline li::before { content:""; width:7px; height:7px; background:var(--subtle); border-radius:50%; }
.progress-timeline li:not(:last-child)::after { content:""; position:absolute; left:3px; top:19px; bottom:-10px; border-left:1px solid var(--border); }
.progress-timeline li:first-child { color:var(--text); }
.progress-timeline li:first-child::before { background:var(--ok); }
.progress-actions { justify-content:space-between; margin-top:18px; }
.progress-actions button { font-size:13px; padding:9px 16px; border-radius:9px; }
.progress-actions .progress-history { background:transparent; border-color:transparent; color:var(--ok); padding-inline:0; gap:6px; }
.progress-actions .progress-history:hover { text-decoration:underline; }
.progress-actions .progress-close { background:#087457; color:white; border-color:transparent; }
.progress-actions .progress-close:hover:enabled { background:#08664e; border-color:transparent; }
@container(max-width:340px) {
  .progress-targets li { display:grid; grid-template-columns:auto 1fr; gap:3px 10px; }
  .progress-targets small { grid-column:2; margin-left:0; }
  .progress-status,.progress-timeline { padding:10px; }
  .progress-status time { display:none; }
  .progress-timeline li { gap:7px; }
}
</style>
