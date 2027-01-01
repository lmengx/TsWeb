<script setup>
import { UiInitChoices } from '@tsweb/client'
import { computed } from 'vue'
const props = defineProps({ modelValue: null, data: Object, context: Object, disabled: Boolean })
const emit = defineEmits(['update:modelValue','next'])
const cards = computed(() => {
  const pub = props.context.values['base:audience'] === 'public'
  return [{ key: 'auto', title: '自动注册', desc: pub ? '进服即自动注册，适合有管理在线的服务器' : '进服自动注册，免去 TShock 手动注册的门槛', badge: { text: '推荐', cls: 'green' } },
    { key: 'block', title: '阻止注册', desc: pub ? '仅允许已有账号或由其他登录插件接管的玩家' : '新玩家需人工放行，不适合朋友服', badge: { text: pub ? '推荐' : '不推荐', cls: pub ? 'green' : 'gray' } },
    { key: 'default', title: '默认注册', desc: 'TShock 原生行为：玩家须先 /register 注册才能游玩', badge: pub ? { text: '不推荐', cls: 'gray' } : null }]
})
</script>
<template><UiInitChoices :model-value="modelValue" :cards="cards" :disabled="disabled" @update:model-value="emit('update:modelValue',$event)" @next="emit('next')" /></template>
