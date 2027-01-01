<script setup>
import { ref, computed, onMounted, onUnmounted, watch } from 'vue'
const props = defineProps({ targetId: String, request: Function, embedded: Boolean, active: { type: Boolean, default: true } })
const emit = defineEmits(['dirty'])
const form = ref(null), baseline = ref(''), busy = ref(false), error = ref(''), message = ref('')
const fields = ref(null)
let alive = true
const dirty = computed(() => !!form.value && JSON.stringify(form.value) !== baseline.value)
watch(dirty, value => emit('dirty', value))
async function load() {
  busy.value = true; error.value = ''; message.value = ''
  try { const data = await props.request('admission?targetId=' + encodeURIComponent(props.targetId)); if (alive) { form.value = { revision: data.revision, maxSlots: data.maxSlots, reservedSlots: data.reservedSlots, serverFullReason: data.serverFullReason }; baseline.value = JSON.stringify(form.value) } }
  catch (err) { if (alive) error.value = err.message }
  finally { if (alive) busy.value = false }
}
async function save() {
  if (busy.value || !dirty.value) return
  const invalid = [...(fields.value?.querySelectorAll('input') || [])].find(input => !input.checkValidity())
  if (invalid) { invalid.reportValidity(); return }
  busy.value = true; error.value = ''; message.value = ''
  try {
    const data = await props.request('admission', { method: 'POST', json: { targetId: props.targetId, ...form.value } })
    if (!alive) return
    form.value = { revision: data.revision, maxSlots: data.maxSlots, reservedSlots: data.reservedSlots, serverFullReason: data.serverFullReason }; baseline.value = JSON.stringify(form.value)
    message.value = data.effective?.maxSlots === data.maxSlots && data.effective?.reservedSlots === data.reservedSlots && data.effective?.serverFullReason === data.serverFullReason ? '已写入 config.json 并应用到子服' : '已写入文件；运行值尚未一致，请检查子服状态'
  } catch (err) { if (alive) error.value = err.message }
  finally { if (alive) busy.value = false }
}
function key(event) { if (event.target.tagName === 'INPUT') { event.preventDefault(); save() } }
defineExpose({ save, load, dirty, busy })
onMounted(load); onUnmounted(() => { alive = false; emit('dirty', false) })
</script>
<template>
  <section class="admission-editor" :class="{ embedded }" @keydown.enter="key">
    <div class="admission-title"><div><h3>子服人数上限</h3><p>影响真实进服，与默认世界的分流阈值独立。保留位权限遵循 TShock 规则。</p></div><button v-if="embedded" type="button" class="admission-refresh" :disabled="busy" @click="load">{{ busy ? '读取中…' : '重新读取' }}</button></div>
    <p v-if="error" class="error" role="alert">{{ error }}</p><p v-if="message" role="status">{{ message }}</p>
    <div v-if="form" ref="fields" class="admission-fields"><label>普通人数上限 · MaxSlots<input v-model.number="form.maxSlots" data-field="maxSlots" :disabled="busy || !active" type="number" min="1" max="255" required /></label><label>额外保留位 · ReservedSlots<input v-model.number="form.reservedSlots" data-field="reservedSlots" :disabled="busy || !active" type="number" min="0" max="255" required /></label><label class="full">满员提示 · ServerFullReason<input v-model="form.serverFullReason" data-field="serverFullReason" :disabled="busy || !active" maxlength="500" /></label></div>
    <div v-if="!embedded" class="admission-actions"><button type="button" :disabled="busy" @click="load">{{ busy ? '正在读取 / 保存…' : '重新读取人数策略' }}</button><button v-if="form" type="button" :disabled="busy || !dirty" @click="save">保存人数策略到子服</button></div>
    <p v-if="busy && !form" role="status">正在读取子服配置…</p>
  </section>
</template>
<style scoped>
.admission-editor.embedded{border:1px solid var(--border);border-radius:11px;padding:21px 22px;margin:0;background:var(--surface)}.admission-title{display:flex;justify-content:space-between;gap:12px;align-items:flex-start}.embedded h3{font-size:13px}.embedded p{font-size:11px}.embedded label{font-size:11px}.embedded input{font-size:12px}.embedded .admission-refresh{padding:5px 0;border:0;background:transparent;font-size:10px;color:var(--accent);white-space:nowrap}
.admission-editor{border-top:1px solid var(--border);padding-top:18px;margin-top:22px}h3{font-size:14px;margin:0 0 9px}p{color:var(--muted);line-height:1.8;font-size:12px;margin:0 0 18px}.error{color:var(--danger)}.admission-fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}label{display:flex;flex-direction:column;gap:9px;color:var(--muted);font-size:12px;min-width:0}.full{grid-column:1/-1}input{box-sizing:border-box;width:100%;min-width:0;padding:11px 12px;border:1px solid var(--border);border-radius:8px;background:var(--input);color:var(--text);font:inherit}.admission-actions{display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap;margin-top:16px}button{font:inherit;font-size:12px;padding:9px 13px;border:1px solid var(--border);border-radius:7px;background:var(--surface-raised);color:var(--text);cursor:pointer}button:disabled{opacity:.45;cursor:not-allowed}@media(max-width:600px){.admission-fields{grid-template-columns:1fr}}
</style>
