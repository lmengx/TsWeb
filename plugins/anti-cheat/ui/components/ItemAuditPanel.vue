<script setup>
import { computed, ref, shallowRef, onMounted, onUnmounted } from "vue";
import { useHost } from "@tsweb/client";
import { gatedRequest } from "../utils/api.js";
import { getItemNameById, loadItemData } from "../api/itemDataApi.js";
import { coinDisplay } from "../utils/itemBalance.js";
import {
  kinds,
  triggers,
  results,
  MAX_ROWS,
  collectRows,
  decodeRow,
  auditFiles,
} from "../utils/auditPack.js";
import { auditZip } from "../utils/auditZip.js";

const host = useHost();
const props = defineProps({ initialFocus: { type: String, default: "" } });
const focus = ref(props.initialFocus);
const player = ref(""),
  minutes = ref(1440),
  from = ref(""),
  until = ref(""),
  rows = shallowRef([]),
  first = shallowRef(null);
const selected = ref(null),
  error = ref(""),
  busy = ref(false),
  exporting = ref(false);
const progress = ref(0),
  ready = ref(false),
  message = ref(""),
  dialog = ref();
// Keep cursor order separate from display order. Buffered events can be
// committed after newer receipts.
const timeline = computed(() =>
  [...rows.value].sort((a, b) => b.ms - a.ms || b.id - a.id),
);
const current = computed(() => rows.value.find((e) => e.id === selected.value));
const remaining = computed(() => (first.value?.total || 0) - rows.value.length);
const controller = new AbortController();
const range = computed(() =>
  first.value
    ? {
        start: first.value.start,
        end: first.value.end,
        upper: first.value.upper,
        player: first.value.selectedPlayer,
      }
    : {},
);
const clock = (ms) =>
  new Date(ms).toLocaleTimeString("zh-CN", { hour12: false });
const date = (ms) =>
  new Date(ms).toLocaleDateString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
  });
const labels = {
  inventory: "个人物品",
  trash: "垃圾槽",
  "Challenger/quiver": "挑战者 · 箭袋",
  item: "物品限制",
  proj: "弹幕限制",
};
const source = (e) => labels[e.source] || e.source || kinds[e.kind];
const item = (e) => e.after.type || e.before.type;
const name = (id) => (ready.value && getItemNameById(id)) || "物品 #" + id;
const qty = (s) =>
  s.count && coinDisplay(s.type, s.count)
    ? coinDisplay(s.type, s.count).text.replace(/^\+/, "")
    : s.type
      ? name(s.type) +
        (s.count ? " × " + s.count : "") +
        (s.prefix ? " · 前缀 " + s.prefix : "")
      : "空";
const money = (n) => coinDisplay(71, n)?.text.replace(/^\+/, "") || "0 铜币";
const statusClass = (e) =>
  e.trigger || ["review", "unverified", "kick", "ban"].includes(e.result)
    ? "warn"
    : ["verified", "committed"].includes(e.result)
      ? "ok"
      : "";
