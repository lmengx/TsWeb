<script setup>
import { computed, ref, watch } from "vue";
import { useHost, useResource, useDirtyGuard } from "@tsweb/client";
import ItemAbuseSettings from "../../components/ItemAbuseSettings.vue";
import ActivationNotice from "../../components/ActivationNotice.vue";
import { gatedCall, useActivation } from "../../utils/activation.js";

const host = useHost();
const activation = useActivation(host);
/** 本页直接走宿主 api（不经过 utils/api.js 的封装），用 gatedCall 套同一道闸门。 */
const gated = (path, options) => gatedCall(host, path, options);
// 世界启动后必须让闸门重新放行，否则「等待激活」只能靠刷新整页解除。
const retryActivation = () => {
  activation.reset();
  protection.refresh();
};
const items = [
  {
    key: "autoBuildDetection",
    brief: "记录疑似自动建造，拦截大区域直接写入。",
    name: "地图画／蓝图自动建造检测",
    description: "关联反复换物、建造后恢复手持槽，以及短时间大量切换块、墙或漆的行为，记录疑似自动建造日志。行为检测不自动处罚；大区域直接写入请求会拦截。",
  },
  {
    key: "mapRevealDetection",
    brief: "拦截远距离地图请求，记录异常扫描。",
    name: "点亮全图检测",
    description: "拦截远离玩家的地图区块请求；短时间扫描多个远处区块时记录疑似点亮全图日志，不自动踢出或封禁。保留附近加载和绳索向下加载。无法检测纯本地亮度修改。",
  },
  {
    key: "bossSummonConditions",
    brief: "按世界进度、时间和群系校验召唤条件。",
    name: "Boss 召唤条件检测",
    description: "肉山前阻止困难模式 Boss 和事件；三机械未全部击败时阻止世纪之花、光女及后续首领。补查石巨人、教徒、月总等进度前置，以及夜间、群系和特殊种子条件。异常召唤拦截并记录，不直接踢出或封禁。",
  },
  {
    key: "chestFix",
    name: "宝箱修复",
    description: "拦截物品复制、异常宝箱槽位和恶意扩容等行为。",
  },
  {
    key: "minionLimit",
    name: "召唤物限制",
    description: "限制同时存在的召唤物数量，超限时拦截并踢出玩家。",
  },
  {
    key: "particleBlacklistKick",
    name: "黑名单粒子踢出",
    description: "拦截白名单外粒子。PE 和平台未知的玩家仅静默拦截，已识别的非移动端会被踢出并记录日志。任一粒子防护开启时，重铸粒子 18 均静默拦截。关闭此项后，其他黑名单粒子交由原版处理。",
  },
  {
    key: "particleWhitelistReview",
    brief: "校验来源、距离和频率。PE 和平台未知的玩家仅静默拦截。",
    name: "白名单粒子细致审查",
    description: "PE 和平台未知的玩家只丢弃违规粒子，不踢出。其余玩家按以下规则处理。牧羊符文下砸（35）和 70、76、78 每秒超过 3 包踢出。下砸距离超过 5 格时丢弃，累计 3 次踢出。69、74、75、79、80、81 在 10 秒内超过 10 包踢出。彩虹巨石（50）无当前或最近 2 秒的所属记录时踢出，每秒超过 25 包丢弃，超过 100 包踢出。星尘（7）每秒超过 30 包、燧石（41）每 10 秒超过 10 包仅丢弃。其他来源不符或超过每秒 500 包时丢弃。",
  },
];
async function readConfig(url, options = {}) {
  let result = await gated(url, options);
  for (let depth = 0; depth < 4; depth++) {
    if (!result || typeof result !== "object" || Array.isArray(result))
      throw new Error("配置响应格式无效");
    if (
      result.error ||
      result.success === false ||
      Number(result.status) >= 400
    )
      throw new Error(result.error || result.message || "加载配置失败");
    if (!Object.hasOwn(result, "config")) return result;
    result = result.config;
  }
  throw new Error("配置响应格式无效");
}
const protection = useResource(
  (signal) => readConfig("/api/anticheat/bugfix", { signal }),
  { server: true },
);
const config = ref(null);
const savedConfig = ref(null);
const protectionSaving = ref(false);
const protectionError = ref("");
const protectionSuccess = ref("");
watch(protection.data, (value) => {
  config.value = value
    ? {
        enabled: !!value.enabled,
        ...Object.fromEntries(
          items.map((item) => [
            item.key,
            value[item.key] === undefined
              ? (item.key.startsWith("particle") ? (value.lightning ?? true) : true)
              : !!value[item.key],
          ]),
        ),
      }
    : null;
  savedConfig.value = config.value ? { ...config.value } : null;
  protectionError.value = protectionSuccess.value = "";
});
const protectionDirty = computed(
  () => JSON.stringify(config.value) !== JSON.stringify(savedConfig.value),
);
const activeCount = computed(() =>
  config.value?.enabled
    ? items.filter((item) => config.value[item.key]).length
    : 0,
);
useDirtyGuard(() => protectionDirty.value || protectionSaving.value);
async function saveProtection() {
  protectionSaving.value = true;
  protectionError.value = protectionSuccess.value = "";
  const serverId = host.state.serverId;
  const payload = { ...config.value };
  try {
    const result = await gated("/api/anticheat/bugfix/set", {
      method: "POST",
      json: payload,
      headers: { "x-server-id": serverId },
    });
    if (
      result.error ||
      result.success === false ||
      Number(result.status) >= 400
    )
      throw new Error(result.error || result.message || "保存失败");
    if (host.state.serverId !== serverId) return;
    savedConfig.value = payload;
    protectionSuccess.value = "防恶性功能已保存";
  } catch (error) {
    if (host.state.serverId === serverId && !activation.note(error)) protectionError.value = error.message;
  } finally {
    protectionSaving.value = false;
  }
}
</script>

