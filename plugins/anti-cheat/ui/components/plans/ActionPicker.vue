<script setup>
import { computed, inject } from "vue";
import Icon from "./Icon.js";
import { actionText } from "./rules.js";
import { validBanDuration } from "../../utils/banDuration.js";
const policies = inject("ac-penalties", null);
const props = defineProps({
  row: { type: Object, required: true },
  label: { type: String, default: "处理方式" },
  keep: Boolean,
});
const policy = computed(() =>
  policies?.value.find((p) => p.key === props.row.action),
);
const emit = defineEmits(["choose"]);
const times = [60, 1440, 4320, 10080, 43200, 0];
const durations = computed(() => {
  const { action, duration } = props.row;
  if (
    action !== "封禁" ||
    !validBanDuration(duration) ||
    times.includes(duration)
  )
    return times;
  return [duration, ...times];
});
const selected = computed(() =>
  props.row.action === "封禁" && validBanDuration(props.row.duration)
    ? "ban-" + props.row.duration
    : props.row.action,
);
function change(event) {
  const v = event.target.value;
  event.target.value = selected.value;
  if (v.startsWith("ban-")) emit("choose", "封禁", Number(v.slice(4)));
  else emit("choose", v);
}
</script>
<template>
  <select
    :value="selected"
    :aria-label="label"
    :data-action="row.action"
    :style="policy?.style"
    :class="{ 'ac-tier-select': policy }"
    :title="
      policy
        ? policy.name + ' · ' + policy.hint
        : row.command || actionText(row)
    "
    @change="change"
  >
    <component :is="'button'" type="button" v-if="policy" class="ac-chosen">
      <Icon :name="policy.icon" /><span>{{ policy.name }}</span>
    </component>
    <option v-if="keep" value="">保持原值</option>
    <optgroup v-if="policies?.length" label="分级处罚">
      <option
        v-for="p in policies"
        :key="p.key"
        :value="p.key"
        :title="p.hint"
        :style="p.style"
      >
        <span class="ac-mark-label"><Icon :name="p.icon" />{{ p.name }}</span>
      </option>
    </optgroup>
    <option value="记录">记录</option>
    <option value="踢出">踢出</option>
    <option value="触发命令">触发命令</option>
    <option
      v-for="minutes in durations"
      :key="minutes"
      :value="'ban-' + minutes"
    >
      {{ actionText({ action: "封禁", duration: minutes }) }}
    </option>
    <option value="封禁">编辑封禁时长…</option>
  </select>
</template>
