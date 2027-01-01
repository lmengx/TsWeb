<script setup>
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { UiModal } from '@tsweb/client'
import AppSelect from './original/components/AppSelect.vue'
import BanLandscape from './BanLandscape.vue'
import { MAX_BAN_SECONDS } from '../ban-duration.js'
import { isLocalIp } from '../client/io-logic.js'

const props = defineProps({
  player: { type: String, required: true }, server: String, timed: Boolean,
  load: Function, submit: { type: Function, required: true },
  legacy: Object, existing: { type: Array, default: () => [] }, preview: Boolean,
})
const emit = defineEmits(['close', 'saved'])
const presets = [
  ['1 小时', 3600], ['1 天', 86400], ['30 天', 2592000], ['永久', null], ['自定义', -1],
]
const units = [{ label: '分钟', value: 60 }, { label: '小时', value: 3600 }, { label: '天', value: 86400 }]
const choice = ref(null), unit = ref(3600), amount = ref(''), reason = ref('不当行为')
const loading = ref(false), busy = ref(false), error = ref(''), receipt = ref(null)
const expanded = ref(''), scope = ref(null), clock = ref(Date.now()), copied = ref('')
let alive = true, timer, copiedTimer
const seconds = computed(() => choice.value === -1 ? Number(amount.value) * unit.value : choice.value)
const invalid = computed(() => {
  if (choice.value !== -1) return ''
  if (!/^[1-9]\d*$/.test(String(amount.value))) return '请填写大于 0 的整数'
  return seconds.value > MAX_BAN_SECONDS ? '封禁时长不能超过 36500 天' : ''
})
const unsafeLegacy = computed(() => !props.load && props.legacy?.ips?.some(isLocalIp))
const locked = computed(() => loading.value || busy.value || !!receipt.value || unsafeLegacy.value)
const format = ms => new Date(ms).toLocaleString('zh-CN', { year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hour12:false })
const sections = computed(() => [
  { key:'accounts', title:'连带账号', items:scope.value?.accounts, path:'M15 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M8.5 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M16 4a4 4 0 0 1 0 7m2 4a4 4 0 0 1 4 4v2' },
  { key:'ips', title:'IP 地址', items:scope.value?.ips, path:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM2 12h20M12 2a16 16 0 0 0 0 20 16 16 0 0 0 0-20' },
  { key:'uuids', title:'UUID', items:scope.value?.uuids, path:'M4 5a12 12 0 0 1 16 0M2 11a10 10 0 0 1 20 0M4 18a16 16 0 0 0 1-5 7 7 0 1 1 14 0c0 2 .4 4 1 5M7 21a20 20 0 0 0 1-8 4 4 0 0 1 8 0c0 3 .2 5 1 8M12 12c.3 3 .1 7-1 10m4-2-.4-2' },
])
const kicked = computed(() => Array.isArray(receipt.value?.kicked) ? receipt.value.kicked.length : receipt.value?.kicked)
const ticketCount = computed(() => scope.value?.existing ?? props.existing.length)
const permanent = computed(() => scope.value?.hasPermanent ?? props.existing.some(x => x.permanent || x.end_date_ticks === 3155378976000000000))
async function refresh() {
  if (busy.value || loading.value) return
  loading.value = true
  error.value = ''
  scope.value = null
  expanded.value = ''
  try {
    const result = props.load ? await props.load() : props.legacy
    if (result?.error || !result || (props.load && (!result.revision || result.player !== props.player)))
      throw Error(result?.error || '无法核对封禁范围')
    if (alive) scope.value = unsafeLegacy.value ? { ...result, ips:result.ips.filter(ip => !isLocalIp(ip)) } : result
  } catch (e) { error.value = e.message || '无法核对封禁范围' }
  finally { loading.value = false }
}
async function confirm() {
  if (locked.value || !scope.value || invalid.value || !reason.value.trim()) return
  if (seconds.value !== null && (!props.timed || !Number.isSafeInteger(seconds.value) || seconds.value < 1)) return
  busy.value = true
  error.value = ''
  try {
    const result = await props.submit({
      name: props.player, reason: reason.value.trim(),
      ...(seconds.value === null ? {} : {durationSeconds: seconds.value}),
      ...(scope.value.revision ? {scopeRevision: scope.value.revision} : {}),
    })
    if (!alive) return
    if (!result || result.error) throw Error(result?.error || '未收到封禁结果，请核对封禁列表')
    receipt.value = result
    emit('saved')
  } catch (e) {
    if (!alive) return
    error.value = e.message || '执行失败，请核对封禁列表'
    if (props.load) scope.value = null
    emit('saved')
  } finally { busy.value = false }
}
async function copy(text) {
  try {
    await navigator.clipboard.writeText(text)
    copied.value = text
    clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => { copied.value = '' }, 1400)
  } catch { copied.value = ''; error.value = '复制失败，可选中完整标识手动复制' }
}
onMounted(() => { refresh(); timer = setInterval(() => { clock.value = Date.now() }, 1000) })
onBeforeUnmount(() => { alive = false; clearInterval(timer); clearTimeout(copiedTimer) })
</script>

