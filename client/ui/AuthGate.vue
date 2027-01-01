<script setup>
import NavIcon from "./NavIcon.vue";
import AuthLogin from "./AuthLogin.vue";
import AuthSetup from "./AuthSetup.vue";
defineProps({
  setup: Boolean,
  checking: Boolean,
  checkFailed: Boolean,
  recovering: Boolean,
  busy: Boolean,
  error: String,
  theme: String,
});
const emit = defineEmits([
  "submit",
  "retry",
  "resume",
  "login",
  "toggle-theme",
]);
</script>

<template>
  <main class="auth-gate">
    <header class="entry-header">
      <span class="entry-brand"
        ><span class="entry-mark"><NavIcon name="layers" /></span
        ><span>TSWeb<small>服务器管理面板</small></span></span
      >
      <button
        type="button"
        class="entry-theme"
        aria-label="切换主题"
        title="切换主题"
        @click="emit('toggle-theme')"
      >
        <NavIcon :name="theme === 'light' ? 'moon' : 'sun'" />
      </button>
    </header>
    <div class="entry-content">
      <!-- Connection and session recovery belong to neither account form. -->
      <section
        v-if="checking"
        class="entry-status"
        aria-busy="true"
        aria-live="polite"
      >
        <span class="entry-spinner" />
        <h1>正在连接面板</h1>
        <p>请稍候，正在确认账户与会话状态。</p>
      </section>
      <section
        v-else-if="checkFailed"
        class="entry-card entry-status"
        aria-labelledby="entry-status-title"
      >
        <span class="entry-symbol"><NavIcon name="server" /></span>
        <h1 id="entry-status-title">暂时无法连接</h1>
        <p>请检查面板服务是否可用，然后重新连接。</p>
        <p role="alert" class="entry-error">{{ error }}</p>
        <button type="button" class="entry-submit" @click="emit('retry')">
          重新连接
        </button>
      </section>
      <section
        v-else-if="recovering"
        class="entry-card entry-status"
        :aria-busy="busy"
        aria-labelledby="entry-status-title"
      >
        <span class="entry-symbol"><NavIcon name="key" /></span
        ><span class="entry-kicker">身份已验证</span>
        <h1 id="entry-status-title">继续进入工作台</h1>
        <p>无需重新创建账号或输入密码，请重试加载面板。</p>
        <p v-if="error" role="alert" class="entry-error">{{ error }}</p>
        <button
          type="button"
          class="entry-submit"
          :disabled="busy"
          @click="emit('resume')"
        >
          <span v-if="busy" class="entry-spinner" />{{
            busy ? "正在加载面板…" : "重试进入面板"
          }}
        </button>
        <button
          type="button"
          class="entry-back"
          :disabled="busy"
          @click="emit('login')"
        >
          返回登录
        </button>
      </section>
      <AuthSetup
        v-else-if="setup"
        :busy="busy"
        :error="error"
        @submit="emit('submit', $event)"
      />
      <AuthLogin
        v-else
        :busy="busy"
        :error="error"
        @submit="emit('submit', $event)"
      />
    </div>
  </main>
</template>

<style src="./auth-entry.css"></style>