const icon = (id) => "/plugins/data-items/client/img/img/Item_" + id + ".png";
function change(e) {
  if (
    e.kind === "slot" &&
    item(e) >= 71 &&
    item(e) <= 74 &&
    (!e.before.type || !e.after.type || e.before.type === e.after.type)
  )
    return coinDisplay(item(e), e.after.count - e.before.count)?.text;
  if (e.kind === "delivery")
    return "实发 " + e.delivered + " / 授权 " + e.authorized;
  if (e.kind === "fishing") return "鱼漂 #" + e.slot;
  if (e.kind === "action") return "规则记录";
  if (e.kind === "craft_material") return "扣除 " + e.before.count;
  if (e.kind === "pickup") return "拾取 " + e.before.count;
  if (e.kind === "baseline") return "初始 " + e.after.count;
  if (!item(e)) return "—";
  if (e.before.type && e.after.type && e.before.type !== e.after.type)
    return "替换 × " + e.after.count;
  return e.before.count + " → " + e.after.count;
}
async function page(params) {
  const query = new URLSearchParams(params);
  const data = await gatedRequest(
    "/api/anticheat/events?" + query,
    { signal: controller.signal },
    host,
  );
  if (controller.signal.aborted) throw new Error("已切换服务器");
  if (!Array.isArray(data.rows)) throw new Error(data.error || "无法读取流水");
  return { ...data, rows: data.rows.map(decodeRow) };
}
async function load(more = false) {
  if (busy.value || exporting.value) return;
  busy.value = true;
  error.value = "";
  message.value = "";
  try {
    if (!more) {
      rows.value = [];
      first.value = null;
      selected.value = null;
      const selectedPlayer = player.value.trim();
      const interval = { minutes: minutes.value };
      if (focus.value.trim()) {
        if (!/^E?[1-9]\d*$/i.test(focus.value.trim()))
          throw new Error("请填写事件编号，如 E18327");
        interval.focus = focus.value.trim().replace(/^E/i, "");
      } else if (!minutes.value) {
        const start = Date.parse(from.value),
          end = Date.parse(until.value);
        if (!(
          start < end &&
          start >= Date.now() - 72 * 3600000 &&
          end <= Date.now()
        ))
          throw new Error("请选择最近 72 小时内的起止时间");
        Object.assign(interval, { start, end });
      }
      const d = await page({ size: 80, player: selectedPlayer, ...interval });
      first.value = { ...d, selectedPlayer: d.player ?? selectedPlayer };
      if (interval.focus) {
        while (
          !d.rows.some((r) => r.id === Number(interval.focus)) &&
          d.rows.length < d.total
        ) {
          const more = await page({
            ...range.value,
            size: 500,
            before: d.rows.at(-1).id,
          });
          if (
            more.world !== d.world ||
            more.server !== d.server ||
            more.upper !== d.upper ||
            !more.rows.length ||
            more.rows[0].id >= d.rows.at(-1).id
          )
            throw new Error("事件已过期，请刷新");
          d.rows.push(...more.rows);
        }
      }
      if (interval.focus && !d.rows.some(r => r.id === Number(interval.focus)))
        throw new Error("未找到指定事件，请核对编号");
      rows.value = d.rows;
      selected.value = (
        d.rows.find((e) => e.id === Number(interval.focus)) ||
        d.rows.find((e) => e.trigger || e.result === "review" || e.result === "unverified") ||
        d.rows[0]
      )?.id;
    } else {
      const d = await page({
        ...range.value,
        size: 80,
        before: rows.value.at(-1).id,
      });
      if (
        d.server !== first.value.server ||
        d.world !== first.value.world ||
        d.upper !== first.value.upper ||
        !d.rows.length
      )
        throw new Error("数据范围已变化，请刷新");
      rows.value = rows.value.concat(d.rows);
      if (rows.value.length > first.value.total)
        throw new Error("流水已变化，请刷新");
    }
  } catch (e) {
    if (!controller.signal.aborted) error.value = e.message;
  } finally {
    busy.value = false;
  }
}
async function download() {
  exporting.value = true;
  progress.value = 0;
  error.value = "";
  message.value = "";
  try {
    const d = first.value;
    const batch = await collectRows(
      d,
      (before) => page({ ...range.value, size: 500, before }),
      (n) => (progress.value = n),
    );
    progress.value = batch.rows.length;
    const blob = await auditZip(auditFiles(d, batch, getItemNameById));
    if (controller.signal.aborted) return;
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "item-audit-" + d.end + ".zip";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    message.value = "已生成脱敏审计包 · " + batch.rows.length + " 条事件";
  } catch (e) {
    if (!controller.signal.aborted) error.value = e.message;
  } finally {
    exporting.value = false;
    dialog.value?.close();
  }
}
onMounted(() => {
  load();
  loadItemData().then(() => (ready.value = true));
});
onUnmounted(() => controller.abort());
</script>

