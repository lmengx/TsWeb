<script setup>
import { computed, ref } from "vue";
import ActionLabel from "./ActionLabel.vue";
import ActionPicker from "./ActionPicker.vue";
import Icon from "./Icon.js";
import MethodOptions from "./MethodOptions.vue";
import {
  actionError,
  methodFields,
} from "./rules.js";

const props = defineProps({
  settings: { type: Object, required: true },
  server: String,
});
const emit = defineEmits(["apply"]);
const dialog = ref(null);
const draft = ref(null);
const limits = [1000, 5000, 10000, 20000];
function show() {
  draft.value = { limit: props.settings.damageLimit, ...props.settings.damage };
  dialog.value.showModal();
}
defineExpose({ show });
function close() {
  dialog.value.close();
  draft.value = null;
}
function choose(action, duration) {
  draft.value.action = action;
  if (duration !== undefined) draft.value.duration = duration;
}
const error = computed(() => {
  const d = draft.value;
  if (!d) return "";
  if (!Number.isInteger(d.limit) || d.limit < 0 || d.limit > 2147483647)
    return "上限须为 0 至 2147483647 的整数";
  if (
    d.action === "触发命令" &&
    d.command.trim() &&
    !d.command.trim().startsWith("/")
  )
    return "命令须以 / 开头";
  return actionError(d);
});
function apply() {
  if (error.value) return;
  emit("apply", {
    damageLimit: draft.value.limit,
    damage: methodFields(draft.value),
  });
  close();
}
</script>
<template>
  <dialog
    ref="dialog"
    class="damage-dialog"
    aria-labelledby="damage-title"
    @cancel.prevent="close"
    @click.self="close"
  >
    <div v-if="draft" class="modal">
      <div class="panel-title">
        <Icon name="shieldBolt" />
        <h2 id="damage-title">异常伤害设置</h2>
        <span class="spacer" />
        <button type="button" class="square" @click="close" aria-label="关闭">
          <Icon name="close" />
        </button>
      </div>
      <form novalidate @submit.prevent="apply">
        <p class="damage-scope">
          {{ server }} · 全局规则，先于各方案检测{{
            settings.enabled ? "" : "（检测已暂停）"
          }}
        </p>
        <label class="proj-damage"
          >伤害上限
          <input
            v-model.number="draft.limit"
            type="number"
            min="0"
            max="2147483647"
            step="1"
            inputmode="numeric"
          />
        </label>
        <div class="limit-options" role="group" aria-label="常用伤害上限">
          <button
            v-for="n in limits"
            :key="n"
            type="button"
            :aria-pressed="draft.limit === n"
            @click="draft.limit = n"
          >
            {{ n }}
          </button>
        </div>
        <label
          >处理方式<ActionPicker
            :row="draft"
            label="异常伤害处理方式"
            @choose="choose"
        /></label>
        <MethodOptions
          :action="draft.action"
          v-model:duration="draft.duration"
          v-model:command="draft.command"
        />
        <p class="damage-summary" v-if="!error">
          伤害大于 <b>{{ draft.limit }}</b> 或小于 <b>−10</b> 时，拦截弹幕并<template v-if="draft.action === '记录'">记录，不处罚玩家</template><ActionLabel v-else :row="draft"/>。命中后跳过方案检查。<template v-if="draft.limit === 0"
            >所有正伤害都会触发。</template
          ><template v-else-if="draft.limit >= 32767"
            >当前协议下，正伤害不会超过此上限。</template
          >
        </p>
        <p v-else class="damage-error" role="alert">{{ error }}</p>
        <div class="form-end">
          <span class="spacer" /><button
            type="button"
            class="plain"
            @click="close"
          >
            取消
          </button>
          <button type="submit" class="primary" :disabled="!!error">
            确认修改
          </button>
        </div>
      </form>
    </div>
  </dialog>
</template>
