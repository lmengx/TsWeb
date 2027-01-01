<script setup>
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from "vue";
import { useHost } from "@tsweb/client";
import { gatedRequest } from "../utils/api.js";
import { loadItemData, getItemNameById } from "../api/itemDataApi.js";
import { coinDisplay } from "../utils/itemBalance.js";

const emit = defineEmits(["focus"]);
const host = useHost();
const report = shallowRef(null),
  busy = ref(false),
  error = ref(""),
  namesReady = ref(false);
const tab = ref("check"),
  search = ref(""),
  hours = ref(72),
  selected = ref(0);
const list = ref(null),
  limit = ref(80),
  detail = ref(false);
const tabs = { check: "优先复核", unclear: "证据不足" };
const reasons = {
  exchange: "兑换差额",
  jump: "同格倍增",
  total_jump: "总量倍增",
  doubling: "连续倍增",
  new_stack: "大额新堆叠",
  gain: "大额增加",
  repeated: "连续增加",
  money: "钱币增加",
  mismatch: "校验不符",
  conflict: "回执异常",
  npc: "NPC 交互",
};
const kinds = {
  slot: "个人槽",
  chest: "箱格",
  pickup: "地面",
  delivery: "发放槽",
};
const controller = new AbortController();
let timer;
async function refresh() {
  busy.value = true;
  error.value = "";
  try {
    const data = await gatedRequest(
      "/api/anticheat/events?review=1",
      { signal: controller.signal },
      host,
    );
    if (controller.signal.aborted) return;
    if (!data.review)
      throw new Error(
        data.error || "游戏服还不支持收支分析，请更新反作弊插件。",
      );
    if (data.pending) {
      timer = setTimeout(refresh, 1200);
      return;
    }
    report.value = data;
    if (!data.rows.some((row) => row.level === tab.value) && !selected.value)
      tab.value = data.rows[0]?.level || "check";
  } catch (e) {
    error.value = e.message || "暂时无法读取收支";
  }
  busy.value = false;
}
onMounted(() => {
  loadItemData()
    .then(() => {
      namesReady.value = true;
    })
    .catch(() => {});
  refresh();
});
onUnmounted(() => {
  controller.abort();
  clearTimeout(timer);
});
const num = (v) => Number(v).toLocaleString("zh-CN");
const name = (id) =>
  (namesReady.value && getItemNameById(id)) || (id ? "#" + id : "空格");
const image = (id) => "/plugins/data-items/client/img/img/Item_" + id + ".png";
const time = (ms) =>
  new Date(ms).toLocaleTimeString("zh-CN", { hour12: false });
const date = (ms) =>
  new Date(ms).toLocaleDateString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
  });
const money = (n) => coinDisplay(71, n)?.text.replace(/^\+/, "") || "—";
const title = (r) => reasons[r.reason] || "其他线索";
const denomination = (id) => coinDisplay(Number(id), 1)?.name || name(id);
const exchangePair = (r) => denomination(r.source || 73) + " → " + denomination(r.type);
const amountIn = (copper, id) =>
  num(copper / 100 ** (Number(id) - 71)) + " " + denomination(id);
