<script setup>
import DimensionIcon from './DimensionIcon.vue'
import { computed } from 'vue'
const props = defineProps({ config: Object, sessions: Array, disabled: Boolean })
defineEmits(['settings'])
const city = computed(() => props.config.identity.mainCity)
const active = computed(() => props.config.identity.enabled && city.value.enabled)
const world = computed(() => city.value.virtual ? '独立虚拟主城' : props.config.targets.find(t => t.id === city.value.targetId)?.name || '未选择主城服务器')
const visitors = computed(() => props.sessions?.filter(s => s.mainCity).length || 0)
</script>
<template>
  <section class="main-city-card" aria-label="主城世界" :data-active="active">
    <div class="service-title">
      <DimensionIcon name="home" />
      <h3>主城</h3>
      <span class="service-state" :data-live="active">
        {{ active ? '已启用' : city.enabled ? '未生效' : '未启用' }}
      </span>
    </div>
    <p>
      {{
        !config.identity.enabled
          ? '需要先启用中心账号'
          : active
            ? visitors + ' 人停留 · ' + (config.identity.unverifiedChat ? '访客已接入聊天互通' : '访客聊天互通已关闭')
            : '配置主城世界、访客权限和聊天互通'
      }}
    </p>
    <footer>
      <span>{{ active ? world : '注册与登录接待' }}</span>
      <button type="button" data-action="main-city-settings" :disabled="disabled" @click="$emit('settings')">
        主城设置
        <DimensionIcon name="next" />
      </button>
    </footer>
  </section>
</template>
