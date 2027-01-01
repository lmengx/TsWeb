<script setup>
import { ref } from 'vue'
import { useHost } from '@tsweb/client'
const host = useHost(), emit = defineEmits(['changed'])
defineProps({ bans: { type: Array, default: () => [] } })
const confirmation = ref(''), busy = ref(false), error = ref('')
async function unban(id) {
  busy.value = true; error.value = ''
  try { await host.api('/api/dimensions/player-sessions/unban', { method: 'POST', json: { id, confirmed: true } }); confirmation.value = ''; emit('changed') }
  catch (failure) { error.value = failure.message }
  finally { busy.value = false }
}
</script>
<template>
  <details v-if="bans.length" class="ingress-bans">
    <summary>维度入口封禁（{{ bans.length }}）</summary>
    <p>只作用于维度入口，独立于各游戏服封禁。解除后不会自动让已断开的玩家重新连接。</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <div v-for="ban in bans" :key="ban.id" class="ingress-ban">
      <span>{{ ban.kind.toUpperCase() }}：{{ ban.value }} — {{ ban.reason }}</span>
      <button v-if="host.canAction('dimensions.player-sessions.unban') && confirmation !== ban.id" :disabled="busy" @click="confirmation = ban.id">解除入口封禁</button>
      <template v-else-if="confirmation === ban.id"><button :disabled="busy" @click="unban(ban.id)">确认解除</button><button :disabled="busy" @click="confirmation = ''">取消</button></template>
    </div>
  </details>
</template>
<style scoped>
.ingress-bans { border: 1px solid var(--border-color); border-radius: 10px; padding: 12px 16px; margin-bottom: 16px; color: var(--text-primary); font-size: 13px; }
summary { cursor: pointer; font-weight: 600; }.ingress-bans p { color: var(--text-muted); line-height: 1.6; }
.ingress-ban { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 8px 0; }.ingress-ban span { flex: 1 1 200px; overflow-wrap: anywhere; }
button { padding: 7px 10px; border-radius: 6px; border: 1px solid var(--border-color); background: var(--bg-secondary); color: var(--text-primary); cursor: pointer; }
</style>