<template>
  <div class="misc-page">
    <header class="page-heading">
      <div class="misc-crumb">反作弊 <span> / </span> 杂项</div>
      <h2>安全防护</h2>
    </header>
    <div class="settings-grid">
      <section
        class="settings-card protection-card"
        aria-labelledby="protection-title"
        :aria-busy="protection.loading.value"
      >
        <header class="card-heading">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 4 6v6c0 4 3 7 8 9 5-2 8-5 8-9V6Z M8.5 12l2.5 2.5 5-5"/></svg>
          <h3 id="protection-title">行为检测与拦截</h3>
          <span
            v-if="config"
            class="status-badge"
            :class="{ active: config.enabled }"
            >{{ config.enabled ? `${activeCount} / ${items.length} 项开启` : "未启用" }}</span
          >
        </header>
        <ActivationNotice v-if="activation.pending.value" :message="activation.message" @retry="retryActivation" />
        <p v-if="protection.loading.value" class="loading-state" role="status">
          正在加载防恶性配置…
        </p>
        <div v-else-if="protection.error.value && !activation.pending.value" class="load-error" role="alert">
          {{ protection.error.value
          }}<button class="secondary" @click="protection.refresh">重试</button>
        </div>
        <template v-else-if="config">
          <label class="master-row">
            <span
              ><strong>行为检测总开关</strong
              ><small>关闭后暂停本组检测，保留各项设置。</small></span
            >
            <span class="switch"
              ><input
                v-model="config.enabled"
                type="checkbox"
                aria-label="启用防恶性功能"
                :disabled="protectionSaving" /><span class="slider"></span
            ></span>
          </label>
          <div class="feature-grid" :class="{ inactive: !config.enabled }">
            <div v-for="item in items" :key="item.key" class="feature-row">
              <div class="feature-text">
                <details v-if="item.brief">
                  <summary><strong>{{ item.name }}</strong></summary>
                  <small>{{ item.description }}</small>
                </details>
                <strong v-else>{{ item.name }}</strong>
                <small>{{ item.brief || item.description }}</small>
              </div>
              <label class="switch"
                ><input
                  v-model="config[item.key]"
                  type="checkbox"
                  :aria-label="item.name"
                  :disabled="!config.enabled || protectionSaving" /><span
                  class="slider"
                ></span
              ></label>
            </div>
          </div>
          <footer class="card-footer">
            <span v-if="protectionError" class="error" role="alert">{{
              protectionError
            }}</span>
            <span v-else-if="protectionSuccess" class="success" role="status">{{
              protectionSuccess
            }}</span>
            <span v-else class="hint">{{
              protectionDirty ? "有未保存的修改" : "保存后即时生效"
            }}</span>
            <button
              class="primary"
              :disabled="protectionSaving || !protectionDirty"
              @click="saveProtection"
            >
              {{ protectionSaving ? "保存中…" : "保存检测规则" }}
            </button>
          </footer>
        </template>
      </section>
      <ItemAbuseSettings class="item-abuse-section" />
    </div>
  </div>
</template>

