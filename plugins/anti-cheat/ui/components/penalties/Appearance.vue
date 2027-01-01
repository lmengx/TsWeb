<script setup>
import { ref, computed, nextTick } from "vue";
import Icon from "../../components/plans/Icon.js";
import {
  palette,
  policyNameError,
  marks,
  validColor,
  defaultColor,
  levelColor,
  builtins,
  range,
} from "./model.js";
const props = defineProps({
  policy: { type: Object, required: true },
  policies: { type: Array, required: true },
});
const nameInput = ref(),
  draftName = ref("");
const modal = ref(),
  index = ref(-1),
  icon = ref(""),
  tint = ref("");
const tier = computed(() => props.policy.levels[index.value]);
const nameError = computed(() =>
  tier.value
    ? ""
    : policyNameError(draftName.value, props.policies, props.policy.id),
);
const colorValid = computed(
  () => validColor(tint.value) || (!!tier.value && tint.value === ""),
);
const selected = computed(() =>
  validColor(tint.value)
    ? tint.value
    : tier.value
      ? levelColor(tier.value.action)
      : defaultColor(props.policy.id),
);
function show(i = -1) {
  index.value = i;
  const o = tier.value || props.policy;
  icon.value = o.icon || "";
  tint.value = o.color || "";
  draftName.value = props.policy.name;
  modal.value.showModal();
  modal.value.scrollTop = 0;
  if (!tier.value) nextTick(() => nameInput.value?.select());
}
function reset() {
  const base = builtins().find((x) => x.id === props.policy.id);
  icon.value = tier.value
    ? ""
    : base?.icon || (props.policy.id === "broadcast" ? "command" : "layers");
  tint.value = tier.value ? "" : defaultColor(props.policy.id);
}
function apply() {
  if (!colorValid.value || nameError.value) return;
  const o = tier.value || props.policy;
  if (!tier.value) o.name = draftName.value.trim();
  if (icon.value) o.icon = icon.value;
  else delete o.icon;
  if (tint.value) o.color = tint.value.toLowerCase();
  else delete o.color;
  modal.value.close();
}
defineExpose({ show });
</script>
<template>
  <dialog ref="modal" class="gp-appearance" aria-labelledby="gp-look">
    <div class="gp-flex">
      <h2 id="gp-look">
        {{ tier ? "第 " + (index + 1) + " 级图标与颜色" : "编辑策略" }}
      </h2>
      <span class="gp-fill"></span
      ><button class="gp-icon" aria-label="关闭" @click="modal.close()">
        <Icon name="close" />
      </button>
    </div>
    <form @submit.prevent="apply">
      <div
        v-if="tier"
        class="gp-flex gp-swatch-preview"
        :style="{ '--ac-mark': selected }"
      >
        <span class="gp-glyph"
          ><Icon v-if="icon" :name="icon" /><b v-else>{{ index + 1 }}</b></span
        >
        <strong>{{ range(policy, index) }} · {{ tier.action }}</strong>
      </div>
      <div v-else class="gp-policy-name">
        <label for="gp-policy-name"
          ><strong>策略名称</strong><span class="gp-fill"></span
          ><small>{{ draftName.length }} / 20</small></label
        >
        <div class="gp-flex">
          <span class="gp-glyph" :style="{ '--ac-mark': selected }"
            ><Icon :name="icon"
          /></span>
          <input
            id="gp-policy-name"
            ref="nameInput"
            v-model="draftName"
            type="text"
            placeholder="输入策略名称"
            maxlength="20"
            :aria-invalid="!!nameError"
            :aria-describedby="nameError ? 'gp-name-error' : undefined"
          />
        </div>
        <small
          v-if="nameError"
          class="gp-red"
          role="alert"
          id="gp-name-error"
          >{{ nameError }}</small
        >
      </div>
      <div class="gp-flex gp-color-row">
        <strong>标识颜色</strong
        ><button
          type="button"
          v-if="tier"
          @click="tint = ''"
          :aria-pressed="!tint"
        >
          跟随处理方式</button
        ><span class="gp-fill"></span>
        <input
          type="color"
          aria-label="自定义颜色"
          :value="selected"
          @input="tint = $event.target.value"
        />
        <input
          type="text"
          v-model.trim="tint"
          spellcheck="false"
          aria-label="十六进制颜色"
          maxlength="7"
          :aria-invalid="!colorValid"
          :placeholder="tier ? '自动' : '#RRGGBB'"
        />
      </div>
      <div class="gp-swatches">
        <button
          v-for="[value, name] in palette"
          :key="value"
          type="button"
          :aria-pressed="tint.toLowerCase() === value"
          :title="name"
          :aria-label="name"
          :style="{ '--ac-mark': value }"
          @click="tint = value"
        >
          <Icon v-if="tint.toLowerCase() === value" name="check" />
        </button>
      </div>
      <small v-if="!colorValid" class="gp-red" role="alert"
        >请输入六位十六进制颜色，如 #448AFA</small
      >
      <div class="gp-flex">
        <strong>图标</strong><span class="gp-fill"></span>
        <button
          type="button"
          v-if="tier"
          :aria-pressed="!icon"
          @click="icon = ''"
        >
          用等级数字
        </button>
      </div>
      <div class="gp-marks" :style="{ '--ac-mark': selected }">
        <button
          type="button"
          v-for="[key, name] in marks"
          :key="key"
          :aria-label="name + '图标'"
          :title="name"
          :aria-pressed="icon === key"
          @click="icon = key"
        >
          <Icon :name="key" />
        </button>
      </div>
      <small>{{
        tier
          ? "用于处罚阶梯和预览，游戏内消息内容不变。"
          : "用于物品、弹幕的处理方式，以及玩家次数列表。"
      }}</small>
      <div class="gp-end">
        <button type="button" @click="reset">
          <Icon name="undo" />重置外观
        </button>
        <span class="gp-fill"></span>
        <button type="button" @click="modal.close()">取消</button
        ><button class="gp-primary" :disabled="!colorValid || !!nameError">
          应用
        </button>
      </div>
    </form>
  </dialog>
</template>
