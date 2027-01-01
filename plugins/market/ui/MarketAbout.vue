<script setup>
import { computed, onUnmounted, ref, version as vueVersion, watch } from 'vue';
import MarketFlow from './MarketFlow.vue';
import MarketIcon from './MarketIcon.vue';
const props = defineProps({ settings: { type: Object, default: () => ({}) }, updatable: Number, saving: Boolean, error: String });
const emit = defineEmits(['save']);
const url = ref('');
watch(() => props.settings.marketUrl, value => { url.value = value || ''; }, { immediate: true });
const localSource = computed(() => props.settings.sourceMode === 'local');
const copyStatus = ref('');
let copyTimer;
async function copyAddress() {
  try {
    await navigator.clipboard.writeText(props.settings.effectiveMarketUrl);
    copyStatus.value = '已复制';
  } catch {
    copyStatus.value = '请选中地址复制';
  }
  clearTimeout(copyTimer);
  copyTimer = setTimeout(() => { copyStatus.value = ''; }, 2000);
}
onUnmounted(() => clearTimeout(copyTimer));

const traces = [
  { path: 'M224 12h-74l-17 17H39', x: 36, y: 29, delay: -3.8 },
  { path: 'M224 23h-46l-16 16H92l-14 14H24', x: 21, y: 53, delay: -.9 },
  { path: 'M224 35h-39l-16 16h-49l-10 10H87', x: 84, y: 61, delay: -5.4 },
  { path: 'M224 48h-33l-14 14h-23', x: 151, y: 62, delay: -2.1 },
];

let taps = 0, lastTap = 0;
function tapVersion() {
  const now = Date.now();
  taps = now - lastTap < 1600 ? taps + 1 : 1; lastTap = now;
  if (taps === 5 && !props.settings.experimentalEnabled && !props.saving) {
    taps = 0; emit('save', { experimentalEnabled: true });
  }
}
function latitude(n) {
  const y = 69*Math.cos(n*Math.PI/10), x = 69*Math.sin(n*Math.PI/10);
  return 'M' + -x + ' ' + y + 'q' + x + ' ' + .36*x + ' ' + 2*x + ' 0';
}
function date(value) { return value && Number.isFinite(new Date(value).getTime()) ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '尚未读取'; }
</script>

