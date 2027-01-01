<script setup>
import { ref } from "vue";
const props = defineProps({ setup: Boolean, busy: Boolean, error: String });
const emit = defineEmits(["submit"]);
const username = ref(""),
  password = ref(""),
  confirmation = ref("");
const visible = ref(false),
  validation = ref("");
function submit() {
  if (props.busy) return;
  validation.value = "";
  if (!username.value.trim() || !password.value) {
    validation.value = "请填写用户名和密码。";
    return;
  }
  if (props.setup && password.value !== confirmation.value) {
    validation.value = "两次输入的密码不一致，请重新确认。";
    return;
  }
  emit("submit", { username: username.value.trim(), password: password.value });
}
</script>

<template>
  <form class="entry-form" @submit.prevent="submit" @input="validation = ''">
    <fieldset :disabled="busy">
      <label class="entry-field" for="entry-username"
        >{{ setup ? "管理员用户名" : "用户名" }}
        <input
          id="entry-username"
          v-model="username"
          name="username"
          autocomplete="username"
          autocapitalize="none"
          spellcheck="false"
          :placeholder="setup ? '设置管理员用户名' : '用户名或已授权的 QQ 号'"
          required
        />
      </label>
      <label class="entry-field" for="entry-password"
        >密码
        <span class="entry-password">
          <input
            id="entry-password"
            v-model="password"
            name="password"
            :type="visible ? 'text' : 'password'"
            :autocomplete="setup ? 'new-password' : 'current-password'"
            :placeholder="setup ? '设置一个安全的密码' : '请输入密码'"
            required
          />
          <button
            type="button"
            class="entry-reveal"
            :aria-pressed="visible"
            :aria-label="visible ? '隐藏密码' : '显示密码'"
            @click="visible = !visible"
          >
            {{ visible ? "隐藏" : "显示" }}
          </button>
        </span>
      </label>
      <label v-if="setup" class="entry-field" for="entry-confirmation"
        >确认密码
        <input
          id="entry-confirmation"
          v-model="confirmation"
          name="password-confirmation"
          :type="visible ? 'text' : 'password'"
          autocomplete="new-password"
          placeholder="再次输入密码"
          required
          :aria-invalid="validation ? true : undefined"
          :aria-describedby="validation ? 'entry-error' : undefined"
        />
      </label>
      <p
        v-if="validation || error"
        id="entry-error"
        role="alert"
        class="entry-error"
      >
        {{ validation || error }}
      </p>
      <button class="entry-submit" type="submit" :disabled="busy">
        <span v-if="busy" class="entry-spinner" />{{
          busy
            ? setup
              ? "正在创建并登录…"
              : "正在登录…"
            : setup
              ? "创建管理员并继续"
              : "登录"
        }}
        <svg
          v-if="!busy"
          class="entry-arrow"
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.7"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M5 12h14m-6-6 6 6-6 6" />
        </svg>
      </button>
    </fieldset>
  </form>
</template>
