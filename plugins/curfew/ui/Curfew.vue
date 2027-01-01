<script setup>
import { cloneJson } from "../../../client/core/clone-json.js";
import { computed, onUnmounted, ref, watch } from 'vue';
import { useHost, useResource, useDirtyGuard, UiModal } from '@tsweb/client';
import { randomId } from '../../../client/core/ids.js';
import { validateConfig } from '../config.js';
import { intervals, union, bar, label } from './schedule.js';

const host = useHost(), draft = ref(null), revision = ref(''), baseline = ref(''), selectedDate = ref('');
const serverNow = ref(''), activeCount = ref(0), recovery = ref(null), warning = ref('');
const saving = ref(false), saveError = ref(''), success = ref(''), editor = ref(null), editError = ref(''), deleting = ref(null);
const globalGroups = ref(''), ruleGroups = ref('');
let alive = true, generation = 0, saveController;
const splitGroups = value => value.split(/[,，\n]/).map(v => v.trim()).filter(Boolean);
const config = () => draft.value && ({ ...draft.value, exemptGroups: splitGroups(globalGroups.value) });
const dirty = computed(() => !!draft.value && JSON.stringify(config()) !== baseline.value);
const invalid = computed(() => { if (!draft.value) return ''; try { validateConfig(config()); return ''; } catch (e) { return e.message; } });
const sections = computed(() => [
  { daily: true, title: '长期循环', caption: '每天自动生效，直到手动停用', action: '添加长期规则', rules: draft.value?.entries.filter(e => e.repeatDaily) || [] },
  { daily: false, title: '指定日期', caption: '仅在指定日期内生效，到期自动关闭', action: '添加日期排期', rules: draft.value?.entries.filter(e => !e.repeatDaily) || [] },
]);
const combined = computed(() => selectedDate.value && draft.value ? union(draft.value.entries.flatMap(r => intervals(r, selectedDate.value))) : []);
const recurring = computed(() => selectedDate.value && draft.value ? union(draft.value.entries.filter(r => r.repeatDaily).flatMap(r => intervals(r, selectedDate.value))) : []);
const extended = computed(() => combined.value.reduce((sum, [a,b]) => sum+b-a, 0) > recurring.value.reduce((sum, [a,b]) => sum+b-a, 0));
const bars = rule => selectedDate.value ? intervals(rule, selectedDate.value) : [];
const expired = rule => !rule.repeatDaily && rule.endDate + 'T' + rule.endTime <= serverNow.value.slice(0, 16);
const schedule = r => r.repeatDaily ? `每天 ${r.startTime} — ${r.endTime}${r.endTime <= r.startTime ? (r.endTime === r.startTime ? '（全天）' : '（次日）') : ''}` : `${r.startDate} ${r.startTime} — ${r.endDate} ${r.endTime}`;
function accept(value, keepDate = false) {
  draft.value = cloneJson(value.config); globalGroups.value = draft.value.exemptGroups.join(', ');
  baseline.value = JSON.stringify(config()); revision.value = value.revision; serverNow.value = value.now;
  activeCount.value = value.activeCount || 0; recovery.value = value.recovery; warning.value = value.warning || '';
  if (!keepDate) selectedDate.value = value.now.slice(0, 10);
}
function cancelPending() { generation++; saveController?.abort(); saving.value = false; editor.value = null; deleting.value = null; }
const { loading, error, refresh } = useResource(async signal => {
  cancelPending(); draft.value = null; baseline.value = ''; saveError.value = ''; success.value = ''; warning.value = '';
  if (!host.state.serverId) return null;
  const value = await host.api('/api/curfew/config', { signal });
  if (!signal.aborted && alive) accept(value);
  return value;
}, { server: true });
useDirtyGuard(() => dirty.value || !!editor.value);
watch(() => host.state.serverId, cancelPending, { flush: 'sync' });
onUnmounted(() => { alive = false; cancelPending(); });
watch(dirty, value => { if (value) success.value = ''; });
async function reload() { if ((dirty.value || editor.value) && !confirm('重新读取会放弃未保存的修改，是否继续？')) return; await refresh(); }
function edit(rule, daily) {
  editError.value = '';
  if (!selectedDate.value) selectedDate.value = serverNow.value.slice(0, 10);
  editor.value = rule ? JSON.parse(JSON.stringify(rule)) : { id: randomId(), name: '', enabled: true, repeatDaily: daily, startTime: '22:00', endTime: '06:00', startDate: selectedDate.value, endDate: new Date(Date.parse(selectedDate.value + 'T00:00:00Z') + 86400000).toISOString().slice(0,10), message: '', exemptGroups: [] };
  ruleGroups.value = editor.value.exemptGroups?.join(', ') || '';
}
function applyRule() {
  try {
    const next = { ...editor.value, exemptGroups: splitGroups(ruleGroups.value) };
    const index = draft.value.entries.findIndex(e => e.id === next.id), entries = [...draft.value.entries];
    if (index < 0) entries.push(next); else entries[index] = next;
    draft.value = validateConfig({ ...config(), entries }); editor.value = null; success.value = '';
  } catch (e) { editError.value = e.message; }
}
function remove() { draft.value.entries = draft.value.entries.filter(r => r.id !== deleting.value.id); deleting.value = null; }
async function save() {
  if (saving.value || !dirty.value || invalid.value) return;
  const token = ++generation, serverId = host.state.serverId;
  saving.value = true; saveError.value = ''; success.value = ''; saveController = new AbortController();
  try {
    const value = await host.api('/api/curfew/config', { method: 'POST', signal: saveController.signal, json: { config: validateConfig(config()), expectedRevision: revision.value } });
    if (!alive || token !== generation || serverId !== host.state.serverId) return;
    accept(value, true); success.value = '配置已保存，新的进服请求立即使用此配置。';
  } catch (e) { if (alive && token === generation && e.name !== 'AbortError') saveError.value = e.message + (e.status === 409 ? '。请重新读取后合并修改。' : '。草稿已保留；若连接中断，请重新读取核对保存结果。'); }
  finally { if (token === generation) saving.value = false; }
}
</script>