<template>
  <section class="flow">
    <form class="controls" @submit.prevent="load()">
      <input
        v-model="focus"
        class="event-id"
        placeholder="事件编号"
        aria-label="事件编号"
        title="输入编号定位玩家及前后 30 秒"
        :disabled="busy || exporting"
        @change="load()"
      />
      <input
        v-if="!focus"
        v-model="player"
        placeholder="输入完整玩家名"
        aria-label="完整玩家名"
        :disabled="busy || exporting"
        @change="load()"
      />
      <select
        v-if="!focus"
        v-model="minutes"
        aria-label="流水范围"
        :disabled="busy || exporting"
        @change="
          minutes ? load() : ((first = null), (rows = []), (selected = null))
        "
      >
        <option
          v-for="n in [5, 15, 60, 360, 1440, 2880, 4320]"
          :key="n"
          :value="n"
        >
          最近 {{ n < 60 ? n + " 分钟" : n / 60 + " 小时" }}
        </option>
        <option :value="0">自定义时间</option>
      </select>
      <template v-if="!minutes && !focus">
        <input
          type="datetime-local"
          aria-label="开始时间"
          v-model="from"
          :disabled="busy || exporting"
        />
        <input
          type="datetime-local"
          aria-label="结束时间"
          v-model="until"
          :disabled="busy || exporting"
        />
      </template>
      <span v-if="focus" class="lookup">定位前后 30 秒</span>
      <button :disabled="busy || exporting">
        {{ busy ? "读取中…" : "刷新" }}
      </button>
      <button
        class="primary"
        type="button"
        :disabled="!first?.total || busy || exporting"
        @click="dialog.showModal()"
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          aria-hidden="true"
        >
          <path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5" />
        </svg>
        导出 AI 审计包
      </button>
    </form>
    <div v-if="error" role="alert" class="hint warn">{{ error }}</div>
    <div v-if="message" class="hint ok" role="status">{{ message }}</div>
    <div
      v-if="first && (first.lost || !first.active || first.fault)"
      class="hint warn"
    >
      采集可能不完整 ·
      {{
        first.fault || "本轮丢失或观测失败 " + first.lost + " 次"
      }}，请勿仅凭缺少来源做判断。
    </div>
    <div v-if="first?.clipped" class="hint warn">内存核对窗口截断 {{ first.clipped }} 次，部分来源可能未能匹配。</div>
    <div v-if="first" class="caption">
      <span
        ><b>{{ first.total.toLocaleString() }}</b> 条事件 ·
        {{ first.selectedPlayer || "全部玩家" }} · {{ date(first.start) }}
        {{ clock(first.start) }} 至 {{ date(first.end) }}
        {{ clock(first.end) }}</span
      >
      <span title="定位范围为前后各 30 秒，仅展示已留存的证据。">{{ first.exceptionsOnly ? "新版仅保存待核对事件及必要凭据" : "旧版采集" }} · 仅供复核</span>
    </div>
    <div v-if="rows.length" class="audit-grid">
      <div class="list">
        <div class="event head">
          <span>时间</span><span>玩家</span><span>事件与物品</span
          ><span>数量变化</span><span>观测结果</span>
        </div>
        <button
          v-for="e in timeline"
          :key="e.id"
          class="event line"
          :aria-pressed="e.id === selected"
          @click="selected = e.id"
        >
          <span class="time"
            >{{ clock(e.ms) }}<small>{{ date(e.ms) }}</small></span
          >
          <span class="who" :title="e.player">{{ e.player }}</span>
          <span class="what">
            <span class="sprite"
              ><img
                v-if="item(e)"
                :src="icon(item(e))"
                loading="lazy"
                alt=""
                @error="$event.target.hidden = true"
              /><span v-else>—</span></span
            >
            <span
              >{{ item(e) ? name(item(e)) : kinds[e.kind]
              }}<small
                >{{ source(e) }}{{ e.slot >= 0 ? " · #" + e.slot : "" }}</small
              ></span
            >
          </span>
          <span class="change">{{ change(e) }}</span
          ><span class="tag" :class="statusClass(e)">{{
            e.trigger ? "净增复核" : results[e.result]
          }}</span>
        </button>
        <button
          v-if="remaining > 0"
          class="more"
          :disabled="busy"
          @click="load(true)"
        >
          加载更早的事件 · 还有 {{ remaining }} 条
        </button>
      </div>
      <div class="evidence" v-if="current" :key="current.id">
        <div class="eyebrow">
          <b>事件详情</b><span>E{{ current.id }}</span>
        </div>
        <div class="identity">
          <strong>{{ current.player }}</strong
          ><span class="tag" :class="statusClass(current)">{{
            results[current.result]
          }}</span>
        </div>
        <p>
          {{ date(current.ms) }} {{ clock(current.ms) }}.{{
            String(current.ms % 1000).padStart(3, "0")
          }}
          · 第 {{ current.tick }} 帧
        </p>
        <div class="trail">
          <div><small>变化前</small>{{ qty(current.before) }}</div>
          <div><small>变化后</small>{{ qty(current.after) }}</div>
        </div>
        <dl>
          <template v-if="current.actual"
            ><dt>帧末实值</dt>
            <dd>{{ qty(current.actual) }}</dd></template
          >
          <template v-if="current.trigger">
            <dt>留存原因</dt><dd class="warn">{{ triggers[current.trigger] }}</dd>
            <dt>{{ current.finding ? "触发值" : "触发净增" }}</dt><dd>{{ item(current) >= 71 && item(current) <= 74 ? money(current.amount) : current.amount }}</dd>
          </template>
          <template v-if="current.unmatched != null">
            <dt>本帧未配平</dt><dd>{{ item(current) >= 71 && item(current) <= 74 ? money(current.unmatched) : current.unmatched }}</dd>
          </template>
          <dt>事件类型</dt>
          <dd>{{ kinds[current.kind] }}</dd>
          <dt>来源</dt>
          <dd>{{ source(current) }}</dd>
          <template v-if="current.slot >= 0"
            ><dt>槽位 / 编号</dt>
            <dd>#{{ current.slot }}</dd></template
          >
          <template v-if="current.container >= 0"
            ><dt>关联编号</dt>
            <dd>{{ current.container }}</dd></template
          >
          <template v-if="current.npc"
            ><dt>交谈对象</dt>
            <dd>NPC #{{ current.npc }}</dd></template
          >
          <template v-if="current.authorized != null"
            ><dt>授权数量</dt>
            <dd>{{ current.authorized }}</dd></template
          >
          <template v-if="current.delivered != null"
            ><dt>实际交付</dt>
            <dd>{{ current.delivered }}</dd></template
          >
          <template v-if="current.price != null"
            ><dt>报价</dt>
            <dd>{{ money(current.price) }}</dd>
            <dt>实际扣款</dt>
            <dd>{{ money(current.paid) }}</dd></template
          >
          <dt>会话内序号</dt>
          <dd>{{ current.seq }}</dd>
        </dl>
        <p class="note" :class="statusClass(current)">
          {{
            current.result === "review"
              ? "交付与订单信息不一致。请先核对插件回执、扣款和重试记录。"
              : current.result === "accepted"
                ? "仅观察到请求通过，尚未逐笔核实服务器写入。"
                : "同一操作可能有多条记录。请结合时间、槽位和交付凭证复核。"
          }}
        </p>
      </div>
    </div>
    <div v-else-if="!busy && first" class="empty">
      所选范围暂无留存事件。正常收支不单独留存。
    </div>
    <dialog ref="dialog" @cancel="exporting && $event.preventDefault()">
      <template v-if="first">
        <h3>导出 AI 审计包</h3>
        <p>
          {{ first.selectedPlayer || "全部玩家" }} · 当前世界 · 全部
          {{ first.total.toLocaleString() }} 条匹配事件
        </p>
        <p>
          {{ date(first.start) }} {{ clock(first.start) }} 至
          {{ date(first.end) }} {{ clock(first.end) }}
        </p>
        <div class="note">
          ZIP
          包含已留存事件、会话分组、物品名称、采集范围及审计提示词。玩家和会话替换为代号，省略账号及指令参数。时间和物品变化会保留。
        </div>
        <p>
          文件只下载到本机，不会自动上传给 AI。管理员可用事件编号在原服复核。
        </p>
        <p v-if="first.total > MAX_ROWS" class="warn">
          每包最多 25,000 条，请缩短时间或指定玩家。
        </p>
        <div class="controls">
          <button :disabled="exporting" @click="dialog.close()">取消</button>
          <button
            class="primary"
            :disabled="exporting || first.total > MAX_ROWS"
            @click="download"
          >
            {{
              exporting
                ? "打包中 " + progress + " / " + first.total
                : "下载脱敏 ZIP"
            }}
          </button>
        </div>
      </template>
    </dialog>
  </section>
