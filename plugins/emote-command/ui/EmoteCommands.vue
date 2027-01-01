<script setup>
import { computed, onUnmounted, ref, watch } from 'vue';
import { useHost, useResource, useDirtyGuard, UiModal } from '@tsweb/client';
import EmotePicker from './EmotePicker.vue';
import { emoteName } from './search.js';
import { validateConfig } from '../config.js';

const host = useHost();
const draft = ref(null), revision = ref(''), baseline = ref(''), selectedKey = ref('');
const saving = ref(false), saveError = ref(''), success = ref(''), warning = ref(''), deleting = ref(null);
let serial = 0, alive = true, requestGeneration = 0, saveController;
const selected = computed(() => draft.value?.emotes.find(r => r.key === selectedKey.value));
const config = () => draft.value && ({ cooldownMs: draft.value.cooldownMs, emotes: draft.value.emotes.map(({ key, ...rule }) => ({ ...rule, commands: [...rule.commands] })) });
const dirty = computed(() => !!draft.value && JSON.stringify(config()) !== baseline.value);
const invalid = computed(() => {
  if (!draft.value) return '';
  try { validateConfig(config()); return ''; } catch (err) { return err.message; }
});
const enabledCount = computed(() => draft.value?.emotes.filter(r => r.enabled).length || 0);
const preview = computed(() => selected.value?.commands.map(c => c.trim()).filter(Boolean).map(c => (/^[/.]/.test(c) ? '' : '/') + c.replaceAll('{player}', '小明')) || []);
function accept(value) {
  draft.value = { ...value.config, emotes: value.config.emotes.map(r => ({ ...r, commands: [...r.commands], key: 'rule-' + ++serial })) };
  baseline.value = JSON.stringify(config()); revision.value = value.revision;
  selectedKey.value = draft.value.emotes[0]?.key || ''; warning.value = value.warning || '';
}
function cancelPending() { requestGeneration++; saveController?.abort(); saving.value = false; deleting.value = null; }
const { loading, error, refresh } = useResource(async signal => {
  cancelPending(); draft.value = null; baseline.value = ''; revision.value = ''; saveError.value = ''; success.value = ''; warning.value = '';
  if (!host.state.serverId) return null;
  const value = await host.api('/api/emote-command/config', { signal });
  if (signal.aborted || !alive) return;
  accept(value); return value;
}, { server: true });
useDirtyGuard(() => dirty.value);
watch(() => host.state.serverId, cancelPending, { flush: 'sync' });
onUnmounted(() => { alive = false; cancelPending(); });
watch(dirty, value => { if (value) success.value = ''; });
async function reload() {
  if (dirty.value && !confirm('重新读取会放弃当前未保存的修改，是否继续？')) return;
  await refresh();
}
function addRule() {
  const rule = { key: 'rule-' + ++serial, emojiId: 0, enabled: true, commands: ['/heal'], remark: '', ignorePermission: false };
  draft.value.emotes.push(rule); selectedKey.value = rule.key; success.value = '';
}
function removeRule() {
  const index = draft.value.emotes.findIndex(r => r.key === deleting.value);
  if (index < 0) return;
  draft.value.emotes.splice(index, 1);
  if (selectedKey.value === deleting.value) selectedKey.value = draft.value.emotes[Math.min(index, draft.value.emotes.length - 1)]?.key || '';
  deleting.value = null;
}
function moveRule(offset) {
  const list = draft.value.emotes, index = list.findIndex(r => r.key === selectedKey.value), next = index + offset;
  if (index >= 0 && next >= 0 && next < list.length) [list[index], list[next]] = [list[next], list[index]];
}
function moveCommand(index, offset) {
  const list = selected.value.commands, next = index + offset;
  if (next >= 0 && next < list.length) [list[index], list[next]] = [list[next], list[index]];
}
async function save() {
  if (saving.value || !draft.value || invalid.value || !dirty.value) return;
  const current = ++requestGeneration, serverId = host.state.serverId;
  saving.value = true; saveError.value = ''; success.value = '';
  saveController?.abort(); saveController = new AbortController();
  try {
    const value = await host.api('/api/emote-command/config', { method: 'POST', signal: saveController.signal,
      json: { config: validateConfig(config()), expectedRevision: revision.value } });
    if (!alive || current !== requestGeneration || host.state.serverId !== serverId) return;
    const selectedIndex = draft.value.emotes.findIndex(r => r.key === selectedKey.value);
    accept(value); selectedKey.value = draft.value.emotes[Math.max(0, selectedIndex)]?.key || '';
    success.value = '配置已保存，后续表情将使用新规则。';
  } catch (err) {
    if (alive && current === requestGeneration && host.state.serverId === serverId && err.name !== 'AbortError')
      saveError.value = err.message + (err.status === 409 ? '。请重新读取后再编辑。' : '。草稿已保留；如连接中断，请重新读取核对保存结果。');
  } finally { if (current === requestGeneration) saving.value = false; }
}
</script>
<template>
  <div class="emote-page">
    <header class="page-heading">
      <div><div class="eyebrow">EMOTE COMMANDS</div><h1>表情指令</h1><p>让一个表情，成为玩家的快捷指令。</p></div>
      <button class="button" :disabled="loading || saving || !host.state.serverId" @click="reload">重新读取</button>
    </header>
    <div v-if="!host.state.serverId" class="empty-state">请先选择一台服务器。</div>
    <div v-else-if="loading" class="loading-state" role="status">正在读取表情规则…</div>
    <div v-else-if="error" class="error-state" role="alert"><p>{{ error }}</p><button class="button" @click="reload">重试</button></div>
    <template v-else-if="draft">
      <p v-if="warning" class="warning" role="status">{{ warning }}</p>
      <fieldset :disabled="saving" class="configuration">
        <div class="cooldown-panel">
          <div><strong>玩家触发间隔</strong><p>每位玩家独立计时，所有表情共用；0 为不限制。</p></div>
          <label class="cooldown-input"><input v-model.number="draft.cooldownMs" type="number" min="0" step="1" aria-label="玩家触发间隔" /><span>毫秒</span></label>
        </div>
        <div class="workspace">
          <div class="rule-list" role="region" aria-label="表情规则列表">
            <div class="list-heading"><span>全部规则</span><span>{{ draft.emotes.length }} 条</span></div>
            <button v-for="(rule, index) in draft.emotes" :key="rule.key" class="rule-entry" :class="{ selected: selectedKey === rule.key }" :aria-pressed="selectedKey === rule.key" @click="selectedKey = rule.key">
              <span class="emote-id">{{ rule.emojiId }}</span><span class="rule-caption"><strong>{{ rule.remark || emoteName(rule.emojiId) }}</strong><small>{{ emoteName(rule.emojiId) }} · {{ rule.enabled ? '启用' : '停用' }} · {{ rule.commands.filter(c => c.trim()).length }} 条指令</small></span><span class="rule-position">{{ index + 1 }}</span>
            </button>
            <button class="button add-rule" @click="addRule"><span aria-hidden="true">＋</span> 新增规则</button>
            <p class="list-note">相同表情的启用规则<br />按列表顺序执行。</p>
          </div>
          <section v-if="selected" :key="selected.key" class="rule-editor" aria-label="规则编辑">
            <header class="editor-heading"><div class="editor-title"><span class="emote-id large">{{ selected.emojiId }}</span><div><h2>{{ selected.remark || emoteName(selected.emojiId) }}</h2><p>{{ emoteName(selected.emojiId) }} · 以触发玩家身份执行</p></div></div><label class="check"><input v-model="selected.enabled" type="checkbox" aria-label="启用规则" />启用规则</label></header>
            <div class="fields"><div class="field"><span>触发表情</span><EmotePicker v-model="selected.emojiId" :disabled="saving" /></div><label class="field"><span>备注</span><input v-model="selected.remark" placeholder="如：爱心回血" aria-label="规则备注" /></label></div>
            <div class="commands-title"><span>执行指令 · 按排列顺序</span><span><code>{player}</code> = 触发玩家</span></div>
            <div v-for="(_, index) in selected.commands" :key="index" class="command-row">
              <span class="command-number">{{ String(index + 1).padStart(2, '0') }}</span>
              <input v-model="selected.commands[index]" :aria-label="`第 ${index + 1} 条指令`" placeholder="例如 /heal 或 /give {player} 3500 1" />
              <div class="command-actions"><button class="mini-button" :disabled="index === 0" :aria-label="`上移第 ${index + 1} 条指令`" @click="moveCommand(index, -1)">↑</button><button class="mini-button" :disabled="index === selected.commands.length - 1" :aria-label="`下移第 ${index + 1} 条指令`" @click="moveCommand(index, 1)">↓</button><button class="mini-button danger-text" :aria-label="`删除第 ${index + 1} 条指令`" @click="selected.commands.splice(index, 1)">×</button></div>
            </div>
            <button class="text-button add-command" @click="selected.commands.push('')">＋ 添加指令</button>
            <div class="permission-setting"><div><label class="check"><input v-model="selected.ignorePermission" type="checkbox" aria-label="忽略指令权限" />忽略指令权限</label><p>仍以触发玩家的身份执行。</p></div><span class="permission-badge" :class="{ bypass: selected.ignorePermission }">{{ selected.ignorePermission ? '跳过权限检查' : '遵循玩家权限' }}</span></div>
            <div class="execution-preview"><div>执行预览 · 玩家 小明</div><code v-for="(line, index) in preview" :key="index">{{ line }}</code><span v-if="!preview.length">还没有配置指令。</span></div>
            <div class="editor-footer"><div class="rule-order"><button class="text-button" :disabled="selectedKey === draft.emotes[0]?.key" @click="moveRule(-1)">上移规则</button><button class="text-button" :disabled="selectedKey === draft.emotes.at(-1)?.key" @click="moveRule(1)">下移规则</button></div><button class="text-button danger-text" @click="deleting = selected.key">删除规则</button></div>
          </section>
          <section v-else class="empty-state"><h2>还没有表情规则</h2><p>添加一条规则，选择表情并填写要执行的指令。</p><button class="button" @click="addRule">新增规则</button></section>
        </div>
      </fieldset>
      <footer class="save-bar"><span>{{ enabledCount }} / {{ draft.emotes.length }} 条规则启用 <span class="unsaved" v-if="dirty">· 未保存</span></span><button class="button primary" :disabled="saving || !dirty || !!invalid" @click="save">{{ saving ? '保存中…' : '保存配置' }}</button></footer>
      <p v-if="invalid" class="error-state inline" role="alert">{{ invalid }}</p>
      <p v-if="saveError" class="error-state inline" role="alert">{{ saveError }}</p>
      <p v-if="success" class="success" role="status">{{ success }}</p>
      <p class="footnote">指令未写 / 或 . 时自动补 /。同一表情可绑定多条规则。</p>
      <details class="help"><summary>使用说明</summary><ul><li>玩家通过游戏表情菜单发送表情，或使用客户端表情快捷指令触发。</li><li>玩家需要拥有 tshock.sendemoji 权限。未绑定指令的表情也会占用触发间隔。</li><li>指令依次调用，一条失败仍继续后续指令，不附加执行延时。</li><li>“忽略指令权限”只对本次指令调用生效，不修改玩家的权限组。</li><li>表情可以重复绑定；停用的规则保留内容，不再参与触发。</li></ul></details>
    </template>
    <UiModal v-if="deleting" title="删除表情规则" @close="deleting = null"><p>删除后需保存配置才会在游戏服生效。</p><div class="delete-actions"><button class="button" @click="deleting = null">取消</button><button class="button danger" @click="removeRule">确认删除</button></div></UiModal>
  </div>
