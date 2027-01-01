<script setup>
import { computed, ref, watch } from "vue";
import { useHost, useResource, useDirtyGuard } from "@tsweb/client";
import { gatedCall, useActivation } from "../utils/activation.js";

const host = useHost();
const activation = useActivation(host);
const fields = ["multiChest", "itemFlood", "rangeViolationThreshold", "rangeDistanceTiles", "dropRateLimit", "dropsPerSecond", "luckyCoinDropsPerSecond", "fishingReelLimit", "fishingReelIntervalMs"];
function unwrap(result) {
  if (!result || result.error || result.success === false || Number(result.status) >= 400)
    throw new Error(result?.error || result?.message || "物品与多箱保护配置加载失败");
  if (result.config) return unwrap(result.config);
  if (fields.some(key => result[key] === undefined)) throw new Error("游戏服配置不完整，请更新 AntiCheat.dll");
  return Object.fromEntries(fields.map(key => [key, result[key]]));
}
const resource = useResource(async signal => unwrap(await gatedCall(host, "/api/anticheat/item-abuse", { signal })), { server: true });
const config = ref(null), saved = ref(null), saving = ref(false), error = ref(""), success = ref("");
watch(resource.data, value => {
  config.value = value ? { ...value } : null;
  saved.value = value ? { ...value } : null;
  error.value = success.value = "";
});
const dirty = computed(() => JSON.stringify(config.value) !== JSON.stringify(saved.value));
const valid = computed(() => config.value && [["rangeViolationThreshold", 10000], ["rangeDistanceTiles", 1000], ["dropsPerSecond", 10000], ["luckyCoinDropsPerSecond", 10000], ["fishingReelIntervalMs", 60000]]
  .every(([key, max]) => Number.isInteger(config.value[key]) && config.value[key] >= 1 && config.value[key] <= max));
useDirtyGuard(() => dirty.value || saving.value);
async function save() {
  if (!valid.value || saving.value) return;
  saving.value = true;
  error.value = success.value = "";
  const serverId = host.state.serverId;
  const payload = { ...config.value };
  try {
    const result = unwrap(await gatedCall(host, "/api/anticheat/item-abuse/set", { method: "POST", json: payload, headers: { "x-server-id": serverId } }));
    if (host.state.serverId !== serverId) return;
    saved.value = result;
    success.value = "物品与多箱保护已保存";
  } catch (e) {
    if (host.state.serverId === serverId) error.value = e.message;
  } finally { saving.value = false; }
}
</script>

