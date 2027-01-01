<script setup>
import { computed, ref, watch, onMounted, onUnmounted } from "vue";
import { useHost } from "@tsweb/client";
import Trend from "./Trend.vue";
import Overview from "./Overview.vue";
import Icon from "./Icon.vue";
import "./style.css";
import {
  bytes,
  number,
  time,
  rate,
  mergeSamples,
  downloadIncident,
  downloadReport,
  triggerLabel,
} from "./model.js";
const host = useHost();
const tab = ref("overview"),
  status = ref(null),
  samples = ref([]),
  events = ref([]),
  selected = ref(null);
const error = ref(""),
  actionError = ref(""),
  message = ref(""),
  loading = ref(false),
  busy = ref(false),
  paused = ref(false);
const text = ref(""),
  seconds = ref(30),
  browserRoundTrip = ref(null),
  probe = ref(null),
  eventBusy = ref(false);
const exporting = ref(false);
const clock = ref(Date.now());
const receivedAt = ref(0),
  minutes = ref(5);
const visibleSamples = computed(() => {
  const end = samples.value.at(-1)?.time;
  return end
    ? samples.value.filter((s) => s.time >= end - minutes.value * 60000)
    : [];
});
const icons = {
  overview: "pulse",
  network: "network",
  events: "clock",
  profile: "layers",
};
const pageTitle = computed(
  () => tabs.find(([key]) => key === tab.value)?.[1] || "性能诊断",
);
function inspectEvent(id) {
  tab.value = "events";
  openEvent(id);
}
let timer,
  controller,
  actionController,
  eventController,
  reportController,
  generation = 0,
  alive = true,
  session;
