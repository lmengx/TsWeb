<script setup>
import { computed } from 'vue'
const props = defineProps({ row: Object, health: Object, maintenance: Boolean, population: Number, connections: Number, archive: String, channels: Number, centerEnabled: Boolean, fallback: Boolean, disabled: Boolean, issue: Object })
defineEmits(['edit'])
const maintenanceEnd = computed(() => props.row.maintenance?.until ? '预计 ' + new Date(props.row.maintenance.until).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) + ' 结束' : '由管理员手动结束')
</script>

<template>
  <button
    type="button"
    class="world-mini world-card"
    :class="{ 'world-ready': health.tone === 'ok', 'world-maintenance': maintenance, 'world-unavailable': !!issue }"
    :data-target="row.id"
    :data-state="health.code"
    :data-tone="health.tone"
    :aria-label="'编辑子服：' + row.name"
    :disabled="disabled"
    @click="$emit('edit')"
  >
    <span class="world-card-heading">
      <svg class="world-glyph" viewBox="0 0 40 44" aria-hidden="true">
        <path fill="currentColor" d="M1 12 20 2l19 10v20L20 42 1 32z" />
        <path fill="#151640" opacity=".3" d="m20 22 19-10v20L20 42z" />
        <path fill="white" opacity=".35" d="M1 12 20 2l19 10-19 10z" />
        <path fill="#151640" opacity=".27" d="m1 21 5 3v-4l4 2v5l5 3v-4l5 3 5-3v-4l4-2v5l5-3v-4l5-3v17L20 42 1 32z" />
        <path fill="white" opacity=".48" d="m8 12 6-3 5 2-6 4zm12 4 5-3 3 2-5 3z" />
      </svg>
      <span class="world-card-identity">
        <strong class="world-name">{{ row.name }}</strong>
        <span v-if="row.entry || fallback" class="world-role-badges">
          <span v-if="row.entry" class="world-badge">默认世界</span>
          <span v-if="fallback" class="world-badge">故障回退</span>
        </span>
      </span>
      <span class="world-mini-status" :data-tone="health.tone">
        <svg v-if="maintenance" viewBox="0 0 24 24" aria-hidden="true">
          <path d="m14 6 4 4m-9 4-5 5 1 1 5-5M14 3a6 6 0 0 0-7 8l6 6a6 6 0 0 0 8-7l-4 4-5-5 4-4Z" />
        </svg>
        <i v-else />
        {{ health.label }}
      </span>
    </span>

    <code class="world-address">{{ row.host }}:{{ row.port }}</code>
    <span class="world-status-area">
      <span v-if="maintenance" class="world-maintenance-notice">
        <span class="maintenance-note-heading">
          <strong>{{ row.maintenance.mode === 'world' ? '前往维护世界' : '暂停新玩家进入' }}</strong>
          <small>{{ maintenanceEnd }}</small>
        </span>
        <span class="maintenance-note-message">{{ row.maintenance.message || '服务器正在维护，请稍后再试。' }}</span>
      </span>
      <span v-else class="world-status-detail">
        {{ health.code === 'ready' ? '入口运行中 · 可信对接已就绪' : health.detail }}
      </span>
    </span>
    <span class="world-population">
      <span>
        <span class="population-value">
          <Transition name="population-change" mode="out-in">
            <span :key="population ?? 'unknown'" class="population-number">{{ population ?? '—' }}</span>
          </Transition>
          <small v-if="population != null">人</small>
        </span>
        <span class="population-label">子服在线</span>
      </span>
      <span>
        <span class="population-value">
          <Transition name="population-change" mode="out-in">
            <span :key="connections ?? 0" class="population-number">{{ connections ?? 0 }}</span>
          </Transition>
          <small>人</small>
        </span>
        <span class="population-label">维度连接</span>
      </span>
    </span>
    <span class="world-policy-tags">
      <span>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3h12l3 3v15H4V3h1Zm3 0v7h8V3M8 21v-7h8v7" /></svg>
        {{ archive || '本地角色存档' }}
      </span>
      <span>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h16v12H9l-5 4V4Zm4 4h8M8 12h5" /></svg>
        {{ channels ? channels + ' 个聊天频道' : '未加入聊天频道' }}
      </span>
    </span>
    <span class="world-card-footer">
      <span class="world-command">/{{ row.command }}</span>
      <span class="world-direct">
        {{ centerEnabled ? (row.allowDirect ? '允许直连' : '仅维度入口') : '沿用本服登录规则' }}
      </span>
      <span class="world-edit-hint">
        管理子服
        <span aria-hidden="true">↗</span>
      </span>
    </span>
    <span v-if="issue?.message && issue.message !== health.detail" class="world-error">{{ issue.message }}</span>
  </button>
