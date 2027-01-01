<script setup>
import UiSelect from "../../../client/ui/UiSelect.vue";
import { computed, onUnmounted, ref } from "vue";
import { UiModal, useHost } from "@tsweb/client";
import { MAX_BAN_SECONDS } from "../ban-duration.js";

const props = defineProps({ group: { type: Object, required: true } });
const emit = defineEmits(["close", "saved"]);
const host = useHost();
const server = host.state.serverId;
const group = props.group;
const ticket = ref(null);
const scopeOptions = computed(() => [
  { value: null, label: (group.narrowed ? "匹配的 " : "整组 ") + group.matches.length + " 条标识" },
  ...group.matches.map(({ ticket, target }) => ({
    value: ticket,
    label: target.value,
    detail: "#" + ticket,
    keywords: target.type,
  })),
]);
function matchesScope(option, term) {
  if (/^#\d+$/.test(term)) return option.detail === term;
  return [option.label, option.detail, option.keywords].some(text => text?.toLowerCase().includes(term));
}
const canExtend = !group.expired && !group.permanent;
const mode = ref("until");
const choices = [
  { id: "until", label: "延长至", path: "M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM7 3v4m10-4v4M3 10h18M8 15h3" },
  { id: "extend", label: "延长", path: "M12 21a9 9 0 1 1 9-9M12 7v5l2 1m4 2v6m-3-3h6" },
  { id: "permanent", label: "永久", path: "M12 12C9 8 8 7 6 7a5 5 0 0 0 0 10c2 0 3-1 6-5s4-5 6-5a5 5 0 0 1 0 10c-2 0-3-1-6-5Z" },
];
const saving = ref(false);
const error = ref("");
const now = ref(Date.now());
const clock = setInterval(() => { now.value = Date.now(); }, 1000);
onUnmounted(() => clearInterval(clock));

const scope = computed(() => group.matches.filter(m => ticket.value === null || ticket.value === m.ticket));
const steps = [{ label: "天", factor: 86400 }, { label: "小时", factor: 3600 }, { label: "分钟", factor: 60 }];
const parts = ref(["", "", ""]);
const presets = [1, 24, 72, 168, 720];
const seconds = computed(() => parts.value.every(s => /^\d*$/.test(s))
  ? parts.value.reduce((sum, s, i) => sum + Number(s) * steps[i].factor, 0) : NaN);
const pad = n => String(n).padStart(2, "0");
function localTime(ms) {
  const d = new Date(ms);
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) +
    "T" + pad(d.getHours()) + ":" + pad(d.getMinutes());
}
const date = ms => localTime(ms).replace("T", " ");
const original = canExtend ? localTime(group.endMs) : "";
const day = ref(original.slice(0, 10));
const time = ref(original.slice(11));
const presetHours = ref(0);
const isPermanent = computed(() => mode.value === "permanent");
const deadline = computed(() => presetHours.value ? localTime(now.value + presetHours.value * 3600000)
  : day.value && time.value ? day.value + "T" + time.value : "");
const until = computed(() => mode.value === "extend" ? group.endMs + seconds.value * 1000
  : new Date(deadline.value).getTime());
const warning = computed(() => {
  if (mode.value === "extend") {
    if (!Number.isSafeInteger(seconds.value) || seconds.value > MAX_BAN_SECONDS) return "请输入 36500 天以内的整数时长";
    if (group.endMs <= now.value) return "封禁已到期，请刷新记录";
  } else if (!isPermanent.value && deadline.value) {
    if (!Number.isFinite(until.value) || until.value <= now.value) return "请选择未来的时间";
    if (until.value > now.value + MAX_BAN_SECONDS * 1000) return "期限不能超过 36500 天";
  }
  return "";
});
const ready = computed(() => !saving.value && !warning.value && scope.value.length > 0 &&
  (mode.value === "extend" ? seconds.value > 0 :
    isPermanent.value || (until.value > now.value && deadline.value !== original)));

function editDate(part, value) {
  if (presetHours.value) {
    day.value = deadline.value.slice(0, 10);
    time.value = deadline.value.slice(11);
    presetHours.value = 0;
  }
  if (part === "day") day.value = value;
  else time.value = value;
}

