<script setup>
import { computed, ref } from 'vue';
import MarketCoreArt from './MarketCoreArt.vue';
import MarketUpdateButton from './MarketUpdateButton.vue';
import MarketIcon from './MarketIcon.vue';

const props = defineProps({
  plugins: { type: Array, required: true },
  queue: { type: Object, required: true },
  busy: Boolean, canSchedule: Boolean, refreshing: Boolean,
});
defineEmits(['detail', 'update', 'schedule']);
const expanded = defineModel('expanded', { type: Boolean, default: true });
const active = ref('');
const updates = computed(() => props.plugins.filter(p => p.hasUpdate).length);
</script>

<template>
  <section class="market-host" aria-label="宿主与核心组件">
    <button class="market-host-head" :aria-expanded="expanded" @click="expanded = !expanded">
      <strong>核心组件</strong>
      <span v-if="updates" class="market-host-count">{{ updates }} 项可更新</span>
      <span class="fold">{{ expanded ? '收起' : '展开' }} <MarketIcon name="chevron" /></span>
    </button>
    <div v-show="expanded" class="market-host-grid" :class="{ scanning: refreshing }">
      <article v-for="plugin in plugins" :key="plugin.name" class="market-host-card" :data-plugin="plugin.name"
        :class="{ 'is-complete': queue.recentlyCompleted.has(plugin.name) }"
        @pointerenter="active = plugin.name" @pointerleave="active = ''">
        <div class="core-illustration">
          <MarketCoreArt :kind="plugin.name" :class="{ 'is-active': active === plugin.name || queue.taskBlocked(plugin.name) }"/>
        </div>
        <div class="core-copy">
          <button class="market-host-detail" :aria-label="'查看' + plugin.title + '详情'" @click="$emit('detail', plugin.name)">
            {{ plugin.title }}<MarketIcon name="chevron"/>
          </button>
          <div class="core-versions">
            <span>{{ plugin.installedVersion ? 'v' + plugin.installedVersion : plugin.installed ? '已安装' : '未安装' }}</span>
            <span v-if="plugin.hasUpdate" class="core-next">可更新到 v{{ plugin.version }}</span>
          </div>
          <span v-if="plugin.hasUpdate" class="market-release-preview" :title="plugin.releaseNotes">
            {{ plugin.releaseNotes?.trim() || '该版本尚未提供更新说明。' }}
          </span>
          <span v-else class="market-host-desc">{{ plugin.summary || plugin.description || plugin.name }}</span>
        </div>
        <div class="core-control">
          <MarketUpdateButton v-if="plugin.hasUpdate" button-class="market-host-update" :enabled="canSchedule"
            :disabled="busy || plugin.compatible === false || queue.taskBlocked(plugin.name)"
            :label="queue.taskLabel(plugin)" @update="$emit('update', plugin)" @schedule="$emit('schedule', plugin)" />
          <span v-else-if="plugin.installedVersion" class="core-current"><MarketIcon name="check" />已是最新</span>
        </div>
      </article>
    </div>
  </section>
</template>

