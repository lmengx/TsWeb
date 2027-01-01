<script setup>
import AuthCredentials from "./AuthCredentials.vue";
import NavIcon from "./NavIcon.vue";
defineProps({ busy: Boolean, error: String });
const emit = defineEmits(["submit"]);
</script>

<template>
  <section class="entry-setup" aria-labelledby="entry-setup-title">
    <div class="entry-intro">
      <span class="entry-kicker">欢迎使用 TSWeb</span>
      <h1 id="entry-setup-title">你的服务器，<br /><span>由你掌控。</span></h1>
      <p class="entry-description">
        从一个管理账号开始，<br />连接你的世界，让日常管理更从容。
      </p>
      <ol class="entry-steps" aria-label="首次使用步骤">
        <li aria-current="step">
          <span class="entry-step-number">1</span>
          <div>
            <strong>创建管理员</strong>
            <p>设置此面板的第一个管理账号</p>
          </div>
          <span class="entry-step-label">当前</span>
        </li>
        <li>
          <span class="entry-step-number">2</span>
          <div>
            <strong>连接服务器</strong>
            <p>进入工作台后添加你的 TShock 服务器</p>
          </div>
        </li>
      </ol>
      <p class="entry-detail">
        <NavIcon name="server" />一个面板，管理多个世界。
      </p>
    </div>
    <div class="entry-card" :aria-busy="busy">
      <span class="entry-kicker">首次设置</span>
      <h2>创建管理员</h2>
      <p class="entry-subtitle">此账号拥有面板的完整管理权限，请妥善保管。</p>
      <AuthCredentials
        setup
        :busy="busy"
        :error="error"
        @submit="emit('submit', $event)"
      />
      <p class="entry-note"><NavIcon name="key" />面板账号与游戏内账号独立。</p>
    </div>
  </section>
</template>
