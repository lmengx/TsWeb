<script setup>
import { groupBans } from '../../shared/ban-groups.js'
import { ref, computed, watch, onMounted, onUnmounted, Transition } from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import { useHost } from '@tsweb/client'
import { bossImage } from '../core/boss-images.js'
import { hourlySegments } from '../core/hourly-curve.js'
import heart from '../../plugins/data-items/client/img/img/Item_29.png'
import star from '../../plugins/data-items/client/img/img/Item_75.png'
import mana from '../../plugins/data-items/client/img/img/Item_109.png'
import shield from '../../plugins/data-items/client/img/img/Item_156.png'
import UiSelect from '../ui/UiSelect.vue'
import NavIcon from '../ui/NavIcon.vue'
const host = useHost()
const canRanking = computed(() => host.canAction('online-stats.get.online.stats.ranking.stats'))
const canHourly = computed(() => host.canAction('online-stats.get.online.stats.hourly'))
const ConsoleTerminal = computed(() =>
  host.registry.overviewPanels?.find(p => p.owner === 'base' && p.id === 'terminal')?.component
  ?? (host.canFeature('base:terminal') && host.registry.pages.find(p => p.path === '/s/terminal')?.component))
const BanListView = computed(() => host.registry.overviewPanels?.find(p => p.owner === 'base' && p.id === 'bans')?.component)
const statsErrors = ref([])
const rankError = ref('')
const rankModalError = ref('')
const hourlyError = ref('')
const progressData = ref(null)
const bossJournal = computed(() => {
  const { serverId, accessPending, disposing } = host.state
  if (!serverId || accessPending || disposing.includes('world-info')) return null
  const page = host.registry.pages.find(p => p.owner === 'world-info' && p.id === 'world-info')
  return page?.path && host.canFeature(page.feature)
    ? { path: page.path, query: { section: 'bosses' } }
    : null
})
const progressLoading = ref(false)
const progressError = ref('')
let progressFetchSeq = 0
// 世界信息按接口 Bosses 顺序展示，已击败状态使用世界 Downed 标记。
const progressBoss = computed(() => progressData.value?.Bosses.filter(boss => boss.Downed).at(-1))
const defeatedCount = computed(() => progressData.value?.Bosses.filter(boss => boss.Downed).length ?? 0)
const progressBossImage = computed(() => bossImage(progressBoss.value?.Name))
const bossImageFailed = ref(false)
watch(progressBossImage, () => { bossImageFailed.value = false })
const fetchProgress = async () => {
  const seq = ++progressFetchSeq
  const serverId = host.state.serverId
  if (!serverId) { progressLoading.value = false; return }
  progressLoading.value = true
  try {
    const data = await host.api(`/api/servers/${encodeURIComponent(serverId)}/progress`)
    if (!Array.isArray(data?.Bosses) || data.Bosses.some(boss => !boss || typeof boss.Name !== 'string' || typeof boss.Downed !== 'boolean')) {
      throw new Error('服务器进度数据不可用')
    }
    if (seq !== progressFetchSeq || serverId !== host.state.serverId) return
    progressData.value = data
    progressError.value = ''
  } catch (err) {
    if (seq !== progressFetchSeq || serverId !== host.state.serverId) return
    progressData.value = null
    progressError.value = err.message
  } finally {
    if (seq === progressFetchSeq) progressLoading.value = false
  }
}
const get = async (url) => {
  const path = url.replace('/api/online/ranking/stats', '/api/online-stats/ranking-stats').replace('/api/online/hourly', '/api/online-stats/hourly')
  const result = await host.api(path)
  if (result.unavailable || result.error) throw new Error(result.hint || result.error || '统计数据暂不可用')
  return { json: async () => result }
}
import Loading from '../../plugins/base/ui/original/components/Loading.vue'

onUnmounted(() => {
  statsFetchSeq++
  rankFetchSeq++
  rankModalFetchSeq++
  hourlyFetchSeq++
  progressFetchSeq++
  stopAutoCycle()
  if (statsTimer) {
    clearInterval(statsTimer)
    statsTimer = null
  }
})

const router = useRouter()
const selectedServer = computed(() => host.state.servers?.find(server => server.id === host.state.serverId))

const openPlayersPage = () => {
  if (host.canFeature('base:players')) router.push('/s/players')
}

const openPlayerDetail = (name) => {
  if (host.canFeature('base:player-detail')) router.push(`/s/players/${encodeURIComponent(name)}`)
}

