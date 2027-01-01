<script setup>
import { ref } from "vue";
import Plans from "./Plans.vue";
import Icon from "./Icon.js";
import DamageDialog from "./DamageDialog.vue";
import ActionLabel from "./ActionLabel.vue";
import "./projectile.css";
defineProps({
  initial: Object,
  persist: Function,
  source: Object,
  seedReport: Object,
  local: Boolean,
  localName: String,
  previewReport: Function,
});
const damageDialog = ref(null);
const editor = ref(null);
defineExpose({
  get dirty() {
    return editor.value?.dirty;
  },
  get saving() {
    return editor.value?.saving;
  },
  snapshot: () => editor.value.snapshot(),
});
</script>
<template>
  <Plans
    ref="editor"
    :source="source"
    :seed-report="seedReport"
    :initial="initial"
    :persist="persist"
    :local="local"
    :local-name="localName"
    :preview-report="previewReport"
  >
    <template #detection="{ settings, help }">
      <section class="projectile-settings" aria-label="弹幕检测设置">
        <slot name="servers" />
        <button
          type="button"
          class="detect-switch"
          role="switch"
          aria-label="启用弹幕检测"
          :aria-checked="settings.enabled"
          @click="settings.enabled = !settings.enabled"
        >
          启用检测<span class="toggle" :aria-checked="settings.enabled"
            ><i
          /></span>
        </button>
        <button
          class="damage-mobile"
          type="button"
          @click="damageDialog.show()"
        >
          <Icon name="shieldBolt" />伤害上限
        </button>
        <button
          class="damage-help"
          type="button"
          @click="help"
          title="检测说明"
          aria-label="弹幕检测说明"
        >
          <Icon name="info" /><span>检测说明</span>
        </button>
      </section>
      <DamageDialog
        ref="damageDialog"
        :server="localName"
        :settings="settings"
        @apply="Object.assign(settings, $event)"
      />
    </template>
    <template #library-footer="{ settings }">
      <div class="damage-footer">
        <button
          class="damage-card"
          type="button"
          aria-haspopup="dialog"
          @click="damageDialog.show()"
        >
          <span class="damage-badge"><Icon name="shieldBolt" /></span>
          <span
            ><strong>异常伤害<span class="global-label">全局</span></strong
            ><small
              >上限 {{ settings.damageLimit }} ·
              <ActionLabel :row="settings.damage"/></small
            ></span
          >
          <span class="spacer" /><Icon name="right" />
        </button>
      </div>
    </template>
    <template #help="{ settings }">
      <div class="help">
        <p>
          <strong>检测范围</strong>{{ localName }}当前{{
            settings.enabled ? "已启用" : "已暂停"
          }}检测。总开关同时控制伤害检查和弹幕规则。单独停用方案不会关闭伤害检查。
        </p>
        <p>
          <strong>伤害检查优先</strong>普通已登录玩家发射的弹幕，伤害大于
          {{ settings.damageLimit }} 或小于 −10 时拦截弹幕并<ActionLabel :row="settings.damage"/>，跳过方案检查。伤害等于上限时仍按方案检查。无法关联到活跃玩家时，仅对超上限或负伤害弹幕拦截。
        </p>
        <p>
          <strong>弹幕规则</strong>按弹幕 ID
          判断，发射一次即可命中。选「记录」也会拦截弹幕。多条封禁只执行最重的一条，永久优先。其他处理和命令按命中规则分别执行。
        </p>
        <p>
          <strong>生效时段</strong
          >全时期始终生效。其他规则只看当前世界进度。血肉墙有击杀记录或已进入困难模式即解锁。任意三王击败一只即解锁，全部三王需三只均已击败。
        </p>
        <p>
          <strong>默认处罚</strong
          >装备专属弹幕按默认持有规则设置时期和处罚。来源名称只用于搜索和说明，修改物品方案不会同步修改已创建的弹幕方案。共用弹幕按较早可用的来源解锁，二、四型爆炸弹药保留全时期踢出。
        </p>
        <p>
          <strong>权限例外</strong>拥有 tshock.admin.projectileban
          的玩家跳过检查。拥有 tshock.projectiles.usebanned
          的玩家命中时弹幕仍被拦截，免于处罚。
        </p>
      </div>
    </template>
  </Plans>
</template>