<template>
  <div class="curfew-page">
    <header class="heading"><div><div class="eyebrow">CURFEW SCHEDULE</div><h1>宵禁管理</h1><p>安排禁止进服的时间，已在线玩家不受影响。</p></div><button class="button" :disabled="loading || saving || !host.state.serverId" @click="reload">重新读取</button></header>
    <div v-if="!host.state.serverId" class="empty">请先选择一台服务器。</div>
    <div v-else-if="loading" class="empty" role="status">正在读取游戏服排期…</div>
    <div v-else-if="error" class="empty danger-text" role="alert">{{ error }} <button class="button" @click="reload">重试</button></div>
    <template v-else-if="draft">
      <p v-if="warning" class="notice" role="status">{{ warning }}</p>
      <div class="overview"><div><span class="status-dot" :class="{ active: activeCount }"></span><strong>{{ activeCount ? `当前 ${activeCount} 条规则生效` : '当前允许正常进服' }}</strong><small>读取时的游戏服状态 · {{ serverNow.replace('T', ' ').slice(0,19) }}<template v-if="activeCount"> · {{ recovery ? `预计恢复 ${recovery.replace('T', ' ')}` : '持续限制，暂无恢复时间' }}</template></small></div><label class="date-field">查看哪一晚<input v-model="selectedDate" type="date" min="0001-01-02" max="9998-12-30" aria-label="预览日期" /></label></div>
      <fieldset :disabled="saving" class="configuration">
        <section v-for="section in sections" :key="String(section.daily)" class="schedule-section" :class="{ once: !section.daily }">
          <header class="section-heading"><div class="section-title"><span class="kind-icon" aria-hidden="true">{{ section.daily ? '↻' : '▦' }}</span><div><h2>{{ section.title }} <span>{{ section.rules.length }}</span></h2><p>{{ section.caption }}</p></div></div><button class="button add" @click="edit(null, section.daily)">＋ {{ section.action }}</button></header>
          <div class="axis" aria-hidden="true"><span>18:00</span><span>22:00</span><span>次日 02:00</span><span>06:00</span><span>10:00</span></div>
          <article v-for="rule in section.rules" :key="rule.id" class="rule" :class="{ disabled: !rule.enabled }">
            <div class="rule-heading"><div class="rule-title"><strong>{{ rule.name || '未命名规则' }}</strong><span v-if="expired(rule)" class="badge">已到期</span><span v-else class="badge">{{ rule.enabled ? (rule.repeatDaily ? '每天循环' : '日期排期') : '已停用' }}</span></div><div class="actions"><label class="toggle"><input v-model="rule.enabled" type="checkbox" :aria-label="`启用 ${rule.name || '未命名规则'}`" /><span></span></label><button class="text-button" :aria-label="`编辑 ${rule.name || '未命名规则'}`" @click="edit(rule)">编辑</button><button class="text-button danger-text" :aria-label="`删除 ${rule.name || '未命名规则'}`" @click="deleting = rule">删除</button></div></div>
            <p class="schedule-text">{{ schedule(rule) }}</p>
            <div class="track"><div v-for="(span,index) in bars(rule)" :key="index" class="time-bar" :style="bar(span, selectedDate)" :title="`${label(span[0], selectedDate)} — ${label(span[1], selectedDate)}`"></div><span v-if="!bars(rule).length" class="track-empty">{{ !rule.enabled ? '规则已停用' : '该晚没有排期' }}</span></div>
            <p class="groups">可进服组：{{ (rule.exemptGroups?.length ? rule.exemptGroups : splitGroups(globalGroups)).join('、') || '无（所有组均限制）' }}<span v-if="!rule.exemptGroups?.length"> · 继承默认</span></p>
          </article>
          <div v-if="!section.rules.length" class="section-empty">{{ section.daily ? '还没有长期规则。添加每天重复的进服限制。' : '还没有日期排期。适合维护、更新或临时安排。' }}</div>
        </section>
        <section class="combined"><header><div><h2>所选日期晚 · 最终进服限制</h2><p>{{ selectedDate }} 18:00 至次日 10:00 · {{ dirty ? '未保存草稿预览' : '已保存配置预览' }}</p></div><span class="badge">{{ extended ? '日期排期扩展了限制时段' : '所有启用规则取并集' }}</span></header><div class="axis" aria-hidden="true"><span>18:00</span><span>22:00</span><span>次日 02:00</span><span>06:00</span><span>10:00</span></div><div class="track"><div v-for="(span,index) in combined" :key="index" class="time-bar" :style="bar(span, selectedDate)"></div><span v-if="!combined.length" class="track-empty">该晚没有进服限制</span></div><p class="combined-text">{{ combined.map(span => `${label(span[0], selectedDate)} — ${label(span[1], selectedDate)}`).join('；') || '允许正常进服' }}</p><small>排期条展示此晚 16 小时内的交集，完整时间以规则文字为准。豁免组按当时生效规则取并集。</small></section>
        <details class="defaults"><summary>默认豁免组与拦截提示</summary><div class="default-fields"><label class="field">默认可进服组<input v-model="globalGroups" aria-label="默认可进服组" placeholder="如 owner, superadmin；逗号分隔" /><small>规则未单独设置时继承。留空则没有默认豁免组。</small></label><label class="field">默认拦截消息<textarea v-model="draft.defaultMessage" rows="5" aria-label="默认拦截消息"></textarea><small>留空使用内置消息。支持 {now} {date} {weekday} {startTime} {endTime} {timeLeft} {allowedGroups} {curfewName} {serverName}。</small></label></div></details>
      </fieldset>
      <footer class="save-bar"><span>{{ draft.entries.filter(r => r.enabled).length }} / {{ draft.entries.length }} 条启用<span v-if="dirty" class="unsaved"> · 未保存</span></span><button class="button primary" :disabled="saving || !dirty || !!invalid || !!editor" @click="save">{{ saving ? '保存中…' : '保存配置' }}</button></footer>
      <p v-if="invalid || saveError" class="notice danger-text" role="alert">{{ invalid || saveError }}</p><p v-if="success" class="success" role="status">{{ success }}</p>
      <p class="footnote">以游戏服本地时间为准，包含开始、不包含结束。每日相同起止时间代表全天。过期排期重新启用时，请同时修改日期。</p>
    </template>
    <UiModal v-if="editor" :title="editor.repeatDaily ? '长期循环规则' : '指定日期排期'" @close="editor = null">
      <form class="editor" @submit.prevent="applyRule"><label class="field">规则名称<input v-model="editor.name" aria-label="规则名称" maxlength="120" placeholder="例如 夜间宵禁" /></label><label class="enabled-field"><input v-model="editor.enabled" type="checkbox" />启用规则</label><div class="editor-times"><label v-if="!editor.repeatDaily" class="field">开始日期<input v-model="editor.startDate" type="date" required aria-label="开始日期" /></label><label class="field">开始时间<input v-model="editor.startTime" type="time" required aria-label="开始时间" /></label><label v-if="!editor.repeatDaily" class="field">结束日期<input v-model="editor.endDate" type="date" required aria-label="结束日期" /></label><label class="field">结束时间<input v-model="editor.endTime" type="time" required aria-label="结束时间" /></label></div><p v-if="editor.repeatDaily" class="help">结束早于开始时自动跨到次日；相同时间代表全天。</p><label class="field">单独可进服组<input v-model="ruleGroups" aria-label="单独可进服组" placeholder="留空继承默认；逗号分隔" /></label><label class="field">单独拦截消息<textarea v-model="editor.message" rows="3" aria-label="单独拦截消息" placeholder="留空继承默认消息"></textarea></label><p v-if="editError" class="danger-text" role="alert">{{ editError }}</p><div class="modal-actions"><button type="button" class="button" @click="editor = null">取消</button><button class="button primary" type="submit">应用到草稿</button></div></form>
    </UiModal>
    <UiModal v-if="deleting" title="删除宵禁规则" @close="deleting = null"><p>确认删除“{{ deleting.name || '未命名规则' }}”？保存配置后才会在游戏服生效。</p><div class="modal-actions"><button class="button" @click="deleting = null">取消</button><button class="button danger" @click="remove">确认删除</button></div></UiModal>
  </div>
