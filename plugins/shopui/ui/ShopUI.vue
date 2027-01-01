<script setup>
import { onMounted, onUnmounted, ref, watch, nextTick } from 'vue';
import { useHost } from '@tsweb/client';
import { mountEditor } from './editor.js';
import { fromGame, toGame } from './adapter.js';
import './editor.css';
const host = useHost(), root = ref(null), loading = ref(true), error = ref('');
let cleanup, request, generation = 0, alive = true;
const bosses = [['downedSlimeKing','史莱姆王'],['downedBoss1','克苏鲁之眼'],['downedQueenBee','蜂王'],['downedBoss3','骷髅王'],['downedMechBoss1','毁灭者'],['downedMechBoss2','双子魔眼'],['downedMechBoss3','机械骷髅王'],['downedPlantBoss','世纪之花'],['downedGolemBoss','石巨人'],['downedFishron','猪龙鱼公爵'],['downedMoonlord','月亮领主'],['downedQueenSlime','史莱姆皇后'],['downedEmpressOfLight','光之女皇'],['downedDeerclops','独眼巨鹿'],['hardMode','困难模式']];
async function load() {
  const current = ++generation, serverId = host.state.serverId;
  request?.abort(); cleanup?.(); cleanup = null; loading.value = true; error.value = '';
  if (!serverId) { loading.value = false; error.value = '请先选择服务器'; return; }
  const controller = request = new AbortController();
  try {
    const [snapshot, dictionary] = await Promise.all([
      host.api('/api/shopui/config', { headers: { 'x-server-id': serverId }, signal: controller.signal }),
      fetch('/plugins/data-items/client/ID.json', { signal: controller.signal }).then(r => { if (!r.ok) throw new Error('物品字典加载失败'); return r.json(); }),
    ]);
    if (!alive || current !== generation) return;
    const catalog = dictionary.list.map(i => ({ itemId: i.id, name: i.chinese || i.english || i.internal, price: 100, stack: 1, condition: { type: 'always' } }));
    loading.value = false; await nextTick();
    if (!alive || current !== generation || controller.signal.aborted) return;
    cleanup = mountEditor(root.value, { catalog, bosses }, { config: fromGame(snapshot.config, catalog), revision: snapshot.revision },
      (config, expectedRevision) => host.api('/api/shopui/config', { method: 'POST', headers: { 'x-server-id': serverId }, json: { config: toGame(config), expectedRevision }, signal: controller.signal }),
      `tsweb-shopui-${host.state.user?.username || 'current'}-${serverId}`);
  } catch (err) { if (alive && current === generation && !controller.signal.aborted) { loading.value = false; error.value = err.message; } }
}
onMounted(load);
watch(() => host.state.serverId, load);
onUnmounted(() => { alive = false; generation++; request?.abort(); cleanup?.(); });
</script>
<template>
  <section class="shopui-page">
    <p v-if="loading" role="status">正在读取游戏服商店配置…</p>
    <div v-if="error" class="shopui-load-error" role="alert"><p>{{ error }}</p><button @click="load">重新读取</button></div>
    <div ref="root" class="shopui-root theme-canvas" :hidden="loading || !!error"></div>
  </section>
</template>
<style scoped>
.shopui-page { min-width: 0; }.shopui-load-error { padding: 24px; border: 1px solid var(--danger, #d46a6a); border-radius: 12px; }
</style>