<template>
  <UiModal title="封禁玩家" :close-on-backdrop="!busy" @close="!busy && emit('close')">
    <template #title>
      <div class="ban-hero">
        <BanLandscape />
        <div class="heading"><h2>封禁玩家</h2><small v-if="preview">本地预览</small></div>
        <div class="identity">
          <span class="dot" :class="{ online: scope?.targetOnline && !receipt }"
            :title="receipt ? '已处理' : scope?.targetOnline ? '在线' : '离线'"></span>
          <b :title="player">{{ player }}</b><span class="divider"></span>
          <span class="server">{{ server || '当前服务器' }}</span>
        </div>
      </div>
    </template>
    <div class="ban-scroll">
      <template v-if="!receipt">
        <div class="label-row"><h3>封禁范围</h3>
          <span class="hint" v-if="scope?.excluded">已排除 {{ scope.excluded }} 个非公网地址</span>
        </div>
        <div v-if="loading" role="status" class="status">正在核对账号和在线连接…</div>
        <div v-if="scope" class="scope">
          <div v-for="row in sections" :key="row.key" class="group" :class="row.key">
            <button class="summary" type="button" :aria-expanded="expanded === row.key"
              :aria-controls="'ban-' + row.key" :disabled="!row.items?.length"
              @click="expanded = expanded === row.key ? '' : row.key">
              <svg viewBox="0 0 24 24"><path :d="row.path"/></svg>
              <span>{{ row.title }}</span>
              <strong>{{ row.items?.length ?? '—' }}</strong>
              <svg class="chevron" viewBox="0 0 24 24"><path d="m9 5 7 7-7 7"/></svg>
            </button>
            <div v-if="expanded === row.key" class="entries" :id="'ban-' + row.key">
              <template v-if="row.key === 'accounts'">
                <div v-for="p in row.items" :key="p.id ?? p.name" class="entry account">
                  <span class="dot" :class="{online:p.online}"></span>
                  <b>{{ p.name }}</b>
                  <span class="via">{{ p.viaIp && p.viaUuid ? 'IP + UUID' : p.viaUuid ? '同 UUID' : '同 IP' }}</span>
                  <span class="presence" :class="{live:p.online}">{{ p.online ? '在线' : '离线' }}</span>
                </div>
              </template>
              <template v-else>
                <div v-for="v in row.items" :key="v" class="entry identifier">
                  <code>{{ v }}</code>
                  <button type="button" class="copy" @click="copy(v)" :aria-label="'复制 ' + v" title="复制完整标识">
                    <svg viewBox="0 0 24 24"><path :d="copied === v ? 'm5 12 5 5L20 7' : 'M7 8V4h13v13h-4M4 8h12v13H4z'"/></svg>
                  </button>
                </div>
              </template>
            </div>
          </div>
        </div>
        <p v-if="unsafeLegacy" class="validation" role="alert">发现非公网 IP，旧版游戏端无法跳过这些地址。请先更新 Base 插件。</p>
        <p v-else-if="scope && !load" class="note">旧版游戏端无法核对连带账号，仅能保证踢出目标账号。</p>
        <p v-if="scope && ticketCount" class="notice ban-duration-replace-warning">将覆盖 {{ ticketCount }} 条生效中的封禁{{ permanent ? '（含永久封禁）' : '' }}。</p>
        <div class="label-row spacing"><h3>封禁时长</h3>
          <span v-if="!timed" class="hint">当前服仅支持永久封禁</span>
          <span v-else-if="!invalid" class="hint ban-duration-hint">{{ seconds === null ? '不会自动解封' : '到期自动解封 · ' + format(clock + seconds * 1000) }}</span>
        </div>
        <div class="durations">
          <button v-for="[label,value] in presets" :key="label" type="button" class="ban-duration-preset"
            :aria-pressed="choice === value" :disabled="locked || (!timed && value !== null)" @click="choice=value">{{ label }}</button>
        </div>
        <div class="ban-duration-custom" v-if="choice === -1">
          <input type="number" min="1" step="1" v-model="amount" :disabled="locked" placeholder="输入时长" aria-label="自定义封禁时长">
          <AppSelect v-model="unit" :options="units" />
        </div>
        <p v-if="invalid" class="validation" role="alert">{{ invalid }}</p>
        <div class="label-row spacing"><label for="ban-reason">封禁原因</label><span class="hint">{{ reason.length }} / 120</span></div>
        <input id="ban-reason" v-model="reason" type="text" maxlength="120" placeholder="填写原因，玩家被踢出时可见" :disabled="busy">
        <div v-if="scope && load" class="impact">
          <svg viewBox="0 0 24 24"><path d="m10 4-8 14a2 2 0 0 0 2 3h16a2 2 0 0 0 2-3L14 4a2.3 2.3 0 0 0-4 0ZM12 9v4m0 4v.1"/></svg>
          <div><b>{{ scope.online ? '封禁后将立即踢出 ' + scope.online + ' 名在线玩家' : '当前没有匹配的在线玩家' }}</b>
            <p>封禁目标账号及上述 IP、UUID。直接关联的在线账号也会被踢出。<template v-if="scope.guests">含 {{ scope.guests }} 个未登录连接。</template></p></div>
        </div>
        <div v-if="error" class="validation" role="alert">{{ error }} <button v-if="!scope" @click="refresh">重新核对</button></div>
      </template>
      <div v-else class="give-success" role="status">
        <svg viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM8 12l3 3 5-6"/></svg>
        <h3>{{ preview ? '模拟封禁完成' : '封禁已生效' }}</h3>
        <p v-if="Number.isInteger(kicked)">已踢出 {{ kicked }} 名在线玩家</p>
        <p v-if="receipt.kickedNames?.length">{{ receipt.kickedNames.join('、') }}</p>
        <p v-if="receipt.kickFailed" class="validation">{{ receipt.kickFailed }} 个连接未能踢出，请核查在线列表。{{ receipt.kickFailedNames?.join('、') }}</p>
        <p v-if="receipt.kickError" class="validation">{{ receipt.kickError }}</p>
        <p v-if="receipt.response">{{ receipt.response }}</p>
        <p v-if="receipt.endDateTicks && !receipt.permanent">到期自动解封 · {{ format((Number(receipt.endDateTicks)-621355968000000000)/10000) }}</p>
        <p v-if="receipt.bansReplaced?.length">已覆盖原有封禁记录 #{{ receipt.bansReplaced.join('、#') }}</p>
      </div>
    </div>
    <div class="ban-footer">
      <button type="button" class="dismiss" :disabled="busy" @click="emit('close')">{{ receipt ? '完成' : '取消' }}</button>
      <button v-if="!receipt" class="ban-submit-btn" type="button"
        :disabled="locked || !scope || !!invalid || !reason.trim()" @click="confirm">
        <svg viewBox="0 0 24 24"><path d="M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM5 5l14 14"/></svg>
        {{ busy ? '处理中…' : preview ? '模拟封禁并踢出' : '确认封禁并踢出' }}
      </button>
    </div>
  </UiModal>