</template>

<style scoped>
button.world-card {
  --tone: var(--muted);
  --biome: #776aed;
  display: grid;
  grid-template-columns: 44px minmax(0,1fr) auto;
  align-items: center;
  width: 100%;
  min-width: 0;
  gap: 4px 12px;
  padding: 16px 18px 12px;
  text-align: left;
  font: inherit;
  line-height: 1.5;
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--text);
  border-radius: 12px;
  overflow-wrap: anywhere;
  transition: background .18s, border-color .18s, box-shadow .18s;
}
.world-card:nth-child(4n+2) { --biome: #20a68e; }
.world-card:nth-child(4n+3) { --biome: #db8239; }
.world-card:nth-child(4n) { --biome: #438cdd; }
.world-card[data-tone=ok] { --tone: var(--ok); }
.world-card[data-tone=warn] { --tone: var(--warn); }
.world-card[data-tone=danger] { --tone: var(--danger); }
.world-card.world-maintenance, .world-card.world-unavailable { border-color: color-mix(in srgb,var(--tone) 42%,var(--border)); }
.world-card:enabled:hover, .world-card:focus-visible {
  background: var(--dim-world-hover);
  border-color: color-mix(in srgb,var(--accent) 65%,var(--border));
  box-shadow: 0 4px 14px #3126750e;
}
.world-card-heading { display: contents; }
.world-glyph { grid-area: 1/1/3; width: 42px; color: var(--biome); }
.world-card-identity, .world-role-badges, .world-mini-status, .world-policy-tags, .world-policy-tags > span, .world-card-footer, .world-population {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.world-card-identity { grid-area: 1/2; }
.world-name { font-size: 16px; font-weight: 650; }
.world-badge { color: var(--accent); background: color-mix(in srgb,var(--accent) 9%,var(--surface)); font-size: 10px; border-radius: 5px; padding: 2px 6px; }
.world-mini-status { grid-area: 1/3; justify-self: end; border-radius: 8px; padding: 4px 8px; font-size: 11px; font-weight: 550; color: var(--tone); background: color-mix(in srgb,var(--tone) 9%,var(--surface)); }
.world-mini-status i { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.world-address { grid-area: 2/2; font: 12px var(--mono, monospace); color: var(--muted); }
.world-status-area { grid-area: 3/1/4/-1; color: var(--tone); font-size: 12px; }
.world-ready .world-status-area { display: none; }
.world-maintenance-notice { display: grid; gap: 4px; background: color-mix(in srgb,var(--tone) 6%,transparent); padding: 10px; margin-top: 6px; border-radius: 8px; }
.maintenance-note-heading { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 6px; }
.world-population { grid-area: 4/3; justify-content: flex-end; gap: 18px; padding: 6px 0; }
.world-population > span { display: grid; justify-items: center; }
.population-value { font-size: 18px; font-weight: 600; }
.population-label, .population-value small { color: var(--muted); font-size: 11px; font-weight: 400; }
.population-value small { margin-left: 3px; }
.world-policy-tags { grid-area: 4/1/5/3; font-size: 12px; color: var(--muted); gap: 6px 14px; }
.world-policy-tags svg, .world-mini-status svg { width: 15px; height: 15px; fill: none; stroke: currentColor; stroke-width: 1.6; flex-shrink: 0; }
.world-card-footer { grid-area: 5/1/6/-1; border-top: 1px solid var(--border); padding-top: 10px; font-size: 12px; color: var(--muted); gap: 8px 12px; }
.world-command { font: 12px var(--mono, monospace); color: var(--text); background: var(--input); border-radius: 5px; padding: 3px 7px; }
.world-edit-hint { margin-left: auto; color: var(--accent); }
.world-error { grid-area: 8/1/9/-1; color: var(--danger); }
@container directory (max-width: 440px) {
  button.world-card { padding: 13px; grid-template-columns: 32px minmax(0,1fr); gap: 6px 9px; }
  .world-glyph { width: 32px; }
  .world-mini-status { grid-area: 3/1; grid-column: 1/-1; justify-self: start; margin-top: 4px; }
  .world-status-area { grid-area: 4/1/5/-1; }
  .world-policy-tags { grid-area: 5/1/6/-1; }
  .world-population { grid-area: 6/1/7/-1; justify-content: start; }
  .world-population > span { display: flex; flex-direction: row-reverse; align-items: center; gap: 5px; }
  .world-card-footer { grid-area: 7/1/8/-1; font-size: 11px; gap: 6px; }
}
@media (prefers-reduced-motion: reduce) { button.world-card { transition: none; } }
</style>
