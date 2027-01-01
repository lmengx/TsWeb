<script setup>
import { computed } from "vue";
import Icon from "../plans/Icon.js";
import { markStyle, stepFor, message } from "./model.js";
const props = defineProps({
  confiscate: Boolean,
  policy: { type: Object, required: true },
});
const sample = defineModel("sample"),
  source = defineModel("source");
const count = computed(() =>
  Math.max(1, Math.floor(Number(sample.value) || 1)),
);
const selected = computed(() => stepFor(props.policy, count.value));
const previews = computed(() => {
  const { whisper, announce } = selected.value;
  const lines = [];
  function add(channel, publicMessage) {
    const text = message(props.policy, count.value, source.value, props.confiscate, publicMessage);
    lines.push({ channel, parts: ("[反作弊] " + text).split(/\[i:(\d{1,5})\]/g) });
  }
  if (announce && whisper && props.policy.template) add("公屏和私聊", true);
  else {
    if (announce) add("公屏", true);
    if (whisper) add("私聊", false);
  }
  return lines;
});
</script>
<template>
  <div class="gp-example" :style="markStyle(policy, selected)">
    <div class="gp-flex">
      <Icon :name="selected.icon || policy.icon" /><strong>播报预览</strong>
      <small>{{
        [selected.whisper ? "私聊" : "", selected.announce ? "全服公告" : ""]
          .filter(Boolean)
          .join(" · ") || "不发送"
      }}</small>
      <div class="gp-fill"></div>
      <select v-model="source" aria-label="播报来源">
        <option value="item">持有物品</option>
        <option value="restricted">持有即违规</option>
        <option value="drop">丢出物品</option>
        <option value="chest">存入箱子</option>
        <option value="proj">弹幕</option>
        <option value="damage">异常伤害</option>
      </select>
      <label
        >第<input
          aria-label="播报预览次数"
          type="number"
          min="1"
          v-model.number="sample"
          @blur="sample = count"
        />次违规</label
      >
    </div>
    <p v-if="!previews.length">此等级不发送私聊或公告。</p>
    <p v-for="line in previews" :key="line.channel">
      <small class="gp-channel">{{ line.channel }}</small>
      <template v-for="(part, i) of line.parts" :key="i">
        <img v-if="i % 2" class="gp-item-tag" :alt="'物品 #' + part"
          :src="'/plugins/data-items/client/img/img/Item_' + part + '.png'" />
        <template v-else>{{ part }}</template>
      </template>
    </p>
  </div>
</template>
