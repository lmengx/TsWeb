<script setup>
import { ref, computed, watch } from 'vue';
import { UiModal } from '@tsweb/client';
const props = defineProps({ plugin: { type: Object, required: true }, busy: Boolean, error: String });
const emit = defineEmits(['close', 'confirm']);
const localDate = date => new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
const earliestTime = () => localDate(new Date(Math.ceil((Date.now() + 60000) / 60000) * 60000));
const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1); tomorrow.setHours(7, 0, 0, 0);
const time = ref(localDate(tomorrow));
const deps = computed(() => props.plugin.missingDeps || []);
const accepted = ref(!deps.value.length);
watch(() => deps.value.length, count => { accepted.value = !count; });
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const valid = computed(() => Number.isFinite(new Date(time.value).getTime()) && new Date(time.value).getTime() >= Date.now() + 60000 && accepted.value);
function confirm() { if (valid.value) emit('confirm', { scheduledAt: new Date(time.value).getTime(), timezone: zone, installDeps: deps.value.length > 0 }); }
</script>
<template>
  <UiModal title="预约更新" @close="!busy && emit('close')">
    <form class="market-schedule-dialog" @submit.prevent="confirm">
      <div class="schedule-target"><b>{{ plugin.title || plugin.name }}</b><span v-if="plugin.title && plugin.title !== plugin.name">{{ plugin.name }}</span><span>{{ plugin.installedVersion ? 'v' + plugin.installedVersion + ' → ' : '' }}v{{ plugin.version }}</span></div>
      <p class="schedule-intro">现在下载并校验，到了预约时间再安装。等待期间继续运行当前版本。</p>
      <label for="market-scheduled-at">安装时间</label>
      <input id="market-scheduled-at" v-model="time" type="datetime-local" :min="earliestTime()" :max="localDate(new Date(Date.now() + 365 * 86400000))" :disabled="busy" required />
      <p class="schedule-zone">时区：{{ zone }} · 请选择一分钟后、一年以内的时间</p>
      <section v-if="plugin.releaseNotes?.trim()" class="schedule-notes"><b>v{{ plugin.version }} 更新说明</b><p>{{ plugin.releaseNotes }}</p></section>
      <section v-if="deps.length" class="schedule-dependencies"><p>本次还需准备以下依赖，到预约时间才安装：</p><ul><li v-for="dep in deps" :key="dep.name">{{ dep.name }} · v{{ dep.version || '未知' }}</li></ul><label><input v-model="accepted" type="checkbox" :disabled="busy" />同意一并安装上述依赖</label></section>
      <p v-if="plugin.self || plugin.core || plugin.hostUi" class="schedule-intro">{{ plugin.self ? '市场后端会热重载，当前页面需手动刷新。' : plugin.hostUi ? '只投放宿主前端，完成后手动刷新页面。' : '基础功能更新后，游戏服 DLL 会按现有分服设置同步。' }}</p>
      <p class="schedule-footnote">面板须在预约时间运行。错过时间、队列暂停或安装通道忙碌时标为未执行，需重新预约。</p>
      <p v-if="error" class="schedule-error" role="alert">{{ error }}</p>
      <div class="actions"><button class="secondary" type="button" :disabled="busy" @click="emit('close')">取消</button><button class="primary" type="submit" :disabled="busy || !valid">{{ busy ? '提交中…' : '确认预约' }}</button></div>
    </form>
  </UiModal>
</template>
<style scoped>
.market-schedule-dialog{max-width:540px}.schedule-target{display:flex;justify-content:space-between;gap:14px;flex-wrap:wrap;font-size:15px}.schedule-target span{color:var(--muted);font-size:12px}.schedule-intro,.schedule-footnote,.schedule-zone{font-size:12px;line-height:1.8;color:var(--muted)}.market-schedule-dialog>label{display:block;font-size:13px;font-weight:600;margin:24px 0 9px}.market-schedule-dialog>input{width:100%;box-sizing:border-box;border:1px solid var(--border);background:var(--surface-raised);color:var(--text);border-radius:8px;padding:12px;font:inherit;color-scheme:light dark}.schedule-zone{font-size:11px;margin:7px 0 18px}.schedule-notes{padding:13px 15px;background:var(--surface-raised);border-radius:8px;font-size:12px}.schedule-notes>b{font-weight:600}.schedule-notes p{white-space:pre-wrap;color:var(--muted);line-height:1.8;margin-bottom:0;overflow-wrap:anywhere}.schedule-dependencies{font-size:12px;line-height:1.8;margin-top:16px}.schedule-dependencies label{display:flex;align-items:center;gap:8px}.schedule-dependencies input{width:auto!important}.schedule-footnote{font-size:11px;margin-top:19px}.schedule-error{color:var(--danger);font-size:12px}.actions{justify-content:flex-end;margin-top:22px}
</style>