function choose(hours) {
  if (mode.value === "extend") parts.value = [hours >= 24 ? String(hours / 24) : "", hours < 24 ? String(hours) : "", ""];
  else presetHours.value = hours;
}
async function save() {
  if (!ready.value || host.state.serverId !== server) return;
  const tickets = scope.value.map(m => m.ticket);
  const json = {
    tickets, startMs: group.startMs, endMs: group.permanent ? null : group.endMs,
    mode: group.expired ? "reban" : isPermanent.value ? "until" : mode.value, permanent: isPermanent.value,
    ...(group.expired ? { previousEnds: scope.value.map(m => m.endMs) } : {}),
    ...(mode.value === "extend" ? { durationSeconds: seconds.value }
      : isPermanent.value ? {} : { untilMs: until.value }),
  };
  saving.value = true;
  error.value = "";
  try {
    const result = await host.api("/api/base/bans/duration", { method: "POST", json });
    if (host.state.serverId !== server) return;
    if (result?.mode !== json.mode || result.permanent !== json.permanent ||
        result.auditTickets?.length !== tickets.length ||
        result.auditTickets.some((row, i) => (group.expired ? row.previousTicket : row.ticket) !== tickets[i]))
      throw new Error("未收到完整回执，请刷新列表核对");
    emit("saved", result.auditTickets.map(row => row.ticket), !!group.expired);
  } catch (err) {
    error.value = err.message;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <UiModal :title="group.expired ? '重新封禁' : '调整封禁时长'" @close="!saving && emit('close')">
    <form class="duration-form" @submit.prevent="save">
      <div class="identity">
        <div class="avatar" aria-hidden="true">
          <svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21v-1a7 6 0 0 1 7-6h2a7 6 0 0 1 7 6v1"/></svg>
        </div>
        <div class="target">
          <strong>{{ group.matches.length === 1 ? group.matches[0].target.value : group.target.value }}</strong>
          <small>{{ group.releasedBy ? '已解封' : group.expired ? '已过期' : group.permanent ? '永久封禁' : date(group.endMs) + ' 到期' }}</small>
        </div>
        <UiSelect
          v-if="group.matches.length > 1"
          v-model="ticket"
          class="scope"
          label="调整范围"
          search-label="搜索标识或票号"
          :filter-option="matchesScope"
          :options="scopeOptions"
          :disabled="saving"
          hide-detail
        />
        <small v-else class="ticket">#{{ group.matches[0].ticket }}</small>
      </div>
      <p v-if="ticket !== null" class="single-target">#{{ ticket }} · {{ scope[0].target.type }} · {{ scope[0].target.value }}</p>

      <div v-if="canExtend" class="mode-switch" role="group" aria-label="调整方式">
        <button v-for="choice in choices" :key="choice.id" type="button" :aria-pressed="mode === choice.id"
          :disabled="saving" @click="mode = choice.id; error = ''">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="choice.path"/></svg>{{ choice.label }}
        </button>
      </div>
      <div v-else class="single-mode">
        <span>延长至</span>
        <button v-if="group.expired" type="button" :disabled="saving" :aria-pressed="isPermanent"
          @click="mode = isPermanent ? 'until' : 'permanent'">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="choices[2].path"/></svg>永久
        </button>
      </div>

      <div v-if="isPermanent" class="permanent-state">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="choices[2].path"/></svg>
        <strong>永久封禁</strong>
        <span>{{ scope.length }} 条标识</span>
      </div>
      <div v-else class="editor">
        <div v-if="mode === 'extend'" class="span-fields">
          <label v-for="(step, i) in steps" :key="step.label">
            <input v-model="parts[i]" inputmode="numeric" maxlength="9" placeholder="0" :aria-label="step.label" :disabled="saving" />
            {{ step.label }}
          </label>
        </div>
        <div v-else class="date-field">
          <label>
            <span>日期</span>
            <input type="date" aria-label="到期日期" :min="localTime(now).slice(0, 10)"
              :value="presetHours ? deadline.slice(0, 10) : day" :disabled="saving"
              @input="editDate('day', $event.target.value)" />
          </label>
          <label>
            <span>时间</span>
            <input type="time" aria-label="到期时间" :value="presetHours ? deadline.slice(11) : time" :disabled="saving"
              @input="editDate('time', $event.target.value)" />
          </label>
        </div>
        <div class="duration-presets">
          <button v-for="hours in presets" :key="hours" type="button" :disabled="saving"
            :aria-pressed="mode === 'extend' ? seconds === hours * 3600 : presetHours === hours"
            @click="choose(hours)">{{ hours < 24 ? hours + ' 小时' : hours / 24 + ' 天' }}</button>
        </div>
        <div v-if="mode === 'extend' && !warning" class="result">
          <span>新到期时间</span><strong>{{ seconds ? date(until) : '—' }}</strong>
        </div>
      </div>
      <p v-if="error || warning" role="alert" class="ui-error">{{ error || warning }}</p>
      <div class="duration-actions">
        <button type="button" :disabled="saving" @click="emit('close')">取消</button>
        <button type="submit" :class="{ 'is-permanent': isPermanent }" :disabled="!ready">
          {{ saving ? '保存中…' : isPermanent ? '确认永久封禁' : group.expired ? '确认封禁' : mode === 'extend' ? '确认延长' : '保存修改' }}
        </button>
      </div>
    </form>
  </UiModal>
</template>

<style scoped>
:global(#tsweb-overlays .ui-modal:has(.duration-form)) {
  --inset: clamp(16px, 5vw, 26px);
  width: min(476px, 100%);
  padding: 0;
  border-radius: 20px;
  box-shadow: 0 24px 80px #06071940;
}
:global(#tsweb-overlays .ui-modal:has(.duration-form) > header) {
  padding: 20px var(--inset) 14px;
  margin: 0;
  border: 0;
}
:global(#tsweb-overlays .ui-modal:has(.duration-form) > header .icon-button) {
  width: 30px; height: 30px; border: 0; border-radius: 50%;
}
.duration-form {
  --tint: color-mix(in srgb, var(--accent) 8%, var(--surface-solid));
  font-size: 14px;
  font-variant-numeric: tabular-nums;
  padding-inline: var(--inset);
}
.duration-form svg { flex: none; width: 17px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.duration-form label { margin: 0; }
.identity, .mode-switch, .single-mode, .result, .duration-actions,
.permanent-state, .span-fields label, .duration-form button { display: flex; align-items: center; }
.identity { gap: 12px; padding-block: 3px 14px; }
.avatar { flex: none; width: 42px; height: 42px; border-radius: 50%; display: grid; place-items: center; background: var(--tint); color: var(--accent); }
.avatar svg { width: 22px; }
.target { min-width: 0; flex: 1; }
.target strong { font-size: 15px; font-weight: 600; overflow-wrap: anywhere; }
.identity small { display: block; font-size: 12px; color: var(--muted); margin-top: 3px; }
.ticket { font-family: var(--mono); }
.identity :deep(button.scope) {
  flex: none; max-width: 48%; min-height: 34px; padding: 6px 9px 6px 11px;
  color: var(--accent); border: 1px solid color-mix(in srgb, var(--accent) 20%, transparent);
  background: var(--tint); font-weight: 500;
}
.identity :deep(button.scope:is(:hover, [aria-expanded="true"])) { border-color: var(--accent); }
.single-target { font-size: 13px; color: var(--muted); overflow-wrap: anywhere; margin: -4px 0 10px; }
.duration-form button { gap: 7px; justify-content: center; border: 0; font-size: 14px; white-space: nowrap; }
.mode-switch, .single-mode { border-bottom: 1px solid var(--border); }
.mode-switch button {
  position: relative; flex: 1; height: 46px; padding: 0; color: var(--muted);
  border-radius: 0; background: none; font-weight: 500;
}
.mode-switch button[aria-pressed=true] { color: var(--accent); font-weight: 600; }
.mode-switch button[aria-pressed=true]::after {
  content: ""; position: absolute; bottom: -1px; height: 3px; inset-inline: 12%;
  background: var(--accent); border-radius: 3px 3px 0 0;
}
.mode-switch button:hover:not(:disabled) { color: var(--accent); background: transparent; }
.single-mode, .result { justify-content: space-between; font-size: 13px; color: var(--muted); }
.single-mode { padding-block: 5px 10px; }
.single-mode button { font-size: 13px; padding: 6px 10px; }
.single-mode button[aria-pressed=true] { background: var(--tint); color: var(--accent); }
.editor { padding-block: 20px 22px; }
.date-field, .span-fields, .duration-presets { display: grid; gap: 10px; }
.date-field { grid-template-columns: 1.32fr 1fr; }
.span-fields { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.date-field label, .span-fields label {
  border: 1px solid var(--border); border-radius: 11px; padding: 10px 13px;
  font-size: 12px; color: var(--muted); background: var(--input); min-width: 0;
}
.date-field label { display: grid; gap: 3px; grid-template-columns: minmax(0,1fr); }
.span-fields label { gap: 4px; white-space: nowrap; padding-block: 15px; }
.editor label:focus-within { border-color: var(--accent); box-shadow: 0 0 0 3px var(--tint); }
.editor label input, .editor label input:focus {
  display: block; margin: 0; padding: 0; width: 100%; min-width: 0; min-height: 0; height: 25px;
  background: transparent; box-shadow: none; border: none; outline: 0;
  font-size: 16px; font-weight: 500; color: var(--text); border-radius: 0;
}
.editor input::-webkit-datetime-edit { padding: 0; }
.editor input::-webkit-calendar-picker-indicator { padding: 0; margin: 0; opacity: .65; cursor: pointer; }
.duration-presets { grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 7px; margin-top: 12px; }
.duration-presets button {
  font-size: 13px; font-weight: 500; min-height: 34px; padding: 5px 0;
  color: var(--muted); background: color-mix(in srgb, var(--muted) 9%, transparent);
}
.duration-presets button:is([aria-pressed=true], :hover:not(:disabled)) {
  background: var(--tint); color: var(--accent);
}
.duration-presets button[aria-pressed=true] { box-shadow: inset 0 0 0 1px var(--accent); }
.result { margin-top: 16px; }
.result strong { color: var(--accent); }
.permanent-state {
  gap: 10px; color: var(--danger); background: color-mix(in srgb, var(--danger) 7%, transparent);
  margin-block: 24px; padding: 18px 16px; border-radius: 12px;
}
.permanent-state svg { width: 23px; }
.permanent-state span { margin-left: auto; font-size: 13px; }
.duration-form .ui-error { margin: 0 0 15px; overflow-wrap: anywhere; }
.duration-actions {
  justify-content: flex-end; gap: 10px; margin-inline: calc(-1 * var(--inset));
  padding: 15px var(--inset); border-top: 1px solid var(--border-light);
  background: color-mix(in srgb, var(--muted) 4%, transparent);
}
.duration-actions button { padding-inline: 19px; min-height: 39px; border-radius: 10px; }
.duration-actions button[type=button] { color: var(--muted); background: transparent; }
.duration-actions button[type=submit] { background: #5b52d6; color: white; border: none; font-weight: 600; }
.duration-actions button.is-permanent { background: #bf3451; }
.duration-actions button:hover:not(:disabled) { filter: brightness(1.1); }
@media (max-width: 440px) {
  .identity { gap: 9px; }
  .duration-form .avatar { width: 34px; height: 34px; }
  .identity :deep(button.scope) { font-size: 12px; padding: 7px; gap: 2px; }
  .date-field label, .span-fields label { padding-inline: 8px; }
  .editor label input, .editor label input:focus { font-size: 14px; }
  .duration-presets { gap: 5px; }
  .duration-presets button { font-size: 12px; }
}
@media (max-width: 374px) {
  .identity .avatar { display: none; }
  .mode-switch button { font-size: 13px; gap: 4px; }
  .date-field { grid-template-columns: minmax(0, 1fr); }
  .date-field label { grid-template-columns: auto 1fr; align-items: center; gap: 12px; padding: 9px 12px; }
  .span-fields { gap: 5px; }
}
</style>
