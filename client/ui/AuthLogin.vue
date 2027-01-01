<script setup>
import AuthCredentials from "./AuthCredentials.vue";
import NavIcon from "./NavIcon.vue";
defineProps({ busy: Boolean, error: String });
const emit = defineEmits(["submit"]);
</script>

<template>
  <section class="entry-login" aria-labelledby="entry-login-title">
    <div class="entry-card" :aria-busy="busy">
      <span class="entry-symbol"><NavIcon name="key" /></span>
      <h1 id="entry-login-title">登录 TSWeb</h1>
      <AuthCredentials
        :busy="busy"
        :error="error"
        @submit="emit('submit', $event)"
      />
      <p class="entry-note">请使用面板账号或已授权的 QQ 绑定身份登录。</p>
    </div>
  </section>
</template>
