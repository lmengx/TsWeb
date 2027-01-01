<script setup>
import { computed, nextTick, ref } from "vue";
import { useHost } from "@tsweb/client";
import AccountDialog from "./AccountDialog.vue";

const props = defineProps({ action: String, target: Object });
const emit = defineEmits(["close", "done"]);
const host = useHost();
const busy = ref(false);
const error = ref("");
const secret = ref("");
const field = ref(null);
const copied = ref(false);
const self = props.target.username === host.state.user.username;
const actions = {
  reset: {
    title: "重置密码",
    icon: "key",
    submit: "确认重置",
    message: "将生成随机密码，旧密码和登录会话立即失效。",
  },
  remove: {
    title: "删除账户",
    icon: "trash",
    submit: "确认删除",
    message: props.target.linkedTo
      ? "仅删除面板账户，保留游戏账户和 QQ 绑定。"
      : "将永久删除此面板账户及其授权。",
  },
  group: { title: "删除权限组", icon: "trash", submit: "确认删除", message: "删除后无法恢复。" },
  preset: {
    title: "删除预设",
    icon: "trash",
    submit: "确认删除",
    message: "删除后无法恢复，已授权账户不受影响。",
  },
  discard: {
    title: "放弃修改",
    icon: "file",
    submit: "放弃修改",
    message: "尚未保存的修改将丢失。",
  },
};
const config = computed(() =>
  secret.value
    ? {
        title: "密码已重置",
        icon: "key",
        submit: self ? "重新登录" : "完成",
        message: "请妥善保存新密码，关闭后无法再次查看。",
      }
    : actions[props.action],
);

async function close() {
  if (busy.value) return;
  const signOut = self && !!secret.value;
  secret.value = "";
  emit("close");
  if (signOut) await host.logout();
}
async function submit() {
  if (busy.value) return;
  if (secret.value) return close();
  if (props.action === "discard") return emit("done");
  busy.value = true;
  error.value = "";
  const { id, username } = props.target;
  try {
    const url =
      props.action === "group"
        ? "/api/auth/permission-groups/" + encodeURIComponent(id)
        : props.action === "preset"
          ? "/api/auth/permission-presets/" + encodeURIComponent(id)
          : "/api/auth/accounts/" + encodeURIComponent(username);
    if (props.action === "reset") {
      const result = await host.api(url + "/reset-password", { method: "POST" });
      secret.value = result.plainPassword;
      await nextTick();
      field.value?.focus();
      return;
    }
    if (!["remove", "preset", "group"].includes(props.action)) return;
    await host.api(url, { method: "DELETE" });
    emit("done");
  } catch (err) {
    error.value = err.message;
  } finally {
    busy.value = false;
  }
}
async function copy() {
  try {
    await navigator.clipboard.writeText(secret.value);
    copied.value = true;
    error.value = "";
  } catch {
    field.value?.focus();
    field.value?.select();
    error.value = "已选中新密码，请手动复制。";
  }
}
</script>
<template>
  <AccountDialog
    :title="config.title"
    :subtitle="target.name || target.username || '账户管理'"
    :icon="config.icon"
    :danger="action !== 'reset'"
    :submit-label="config.submit"
    :cancel-label="action === 'discard' ? '继续编辑' : '取消'"
    :close-on-backdrop="!secret"
    :busy="busy"
    busy-label="处理中…"
    @close="close"
    @submit="submit"
  >
    <div class="action-content">
      <input
        v-if="secret"
        ref="field"
        aria-label="新密码"
        autocomplete="off"
        readonly
        :value="secret"
        @click="$event.target.select()"
      />
      <p>{{ config.message }}</p>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
    </div>
    <template v-if="secret" #secondary>
      <button type="button" class="copy-password" aria-live="polite" @click="copy">
        {{ copied ? "已复制" : "复制密码" }}
      </button>
    </template>
  </AccountDialog>
</template>
<style scoped>
.action-content {
  display: grid;
  gap: 12px;
  margin-bottom: 24px;
}
.action-content p {
  margin: 0;
  font-size: 14px;
  line-height: 1.75;
  color: var(--muted);
  overflow-wrap: anywhere;
}
.action-content .error {
  color: var(--danger);
}
.action-content input {
  width: 100%;
  min-width: 0;
  text-align: center;
  font:
    600 clamp(16px, 4.5vw, 20px) ui-monospace,
    Consolas,
    monospace;
  letter-spacing: 0.05em;
  padding: 15px 8px;
  border-radius: 12px;
  background: color-mix(in srgb, var(--accent) 7%, var(--input));
  border-color: color-mix(in srgb, var(--accent) 24%, var(--border));
  color: var(--text);
}
.copy-password {
  min-height: 43px;
  border-radius: 11px;
  font-size: 14px;
}
</style>