<style scoped>
.misc-page {
  width: 100%;
  max-width: 1440px;
  margin: 0 auto;
  padding: 0;
  container: misc / inline-size;
  box-sizing: border-box;
}
.page-heading {
  margin-bottom: 20px;
}
.misc-crumb { color:var(--text-muted); font-size:12px; margin-bottom:6px }
.misc-crumb span { padding:0 6px; opacity:.6 }
h2,
h3,
p {
  margin: 0;
}
h2 {
  font-size: 22px;
  color: var(--text-primary);
}
.page-heading p,
.card-heading p {
  margin-top: 4px;
  color: var(--text-muted);
}
.settings-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) minmax(335px, 1fr);
  gap: 18px;
  align-items: start;
}
.settings-card {
  overflow: hidden;
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-sm);
  min-width: 0;
}
.card-heading {
  padding: 15px 19px;
  display: flex;
  justify-content: flex-start;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  border-bottom: 1px solid var(--border-color);
}
.card-heading svg {
  width:19px; height:19px; stroke:var(--accent); stroke-width:1.7;
  fill:none; stroke-linejoin:round; stroke-linecap:round;
}
h3 {
  font-size: 15px;
  color: var(--text-primary);
}
.status-badge {
  margin-left:auto;
  padding: 3px 10px;
  border-radius: var(--radius-sm);
  color: var(--text-muted);
  background: var(--bg-hover);
  font-size: 12px;
  white-space: nowrap;
}
.status-badge.active {
  color: var(--accent-secondary);
  background: color-mix(in srgb, var(--accent-secondary) 10%, transparent);
}
.master-row,
.feature-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}
.master-row {
  padding: 13px 20px;
  margin: 0;
  background: var(--bg-hover);
  border-bottom: 1px solid var(--border-color);
}
.master-row > span:first-child,
.feature-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
strong {
  font-size:14px;
  font-weight: 600;
  color: var(--text-primary);
}
small {
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.65;
}
.feature-grid {
  padding: 0 20px;
}
.feature-row {
  padding: 12px 0;
  border-bottom: 1px solid var(--border-light);
}
.feature-text summary { list-style:none; cursor:pointer; display:flex; align-items:center; gap:10px }
.feature-text summary::-webkit-details-marker { display:none }
.feature-text summary::after {
  content:""; width:5px; height:5px; border:solid var(--subtle); border-width:0 1.5px 1.5px 0;
  transform:translateY(-1px) rotate(45deg);
}
.feature-text details[open] summary::after { transform:rotate(225deg) }
.feature-text details[open] + small { display:none }
.feature-text details[open] small { color:var(--muted); display:block; margin-top:6px }
.feature-grid.inactive .feature-row {
  opacity: 0.6;
}
.switch {
  display: inline-flex;
  flex-shrink: 0;
  position: relative;
  width: 34px;
  height: 20px;
  margin:0;
}
.misc-page .switch input[type="checkbox"] {
  min-height: 0;
  cursor:pointer;
  position: absolute;
  opacity: 0;
  width: 100%;
  height: 100%;
  margin: 0;
}
.slider {
  width: 100%;
  height: 100%;
  border-radius: 24px;
  border: 1px solid var(--border-color);
  background: var(--bg-input);
  box-sizing: border-box;
  pointer-events: none;
}
.slider::before {
  content: "";
  position: absolute;
  width: 14px;
  height: 14px;
  left: 3px;
  top: 3px;
  background: var(--text-muted);
  border-radius: 50%;
  transition: transform 0.18s;
}
.switch input:checked + .slider {
  background: var(--accent-primary);
  border-color: var(--accent-primary);
}
.switch input:checked + .slider::before {
  transform: translateX(14px);
  background: white;
}
.switch input:focus-visible + .slider {
  outline: 2px solid var(--accent-primary);
  outline-offset: 3px;
}
.switch input:disabled {
  cursor: not-allowed;
}
.card-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
  padding: 16px 20px;
}
.card-footer > span {
  flex: 1;
  min-width: 120px;
}
button {
  font: inherit;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
  padding: 8px 14px;
  cursor: pointer;
  white-space: nowrap;
}
.primary {
  background: var(--accent-primary);
  border-color: var(--accent-primary);
  color: #fff;
}
.secondary {
  background: var(--bg-hover);
  color: var(--text-primary);
}
button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
button:focus-visible {
  outline: 2px solid var(--accent-primary);
  outline-offset: 3px;
}
.hint {
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.65;
}
.error {
  color: var(--accent-error);
}
.success {
  color: var(--accent-secondary);
}
.loading-state,
.load-error {
  padding: 24px 20px;
  color: var(--text-muted);
}
.load-error {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  color: var(--accent-error);
}
@container misc (max-width: 760px) {
  .settings-grid {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 600px) {
  .feature-grid {
    padding:0 16px;
  }
  .card-heading,
  .master-row {
    padding: 16px;
  }
  .card-footer {
    padding: 16px;
  }
}
</style>
