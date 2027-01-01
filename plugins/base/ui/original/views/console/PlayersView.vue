<script setup>
import { useHost } from '@tsweb/client'
const host = useHost()
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import { usePlayerApi } from '../../utils/api.js'
import PlayerList from '../../components/PlayerList.vue'
import UnverifiedSessionDialog from '../../components/UnverifiedSessionDialog.vue'
import IngressBans from '../../components/IngressBans.vue'

const router = useRouter()
const { get } = usePlayerApi()
const requestError = ref('')
const qqWarning = ref('')

// 鉴权失败（401）由 utils/api.js 统一清登录态并跳转登录页。
// 这里按 error.status 判断（而不是匹配 message 文本），避免文案一改判断就静默失效。
const isAuthError = (error) => !!error && error.status === 401

// ═══ 玩家列表数据源（单一列表 + 服务端分页）═══
// 不再分「在线 / 所有玩家」两个 Tab：统一走分页接口，在线玩家由插件端排序置顶
// （PlayerList.Query：按在线账号 ID 优先 + ID 升序），每页最多 100 条。
// onlineOnly 作为「仅在线」筛选参数保留，等价于原「在线」Tab 的能力。
const currentPage = ref(1)
const pageSize = 100
const keyword = ref('')
const hasCharacter = ref(false)
const onlineOnly = ref(false)
const qqOnly = ref(false)
let usersGeneration = 0
let unverifiedGeneration = 0
let usersInFlight = false
let unverifiedInFlight = false

const management = ref(null)
const users = ref([])               // 当前页数据
const total = ref(0)                // 过滤后的总数
const onlineCount = ref(0)          // 当前在线账号数（与筛选无关）
const usersLoading = ref(false)
const unverifiedPlayers = ref([])
const unverifiedLoading = ref(false)
const unverifiedError = ref('')
const unverifiedWarning = ref('')
const ingressBans = ref([])
const selectedSession = ref(null)
const selectedPlayer = computed(() => unverifiedPlayers.value.find(player =>
  selectedSession.value?.sessionId ? player.sessionId === selectedSession.value.sessionId && player.source === selectedSession.value.source :
  player.index === selectedSession.value?.index && player.uuid === selectedSession.value?.uuid && player.nickname === selectedSession.value?.nickname))

// 统一的列表请求（翻页 / 搜索 / 筛选 / 轮询都走这里）
const fetchUsers = async (isSilent = false) => {
  if (isSilent && usersInFlight) return
  const generation = ++usersGeneration
  usersInFlight = true
  if (!isSilent) usersLoading.value = true
  requestError.value = ''
  try {
    const params = new URLSearchParams({
      page: String(currentPage.value),
      pageSize: String(pageSize)
    })
    if (keyword.value.trim()) params.set('keyword', keyword.value.trim())
    if (hasCharacter.value) params.set('hasCharacter', 'true')
    if (onlineOnly.value) params.set('onlineOnly', 'true')
    if (qqOnly.value) params.set('qqOnly', 'true')

    const res = await get(`/api/tshock/users?${params.toString()}`)
    const result = await res.json()
    if (generation !== usersGeneration) return
    management.value = result.management || null
    qqWarning.value = result.warning || ''

    const newTotal = result.total || 0

    // 静默轮询期间在线状态变化可能使总页数减少：当前页越界时不写入本页数据，
    // 直接回到第 1 页（currentPage 的 watch 会立刻重新请求），避免闪现空列表。
    if (currentPage.value > 1 && (currentPage.value - 1) * pageSize >= newTotal) {
      currentPage.value = 1
      return
    }

    users.value = result.users || []
    total.value = newTotal
    if (typeof result.onlineCount === 'number') onlineCount.value = result.onlineCount
  } catch (error) {
    if (generation !== usersGeneration) return
    if (!isAuthError(error)) {
      requestError.value = error.message
      console.error('Failed to fetch users:', error)
      if (!isSilent) {
        users.value = []
        total.value = 0
      }
    }
  } finally {
    if (generation === usersGeneration) {
      usersLoading.value = false
      usersInFlight = false
    }
  }
}