</template>

<style scoped>
.curfew-page{max-width:1120px;margin:auto;min-width:0}.heading,.section-heading,.overview,.rule-heading,.combined header,.save-bar{display:flex;align-items:center;justify-content:space-between;gap:16px}.heading{margin-bottom:24px}.eyebrow{font:11px var(--mono);letter-spacing:2px;color:var(--accent);margin-bottom:7px}h1{font-size:25px;font-weight:500;margin:0 0 7px}h2{font-size:15px;font-weight:500;margin:0}p{line-height:1.6}.heading p,.section-heading p,.combined p{margin:3px 0 0;font-size:12px;color:var(--muted)}.overview{padding:17px 20px;background:var(--surface);border:1px solid var(--border);border-radius:12px;margin-bottom:22px}.overview strong{font-weight:500;font-size:13px}.overview small{display:block;color:var(--muted);font:11px/1.8 var(--mono);margin-top:6px}.overview .status-dot{display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--ok);margin-right:9px}.overview .status-dot.active{background:var(--warn)}.date-field{margin:0;display:flex;align-items:center;gap:10px;white-space:nowrap;font-size:12px;color:var(--muted)}.configuration{padding:0;border:0;min-width:0;margin:0}.schedule-section{--kind:var(--accent);border:1px solid var(--border);border-radius:14px;background:var(--surface);margin-bottom:20px;padding:22px}.schedule-section.once{--kind:var(--cyan)}.section-title{display:flex;gap:12px;align-items:center}.kind-icon{width:37px;height:37px;display:grid;place-items:center;border-radius:10px;background:color-mix(in srgb,var(--kind) 10%,transparent);color:var(--kind);font-size:24px}.section-title h2 span{font:11px var(--mono);background:var(--surface-raised);padding:2px 6px;border-radius:5px;margin-left:5px;color:var(--muted)}.add{font-size:12px;color:var(--kind);background:color-mix(in srgb,var(--kind) 7%,transparent)}.axis{display:flex;justify-content:space-between;font:10px var(--mono);color:var(--subtle);margin:22px 0 11px}.axis span{width:25%;text-align:center}.axis span:first-child{width:12.5%;text-align:left}.axis span:last-child{width:12.5%;text-align:right}.rule{padding:16px 0 11px;border-top:1px solid var(--border-light)}.rule-title{display:flex;align-items:center;gap:9px;min-width:0;flex-wrap:wrap}.rule strong{font-size:13px;font-weight:500;overflow-wrap:anywhere}.badge{font-size:10px;color:var(--muted);background:var(--surface-raised);border:1px solid var(--border-light);padding:3px 7px;border-radius:5px;white-space:nowrap}.actions{display:flex;align-items:center;gap:12px;flex-shrink:0}.text-button{padding:4px 0;border:0;background:none;color:var(--muted);font:inherit;font-size:12px;cursor:pointer}.schedule-text{font:11px/1.7 var(--mono);color:var(--muted);margin:5px 0 12px;overflow-wrap:anywhere}.track{height:25px;position:relative;border-radius:6px;background:repeating-linear-gradient(90deg,transparent 0,transparent calc(25% - 1px),var(--border) calc(25% - 1px),var(--border) 25%),var(--input);overflow:hidden}.time-bar{position:absolute;top:5px;height:15px;border-radius:4px;background:var(--kind,var(--accent));opacity:.85;min-width:1px}.once .time-bar{background:repeating-linear-gradient(125deg,transparent 0,transparent 4px,color-mix(in srgb,var(--cyan) 85%,transparent) 4px,color-mix(in srgb,var(--cyan) 85%,transparent) 6px),color-mix(in srgb,var(--cyan) 28%,var(--input));border:1px solid var(--cyan);box-sizing:border-box}.track-empty{display:block;text-align:center;line-height:25px;color:var(--subtle);font-size:10px}.groups{font-size:11px;color:var(--muted);margin:8px 0 0;overflow-wrap:anywhere}.groups span{color:var(--subtle)}.disabled{opacity:.62}.curfew-page .toggle{display:block;position:relative;width:30px;height:18px;margin:0;cursor:pointer}.curfew-page .toggle input[type=checkbox]{position:absolute;inset:0;width:30px;height:18px;min-height:0;opacity:0;margin:0;z-index:1;cursor:pointer}.toggle span{width:30px;flex:0 0 30px;display:block;height:18px;border-radius:12px;background:var(--subtle);pointer-events:none}.toggle span:after{content:'';display:block;position:absolute;top:3px;left:3px;width:12px;height:12px;border-radius:50%;background:var(--surface-solid);transition:transform .15s}.toggle input:checked+span{background:var(--kind)}.toggle input:checked+span:after{transform:translateX(12px)}.toggle input:focus-visible+span{outline:2px solid var(--text);outline-offset:3px}.section-empty{font-size:12px;color:var(--muted);padding:23px 0 10px;text-align:center;border-top:1px dashed var(--border)}.combined{padding:22px;background:color-mix(in srgb,var(--primary) 5%,var(--surface));border:1px solid color-mix(in srgb,var(--accent) 30%,var(--border));border-radius:14px}.combined-text{font:12px var(--mono);color:var(--text);margin:12px 0 8px}.combined small{font-size:11px;color:var(--muted)}.defaults{margin-top:22px;background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:18px 20px}.defaults summary{cursor:pointer;font-size:13px}.default-fields{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.4fr);gap:20px;margin-top:20px}.field{margin:0;display:flex;flex-direction:column;gap:8px;min-width:0;font-size:12px;color:var(--muted)}input:not([type=checkbox]),textarea{background:var(--input);color:var(--text);padding:9px 11px;border:1px solid var(--border);border-radius:7px;min-width:0;max-width:100%;font:inherit;font-size:13px;box-sizing:border-box}textarea{resize:vertical;line-height:1.7}.field small,.help{font-size:11px;line-height:1.7;color:var(--subtle)}.save-bar{margin:22px 0 10px;border-top:1px solid var(--border);padding-top:18px;font-size:12px;color:var(--muted)}.unsaved{color:var(--warn)}.footnote{color:var(--subtle);font-size:11px;margin-top:13px}.editor{display:flex;flex-direction:column;gap:16px}.editor-times{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}.enabled-field{display:flex;gap:8px;align-items:center;font-size:12px}.enabled-field input{accent-color:var(--accent)}.modal-actions{display:flex;justify-content:flex-end;gap:10px;margin-top:14px}.empty{padding:32px 22px;border:1px solid var(--border);background:var(--surface);border-radius:12px;color:var(--muted)}.notice{padding:12px 16px;border:1px solid var(--border);border-radius:8px;color:var(--warn);font-size:12px}.danger-text{color:var(--danger)}.success{color:var(--ok);font-size:12px}.curfew-page button:disabled{opacity:.45;cursor:default}.curfew-page :focus-visible{outline:2px solid var(--accent);outline-offset:3px}
@media(max-width:700px){.heading{align-items:flex-start}.heading h1{font-size:23px}.heading>.button{font-size:11px;padding:7px 9px;flex-shrink:0}.overview{flex-direction:column;align-items:stretch;padding:15px}.date-field{margin:0;justify-content:space-between}.schedule-section,.combined{padding:16px}.section-heading{align-items:flex-start;flex-wrap:wrap;gap:12px}.section-heading .add{margin-left:auto}.rule-heading{align-items:flex-start;gap:8px}.actions{gap:10px}.axis{font-size:9px}.schedule-text{font-size:10px}.combined header{flex-wrap:wrap}.default-fields{grid-template-columns:1fr}.defaults{padding:16px}.groups{font-size:10px}.rule-title{gap:5px}.rule-title .badge{font-size:9px}input:not([type=checkbox]),textarea{font-size:16px}.overview small{overflow-wrap:anywhere}.editor-times{gap:10px}.heading p{font-size:11px}.kind-icon{width:32px;height:32px;flex-shrink:0}.section-title{gap:9px}}
</style>
