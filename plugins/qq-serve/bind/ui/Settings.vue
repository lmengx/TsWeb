<script setup>
/**
 * QQ 绑定域设置（台账/凭据/快照/逐服开关）。
 *
 * 由 Bindings.vue 的「绑定规则」弹窗打开；提交走 POST /api/qq-bind/config { updates }，
 * 只发白名单内的叶子路径，脱敏后的 token 与 schema 绝不回传。
 *
 * 这里补齐了原先"后端可写、界面没有控件"的两项：
 *   adapters.legacy-http.groupWhitelist  —— 机器人接入群白名单
 *   snapshot.reconcileIntervalMs         —— 快照对账间隔
 * 另说明两点由后端强制为固定值（normalizeConfig 恒为 true），不做假开关。
 */
import { computed, ref } from "vue";
import { useHost } from "@tsweb/client";
import { editableUpdates } from "./settings.js";

const props = defineProps({ config: Object }),
  emit = defineEmits(["saved"]),
  host = useHost(),
  error = ref(""),
  busy = ref(false),
  newToken = ref("");
const adapter = props.config.adapters?.["legacy-http"];
const snapshot = props.config.snapshot || {};

/** 群白名单：一行一个，保存时才写回数组 */
const whitelistText = computed({
  get: () => (adapter?.groupWhitelist || []).join("\n"),
  set: (value) => {
    if (!adapter) return;
    adapter.groupWhitelist = String(value)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  },
});
/** 对账间隔：后端存毫秒，界面按分钟填 */
const reconcileMinutes = computed({
  get: () => Math.round(Number(snapshot.reconcileIntervalMs ?? 600000) / 60000),
  set: (value) => {
    const minutes = Math.max(0, Number(value) || 0);
    snapshot.reconcileIntervalMs = Math.round(minutes * 60000);
    props.config.snapshot = snapshot;
  },
});

async function save() {
  busy.value = true;
  error.value = "";
  try {
    await host.api("/api/qq-bind/config", {
      method: "POST",
      json: { updates: editableUpdates(props.config) },
    });
    emit("saved");
  } catch (err) {
    error.value = err.message;
  } finally {
    busy.value = false;
  }
}
async function rotate() {
  if (!confirm("生成新密钥后，需要同步更新机器人的连接设置。继续？")) return;
  try {
    const result = await host.api("/api/qq-bind/token/rotate", {
      method: "POST",
    });
    newToken.value = result.token;
    error.value = result.warning || "";
  } catch (err) {
    error.value = err.message;
  }
}
function flags(id) {
  props.config.servers ||= {};
  props.config.servers[id] ||= {
    syncCredentials: false,
    kickDuplicate: false,
  };
  return props.config.servers[id];
}
</script>
<template>
  <form class="qb-settings" @submit.prevent="save">
    <div v-if="adapter" class="stack">
      <label
        >启用机器人接入<input
          v-model="adapter.enabled"
          data-testid="adapter-enabled"
          type="checkbox" /></label
      ><label
        >每分钟请求上限<input
          v-model.number="adapter.rateLimit.perMinute"
          data-testid="adapter-rate"
          type="number"
          min="0"
      /></label>
      <label
        >接入群白名单<textarea
          v-model="whitelistText"
          data-testid="adapter-whitelist"
          rows="3"
          placeholder="一行一个群号；留空表示不限群"></textarea><small
          >只对这些群放行旧版机器人推送，留空不限制。</small
        ></label
      >
      <p>接入密钥：{{ adapter.tokenSet ? "已设置" : "未设置" }}</p>
      <button type="button" @click="rotate">生成新密钥</button
      ><label v-if="newToken"
        >请复制并保存新密钥<input
          :value="newToken"
          data-testid="adapter-new-token"
          readonly
          autocomplete="off"
      /></label>
    </div>
    <div v-if="config.binding" class="grid">
      <label
        >允许自行注册<input
          v-model="config.binding.allowSelfRegister"
          data-testid="binding-self-register"
          type="checkbox" /></label
      ><label
        >绑定时要求玩家在线<input
          v-model="config.binding.requireOnlineForBind"
          type="checkbox" /></label
      ><label
        >默认服务器<select
          v-model="config.binding.defaultServerId"
          data-testid="binding-default-server"
        >
          <option value="">自动选择</option>
          <option
            v-for="server in host.state.servers"
            :key="server.id"
            :value="server.id"
          >
            {{ server.name || server.host }}
          </option>
        </select></label
      >
      <label
        >快照对账间隔（分钟）<input
          v-model.number="reconcileMinutes"
          data-testid="snapshot-interval"
          type="number"
          min="0"
          step="1" /><small
          >台账变更和游戏服接入时都会立即下发快照（固定开启），这里是兜底对账周期，0 表示不对账。</small
        ></label
      >
    </div>
    <section v-for="server in host.state.servers" :key="server.id">
      <h3>{{ server.name || server.host }}</h3>
      <div class="grid">
        <label
          >同步 QQ 绑定角色的登录凭据<input
            v-model="flags(server.id).syncCredentials"
            :data-testid="'server-sync-' + server.id"
            type="checkbox" /></label
        ><label
          >踢出重复登录<input
            v-model="flags(server.id).kickDuplicate"
            :data-testid="'server-kick-' + server.id"
            type="checkbox"
        /></label>
      </div>
    </section>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <button class="primary" :disabled="busy">保存设置</button>
  </form>
</template>

<style scoped>
/* 绑定规则弹窗原本没有任何样式：.stack / .grid / .error 全是不存在的类，
   表单在弹窗里就是一堆按默认排版堆叠的控件。这里补上最小可用的排版。 */
.qb-settings{display:flex;flex-direction:column;gap:16px;min-width:0;color:var(--text);font-size:12.5px}
.qb-settings .stack{display:flex;flex-direction:column;gap:12px}
.qb-settings .grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
.qb-settings section{border-top:1px solid var(--border);padding-top:12px;display:grid;gap:10px}
.qb-settings h3{margin:0;font-size:13px;font-weight:600}
.qb-settings label{display:grid;gap:6px;font-size:12px;color:var(--muted);min-width:0}
.qb-settings label:has(> input[type="checkbox"]),.qb-settings label:has(> input[type="radio"]){display:flex;align-items:center;gap:8px}
.qb-settings input[type="text"],.qb-settings input[type="number"],.qb-settings input:not([type]),.qb-settings select,.qb-settings textarea{
  width:100%;min-width:0;padding:8px 10px;border:1px solid var(--border);border-radius:6px;
  background:var(--input);color:var(--text);font:inherit;font-size:12.5px}
.qb-settings textarea{font-family:var(--mono);resize:vertical}
.qb-settings input[type="checkbox"]{width:15px;height:15px;accent-color:var(--accent);cursor:pointer}
.qb-settings small{color:var(--subtle);font-size:11px;line-height:1.6}
.qb-settings p{margin:0;color:var(--muted);font-size:12px}
.qb-settings .error{color:var(--danger)}
.qb-settings button{font:inherit;font-size:12px;padding:7px 14px;border-radius:6px;border:1px solid var(--border);
  background:var(--surface-raised);color:var(--text);cursor:pointer}
.qb-settings button.primary{justify-self:start;border-color:transparent;background:var(--primary);color:#fff}
.qb-settings button:disabled{opacity:.5;cursor:not-allowed}
@media(max-width:640px){.qb-settings .grid{grid-template-columns:minmax(0,1fr)}}
</style>