const fetchUnverified = async (isSilent = false) => {
  if (isSilent && unverifiedInFlight) return
  const generation = ++unverifiedGeneration
  unverifiedInFlight = true
  if (!isSilent) unverifiedLoading.value = true
  try {
    const res = await get('/api/unverified/list')
    const result = await res.json()
    if (generation !== unverifiedGeneration) return
    unverifiedPlayers.value = result.players || []
    unverifiedWarning.value = result.warning || ''
    ingressBans.value = result.ingressBans || []
    unverifiedError.value = ''
  } catch (error) {
    if (generation !== unverifiedGeneration) return
    if (!isAuthError(error)) {
      unverifiedError.value = `未登录玩家加载失败：${error.message}`
      console.error('Failed to fetch unverified players:', error)
      if (!isSilent) unverifiedPlayers.value = []
    }
  } finally {
    if (generation === unverifiedGeneration) {
      unverifiedLoading.value = false
      unverifiedInFlight = false
    }
  }
}

const refresh = () => {
  fetchUsers()
  fetchUnverified()
}

const handlePageChange = (page) => {
  currentPage.value = page
}

let searchTimer = null
const handleSearchChange = (query) => {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    keyword.value = query
  }, 300)
}

const handleCharFilterChange = (checked) => {
  hasCharacter.value = checked
}

const handleOnlineFilterChange = (checked) => {
  onlineOnly.value = checked
}
const handleQqFilterChange = (checked) => { qqOnly.value = checked }

const handleGoToUserDetail = (username) => {
  if (host.canFeature('base:player-detail')) router.push(`/s/players/${encodeURIComponent(username)}`)
}

const handleGoToUnverified = (player) => {
  selectedSession.value = { ...player }
}

// 搜索/筛选变化 → 回到第 1 页并重新请求
// （页码确实变化时由 currentPage 的 watch 发起请求，避免同一次筛选改动发两次请求）
watch([keyword, hasCharacter, onlineOnly, qqOnly], () => {
  if (currentPage.value !== 1) currentPage.value = 1
  else fetchUsers()
})

// 翻页 → 重新请求
watch(currentPage, () => {
  fetchUsers()
})

watch(() => host.state.serverId, () => {
  management.value = null
  usersGeneration++
  unverifiedGeneration++
  users.value = []
  total.value = 0
  onlineCount.value = 0
  unverifiedPlayers.value = []
  unverifiedError.value = ''
  unverifiedWarning.value = ''
  ingressBans.value = []
  unverifiedInFlight = false
  selectedSession.value = null
  if (currentPage.value !== 1) currentPage.value = 1
  else fetchUsers()
  fetchUnverified()
})

let pollTimer = null
onMounted(() => {
  fetchUsers()
  fetchUnverified()
  // 每 10 秒静默刷新当前页，保持在线状态与在线数实时
  pollTimer = setInterval(() => { fetchUsers(true); fetchUnverified(true) }, 10000)
})

// 清理必须与 onMounted 同级注册在 setup 作用域内（不嵌套在 onMounted 回调里）
onUnmounted(() => {
  management.value = null
  usersGeneration++
  unverifiedGeneration++
  clearInterval(pollTimer)
  clearTimeout(searchTimer)
})
</script>

<template>
  <div class="players-page">
  <p v-if="requestError" class="error" role="alert">{{ requestError }}</p>
  <p v-if="qqWarning" class="notice" role="status">{{ qqWarning }}</p>
  <p v-if="unverifiedWarning" class="notice" role="status">{{ unverifiedWarning }}</p>
  <IngressBans :bans="ingressBans" @changed="fetchUnverified()" />
  <PlayerList
    :management="management"
    :users="users"
    :total="total"
    :online-count="onlineCount"
    :current-page="currentPage"
    :page-size="pageSize"
    :loading="usersLoading"
    :unverified-players="unverifiedPlayers"
    :unverified-loading="unverifiedLoading"
    :unverified-error="unverifiedError"
    @refresh="refresh"
    @page-change="handlePageChange"
    @search-change="handleSearchChange"
    @char-filter-change="handleCharFilterChange"
    @online-filter-change="handleOnlineFilterChange"
    @qq-filter-change="handleQqFilterChange"
    @go-to-user-detail="handleGoToUserDetail"
    @go-to-unverified="handleGoToUnverified"
  />
  <UnverifiedSessionDialog
    :show="!!selectedSession"
    :player="selectedPlayer"
    :error="unverifiedError"
    @close="selectedSession = null"
    @refresh="fetchUnverified()"
    @changed="refresh()"
    @account="name => { selectedSession = null; handleGoToUserDetail(name) }"
  />
  </div>
</template>

<style scoped>
.players-page { display: flex; flex-direction: column; flex: 1; min-height: 0; min-width: 0; }
</style>