const latest = computed(() => status.value?.latest);
const writable = computed(() => host.canFeature("performance:capture"));
const stale = computed(
  () =>
    latest.value &&
    (clock.value - receivedAt.value + (status.value.sampleAgeMs || 0) > 5000 ||
      !!error.value),
);
const rows = computed(() => latest.value?.connections || []);
const state = computed(() =>
  !latest.value
    ? "等待首个采样"
    : stale.value
      ? "数据已过期"
      : {
          idle: "空服休眠",
          unresponsive: "主线程未响应",
          running: "正常采集中",
        }[latest.value.state] || "状态未知",
);
const tabs = [
  ["overview", "实时总览"],
  ["network", "网络与玩家"],
  ["events", "卡顿记录"],
  ["profile", "深度诊断"],
];
async function refresh() {
  if (!alive || loading.value || paused.value || !host.state.serverId) return;
  const current = generation,
    id = host.state.serverId;
  const c = new AbortController();
  controller = c;
  loading.value = true;
  const started = performance.now();
  try {
    const value = await host.api("/api/performance/status", {
      signal: c.signal,
    });
    const duration = performance.now() - started;
    if (!alive || generation !== current || id !== host.state.serverId) return;
    if (session !== value.session) {
      samples.value = [];
      selected.value = null;
      session = value.session;
    }
    const [history, incidents] = await Promise.all([
      host.api(
        "/api/performance/history?after=" +
          (samples.value.at(-1)?.sequence || 0),
        { signal: c.signal },
      ),
      host.api("/api/performance/events", { signal: c.signal }),
    ]);
    if (!alive || generation !== current || id !== host.state.serverId) return;
    status.value = value;
    samples.value = mergeSamples(samples.value, history.samples);
    events.value = incidents.events;
    browserRoundTrip.value = duration;
    receivedAt.value = Date.now();
    error.value = "";
  } catch (e) {
    if (alive && generation === current && e.name !== "AbortError")
      error.value = e.message;
  } finally {
    if (generation === current) {
      loading.value = false;
      controller = null;
    }
  }
}
async function action(endpoint, payload) {
  if (busy.value || !writable.value) return;
  busy.value = true;
  actionError.value = "";
  message.value = "";
  const current = generation;
  actionController = new AbortController();
  try {
    await host.api("/api/performance/" + endpoint, {
      method: "POST",
      json: payload,
      signal: actionController.signal,
    });
    if (!alive || current !== generation) return;
    message.value =
      endpoint === "capture"
        ? `已开始留档，约 ${status.value?.options?.afterSeconds || 30} 秒后可查看完整记录。`
        : endpoint === "marker"
          ? "已添加事件标记。"
          : payload.stop
            ? "分析已停止。"
            : "短时分析已开始。";
    text.value = "";
    await refresh();
  } catch (e) {
    if (alive && current === generation && e.name !== "AbortError")
      actionError.value = e.message;
  } finally {
    if (current === generation) busy.value = false;
  }
}
async function testDelay() {
  if (busy.value) return;
  busy.value = true;
  actionError.value = "";
  const current = generation;
  actionController = new AbortController();
  try {
    const data = await host.api("/api/performance/probe", {
      signal: actionController.signal,
    });
    if (alive && current === generation) probe.value = data;
  } catch (e) {
    if (alive && current === generation && e.name !== "AbortError")
      actionError.value = e.message;
  } finally {
    if (current === generation) busy.value = false;
  }
}
async function openEvent(id) {
  eventController?.abort();
  eventController = new AbortController();
  selected.value = null;
  eventBusy.value = true;
  const current = generation,
    c = eventController;
  actionError.value = "";
  try {
    const data = await host.api("/api/performance/event?id=" + id, {
      signal: c.signal,
    });
    if (alive && current === generation && !c.signal.aborted)
      selected.value = data;
  } catch (e) {
    if (alive && current === generation && !c.signal.aborted)
      actionError.value = e.message;
  } finally {
    if (current === generation && eventController === c)
      eventBusy.value = false;
  }
}
async function exportReport() {
  if (exporting.value || !host.state.serverId) return;
  const current = generation, id = host.state.serverId;
  const c = new AbortController(); reportController = c;
  exporting.value = true; actionError.value = "";
  try {
    const report = await host.api("/api/performance/report?seconds=" + minutes.value * 60, { signal: c.signal });
    if (!alive || current !== generation || id !== host.state.serverId || c.signal.aborted) return;
    downloadReport(report);
    message.value = `已导出诊断文件：${report.samples.length} 个逐秒采样、${report.rawFrames.length} 个逐帧记录、${report.profiles.length} 个分析窗口。${report.warnings?.length ? "文件内有采集边界提示，请一并查看。" : ""}`;
  } catch (e) {
    if (alive && current === generation && e.name !== "AbortError") actionError.value = e.message;
  } finally {
    if (current === generation) { exporting.value = false; reportController = null; }
  }
}
function reset() {
  generation++;
  controller?.abort();
  actionController?.abort();
  eventController?.abort();
  reportController?.abort();
  status.value = selected.value = probe.value = null;
  samples.value = [];
  events.value = [];
  session = undefined;
  loading.value = busy.value = eventBusy.value = false;
  exporting.value = false;
  error.value = actionError.value = message.value = "";
  text.value = "";
  browserRoundTrip.value = null;
  refresh();
}
watch(() => host.state.serverId, reset);
watch(paused, (value) => {
  if (!value) refresh();
});
onMounted(() => {
  refresh();
  timer = setInterval(() => {
    clock.value = Date.now();
    refresh();
  }, 2000);
});
onUnmounted(() => {
  alive = false;
  generation++;
  clearInterval(timer);
  controller?.abort();
  actionController?.abort();
  eventController?.abort();
  reportController?.abort();
});
</script>
<template>
  <section class="performance-page">
    <header class="perf-page-heading">
      <div>
        <div class="perf-eyebrow">SERVER INSIGHTS / PERFORMANCE</div>
        <h2>{{ tab === "overview" ? "性能概览" : pageTitle }}</h2>
        <p>先看健康度，再定位异常。将更新、连接与回调放在同一处观察。</p>
      </div>
      <div class="actions perf-heading-actions">
        <label v-if="tab === 'overview' || tab === 'network'" class="perf-range"
          ><Icon name="clock" :size="15" /><select
            v-model.number="minutes"
            aria-label="时间范围"
          >
            <option :value="2">最近 2 分钟</option>
            <option :value="5">最近 5 分钟</option>
            <option :value="10">最近 10 分钟</option>
          </select></label
        ><button
          class="perf-icon-button"
          :aria-label="paused ? '继续刷新' : '暂停刷新'"
          :title="paused ? '继续刷新' : '暂停刷新'"
          @click="paused = !paused"
        >
          <Icon :name="paused ? 'play' : 'pause'" :size="16" /></button
        ><button :disabled="loading || !host.state.serverId" @click="refresh">
          <Icon name="refresh" :size="15" />刷新</button
        ><button :disabled="exporting || !status || !host.state.serverId" @click="exportReport">
          <Icon name="download" :size="15" />{{ exporting ? "正在导出…" : "导出诊断文件" }}</button
        ><button
          v-if="writable"
          class="perf-primary"
          :disabled="busy || !status"
          @click="action('capture', { label: text || '手动采集' })"
        >
          <Icon name="capture" :size="15" />保留现场
        </button>
      </div>
    </header>
    <div
      class="perf-statusbar"
      :class="{ warning: stale || latest?.state === 'unresponsive' }"
      role="status"
    >
      <span
        ><i
          class="perf-dot"
          :class="{ warning: stale || paused || latest?.state !== 'running' }"
        ></i
        ><b>{{ state }}</b
        ><time v-if="latest">{{ time(latest.time) }}</time
        ><span v-if="stale" class="perf-stale">已显示上次成功采样</span></span
      ><small
        >{{ paused ? "刷新已暂停" : "每 2 秒刷新"
        }}<span v-if="samples.length">
          · {{ samples.length }} 个历史采样</span
        ></small
      >
    </div>
    <p v-if="!host.state.serverId" class="notice">请先选择服务器。</p>
    <p v-if="paused" class="notice">页面刷新已暂停，游戏服继续采集与留档。</p>
    <p v-if="error" role="alert" class="notice bad">{{ error }}</p>
    <p v-if="actionError" role="alert" class="notice bad">{{ actionError }}</p>
    <p v-if="message" role="status" class="notice">{{ message }}</p>
    <p v-if="status?.storageError" class="notice bad">
      {{ status.storageError }}
    </p>
    <nav class="tabs" aria-label="性能诊断分页">
      <button
        v-for="[key, label] in tabs"
        :key="key"
        :class="{ active: tab === key }"
        :aria-current="tab === key ? 'page' : undefined"
        @click="tab = key"
      >
        <Icon :name="icons[key]" :size="16" />{{ label }}
      </button>
    </nav>
    <details v-if="status" class="summary perf-collection-help">
      <summary>后台记录、保留现场和深度诊断有什么区别？</summary>
      <p>采集由游戏服 TsWebPerformance.dll 常驻运行，每秒采样；浏览器只是查看和操作入口。关闭网页、退出登录或暂停页面刷新，不会停止游戏服采集。仅面板后台开着、游戏端 DLL 未加载时不会采集。</p>
      <div class="table-wrap"><table>
        <thead><tr><th>功能</th><th>何时运行</th><th>记录什么</th></tr></thead>
        <tbody>
          <tr><td>后台基础监控</td><td>游戏端 DLL 加载后持续运行</td><td>更新、CPU、GC、网络、实体等指标；最近 600 个逐秒采样在内存中滚动保留，检测到异常后自动留档。</td></tr>
          <tr><td>保留现场（手动触发）</td><td>点击时保存前 {{ status.options?.beforeSeconds || 30 }} 秒，并继续收集后 {{ status.options?.afterSeconds || 30 }} 秒</td><td>将基础指标窗口保存为卡顿记录，不会自动开启插件回调分析。</td></tr>
          <tr><td>深度诊断（短时分析）</td><td>手动启动后运行所选时长，关闭网页也继续</td><td>额外测量插件回调与 NPC、弹幕等游戏阶段，结束后自动保存一条“深度诊断结果”。不能回溯分析启动之前的回调。</td></tr>
        </tbody>
      </table></div>
      <p>基础采样并非每秒都写日志文件；异常、手动留档或完成深度诊断才生成事件 JSON。正常运行的内存历史在游戏服重启后清空，已落盘的事件保留。</p>
    </details>
    <template v-if="latest">
      <Overview
        v-if="tab === 'overview'"
        :status="status"
        :samples="visibleSamples"
        :events="events"
        :busy="busy"
        :writable="writable"
        :browser-round-trip="browserRoundTrip"
        :probe="probe"
        @event="inspectEvent"
        @navigate="tab = $event"
        @probe="testDelay"
      />
      <div v-if="tab === 'network'" class="section">
        <p class="muted">
          流量按游戏包统计，出站按每个接收者分别计入发送尝试，不代表对端已收到。不含
          TCP/IP 开销与重传；下行与上行的比值只能反映规模，不能归因到某个玩家。
        </p>
        <div class="summary">
          <span>接收累计 {{ bytes(status.totalInBytes) }}</span
          ><span>发送累计 {{ bytes(status.totalOutBytes) }}</span
          ><span
            >接收
            {{
              number(rate(latest.network, "inPackets", latest.windowSeconds), 0)
            }}
            包/s</span
          ><span
            >发送
            {{
              number(
                rate(latest.network, "outPackets", latest.windowSeconds),
                0,
              )
            }}
            包/s</span
          >
        </div>
        <div class="perf-secondary-charts">
          <Trend
            :samples="visibleSamples"
            :field="(s) => rate(s.network, 'inBytes', s.windowSeconds)"
            title="游戏包接收流量"
            unit="B/s"
            color="var(--cyan)"
          /><Trend
            :samples="visibleSamples"
            :field="(s) => rate(s.network, 'outBytes', s.windowSeconds)"
            title="游戏包发送流量"
            unit="B/s"
          />
        </div>
        <h3>玩家流量</h3>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>玩家 / 槽位</th>
                <th>接收 / 秒</th>
                <th>发送 / 秒</th>
                <th>接收包 / 秒</th>
                <th>发送包 / 秒</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="p in latest.players" :key="p.id">
                <td>{{ p.name || "握手中" }} / {{ p.id }}</td>
                <td>{{ bytes(rate(p, "inBytes", latest.windowSeconds)) }}</td>
                <td>{{ bytes(rate(p, "outBytes", latest.windowSeconds)) }}</td>
                <td>
                  {{ number(rate(p, "inPackets", latest.windowSeconds), 0) }}
                </td>
                <td>
                  {{ number(rate(p, "outPackets", latest.windowSeconds), 0) }}
                </td>
              </tr>
              <tr v-if="!latest.players.length">
                <td colspan="5">当前采样窗口无游戏包。</td>
              </tr>
            </tbody>
          </table>
        </div>
        <h3>玩家 TCP 连接</h3>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>玩家</th>
                <th>RTT</th>
                <th>RTT 波动估计</th>
                <th>连接累计重传字节</th>
                <th>来源 / 状态</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="p in rows" :key="p.id">
                <td>{{ p.name }}</td>
                <td>{{ number(p.rttMs) }} ms</td>
                <td>{{ number(p.rttVariationMs) }} ms</td>
                <td>{{ bytes(p.retransmittedBytes) }}</td>
                <td class="perf-tcp-status"><span>{{ p.unavailable || p.source }}</span>
                  <small v-if="p.socketImplementation">连接实现：{{ p.socketImplementation }}</small>
                  <small v-if="p.errorCode">原因码：{{ p.errorCode }}</small>
                  <details v-if="p.socketResolution"><summary>Socket 读取路径</summary>{{ p.socketResolution }}</details>
                </td>
              </tr>
              <tr v-if="!rows.length">
                <td colspan="5">暂无在线连接。</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="muted">
          TCP RTT 为连接的平滑估计；Windows
          不提供同口径的波动值。重传计数可能回绕，不等于丢包率。不支持的连接显示具体原因。
          经过维度代理或其他转发时，此处只代表游戏服到直接 TCP 对端这一段，不代表玩家到游戏服的完整链路。
        </p>
        <h3>包类型排行</h3>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>类型</th>
                <th>接收 / 秒</th>
                <th>发送 / 秒</th>
                <th>接收包 / 秒</th>
                <th>发送包 / 秒</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="p in latest.packets" :key="p.id">
                <td>{{ p.id }} · {{ p.name }}</td>
                <td>{{ bytes(rate(p, "inBytes", latest.windowSeconds)) }}</td>
                <td>{{ bytes(rate(p, "outBytes", latest.windowSeconds)) }}</td>
                <td>
                  {{ number(rate(p, "inPackets", latest.windowSeconds), 0) }}
                </td>
                <td>
                  {{ number(rate(p, "outPackets", latest.windowSeconds), 0) }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
      <div v-if="tab === 'events'" class="section">
        <div v-if="writable" class="actions">
          <input
            v-model="text"
            maxlength="160"
            placeholder="例如：开始世界备份"
            aria-label="事件标记"
          /><button
            :disabled="busy || !text.trim()"
            @click="action('marker', { text })"
          >
            添加标记</button
          ><button
            :disabled="busy"
            @click="action('capture', { label: text || '手动采集' })"
          >
            保留前 {{ status.options?.beforeSeconds || 30 }} 秒、后
            {{ status.options?.afterSeconds || 30 }} 秒
          </button>
        </div>
        <p class="muted">
          游戏端 DLL 在后台每秒采样，关闭浏览器也会继续；手动触发只保存基础指标窗口，不会开启深度诊断。连续异常合并为一个窗口，自动留档至少间隔
          {{ status.options?.autoCooldownSeconds || 60 }} 秒。
        </p>
        <div class="event-list">
          <button
            v-for="e in events"
            :key="e.id"
            class="event"
            @click="openEvent(e.id)"
          >
            <strong>{{ e.label }}</strong
            ><span
              >{{ triggerLabel(e.trigger) }} · {{ time(e.startedAt) }} ·
              {{ e.complete ? "已完成" : "采集中" }} ·
              {{ e.count }} 个采样</span
            >
          </button>
          <p v-if="!events.length">尚无卡顿记录，可点击“保留现场”创建。</p>
        </div>
        <p v-if="eventBusy">正在读取记录…</p>
        <article v-if="selected" class="incident">
          <p class="muted">记录来源：{{ triggerLabel(selected.trigger) }}。{{ selected.trigger === 'profile' ? '包含短时插件回调与游戏阶段分析。' : '基础留档；只有与深度诊断同时运行的部分才有回调数据。' }}</p>
          <div class="toolbar">
            <h3>{{ selected.label }}</h3>
            <button
              class="perf-primary"
              @click="downloadIncident(selected, status.transport)"
            >
              <Icon name="download" :size="15" />导出 JSON 报告
            </button>
          </div>
          <p v-for="finding in selected.findings" :key="finding">
            {{ finding }}
          </p>
          <div class="charts">
            <Trend
              :samples="selected.samples"
              :field="(s) => s.update.max"
              title="事件更新耗时"
              unit="ms"
            /><Trend
              :samples="selected.samples"
              :field="(s) => s.gcPauseMs"
              title="事件 GC 暂停"
              unit="ms"
            />
          </div>
          <ul>
            <li v-for="(m, index) in selected.markers" :key="index">
              {{ time(m.time) }} · {{ m.text }}
            </li>
          </ul>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>时间</th>
                  <th>TPS</th>
                  <th>最长更新</th>
                  <th>GC 暂停</th>
                  <th>CPU</th>
                  <th>发出/s</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="s in selected.samples" :key="s.sequence">
                  <td>{{ time(s.time) }}</td>
                  <td>{{ number(s.tps) }}</td>
                  <td>{{ number(s.update.max) }} ms</td>
                  <td>{{ number(s.gcPauseMs) }} ms</td>
                  <td>{{ number(s.cpuOneCorePercent) }}%</td>
                  <td>
                    {{ bytes(rate(s.network, "outBytes", s.windowSeconds)) }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </article>
      </div>
      <div v-if="tab === 'profile'" class="section">
        <p class="notice">深度诊断会临时增加插件回调和游戏阶段计时；与“保留现场”的基础留档不同。关闭浏览器后仍按所选时长运行，结束后自动出现在“卡顿记录”，来源为“深度诊断结果”。</p>
        <div class="actions" v-if="writable">
          <label
            >采集时长
            <select v-model.number="seconds">
              <option :value="15">15 秒</option>
              <option :value="30">30 秒</option>
              <option :value="60">60 秒</option>
              <option :value="120">120 秒</option>
            </select></label
          ><button
            class="perf-primary"
            :disabled="busy || status.profile.active"
            @click="action('profile', { seconds })"
          >
            开始短时分析</button
          ><button
            :disabled="busy || !status.profile.active"
            @click="action('profile', { stop: true })"
          >
            停止
          </button>
        </div>
        <p>
          {{
            status.profile.active
              ? "正在分析，截止 " + time(status.profile.until)
              : status.profile.startedAt || status.profile.rows.length
                ? "最近一次短时分析（已结束）"
                : "尚未运行短时分析"
          }}
          · 回调异常 {{ status.profile.exceptions }}
        </p>
        <p v-if="status.profile.startedAt" class="muted">
          分析窗口：{{ new Date(status.profile.startedAt).toLocaleString() }}
          至 {{ status.profile.endedAt ? new Date(status.profile.endedAt).toLocaleString() : "采集中" }}
          · 已采集 {{ number(status.profile.elapsedSeconds, 2) }} 秒
          · 完成更新 {{ status.profile.updateCount }} 次
        </p>
        <p class="muted">卡顿时采集 30–60 秒，结束后点击顶部“导出诊断文件”。文件按所选最近 {{ minutes }} 分钟读取游戏服原始数据，包含逐帧记录、资源指标、回调、阶段与版本信息；玩家名自动替换为槽位标签。</p>
        <p class="muted">
          覆盖 TShock API 插件回调和显式上报的操作。耗时包含嵌套调用，不是 CPU
          时间；后台线程及第三方自定义补丁可能不在统计范围。已有分析器运行时不会接管。
        </p>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>插件 / 回调</th>
                <th>次数</th>
                <th>总耗时</th>
                <th>平均每次</th>
                <th>单次最大</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="p in status.profile.rows" :key="p.name">
                <td>{{ p.name }}</td>
                <td>{{ p.calls }}</td>
                <td>{{ number(p.totalMs) }} ms</td>
                <td>{{ number(p.calls > 0 ? p.totalMs / p.calls : null, 3) }} ms</td>
                <td>{{ number(p.maxMs) }} ms</td>
              </tr>
              <tr v-if="!status.profile.rows.length">
                <td colspan="5">开始短时分析后显示回调统计。</td>
              </tr>
            </tbody>
          </table>
        </div>
        <h3>当前窗口游戏阶段</h3>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>阶段</th>
                <th>次数</th>
                <th>总耗时</th>
                <th>单次最大</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="p in latest.stages" :key="p.name">
                <td>{{ p.name }}</td>
                <td>{{ p.calls }}</td>
                <td>{{ number(p.totalMs) }} ms</td>
                <td>{{ number(p.maxMs) }} ms</td>
              </tr>
            </tbody>
          </table>
        </div>
        <details>
          <summary>查看采集覆盖范围</summary>
          <ul>
            <li v-for="cap in status.capabilities" :key="cap">{{ cap }}</li>
          </ul>
        </details>
      </div>
    </template>
    <p v-else-if="loading">正在读取性能数据…</p>
  </section>
</template>
