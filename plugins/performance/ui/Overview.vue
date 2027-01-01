<script setup>
import { computed, ref } from "vue";
import Trend from "./Trend.vue";
import Icon from "./Icon.vue";
import { bytes, number, time, rate, triggerLabel } from "./model.js";
const props = defineProps({
  status: Object,
  samples: Array,
  events: Array,
  busy: Boolean,
  writable: Boolean,
  browserRoundTrip: Number,
  probe: Object,
});
const emit = defineEmits(["event", "navigate", "probe"]);
const metric = ref("update");
const latest = computed(() => props.status.latest);
const timing = computed(
  () => props.status.updateTimingAvailable && latest.value.state !== "idle",
);
const hasUpdates = computed(
  () => timing.value && latest.value.update.count > 0,
);
const timingSamples = computed(() =>
  props.status.updateTimingAvailable
    ? props.samples.filter((s) => s.state !== "idle" && s.update.count > 0)
    : [],
);
const windowTotals = computed(() => {
  const sum = (key) => {
    const values = timingSamples.value
      .map((s) => s.update[key])
      .filter(Number.isFinite);
    return values.length ? values.reduce((a, b) => a + b, 0) : null;
  };
  return { overBudget: sum("overBudget"), excessMs: sum("excessMs") };
});
const rtts = computed(() =>
  (latest.value.connections || [])
    .map((p) => p.rttMs)
    .filter((v) => Number.isFinite(v) && v >= 0),
);
const rtt = computed(() =>
  rtts.value.length
    ? rtts.value.reduce((a, b) => a + b, 0) / rtts.value.length
    : null,
);
const packets = computed(() =>
  [...(latest.value.packets || [])]
    .sort((a, b) => b.outBytes - a.outBytes)
    .slice(0, 4),
);
const callbacks = computed(() =>
  [...(props.status.profile?.rows || [])]
    .sort((a, b) => b.totalMs - a.totalMs)
    .slice(0, 4),
);
const callbackMax = computed(() =>
  Math.max(1, ...callbacks.value.map((p) => p.totalMs)),
);
const field = computed(() =>
  metric.value === "tps"
    ? (s) =>
        s.state === "idle" || !props.status.updateTimingAvailable ? null : s.tps
    : (s) =>
        props.status.updateTimingAvailable &&
        s.state !== "idle" &&
        s.update.count > 0
          ? s.update.max
          : null,
);
</script>
<template>
  <div class="perf-overview">
    <div class="perf-metrics">
      <article class="perf-metric">
        <div class="perf-metric-label">
          服务端 FPS / TPS
          <span
            class="perf-dot"
            :class="{ warning: latest.state !== 'running' }"
          ></span>
        </div>
        <strong
          >{{ timing ? number(latest.tps) : "—"
          }}<small v-if="timing">次 / 秒</small></strong
        >
        <p>
          {{
            latest.state === "idle"
              ? "空服暂停常规更新"
              : !status.updateTimingAvailable
                ? "完整更新计时不可用"
                : "实际更新频率"
          }}
        </p>
        <div v-if="timing" class="perf-spark" aria-hidden="true">
          <svg viewBox="0 0 160 25" preserveAspectRatio="none">
            <polyline
              :points="
                samples
                  .filter((s) => Number.isFinite(s.tps) && s.state !== 'idle')
                  .map(
                    (s, i, a) =>
                      `${(i / Math.max(1, a.length - 1)) * 160},${24 - Math.min(1, s.tps / 65) * 22}`,
                  )
                  .join(' ')
              "
            />
          </svg>
        </div>
      </article>
      <article class="perf-metric">
        <div class="perf-metric-label">
          最长更新耗时 <Icon name="clock" :size="15" />
        </div>
        <strong
          >{{ hasUpdates ? number(latest.update.max) : "—"
          }}<small>ms</small></strong
        >
        <p>
          目标预算 <b>16.67 ms</b
          ><span
            v-if="hasUpdates && latest.update.max > 16.67"
            class="perf-tag warning"
            >超预算</span
          >
        </p>
        <div class="perf-budget" aria-hidden="true">
          <i
            :style="{
              width: hasUpdates
                ? Math.min(100, (latest.update.max / 200) * 100) + '%'
                : '0%',
            }"
          ></i>
        </div>
      </article>
      <article class="perf-metric">
        <div class="perf-metric-label">
          进程 CPU <Icon name="pulse" :size="15" />
        </div>
        <strong>{{ number(latest.cpuOneCorePercent) }}<small>%</small></strong>
        <p>单核口径 · 整机 {{ number(latest.cpuMachinePercent) }}%</p>
        <div class="perf-blocks" aria-hidden="true">
          <i
            v-for="n in 24"
            :key="n"
            :class="{
              on: n <= (Math.min(100, latest.cpuOneCorePercent) / 100) * 24,
            }"
          ></i>
        </div>
      </article>
      <article class="perf-metric">
        <div class="perf-metric-label">
          玩家连接 RTT <span class="perf-tag">TCP</span>
        </div>
        <strong>{{ number(rtt) }}<small>ms</small></strong>
        <p>
          {{
            rtts.length
              ? `${rtts.length} 条有效连接 · 平均值`
              : "暂无可用的 TCP 连接估计"
          }}
        </p>
        <small class="perf-metric-note"
          >系统平滑估计 · 不等于游戏处理延迟</small
        >
      </article>
    </div>
    <div class="perf-primary-grid">
      <section class="perf-panel perf-main-trend">
        <header class="perf-panel-head">
          <div>
            <h3>每一次更新，都有迹可循</h3>
            <p>更新趋势与异常入口 · 每秒采样</p>
          </div>
          <div class="perf-segmented" aria-label="趋势指标">
            <button
              :aria-pressed="metric === 'update'"
              :class="{ selected: metric === 'update' }"
              @click="metric = 'update'"
            >
              更新耗时</button
            ><button
              :aria-pressed="metric === 'tps'"
              :class="{ selected: metric === 'tps' }"
              @click="metric = 'tps'"
            >
              TPS
            </button>
          </div>
        </header>
        <Trend
          :samples="samples"
          :field="field"
          :title="metric === 'tps' ? '实际更新频率' : '完整更新耗时'"
          :unit="metric === 'tps' ? '次/秒' : 'ms'"
          :threshold="
            metric === 'update' && status.updateTimingAvailable
              ? 16.67
              : undefined
          "
          :events="events"
          embedded
          hero
          @event="emit('event', $event)"
        />
        <div class="perf-chart-summary">
          <div class="perf-summary-group perf-latest-summary">
            <span class="perf-summary-scope"
              >最新采样 · {{ number(latest.windowSeconds) }} 秒</span
            >
            <span
              >P95
              <b>{{ hasUpdates ? number(latest.update.p95) : "—" }} ms</b></span
            ><span
              >P99
              <b>{{ hasUpdates ? number(latest.update.p99) : "—" }} ms</b></span
            >
          </div>
          <div class="perf-summary-group perf-window-summary">
            <span class="perf-summary-scope"
              >图示范围 · {{ timingSamples.length }} 个有效采样</span
            ><span
              >超预算 <b>{{ number(windowTotals.overBudget, 0) }} 次</b></span
            ><span
              >累计超出 <b>{{ number(windowTotals.excessMs) }} ms</b></span
            >
          </div>
        </div>
      </section>
      <section class="perf-panel perf-recent">
        <header class="perf-panel-head">
          <div>
            <h3>最近发生了什么</h3>
            <p>后台自动留档、手动现场与深度诊断结果</p>
          </div>
          <span class="perf-count">{{ events.length }}</span>
        </header>
        <div v-if="!events.length" class="perf-empty">
          <Icon name="check" :size="25" /><strong>尚无卡顿记录</strong>
          <p>异常会自动留档，也可手动保留现场。</p>
        </div>
        <button
          v-for="e in events.slice(0, 3)"
          :key="e.id"
          class="perf-incident-preview"
          @click="emit('event', e.id)"
        >
          <span
            class="perf-dot"
            :class="{ warning: e.trigger === 'automatic' }"
          ></span
          ><span
            ><span class="perf-incident-title"
              ><b>{{ e.label }}</b
              ><time>{{ time(e.startedAt) }}</time></span
            ><small
              >{{ triggerLabel(e.trigger) }} · {{ e.complete ? "已完成" : "采集中" }} ·
              {{ e.count }} 个采样</small
            ><span class="perf-incident-link"
              >查看记录 <Icon name="arrow" :size="13" /></span
          ></span></button
        ><button
          class="perf-text-button perf-view-all"
          @click="emit('navigate', 'events')"
        >
          查看全部卡顿记录 <Icon name="arrow" :size="14" />
        </button>
      </section>
    </div>
    <div class="perf-bottom-grid">
      <section class="perf-panel">
        <header class="perf-panel-head">
          <div>
            <h3>插件回调耗时</h3>
            <p>
              {{
                status.profile.active ? "短时分析进行中" : "最近一次短时分析"
              }}
              · 经过时间
            </p>
          </div>
          <button class="perf-text-button" @click="emit('navigate', 'profile')">
            深度诊断 <Icon name="arrow" :size="14" />
          </button>
        </header>
        <div class="perf-table-labels">
          <span>插件 / 回调</span><span>累计耗时</span>
        </div>
        <button
          v-for="(p, i) in callbacks"
          :key="p.name"
          class="perf-callback"
          @click="emit('navigate', 'profile')"
        >
          <span class="perf-rank">{{ String(i + 1).padStart(2, "0") }}</span
          ><b>{{ p.name }}</b
          ><span class="perf-meter"
            ><i
              :style="{ width: (p.totalMs / callbackMax) * 100 + '%' }"
            ></i></span
          ><span class="perf-mono">{{ number(p.totalMs) }} ms</span
          ><Icon name="chevron" :size="14" />
        </button>
        <div v-if="!callbacks.length" class="perf-empty">
          <Icon name="layers" :size="24" /><strong>还没有回调分析结果</strong>
          <p>
            {{
              writable
                ? "进入深度诊断，按需运行短时分析。"
                : "分析结果将在管理员完成采集后显示。"
            }}
          </p>
          <button class="perf-text-button" @click="emit('navigate', 'profile')">
            查看深度诊断 <Icon name="arrow" :size="13" />
          </button>
        </div>
        <p class="perf-footnote">
          经过时间包含嵌套调用，不代表 CPU 占用，不能直接相加。
        </p>
      </section>
      <section class="perf-panel">
        <header class="perf-panel-head">
          <div>
            <h3>网络流量</h3>
            <p>游戏包层 · 按接收者计入发送尝试</p>
          </div>
          <button class="perf-text-button" @click="emit('navigate', 'network')">
            网络详情 <Icon name="arrow" :size="14" />
          </button>
        </header>
        <div class="perf-table-labels">
          <span>包类型</span><span>发送 / 秒</span>
        </div>
        <div v-for="p in packets" :key="p.id" class="perf-packet-row">
          <span class="perf-rank">{{ p.id }}</span
          ><b>{{ p.name }}</b
          ><span class="perf-mono"
            >{{ bytes(rate(p, "outBytes", latest.windowSeconds)) }}/s</span
          ><span class="perf-meter"
            ><i
              :style="{
                width:
                  Math.min(
                    100,
                    latest.network.outBytes > 0
                      ? (p.outBytes / latest.network.outBytes) * 100
                      : 0,
                  ) + '%',
              }"
            ></i
          ></span>
        </div>
        <div v-if="!packets.length" class="perf-empty">
          <Icon name="network" :size="24" /><strong>当前窗口没有游戏包</strong>
          <p>有流量后显示发送规模较大的包类型。</p>
        </div>
        <p class="perf-footnote">
          不含 TCP/IP 开销与重传；发送尝试不代表对端已收到。
        </p>
      </section>
    </div>
    <div class="perf-resource-strip">
      <span>世界实体</span><b>在线 {{ latest.world.online }}</b
      ><b>NPC {{ latest.world.npcs }}</b
      ><b>弹幕 {{ latest.world.projectiles }}</b
      ><b>掉落物 {{ latest.world.items }}</b
      ><span class="perf-resource-divider"></span
      ><span
        >进程内存 <b>{{ bytes(latest.workingSet) }}</b></span
      ><span
        >GC 暂停 <b>{{ number(latest.gcPauseMs) }} ms</b></span
      ><span
        >主线程心跳 <b>{{ number(latest.mainThreadAgeMs) }} ms</b></span
      >
    </div>
    <div class="perf-secondary-charts">
      <Trend
        :samples="samples"
        :field="(s) => s.gcPauseMs"
        title="GC 暂停"
        unit="ms"
        color="var(--accent)"
      /><Trend
        :samples="samples"
        :field="(s) => rate(s.network, 'outBytes', s.windowSeconds)"
        title="游戏包发送流量"
        unit="B/s"
        color="var(--cyan)"
      />
    </div>
    <section class="perf-panel perf-response">
      <header class="perf-panel-head">
        <div>
          <h3>连接与响应</h3>
          <p>三个口径独立测量，不可相减推算单向延迟</p>
        </div>
        <button :disabled="busy" @click="emit('probe')">
          <Icon name="pulse" :size="15" />测量主线程响应
        </button>
      </header>
      <div class="perf-response-values">
        <span
          >浏览器往返 <b>{{ number(browserRoundTrip) }} ms</b></span
        ><span
          >后端至游戏服请求
          <b>{{ number(status.transport?.backendRoundTripMs) }} ms</b></span
        ><span
          >主线程排队 <b>{{ number(probe?.queueMs) }} ms</b></span
        >
      </div>
      <p class="perf-footnote">
        请求往返包含处理时间；主线程排队仅在点击测量时更新。
      </p>
    </section>
    <details class="perf-diagnostics">
      <summary>查看采集与运行时明细</summary>
      <div class="perf-resource-strip">
        <span>托管堆 {{ bytes(latest.managedBytes) }}</span
        ><span>分配 {{ bytes(latest.allocationBytesPerSecond) }}/s</span
        ><span>线程池等待 {{ latest.threadPoolQueue }}</span
        ><span>GC 代次 {{ latest.gcCollections.join(" / ") }}</span
        ><span>更新间隔 P95 {{ number(latest.interval.p95) }} ms</span
        ><span>场景快照距今 {{ number(latest.worldSnapshotAgeMs) }} ms</span
        ><span>采集组装 {{ number(latest.collectorMs, 2) }} ms</span
        ><span
          >接收
          {{
            bytes(rate(latest.network, "inBytes", latest.windowSeconds))
          }}/s</span
        ><span
          >发送
          {{
            bytes(rate(latest.network, "outBytes", latest.windowSeconds))
          }}/s</span
        >
      </div>
    </details>
  </div>
</template>
