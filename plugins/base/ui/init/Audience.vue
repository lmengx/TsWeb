<script setup>
import { UiInitChoices } from '@tsweb/client'
defineProps({ modelValue: null, data: Object, context: Object, disabled: Boolean })
const emit = defineEmits(['update:modelValue', 'next'])
const cards = [{ key: 'friends', icon: 'users', title: '熟悉网友服', desc: '朋友与长期玩家的小圈子，宽松、便捷优先' },
  { key: 'public', icon: 'globe', title: '公开服务器', desc: '面向陌生玩家，安全、公平与秩序优先' }]
</script>
<template><UiInitChoices :model-value="modelValue" :cards="cards" :disabled="disabled" @update:model-value="emit('update:modelValue',$event)" @next="emit('next')" /></template>