const toLocalDateString = (date) => {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

const clockNow = ref(new Date())
// 旧 DLL 不返回服端时钟，此时保持浏览器本地日期。
const serverHour = ref(null)
const today = computed(() => serverHour.value?.date ?? toLocalDateString(clockNow.value))
const currentHour = computed(() => serverHour.value?.hour ?? clockNow.value.getHours())

// ── 统计数据 ──
const capacity = ref(null)
const onlineCount = ref('—')
const totalUsers = ref('—')
const qqCount = ref('—')
const qqPage = computed(() => host.registry.pages.find(page =>
  page.owner === 'qq-bind' || (page.owner === 'qq-serve' && page.id === 'qq-bind')
))
const banCount = ref('—')
const banError = ref('')
const statsLoading = ref(false)
const activePlayers = ref([])
const recentBans = ref([])
const banPreviewViewport = ref(null)
const banPreviewLimit = ref(6)
const visibleBans = computed(() => recentBans.value.slice(0, banPreviewLimit.value))
let banPreviewObserver = null

onMounted(() => {
  const viewport = banPreviewViewport.value
  if (!viewport || typeof ResizeObserver === 'undefined') return
  banPreviewObserver = new ResizeObserver(([entry]) => {
    // Each row is 30px tall with a 5px gap; leave 2px below the last row.
    banPreviewLimit.value = Math.max(0, Math.floor((entry.contentRect.height - 2 + 5) / 35))
  })
  banPreviewObserver.observe(viewport)
})
onUnmounted(() => banPreviewObserver?.disconnect())

// 定时刷新
let statsTimer = null
let statsFetchSeq = 0

const fetchStats = async () => {
  const seq = ++statsFetchSeq
  const serverId = host.state.serverId
  if (!serverId) { statsLoading.value = false; return }
  statsLoading.value = true
  const qqEnabled = !!qqPage.value && host.canFeature(qqPage.value.feature)
  const results = await Promise.allSettled([
    get(`/api/servers/${encodeURIComponent(host.state.serverId)}/status`),
    get('/api/base/players/list?page=1&pageSize=1'),
    get('/api/base/bans/list'),
    qqEnabled ? get('/api/qq-bind/list?page=1&pageSize=1') : Promise.resolve(null),
  ])
  if (seq !== statsFetchSeq || serverId !== host.state.serverId) return
  statsLoading.value = false
  statsErrors.value = results.flatMap((r, i) => r.status === 'rejected' ? [`${['当前在线', '注册总数', '封禁记录', 'QQ 绑定'][i]}：${r.reason.message}`] : [])
  if (results[0].status === 'fulfilled') {
    const raw = await results[0].value.json()
    const status = raw.status && typeof raw.status === 'object' ? raw.status : raw
    capacity.value = status.maxplayers || selectedServer.value?.capacity || null
    const count = Number(status.playercount ?? NaN)
    onlineCount.value = Number.isInteger(count) && count >= 0 ? count : '—'
    activePlayers.value = (status.players || []).map(p => typeof p === 'string' ? p : p.username || p.nickname || p.name).filter(Boolean)
  } else { capacity.value = null; onlineCount.value = '—'; activePlayers.value = [] }
  if (results[1].status === 'fulfilled') {
    const users = await results[1].value.json()
    totalUsers.value = users.total ?? users.users?.length ?? 0
  } else totalUsers.value = '—'
  if (results[2].status === 'fulfilled') {
    const result = await results[2].value.json()
    const records = result.bans || []
    const bans = groupBans(records)
    banError.value = ''
    banCount.value = (result.total ?? records.length) - records.length + bans.length
    recentBans.value = bans
  } else { banError.value = results[2].reason.message; banCount.value = '—'; recentBans.value = [] }
  qqCount.value = !qqEnabled ? (qqPage.value ? '无权限' : '未安装') : results[3].status === 'fulfilled' ? (await results[3].value.json()).total ?? 0 : '—'
}

// ── 封禁模态框 ──
const showBanModal = ref(false)
const initialBanTicket = ref(null)
const openBanModal = (ticket = null) => {
  if (!BanListView.value) return
  initialBanTicket.value = ticket
  showBanModal.value = true
}
const closeBanModal = () => { showBanModal.value = false }
const openBanAccount = (username) => {
  closeBanModal()
  openPlayerDetail(username)
}

watch(() => host.state.serverId, () => {
  progressData.value = null
  progressError.value = ''
  capacity.value = null
  activePlayers.value = []
  onlineCount.value = totalUsers.value = qqCount.value = '—'
  fetchProgress()
  banCount.value = '—'
  recentBans.value = []
  banError.value = ''
  statsErrors.value = []
  showBanModal.value = false
  // Retain the old clock until fetchHourly can move a followed date to the new server's day.
  liveDay.value = null
  hourlyFetchSeq++
  hourlyLoading.value = false
  hourlyData.value = []
  hideHourlyTooltip()
  refreshOverview()
}, { flush: 'sync' })

// ── 排行榜切换 ──
const rankType = ref('online')
const rankTypes = [
  { key: 'online', label: '在线时长', unit: 'min', fmt: (v) => { const h = Math.floor(v / 60); const m = v % 60; return h > 0 ? `${h}h ${m}m` : `${m}m` } },
  { key: 'deaths', label: '死亡', unit: '次', fmt: (v) => `${v}次` },
  { key: 'fishing', label: '钓鱼任务', unit: '个', fmt: (v) => `${v}个` },
]
const rankLabel = computed(() => rankTypes.find(t => t.key === rankType.value)?.label ?? '在线时长')
const rankFmt = computed(() => rankTypes.find(t => t.key === rankType.value)?.fmt ?? ((v) => v))

// ── 模态框独立格式化器 ──
const rankModalFmt = computed(() => rankTypes.find(t => t.key === rankModalType.value)?.fmt ?? ((v) => v))

const rankData = ref([])
const rankKey = ref(0)

// 请求序列号，用于忽略过期响应
let rankFetchSeq = 0
let rankModalFetchSeq = 0

// 模态框分页状态
const showRankModal = ref(false)
const rankModalType = ref('online')
const rankModalData = ref([])
const rankModalPage = ref(1)
const rankModalPageSize = ref(10)
const rankModalTotal = ref(0)

const fetchRank = async (type, page = 1, pageSize = 5) => {
  if (!host.state.serverId || !canRanking.value) return { ranking: [], total: 0 }
  const seq = ++rankFetchSeq
  rankError.value = ''
  try {
    const res = await get(`/api/online/ranking/stats?type=${type}&page=${page}&pageSize=${pageSize}`)
    const json = await res.json()
    if (seq !== rankFetchSeq) return // 已过期，忽略
    if (pageSize <= 5 && page === 1) {
      rankData.value = json.ranking || []
      rankType.value = type
      rankKey.value++
    }
    return json
  } catch (err) { if (seq === rankFetchSeq) rankError.value = err.message; return { ranking: [], total: 0 } }
}

const openRankModal = async () => {
  stopAutoCycle()
  rankModalType.value = rankType.value
  rankModalPage.value = 1
  rankModalPageSize.value = 10
  rankModalData.value = []
  rankModalTotal.value = 0
  showRankModal.value = true
  await fetchRankModal()
}

const closeRankModal = () => {
  rankModalFetchSeq++
  showRankModal.value = false
  startAutoCycle()
}

const fetchRankModal = async () => {
  if (!canRanking.value) return
  const seq = ++rankModalFetchSeq
  rankModalError.value = ''
  try {
    const res = await get(`/api/online/ranking/stats?type=${rankModalType.value}&page=${rankModalPage.value}&pageSize=${rankModalPageSize.value}`)
    const json = await res.json()
    if (seq !== rankModalFetchSeq || !showRankModal.value) return
    rankModalData.value = json.ranking || []
    rankModalTotal.value = json.total || 0
  } catch (err) {
    if (seq === rankModalFetchSeq && showRankModal.value) rankModalError.value = err.message
  }
}

const rankModalTotalPages = computed(() => Math.max(1, Math.ceil(rankModalTotal.value / rankModalPageSize.value)))

const goRankModalPage = async (p) => {
  if (p < 1 || p > rankModalTotalPages.value) return
  rankModalPage.value = p
  await fetchRankModal()
}

const setRankModalPageSize = async (size) => {
  rankModalPageSize.value = size
  rankModalPage.value = 1
  await fetchRankModal()
}

// ── 排行榜自动切换 ──
let autoCycleTimer = null
const autoCycleEnabled = ref(true)
const rankHovering = ref(false)

const startAutoCycle = () => {
  stopAutoCycle()
  if (!canRanking.value || !autoCycleEnabled.value || showRankModal.value) return
  autoCycleTimer = setInterval(() => {
    if (rankHovering.value) return
    const keys = rankTypes.map(t => t.key)
    const idx = keys.indexOf(rankType.value)
    const nextType = keys[(idx + 1) % keys.length]
    fetchRank(nextType, 1, 5)
  }, 5000)
}

const stopAutoCycle = () => {
  if (autoCycleTimer) {
    clearInterval(autoCycleTimer)
    autoCycleTimer = null
  }
}

const onRankMouseEnter = () => {
  rankHovering.value = true
}

const onRankMouseLeave = () => {
  rankHovering.value = false
  if (autoCycleEnabled.value) {
    stopAutoCycle()
    startAutoCycle()
  }
}

const toggleRankType = () => {
  stopAutoCycle()
  autoCycleEnabled.value = false
  const keys = rankTypes.map(t => t.key)
  const idx = keys.indexOf(rankType.value)
  const nextType = keys[(idx + 1) % keys.length]
  fetchRank(nextType, 1, 5)
}

// ── 逐时在线 ──
const props = defineProps({ initialDate: String })
const hourlyDate = ref(props.initialDate || today.value)
const hourlyData = ref([])
const liveDay = ref(null)
const hourlyLoading = ref(false)
const hourlyTooltip = ref({ show: false, hour: null, x: 0, y: 0 })
const maxVisibleHour = computed(() => hourlyDate.value === today.value ? currentHour.value : hourlyDate.value < today.value ? 23 : -1)
let hourlyFetchSeq = 0

const fetchHourly = async () => {
  if (!host.state.serverId || !canHourly.value || !hourlyDate.value) return
  const seq = ++hourlyFetchSeq
  const date = hourlyDate.value
  hourlyLoading.value = true
  hourlyError.value = ''
  hourlyTooltip.value.show = false
  try {
    const res = await get(`/api/online/hourly?date=${date}`)
    const json = await res.json()
    if (seq !== hourlyFetchSeq) return
    const stamp = /^(\d{4})(\d{2})(\d{2})([01]\d|2[0-3])$/.exec(String(json.server_hour_ts))
    const previousToday = today.value
    serverHour.value = stamp ? { date: `${stamp[1]}-${stamp[2]}-${stamp[3]}`, hour: Number(stamp[4]) } : null
    if (date === previousToday && date !== today.value) {
      hourlyDate.value = today.value
      return
    }
    hourlyData.value = json.hours || []
  } catch (err) {
    if (seq === hourlyFetchSeq) {
      hourlyError.value = err.message
      hourlyData.value = []
    }
  } finally {
    if (seq === hourlyFetchSeq) hourlyLoading.value = false
  }
}

// Keep higher observations from the status poll even if the game has not sampled them yet.
// Pair the two requests from one refresh so an old count cannot move into a new hour.
async function refreshOverview() {
  const stats = fetchStats()
  const seq = statsFetchSeq
  if (!canHourly.value || !hourlyDate.value || hourlyLoading.value) return
  await Promise.all([stats, fetchHourly()])
  if (seq !== statsFetchSeq || !canHourly.value || hourlyError.value || !Number.isInteger(onlineCount.value)) return
  if (liveDay.value?.date !== today.value) liveDay.value = { date: today.value, points: [] }
  const points = liveDay.value.points
  const hour = currentHour.value
  if (!points[hour] || onlineCount.value > points[hour].count) {
    points[hour] = {
      count: onlineCount.value,
      names: activePlayers.value.length === onlineCount.value ? [...activePlayers.value] : [],
      source: '实时观测',
    }
  }
}

const hourlyPoints = computed(() => {
  const points = Array(24).fill(null)
  for (const h of hourlyData.value) {
    const hour = h.hour_ts % 100
    const names = h.online_players || []
    if (hour >= 0 && hour < 24) points[hour] = {
      count: h.count ?? names.length, names, source: h.legacy === false ? '小时峰值' : '历史快照',
    }
  }
  if (liveDay.value?.date === hourlyDate.value) {
    liveDay.value.points.forEach((live, hour) => {
      if (!points[hour] || live.count > points[hour].count) points[hour] = live
    })
  }
  return points
})
const hoveredPoint = computed(() => hourlyPoints.value[hourlyTooltip.value.hour])
const barHeights = computed(() => hourlyPoints.value.map(point => point?.count ?? null))
const samples = computed(() => barHeights.value.slice(0, maxVisibleHour.value + 1))
const hasSamples = computed(() => samples.value.some(value => value != null))
const peak = computed(() => Math.max(0, ...samples.value.filter(value => value != null)))
const tick = computed(() => Math.max(1, Math.ceil(peak.value / 4)))
const chartY = count => 100 - count * 25 / tick.value
const segments = computed(() => hourlySegments(samples.value, chartY))

const showHourlyTooltip = (hour, event) => {
  const anchor = event.currentTarget.getBoundingClientRect()
  hourlyTooltip.value = {
    show: true,
    hour,
    x: Math.max(12, Math.min(anchor.left, window.innerWidth - 232)),
    y: anchor.top - 6,
  }
}
const hideHourlyTooltip = () => { hourlyTooltip.value.show = false }

watch(hourlyDate, () => {
  hourlyData.value = []
  if (hourlyDate.value) fetchHourly()
  else { hourlyFetchSeq++; hourlyLoading.value = false; hideHourlyTooltip() }
}, { flush: 'sync' })
watch([canRanking, canHourly], ([ranking, hourly]) => {
  rankFetchSeq++
  rankModalFetchSeq++
  hourlyFetchSeq++
  if (ranking) { fetchRank(rankType.value); startAutoCycle() }
  else { stopAutoCycle(); showRankModal.value = false; rankData.value = []; rankError.value = '' }
  if (hourly) fetchHourly()
  else { liveDay.value = null; hourlyData.value = []; hourlyLoading.value = false; hourlyError.value = ''; hourlyTooltip.value.show = false }
}, { flush: 'sync' })

// ── 工具函数 ──
const banDate = (ms) => ms == null ? '时间未知' : new Date(ms).toLocaleString('zh-CN')

onMounted(() => {
  refreshOverview()
  fetchProgress()
  fetchRank('online', 1, 5)
  startAutoCycle()
  // 每10秒刷新概览统计数据
  statsTimer = setInterval(() => {
    fetchProgress()
    const previousToday = today.value
    clockNow.value = new Date()
    if (hourlyDate.value === previousToday && previousToday !== today.value) {
      // Legacy clock rollover: fetchHourly follows the date watcher.
      hourlyDate.value = today.value
    }
    refreshOverview()
  }, 10000)
})
</script>

<template>
  <div class="dashboard">
    <header class="overview-heading">
      <h1>服务器总览</h1>
      <span v-if="selectedServer" class="overview-world">{{ selectedServer.name || selectedServer.host }}</span>
      <a v-if="host.canFeature('web:servers')" class="overview-manage" href="#/b/servers">
        <NavIcon name="server" />服务器管理<NavIcon name="arrow-right" />
      </a>
    </header>
    <p v-if="!host.state.serverId" class="notice">请选择服务器以查看首页数据。</p>
    <p v-for="message in statsErrors" :key="message" class="error" role="alert">{{ message }}</p>

    <div class="stat-cards">
      <slot name="metrics" :online="onlineCount" :total="totalUsers" :bindings="qqCount" :bans="banCount" :server="selectedServer">
        <div class="stat-card metrics-row">
          <button type="button" class="metric" :disabled="!host.canFeature('base:players')" @click="openPlayersPage">
            <span>当前在线</span><strong>{{ onlineCount }} <small v-if="capacity">/ {{ capacity }}</small></strong>
            <img :src="heart" alt="">
          </button>
          <button type="button" class="metric" :disabled="!host.canFeature('base:players')" @click="openPlayersPage">
            <span>注册总数</span><strong>{{ totalUsers }}</strong><img :src="star" alt="">
          </button>
          <button type="button" class="metric" :disabled="!qqPage?.path || !host.canFeature(qqPage.feature)" @click="router.push(qqPage.path)">
            <span>QQ 绑定</span><strong :class="{ unavailable: typeof qqCount !== 'number' }">{{ qqCount }}</strong><img :src="mana" alt="">
          </button>
          <button type="button" class="metric" :disabled="!BanListView" @click="openBanModal()">
            <span>封禁记录</span><strong>{{ banCount }}</strong><img :src="shield" alt="">
          </button>
        </div>
      </slot>

      <div class="bottom-split" :class="{ basic: !canHourly && !canRanking }">
        <section class="card hourly-card">
          <div class="card-header">
            <h3><NavIcon name="activity" />每小时在线</h3>
            <span v-if="canHourly && hasSamples && !hourlyError" class="peak">峰值 <b>{{ peak }}</b> 人</span>
            <input v-if="canHourly" aria-label="每小时在线日期" type="date" v-model="hourlyDate" :max="today" class="filter-date" />
          </div>
          <div class="card-body">
            <p v-if="!canHourly" class="card-empty">在线统计插件未启用或无访问权限</p>
            <p v-else-if="!hourlyDate" class="card-empty">请选择日期</p>
            <Loading v-else-if="hourlyLoading && !hasSamples" size="sm" text="加载中..." />
            <p v-else-if="hourlyError" class="card-empty" role="alert">{{ hourlyError }}</p>
            <p v-else-if="!hasSamples && !hourlyData.length" class="card-empty">当天暂无在线记录</p>
            <slot v-else-if="$slots.trend" name="trend" :values="barHeights" :last-hour="maxVisibleHour" :show="showHourlyTooltip" :hide="hideHourlyTooltip" />
            <div v-else class="trend">
              <div v-for="n in 5" :key="n" class="grid-line" :style="{ top: (n - 1) * 25 + '%' }" aria-hidden="true">
                <span>{{ tick * (5 - n) }}</span>
              </div>
              <svg v-if="segments.length" viewBox="0 0 240 100" preserveAspectRatio="none" aria-hidden="true">
                <defs>
                  <linearGradient id="overview-area" x2="0" y2="1">
                    <stop stop-color="currentColor" stop-opacity=".37" />
                    <stop offset="1" stop-color="currentColor" stop-opacity=".015" />
                  </linearGradient>
                </defs>
                <g v-for="segment in segments" :key="segment.first" :transform="`translate(${segment.first * 10} 0)`">
                  <path :d="segment.area" fill="url(#overview-area)" />
                  <path :d="segment.path" fill="none" stroke="currentColor" stroke-width="2.6" vector-effect="non-scaling-stroke" />
                </g>
              </svg>
              <div v-for="(count, hour) in barHeights" :key="hour" class="bar-col" :class="{ future: hour > maxVisibleHour }"
                @mouseenter="hour <= maxVisibleHour && showHourlyTooltip(hour, $event)" @mouseleave="hideHourlyTooltip">
                <button v-if="hour <= maxVisibleHour" type="button" class="bar-target" :class="{ latest: count != null && (hour === maxVisibleHour || segments.some(s => s.single && s.first === hour)), missing: count == null }"
                  :style="{ '--point': count == null ? null : chartY(count) + '%' }" :aria-label="`${String(hour).padStart(2, '0')}:00，${count == null ? '暂无采样' : count + ' 人在线'}`"
                  @focus="showHourlyTooltip(hour, $event)" @blur="hideHourlyTooltip"
                  @click="showHourlyTooltip(hour, $event)" @keydown.esc="hideHourlyTooltip"></button>
                <span v-if="hour % 4 === 0 || hour === 23" aria-hidden="true">{{ String(hour).padStart(2, '0') }}</span>
              </div>
            </div>
          </div>
        </section>
        <section class="card progress-card" :class="{ clickable: !!bossJournal }" aria-label="服务器进度">
          <div class="card-header"><h3><NavIcon name="trophy" />服务器进度</h3></div>
          <RouterLink v-if="bossJournal" :to="bossJournal" class="progress-link" aria-label="查看世界信息中的 Boss 图鉴">
            <NavIcon name="arrow-right" />
          </RouterLink>
          <div class="progress-body" aria-live="polite">
            <p v-if="!host.state.serverId" class="card-empty">请选择服务器</p>
            <Loading v-else-if="progressLoading && !progressData && !progressError" size="sm" text="加载中..." />
            <p v-else-if="progressError" class="card-empty" role="alert">{{ progressError }}</p>
            <template v-else-if="progressBoss">
              <img v-if="progressBossImage && !bossImageFailed" :key="progressBossImage" class="progress-boss-image" :src="progressBossImage" :alt="progressBoss.Name" @error="bossImageFailed = true" />
              <svg v-else class="progress-icon" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M8 3h8v5a4 4 0 0 1-8 0V3Z" /><path d="M8 5H4v2a4 4 0 0 0 4 4M16 5h4v2a4 4 0 0 1-4 4M12 12v6M8 21h8M9 18h6" />
              </svg>
              <strong class="progress-name">{{ progressBoss.Name }}</strong>
              <span class="progress-status">已击败</span>
            </template>
            <p v-else class="card-empty">尚未击败 Boss</p>
            <div v-if="progressData?.Bosses.length" class="progress-summary">
              <span>Boss 进度</span>
              <strong>{{ defeatedCount }} / {{ progressData.Bosses.length }}</strong>
              <progress :value="defeatedCount" :max="progressData.Bosses.length" aria-label="Boss 进度" />
            </div>
          </div>
        </section>
        <div class="detail-cards">
          <div class="stat-card player-card" :class="{ clickable: host.canFeature('base:players') }" @click="openPlayersPage">
            <div class="card-header">
              <h3><NavIcon name="users" />在线玩家</h3>
              <span class="card-badge">{{ onlineCount }}</span>
              <button v-if="host.canFeature('base:players')" type="button" class="icon-button" aria-label="打开玩家管理" @click.stop="openPlayersPage"><NavIcon name="arrow-right" /></button>
            </div>
            <div class="card-body-scroll">
              <div v-if="!activePlayers.length" class="card-empty">{{ onlineCount === '—' ? '暂无在线数据' : '暂无玩家在线' }}</div>
              <div v-else class="online-tags">
                <button v-for="name in activePlayers" :key="name" type="button" class="online-tag" :disabled="!host.canFeature('base:player-detail')" @click.stop="openPlayerDetail(name)" :title="name">
                  <span class="dot"></span><span>{{ name }}</span>
                </button>
              </div>
            </div>
          </div>

          <div v-if="canRanking" class="stat-card ranking-card clickable" @click="openRankModal" @mouseenter="onRankMouseEnter" @mouseleave="onRankMouseLeave">
            <div class="card-header">
              <h3><NavIcon name="trophy" />玩家排行</h3>
              <button class="switch-btn" type="button" @click.stop="toggleRankType" title="切换排行类型" aria-label="切换排行类型">{{ rankLabel }}<NavIcon name="refresh" /></button>
              <button class="icon-button" type="button" @click.stop="openRankModal" title="打开排行榜" aria-label="打开排行榜"><NavIcon name="arrow-right" /></button>
            </div>
            <div class="card-body-scroll">
              <div v-if="rankError" class="card-empty" role="alert">{{ rankError }}</div>
              <div v-else-if="rankData.length === 0" class="card-empty">暂无数据</div>
              <Transition v-else mode="out-in" name="rank-fade">
                <div class="rank-mini-list" :key="rankKey">
                  <button v-for="(item, idx) in rankData" :key="item.name" class="rank-mini-item" type="button" :disabled="!host.canFeature('base:player-detail')" @click.stop="openPlayerDetail(item.name)" :title="item.name">
                    <span class="rank-num" :class="{ 'gold-1': idx === 0, silver: idx === 1, bronze: idx === 2 }">{{ idx + 1 }}</span>
                    <span class="rank-name">{{ item.name }}</span>
                    <span class="rank-val">{{ rankFmt(item.value) }}</span>
                  </button>
                </div>
              </Transition>
            </div>
          </div>
          <div v-else-if="canHourly" class="stat-card ranking-card">
            <div class="card-header"><h3><NavIcon name="trophy" />玩家排行</h3></div>
            <p class="card-empty">在线统计插件未启用或无访问权限</p>
          </div>

          <div :class="['stat-card ban-card', { clickable: !!BanListView }]" @click="openBanModal()">
            <div class="card-header">
              <h3><NavIcon name="shield" />封禁记录</h3>
              <span class="card-badge">{{ banCount }}</span>
              <button v-if="BanListView" type="button" class="icon-button" @click.stop="openBanModal()" aria-label="打开封禁列表"><NavIcon name="arrow-right" /></button>
            </div>
            <div ref="banPreviewViewport" class="card-body-scroll ban-preview-viewport">
              <div v-if="!host.state.serverId" class="card-empty">请选择服务器</div>
              <div v-else-if="banError" class="card-empty" role="alert">{{ banError }}</div>
              <div v-else-if="statsLoading && banCount === '—'" class="card-empty">正在读取封禁记录…</div>
              <div v-else-if="recentBans.length === 0" class="card-empty">暂无封禁记录</div>
              <div v-else class="ban-mini-list">
                <button v-for="ban in visibleBans" :key="ban.ticket" class="ban-mini-item"
                  type="button" :disabled="!BanListView" :aria-label="'查看 ' + ban.target.value + ' 的封禁详情'"
                  @click.stop="openBanModal(ban.ticket)">
                  <span class="ban-type" :class="ban.target.type.toLowerCase()">{{ ban.target.type }}</span>
                  <span class="ban-target" :title="ban.target.value">{{ ban.target.value }}</span>
                  <span v-if="ban.releasedBy" class="ban-date" :title="'解封人 · ' + ban.releasedBy">已解封</span>
                  <span v-else-if="ban.expired" class="ban-date">已过期</span>
                  <span v-else-if="ban.summary" class="ban-date">{{ ban.summary }}</span>
                  <span class="ban-date" :title="banDate(ban.startMs)">{{ ban.startMs == null ? '时间未知' : new Date(ban.startMs).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' }) }}</span>
                </button>
              </div>
            </div>
            <div class="ban-entry-actions">
              <button v-if="host.canFeature('base:bans')" class="ban-list-entry" type="button" @click.stop="router.push({ path: '/s/bans', query: { tab: 'bans' } })">封禁名单<span v-if="recentBans.length"> · {{ banCount }} 条</span></button>
              <button v-if="host.canFeature('base:bans')" class="ban-history-entry" type="button" @click.stop="router.push({ path: '/s/bans', query: { tab: 'entries' } })">封禁后进入记录 <span aria-hidden="true">→</span></button>
            </div>
          </div>
        </div>
        <section class="card terminal-wrapper">
          <component v-if="ConsoleTerminal" :is="ConsoleTerminal" compact />
          <p v-else class="card-empty">玩家聊天暂不可用，请检查基础插件。</p>
        </section>
      </div>
    </div>

    <!-- Tooltip -->
    <Teleport to="#tsweb-overlays">
      <div v-if="hourlyTooltip.show" class="hourly-tooltip" :style="{ left: hourlyTooltip.x + 'px', top: Math.max(112, hourlyTooltip.y) + 'px' }">
        <div class="tooltip-hour">{{ String(hourlyTooltip.hour).padStart(2, '0') }}:00 {{ hoveredPoint?.source }}</div>
        <div class="tooltip-count">{{ !hoveredPoint ? '暂无采样' : hoveredPoint.count + '人在线' }}</div>
        <div v-if="hoveredPoint?.names.length" class="tooltip-ids">{{ hoveredPoint.names.join(', ') }}</div>
      </div>
    </Teleport>

    <!-- 封禁模态框 -->
    <Teleport to="#tsweb-overlays">
      <div v-if="showBanModal" class="modal-overlay" @click.self="closeBanModal">
        <div class="modal-container ban-list-modal" @click.self.stop>
          <div class="modal-header-bar">
            <h2>封禁列表</h2>
            <button class="modal-close-btn" @click="closeBanModal">✕</button>
          </div>
          <div class="modal-body-area"><component v-if="BanListView" :is="BanListView" embedded :initial-ticket="initialBanTicket"
            @close="closeBanModal" @changed="fetchStats" @open-player="openBanAccount" />
          <p v-else class="card-empty">基础插件未启用，封禁列表不可用。</p></div>
        </div>
      </div>
    </Teleport>

    <!-- 排行榜模态框 -->
    <Teleport to="#tsweb-overlays">
      <div v-if="showRankModal" class="modal-overlay" @click.self="closeRankModal">
        <div class="modal-container modal-rank-container" @click.self.stop>
          <div class="modal-header-bar">
            <h2>排行榜 — {{ rankTypes.find(t => t.key === rankModalType)?.label }}</h2>
            <button class="modal-close-btn" @click="closeRankModal">✕</button>
          </div>
          <div class="modal-body-area">
            <div v-if="rankModalError" class="loading" role="alert">{{ rankModalError }}</div>
            <div v-else-if="rankModalData.length === 0" class="loading">暂无数据</div>
            <template v-else>
              <!-- 表头统计信息 -->
              <div class="rank-modal-stats">
                <span class="rms-label">{{ rankTypes.find(t => t.key === rankModalType)?.label }}排行</span>
                <span class="rms-total">共 {{ rankModalTotal }} 人</span>
              </div>
              <div class="rank-modal-table-wrap">
                <table class="rank-modal-table">
                  <thead>
                    <tr><th class="col-r">#</th><th class="col-n">玩家</th><th class="col-v">数值</th></tr>
                  </thead>
                  <tbody>
                    <tr v-for="(item, idx) in rankModalData" :key="item.name"
                      :class="{ 'row-gold': (rankModalPage-1)*rankModalPageSize+idx === 0, 'row-silver': (rankModalPage-1)*rankModalPageSize+idx === 1, 'row-bronze': (rankModalPage-1)*rankModalPageSize+idx === 2 }">
                      <td class="col-r"><span class="rank-num" :class="{ 'gold-1': (rankModalPage-1)*rankModalPageSize+idx === 0, silver: (rankModalPage-1)*rankModalPageSize+idx === 1, bronze: (rankModalPage-1)*rankModalPageSize+idx === 2 }">{{ (rankModalPage-1)*rankModalPageSize + idx + 1 }}</span></td>
                      <td class="col-n clickable-cell" :class="{ 'gold-1': (rankModalPage-1)*rankModalPageSize+idx === 0, silver: (rankModalPage-1)*rankModalPageSize+idx === 1, bronze: (rankModalPage-1)*rankModalPageSize+idx === 2 }" @click.stop="openPlayerDetail(item.name)" title="查看玩家详情">{{ item.name }}</td>
                      <td class="col-v">{{ rankModalFmt(item.value) }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <!-- 分页栏 -->
              <div class="pagination-bar">
                <div class="pagination-info">共 {{ rankModalTotal }} 条，{{ rankModalTotalPages }} 页</div>
                <div class="pagination-controls">
                  <button class="page-btn" :disabled="rankModalPage <= 1" @click="goRankModalPage(1)">«</button>
                  <button class="page-btn" :disabled="rankModalPage <= 1" @click="goRankModalPage(rankModalPage - 1)">‹</button>
                  <span class="page-indicator">{{ rankModalPage }} / {{ rankModalTotalPages }}</span>
                  <button class="page-btn" :disabled="rankModalPage >= rankModalTotalPages" @click="goRankModalPage(rankModalPage + 1)">›</button>
                  <button class="page-btn" :disabled="rankModalPage >= rankModalTotalPages" @click="goRankModalPage(rankModalTotalPages)">»</button>
                </div>
                <div class="pagination-size">
                  <label>每页
                    <UiSelect label="排行榜每页条数" :model-value="rankModalPageSize"
                      :options="[10, 20, 50, 100].map(size => ({ value: size, label: size + ' 条' }))"
                      @update:model-value="setRankModalPageSize" />
                  </label>
                </div>
              </div>
            </template>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.dashboard {
  --space: 16px;
  --pad: 19px;
  --radius: 14px;
  max-width: 1580px;
  margin-inline: auto;
  font-variant-numeric: tabular-nums;
  container: overview / inline-size;
}
.overview-heading, .overview-manage, .card-header, .card-header h3, .dashboard .switch-btn {
  display: flex;
  align-items: center;
  gap: 8px;
}
.overview-heading { gap: 16px; margin-bottom: 20px; }
.overview-heading h1 { flex: none; margin: 0; font-size: 25px; font-weight: 680; letter-spacing: -.03em; }
.overview-world {
  border-left: 1px solid var(--border);
  padding-left: 16px;
  color: var(--muted);
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
}
.overview-manage {
  flex: none;
  margin-left: auto;
  padding: 0 12px;
  min-height: 35px;
  border-radius: 9px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
  font-size: 13px;
  text-decoration: none;
}
.overview-manage:hover { border-color: var(--accent); }
.overview-manage .nav-icon { width: 15px; color: var(--muted); }
.stat-cards, .metrics-row, .bottom-split, .detail-cards { display: grid; min-width: 0; gap: var(--space); }
.stat-cards { grid-template-columns: minmax(0, 1fr); }
.metrics-row { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.bottom-split { grid-template-columns: minmax(0, 2fr) minmax(275px, 1fr); }
.detail-cards { grid-column: 1 / -1; grid-template-columns: repeat(3, minmax(0, 1fr)); }
.detail-cards .stat-card, .bottom-split .card, .metrics-row .metric {
  min-width: 0;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  overflow: hidden;
  transition: border-color var(--motion-control);
}
.detail-cards .stat-card, .bottom-split .card { display: flex; flex-direction: column; }
.dashboard .clickable { cursor: pointer; }
.dashboard .clickable:hover { border-color: color-mix(in srgb, var(--accent) 42%, var(--border)); }
.dashboard button:disabled { cursor: default; opacity: 1; }
.dashboard .metric {
  --tint: #fc526e;
  display: grid;
  align-content: center;
  gap: 6px;
  position: relative;
  padding: 16px var(--pad);
  min-height: 98px;
  text-align: left;
  font-size: 13px;
  color: var(--muted);
  background: radial-gradient(ellipse at 100% 80%, color-mix(in srgb, var(--tint) 10%, transparent), transparent 70%), var(--surface);
}
.metric:nth-child(2) { --tint: #ffb329; }
.metric:nth-child(3) { --tint: #5195ff; }
.metric:nth-child(4) { --tint: #b68aff; }
.metric strong { color: var(--text); font: 650 31px/1.1 "Segoe UI", sans-serif; letter-spacing: -.02em; }
.metric small { font-size: 15px; font-weight: 400; color: var(--subtle); }
.metric .unavailable { font-size: 17px; line-height: 34px; color: var(--muted); }
.metric img {
  position: absolute; right: 9%; top: 50%; transform: translateY(-50%);
  width: 39px; height: 39px; object-fit: contain; image-rendering: pixelated;
  filter: drop-shadow(0 3px 9px color-mix(in srgb, var(--tint) 27%, transparent));
  transition: transform var(--motion-surface) var(--motion-ease);
}
.dashboard .metric:hover:not(:disabled) { border-color: color-mix(in srgb, var(--tint) 55%, var(--border)); background-color: var(--surface); }
.metric:hover:not(:disabled) img { transform: translateY(-56%) rotate(6deg); }
.card-header { padding: 12px var(--pad) 8px; min-height: 55px; flex-shrink: 0; }
.card-header h3 { font-size: 15px; font-weight: 650; line-height: 1.4; margin: 0; }
.card-header h3 .nav-icon { width: 17px; height: 17px; color: var(--accent); }
.card-empty { margin: auto; text-align: center; font-size: 13px; padding: 16px; color: var(--muted); overflow-wrap: anywhere; }
.card-body-scroll { display: flex; flex-direction: column; flex: 1; min-height: 0; overflow: auto; scrollbar-width: thin; }
.card-header .icon-button { margin-left: auto; width: 30px; height: 30px; padding: 6px; background: transparent; }
.card-header .icon-button .nav-icon { width: 16px; height: 16px; }
.card-badge { border-radius: 6px; background: color-mix(in srgb, currentColor 10%, transparent); font-size: 12px; font-weight: 650; padding: 2px 7px; }

/* Keep the base installation compact when online statistics are unavailable. */
.basic .hourly-card { grid-column: 1 / -1; min-height: 0; flex-direction: row; align-items: center; }
.basic .hourly-card .card-header { min-height: 44px; padding-block: 6px; }
.basic .hourly-card .card-body { padding: 0 var(--pad) 0 0; }
.basic .card-empty { padding-block: 8px; }
.basic .detail-cards { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.basic .ban-card { grid-column: auto; }
@container overview (min-width: 840px) {
  .bottom-split.basic { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .basic .detail-cards { display: contents; }
  .basic .hourly-card { order: 1; }
  .basic .terminal-wrapper { order: 2; }
  .basic .progress-boss-image { height: 68px; }
}
@container overview (max-width: 839px) {
  .bottom-split.basic { grid-template-columns: minmax(0,1fr); }
  .basic .hourly-card .card-header { display: none; }
  .basic .hourly-card .card-body { padding: 4px; }
}
@container overview (max-width: 555px) {
  .basic .detail-cards { grid-template-columns: minmax(0,1fr); }
}

/* Hourly activity */
.hourly-card { min-height: 268px; }
.hourly-card .card-body { display: flex; flex: 1; padding: 4px var(--pad) 12px; }
.peak { color: var(--muted); font-size: 12px; margin-left: 5px; }
.peak b { font-size: 14px; color: var(--accent); }
.dashboard .filter-date { margin-left: auto; min-height: 31px; font-size: 12px; padding: 4px 9px; cursor: pointer; }
.trend {
  flex: 1;
  display: grid;
  grid-template-columns: repeat(24, 1fr);
  position: relative;
  margin: 14px 4px 29px 29px;
  font: 12px "Segoe UI", sans-serif;
  color: var(--subtle);
}
.grid-line { position: absolute; width: 100%; border-top: 1px dashed var(--border); }
.grid-line span { position: absolute; right: calc(100% + 10px); transform: translateY(-55%); }
.trend svg { width: 100%; height: 100%; position: absolute; overflow: visible; color: color-mix(in srgb, var(--accent) 60%, var(--primary)); }
.bar-col { position: relative; }
.bar-col span { position: absolute; top: calc(100% + 9px); left: 50%; transform: translateX(-50%); }
.trend .bar-target, .trend .bar-target:hover:not(:disabled) {
  position: absolute; inset: 0; width: 100%; border: 0; border-radius: 0; padding: 0; background: transparent;
}
.bar-target.missing::after { display: none; }
.bar-target::after {
  content: ""; position: absolute; left: 50%; top: var(--point); width: 8px; height: 8px;
  background: var(--accent); border: 2px solid var(--surface); border-radius: 50%;
  transform: translate(-50%, -50%) scale(0); transition: transform var(--motion-control);
}
.bar-target:is(:hover, :focus-visible, .latest)::after { transform: translate(-50%, -50%) scale(1); }
.bar-target:is(:hover, :focus-visible)::before {
  content: ""; position: absolute; inset: 0 50% 0 auto; border-left: 1px dashed var(--accent);
}

/* World progress */
.bottom-split .progress-card {
  position: relative;
  color: #f7f8ff;
  background: linear-gradient(#080e2866, #0c12311a 35%, #0b1029e8 95%), url('../assets/overview-dusk.webp') center / cover #141e3a;
}
.progress-card .card-header h3 .nav-icon { color: #ffda88; }
.progress-link {
  position: absolute; inset: 0; z-index: 1; color: inherit; border-radius: inherit;
  display: flex; align-items: flex-start; justify-content: flex-end; padding: 21px var(--pad);
}
.progress-link .nav-icon { width: 16px; height: 16px; }
.progress-link:hover { background: #ffffff0d; }
.progress-link:focus-visible { outline: 2px solid white; outline-offset: -4px; }
.progress-card .card-empty { color: #f2f3ff; }
.progress-body {
  display: flex; flex: 1; flex-direction: column; align-items: center; justify-content: center;
  gap: 5px; text-align: center; padding: 0 var(--pad) 18px; text-shadow: 0 1px 5px #03071f;
}
.progress-boss-image { width: 92px; height: 84px; object-fit: contain; image-rendering: pixelated; filter: drop-shadow(0 5px 8px #07092799); }
.progress-name { font-size: 19px; overflow-wrap: anywhere; }
.progress-status { color: #98ffcf; font-size: 12px; }
.progress-summary { display: grid; grid-template-columns: 1fr auto; width: 100%; gap: 7px; margin-top: 10px; text-align: left; font-size: 13px; }
.progress-summary progress { grid-column: 1 / -1; width: 100%; height: 6px; appearance: none; border: 0; border-radius: 6px; background: #ffffff30; overflow: hidden; }
.progress-summary progress::-webkit-progress-bar { background: transparent; }
.progress-summary progress::-webkit-progress-value { background: linear-gradient(90deg, #9884ff, #b5d3ff); border-radius: 6px; }
.progress-summary progress::-moz-progress-bar { background: #afa3ff; }

/* Player lists */
.detail-cards .stat-card { height: 250px; padding: 0 var(--pad) 14px; }
.detail-cards .card-header { padding-inline: 0; }
.player-card .card-badge, .player-card h3 .nav-icon { color: var(--ok); }
.online-tags { display: flex; flex-wrap: wrap; gap: 8px; padding: 5px 0; }
.online-tags .online-tag {
  display: flex; align-items: center; gap: 7px; padding: 6px 10px; font-size: 13px; line-height: 18px;
  border: 1px solid var(--border-light); background: var(--surface-raised);
}
.online-tag span:last-child, .rank-name, .ban-target { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.dot { width: 6px; height: 6px; border-radius: 50%; background: var(--ok); flex: none; }
.ranking-card h3 .nav-icon { color: var(--warn); }
.dashboard .switch-btn { margin-left: auto; font-size: 12px; padding: 4px 8px; gap: 6px; color: var(--muted); background: transparent; }
.switch-btn .nav-icon { width: 13px; height: 13px; }
.switch-btn + .icon-button { margin-left: 0; }
.rank-mini-list .rank-mini-item {
  display: flex; align-items: center; width: 100%; gap: 12px; padding: 0 4px; height: 35px;
  border: 0; border-radius: 6px; background: transparent; text-align: left; font-size: 13px;
}
.rank-mini-item:focus-visible, .online-tag:focus-visible { outline-offset: -2px; }
.rank-num { display: inline-block; width: 22px; line-height: 21px; text-align: center; font-size: 12px; font-weight: 700; color: var(--subtle); border-radius: 6px; }
.gold-1 { color: var(--warn); }
.silver { color: var(--muted); }
.bronze { color: light-dark(#a4501c, #ec9865); }
.rank-num:is(.gold-1, .silver, .bronze) { background: color-mix(in srgb, currentColor 13%, transparent); }
.rank-name { flex: 1; }
.rank-val { color: var(--muted); font-size: 13px; }
.rank-fade-enter-active, .rank-fade-leave-active { transition: opacity .16s ease; }
.rank-fade-enter-from, .rank-fade-leave-to { opacity: 0; }

/* Recent bans */
.ban-card .card-badge, .ban-card h3 .nav-icon { color: var(--danger); }
.ban-preview-viewport { position: relative; overflow: hidden; }
.ban-mini-list { position: absolute; inset: 0; display: flex; flex-direction: column; gap: 5px; overflow: hidden; }
.ban-mini-list .ban-mini-item { display: flex; align-items: center; flex: none; gap: 10px; height: 30px;
  width: 100%; font-size: 13px; padding: 0; color: var(--text); background: transparent; border: 0; }
.ban-mini-list .ban-mini-item:hover { background: color-mix(in srgb, var(--accent) 8%, transparent); }
.ban-type { padding: 2px 5px; border-radius: 5px; font-size: 11px; font-weight: 600; flex: none; background: color-mix(in srgb, currentColor 10%, transparent); }
.ban-type.ip { color: var(--danger); }
.ban-type.uuid { color: var(--accent); }
.ban-type.账户 { color: var(--ok); }
.ban-target { flex: 1; text-align: left; }
.ban-date { color: var(--subtle); font-size: 12px; white-space: nowrap; }
.ban-entry-actions { display: flex; flex-wrap: wrap; justify-content: space-between; border-top: 1px solid var(--border-light); padding-top: 9px; gap: 2px 6px; }
.ban-entry-actions button { border: 0; background: transparent; padding: 3px 0; font-size: 12px; color: var(--muted); }
.ban-entry-actions .ban-history-entry { color: var(--accent); }
.terminal-wrapper { grid-column: 1 / -1; }
.terminal-wrapper :deep(.terminal-card) { border: 0; border-radius: 0; }

@container overview (max-width: 920px) {
  .stat-cards { --pad: 14px; --space: 12px; }
  .metric img { width: 30px; height: 30px; }
  .metric strong { font-size: 26px; }
  .detail-cards { grid-template-columns: repeat(2, minmax(0,1fr)); }
  .ban-card { grid-column: 1 / -1; }
  .bottom-split { grid-template-columns: minmax(0, 1.8fr) minmax(210px, 1fr); }
}
@container overview (max-width: 705px) {
  .metrics-row { grid-template-columns: repeat(2, minmax(0,1fr)); }
  .dashboard .metric { min-height: 80px; padding-block: 10px; }
  .bottom-split { grid-template-columns: minmax(0, 1fr); }
  .hourly-card { min-height: 216px; }
  .progress-card { min-height: 228px; }
  .progress-boss-image { height: 64px; }
  .overview-world { display: none; }
  .overview-heading { margin-bottom: 14px; gap: 6px; }
  .overview-heading h1 { font-size: 21px; }
  .overview-manage { font-size: 12px; min-height: 32px; padding: 0 8px; }
}
@container overview (max-width: 555px) {
  .detail-cards { grid-template-columns: minmax(0, 1fr); }
  .detail-cards .player-card { height: auto; min-height: 130px; max-height: 244px; }
  .stat-cards { --space: 10px; --radius: 12px; }
  .card-header { flex-wrap: wrap; }
  .metric strong { overflow-wrap: anywhere; padding-right: 22px; }
}
@container overview (max-width: 370px) {
  .hourly-card .card-header { gap: 6px; }
  .hourly-card .card-header h3 .nav-icon { display: none; }
  .peak { margin-left: 0; white-space: nowrap; }
  .dashboard .filter-date { padding-inline: 4px; }
  .metric img { width: 24px; height: 24px; right: 10px; }
  .metric small { font-size: 12px; }
  .metric strong { font-size: 21px; }
  .overview-manage .nav-icon:first-child { display: none; }
}
@media (prefers-reduced-motion: reduce) {
  .dashboard *, .dashboard *::after { transition: none !important; }
}

/* ── 模态框 ── */
.modal-overlay { position: fixed; inset: 0; background: rgba(0, 0, 0, 0.5); display: flex; align-items: center; justify-content: center; z-index: 10000; animation: fadeIn 0.2s ease; }
@keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }
.modal-container { background: var(--bg-primary); border-radius: 16px; width: 90vw; height: 85vh; display: flex; flex-direction: column; overflow: hidden; box-shadow: 0 20px 60px rgba(0, 0, 0, 0.3); animation: scaleIn 0.25s cubic-bezier(0.34, 1.56, 0.64, 1); }
.modal-rank-container { width: 70vw; height: 80vh; }
@keyframes scaleIn { from { transform: scale(0.85); opacity: 0; } to { transform: scale(1); opacity: 1; } }
.modal-header-bar { display: flex; align-items: center; justify-content: space-between; padding: 18px 22px; border-bottom: 1px solid var(--border-light); flex-shrink: 0; }
.modal-header-bar h2 { margin: 0; font-size: 1.2rem; color: var(--text-primary); }
.modal-close-btn { width: 34px; height: 34px; border-radius: 10px; border: 1px solid var(--border-light); background: var(--bg-tertiary); color: var(--text-secondary); font-size: 1rem; cursor: pointer; display: flex; align-items: center; justify-content: center; transition: all 0.2s; }
.modal-close-btn:hover { background: rgba(239, 68, 68, 0.1); border-color: #ef4444; color: #ef4444; }
.modal-body-area { flex: 1; overflow-y: auto; padding: 0; display: flex; flex-direction: column; }
.ban-list-modal:has(.has-detail) { width: min(500px, 94vw); height: auto; max-height: 90dvh; background: var(--surface-solid); }
.ban-list-modal:has(.has-detail) .modal-header-bar { display: none; }
.ban-list-modal:has(.has-detail) .modal-body-area { flex: 0 1 auto; }

/* ── 模态框表头统计 ── */
.rank-modal-stats {
  display: flex; align-items: center; gap: 12px;
  padding: 12px 20px;
  border-bottom: 1px solid var(--border-light);
  flex-shrink: 0;
}
.rms-label { font-weight: 700; font-size: 0.9rem; color: var(--text-primary); }
.rms-total { font-size: 0.78rem; color: var(--text-secondary); background: var(--bg-tertiary); padding: 2px 10px; border-radius: 10px; }

/* ── 排行榜模态表格 ── */
.rank-modal-table-wrap { flex: 1; overflow-y: auto; }
.rank-modal-table { width: 100%; border-collapse: collapse; }
.rank-modal-table thead { position: sticky; top: 0; z-index: 1; }
.rank-modal-table thead tr { background: var(--bg-secondary); }
.rank-modal-table th {
  text-align: left; padding: 10px 16px;
  font-size: 0.75rem; font-weight: 700; color: var(--text-muted);
  text-transform: uppercase; letter-spacing: 0.5px;
  border-bottom: 2px solid var(--border-light);
}
.rank-modal-table td { padding: 9px 16px; font-size: 0.88rem; border-bottom: 1px solid var(--border-light); color: var(--text-primary); }
.rank-modal-table tbody tr:nth-child(even) { background: var(--bg-tertiary); }
.rank-modal-table tbody tr:hover td { background-color: var(--bg-hover); }
.rank-modal-table tbody tr.row-gold { background: rgba(245, 158, 11, 0.06); }
.rank-modal-table tbody tr.row-silver { background: rgba(156, 163, 175, 0.06); }
.rank-modal-table tbody tr.row-bronze { background: rgba(205, 127, 50, 0.06); }
.col-r { width: 48px; text-align: center; }
.col-n { font-weight: 500; }
.clickable-cell { cursor: pointer; transition: box-shadow 0.15s; border-radius: 4px; }
.clickable-cell:hover { box-shadow: inset 0 0 0 200px rgba(99, 102, 241, 0.08); }
.col-v {
  width: 90px; text-align: right;
  font-variant-numeric: tabular-nums;
  font-weight: 600; color: var(--text-secondary);
}

/* ── Tooltip ── */
.hourly-tooltip { position: fixed; z-index: 9999; max-width: 220px; max-height: 100px; overflow: hidden; transform: translateY(-100%); background: var(--bg-card); border: 1px solid var(--border); border-radius: 8px; padding: 10px 14px; box-shadow: var(--shadow-md); pointer-events: none; font-size: 0.8rem; color: var(--text-primary); }
.tooltip-hour { font-weight: 600; margin-bottom: 2px; }
.tooltip-count { color: var(--accent-primary); }
.tooltip-ids { margin-top: 4px; color: var(--text-secondary); font-size: 0.7rem; max-width: 200px; word-break: break-all; }

.loading { text-align: center; padding: 20px 0; color: var(--text-secondary); font-size: 0.85rem; }

/* ── 分页栏 ── */
.pagination-bar {
  display: flex; align-items: center; justify-content: space-between;
  flex-wrap: wrap; gap: 10px;
  padding: 14px 12px 6px; border-top: 1px solid var(--border-light);
  font-size: 0.82rem; color: var(--text-secondary);
}
.pagination-info { white-space: nowrap; }
.pagination-controls { display: flex; align-items: center; gap: 4px; }
.page-btn {
  width: 30px; height: 30px; border-radius: 6px;
  border: 1px solid var(--border-light); background: var(--bg-tertiary);
  color: var(--text-primary); font-size: 0.85rem; cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  transition: all 0.15s;
}
.page-btn:hover:not(:disabled) { background: var(--accent-primary); color: #fff; border-color: var(--accent-primary); }
.page-btn:disabled { opacity: 0.3; cursor: default; }
.page-indicator { min-width: 60px; text-align: center; font-weight: 600; color: var(--text-primary); }
.pagination-size {
  display: flex; align-items: center; gap: 6px;
}
.pagination-size label { display: flex; align-items: center; margin: 0; gap: 6px; }
.pagination-size :deep(.ui-select) { min-height: 32px; padding: 4px 8px; }

@media (max-width: 1130px) { .modal-rank-container { width: 92vw; } }
</style>
