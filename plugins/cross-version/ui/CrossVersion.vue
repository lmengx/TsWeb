<script setup>
import { computed, ref, watch, onUnmounted } from 'vue';
import { useHost, useResource, useDirtyGuard } from '@tsweb/client';
import { clientVersions, packageMatches, supportedClients, validateConfig } from '../policy.js';
import { version } from '../package.json';
const host = useHost();
const { data, loading, error, refresh } = useResource(signal => host.api('/api/cross-version/status', { signal }), { server: true });
const draft = ref(null), baseline = ref(''), busy = ref(''), notice = ref(''), actionError = ref(''), deleting = ref(null);
let operation, generation = 0;
const serialize = value => JSON.stringify(value);
watch(data, value => { if (value) { draft.value = { ...value.config }; baseline.value = serialize(value.config); } else { draft.value = null; baseline.value = ''; } });
watch(() => host.state.serverId, () => { generation++; operation?.abort(); busy.value = ''; notice.value = ''; actionError.value = ''; deleting.value = null; });
onUnmounted(() => { generation++; operation?.abort(); });
const dirty = computed(() => !!draft.value && serialize(draft.value) !== baseline.value);
useDirtyGuard(() => dirty.value);
const invalid = computed(() => { try { if (draft.value) validateConfig(draft.value); return ''; } catch (e) { return e.message; } });
const matching = row => !!data.value && packageMatches(row, data.value.runtime);
const canEnable = row => matching(row) && data.value.runtime.adaptersReady;
const packageScope = ref('current');
const currentPackages = computed(() => data.value?.packages.filter(row => row.serverProtocol === data.value.runtime.serverProtocol) ?? []);
const visiblePackages = computed(() => packageScope.value === 'current' ? currentPackages.value : data.value?.packages ?? []);
const admittedClients = computed(() => data.value ? supportedClients(data.value) : []);
const nativeBlocked = computed(() => data.value?.config.allowAnyVersion && data.value.config.minimumProtocol > data.value.runtime.serverProtocol);
function packageLabel(row) {
  if (!row.installed) return '未下载';
  if (!matching(row)) return row.enabled ? '已请求启用 · 不生效' : '已下载 · 不生效';
  if (!row.enabled) return '已禁用';
  return row.effective ? '已启用 · 已生效' : '已启用 · 未就绪';
}
function packageHint(row) {
  if (!matching(row)) return row.clientProtocol === data.value.runtime.serverProtocol ? '该客户端属于当前服务端的原生协议，无需此包；此包仍不能启用。' : '基础服务端版本不匹配，不能启用；保留文件不会提供协议适配。';
  if (!canEnable(row)) return '游戏服转换器尚未就绪。';
  if (!row.installed) return '下载后默认禁用，手动启用后才提供适配。';
  if (!row.enabled) return '文件已保留，适配已关闭。点击启用后才对新连接生效。';
  if (!row.effective) return '已请求启用，但转换器尚未就绪，请检查游戏服状态。';
  return data.value.config.allowAnyVersion && row.clientProtocol < data.value.config.minimumProtocol
    ? '适配已启用，但该客户端被当前最低协议号拦截。' : '已启用，版本匹配，对新连接提供协议转换。';
}
async function perform(kind, row) {
  if (busy.value) return;
  if (kind !== 'save' && dirty.value) { actionError.value = '请先保存或撤销准入规则，再管理兼容包。'; return; }
  const current = ++generation; operation?.abort(); operation = new AbortController();
  busy.value = row?.id || kind; actionError.value = ''; notice.value = '';
  try {
    const result = await host.api(kind === 'save' ? '/api/cross-version/config' : `/api/cross-version/packages/${row.id}/${kind}`, {
      method: 'POST', json: { expectedRevision: data.value.revision, ...(kind === 'save' ? { config: validateConfig(draft.value) } : {}) }, signal: operation.signal,
    });
    if (current !== generation) return;
    data.value = result;
    deleting.value = null;
    notice.value = kind === 'save' ? '准入规则已保存，新连接立即按新规则检查。' : kind === 'download'
      ? matching(row) ? '兼容包已下载并校验，默认禁用；请手动启用。' : '兼容包已下载；基础服务端版本不匹配，不能启用，不会生效。'
      : kind === 'enable' ? '兼容包已启用，对新连接提供适配，仍须满足最低协议号规则。'
      : kind === 'disable' ? '兼容包已禁用，文件保留；新连接不再使用此适配，在线玩家不受影响。'
      : '兼容包文件已删除，适配已移除；在线玩家不受影响，可重新下载。';
  } catch (e) { if (current === generation && e.name !== 'AbortError') actionError.value = e.message + '。若请求中断，请刷新核对实际状态后重试。'; }
  finally { if (current === generation) busy.value = ''; }
}
async function reload() { if (dirty.value && !confirm('刷新会丢弃未保存的准入规则，继续？')) return; notice.value = ''; actionError.value = ''; await refresh(); }
</script>

