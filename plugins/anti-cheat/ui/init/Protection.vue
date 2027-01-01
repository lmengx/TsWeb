<script setup>
import { UiInitChoices } from '@tsweb/client'
import { computed } from 'vue'
const props = defineProps({ modelValue: null, data: Object, context: Object, disabled: Boolean })
const emit = defineEmits(['update:modelValue','next'])
const cards = computed(() => {
  const pub = props.context.values['base:audience'] === 'public'
  const kind = props.data.initKind
  const name = { item: '物品反作弊', proj: '弹幕反作弊', bugfix: '反恶性 Bug' }[kind]
  const items = kind === 'bugfix' ? ['宝箱修复：防数据包复制 / 溢出', '召唤物限制：防异常数量洪泛', '粒子防线：拦截伪造粒子洪泛与 /lightning'] : [kind === 'item' ? '物品违禁检测' : '弹幕违禁检测']
  const risk = { item: '违规物品传播', proj: '违规弹幕攻击', bugfix: '恶意炸档' }[kind]
  return [{ key: true, title: `开启${name}`, items,
    desc: pub ? '按当前规则启用保护，防止恶意利用' : '按当前规则启用保护，朋友服场景少，可能误伤',
    badge: { text: pub ? '必开' : '不推荐', cls: pub ? 'flow' : 'gray' } },
    { key: false, title: `关闭${name}`, danger: pub, warn: pub,
      desc: pub ? [{ text: '不启用此项保护，存在' }, { text: risk, highlight: true }, { text: '的风险' }] : '维持 TShock 原版行为，游玩更自由' }]
})
</script>
<template><UiInitChoices :model-value="modelValue" :cards="cards" :disabled="disabled" @update:model-value="emit('update:modelValue',$event)" @next="emit('next')" /></template>