<template>
  <section class="abuse-card" aria-labelledby="abuse-title" :aria-busy="resource.loading.value">
    <header>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5M12 12v10"/></svg>
      <h3 id="abuse-title">物品与多箱保护</h3>
    </header>
    <p v-if="resource.loading.value" class="message" role="status">正在加载物品与多箱配置…</p>
    <div v-else-if="resource.error.value && !activation.pending.value" class="message error" role="alert">
      {{ resource.error.value }}<button @click="resource.refresh">重试</button>
    </div>
    <template v-else-if="config">
      <div class="abuse-grid">
        <details>
          <summary><strong>多箱保护（防双箱）</strong><span>{{ config.multiChest ? '已开启' : '已关闭' }}</span></summary>
          <label class="toggle-row">
            <strong>启用此项保护</strong>
            <input v-model="config.multiChest" type="checkbox" aria-label="多箱保护（防双箱）" :disabled="saving" />
          </label>
          <p>拦截未关箱就打开另一箱、伪造箱子切换及多人同时访问同一箱的请求。</p>
          <small>触发后关闭当前箱子；正常关箱和改名可用。</small>
        </details>
        <details>
          <summary><strong>防物品洪水</strong><span>{{ config.itemFlood ? config.rangeViolationThreshold + ' 次 / 5 秒' : '已关闭' }}</span></summary>
          <label class="toggle-row">
            <strong>启用此项保护</strong>
            <input v-model="config.itemFlood" type="checkbox" aria-label="防物品洪水" :disabled="saving" />
          </label>
          <p>拦截超出距离限制的丢出请求。5 秒内违规达到阈值时踢出。</p>
          <div class="fields">
            <label>违规阈值 <span><input v-model.number="config.rangeViolationThreshold" aria-label="5 秒内违规阈值" type="number" min="1" max="10000" step="1" :disabled="saving || !config.itemFlood" />次 / 5 秒</span></label>
            <label>检测距离 <span><input v-model.number="config.rangeDistanceTiles" aria-label="物品检测距离" type="number" min="1" max="1000" step="1" :disabled="saving || !config.itemFlood" />格</span></label>
          </div>
          <small>自动掉落按装备或弹幕核验。来源不明的单个星云强化焰和魔力斗篷星星仅拦截，不累计越界次数。幸运币生效时钱币免检距离。丢出频率单独计算。</small>
        </details>
        <details>
          <summary><strong>物品丢出限流</strong><span>{{ config.dropRateLimit ? config.dropsPerSecond + ' 次 / 秒' : '已关闭' }}</span></summary>
          <label class="toggle-row">
            <strong>启用此项保护</strong>
            <input v-model="config.dropRateLimit" type="checkbox" aria-label="物品丢出限流" :disabled="saving" />
          </label>
          <p>按滚动 1 秒窗口统计新丢出的物品堆，超过上限即拦截并踢出。</p>
          <div class="fields">
            <label>每秒上限 <span><input v-model.number="config.dropsPerSecond" aria-label="每秒丢出上限" type="number" min="1" max="10000" step="1" :disabled="saving || !config.dropRateLimit" />次 / 秒</span></label>
          </div>
          <small>默认允许 10 次，第 11 次踢出；一次丢出一堆计 1 次，拾取与已有物品同步不计数。</small>
        </details>
        <details>
          <summary><strong>幸运币钱币兼容</strong><span>{{ config.itemFlood || config.dropRateLimit ? config.luckyCoinDropsPerSecond + ' 堆 / 秒' : '未生效' }}</span></summary>
          
          <p>幸运币、钱币戒指或贪婪戒指在当前可用饰品栏生效时，四种钱币可在任意距离生成，单独按滚动 1 秒窗口限频。</p>
          <div class="fields">
            <label>钱币每秒上限 <span><input v-model.number="config.luckyCoinDropsPerSecond" aria-label="幸运币钱币每秒上限" type="number" min="1" max="10000" step="1" :disabled="saving || (!config.itemFlood && !config.dropRateLimit)" />堆 / 秒</span></label>
          </div>
          <small>默认 60 堆，超频静默丢弃，不提示、不踢出、不累计违规；手动丢钱共用此额度，不占普通物品额度。背包、时装及未生效装备不算佩戴，原版共享装备按实际生效结果判断。防物品洪水与物品丢出限流均关闭时，此限制也关闭。</small>
        </details>
        <details>
          <summary><strong>抛竿与渔获限制</strong><span>{{ config.fishingReelLimit ? config.fishingReelIntervalMs + ' 毫秒' : '已关闭' }}</span></summary>
          <label class="toggle-row">
            <strong>启用此项保护</strong>
            <input v-model="config.fishingReelLimit" type="checkbox" aria-label="抛竿与渔获限制" :disabled="saving" />
          </label>
          <p>抛竿或等待同步时，同类活动浮标超过 2 个则石化 3 秒。两次有物品渔获的回收间隔不足时，阻止后一次获得物品，并禁用该玩家 5 秒；空杆不计数。</p>
          <div class="fields">
            <label>最短渔获间隔 <span><input v-model.number="config.fishingReelIntervalMs" aria-label="最短渔获间隔" type="number" min="1" max="60000" step="1" :disabled="saving || !config.fishingReelLimit" />毫秒</span></label>
          </div>
          <small>多鱼线检测仅施加石化；渔获间隔默认 500 毫秒，空杆不会重置间隔。</small>
        </details>
      </div>
      <footer>
        <span v-if="error" class="error" role="alert">{{ error }}</span>
        <span v-else-if="!valid" class="error" role="alert">次数须为 1–10000 的整数，距离须为 1–1000 格，渔获间隔须为 1–60000 毫秒的整数。</span>
        <span v-else-if="success" class="success" role="status">{{ success }}</span>
        <span v-else>{{ dirty ? "有未保存的修改" : "各项保护独立生效" }}</span>
        <button class="primary" :disabled="saving || !dirty || !valid" @click="save">{{ saving ? "保存中…" : "保存物品与多箱配置" }}</button>
      </footer>
    </template>
  </section>
