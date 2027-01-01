<script setup>
import { UiInitChoices } from '@tsweb/client'
import { computed } from 'vue'
const props = defineProps({ modelValue: null, data: Object, context: Object, disabled: Boolean })
const emit = defineEmits(['update:modelValue','next'])
const cards = computed(() => [{ key: true, title: '启用已有账号密码验证', desc: '已有账号需要验证角色密码，保留管理员设置的提示文本。', current: props.data.enabled === true, badge: { text: '推荐', cls: 'green' } },
  { key: false, title: '关闭已有账号密码验证', desc: '关闭本插件的已有账号密码验证。', current: props.data.enabled === false }])
</script>
<template><UiInitChoices :model-value="modelValue" :cards="cards" :disabled="disabled" @update:model-value="emit('update:modelValue',$event)" @next="emit('next')" /></template>