<template>
  <section class="market-about" aria-label="关于插件市场">
    <div class="about-hero">
      <div class="about-intro">
        <div class="about-title">
          <h2>
            <svg class="about-mark" viewBox="0 0 40 40" aria-hidden="true">
              <path d="M20 1 39 11 20 21 1 11Z"/>
              <path d="m1 20 5.5-3 13.5 7 13.5-7 5.5 3-19 10Z"/>
              <path d="m1 29 5.5-3 13.5 7 13.5-7 5.5 3-19 10Z"/>
            </svg>
            <span><strong>TSWeb</strong> 插件市场</span>
          </h2>
          <button class="about-version" aria-label="市场版本" :disabled="saving" @click="tapVersion">
            v{{ settings.version || '—' }}
          </button>
        </div>
        <dl class="about-metrics">
          <div><dt>已安装插件</dt><dd>{{ settings.installedCount ?? '—' }}</dd></div>
          <div><dt>可更新</dt><dd>{{ updatable ?? '—' }}</dd></div>
          <div><dt>更新方式</dt><dd>按需更新</dd></div>
        </dl>
      </div>
      <MarketFlow />
    </div>
    <div class="about-information">
      <section class="about-panel runtime" aria-labelledby="market-runtime-title">
        <header>
          <span class="about-symbol">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="5" y="5" width="14" height="14" rx="3"/><rect x="9" y="9" width="6" height="6" rx="1.3" class="processor"/>
              <path d="M9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3"/>
            </svg>
          </span>
          <h2 id="market-runtime-title">运行环境</h2>
        </header>
        <svg viewBox="0 0 224 76" class="traces" aria-hidden="true" stroke="currentColor" fill="none">
          <path opacity=".24" d="M224 1H88L74 15H0"/>
          <g v-for="trace in traces" :key="trace.path" :style="{ '--delay': trace.delay + 's' }">
            <path opacity=".24" :d="trace.path"/>
            <circle class="terminal" :cx="trace.x" :cy="trace.y" r="3"/>
            <g class="signal">
              <path :d="trace.path" pathLength="100" stroke-dasharray="0 135 25 0" opacity=".25"/>
              <path :d="trace.path" pathLength="100" stroke-dasharray="0 149 11 0" opacity=".55"/>
              <path :d="trace.path" pathLength="100" stroke-dasharray="0 158 2 0" stroke-linecap="round" stroke-width="1.7"/>
            </g>
          </g>
        </svg>
        <dl class="about-facts">
          <div class="node">
            <dt>
              <svg viewBox="0 0 40 40" fill="none" aria-hidden="true" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
                <path d="M18 3.5a4 4 0 0 1 4 0l11.5 6.6a3 3 0 0 1 1.5 2.6v14.6a3 3 0 0 1-1.5 2.6L22 36.5a4 4 0 0 1-4 0l-3.6-2.1M5 27V12.7a3 3 0 0 1 1.5-2.6L18 3.5M5 27q0 1.8 3 3.1c3.7 1.5 7 .2 7-3.6V14"/>
                <path d="M29 17c-.4-4.7-10.2-4.3-9.2.4.7 3.2 9.7 1.1 9.7 5.6 0 4.6-10.5 4.5-10.5-.3"/>
              </svg>
              运行时
            </dt>
            <dd>Node.js <span>{{ settings.nodeVersion || '—' }}</span></dd>
          </div>
          <div class="vue">
            <dt>
              <svg viewBox="0 0 40 40" aria-hidden="true">
                <path fill="currentColor" d="M1 5h8.5L20 23 30.5 5H39L20 37Z"/>
                <path fill="var(--vue-inner)" d="M9.5 5H16l4 7 4-7h6.5L20 23Z"/>
              </svg>
              界面框架
            </dt>
            <dd>Vue <span>v{{ vueVersion }}</span></dd>
          </div>
          <div class="protocol">
            <dt>
              <svg viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="3.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="m11 12-8 8 8 8m18-16 8 8-8 8M24 6l-8 28"/>
              </svg>
              客户端协议
            </dt>
            <dd>API {{ settings.clientApi || 2 }}</dd>
          </div>
        </dl>
      </section>
      <section class="about-panel registry" aria-labelledby="market-source-title">
        <svg class="registry-art" viewBox="0 0 200 180" aria-hidden="true" fill="none" stroke="currentColor">
          <g transform="translate(120 88) rotate(20)">
            <circle r="69"/>
            <path v-for="n in 12" :key="n" class="meridian" d="M0 -69A69 69 0 0 1 0 69"
              vector-effect="non-scaling-stroke" :style="{ '--phase': (n - .5) / 12 }"/>
            <path v-for="n in 9" :key="'latitude'+n" :d="latitude(n)"/>
          </g>
          <g transform="rotate(-29 120 88)">
            <ellipse cx="120" cy="88" rx="113" ry="32" class="orbit"/>
            <ellipse cx="120" cy="88" rx="113" ry="32" class="satellite" pathLength="100"/>
          </g>
        </svg>
        <header>
          <span class="about-symbol">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <ellipse cx="12" cy="6" rx="8.5" ry="3.5"/>
              <path d="M3.5 6v12a8.5 3.5 0 0 0 17 0V6M3.5 12a8.5 3.5 0 0 0 17 0"/>
            </svg>
          </span>
          <h2 id="market-source-title">市场来源</h2>
          <span v-if="settings.indexUpdated" class="about-read-badge">已读取</span>
        </header>
        <div class="source-detail">
          <span class="source-mode">{{ localSource ? '本地市场快照' : '远程市场索引' }}</span>
          <div class="source-address">
            <span aria-label="市场地址">{{ settings.effectiveMarketUrl || '尚未配置' }}</span>
            <button v-if="/^https?:/i.test(settings.effectiveMarketUrl)" type="button" title="复制市场地址" aria-label="复制市场地址" @click="copyAddress">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path v-if="copyStatus === '已复制'" d="m4 12 5 5L20 6"/>
                <g v-else><rect x="8" y="8" width="13" height="13" rx="3"/><path d="M5 16H4a2 2 0 0 1-2-2V5a3 3 0 0 1 3-3h9a2 2 0 0 1 2 2v1"/></g>
              </svg>
            </button>
          </div>
          <span v-if="copyStatus" class="copy-status" role="status">{{ copyStatus }}</span>
        </div>
        <footer class="source-time"><MarketIcon name="history" />索引更新<span class="about-index-date">{{ date(settings.indexUpdated) }}</span></footer>
      </section>
    </div>
    <p v-if="error" class="about-error" role="alert"><MarketIcon name="info" />{{ error }}</p>
    <details v-if="settings.experimentalEnabled" class="market-experiments" open>
      <summary>
        <span class="about-symbol">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M8 3h8M10 3v6L4 19q-1 2 2 2h12q3 0 2-2L14 9V3M7 14h10"/>
          </svg>
        </span>
        <span>实验性功能</span><MarketIcon class="experiment-chevron" name="chevron"/>
      </summary>
      <form class="experiment-source" @submit.prevent="emit('save', { marketUrl: url })">
        <div>
          <label for="market-source-url">自定义市场来源</label>
          <p>填写包含 market.json 和发行包的根地址，留空恢复默认。</p>
        </div>
        <div class="source-input">
          <input id="market-source-url" v-model="url" type="url" :placeholder="settings.defaultMarketUrl" :disabled="saving" autocomplete="off" spellcheck="false"/>
          <button class="primary" type="submit" :disabled="saving">{{ saving ? '保存中…' : '保存' }}</button>
        </div>
      </form>
      <div class="experiment-option">
        <div>
          <label for="market-schedule-toggle">预约更新</label>
          <p>从更新按钮旁选择安装时间，系统会提前下载更新包。关闭预约更新会取消未执行的预约。</p>
        </div>
        <input id="market-schedule-toggle" class="experiment-toggle" type="checkbox" role="switch"
          :checked="settings.scheduledUpdatesEnabled" :disabled="saving" @change="emit('save', { scheduledUpdatesEnabled: $event.target.checked })"/>
      </div>
      <footer>
        <p>关闭实验性功能会取消未执行的预约，保留市场地址。正在安装的任务会继续。</p>
        <button class="secondary experiment-close" :disabled="saving" @click="emit('save', { experimentalEnabled: false })">关闭实验性功能</button>
      </footer>
    </details>
  </section>