</template>

<style scoped>
.abuse-card { background: var(--bg-card); border: 1px solid var(--border-color); border-radius: var(--radius-lg); box-shadow: var(--shadow-sm); overflow: hidden; min-width: 0; }
header { padding: 15px 19px; display:flex; align-items:center; gap:12px; border-bottom: 1px solid var(--border-color); }
header svg { width:19px; height:19px; fill:none; stroke:var(--cyan); stroke-linejoin:round; stroke-width:1.7 }
h3 { margin: 0; font-size: 15px; color: var(--text-primary); }
p { margin: 6px 0 0; color: var(--text-muted); font-size: 13px; line-height: 1.7; }
.abuse-grid { padding:0 19px }
details + details { border-top:1px solid var(--border-light) }
details[open] { padding-bottom:16px }
summary { padding:14px 0; cursor:pointer; display:flex; align-items:center; gap:10px; list-style:none }
summary::-webkit-details-marker { display:none }
summary strong { font-size:13px }
summary span { margin-left:auto; font-size:12px; color:var(--muted); white-space:nowrap }
summary::after { content:""; width:6px; height:6px; border:solid var(--subtle); border-width:0 1.5px 1.5px 0; transform:rotate(-45deg) }
details[open] summary::after { transform:rotate(45deg) }
summary:hover strong, details[open] summary strong { color:var(--accent) }
.toggle-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
strong { color: var(--text-primary); font-weight: 600; font-size: 14px; }
input[type=checkbox] { width: 18px; height: 18px; accent-color: var(--accent-primary); flex-shrink: 0; }
small { display: block; color: var(--text-muted); font-size: 12px; line-height: 1.7; margin-top: 12px; }
.fields { margin-top: 16px; display: grid; gap: 12px; }
.fields label { display: flex; align-items: center; flex-wrap: wrap; justify-content: space-between; gap: 8px; color: var(--text-primary); font-size: 13px; }
.fields span { display: flex; align-items: center; gap: 8px; color: var(--text-muted); }
input[type=number] { width: 80px; padding: 8px; box-sizing: border-box; background: var(--bg-input); color: var(--text-primary); border: 1px solid var(--border-color); border-radius: var(--radius-sm); font: inherit; }
input:focus-visible, button:focus-visible { outline: 2px solid var(--accent-primary); outline-offset: 2px; }
input:disabled { opacity: .5; }
footer { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px; padding: 16px 20px; border-top: 1px solid var(--border-color); color: var(--text-muted); font-size: 12px; }
button { padding: 8px 14px; border: 1px solid var(--border-color); border-radius: var(--radius-sm); background: var(--bg-hover); color: var(--text-primary); cursor: pointer; font: inherit; }
button.primary { background: var(--accent-primary); border-color: var(--accent-primary); color: #fff; }
button:disabled { opacity: .5; cursor: not-allowed; }
.message { padding: 24px 20px; display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
.error { color: var(--accent-error); }
.success { color: var(--accent-secondary); }
@media(max-width: 600px) { header, footer { padding: 16px; } .abuse-grid { padding:0 16px } }
</style>
