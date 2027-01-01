<script setup>
import { onMounted, ref } from 'vue'
import { useHost, UiModal } from '@tsweb/client'
const props = defineProps({ username: { type: String, required: true } })
const emit = defineEmits(['close', 'saved'])
const host = useHost(), record = ref(null), original = ref(null), error = ref(''), busy = ref(false)
const passwordTouched = ref(false)
const clearedFields = ref(new Set())
const fields = [
  { key: 'username', label: '角色名', hint: '记录主键，支持改名；不能留空', max: 32 },
  { key: 'qq', label: 'QQ 号', hint: '5–15 位数字，可清空', max: 15 },
  { key: 'nickname', label: 'QQ 昵称', hint: '清空后显示为空，不再回填缓存昵称', max: 128 },
  { key: 'appId', label: '官方 AppID', hint: '与 OpenID 分别编辑；缺任一项时身份不生效', max: 32 },
  { key: 'openId', label: '官方 OpenID', max: 128 },
  { key: 'uuid', label: 'UUID', max: 128 },
  { key: 'source', label: '绑定来源', max: 128 },
  { key: 'boundAt', label: '绑定时间', hint: 'ISO 时间，如 2026-10-27T12:00:00+08:00；可清空' },
  { key: 'updatedAt', label: '更新时间', hint: 'ISO 时间；保存其他字段不会自动填充此列' },
  { key: 'passwordHash', label: '密码哈希', hint: '只写不回显；留空保持原值，点清除后保存才会清空', max: 128 },
]
async function load() {
  busy.value = true; error.value = ''
  try {
    const result = await host.api('/api/qq-bind/record?' + new URLSearchParams({ username: props.username }))
    original.value = result.record; record.value = { ...result.record, passwordHash: '' }; passwordTouched.value = false; clearedFields.value.clear()
  } catch (err) { error.value = err.message }
  finally { busy.value = false }
}
onMounted(load)
function clear(key) { record.value[key] = ''; clearedFields.value.add(key); if (key === 'passwordHash') passwordTouched.value = true }
function clearAll() { for (const { key } of fields) if (key !== 'username') clear(key) }
async function save() {
  const changes = {}
  for (const { key } of fields) {
    if (key === 'passwordHash' ? passwordTouched.value : clearedFields.value.has(key) || record.value[key] !== original.value[key]) changes[key] = record.value[key]
  }
  if (!Object.keys(changes).length) { error.value = '尚未修改任何字段'; return }
  busy.value = true; error.value = ''
  try {
    const result = await host.api('/api/qq-bind/record', { method: 'POST', json: { username: original.value.username, revision: original.value.revision, changes } })
    emit('saved', result)
  } catch (err) { error.value = err.message }
  finally { busy.value = false }
}
</script>
<template>
  <UiModal title="编辑绑定记录" @close="!busy && emit('close')">
    <p class="qe-intro">修改或清除单个字段后点击保存。身份状态根据 QQ 与完整官方身份自动计算。</p>
    <p v-if="!record && busy" role="status">正在读取记录…</p>
    <form v-if="record" class="qe-form" @submit.prevent="save">
      <fieldset :disabled="busy">
        <div v-for="field in fields" :key="field.key" class="qe-field">
          <label :for="'qe-' + field.key">{{ field.label }}<span v-if="field.key === 'passwordHash'" class="qe-state">{{ passwordTouched ? record.passwordHash ? '待替换' : '待清空' : record.hasPasswordHash ? '已设置' : '未设置' }}</span></label>
          <div class="qe-input">
            <input :id="'qe-' + field.key" v-model="record[field.key]" :type="field.key === 'passwordHash' ? 'password' : 'text'" :maxlength="field.max" :required="field.key === 'username'" :autocomplete="field.key === 'passwordHash' ? 'new-password' : 'off'" :aria-describedby="field.hint ? 'qe-hint-' + field.key : undefined" @input="field.key === 'passwordHash' && (passwordTouched = true)" />
            <button v-if="field.key !== 'username'" type="button" :aria-label="'清除' + field.label" @click="clear(field.key)">清除</button>
          </div>
          <small v-if="field.hint" :id="'qe-hint-' + field.key">{{ field.hint }}</small>
        </div>
      </fieldset>
      <p v-if="error" class="qe-error" role="alert">{{ error }}</p>
      <footer class="qe-footer"><button type="button" class="qe-clear" :disabled="busy" @click="clearAll">清除全部可空字段</button><span></span><button type="button" :disabled="busy" @click="emit('close')">取消</button><button type="submit" class="primary" :disabled="busy">{{ busy ? '保存中…' : '保存修改' }}</button></footer>
    </form>
    <template v-else-if="error"><p class="qe-error" role="alert">{{ error }}</p><button type="button" @click="load">重试</button></template>
  </UiModal>
</template>
<style scoped>
.qe-intro{color:var(--muted);font-size:12px;line-height:1.7;margin:0 0 16px}.qe-form fieldset{border:0;padding:0;margin:0;display:grid;grid-template-columns:1fr 1fr;gap:14px 16px;min-width:0}.qe-field{min-width:0}.qe-field label{display:flex;align-items:center;gap:8px;font-size:12px;margin-bottom:6px}.qe-input{display:flex;gap:6px}.qe-input input{min-width:0;width:100%;border:1px solid var(--border);border-radius:6px;padding:8px 9px;background:var(--input);color:var(--text);font-family:var(--mono);font-size:12px}.qe-input button{flex-shrink:0;font-size:11px;padding:5px 8px}.qe-field small{display:block;color:var(--muted);font-size:11px;line-height:1.6;margin-top:5px}.qe-state{font-size:10px;color:var(--muted)}.qe-footer{display:flex;gap:8px;align-items:center;margin-top:20px;padding-top:14px;border-top:1px solid var(--border)}.qe-footer span{flex:1}.qe-clear,.qe-error{color:var(--danger)}.qe-error{font-size:12px;line-height:1.6}@media(max-width:580px){.qe-form fieldset{grid-template-columns:1fr}.qe-footer{flex-wrap:wrap}.qe-clear{flex-basis:100%;text-align:left}}
</style>