</template>

<style scoped>
.market-about { display: grid; grid-template-columns: minmax(0,1fr); gap: 18px; margin-top: 24px; }
.market-about :is(h2,dl,dd,p) { margin: 0; }
.about-hero {
  position: relative; isolation: isolate; display: flex; align-items: center;
  min-height: clamp(235px,24cqw,320px); overflow: hidden; border-radius: 18px;
  background: linear-gradient(115deg,var(--surface-solid) 15%,color-mix(in srgb,var(--primary) 6%,var(--surface-solid)));
  box-shadow: var(--market-shadow); border: 1px solid var(--market-line);
}
.about-intro { padding: 36px 0 36px 4cqw; max-width: 100%; position: relative; z-index: 1; }
.about-title, .about-metrics, .about-version, .about-panel header, .about-read-badge, .about-error,
.market-experiments :is(summary,form,footer,.experiment-option,.source-input) { display: flex; align-items: center; gap: 12px; }
.about-title { flex-wrap: wrap; gap: 14px; }
.about-title h2 { display: flex; align-items: center; gap: 14px; font-size: clamp(22px,2.55cqw,34px); line-height: 1.25; font-weight: 620; letter-spacing: -.025em; }
.about-title strong { font-size: 1.14em; font-weight: 720; letter-spacing: -.045em; }
.about-mark { width: 1.35em; height: 1.35em; fill: var(--accent); }
.about-mark path:nth-child(2) { fill: color-mix(in srgb,var(--primary) 60%,var(--accent)); }
.about-mark path:last-child { fill: var(--primary); }
.about-title .about-version {
  min-height: unset; padding: 4px 9px; border-radius: 7px; background: color-mix(in srgb,var(--accent) 7%,transparent);
  color: var(--accent); border: 1px solid color-mix(in srgb,var(--accent) 20%,transparent);
  font: 500 13px/1.25 ui-monospace,Consolas,monospace; overflow-wrap: anywhere;
}
.about-title .about-version:hover:not(:disabled) { background: color-mix(in srgb,var(--accent) 15%,transparent); }
.market-about .about-metrics { margin-top: clamp(30px,3.6cqw,48px); gap: 0; align-items: stretch; }
.about-metrics div { display: flex; flex-direction: column-reverse; gap: 5px; padding-inline: clamp(20px,3cqw,48px); }
.about-metrics div:first-child { padding-left: 0; }
.about-metrics div:last-child { padding-right: 0; }
.about-metrics div + div { border-left: 1px solid var(--border); }
.about-metrics dt { color: var(--muted); font-size: 13px; }
.about-metrics dd { font-weight: 580; font-size: 27px; line-height: 32px; letter-spacing: -.025em; font-variant-numeric: tabular-nums; }
.about-metrics div:last-child dd { font-size: 18px; }
.about-information { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 18px; }
.about-panel, .market-experiments {
  --tone: light-dark(#6c43e6,#af99ff); padding: 22px 24px; min-width: 0; border-radius: 18px;
  background: var(--surface-solid);
  box-shadow: var(--market-shadow); border: 1px solid var(--market-line);
}
.about-panel {
  position: relative; isolation: isolate; overflow: hidden;
  display: flex; flex-direction: column; gap: 22px; container-type: inline-size;
  background: radial-gradient(ellipse at 100% 0%,color-mix(in srgb,var(--tone) 8%,transparent),transparent 63%),var(--surface-solid);
}
.registry { --tone: light-dark(#087d86,#5ad4d8); }
.market-experiments { --tone: light-dark(#be5d22,#ffad72); padding-block: 16px; }
.about-panel header, .market-experiments summary { gap: 10px; }
.about-panel h2, .market-experiments summary { font-size: 17px; font-weight: 625; }
.about-symbol { display: grid; place-items: center; color: var(--tone); }
.about-symbol svg { width: 21px; height: 21px; stroke: currentColor; fill: none; stroke-width: 1.65; stroke-linejoin: round; stroke-linecap: round; }
.traces, .registry-art { position: absolute; z-index: -1; pointer-events: none; color: var(--tone); right: 0; top: 0; }
.traces { width: min(52%,250px); mask-image: linear-gradient(100deg,#0005,#000 72%); }
.terminal { opacity: .28; }
.signal { display: none; filter: drop-shadow(0 0 3px currentColor); }
.signal path:last-child { stroke: light-dark(#663bdc,#dfd6ff); }
.about-facts { display: grid; align-items: center; grid-template-columns: 1.18fr 1.12fr 1fr; flex: 1; }
.about-facts div { display: flex; flex-direction: column; gap: 6px; align-items: center; text-align: center; position: relative; }
.about-facts div + div::before { content: ""; position: absolute; left: 0; top: 20%; height: 66%; width: 1px; background: var(--border); }
.about-facts dt { color: var(--muted); font-size: 12px; }
.about-facts dt svg { display: block; width: 34px; height: 34px; margin: 0 auto 16px; color: var(--brand); filter: drop-shadow(0 4px 10px color-mix(in srgb,var(--brand) 22%,transparent)); }
.node { --brand: light-dark(#47922e,#92d76d); }
.vue { --brand: light-dark(#28996a,#45d6a0); --vue-inner: light-dark(#384660,#96aec8); }
.protocol { --brand: light-dark(#4c69db,#8baeff); }
.about-facts dd { font-size: 16px; line-height: 22px; font-weight: 620; letter-spacing: -.015em; overflow-wrap: anywhere; }
.about-facts dd span { font-size: 13px; font-weight: 480; color: var(--muted); }
.registry-art {
  width: min(40%,168px); stroke-width: .85; opacity: .59;
  mask-image: linear-gradient(75deg, transparent 10%,#000 92%);
}
.meridian { transform: scaleX(calc(-1 * cos(var(--phase) * 180deg))); stroke-width: .7; }
.registry-art .orbit { stroke-width: 1.2; }
.satellite {
  stroke: light-dark(#006168,#c0fcff);
  stroke-width: 5; stroke-linecap: round; stroke-dasharray: .1 49.9; stroke-dashoffset: -24;
  filter: drop-shadow(0 0 4px currentColor);
}
.about-read-badge {
  gap: 6px; padding: 3px 9px; font-size: 11px; line-height: 16px; color: var(--ok);
  border-radius: 16px; background: color-mix(in srgb,var(--ok) 9%,transparent);
}
.about-read-badge::before { content: ""; width: 5px; height: 5px; border-radius: 50%; background: currentColor; }
.source-detail { flex: 1; align-content: center; position: relative; width: 75%; }
.source-mode, .source-time { font-size: 13px; color: var(--muted); }
.source-address, .source-time { display: flex; align-items: center; gap: 8px; }
.source-address { font-size: 17px; font-weight: 570; letter-spacing: -.01em; margin-top: 6px; overflow-wrap: anywhere; }
.source-address span { user-select: all; }
.source-address button { display: grid; place-items: center; flex: none; padding: 5px; border: 0; background: transparent; color: var(--muted); border-radius: 6px; }
.source-address button:hover { background: var(--surface-raised); color: var(--tone); }
.source-address svg, .source-time svg { width: 16px; height: 16px; }
.copy-status { position: absolute; top: 100%; left: 0; font-size: 12px; color: var(--tone); }
.source-time { border-top: 1px solid var(--border); padding-top: 15px; flex-wrap: wrap; }
.about-index-date { margin-left: auto; color: var(--text); font-variant-numeric: tabular-nums; }
@container (max-width: 410px) {
  .about-facts { grid-template-columns: repeat(3,1fr); align-content: center; align-items: stretch; }
  .about-facts dt svg { width: 29px; height: 29px; margin-bottom: 10px; }
  .about-facts dd, .source-address { font-size: 15px; }
  .about-facts dd span { display: block; font-size: 12px; line-height: 18px; }
  .source-detail { width: 92%; }
  .source-mode, .source-time { font-size: 12px; }
  .registry-art { opacity: .35; mask-image: linear-gradient(35deg,transparent 34%,black); }
}
.about-error { color: var(--danger); font-size: 13px; overflow-wrap: anywhere; }
.about-error svg { flex: none; }
.market-experiments[open] summary { padding-bottom: 16px; }
.market-experiments summary { cursor: pointer; list-style: none; }
.market-experiments summary::-webkit-details-marker { display: none; }
.experiment-chevron { margin-left: auto; color: var(--muted); transform: rotate(90deg); }
.market-experiments[open] .experiment-chevron { transform: rotate(-90deg); }
.market-experiments :is(form,footer,.experiment-option) { justify-content: space-between; border-top: 1px solid var(--market-line); padding: 16px 0; }
.market-experiments label { font-weight: 600; font-size: 14px; }
.market-experiments p { font-size: 12px; line-height: 1.7; color: var(--muted); }
.market-experiments label + p { margin-top: 4px; }
.market-experiments button { flex: none; border-radius: 9px; min-height: 36px; font-size: 13px; }
.source-input { width: 47%; }
.source-input input { min-width: 0; flex: 1; border-radius: 9px; min-height: 36px; padding: 6px 10px; font-size: 13px; }
.market-experiments input.experiment-toggle {
  flex: none; appearance: none; display: block; width: 40px; height: 23px; padding: 3px; margin: 0;
  cursor: pointer; border: none; border-radius: 24px; background: var(--subtle);
}
.experiment-toggle::before { content: ""; display: block; width: 17px; height: 17px; border-radius: 50%; background: white; box-shadow: 0 1px 3px #0a102244; }
.market-experiments input.experiment-toggle:checked { background: var(--primary); }
.experiment-toggle:checked::before { transform: translateX(17px); }
.experiment-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
.experiment-toggle:disabled { opacity: .6; }
@media (prefers-reduced-motion:no-preference) {
  .about-symbol, .about-version, .experiment-chevron, .experiment-toggle::before { transition: transform .35s cubic-bezier(.2,.8,.3,1.25); }
  .about-panel:hover .about-symbol { transform: translateY(-2px); }
  .signal { display: inline; animation: signal 6.4s linear var(--delay) infinite; }
  .terminal { animation: receive 6.4s ease-out var(--delay) infinite; }
  @keyframes signal {
    from { stroke-dashoffset: 0; opacity: 0; }
    6%,34% { opacity: 1; }
    44%,to { stroke-dashoffset: -126; opacity: 0; }
  }
  @keyframes receive {
    0%,31%,54%,100% { opacity: .28; fill: transparent; }
    36% { opacity: 1; fill: currentColor; }
  }
  /* Each meridian crosses the visible hemisphere in half a turn. */
  .meridian { animation: longitude 26s cubic-bezier(.364,0,.636,1) calc(-26s * var(--phase)) infinite; }
  @keyframes longitude {
    from { transform: scaleX(-1); opacity: 0; }
    7%,93% { opacity: 1; }
    to { transform: scaleX(1); opacity: 0; }
  }
  .satellite { animation: orbit 22s linear infinite; }
  @keyframes orbit { to { stroke-dashoffset: -124; } }
  .about-facts dt svg { transition: transform .35s var(--motion-ease); }
  .about-facts div:hover svg { transform: translateY(-3px); }
  .processor { animation: processor 4s ease-in-out infinite; }
  @keyframes processor { 0%,100% { fill: transparent; } 50% { fill: currentColor; } }
  .about-version:active { transform: scale(.94); }
}
@container market (max-width: 840px) {
  .about-hero { min-height: 210px; }
  .about-panel, .market-experiments { padding: 18px; }
  .market-about, .about-information { gap: 12px; }
  .about-title, .about-title h2 { gap: 10px; }
  .about-panel { gap: 18px; }
}
@container market (max-width: 655px) {
  .market-about { margin-top: 16px; }
  .about-information { grid-template-columns: minmax(0,1fr); }
  .about-intro { padding: 28px 6cqw 0; margin-bottom: 36cqw; width: 100%; }
  .about-title h2 { font-size: clamp(17px,5.35cqw,26px); }
  .about-title .about-version { font-size: 12px; padding: 3px 7px; }
  .market-about .about-metrics { margin-top: 24px; }
  .about-metrics div { padding-inline: 7cqw; }
  .about-metrics dt { font-size: 12px; }
  .about-metrics dd { font-size: 22px; line-height: 27px; }
  .about-metrics div:last-child dd { font-size: 15px; }
  .about-panel header, .market-experiments summary { gap: 10px; }
  .about-symbol svg { width: 19px; height: 19px; }
  .about-panel h2, .market-experiments summary { font-size: 15px; }
  .market-experiments :is(form,footer) { flex-wrap: wrap; }
  .source-input { width: 100%; }
  .source-input input { font-size: 16px; }
}
</style>
