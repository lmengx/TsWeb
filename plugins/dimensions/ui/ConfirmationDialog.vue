<script setup>
import DimensionSelect from './DimensionSelect.vue'
import { computed, ref, watch, onUnmounted } from 'vue'
import { UiModal } from '@tsweb/client'
const props = defineProps({ confirmation: Object })
const emit = defineEmits(['cancel', 'confirm'])
const remaining = ref(0)
const isStop = computed(() => props.confirmation?.stopsProxy || (props.confirmation?.type === 'process' && props.confirmation?.action === 'stop'))
const confirmLabel = computed(() => props.confirmation?.stopsProxy ? '确认停用并移除' : isStop.value ? '确认停止' : '确认')
let deadline = 0, timer
function tick() { remaining.value = Math.max(0, Math.ceil((deadline - Date.now()) / 1000)); if (!remaining.value) clearInterval(timer) }
watch(() => props.confirmation, () => {
  clearInterval(timer)
  deadline = isStop.value ? Date.now() + 3000 : 0
  tick()
  if (remaining.value) timer = setInterval(tick, 100)
}, { immediate: true })
function confirm() { if (isStop.value && Date.now() < deadline) return; emit('confirm') }
onUnmounted(() => clearInterval(timer))
</script>
<template>
  <UiModal :title="confirmation.title" @close="$emit('cancel')"><div class="dimensions-confirm"><p>{{ confirmation.text }}</p><div v-if="confirmation.type === 'maintenance'" class="maintenance-choices"><label v-for="row in confirmation.rows" :key="row.targetId">{{ row.name }} · {{ row.count }} 个中转玩家<DimensionSelect v-model="row.destinationId" :data-maintenance-destination="row.targetId"><option value="maintenance">维护世界（维护结束自动返回）</option><option v-for="target in row.destinations" :key="target.id" :value="target.id">转移到 {{ target.name }}</option><option value="keep">保留在线，仅限制后续进入</option></DimensionSelect></label></div><div class="modal-actions"><button type="button" @click="$emit('cancel')">取消</button><button type="button" class="confirm-primary" data-action="confirm" :disabled="remaining > 0" @click="confirm">{{ remaining > 0 ? `${confirmLabel}（${remaining} 秒）` : confirmLabel }}</button></div></div></UiModal>
</template>
<style scoped>
.maintenance-choices{display:grid;gap:16px;margin-top:20px}.maintenance-choices label{display:grid;gap:8px;font-size:13px;color:var(--text)}.maintenance-choices select{width:100%;min-width:0;box-sizing:border-box;padding:10px;border:1px solid var(--border);border-radius:8px;color:var(--text);background:var(--input);font:inherit}
.dimensions-confirm p{font-size:13px;color:var(--muted);line-height:1.9;margin:0}.modal-actions{display:flex;justify-content:flex-end;gap:10px;margin-top:22px}.modal-actions button{font:inherit;font-size:12px;color:var(--text);background:var(--surface-raised);border:1px solid var(--border);border-radius:8px;padding:9px 13px;cursor:pointer}.modal-actions button.confirm-primary{background:var(--primary);color:#fff;border-color:transparent;min-width:118px}.modal-actions button:disabled{opacity:.45;cursor:not-allowed}.modal-actions button:focus-visible{outline:2px solid var(--accent);outline-offset:3px}

.dimension-select{min-width:0}
</style>