</template>
<style scoped>
:global(#tsweb-overlays .ui-modal:has(.ban-hero)){
  padding:0; width:min(566px,100%); display:flex; flex-direction:column; max-height:min(94dvh,940px);
  border-radius:20px; overflow:hidden; outline:none; box-shadow:0 32px 108px #03081759,0 8px 22px #07091d2e;
}
:global(#tsweb-overlays .ui-modal:has(.ban-hero)>header){position:relative;padding:0;margin:0;border:none;flex:none;overflow:hidden}
:global(#tsweb-overlays .ui-modal:has(.ban-hero)>header>.icon-button){
  position:absolute;right:15px;top:14px;color:white;background:#11182e59;border:1px solid #ffffff2a;
  width:30px;height:30px;border-radius:50%;display:grid;place-items:center;cursor:pointer;padding:6px;
}
:global(#tsweb-overlays .ui-modal:has(.ban-hero)>header>.icon-button:hover){background:#11182eaa}
.ban-hero,.ban-scroll,.ban-footer{box-sizing:border-box;font-size:14px;line-height:1.5;text-align:left}
.ban-hero{width:100%;position:relative;isolation:isolate;padding:21px 26px 20px;color:#fff;background:#192545}
.ban-hero .ban-landscape{z-index:-1}
.heading,.identity,.summary,.label-row,.ban-footer,.entry,.ban-duration-custom,.ban-submit-btn,.impact{display:flex;align-items:center}
.heading{gap:12px}
.heading h2{margin:0;font-size:22px;font-weight:650;line-height:1.45;letter-spacing:.02em;color:white}
.heading small{font-size:11px;letter-spacing:.04em;color:#e1e5ff;background:#c2caff1c;border:1px solid #c3cfff45;border-radius:6px;padding:1px 7px}
.identity{margin-top:7px;gap:9px;font-size:14px;max-width:76%}
.identity b,.server{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.identity b{font-weight:600;min-width:1.5em}
.divider{width:1px;height:12px;flex:none;background:#cedaff55;margin:0 2px}
.server{color:#c6cee6;font-size:13px}
.dot{display:block;width:7px;height:7px;flex:none;border-radius:50%;background:var(--subtle)}
.dot.online{background:#29ce94}
.identity .online{background:#53edbb;box-shadow:0 0 0 3px #53edbb1e}
.ban-scroll{min-height:0;overflow:auto;overscroll-behavior:contain;padding:21px 26px 18px;scrollbar-width:thin}
.ban-footer{flex:none;justify-content:flex-end;gap:10px;padding:15px 26px 18px;border-top:1px solid var(--border);background:color-mix(in srgb,var(--surface-raised) 28%,var(--surface-solid))}
button,input{font:inherit;box-sizing:border-box;min-width:0}
button{cursor:pointer;transition:background-color .14s,border-color .14s,color .14s;outline-offset:-3px}
button:disabled{cursor:not-allowed;opacity:.52}
button:focus-visible,input:focus-visible{outline:2px solid var(--accent)}
svg:not(.ban-landscape){width:18px;height:18px;fill:none;stroke:currentColor;stroke-linecap:round;stroke-linejoin:round;stroke-width:1.8;flex:none}
.label-row{gap:10px;justify-content:space-between;margin-bottom:10px}
.label-row h3,.label-row label{font-size:15px;font-weight:650;margin:0;color:var(--text);flex:none}
.hint,.note{color:var(--muted);font-size:12px}
.hint{text-align:right}
.spacing{margin-top:18px}
.scope{border-radius:12px;overflow:hidden;border:1px solid var(--border)}
.group+.group{border-top:1px solid var(--border)}
.summary{width:100%;border:0;background:none;color:var(--text);font-weight:500;gap:11px;padding:0 15px;height:46px;line-height:1}
.summary:not(:disabled):hover,.summary[aria-expanded=true],.copy:hover{background:color-mix(in srgb,var(--accent) 6%,transparent)}
.summary:disabled{opacity:1;cursor:default}
.summary strong{margin-left:auto;min-width:28px;padding:4px 8px;box-sizing:border-box;border-radius:7px;text-align:center;font-size:13px;line-height:15px;font-weight:650;font-variant-numeric:tabular-nums}
.accounts{--mark:var(--accent)}
.ips{--mark:light-dark(#2879c3,#6db7ff)}
.uuids{--mark:light-dark(#0b897e,#38d8ca)}
.summary strong,.summary>svg:first-child{color:var(--mark)}
.summary strong{background:color-mix(in srgb,var(--mark) 10%,transparent)}
.summary .chevron{width:14px;color:var(--subtle);transition:transform .16s}
.summary[aria-expanded=true] .chevron{transform:rotate(90deg)}
.entries{max-height:190px;overflow:auto;scrollbar-width:thin;padding:0 14px 0 19px;background:color-mix(in srgb,var(--surface-raised) 39%,transparent)}
.entry{min-height:38px;gap:10px;font-size:13px;overflow-wrap:anywhere}
.entry+.entry{border-top:1px solid var(--border-light)}
.entry b{font-weight:550}
.via,.presence{color:var(--muted);font-size:12px;white-space:nowrap}
.via{margin-left:auto}
.live{color:var(--ok)}
code{font:12.5px/1.55 var(--mono);white-space:normal;letter-spacing:.015em;padding:8px 0;user-select:all;word-break:break-all}
.copy{margin-left:auto;border:none;background:none;border-radius:6px;color:var(--muted);padding:6px;display:grid}
.copy svg{width:15px;height:15px}
.durations{display:grid;grid-template-columns:repeat(5,1fr);gap:8px}
.ban-duration-preset,input,.dismiss{background:var(--surface-solid);color:var(--text);border:1px solid var(--border);border-radius:9px;height:39px}
.ban-duration-preset{padding:0 2px;font-size:13.5px}
.ban-duration-preset:hover:not(:disabled),.dismiss:hover{border-color:var(--accent)}
.ban-duration-preset[aria-pressed=true]{color:var(--accent);border-color:var(--accent);font-weight:650;background:color-mix(in srgb,var(--accent) 8%,var(--surface-solid));box-shadow:inset 0 0 0 .5px var(--accent)}
.ban-duration-custom{gap:10px;margin-top:10px}
.ban-duration-custom :deep(.app-select){width:160px;flex:none}
.ban-duration-custom :deep(.app-select-trigger){width:100%;height:41px}
.ban-duration-custom input{min-width:0}
input{width:100%;padding:0 12px;height:41px}
input::placeholder{color:var(--subtle)}
.impact{margin-top:17px;align-items:flex-start;gap:10px;background:color-mix(in srgb,#ef9a28 10%,var(--surface-solid));border:1px solid color-mix(in srgb,#ef9a28 24%,transparent);color:var(--warn);padding:11px 13px;border-radius:10px}
.impact svg{margin-top:1px;width:17px}
.impact b{font-size:13px;font-weight:600}
.impact p{font-size:12px;margin:3px 0 0;color:color-mix(in srgb,var(--warn) 68%,var(--text))}
.validation,.notice{color:var(--danger);font-size:13px;margin:10px 0 0}
.validation button{color:inherit;background:none;border:none;text-decoration:underline}
.status,.give-success{padding:24px 0;color:var(--muted);text-align:center}
.give-success svg{width:44px;height:44px;color:var(--ok)}
.give-success h3{margin:8px 0;font-size:20px;color:var(--text)}
.give-success p{margin:5px 0;overflow-wrap:anywhere}
.ban-footer button{height:40px;border-radius:10px;font-weight:550;padding:0 20px}
.ban-submit-btn{background:#dc394a;color:#fff;border:1px solid #cc3044;gap:8px;justify-content:center;box-shadow:0 2px 4px #93273726}
.ban-submit-btn:not(:disabled):hover{background:#bd2a3d}
.ban-submit-btn svg{width:16px}
@media(max-width:560px){
  :global(#tsweb-overlays .ui-backdrop:has(.ban-hero)){padding:10px}
  :global(#tsweb-overlays .ui-modal:has(.ban-hero)){border-radius:16px;max-height:calc(100dvh - 20px)}
  .ban-hero{padding:17px 17px 15px}.ban-hero .ban-landscape{width:128%;left:-28%}
  .heading h2{font-size:20px}.identity{max-width:68%}
  .ban-scroll{padding:16px}.spacing{margin-top:15px}.durations{gap:5px}
  .ban-duration-preset{font-size:12.5px}.ban-footer{padding:12px 16px}.ban-footer button{padding:0 14px}
  .ban-submit-btn{flex:1}.summary{height:44px}.hint,.via,.presence{font-size:11.5px}
  .impact{padding:9px 10px;gap:8px}
  .identifier code{font-size:11.5px}
}
</style>
