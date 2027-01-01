<script setup>
import { ref, onMounted, onUnmounted, nextTick } from "vue";
import NavIcon from "./NavIcon.vue";
const props = defineProps({ server: Object, draft: Object, mode: String, saving: Boolean, error: String });
const emit = defineEmits(["close", "save"]);
const panel = ref(null), visible = ref(false);
let previous, backdropPressed = false;
function close() { if (!props.saving) emit("close"); }
function focus() { panel.value?.querySelector("input")?.focus({ preventScroll: true }); }
function key(event) {
  if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); close(); }
  if (event.key !== "Tab") return;
  const nodes = [...panel.value.querySelectorAll("button,input,textarea")].filter(node => !node.matches(":disabled"));
  const first = nodes[0], last = nodes.at(-1);
  if (!nodes.length) { event.preventDefault(); return; }
  if (event.shiftKey && (document.activeElement === first || !panel.value.contains(document.activeElement))) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && (document.activeElement === last || !panel.value.contains(document.activeElement))) { event.preventDefault(); first.focus(); }
}
onMounted(() => { previous = document.activeElement; document.addEventListener("keydown", key, true); nextTick(focus); });
onUnmounted(() => { document.removeEventListener("keydown", key, true); nextTick(() => previous?.isConnected && previous.focus({ preventScroll: true })); });
defineExpose({ focus });
</script>
<template>
  <Teleport to="#tsweb-overlays">
    <div class="server-editor-backdrop" @pointerdown="backdropPressed = $event.target === $event.currentTarget && $event.button === 0" @pointercancel="backdropPressed = false" @click.self="backdropPressed && close()">
      <section ref="panel" class="server-editor-modal" role="dialog" aria-modal="true" :aria-label="mode === 'rename' ? '重命名服务器' : '编辑连接信息'" :aria-busy="saving">
        <header class="server-editor-header">
          <div class="server-editor-symbol"><NavIcon name="server" /></div>
          <div><h3>{{ mode === 'rename' ? '重命名服务器' : '编辑连接信息' }}</h3><p>{{ server.name || server.host }} <span>· {{ server.connected ? '在线' : '离线' }}</span></p></div>
          <button type="button" class="connection-icon-button" aria-label="关闭连接编辑" :disabled="saving" @click="close"><NavIcon name="close" /></button>
        </header>
        <form class="detail-editor" @submit.prevent="emit('save')">
          <div class="server-editor-body">
            <fieldset :disabled="saving">
              <label>服务器名称<input v-model="draft.name" required maxlength="100" autocomplete="off" /></label>
              <template v-if="mode !== 'rename'">
                <div class="connection-fields"><label>主机地址<input v-model="draft.host" required placeholder="127.0.0.1 或域名" spellcheck="false" autocomplete="off" /></label><label>REST 端口<input v-model.number="draft.port" required type="number" min="1" max="65535" inputmode="numeric" /></label></div>
                <label>API Key <span class="connection-field-meta">{{ server.hasToken ? '已配置' : '未配置' }}</span><div class="connection-secret-field"><input v-model="draft.token" :type="visible ? 'text' : 'password'" autocomplete="new-password" placeholder="留空，保留现有密钥" /><button type="button" :aria-label="visible ? '隐藏密钥' : '显示密钥'" @click="visible = !visible">{{ visible ? '隐藏' : '显示' }}</button></div><small>仅在需要更换密钥时填写。</small></label>
                <label>备注 <span class="connection-optional">选填</span><textarea v-model="draft.note" rows="2" maxlength="300" placeholder="记录用途、世界或维护说明" /></label>
                <label class="connection-enable-row"><span>启用服务器<small>启用后，按现有连接配置工作。</small></span><input v-model="draft.enabled" type="checkbox" role="switch" aria-label="启用服务器" /></label>
              </template>
            </fieldset>
            <p v-if="error" class="server-editor-error" role="alert">{{ error }}</p>
          </div>
          <footer class="server-editor-footer"><span>{{ mode === 'rename' ? '名称会同步到服务器卡片' : '修改连接参数后将重新连接' }}</span><button type="button" :disabled="saving" aria-label="取消编辑" @click="close">取消</button><button type="submit" class="primary" :disabled="saving">{{ saving ? '保存中…' : '保存修改' }}</button></footer>
        </form>
      </section>
    </div>
  </Teleport>