</template>
<style scoped>
.emote-page{max-width:1280px;margin:0 auto;min-width:0}.page-heading{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:24px}.eyebrow{color:var(--accent);font-size:11px;letter-spacing:1.7px;margin-bottom:5px}.page-heading h1{font-size:25px;font-weight:500;margin:0 0 5px}.page-heading p,.cooldown-panel p,.editor-heading p{color:var(--muted);margin:0;font-size:12px}.configuration{border:0;padding:0;margin:0;min-width:0}.cooldown-panel{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;padding:16px 18px;border:1px solid var(--border);border-radius:12px;background:var(--surface);margin-bottom:20px}.cooldown-panel strong{font-weight:500}.cooldown-panel p{margin-top:3px}.cooldown-input{display:flex;align-items:center;gap:9px;color:var(--muted)}.cooldown-input input{width:110px;text-align:right}.emote-page input:not([type=checkbox]){min-width:0;padding:10px 11px;background:var(--input);color:var(--text);border:1px solid var(--border);border-radius:8px;font:inherit}.workspace{display:grid;grid-template-columns:230px minmax(0,1fr);gap:20px;align-items:start}.rule-list{min-width:0}.list-heading{display:flex;align-items:center;justify-content:space-between;color:var(--muted);padding:0 9px 12px;font-size:12px}.rule-entry{width:100%;display:flex;align-items:center;gap:11px;text-align:left;padding:13px 11px;border:1px solid transparent;border-radius:11px;background:transparent;color:var(--text);font:inherit;cursor:pointer;margin-bottom:7px}.rule-entry:hover{background:var(--surface)}.rule-entry.selected{border-color:color-mix(in srgb,var(--accent) 65%,transparent);background:color-mix(in srgb,var(--primary) 12%,var(--surface-solid))}.emote-id{display:grid;place-items:center;min-width:32px;height:34px;padding:0 5px;background:var(--surface-raised);border-radius:8px;color:var(--accent);font:13px var(--mono);flex-shrink:0}.emote-id.large{min-width:42px;height:42px;background:color-mix(in srgb,var(--primary) 14%,var(--surface-solid))}.rule-caption{min-width:0;flex:1;overflow-wrap:anywhere}.rule-caption strong{display:block;font-weight:500}.rule-caption small{display:block;color:var(--muted);font-size:11px;margin-top:3px}.rule-position{color:var(--subtle);font:11px var(--mono)}.add-rule{width:100%;margin-top:8px;justify-content:center}.list-note{color:var(--muted);font-size:11px;padding:0 9px;margin-top:16px}.rule-editor{min-width:0;padding:22px;background:var(--surface);border:1px solid var(--border);border-radius:14px}.editor-heading{display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap;margin-bottom:22px}.editor-title{display:flex;align-items:center;gap:12px;min-width:0}.editor-title>div{min-width:0;overflow-wrap:anywhere}.editor-title h2{margin:0 0 3px;font-size:15px;font-weight:500}.check{display:inline-flex;align-items:center;gap:8px;white-space:nowrap;cursor:pointer}.check input{accent-color:var(--accent);width:15px;height:15px;margin:0}.fields{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:14px}.field{min-width:0;display:flex;flex-direction:column;gap:7px}.field>span{color:var(--muted);font-size:12px}.field input{width:100%}.commands-title{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:12px;color:var(--muted);margin:23px 0 10px}.commands-title code{font:12px var(--mono);padding:0;background:transparent}.command-row{display:grid;grid-template-columns:23px minmax(0,1fr) auto;gap:8px;align-items:center;margin-bottom:9px}.command-row input{width:100%;font-family:var(--mono)!important}.command-number{font:12px var(--mono);color:var(--subtle)}.command-actions{display:flex;gap:3px}.mini-button{border:1px solid var(--border);border-radius:6px;background:var(--surface-raised);color:var(--muted);padding:6px 9px;min-height:32px;font:inherit;cursor:pointer}.text-button{border:0;background:transparent;color:var(--muted);padding:8px 4px;font:inherit;cursor:pointer}.add-command{color:var(--accent);margin:0 0 3px 23px}.permission-setting{border-top:1px solid var(--border);padding-top:17px;margin-top:15px;display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap}.permission-setting p{color:var(--muted);font-size:11px;margin:4px 0 0}.permission-badge{padding:4px 8px;border-radius:6px;font-size:11px;background:var(--surface-raised);color:var(--muted)}.permission-badge.bypass{color:var(--warn);background:color-mix(in srgb,var(--warn) 10%,var(--surface-solid))}.execution-preview{margin-top:20px;border:1px dashed var(--border);border-radius:10px;background:var(--input);padding:14px 16px;overflow-wrap:anywhere}.execution-preview>div,.execution-preview>span{font-size:11px;color:var(--muted);margin-bottom:5px}.execution-preview code{display:block;font:12px/1.9 var(--mono);background:transparent;padding:0;color:var(--text);white-space:pre-wrap}.editor-footer{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;border-top:1px solid var(--border-light);margin-top:19px;padding-top:9px}.rule-order{display:flex;gap:10px}.danger-text{color:var(--danger)}.save-bar{display:flex;align-items:center;justify-content:space-between;gap:14px;border-top:1px solid var(--border);margin-top:23px;padding-top:18px;color:var(--muted);font-size:12px}.unsaved{color:var(--warn)}.save-bar .primary{min-width:116px}.footnote{font-size:12px;color:var(--muted);margin-top:12px}.help{font-size:12px;color:var(--muted);margin-top:18px}.help summary{cursor:pointer;color:var(--accent)}.help ul{padding-left:20px;line-height:1.9}.warning{padding:12px 16px;border-radius:10px;background:color-mix(in srgb,var(--warn) 10%,var(--surface-solid));color:var(--warn);border:1px solid color-mix(in srgb,var(--warn) 25%,transparent);margin:0 0 18px}.empty-state,.loading-state,.error-state{padding:32px 20px;background:var(--surface);border:1px solid var(--border);border-radius:12px;color:var(--muted)}.empty-state h2{font-size:16px;font-weight:500;color:var(--text);margin:0 0 8px}.error-state{color:var(--danger)}.error-state.inline{padding:10px 13px;margin-top:12px}.success{color:var(--ok);margin:12px 0;font-size:12px}.delete-actions{display:flex;justify-content:flex-end;gap:10px;margin-top:20px}.emote-page button:disabled{opacity:.45;cursor:default}.emote-page button:not(:disabled):hover{filter:brightness(1.08)}
@media(max-width:1050px){.workspace{grid-template-columns:190px minmax(0,1fr);gap:14px}.rule-editor{padding:17px}.command-row{grid-template-columns:19px minmax(0,1fr)}.command-actions{grid-column:2;justify-content:flex-end;margin-top:-4px}}
@media(max-width:700px){.page-heading{align-items:flex-start}.page-heading h1{font-size:23px}.page-heading .button{padding:7px 9px;font-size:12px}.workspace{grid-template-columns:1fr}.rule-list{display:flex;flex-wrap:wrap;gap:7px}.list-heading{flex:1 1 100%;padding:0 0 3px}.rule-entry{flex:1 1 145px;width:auto;min-width:0;margin:0;padding:10px}.rule-entry .emote-id{display:none}.rule-entry .rule-position{display:none}.rule-caption small{font-size:11px}.add-rule{width:auto;flex:1 1 145px;margin:0}.list-note{display:none}.fields{grid-template-columns:1fr}.editor-heading{margin-bottom:18px}.rule-editor{padding:15px}.cooldown-panel{padding:14px}.cooldown-input input{width:100px}.emote-page input:not([type=checkbox]){font-size:16px}.permission-setting{gap:10px}.save-bar{gap:10px}.execution-preview{padding:12px}.editor-title p{font-size:11px}}
</style>