<template>
  <main class="cv-page" :aria-busy="loading || !!busy">
    <header class="cv-heading">
      <div><h1>跨版本联机<span class="cv-beta">v{{ version }}</span></h1><p>按协议配对安装兼容包，管理允许进入的客户端版本。</p></div>
      <button class="cv-button cv-quiet" :disabled="loading || !!busy" @click="reload">刷新状态</button>
    </header>
    <p v-if="loading" class="cv-feedback" role="status">正在读取游戏服的实际配置与兼容包状态…</p>
    <p v-if="error" class="cv-feedback cv-error" role="alert">{{ error }} <button class="cv-button" @click="refresh">重试</button></p>
    <p v-if="notice" class="cv-feedback cv-success" role="status">{{ notice }}</p>
    <p v-if="actionError" class="cv-feedback cv-error" role="alert">{{ actionError }}</p>
    <template v-if="data && draft">
      <section class="cv-card cv-admission" aria-labelledby="cv-admission-title">
        <div class="cv-admission-heading">
          <h2 id="cv-admission-title">当前服务器支持进入的版本</h2>
          <span class="cv-small">服务端 {{ data.runtime.serverVersion }} · 协议 {{ data.runtime.serverProtocol }}</span>
        </div>
        <ul v-if="admittedClients.length" class="cv-admission-list" aria-live="polite">
          <li v-for="client in admittedClients" :key="client.protocol">
            <div class="cv-admission-protocol">
              <span class="cv-pill" :class="client.kind === 'native' ? 'cv-neutral' : 'cv-green'">{{ client.kind === 'native' ? '原生' : '兼容包已启用' }}</span>
              <span class="cv-small">协议 {{ client.protocol }}</span>
            </div>
            <div class="cv-client-versions">
              <span v-for="item in client.versions" :key="item.version">{{ item.version }}<small v-if="item.pending">待实测</small></span>
            </div>
          </li>
        </ul>
        <p v-else class="cv-admission-note" role="status">当前规则下没有可进入的原生或已适配版本。</p>
        <p v-if="nativeBlocked" class="cv-admission-note cv-warning-text">原生协议低于当前下限，已被拦截。</p>
        <p v-if="data.config.allowAnyVersion" class="cv-admission-note">其他客户端协议达到 {{ data.config.minimumProtocol }} 可尝试进入，实际联机取决于协议兼容性。</p>
      </section>

      <div class="cv-layout">
        <div class="cv-main-column">
          <section class="cv-card">
            <div class="cv-section-heading"><h2>兼容包</h2></div>
            <p class="cv-description">同一客户端协议共用一个下载项。下载后默认禁用，需手动启用。</p>
            <div class="cv-package-filters" role="group" aria-label="兼容包基础服务端筛选">
              <button class="cv-filter" :class="{ 'cv-filter-selected': packageScope === 'current' }" :aria-pressed="packageScope === 'current'" @click="packageScope = 'current'; deleting = null">当前服务端协议<span>{{ currentPackages.length }}</span></button>
              <button class="cv-filter" :class="{ 'cv-filter-selected': packageScope === 'all' }" :aria-pressed="packageScope === 'all'" @click="packageScope = 'all'; deleting = null">全部协议<span>{{ data.packages.length }}</span></button>
            </div>
            <p class="cv-filter-help">{{ packageScope === 'current' ? `当前服务端协议 ${data.runtime.serverProtocol}。启用时还需匹配适配器支持的服务端版本。` : '可下载各协议配对。只有与当前服务端匹配的包可以启用。' }}</p>
            <div class="cv-package-list">
              <div v-if="!visiblePackages.length" class="cv-package-empty"><strong>当前服务端协议暂无兼容包</strong><p>可查看其他服务端协议的兼容包。</p><button class="cv-button" @click="packageScope = 'all'">查看全部协议</button></div>
              <article v-for="row in visiblePackages" :key="row.id" class="cv-package" :class="{ 'cv-package-active': row.effective }">
                <div class="cv-package-top"><span class="cv-small">服务端 {{ row.serverVersion }}</span><span class="cv-pill" :class="row.effective ? 'cv-green' : row.installed && !matching(row) ? 'cv-amber' : 'cv-neutral'">{{ packageLabel(row) }}</span></div>
                <div class="cv-package-body">
                  <div>
                    <h3>协议 {{ row.serverProtocol }} → {{ row.clientProtocol }}</h3>
                    <div class="cv-client-versions">
                      <span class="cv-small cv-client-label">客户端</span>
                      <span v-for="item in clientVersions(row.clientProtocol, row.clientVersion)" :key="item.version">{{ item.version }}<small v-if="item.pending">待实测</small></span>
                    </div>
                  </div>
                  <div class="cv-package-actions">
                    <span v-if="busy === row.id" class="cv-small" role="status">处理中…</span>
                    <button v-if="!row.installed" class="cv-button" :class="{ 'cv-primary': canEnable(row) }" :disabled="!!busy || dirty" :aria-label="`下载 ${row.serverProtocol} 到 ${row.clientProtocol} 兼容包，客户端 ${clientVersions(row.clientProtocol, row.clientVersion).map(item => item.version).join('、')}`" @click="perform('download', row)">下载兼容包</button>
                    <template v-else>
                      <button v-if="row.enabled" class="cv-button" :disabled="!!busy || dirty" @click="perform('disable', row)">禁用</button>
                      <button v-else class="cv-button" :class="{ 'cv-primary': canEnable(row) }" :disabled="!!busy || dirty || !canEnable(row)" :title="canEnable(row) ? '启用后仅影响新连接' : packageHint(row)" @click="perform('enable', row)">启用</button>
                      <button class="cv-button cv-delete" :disabled="!!busy || dirty" @click="deleting = row.id">删除</button>
                    </template>
                  </div></div>
                <div v-if="!matching(row)" class="cv-mismatch"><strong>基础服务端版本不匹配</strong><div><span>当前服务端</span><b>{{ data.runtime.serverVersion }} <code>/ {{ data.runtime.serverProtocol }}</code></b><span>此包要求</span><b>{{ row.serverVersion }} <code>/ {{ row.serverProtocol }}</code></b></div><p>不能启用，不会提供跨版本适配。</p></div>
                <div v-if="deleting === row.id" class="cv-delete-confirm" role="alert"><p>删除此包的本地文件并移除适配？在线玩家不受影响，之后可重新下载。</p><div><button class="cv-button cv-quiet" :disabled="!!busy" @click="deleting = null">取消</button><button class="cv-button cv-delete" :disabled="!!busy" @click="perform('delete', row)">确认删除</button></div></div>
                <div class="cv-package-footer"><span :class="{ 'cv-warning-text': !matching(row) || (row.enabled && data.config.allowAnyVersion && row.clientProtocol < data.config.minimumProtocol) }">{{ packageHint(row) }}</span><span>SHA-256 校验</span></div>
              </article>
            </div>
            <p class="cv-footnote">启用、禁用和删除仅影响后续新连接，在线玩家保持原有适配。允许任意版本进入时，禁用或删除适配包不等于禁止该版本尝试进入。</p>
          </section>

          <section class="cv-card">
            <div class="cv-section-heading"><h2>连接准入</h2><span class="cv-pill" :class="dirty ? 'cv-amber' : 'cv-neutral'">{{ dirty ? '有未保存修改' : '已与游戏服同步' }}</span></div>
            <div class="cv-toggle-row"><div><label for="cv-any" class="cv-label">允许任意版本进入 <span class="cv-tag">实验性</span></label><p id="cv-any-help" class="cv-hint">未适配的版本进入可能导致异常显示、断线或其他游戏问题。</p></div><input id="cv-any" v-model="draft.allowAnyVersion" type="checkbox" role="switch" class="cv-switch" :disabled="!!busy" aria-describedby="cv-any-help" /></div>
            <div class="cv-minimum" :class="{ 'cv-inactive': !draft.allowAnyVersion }"><div><label for="cv-min" class="cv-label">允许进入的最低协议号</label><p id="cv-min-help" class="cv-hint">仅在“允许任意版本进入”开启时生效。低于此值的连接一律拒绝，优先于原生版本与兼容包。</p><p id="cv-min-warning" class="cv-danger-text">不理解此项就不要修改。这里填写协议号，不是 1.4.5.6 这样的游戏版本。</p></div><div class="cv-number-field"><input id="cv-min" v-model.number="draft.minimumProtocol" type="number" min="1" max="2147483647" step="1" :disabled="!draft.allowAnyVersion || !!busy" aria-describedby="cv-min-help cv-min-warning" /><span>{{ draft.allowAnyVersion ? '协议号 · 默认 319' : '当前不生效 · 默认 319' }}</span></div></div>
            <p v-if="invalid" class="cv-error cv-inline-error" role="alert">{{ invalid }}</p>
            <p v-if="draft.allowAnyVersion && draft.minimumProtocol > data.runtime.serverProtocol" class="cv-feedback cv-warning-text" role="alert">当前最低协议号高于服务端原生协议号，原生客户端也会被拒绝进入。</p>
            <footer class="cv-save-bar"><span class="cv-small">保存后仅影响新连接；在线玩家不强制断开。</span><div><button class="cv-button cv-quiet" :disabled="!dirty || !!busy" @click="draft = { ...data.config }">撤销修改</button><button class="cv-button cv-primary" :disabled="!dirty || !!busy || !!invalid" @click="perform('save')">{{ busy === 'save' ? '保存中…' : '保存规则' }}</button></div></footer>
          </section>
        </div>
        <div class="cv-side-column" role="complementary" aria-label="连接规则说明">
          <section class="cv-card cv-rule-card"><span class="cv-eyebrow">ADMISSION RULES</span><h2>连接会如何判断？</h2><p class="cv-small">{{ dirty ? '以下展示未保存的规则草稿' : '以下规则已在游戏服生效' }}</p><ol><li :class="{ 'cv-rule-disabled': !draft.allowAnyVersion }"><span>1</span><div><strong>先检查最低协议号</strong><p>{{ draft.allowAnyVersion ? `协议号低于 ${draft.minimumProtocol} 的客户端拒绝进入，包含已适配与原生版本。` : '开关关闭，最低协议号不参与判断。' }}</p></div></li><li><span>2</span><div><strong>原生与已适配版本</strong><p>原生版本直接支持；仅已下载、已启用且匹配当前服务端的包提供协议转换。</p></div></li><li><span>3</span><div><strong>其他客户端版本</strong><p>{{ draft.allowAnyVersion ? '达到最低协议号即可尝试进入，但不提供自动适配。' : '拒绝进入。请下载并启用匹配的兼容包，或开启实验性放行。' }}</p></div></li></ol><div class="cv-summary" :class="{ 'cv-summary-warn': draft.allowAnyVersion }"><span class="cv-status-dot"></span>{{ draft.allowAnyVersion ? '开放放行 · 最低协议号优先' : '严格准入 · 仅原生与已适配' }}</div></section>
        </div>
      </div>
    </template>
  </main>
