<script setup>
import { UiInitChoices } from '@tsweb/client'
import { computed } from 'vue'
const props = defineProps({ modelValue: null, data: Object, context: Object, disabled: Boolean })
const emit = defineEmits(['update:modelValue', 'next'])
const cards = computed(() => [
  { key: true, title: '开启 SSC · 强制开荒', current: props.data.runtimeEnabled,
    desc: '新玩家从本服的初始装备起步，不能带入其他存档的装备。角色由服务器保存，下次登录同一账号就能接着玩。' },
  { key: false, title: '关闭 SSC · 允许自带装备', current: !props.data.runtimeEnabled,
    desc: '玩家使用本地角色和背包，适合允许自带材料的建筑服。' },
])
</script>
<template>
  <p v-if="data.enabled !== data.runtimeEnabled" class="screen-note">已保存为{{ data.enabled ? '开启' : '关闭' }}，尚未生效。</p>
  <p v-if="data.syncError" role="alert" class="sync-error">{{ data.syncError }}</p>
  <div v-if="context.firstVisit" class="ssc-options">
    <button v-for="card in cards" :key="String(card.key)" class="ssc-option" type="button"
      :disabled="disabled" :aria-pressed="modelValue === card.key" @click="emit('update:modelValue', card.key)">
      <span class="ssc-radio" aria-hidden="true"></span>
      <span><strong>{{ card.title }}</strong><small v-if="card.key">开荒服推荐</small><small v-if="card.current">当前设置</small>
        <span class="ssc-description">{{ card.desc }}</span></span>
    </button>
  </div>
  <UiInitChoices v-else :model-value="modelValue" :cards="cards" :disabled="disabled"
    @update:model-value="emit('update:modelValue', $event)" @next="emit('next')" />
  <p class="screen-note">开启后，已登录的玩家会切换到本服角色，已有角色不会被重置。<br>SSC 不能阻止修改器刷物品。</p>
  <p v-if="context.firstVisit" class="screen-note">以后可以在「服务器管理 → 初始化设置」里修改。</p>
</template>
<style scoped>
.ssc-options { display: grid; gap: 12px; margin: 16px 0; }
.ssc-option { display: flex; gap: 13px; align-items: flex-start; text-align: left; padding: 17px; border-radius: 14px; font: inherit; cursor: pointer; background: transparent; color: var(--text-primary); border: 1px solid var(--border-color, #a1a1b85c); }
.ssc-option:hover, .ssc-option[aria-pressed=true] { border-color: var(--accent-primary); background: rgba(99,102,241,.06); }
.ssc-radio { flex: none; width: 17px; height: 17px; margin-top: 3px; border-radius: 50%; border: 1px solid var(--text-muted); box-sizing: border-box; }
.ssc-option[aria-pressed=true] .ssc-radio { border: 5px solid var(--accent-primary); }
.ssc-option small { display: inline-block; margin-left: 10px; font-size: .75rem; padding: 2px 7px; border-radius: 6px; background: rgba(99,102,241,.09); color: var(--accent-primary); }
.ssc-description { display: block; font-size: .89rem; line-height: 1.65; color: var(--text-secondary); margin-top: 6px; }
.screen-note { font-size: .8rem; color: var(--text-muted); line-height: 1.6; margin: 8px 0; }
.sync-error { color: var(--danger); font-size: .8rem; }
</style>