function chainText(steps) {
  const first = steps[0], last = steps.at(-1);
  const values = [first.before ?? first.Before, ...steps.map(s => s.after ?? s.After)];
  const location = (first.slot ?? first.Slot) < 0 ? "个人合计" : "同格";
  const elapsed = (last.time ?? last.Time) - (first.time ?? first.Time);
  return location + " " + values.map(num).join(" → ") +
    (steps.length > 1 ? " · " + num(elapsed) + " 毫秒" : "");
}
const filtered = computed(() => {
  const q = search.value.trim().toLowerCase();
  const data = report.value;
  if (!data) return [];
  return data.rows.filter(
    (r) =>
      r.end >= data.asOf - hours.value * 3600000 &&
      (!q ||
        [r.player, name(r.type), "#" + r.type, title(r), r.source, r.reason === "exchange" ? exchangePair(r) : "", "E" + r.id]
          .join(" ")
          .toLowerCase()
          .includes(q)),
  );
});
const reason = ref("");
const bucket = computed(() =>
  filtered.value.filter((r) => r.level === tab.value),
);
const choices = computed(() => {
  const counts = new Map();
  for (const r of bucket.value)
    counts.set(r.reason, (counts.get(r.reason) || 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]);
});
const groups = computed(() =>
  bucket.value.filter((r) => !reason.value || r.reason === reason.value),
);
const current = computed(
  () => groups.value.find((r) => r.id === selected.value) || groups.value[0],
);
watch([search, tab, hours], () => {
  reason.value = "";
});
watch([search, tab, hours, reason], () => {
  limit.value = 80;
  selected.value = 0;
  detail.value = false;
  if (list.value) list.value.scrollTop = 0;
});
const warnings = computed(() => {
  const r = report.value;
  if (!r) return "";
  return [
    r.fault || (!r.active && "采集已停止"),
    r.coverage?.fault,
    r.coverage?.dropped && "测试流水丢失 " + num(r.coverage.dropped) + " 条",
    r.lost && "本轮观测失败或丢失 " + num(r.lost) + " 次",
    r.clipped && "上下文截断 " + num(r.clipped) + " 次",
    r.chunks && "回放容量超限 " + num(r.chunks) + " 次",
    r.omitted && "报告未展示 " + num(r.omitted) + " 组",
  ]
    .filter(Boolean)
    .join(" · ");
});
const units = (r) =>
  r.type >= 71 && r.type <= 74 && r.reason !== "conflict"
    ? money(r.amount)
    : num(r.amount) + " 件";
