<script setup>
import { computed } from 'vue'
import DimensionIcon from './DimensionIcon.vue'
import DimensionToggle from './DimensionToggle.vue'
const props = defineProps({ config: Object, runtime: Object, phase: String, sessions: Array, disabled: Boolean })
defineEmits(['entry', 'captcha', 'toggle-captcha'])
const address = computed(() => `${props.config.listenHost?.includes(':') ? '[' + props.config.listenHost + ']' : props.config.listenHost}:${props.config.listenPort}`)
const running = computed(() => props.runtime?.phase === 'running')
const verifying = computed(() => props.sessions?.filter(s => s.verifying).length || 0)
</script>

<template>
  <section class="entry-services" aria-label="入口与验证服务">
    <article class="service-entry topology-entry" aria-label="维度代理入口">
      <div class="service-title">
        <DimensionIcon name="entry" />
        <h3>维度代理入口</h3>
        <span class="service-state" :data-live="running">{{ phase }}</span>
      </div>
      <p data-entry-versions>连接 326 子服支持 1.4.5.8、1.4.6.1、1.4.6.2</p>
      <footer>
        <code>{{ address }}</code>
        <button type="button" data-action="entry-service-settings" :disabled="disabled" @click="$emit('entry')">
          入口设置
          <DimensionIcon name="next" />
        </button>
      </footer>
    </article>
    <article class="service-captcha captcha-node" data-captcha-node aria-label="验证码世界">
      <div class="service-title">
        <DimensionIcon name="shield" />
        <h3>验证码世界</h3>
        <label>
          <span>{{ config.captchaEnabled ? '已启用' : '未启用' }}</span>
          <DimensionToggle
            data-action="toggle-captcha"
            :model-value="!!config.captchaEnabled"
            aria-label="启用验证码世界"
            :disabled="disabled"
            @change="$emit('toggle-captcha', $event)"
          />
        </label>
      </div>
      <p>{{ config.captchaEnabled ? verifying + ' 人正在验证 · 20 秒内完成校验' : '跳过验证码，继续执行进服策略' }}</p>
      <footer>
        <span>
          {{ config.captchaWorld?.source === 'builtin' || !config.captchaWorld ? '内置简易世界' : '自定义 TRB 建筑' }} ·
          每人隔离
        </span>
        <button type="button" data-action="edit-captcha" :disabled="disabled" @click="$emit('captcha')">
          配置世界
          <DimensionIcon name="next" />
        </button>
      </footer>
    </article>
  </section>
</template>