<style scoped>
.market-host { margin-top: 17px; }
.market-host .market-host-head {
  display: flex; align-items: center; gap: 12px; width: 100%; padding: 3px 0 12px;
  background: transparent; border: 0; font-size: 15px;
}
.market-host .market-host-head:hover:not(:disabled) { background: transparent; }
.market-host-count { font-size: 12px; font-weight: 500; color: var(--accent); }
.fold, .market-host-detail, .core-current { display: inline-flex; align-items: center; gap: 5px; }
.fold { margin-left: auto; font-size: 12px; color: var(--muted); }
.fold svg, .market-host-detail svg { width: 14px; height: 14px; flex: none; }
.fold svg { transform: rotate(90deg); }
[aria-expanded=true] .fold svg { transform: rotate(-90deg); }
.market-host-head:hover .fold { color: var(--accent); }
.market-host-grid { display: grid; grid-auto-columns: minmax(0,1fr); grid-auto-flow: column; gap: 16px; }
.market-host-card {
  --ink: #5531bf; --glow: #9571ff; --ice: #e3dcff; --offset: 0s;
  grid-template-columns: minmax(0,1fr) 34%; position: relative; isolation: isolate;
  display: grid; padding: 17px 0 15px 20px; min-width: 0;
  border: 1px solid color-mix(in srgb, var(--glow) 24%, var(--market-line)); border-radius: 16px;
  background: radial-gradient(ellipse 66% 125% at 88% 68%, color-mix(in srgb,var(--glow) 22%,transparent), transparent),
    linear-gradient(108deg, var(--surface-solid), color-mix(in srgb, var(--glow) 7%, var(--surface-solid)));
  box-shadow: var(--market-shadow);
}
[data-plugin="market"] { --ink: #00666e; --glow: #25bda9; --ice: #adffeb; --offset: -1.6s; }
[data-plugin="web"] { --ink: #2443b7; --glow: #479bfc; --ice: #bceaff; --offset: -3.1s; }
.market-host-card::before {
  content: ""; position: absolute; inset: 0; border-radius: inherit; z-index: -1;
  background-image: radial-gradient(color-mix(in srgb,var(--glow) 30%,transparent) .8px, transparent 1px);
  background-size: 12px 12px; mask-image: linear-gradient(100deg, transparent 40%,#000 96%);
}
.core-illustration { grid-area: 1 / 2 / 3; align-self: center; pointer-events: none; width: 100%; max-width: 144px; justify-self: center; }
.core-copy { min-width: 0; }
.market-host-card .market-host-detail {
  padding: 0; font-size: 17px; font-weight: 650; border: 0; background: transparent; overflow-wrap: anywhere; text-align: left;
}
.market-host-detail::after { content: ""; position: absolute; inset: 0; border-radius: 16px; }
.market-host-detail svg { color: var(--subtle); }
.market-host-card .market-host-detail:hover:not(:disabled) { background: transparent; color: var(--accent); }
.core-versions { display: flex; align-items: center; gap: 3px 10px; flex-wrap: wrap; font-size: 12px; color: var(--muted); margin: 3px 0 5px; overflow-wrap: anywhere; }
.core-next { color: var(--accent); font-weight: 550; }
.market-host-desc, .market-release-preview { display: block; font-size: 12px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.core-control { margin-top: 10px; align-self: end; display: flex; align-items: center; min-height: 32px; }
.core-control :deep(.market-update-group) { z-index: 2; }
.core-current { font-size: 12px; color: var(--ok); }
.core-current svg { width: 15px; height: 15px; }
.market-host-card:hover { border-color: color-mix(in srgb,var(--glow) 70%,var(--border)); }
.market-host-card:has([aria-expanded=true]) { z-index: 3; }
@media(prefers-reduced-motion:no-preference) {
  .market-host-card, .core-illustration, .fold svg { transition: transform .32s ease, border-color .25s, box-shadow .25s; }
  .market-host-card:hover .core-illustration { transform: scale(1.07) translateX(-3px); }
  .market-host-card:hover { box-shadow: 0 6px 20px color-mix(in srgb,var(--glow) 12%,transparent); }
  .scanning .market-host-card::after {
    content: ""; position: absolute; inset: 0; pointer-events: none; border-radius: inherit;
    background: linear-gradient(112deg, transparent 40%,color-mix(in srgb,var(--glow) 21%,transparent) 50%,transparent 60%) 100% 0/300% 100%;
    animation: sweep 1.4s linear infinite;
  }
  @keyframes sweep { to { background-position: 0 0; } }
}
@container market (max-width: 980px) {
  .market-host-grid { gap: 10px; }
  .market-host-card { padding: 14px 0 12px 14px; }
  .market-host-card .market-host-detail { font-size: 15px; }
  .core-versions { font-size: 11px; }
}
@container market (max-width: 755px) {
  .market-host-grid { grid-auto-flow: row; gap: 8px; }
  .market-host-card { grid-template-columns: 74px minmax(0,1fr) auto; padding: 5px 16px 5px 0; align-items: center; gap: 8px; }
  .core-illustration { grid-area: 1 / 1; }
  .core-control { align-self: center; margin: 0; }
  .core-versions { margin: 1px 0; }
  .market-host-desc, .market-release-preview { display: none; }
}
@container market (max-width: 435px) {
  .market-host-card { grid-template-columns: 57px minmax(0,1fr) auto; gap: 5px; padding: 7px 10px 7px 0; }
  .market-host-card .market-host-detail { font-size: 14px; }
  .core-current { font-size: 11px; }
}
</style>
