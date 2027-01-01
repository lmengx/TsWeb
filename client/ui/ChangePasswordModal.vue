<script setup>
import { computed, nextTick, onMounted, ref } from "vue";
import { useHost } from "@tsweb/client";
import AccountDialog from "./AccountDialog.vue";

const props = defineProps({ target: Object });
const emit = defineEmits(["close"]);
const host = useHost();
const target = props.target;
const fields = [
  ...(!target ? [{ key: "oldPassword", label: "当前密码", autocomplete: "current-password" }] : []),
  { key: "newPassword", label: "新密码", autocomplete: "new-password" },
  ...(target ? [{ key: "confirmation", label: "确认新密码", autocomplete: "new-password" }] : []),
];
const passwords = ref({ oldPassword: "", newPassword: "", confirmation: "" });
const revealed = ref({});
const inputs = ref([]);
const busy = ref(false);
const error = ref("");
const mismatch = computed(
  () =>
    target && passwords.value.confirmation && passwords.value.confirmation !== passwords.value.newPassword,
);
const validation = computed(() => {
  const { oldPassword, newPassword } = passwords.value;
  if (!newPassword) return "";
  if (!target) return oldPassword === newPassword ? "新密码不能与当前密码相同" : "";
  if (newPassword.length < 6) return "新密码至少 6 位";
  if (new TextEncoder().encode(newPassword).length > 72) return "新密码不能超过 72 字节";
  if (mismatch.value) return "两次输入的密码不一致";
  return "";
});
const ready = computed(
  () =>
    !busy.value &&
    !validation.value &&
    passwords.value.newPassword &&
    (target ? passwords.value.confirmation : passwords.value.oldPassword),
);

onMounted(async () => {
  await nextTick();
  inputs.value.find((input) => input.name === fields[0].key)?.focus({ preventScroll: true });
});

async function save() {
  if (!ready.value) return;
  busy.value = true;
  revealed.value = {};
  error.value = "";
  try {
    const { oldPassword, newPassword } = passwords.value;
    if (target) {
      const { username, qq, linkedTo } = target;
      const result = await host.api("/api/auth/accounts/" + encodeURIComponent(username) + "/qq-password", {
        method: "POST",
        json: { qq, linkedTo, newPassword },
      });
      if (username !== host.state.user.username) {
        host.state.notice = result.pendingServers
          ? "密码已修改，" + result.pendingServers + " 台服务器待同步"
          : linkedTo + " 的绑定密码已修改";
        emit("close");
        return;
      }
    } else {
      await host.api("/api/auth/change-password", { method: "POST", json: { oldPassword, newPassword } });
    }
  } catch (err) {
    error.value = err.message;
    busy.value = false;
    return;
  }
  emit("close");
  await host.logout();
  host.state.notice = "密码已修改，请重新登录";
}
</script>

<template>
  <AccountDialog
    icon="lock"
    :title="target ? '修改绑定密码' : '修改密码'"
    :subtitle="target ? target.linkedTo + ' · QQ ' + target.qq : host.state.user.username"
    :busy="busy"
    :disabled="!ready"
    submit-label="保存密码"
    @close="emit('close')"
    @submit="save"
  >
    <input
      type="hidden"
      autocomplete="username"
      :value="target?.username || host.state.user.username"
      name="username"
    />
    <div v-for="field in fields" :key="field.key" class="password-field">
      <label :for="'account-' + field.key">{{ field.label }}</label>
      <div class="password-input">
        <input
          ref="inputs"
          :id="'account-' + field.key"
          v-model="passwords[field.key]"
          :name="field.key"
          :type="revealed[field.key] ? 'text' : 'password'"
          :autocomplete="field.autocomplete"
          :placeholder="target && field.key === 'newPassword' ? '至少 6 位' : '输入' + field.label"
          :disabled="busy"
          :aria-invalid="!!validation && field.key === (mismatch ? 'confirmation' : 'newPassword')"
          aria-describedby="password-status"
          autocapitalize="none"
          spellcheck="false"
          required
          @input="error = ''"
        />
        <button
          type="button"
          :disabled="busy"
          :aria-label="(revealed[field.key] ? '隐藏' : '显示') + field.label"
          @click="revealed[field.key] = !revealed[field.key]"
        >
          <svg
            width="19"
            height="19"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
            <circle cx="12" cy="12" r="3" />
            <path v-if="revealed[field.key]" d="m3 3 18 18" />
          </svg>
        </button>
      </div>
    </div>
    <p id="password-status" aria-live="polite" :class="{ error: error || validation }">
      <svg
        width="15"
        height="15"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="9" />
        <path d="M12 11v5m0-9v.5" />
      </svg>
      {{ validation || error || (target ? "绑定密码将同步更新，该账户需重新登录" : "保存后需重新登录") }}
    </p>
  </AccountDialog>
</template>

<style scoped>
.password-field + .password-field {
  margin-top: 18px;
}
.password-field label {
  color: var(--text);
  font-size: 13px;
  font-weight: 500;
  margin-bottom: 7px;
}
.password-input {
  position: relative;
}
.password-input input {
  height: 46px;
  border-radius: 11px;
  padding: 0 46px 0 14px;
  width: 100%;
  font-size: 14px;
}
.password-input input[type="password"]:not(:placeholder-shown) {
  letter-spacing: 0.15em;
}
.password-input input::-ms-reveal {
  display: none;
}
.password-input input[aria-invalid="true"] {
  border-color: var(--danger);
}
.password-input button {
  position: absolute;
  inset: 4px 4px 4px auto;
  width: 38px;
  display: grid;
  place-items: center;
  border: 0;
  padding: 0;
  color: var(--muted);
  background: transparent;
}
.password-input button:hover:not(:disabled) {
  color: var(--accent);
}
#password-status {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  margin: 12px 0 24px;
  color: var(--muted);
}
#password-status.error {
  color: var(--danger);
}
#password-status svg {
  flex: none;
}
@media (max-width: 520px) {
  .password-input input {
    font-size: 16px;
  }
}
</style>