</template>

<style scoped>
.cv-admission { margin-bottom: 24px; }
.cv-admission-heading, .cv-admission-protocol {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
}
.cv-admission-heading { justify-content: space-between; }
.cv-admission-list {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 195px), 1fr));
  gap: 10px;
  margin: 13px 0 0;
  padding: 0;
  list-style: none;
}
.cv-admission-list li {
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: color-mix(in srgb, var(--input) 55%, transparent);
}
.cv-admission-protocol { margin-bottom: 6px; }
.cv-admission-note { margin: 12px 0 0; font-size: 12px; color: var(--muted); }
.cv-client-versions { display: flex; align-items: center; flex-wrap: wrap; gap: 5px 8px; }
.cv-client-versions > span:not(.cv-client-label) {
  border: 1px solid var(--border);
  border-radius: 5px;
  padding: 1px 6px;
  font-size: 12px;
  color: var(--text);
}
.cv-client-versions small { margin-left: 5px; font-size: 10px; color: var(--warn); }
.cv-page{max-width:1320px;margin:auto;padding:30px 32px 48px;color:var(--text);font-size:14px;line-height:1.6}.cv-heading,.cv-server,.cv-section-heading,.cv-section-heading>div,.cv-package-top,.cv-package-body,.cv-package-footer,.cv-toggle-row,.cv-minimum,.cv-save-bar,.cv-save-bar>div{display:flex;align-items:center;justify-content:space-between;gap:16px}.cv-heading{margin-bottom:26px;align-items:flex-start}.cv-eyebrow{font-size:10px;letter-spacing:1.8px;color:var(--subtle);font-weight:700}.cv-heading h1{font-size:27px;letter-spacing:-.6px;margin:6px 0 5px;display:flex;align-items:center;gap:12px}.cv-heading p,.cv-description{color:var(--muted);margin:0}.cv-beta,.cv-tag{font-size:10px;font-weight:500;letter-spacing:0;border:1px solid var(--border);padding:2px 7px;border-radius:5px;color:var(--muted)}.cv-server{padding:21px 24px;background:var(--surface);border:1px solid var(--border);border-radius:12px;margin-bottom:24px;justify-content:flex-start}.cv-server-symbol{display:grid;place-items:center;width:44px;height:44px;border-radius:10px;background:color-mix(in srgb,var(--accent) 10%,transparent);color:var(--accent)}.cv-server-symbol svg{width:26px;height:26px}.cv-server-info{display:grid;grid-template-columns:auto auto;gap:0 12px;align-items:center}.cv-server-info>.cv-small{grid-column:1/-1}.cv-server-info strong{font-size:17px}.cv-server-metric{margin-left:auto;display:flex;align-items:baseline;gap:8px;padding-right:24px;border-right:1px solid var(--border)}.cv-server-metric strong{font-size:23px;font-weight:600}.cv-server-metric span,.cv-muted,.cv-small{color:var(--muted);font-size:12px}.cv-layout{display:grid;grid-template-columns:minmax(0,1fr) 290px;gap:24px;align-items:start}.cv-main-column,.cv-side-column{display:grid;gap:24px;min-width:0}.cv-card{border:1px solid var(--border);border-radius:12px;background:var(--surface);padding:24px}.cv-section-heading{margin-bottom:13px}.cv-section-heading>div{gap:10px;justify-content:flex-start}.cv-step{font:11px var(--mono);color:var(--subtle);border:1px solid var(--border);border-radius:5px;padding:1px 5px}.cv-card h2{font-size:16px;margin:0;font-weight:650}.cv-description{font-size:12px;line-height:1.8;margin-bottom:21px}.cv-package-list{display:grid;gap:12px}.cv-package{border:1px solid var(--border);border-radius:9px;overflow:hidden;background:color-mix(in srgb,var(--input) 45%,transparent)}.cv-package-active{border-color:color-mix(in srgb,var(--ok) 33%,var(--border))}.cv-package-top{padding:13px 17px 0;gap:8px}.cv-package-body{padding:12px 17px 16px}.cv-package h3{font-size:20px;font-weight:600;letter-spacing:-.3px;margin:0 0 3px}.cv-arrow{font-size:20px;color:var(--subtle);font-weight:400;margin-right:5px}.cv-package p{font-size:11px;color:var(--muted);margin:0}.cv-dot{padding:0 8px}.cv-package-footer{padding:9px 17px;border-top:1px solid var(--border);font-size:10px;color:var(--muted);gap:8px}.cv-package-footer>span:last-child{white-space:nowrap;color:var(--subtle)}.cv-pill{display:inline-flex;align-items:center;border-radius:5px;padding:3px 8px;font-size:10px;line-height:1.6;white-space:nowrap;border:1px solid transparent}.cv-green{color:var(--ok);background:color-mix(in srgb,var(--ok) 9%,transparent);border-color:color-mix(in srgb,var(--ok) 18%,transparent)}.cv-amber{color:var(--warn);background:color-mix(in srgb,var(--warn) 9%,transparent);border-color:color-mix(in srgb,var(--warn) 18%,transparent)}.cv-neutral{color:var(--muted);background:color-mix(in srgb,var(--muted) 7%,transparent);border-color:var(--border)}.cv-footnote{font-size:11px;color:var(--subtle);margin:16px 0 0}.cv-button{font:inherit;font-size:12px;line-height:1.5;padding:8px 13px;border-radius:7px;background:var(--input);color:var(--text);border:1px solid var(--border);cursor:pointer;white-space:nowrap;transition:background .15s}.cv-button:hover:enabled{background:color-mix(in srgb,var(--accent) 12%,var(--input));border-color:var(--accent)}.cv-button:disabled{opacity:.5;cursor:default}.cv-primary{background:var(--primary);color:#fff;border-color:var(--primary)}.cv-primary:hover:enabled{background:var(--accent);color:#fff}.cv-quiet{background:transparent;color:var(--muted)}.cv-toggle-row{padding:12px 0 22px;align-items:flex-start}.cv-label{display:inline-flex;align-items:center;margin-bottom:0;color:var(--text);font-weight:600;font-size:13px}.cv-tag{margin-left:7px;color:var(--warn);border-color:color-mix(in srgb,var(--warn) 30%,transparent)}.cv-hint{color:var(--muted);font-size:11px;margin:7px 0 0;line-height:1.9;max-width:440px}.cv-page .cv-switch{appearance:none;flex:0 0 38px;width:38px;height:22px;border-radius:20px;border:1px solid var(--border);background:var(--subtle);cursor:pointer;position:relative;margin:2px 0 0;transition:background .2s}.cv-page .cv-switch:after{content:'';position:absolute;left:3px;top:3px;width:14px;height:14px;border-radius:50%;background:#fff;transition:transform .2s}.cv-page .cv-switch:checked{background:var(--primary)}.cv-page .cv-switch:checked:after{transform:translateX(16px)}.cv-page .cv-switch:disabled{opacity:.5}.cv-minimum{padding:21px 0;border-top:1px solid var(--border);align-items:flex-start}.cv-inactive .cv-label,.cv-inactive .cv-hint{opacity:.65}.cv-danger-text{font-size:11px;color:var(--danger);margin:9px 0 0;line-height:1.8}.cv-number-field{flex:0 0 140px;width:140px}.cv-number-field input{box-sizing:border-box;width:100%;background:var(--input);border:1px solid var(--border);color:var(--text);font:18px var(--mono);border-radius:7px;padding:10px 12px}.cv-number-field input:disabled{opacity:.45;cursor:not-allowed}.cv-number-field span{display:block;text-align:right;font-size:10px;color:var(--subtle);margin-top:5px}.cv-save-bar{border-top:1px solid var(--border);padding-top:18px;flex-wrap:wrap}.cv-save-bar>div{gap:8px;margin-left:auto}.cv-rule-card .cv-eyebrow{display:block;margin-bottom:9px}.cv-rule-card>.cv-small{font-size:10px;margin:5px 0 23px}.cv-rule-card ol{padding:0;margin:0;list-style:none;display:grid;gap:23px}.cv-rule-card li{display:flex;align-items:flex-start;gap:12px}.cv-rule-card li>span{font:10px var(--mono);width:22px;height:22px;flex-shrink:0;border:1px solid var(--border);border-radius:50%;display:grid;place-items:center;color:var(--accent)}.cv-rule-card strong{font-size:12px;font-weight:600}.cv-rule-card li p{font-size:11px;color:var(--muted);line-height:1.85;margin:6px 0 0}.cv-rule-disabled{opacity:.5}.cv-summary{border-top:1px solid var(--border);margin-top:25px;padding-top:18px;font-size:11px;color:var(--ok);display:flex;align-items:center;gap:8px}.cv-summary-warn{color:var(--warn)}.cv-status-dot{width:5px;height:5px;border-radius:50%;background:currentColor;flex-shrink:0}.cv-note{padding:0 8px}.cv-note h3{font-size:12px;font-weight:600;margin:0 0 12px}.cv-note dl{margin:0}.cv-note dl>div{display:flex;justify-content:space-between;border-bottom:1px solid var(--border);padding:8px 0;font-size:11px}.cv-note dt{color:var(--muted)}.cv-note dd{margin:0;font-family:var(--mono);color:var(--subtle)}.cv-note>p{font-size:11px;line-height:1.9;color:var(--subtle);margin-top:15px}.cv-feedback{padding:12px 16px;border-radius:8px;border:1px solid var(--border);background:var(--surface);font-size:12px}.cv-error,.cv-danger-text{color:var(--danger)}.cv-success{color:var(--ok)}.cv-warning-text{color:var(--warn)}.cv-inline-error{font-size:12px}code{font-family:var(--mono);font-size:.95em}button:focus-visible,input:focus-visible{outline:2px solid var(--accent);outline-offset:3px}@media(min-width:1550px){.cv-page{padding-top:40px}}@media(max-width:1100px){.cv-page{padding:24px 20px}.cv-layout{grid-template-columns:minmax(0,1fr) 250px;gap:16px}.cv-card{padding:20px}.cv-server>.cv-pill{display:none}.cv-server-metric{padding:0;border:0}.cv-save-bar>.cv-small{font-size:10px}}@media(max-width:800px){.cv-layout{grid-template-columns:1fr}.cv-side-column{grid-template-columns:1fr 1fr;gap:16px}.cv-heading h1{font-size:23px}.cv-note{padding:16px 6px}.cv-server-info{display:flex;flex-wrap:wrap;gap:0 8px}.cv-server-info>.cv-small{width:100%}.cv-server-info strong{font-size:15px}.cv-server-metric{white-space:nowrap}.cv-server-metric span{display:none}}@media(max-width:520px){.cv-page{padding:20px 14px}.cv-heading{gap:8px}.cv-heading h1{font-size:22px;gap:8px;flex-wrap:wrap}.cv-heading p{font-size:12px}.cv-heading>.cv-button{padding:7px 9px}.cv-eyebrow{font-size:8px}.cv-card{padding:18px 15px}.cv-server{padding:16px;gap:12px}.cv-side-column{grid-template-columns:1fr}.cv-package-top{padding:12px 12px 0;flex-wrap:wrap}.cv-package-body{padding:12px}.cv-package h3{font-size:18px}.cv-package-footer{padding:9px 12px;flex-wrap:wrap}.cv-package-footer>span:last-child{display:none}.cv-minimum{flex-direction:column}.cv-number-field{width:100%;flex:initial}.cv-number-field input{width:130px}.cv-number-field span{text-align:left}.cv-section-heading>.cv-small{font-size:10px}.cv-heading .cv-beta{font-size:9px}.cv-save-bar>div{width:100%;justify-content:flex-end}.cv-note{padding:0 8px}.cv-server-info>.cv-muted{font-size:11px}}

.cv-package-actions{display:flex;align-items:center;gap:7px;flex-wrap:wrap;justify-content:flex-end}.cv-delete{color:var(--danger)}.cv-mismatch{margin:0 17px 16px;padding:12px 14px;border:1px solid color-mix(in srgb,var(--warn) 24%,transparent);border-radius:7px;background:color-mix(in srgb,var(--warn) 5%,transparent);font-size:11px}.cv-mismatch>strong{font-size:11px;color:var(--warn);font-weight:600}.cv-mismatch>div{display:grid;grid-template-columns:83px 1fr;gap:4px 12px;margin-top:9px;color:var(--muted)}.cv-mismatch b{font-weight:500;color:var(--text)}.cv-mismatch b code{color:var(--subtle);margin-left:6px}.cv-mismatch>p{margin:8px 0 0;color:var(--warn);font-size:10px}.cv-delete-confirm{margin:0 17px 14px;border:1px solid color-mix(in srgb,var(--danger) 25%,transparent);background:color-mix(in srgb,var(--danger) 5%,transparent);border-radius:7px;padding:12px 14px}.cv-delete-confirm p{font-size:11px;color:var(--text);margin:0 0 11px}.cv-delete-confirm>div{display:flex;gap:8px;justify-content:flex-end}@media(max-width:620px){.cv-package-body{flex-wrap:wrap}.cv-package-actions{margin-left:auto}.cv-mismatch,.cv-delete-confirm{margin-left:12px;margin-right:12px}}
.cv-package-filters{display:grid;grid-template-columns:1fr 1fr;gap:6px;padding:4px;border:1px solid var(--border);border-radius:9px;background:var(--input)}.cv-filter{display:flex;align-items:center;justify-content:center;gap:8px;min-width:0;padding:10px 6px;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--muted);font:inherit;font-size:12px;cursor:pointer}.cv-filter span{font:10px var(--mono);padding:1px 5px;background:color-mix(in srgb,var(--muted) 10%,transparent);border-radius:4px}.cv-filter-selected{background:var(--surface);border-color:var(--border);color:var(--accent);box-shadow:0 1px 3px #00000008}.cv-filter:focus-visible{outline:2px solid var(--accent);outline-offset:2px}.cv-filter-help{font-size:11px;color:var(--muted);margin:10px 0 16px;line-height:1.8}.cv-package-empty{padding:26px 18px;text-align:center;border:1px dashed var(--border);border-radius:9px}.cv-package-empty strong{font-size:13px}.cv-package-empty p{font-size:11px;color:var(--muted);margin:8px 0 16px}@media(max-width:360px){.cv-filter{font-size:11px;gap:4px}.cv-filter span{padding:1px 4px}}
</style>