function summary(r) {
  switch (r.reason) {
    case "exchange":
      return "差额 +" + money(r.amount);
    case "mismatch":
      return "需核对";

    case "conflict":
      return "实发 " + num(r.amount);
    default:
      return "+" + units(r);
  }
}
function explain(r) {
  switch (r.reason) {
    case "exchange":
      return (
        exchangePair(r) + "，按相邻币种 100 比 1 折算，扣除 " +
        amountIn(r.matched, r.source || 73) + "，入账 " + amountIn(r.matched + r.amount, r.type) +
        "，多出 " + money(r.amount) + "。" +
        (r.recycled ? "其中 " + num(r.recycled) + " 笔在同格拆零后 10 秒内再次兑换。" : "") +
        "请核对双倍产出、奖励和其他同步记录。"
      );
    case "doubling":
      return (r.source === "total_chain" ? "同种同前缀物品在个人槽位中的合计" : "同格同前缀物品数量") +
        "连续两次增至上一步的至少 2 倍，间隔不超过 60 秒。合计只计触发帧，前一步见凭据。";
    case "new_stack":
      return "空格或替换物品后，新堆叠至少有 50 件未找到对应来源。请核对合成、奖励或发放记录。";
    case "total_jump":
      return "同种同前缀物品的个人槽位合计增至原数的至少 10 倍。请核对合成、奖励和管理操作。";
    case "jump":
      return (
        "同一槽位的同前缀物品增至原数的 10 倍或以上。合计有 " +
        units(r) +
        " 无法配平。请核对合成、奖励和管理操作。"
      );
    case "mismatch":
      return "客户端上报值和服务器复核值不同。可能已发生后续操作，无法按上报数量计算实际增量。";
    case "npc":
      return (
        "当时正在与 NPC #" +
        r.source +
        " 交互。" +
        (r.paid ? "关联时段观察到钱币减少 " + money(r.paid) + "。" : "") +
        "缺少可逐笔核对的订单，不能确定为购买。"
      );
    case "conflict":
      return "发放未通过回执校验，请核对授权数量、实发数量及扣款。";
    case "repeated":
      return "10 秒内至少 3 次增加，累计达到阈值。这里只合计触发帧未配平的数量，避免重复计算。";
    default:
      return (
        "按同种物品或钱币总值核对后，本组有 " +
        units(r) +
        " 未找到对应转入。合成、开袋、奖励或未留存的记录都可能解释这部分数量。"
      );
  }
}
function describe(e) {
  if (e.kind === "delivery")
    return "授权 " + (e.authorized ?? "—") + " · 实发 " + (e.delivered ?? "—");
  return num(e.before) + " → " + num(e.after);
}
</script>
<template>
  <section class="ir" :class="{ mobileDetail: detail }">
    <header>
      <div class="ir-intro">
        <h2>收支复核</h2>
        <span v-if="report"
          >已核对 {{ num(report.scanned) }} 条留存事件 · {{ date(report.asOf) }}
          {{ time(report.asOf) }} 快照</span
        >
      </div>
      <div class="ir-tools">
        <div class="ir-range">
          <button
            v-for="n in [1, 24, 72]"
            :key="n"
            :aria-pressed="hours === n"
            @click="hours = n"
          >
            {{ n }} 小时
          </button>
        </div>
        <button
          class="ir-refresh"
          :disabled="busy"
          @click="refresh"
          title="报告缓存 30 秒"
        >
          <svg
            viewBox="0 0 24 24"
            width="15"
            height="15"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path
              d="M21 4v6h-6M3 20v-6h6M4 9a8.5 8.5 0 0 1 15-3l2 4M3 14l2 4a8.5 8.5 0 0 0 15-3"
            /></svg
          >{{ busy ? "解析中" : "刷新" }}
        </button>
      </div>
    </header>
    <div v-if="error" class="ir-warn" role="alert">{{ error }}</div>
    <div v-if="busy && !report" class="ir-empty">
      正在服务器上核对槽位变化与发放记录…
    </div>
    <template v-if="report">
      <div class="ir-filter">
        <div class="ir-tabs">
          <button
            v-for="(label, key) in tabs"
            :key="key"
            :class="key"
            :aria-pressed="tab === key"
            @click="tab = key"
          >
            <i></i>{{ label }}
            <b>{{ num(filtered.filter((r) => r.level === key).length) }}</b>
          </button>
        </div>
        <label>
          <svg
            viewBox="0 0 24 24"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <circle cx="10" cy="10" r="7" />
            <path d="m15 15 6 6" />
          </svg>
          <input
            type="search"
            aria-label="搜索收支"
            placeholder="玩家、物品、编号或来源"
            v-model="search"
          />
        </label>
      </div>
      <div v-if="choices.length > 1 || reason" class="ir-choices">
        <button :aria-pressed="!reason" @click="reason = ''">全部线索</button>
        <button
          v-for="[key, n] of choices"
          :key="key"
          :aria-pressed="reason === key"
          @click="reason = reason === key ? '' : key"
        >
          {{ reasons[key] }} {{ n }}
        </button>
      </div>
      <div class="ir-grid" :class="tab" v-if="current">
        <div class="ir-list">
          <div class="ir-row ir-head">
            <span>最近时间</span><span>玩家</span><span>物品与线索</span
            ><span>未配平量</span>
          </div>
          <div class="ir-body" ref="list">
            <button
              class="ir-row"
              v-for="r in groups.slice(0, limit)"
              :key="r.id"
              :aria-pressed="current.id === r.id"
              @click="
                selected = r.id;
                detail = true;
              "
            >
              <span class="ir-date"
                >{{ time(r.end) }}<small>{{ date(r.end) }}</small></span
              >
              <span class="ir-who" :title="r.player">{{ r.player }}</span>
              <span class="ir-item">
                <img
                  :key="r.type"
                  :src="image(r.type)"
                  alt=""
                  @error="$event.target.style.visibility = 'hidden'"
                />
                <span
                  ><b>{{ name(r.type) }}</b
                  ><small>{{ r.reason === "exchange" ? exchangePair(r) : title(r) }}</small></span
                >
              </span>
              <span class="ir-amount" :title="summary(r)"
                >{{ summary(r)
                }}<small v-if="r.count > 1"
                  >{{ num(r.count) }} 笔合并</small
                ></span
              >
            </button>
            <button
              v-if="groups.length > limit"
              class="ir-more"
              @click="limit += 80"
            >
              继续查看 · 剩余 {{ groups.length - limit }} 组
            </button>
          </div>
        </div>
        <div class="ir-detail" role="region" aria-label="核对详情" :key="current.id">
          <button class="ir-back" @click="detail = false">‹ 返回列表</button>
          <div class="ir-badge">
            <strong><i></i>{{ title(current) }}</strong
            ><span>共 {{ current.count }} 笔</span>
          </div>
          <h3>{{ current.player }}</h3>
          <div>
            {{ date(current.ms) }} {{ time(current.ms) }}
            <template v-if="current.end !== current.ms"
              >至 {{ time(current.end) }}</template
            >
          </div>
          <div class="ir-total">
            <span
              >{{ name(current.type) }} <small>#{{ current.type }}</small></span
            ><b>{{ summary(current) }}</b>
          </div>
          <p>{{ explain(current) }}</p>
          <div class="ir-proof">
            原始凭据 <small>节选 · 点击定位流水</small>
          </div>
          <button
            class="ir-event"
            v-for="e in current.evidence"
            :key="e.id"
            @click="emit('focus', e.id)"
          >
            <span
              >{{ name(e.type) }} · {{ kinds[e.kind] }} {{ e.slot
              }}<b>{{ describe(e) }}</b></span
            >
            <span v-if="e.steps?.length">
              {{ chainText(e.steps) }}
            </span>
            <span v-if="e.accumulated != null"
              >10 秒累计
              {{ units({ ...current, amount: e.accumulated }) }}</span
            >
            <span v-if="e.actual"
              >实际 {{ name(e.actual.type ?? e.actual.Type) }} × {{ e.actual.count ?? e.actual.Count }}</span
            >
            <span v-if="e.price != null"
              >报价 {{ money(e.price) }} · 实扣 {{ money(e.paid) }}</span
            >
            <small
              >{{ time(e.ms) }}.{{ String(e.ms % 1000).padStart(3, "0") }}
              <em>E{{ e.id }} ↗</em></small
            >
          </button>
        </div>
      </div>
      <div v-else class="ir-empty">
        {{ search ? "没有匹配的记录" : "所选时间内没有此类记录" }}
      </div>
      <footer>
        <span v-if="report.coverage?.enabled" :title="'本次启动已写入 '+num(report.coverage.written)+' 行，含判定和会话标记'">
          {{ report.coverage.active ? '全量测试采集中' : '全量测试已停止' }} · {{ (report.coverage.bytes / 1048576).toFixed(2) }} MiB · 不自动处罚
        </span>
        <span v-else>仅展示待核对事件及必要凭据 · 不自动处罚</span>
        <span
          v-if="warnings"
          class="ir-warn"
          title="留存可能不完整，缺少来源不能证明违规"
          >{{ warnings }}</span
        >
      </footer>
    </template>
  </section>