</template>
<style scoped>
.server-editor-backdrop { position:fixed;inset:0;z-index:10008;display:flex;align-items:center;justify-content:center;padding:24px;background:#03071299;backdrop-filter:blur(9px); }
.server-editor-modal { width:540px;max-width:100%;max-height:calc(100dvh - 48px);border-radius:20px;background:var(--surface-solid);border:1px solid var(--border);box-shadow:var(--shadow-lg);overflow:hidden;display:flex;flex-direction:column;animation:server-editor-in .2s ease-out; }
.server-editor-header { padding:24px 24px 20px;display:flex;align-items:center;gap:13px;border-bottom:1px solid var(--border-light);flex-shrink:0; }
.server-editor-symbol { width:44px;height:44px;border:1px solid color-mix(in srgb,var(--accent) 22%,var(--border));background:var(--bg-hover);border-radius:13px;display:grid;place-items:center;color:var(--accent);flex:none; }
.server-editor-header > div:nth-child(2) { flex:1;min-width:0; }
.server-editor-header h3 { margin:0;font-size:19px;letter-spacing:-.4px;font-weight:600; }
.server-editor-header p { margin:4px 0 0;color:var(--muted);font-size:12px;overflow-wrap:anywhere; }
.server-editor-header p span { color:var(--subtle); }
.connection-icon-button { width:36px;height:36px;padding:8px;display:inline-grid;place-items:center;flex:none;background:transparent;border-color:transparent;color:var(--muted);align-self:flex-start; }
.detail-editor { display:flex;flex-direction:column;min-height:0;margin:0; }
.server-editor-body { padding:23px 24px;overflow-y:auto;min-height:0; }
fieldset { padding:0;margin:0;border:0;display:grid;gap:20px;min-width:0; }
.server-editor-modal label { font-size:12px;font-weight:500;display:block;min-width:0;margin:0;color:var(--text); }
input:not([type=checkbox]),textarea { box-sizing:border-box;margin:8px 0 0;width:100%;font-size:14px;line-height:1.5;padding:11px 12px;border-radius:10px;background:var(--input);border:1px solid var(--border);color:var(--text);box-shadow:none; }
textarea { resize:vertical;min-height:75px;max-height:170px;font-family:inherit; }
small { display:block;margin-top:7px;color:var(--subtle);font-size:11px;font-weight:400; }
.connection-fields { display:grid;grid-template-columns:minmax(0,1fr) 120px;gap:14px; }
.connection-field-meta { float:right;color:var(--ok);font-size:11px;font-weight:400; }
.connection-optional { color:var(--subtle);font-size:11px;font-weight:400;margin-left:4px; }
.connection-secret-field { position:relative; }
.connection-secret-field input { padding-right:65px;font-family:var(--mono); }
.connection-secret-field button { position:absolute;right:6px;top:12px;width:46px;height:34px;padding:5px;border:0;background:transparent;font-size:11px;color:var(--muted); }
.server-editor-modal .connection-enable-row { display:flex;justify-content:space-between;align-items:center;min-height:60px;padding-top:16px;border-top:1px solid var(--border-light);gap:16px;cursor:pointer; }
.connection-enable-row > span { flex:1;min-width:0; }
.connection-enable-row small { margin-top:4px; }
.connection-enable-row input[type=checkbox] { appearance:none;box-sizing:border-box;width:40px;height:24px;min-height:0;margin:0;padding:0;border:0;border-radius:20px;background:var(--subtle);box-shadow:none;flex:0 0 40px;position:relative;cursor:pointer;transition:background-color .18s; }
.connection-enable-row input[type=checkbox]:after { content:'';position:absolute;width:18px;height:18px;left:3px;top:3px;background:#fff;border-radius:50%;transition:transform .18s; }
.connection-enable-row input[type=checkbox]:checked { background:var(--primary); }
.connection-enable-row input[type=checkbox]:checked:after { transform:translateX(16px); }
.connection-enable-row input[type=checkbox]:disabled { opacity:.45;cursor:not-allowed; }
.server-editor-error { font-size:12px;color:var(--danger);margin:15px 0 0; }
.server-editor-footer { padding:17px 24px;display:flex;align-items:center;gap:9px;border-top:1px solid var(--border-light);background:var(--surface-raised);flex-shrink:0; }
.server-editor-footer > span { margin-right:auto;font-size:11px;color:var(--subtle); }
.server-editor-footer button { font-size:12px;padding:9px 16px;white-space:nowrap; }
@keyframes server-editor-in { from { opacity:0;transform:translateY(10px) scale(.985); } to { opacity:1;transform:none; } }
@media(max-width:600px) {
 .server-editor-backdrop { padding:12px; }
 .server-editor-modal { border-radius:16px;max-height:calc(100dvh - 24px); }
 .server-editor-header { padding:18px 16px;gap:10px; }
 .server-editor-header h3 { font-size:17px; }
 .server-editor-symbol { width:37px;height:37px;border-radius:11px; }
 .server-editor-body { padding:20px 16px; }
 fieldset { gap:17px; }
 .connection-fields { grid-template-columns:minmax(0,1fr) 91px;gap:10px; }
 .server-editor-footer { padding:15px 16px;flex-wrap:wrap; }
 .server-editor-footer > span { flex-basis:100%;margin-bottom:3px; }
 .server-editor-footer button:first-of-type { margin-left:auto; }
 input:not([type=checkbox]),textarea { font-size:16px; }
}
@media(pointer:coarse) { .server-editor-footer button,.connection-icon-button { min-height:44px;min-width:44px; } }
@media(prefers-reduced-motion:reduce) { .server-editor-modal { animation:none; }.connection-enable-row input[type=checkbox],.connection-enable-row input[type=checkbox]:after { transition:none; } }
</style>
