<script setup>
import { ref } from "vue";
import { useHost, useResource } from "@tsweb/client";
const props = defineProps({ account: Object }),
  host = useHost(),
  qq = ref(""),
  error = ref("");
const { data, refresh } = useResource((signal) =>
  host.api("/api/qq-bind/lookup", {
    method: "POST",
    json: { names: [props.account.username] },
    signal,
  }),
);
async function run(action) {
  if (
    !confirm(
      action === "unbind" ? "解除该玩家的 QQ 绑定？" : "确认保存 QQ 绑定？",
    )
  )
    return;
  try {
    await host.api("/api/qq-bind/" + action, {
      method: "POST",
      json: {
        username: props.account.username,
        player: props.account.username,
        qq: qq.value,
        serverId: host.state.serverId,
      },
    });
    await refresh();
  } catch (err) {
    error.value = err.message;
  }
}
</script>
<template>
  <p>当前绑定：{{ data?.qq?.[account.username] || (data?.official?.[account.username] ? "官方机器人身份" : "未绑定") }}</p>
  <div class="toolbar">
    <input
      v-model="qq"
      placeholder="QQ 号"
      aria-label="QQ 号"
      inputmode="numeric"
    /><button @click="run(data?.qq?.[account.username] || data?.official?.[account.username] ? 'rebind' : 'bind')">
      保存绑定</button
    ><button
      v-if="data?.qq?.[account.username] || data?.official?.[account.username]"
      class="danger"
      @click="run('unbind')"
    >
      解除绑定
    </button>
  </div>
  <p v-if="error" class="error">{{ error }}</p>
</template>
<style scoped>
.toolbar {
  margin-bottom: 0;
}
</style>