</template>
<style scoped>
.ir {
  --line: var(--border-color);
  --dim: var(--text-muted);
  --paper: var(--surface-solid, var(--bg-card));
  --ink: var(--text-primary);
  --brand: var(--accent-primary);
  --tint: color-mix(in srgb, var(--brand) 10%, var(--paper));
  flex: 1;
  min-height: 0;
  color: var(--ink);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  display: flex;
  flex-direction: column;
  gap: 14px;
  container-type: inline-size;
}
.ir * {
  box-sizing: border-box;
}
.ir button,
.ir input {
  font: inherit;
  border: 0;
  background: none;
  color: inherit;
  padding: 0;
  min-width: 0;
}
.ir button {
  cursor: pointer;
}
.ir button:disabled {
  opacity: 0.65;
  cursor: progress;
}
.ir header,
.ir-intro,
.ir-tools,
.ir-refresh,
.ir-tabs,
.ir-range,
.ir-filter,
.ir label,
.ir-badge,
.ir-total,
.ir-proof,
.ir footer,
.ir-event span,
.ir-event small {
  display: flex;
  align-items: center;
  gap: 10px;
}
.ir header,
.ir-filter,
.ir-badge,
.ir-total,
.ir-proof,
.ir footer,
.ir-event span,
.ir-event small {
  justify-content: space-between;
}
.ir-intro,
.ir-badge,
.ir .ir-detail,
.ir footer,
.ir small,
.ir-head {
  color: var(--dim);
  font-size: 12px;
}
.ir h2,
.ir h3 {
  color: var(--ink);
  font-size: 18px;
  margin: 0;
}
.ir-range,
.ir-refresh,
.ir label,
.ir-list,
.ir .ir-detail {
  background: var(--paper);
  border: 1px solid var(--line);
  border-radius: 10px;
}
.ir-range {
  padding: 3px;
  gap: 2px;
}
.ir-range button,
.ir button.ir-refresh {
  border-radius: 7px;
  padding: 5px 11px;
  white-space: nowrap;
}
.ir button.ir-refresh {
  height: 36px;
  border: 1px solid var(--line);
  background: var(--paper);
  gap: 6px;
}
.ir-range button[aria-pressed="true"],
.ir button:hover {
  background: var(--tint);
  color: var(--brand);
}
.ir label {
  width: clamp(200px, 30%, 350px);
  height: 36px;
  padding: 0 11px;
  color: var(--dim);
  gap: 8px;
}
.ir label:focus-within {
  border-color: var(--brand);
}
.ir input {
  flex: 1;
  color: var(--ink);
  outline: none;
}
.ir input::placeholder {
  color: var(--dim);
}
.ir .check {
  --dot: #ed9845;
}
.ir .unclear {
  --dot: #8b96b1;
}
.ir i {
  width: 7px;
  height: 7px;
  background: var(--dot);
  display: inline-block;
  border-radius: 50%;
  margin-right: 7px;
}
.ir-tabs {
  gap: 6px;
}
.ir-tabs button {
  border-radius: 8px;
  color: var(--dim);
  padding: 8px 11px;
  white-space: nowrap;
  border: 1px solid transparent;
}
.ir-tabs b {
  margin-left: 5px;
}
.ir-tabs button[aria-pressed="true"] {
  background: var(--paper);
  border-color: var(--line);
  color: var(--ink);
  font-weight: 600;
}
.ir-choices {
  display: flex;
  gap: 7px;
  white-space: nowrap;
  overflow-x: auto;
  flex-shrink: 0;
  scrollbar-width: thin;
}
.ir-choices button {
  flex: none;
  font-size: 12px;
  padding: 5px 9px;
  border-radius: 6px;
  color: var(--dim);
}
.ir-choices button[aria-pressed="true"] {
  background: var(--tint);
  color: var(--brand);
}
.ir-grid {
  grid-template-rows: minmax(0, 1fr);
  min-height: 0;
  display: grid;
  flex: 1;
  grid-template-columns: minmax(0, 1fr) clamp(310px, 33%, 430px);
  gap: 14px;
}
.ir-list,
.ir .ir-detail {
  overflow: hidden;
}
.ir-list {
  display: flex;
  flex-direction: column;
}
.ir-body,
.ir .ir-detail {
  overflow: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--line) transparent;
  overscroll-behavior: contain;
}
.ir .ir-row {
  width: 100%;
  display: grid;
  grid-template-columns: 74px minmax(0, 1fr) minmax(0, 1.6fr) minmax(
      85px,
      0.85fr
    );
  text-align: left;
  align-items: center;
  gap: 10px;
  padding: 11px 17px;
  border-bottom: 1px solid var(--line);
  border-radius: 0;
}
.ir .ir-head {
  background: color-mix(in srgb, var(--dim) 6%, transparent);
}
.ir .ir-row[aria-pressed="true"] {
  background: var(--tint);
  box-shadow: inset 3px 0 var(--brand);
  color: var(--ink);
}
.ir-item {
  display: flex;
  align-items: center;
  gap: 10px;
}
.ir-item img {
  width: 26px;
  height: 26px;
  object-fit: contain;
  image-rendering: pixelated;
}
.ir-row small {
  display: block;
  margin-top: 3px;
}
.ir-row span,
.ir-item b,
.ir-row small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ir-item b {
  display: block;
  font-weight: 500;
}
.ir-row span:last-child {
  text-align: right;
}
.ir-item span:last-child {
  text-align: left;
  min-width: 0;
}
.ir-amount {
  font-weight: 600;
}
.ir button.ir-more,
.ir-empty {
  width: 100%;
  padding: 24px;
  text-align: center;
  color: var(--dim);
}
.ir-empty {
  flex: 1;
  display: grid;
  place-items: center;
}
.ir .ir-detail {
  display: block;
  padding: 20px;
  overflow-wrap: anywhere;
}
.ir-badge strong,
.ir-proof {
  color: var(--ink);
  font-size: 14px;
  font-weight: 600;
}
.ir h3 {
  margin: 18px 0 6px;
}
.ir-total {
  font-size: 14px;
  color: var(--ink);
  margin: 18px 0 12px;
  padding: 12px;
  background: var(--tint);
  border-radius: 8px;
}
.ir-total b {
  white-space: nowrap;
}
.ir p {
  line-height: 1.8;
  margin: 0;
  font-size: 13px;
}
.ir-proof {
  margin: 20px 0 4px;
  padding: 15px 0 5px;
  border-top: 1px solid var(--line);
}
.ir-proof small {
  font-weight: 400;
}
.ir button.ir-event {
  display: block;
  text-align: left;
  width: 100%;
  padding: 10px 8px;
  border-radius: 6px;
  color: var(--ink);
  font-size: 13px;
  line-height: 1.6;
}
.ir-event b {
  white-space: nowrap;
}
.ir-event em {
  font-style: normal;
  color: var(--brand);
}
.ir .ir-warn {
  color: color-mix(in srgb, #e79433 76%, var(--ink));
  font-size: 12px;
}
.ir-back {
  display: none;
}
@container (max-width:920px) {
  .ir-intro {
    flex-direction: column;
    align-items: flex-start;
    gap: 3px;
  }
  .ir-grid {
    grid-template-columns: minmax(0, 1fr) 300px;
    gap: 9px;
  }
  .ir .ir-detail {
    padding: 14px;
  }
  .ir .ir-row {
    padding: 10px;
    grid-template-columns: 61px minmax(0, 1fr) minmax(0, 1.5fr) 80px;
    gap: 6px;
  }
  .ir-item {
    gap: 6px;
  }
  .ir-tabs button {
    padding: 8px;
  }
}
@container (max-width:735px) {
  .ir-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .ir-filter,
  .ir footer {
    flex-wrap: wrap;
    gap: 6px;
  }
  .ir label {
    width: 100%;
  }
  .ir .ir-detail,
  .mobileDetail .ir-list,
  .mobileDetail .ir-filter,
  .mobileDetail .ir-choices {
    display: none;
  }
  .mobileDetail .ir-detail,
  .ir-back {
    display: block;
  }
  .ir button.ir-back {
    color: var(--brand);
    margin-bottom: 12px;
  }
  .ir header {
    flex-wrap: wrap;
  }
  .ir-tabs {
    gap: 0;
    width: 100%;
    justify-content: space-between;
    overflow: auto;
  }
  .ir-tabs button {
    font-size: 12px;
    padding: 7px 5px;
  }
  .ir-tabs b {
    margin-left: 0;
  }
}
@container (max-width:475px) {
  .ir .ir-row {
    grid-template-columns: 1fr 1fr;
    gap: 5px 9px;
  }
  .ir .ir-head {
    display: none;
  }
  .ir-date {
    grid-column: 2;
    grid-row: 1;
    text-align: right;
    font-size: 12px;
    color: var(--dim);
  }
  .ir-date small {
    display: inline;
    margin-left: 5px;
  }
  .ir-who {
    grid-column: 1;
    grid-row: 1;
  }
  .ir-item img {
    width: 20px;
    height: 20px;
  }
  .ir-tools {
    width: 100%;
    justify-content: space-between;
  }
  .ir-tabs i {
    display: none;
  }
}
</style>
