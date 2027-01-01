<script setup>
import { computed, inject } from "vue";
import Icon from "./Icon.js";
import { actionText } from "./rules.js";

const props = defineProps({ row: { type: Object, required: true } });
const policies = inject("ac-penalties", null);
const policy = computed(() =>
  policies?.value.find((p) => p.key === props.row.action),
);
</script>
<template>
  <span
    v-if="policy"
    class="ac-mark-label"
    :style="policy.style"
    :title="policy.name + ' · ' + policy.hint"
    ><Icon :name="policy.icon" />{{ policy.name }}</span
  >
  <template v-else>{{ actionText(row) }}</template>
</template>