</template>

<style scoped>
.flow {
  --line: var(--border-color, var(--border));
  --dim: var(--text-muted, var(--muted));
  --paper: var(--surface-solid, var(--bg-card));
  --tint: color-mix(in srgb, var(--accent-primary, #4388f7) 10%, var(--paper));
  font-size: 13px;
  color: var(--text-primary);
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
  flex: 1;
}
.controls,
.caption,
.identity,
.eyebrow,
.what {
  display: flex;
  align-items: center;
  gap: 10px;
}
.caption,
.identity,
.eyebrow {
  justify-content: space-between;
}
.controls,
.caption {
  flex-wrap: wrap;
}
.controls > * {
  height: 35px;
  box-sizing: border-box;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--paper);
  font: inherit;
  color: inherit;
  padding: 0 12px;
}
.controls input {
  width: 175px;
}
.controls .event-id {
  width: 116px;
}
.controls .lookup {
  color: var(--dim);
  border: 0;
  background: none;
  line-height: 35px;
}
button {
  cursor: pointer;
}
button:disabled {
  cursor: default;
  opacity: 0.55;
}
.controls .primary {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  background: #3169da;
  border-color: #3169da;
  color: white;
  font-weight: 600;
  margin-left: auto;
}
.controls button:hover:not(:disabled) {
  filter: brightness(1.12);
}
.caption,
small,
dt,
p,
.eyebrow span,
.head {
  color: var(--dim);
  font-size: 12px;
}
.caption b {
  font-size: 15px;
  color: var(--text-primary);
}
.audit-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(260px, 28%);
  gap: 14px;
  min-height: 0;
  flex: 1;
}
.list,
.evidence,
dialog,
.empty {
  background: var(--paper);
  border: 1px solid var(--line);
  border-radius: 11px;
  overflow: auto;
}
.event {
  display: grid;
  width: 100%;
  box-sizing: border-box;
  grid-template-columns: 70px minmax(60px, 1fr) minmax(152px, 1.6fr) minmax(
      106px,
      1fr
    ) 80px;
  align-items: center;
  padding: 10px 16px;
  gap: 8px;
  text-align: left;
}
.line {
  background: transparent;
  border: 0;
  border-top: 1px solid var(--line);
  font: inherit;
  color: inherit;
  min-height: 62px;
  border-radius: 0;
}
.head {
  position: sticky;
  top: 0;
  background: var(--paper);
  z-index: 1;
  padding-block: 14px;
  font-weight: 600;
}
.line:hover {
  background: var(--bg-hover);
}
.line[aria-pressed="true"] {
  background: var(--tint);
  box-shadow: inset 3px 0 #4588f3;
}
small {
  display: block;
  margin-top: 3px;
}
.time,
.change,
dd {
  font-variant-numeric: tabular-nums;
}
.who,
.what > span:last-child {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sprite {
  display: grid;
  place-items: center;
  flex: 0 0 34px;
  height: 34px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--bg-tertiary);
}
.sprite img {
  max-height: 26px;
  max-width: 26px;
  image-rendering: pixelated;
}
.tag {
  font-size: 11.5px;
  padding: 4px 8px;
  justify-self: start;
  color: var(--dim);
  background: color-mix(in srgb, currentColor 10%, transparent);
  border-radius: 6px;
  white-space: nowrap;
}
.ok {
  color: light-dark(#087a5d, #56d5ae);
}
.warn {
  color: light-dark(#a35709, #ffba65);
}
.evidence {
  padding: 16px;
}
.identity {
  margin-top: 14px;
  font-size: 18px;
  overflow-wrap: anywhere;
}
p {
  line-height: 1.7;
  margin: 8px 0 14px;
}
.trail,
.note,
.hint {
  background: var(--bg-tertiary);
  border-radius: 8px;
  padding: 11px;
  line-height: 1.5;
}
.trail > div {
  position: relative;
  padding-left: 22px;
}
.trail > div:first-child {
  padding-bottom: 8px;
}
.trail > div:before {
  content: "";
  position: absolute;
  left: 2px;
  top: 6px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--dim);
}
.trail > div + div:before {
  background: #4785ed;
}
.trail > div:first-child:after {
  content: "";
  position: absolute;
  left: 5px;
  top: 17px;
  bottom: -5px;
  border-left: 1px solid var(--line);
}
.trail small {
  margin: 0;
}
dl {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 9px;
  margin: 14px 0;
}
dd {
  text-align: right;
  margin: 0;
  overflow-wrap: anywhere;
}
.note {
  margin: 0;
  font-size: 12px;
}
.note.warn {
  background: color-mix(in srgb, currentColor 9%, transparent);
}
.more,
.empty {
  width: 100%;
  padding: 20px;
  text-align: center;
  color: var(--dim);
  box-sizing: border-box;
}
.more {
  border: 0;
  background: none;
}
dialog {
  color: var(--text-primary);
  width: min(420px, 85vw);
  padding: 24px;
  box-shadow: 0 16px 65px #0003;
}
dialog::backdrop {
  background: #08132085;
}
dialog h3 {
  margin: 0 0 15px;
  font-size: 18px;
}
dialog p {
  font-size: 13px;
}
@media (max-width: 1160px) {
  .event {
    grid-template-columns: 62px 1fr 1.6fr 1fr 66px;
    padding-inline: 9px;
  }
  .sprite {
    display: none;
  }
  .audit-grid {
    grid-template-columns: minmax(0, 1fr) 235px;
  }
}
@media (max-width: 940px) {
  .audit-grid {
    display: flex;
    flex-direction: column;
    min-height: 650px;
  }
  .list {
    min-height: 300px;
    flex: 1;
  }
  .evidence {
    max-height: 295px;
  }
  .flow {
    flex: none;
  }
  .controls .primary {
    margin-left: 0;
  }
  .controls input {
    min-width: 0;
    flex: 1;
  }
  .identity {
    margin-top: 10px;
  }
}
@media (max-width: 620px) {
  .event {
    grid-template-columns: 60px 1fr 1.3fr;
    gap: 5px;
  }
  .event.head {
    display: none;
  }
  .change {
    grid-column: 2;
  }
  .controls {
    gap: 5px;
  }
  .controls > * {
    padding: 0 8px;
  }
  .list {
    height: 315px;
    flex: none;
  }
  .flow {
    font-size: 12px;
  }
  .tag {
    font-size: 11px;
  }
  .audit-grid {
    gap: 8px;
  }
  .caption {
    gap: 4px;
  }
  .controls input {
    width: 125px;
    min-width: 100px;
  }
  .controls .primary {
    margin-left: auto;
  }
}
</style>
