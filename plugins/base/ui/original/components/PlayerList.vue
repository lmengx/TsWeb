<script setup>
import UiSelect from "../../../../../client/ui/UiSelect.vue";
import { useHost } from '@tsweb/client'
const host = useHost()
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import { usePlayerApi } from '../utils/api.js'
import Loading from './Loading.vue'
const { get, post } = usePlayerApi()

const props = defineProps({
  management: Object,
  users: {
    type: Array,
    default: () => []
  },
  total: {
    type: Number,
    default: 0
  },
  onlineCount: {
    type: Number,
    default: 0
  },
  currentPage: {
    type: Number,
    default: 1
  },
  pageSize: {
    type: Number,
    default: 100
  },
  unverifiedPlayers: {
    type: Array,
    default: () => []
  },
  unverifiedLoading: {
    type: Boolean,
    default: false
  },
  unverifiedError: { type: String, default: '' },
  loading: {
    type: Boolean,
    default: false
  }
})

const emit = defineEmits(['refresh', 'pageChange', 'searchChange', 'charFilterChange', 'onlineFilterChange', 'qqFilterChange', 'goToUserDetail', 'goToUnverified'])

const searchQuery = ref('')
const showWithCharacter = ref(false)
const showOnlyOnline = ref(false)
const showOnlyQq = ref(false)
const filterDetails = ref(null)
const positionFilters = () => {
  const details = filterDetails.value
  if (!details?.open) return
  const panel = details.querySelector('.filter-options')
  if (!panel) return
  const anchor = details.getBoundingClientRect()
  const width = panel.getBoundingClientRect().width
  const left = Math.max(16, Math.min(anchor.left, window.innerWidth - width - 16))
  panel.style.left = `${left - anchor.left}px`
}
const closeFiltersOutside = event => {
  if (filterDetails.value && !filterDetails.value.contains(event.target)) filterDetails.value.open = false
}
onMounted(() => {
  document.addEventListener('pointerdown', closeFiltersOutside)
  window.addEventListener('resize', positionFilters)
})
onUnmounted(() => {
  document.removeEventListener('pointerdown', closeFiltersOutside)
  window.removeEventListener('resize', positionFilters)
})
const canFilterQq = computed(() => host.canAction('qq-bind.post.qq.bind.lookup'))
const activeFilters = computed(() => [
  showWithCharacter.value && '有角色数据',
  showOnlyOnline.value && '在线玩家',
  showOnlyQq.value && '已绑定 QQ',
].filter(Boolean))
// 条件计数出现后按钮可能换行；等待 DOM 更新再按新锚点定位。
watch(activeFilters, positionFilters, { flush: 'post' })
const clearFilters = () => {
  showWithCharacter.value = false
  showOnlyOnline.value = false
  showOnlyQq.value = false
}

const totalPages = computed(() =>
  Math.max(1, Math.ceil(props.total / props.pageSize))
)

// 空列表提示：按当前搜索/筛选条件给出最贴近的原因
const emptyHint = computed(() => {
  if (activeFilters.value.length > 1) return '没有同时符合这些筛选条件的玩家，可展开筛选调整条件'
  if (searchQuery.value) return showOnlyOnline.value ? '未找到匹配的在线用户' : '未找到匹配的用户'
  if (showOnlyQq.value) return '没有已绑定 QQ 的玩家'
  if (showOnlyOnline.value) return '当前没有在线玩家'
  if (showWithCharacter.value) return '没有有角色数据的玩家'
  return '暂无用户'
})

const changePage = (page) => {
  if (page < 1 || page > totalPages.value) return
  emit('pageChange', page)
}

// 搜索/筛选变化 → 上报父级（父级重置到第 1 页并重新请求）
watch(searchQuery, (val) => {
  emit('searchChange', val)
})

watch(showWithCharacter, (val) => {
  emit('charFilterChange', val)
})

watch(showOnlyOnline, (val) => {
  emit('onlineFilterChange', val)
})
watch(showOnlyQq, val => emit('qqFilterChange', val))
watch(canFilterQq, allowed => { if (!allowed) showOnlyQq.value = false })

// 创建用户模态框
const showCreateModal = ref(false)
const newUsername = ref('')
const newPassword = ref('')
const newGroup = ref('')
const groups = ref([])
const createLoading = ref(false)
const createError = ref('')
const createSuccess = ref('')
const groupOptions = computed(() => groups.value.map(({ name }) => ({ value: name, label: name })))
const createGroupOptions = computed(() => [{ value: '', label: '默认权限组' }, ...groupOptions.value])

const fetchGroups = async () => {
  try {
    const response = await get('/api/tshock/groups')
    const result = await response.json()
    if (result.groups) {
      groups.value = result.groups.map(g => ({ name: g.GroupName }))
    }
  } catch (err) {
    console.error('Failed to fetch groups:', err)
  }
}

const openCreateModal = () => {
  newUsername.value = ''
  newPassword.value = ''
  newGroup.value = ''
  createError.value = ''
  createSuccess.value = ''
  showCreateModal.value = true
  fetchGroups()
}

const closeCreateModal = () => {
  showCreateModal.value = false
  newUsername.value = ''
  newPassword.value = ''
  newGroup.value = ''
  createError.value = ''
  createSuccess.value = ''
}

// ═══════════ 批量操作（多选 + 批量执行）═══════════

// 选中集合（用户名 → user），跨 Tab 保留
const selectedUsers = ref(new Map())
const batchSelection = ref(false)
const showBatchModal = ref(false)
const batchAction = ref('')
const batchGroupOptions = computed(() => [
  { value: '', label: '请选择用户组' },
  ...groupOptions.value,
])
const batchDurations = [
  { value: '600', label: '10 分钟' },
  { value: '3600', label: '1 小时' },
  { value: '86400', label: '1 天' },
  { value: '604800', label: '7 天' },
  { value: '2592000', label: '30 天' },
  { value: 'permanent', label: '永久' },
]
const batchGroup = ref('')
const batchBanDuration = ref('3600')
const upgrade = computed(() => props.management?.version !== 1)
const accountLocked = computed(() => upgrade.value || props.management?.managed)
const characterLocked = computed(() => upgrade.value || props.management?.shared)
const batchPassword = ref('')
const batchMessage = ref('')
const batchLoading = ref(false)
const batchError = ref('')
const batchResult = ref(null)
const showBatchFailed = ref(false)

const BATCH_TITLES = {
  group: '批量改组',
  ban: '批量封禁',
  password: '批量重置密码',
  kick: '批量踢出',
  message: '群发消息',
  unbind: '批量解绑 QQ'
}

const batchActionTitle = computed(() => BATCH_TITLES[batchAction.value] || '批量操作')
const batchActionLabel = computed(() => BATCH_TITLES[batchAction.value] || '操作')

const isSelected = (user) => selectedUsers.value.has(String(user.name))
const isAllSelected = computed(() =>
  props.users.length > 0 && props.users.every(u => isSelected(u))
)
const isSomeSelected = computed(() => props.users.some(isSelected) && !isAllSelected.value)

const toggleSelect = (user) => {
  const key = String(user.name)
  if (selectedUsers.value.has(key)) selectedUsers.value.delete(key)
  else selectedUsers.value.set(key, user)
  // 新 Map 触发响应式
  selectedUsers.value = new Map(selectedUsers.value)
}

const toggleSelectAll = () => {
  if (isAllSelected.value) {
    for (const u of props.users) selectedUsers.value.delete(String(u.name))
  } else {
    for (const u of props.users) selectedUsers.value.set(String(u.name), u)
  }
  selectedUsers.value = new Map(selectedUsers.value)
}

const clearSelection = () => {
  selectedUsers.value = new Map()
  batchResult.value = null
}
const toggleBatchSelection = () => {
  batchSelection.value = !batchSelection.value
  if (!batchSelection.value) clearSelection()
}
watch(() => host.state.serverId, () => {
  clearSelection()
  closeCreateModal()
  closeClearAllDataModal()
  batchSelection.value = false
  showBatchModal.value = false
  batchError.value = ''
})

const openBatch = (action) => {
  if (selectedUsers.value.size === 0) return
  batchAction.value = action
  batchBanDuration.value = '3600'
  batchGroup.value = ''
  batchPassword.value = ''
  batchMessage.value = ''
  batchError.value = ''
  batchResult.value = null
  showBatchFailed.value = false
  showBatchModal.value = true
  if (action === 'group') fetchGroups()
}

const openBatchGroup = () => openBatch('group')
const openBatchBan = () => openBatch('ban')
const openBatchPassword = () => openBatch('password')
const openBatchKick = () => openBatch('kick')
const openBatchMessage = () => openBatch('message')
const openBatchUnbind = () => openBatch('unbind')

const closeBatchModal = () => {
  if (batchLoading.value) return
  showBatchModal.value = false
}

const executeBatchAction = async () => {
  const serverId = host.state.serverId
  const users = [...selectedUsers.value.keys()]
  if (users.length === 0) return

  // 参数校验
  if (batchAction.value === 'group' && !batchGroup.value) {
    batchError.value = '请选择目标用户组'
    return
  }
  if (batchAction.value === 'password' && !batchPassword.value.trim()) {
    batchError.value = '请输入新密码'
    return
  }
  if (batchAction.value === 'message' && !batchMessage.value.trim()) {
    batchError.value = '请输入消息内容'
    return
  }

  batchLoading.value = true
  batchError.value = ''

  try {
    const params = {}
    if (batchAction.value === 'ban') {
      if (batchBanDuration.value === 'permanent') params.permanent = true
      else params.durationSeconds = Number(batchBanDuration.value)
    }
    if (batchAction.value === 'group') params.group = batchGroup.value
    if (batchAction.value === 'password') params.password = batchPassword.value.trim()
    if (batchAction.value === 'message') params.message = batchMessage.value.trim()

    const response = await post('/api/useradmin/batch', {
      action: batchAction.value,
      users,
      params
    })
    const result = await response.json()
    if (host.state.serverId !== serverId) { batchLoading.value = false; return }

    if (result.error) {
      batchError.value = result.error
    } else {
      batchResult.value = result
      showBatchModal.value = false
      selectedUsers.value = new Map()
      emit('refresh')
    }
  } catch (err) {
    batchError.value = err.message || '批量操作失败'
  }

  batchLoading.value = false
}

const executeCreateUser = async () => {
  if (createLoading.value || accountLocked.value) return
  if (!newUsername.value.trim() || !newPassword.value.trim()) {
    createError.value = '用户名和密码不能为空'
    return
  }

  createLoading.value = true
  createError.value = ''
  createSuccess.value = ''

  try {
    const response = await post('/api/tshock/user/create', {
      username: newUsername.value.trim(),
      password: newPassword.value,
      group: newGroup.value
    })
    const result = await response.json()

    if (result.error) {
      createError.value = result.error
    } else {
      createSuccess.value = result.response || '创建成功'
      emit('refresh')
      setTimeout(() => closeCreateModal(), 1500)
    }
  } catch (err) {
    createError.value = err.message || '创建失败'
  }

  createLoading.value = false
}

// 清空全部角色
const showClearAllDataModal = ref(false)
const clearAllDataUsername = ref('')
const clearAllDataPassword = ref('')
const clearAllDataLoading = ref(false)
const clearAllDataError = ref('')
const clearAllDataSuccess = ref('')

const clearPreview = ref(null)
const openClearAllDataModal = async () => {
  const serverId = host.state.serverId
  clearPreview.value = null
  clearAllDataUsername.value = ''
  clearAllDataPassword.value = ''
  clearAllDataError.value = ''
  clearAllDataSuccess.value = ''
  showClearAllDataModal.value = true
  try {
    const result = await (await post('/api/tshock/clear-preview', {})).json()
    if (host.state.serverId !== serverId || !showClearAllDataModal.value) return
    if (result.online !== 0) throw new Error('仍有玩家在线，请全部退出后重新预览')
    if (!result.count) throw new Error('没有可清空的角色')
    clearPreview.value = { serverId, count: result.count }
  } catch (error) { clearAllDataError.value = error.message }
}

const closeClearAllDataModal = () => {
  showClearAllDataModal.value = false
  clearAllDataUsername.value = ''
  clearAllDataPassword.value = ''
}

const executeClearAllData = async () => {
  const preview = clearPreview.value
  if (clearAllDataLoading.value || !preview || preview.serverId !== host.state.serverId) return
  if (!clearAllDataUsername.value.trim() || !clearAllDataPassword.value.trim()) {
    clearAllDataError.value = '用户名和密码不能为空'
    return
  }

  if (!confirm(`确认归档并清空 ${preview.serverId} 的 ${preview.count} 条角色存档？`)) return
  clearAllDataLoading.value = true
  clearAllDataError.value = ''
  clearAllDataSuccess.value = ''

  try {
    const response = await post('/api/tshock/clearallcharacter', {
      username: clearAllDataUsername.value.trim(),
      expected: preview.count, confirmed: true,
      password: clearAllDataPassword.value
    })
    const result = await response.json()

    if (result.error) {
      clearAllDataError.value = result.error
    } else {
      clearPreview.value = null
      clearAllDataSuccess.value = `已清空 ${result.rowsAffected} 条，数据库归档表 ${result.archive}`
      emit('refresh')
      clearSelection()
    }
  } catch (err) {
    clearAllDataError.value = err.message || '清空失败'
  }

  clearAllDataPassword.value = ''
  clearAllDataLoading.value = false
}

// 在线状态和置顶均由游戏端按登录账号 ID 判定。
const isUserOnline = (user) => {
  return !!(user && user.isOnline)
}

const handleRowClick = (user) => {
  emit('goToUserDetail', user.name)
}

// ═══ 批量导出 PLR（自动筛选有角色数据的玩家，导出到服务端 PlayerExports/<世界名>/）═══
const batchExportLoading = ref(false)
const batchExportResult = ref(null)
const showBatchExportModal = ref(false)

const executeBatchExport = async () => {
  if (!confirm('将导出所有有角色数据的玩家的 .plr 存档到服务端 PlayerExports 目录，是否继续？')) return
  batchExportLoading.value = true
  batchExportResult.value = null
  try {
    const response = await get('/api/players/export-all')
    const result = await response.json()
    if (result.error) {
      alert('批量导出失败: ' + result.error)
      return
    }
    batchExportResult.value = result
    showBatchExportModal.value = true
  } catch (err) {
    alert('批量导出失败: ' + (err.message || '网络错误'))
  } finally {
    batchExportLoading.value = false
  }
}

const closeBatchExportModal = () => {
  showBatchExportModal.value = false
  batchExportResult.value = null
}
</script>

<template>
  <div class="player-list-root">
    <div class="players-content">
    <div class="section-header">
      <div class="header-title">
        <h2>玩家列表</h2>
        <span class="online-count-badge" :class="{ 'has-online': onlineCount > 0 }">
          ● {{ onlineCount }} 人在线
        </span>
        <span class="players-result-count">{{ total }} 个{{ activeFilters.length || searchQuery ? '匹配' : '' }}账号</span>
      </div>
      <div class="header-actions">
        <button @click="emit('refresh')" :disabled="loading" class="refresh-btn">
          {{ loading ? '刷新中...' : '刷新' }}
        </button>
      </div>
    </div>

    <!-- 未登录玩家置顶区块（列表之上） -->
    <section class="unverified-section" :class="{ 'has-pending': unverifiedPlayers.some(p => ['warning','danger'].includes(p.feedback?.tone)) }" aria-label="访客与验证会话" :aria-busy="unverifiedLoading">
      <div class="unverified-header">
        <span class="unverified-icon"></span>
        <span class="unverified-title">访客与验证会话 ({{ unverifiedPlayers.length }})</span>
        <span class="uv-summary">按认证来源区分 · 每 10 秒刷新</span>
      </div>
      <p v-if="unverifiedError" class="uv-message" role="alert">{{ unverifiedError }}{{ unverifiedPlayers.length ? '；下方为上次成功加载的状态。' : '' }}</p>
      <p v-else-if="unverifiedLoading" class="uv-message" role="status">正在加载未登录玩家...</p>
      <p v-else-if="!unverifiedPlayers.length" class="uv-message" role="status">当前没有未登录或待验证的玩家</p>
      <div class="unverified-list">
        <button
          type="button"
          v-for="p in unverifiedPlayers"
          :key="`${p.index}:${p.uuid}:${p.nickname}`"
          class="unverified-item"
          :aria-label="`查看未登录玩家 ${p.nickname}`"
          @click="emit('goToUnverified', p)"
        >
          <span :class="['uv-status', `uv-${p.feedback?.tone || 'warning'}`]">
            {{ p.feedback?.status || (p.hasAccount ? '待验证' : '未注册') }}
          </span>
          <span class="uv-nickname">{{ p.nickname }}</span>
          <span class="uv-state">{{ p.scope || '当前游戏服' }}</span>
          <span class="uv-state">{{ p.stateText }}</span>
          <span class="uv-ip">{{ p.ip }}</span>
          <span class="uv-arrow">→</span>
        </button>
      </div>
    </section>

    <!-- Tab 切换已移除：统一为单一列表，在线玩家由服务端排序置顶 -->

    <div class="search-bar">
      <input
        v-model="searchQuery"
        type="text"
        placeholder="搜索用户名..."
        aria-label="搜索用户名"
        class="search-input"
      />
      <details ref="filterDetails" class="player-filters" @toggle="positionFilters" @keydown.esc="($event.currentTarget.open = false)">
        <summary :class="{ 'has-filters': activeFilters.length }" :title="activeFilters.length ? activeFilters.join('、') : '展开玩家筛选'">
          <svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M3 5h14M6 10h8M8 15h4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" /></svg>
          筛选<span v-if="activeFilters.length" class="filter-count">{{ activeFilters.length }}</span>
          <svg class="filter-chevron" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m4 6 4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" /></svg>
        </summary>
        <div class="filter-options" aria-label="玩家筛选条件">
          <div class="filter-heading"><strong>筛选玩家</strong><button v-if="activeFilters.length" type="button" @click="clearFilters">清除筛选</button></div>
          <label class="filter-option"><input type="checkbox" v-model="showWithCharacter" /><span>仅显示有角色数据的玩家<small>已保存服务器角色存档（SSC）</small></span></label>
          <label class="filter-option"><input type="checkbox" v-model="showOnlyOnline" /><span>仅在线玩家<small>当前已登录该服务器的账号</small></span></label>
          <label class="filter-option" :class="{ unavailable: !canFilterQq }"><input type="checkbox" v-model="showOnlyQq" :disabled="!canFilterQq" /><span>仅显示绑定 QQ 的玩家<small>{{ canFilterQq ? '已有真实 QQ 号的绑定记录' : '需启用 QQ 绑定功能并具有查询权限' }}</small></span></label>
          <p class="filter-hint">多个条件同时生效，在线玩家优先显示。</p>
        </div>
      </details>
      <button type="button" class="batch-select-btn" :aria-pressed="batchSelection" @click="toggleBatchSelection">{{ batchSelection ? '退出多选' : '批量操作' }}</button>
      <button @click="openCreateModal" class="create-user-btn" :disabled="accountLocked">+ 创建用户</button>
      <button @click="executeBatchExport" :disabled="batchExportLoading" class="batch-export-btn" title="自动筛选有角色数据的玩家，导出 .plr 到服务端 PlayerExports 目录">
        {{ batchExportLoading ? '批量导出中...' : '批量导出 PLR' }}
      </button>
      <button @click="openClearAllDataModal" class="clear-all-data-btn" :disabled="characterLocked">清空全部角色</button>
    </div>

    <p v-if="upgrade && !loading" class="filter-hint">请同步新版 Base.dll 后使用创建、清空及管理功能。</p>
    <p v-if="management?.managed" class="filter-hint">账号由维度中心托管，请在中心创建、改组或重置密码。</p>
    <p v-if="management?.shared" class="filter-hint">此服使用共享存档，清空请前往维度中心。</p>
    <div v-if="batchSelection" class="batch-bar" role="region" aria-label="玩家批量操作">
      <span class="batch-count">已选 {{ selectedUsers.size }} 人</span>
      <span v-if="!selectedUsers.size" class="selection-hint">勾选左侧复选框，再选择操作；支持跨页选择。</span>
      <template v-else>
        <button class="btn small" :disabled="loading || management?.managed" @click="openBatchGroup">改组</button>
        <button class="btn small danger" :disabled="loading" @click="openBatchBan">封禁</button>
        <button class="btn small" :disabled="loading || management?.managed" @click="openBatchPassword">重置密码</button>
        <button class="btn small" :disabled="loading" @click="openBatchKick">踢出</button>
        <button class="btn small" :disabled="loading || upgrade" @click="openBatchMessage">群发消息</button>
        <button v-if="host.canFeature('qq-bind:binding')" class="btn small danger" :disabled="loading" @click="openBatchUnbind">解绑 QQ</button>
        <button class="btn small" @click="clearSelection">清除选择</button>
      </template>
    </div>

    <Loading v-if="loading" size="sm" text="加载中..." />

    <div v-else-if="users.length === 0" class="empty-state">
      <p>{{ emptyHint }}</p>
    </div>

    <div v-else class="users-table-container">
      <table class="users-table">
        <thead>
          <tr>
            <th v-if="batchSelection" class="col-select">
              <input
                type="checkbox"
                :checked="isAllSelected"
                :indeterminate="isSomeSelected"
                :disabled="users.length === 0"
                @change="toggleSelectAll"
                title="全选当前页"
                aria-label="全选当前页玩家"
              />
            </th>
            <th>状态</th>
            <th>ID</th>
            <th class="col-name">用户名</th>
            <th>用户组</th>
            <th class="col-qq">QQ</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="user in users"
            :key="user.name"
            :class="{ 'selected-row': isSelected(user), 'clickable-row': host.canFeature('base:player-detail') }"
            @click="host.canFeature('base:player-detail') && handleRowClick(user)"
          >
            <td v-if="batchSelection" class="col-select" @click.stop>
              <input
                type="checkbox"
                :checked="isSelected(user)"
                @change="toggleSelect(user)"
                :title="`选择玩家 ${user.name}`"
                :aria-label="`选择玩家 ${user.name}`"
              />
            </td>
            <td>
              <span v-if="isUserOnline(user)" class="online-indicator" title="在线"></span>
              <span v-else class="offline-indicator" title="离线"></span>
            </td>
            <td>{{ user.id }}</td>
            <td class="col-name">{{ user.name }}</td>
            <td>{{ user.group }}</td>
            <td class="col-qq">
              <div v-if="user.qq" class="qq-cell">
                <span v-if="user.qqNickname" class="qq-nick" :title="user.qqNickname">{{ user.qqNickname }}</span>
                <span class="qq-number" :title="user.qq">{{ user.qqNickname ? `（${user.qq}）` : user.qq }}</span>
              </div>
              <span v-else class="qq-empty">—</span>
            </td>
          </tr>
        </tbody>
      </table>

      <!-- 批量操作结果汇总 -->
      <div v-if="batchResult" class="batch-result">
        <p :class="batchResult.failed?.length ? 'batch-result-warn' : 'batch-result-ok'">
          批量{{ batchActionLabel }}：成功 {{ batchResult.ok }}/{{ batchResult.total }}
          <span v-if="batchResult.skipped?.length">，离线跳过 {{ batchResult.skipped.length }} 人（{{ batchResult.skipped.join("、") }}）</span>
          <template v-if="batchResult.failed?.length">
            ，失败 {{ batchResult.failed.length }} 人
            <span class="batch-failed-toggle" @click="showBatchFailed = !showBatchFailed">详情</span>
          </template>
        </p>
        <ul v-if="showBatchFailed && batchResult.failed?.length" class="batch-failed-list">
          <li v-for="f in batchResult.failed" :key="f.username">
            {{ f.username }}：{{ f.error }}
          </li>
        </ul>
      </div>

      <!-- 分页栏：超过一页时显示（在线玩家置顶，故第 1 页优先展示在线玩家） -->
      <div v-if="totalPages > 1" class="pagination-bar">
        <button
          class="page-btn"
          :disabled="currentPage <= 1"
          @click="changePage(currentPage - 1)"
        >上一页</button>
        <span class="page-info">第 {{ currentPage }} / {{ totalPages }} 页，共 {{ total }} 人</span>
        <button
          class="page-btn"
          :disabled="currentPage >= totalPages"
          @click="changePage(currentPage + 1)"
        >下一页</button>
      </div>
    </div>
    </div>

    <!-- 创建用户模态框 -->
    <div v-if="showCreateModal" class="modal-overlay" @click.self="closeCreateModal">
      <div class="modal-dialog">
        <div class="modal-header">
          <h3>创建用户</h3>
          <button class="modal-close" @click="closeCreateModal">×</button>
        </div>
        <div class="modal-body">
          <div class="form-group">
            <label class="form-label">用户名 <span class="required">*</span></label>
            <input
              v-model="newUsername"
              type="text"
              placeholder="输入用户名"
              class="form-input"
              @keyup.enter="executeCreateUser"
            />
          </div>
          <div class="form-group">
            <label class="form-label">密码 <span class="required">*</span></label>
            <input
              v-model="newPassword"
              type="password"
              placeholder="输入密码"
              class="form-input"
              @keyup.enter="executeCreateUser"
            />
          </div>
          <div class="form-group">
            <label class="form-label">权限组</label>
            <UiSelect v-model="newGroup" label="权限组" search-label="搜索用户组" :options="createGroupOptions" :disabled="createLoading" />
          </div>

          <div v-if="createError" class="error-msg">{{ createError }}</div>
          <div v-if="createSuccess" class="success-msg">{{ createSuccess }}</div>
        </div>
        <div class="modal-footer">
          <button class="modal-btn cancel" @click="closeCreateModal" :disabled="createLoading">取消</button>
          <button class="modal-btn confirm" @click="executeCreateUser" :disabled="createLoading">
            {{ createLoading ? '创建中...' : '确认创建' }}
          </button>
        </div>
      </div>
    </div>

    <!-- 批量操作模态 -->
    <div v-if="showBatchModal" class="modal-overlay" @click.self="closeBatchModal">
      <div class="modal-dialog">
        <div class="modal-header">
          <h3>{{ batchActionTitle }}</h3>
          <button class="modal-close" @click="closeBatchModal">×</button>
        </div>
        <div class="modal-body">
          <p class="batch-modal-count">将对已选 <strong>{{ selectedUsers.size }}</strong> 位玩家执行操作。</p>

          <div v-if="batchAction === 'group'" class="form-group">
            <label class="form-label">目标用户组</label>
            <UiSelect v-model="batchGroup" label="目标用户组" search-label="搜索用户组" :options="batchGroupOptions" :disabled="batchLoading" />
          </div>

          <div v-if="batchAction === 'password'" class="form-group">
            <label class="form-label">新密码（统一设置）</label>
            <input
              v-model="batchPassword"
              type="text"
              placeholder="输入新密码"
              class="form-input"
            />
          </div>

          <div v-if="batchAction === 'message'" class="form-group">
            <label class="form-label">消息内容</label>
            <input
              v-model="batchMessage"
              type="text"
              placeholder="输入要发送的消息"
              class="form-input"
            />
          </div>

          <div v-if="batchAction === 'ban'" class="form-group">
            <label class="form-label">封禁时长
              <UiSelect v-model="batchBanDuration" label="封禁时长" :options="batchDurations" :disabled="batchLoading" />
            </label>
          </div>
          <div v-if="batchAction === 'ban' || batchAction === 'kick'" class="form-group">
            <label class="form-label">操作说明</label>
            <p class="batch-modal-desc">
              {{ batchAction === 'ban' ? '封禁账号、全部已登记的 UUID 和所有已知 IP，可能影响共用设备或网络的玩家，并覆盖已有封禁期限。' : '将尝试踢出选中的玩家；离线或执行失败的账号会单独列出。' }}
            </p>
          </div>

          <div v-if="batchAction === 'unbind'" class="form-group">
            <label class="form-label">操作说明</label>
            <p class="batch-modal-desc">将解绑选中玩家绑定的 QQ（各服游戏账号保留）。</p>
          </div>

          <div v-if="batchError" class="error-msg">{{ batchError }}</div>
        </div>
        <div class="modal-footer">
          <button class="modal-btn cancel" @click="closeBatchModal" :disabled="batchLoading">取消</button>
          <button class="modal-btn confirm" :class="{ 'danger-confirm': batchAction === 'ban' || batchAction === 'unbind' }" @click="executeBatchAction" :disabled="batchLoading">
            {{ batchLoading ? '执行中...' : '确认执行' }}
          </button>
        </div>
      </div>
    </div>

    <!-- 清空全部角色模态框 -->
    <div v-if="showClearAllDataModal" class="modal-overlay" @click.self="closeClearAllDataModal">
      <div class="modal-dialog modal-danger-border">
        <div class="modal-header">
          <h3> 清空全部角色数据</h3>
          <button class="modal-close" @click="closeClearAllDataModal">×</button>
        </div>
        <div class="modal-body">
          <div class="danger-warning">
            <p class="warning-title"> <strong>危险操作 — 不可撤销！</strong></p>
            <p>将在当前服数据库归档后清空全部角色数据（背包、装备、生命魔力、永久增益等）。</p>
            <p v-if="clearPreview">目标服 {{ clearPreview.serverId }}，共 {{ clearPreview.count }} 条存档，在线 0 人。</p>
            <p>下次登录将生成全新角色。请使用当前登录的面板账号和密码验证。</p>
          </div>
          <div class="form-group">
            <label class="form-label">你的用户名</label>
            <input
              v-model="clearAllDataUsername"
              type="text"
              placeholder="输入你的用户名以确认"
              class="form-input"
              autocomplete="off"
            />
          </div>
          <div class="form-group">
            <label class="form-label">你的密码</label>
            <input
              v-model="clearAllDataPassword"
              type="password"
              placeholder="输入你的密码以确认"
              class="form-input"
              autocomplete="new-password"
              @keyup.enter="executeClearAllData"
            />
          </div>

          <div v-if="clearAllDataError" class="error-msg">{{ clearAllDataError }}</div>
          <div v-if="clearAllDataSuccess" class="success-msg">{{ clearAllDataSuccess }}</div>
        </div>
        <div class="modal-footer">
          <button class="modal-btn cancel" @click="closeClearAllDataModal" :disabled="clearAllDataLoading">取消</button>
          <button class="modal-btn confirm danger-confirm" @click="executeClearAllData" :disabled="clearAllDataLoading || !clearPreview">
            {{ clearAllDataLoading ? '执行中...' : '确认清空全部角色' }}
          </button>
        </div>
      </div>
    </div>

    <!-- 批量导出 PLR 结果模态框 -->
    <div v-if="showBatchExportModal" class="modal-overlay" @click.self="closeBatchExportModal">
      <div class="modal-dialog">
        <div class="modal-header">
          <h3>批量导出 PLR</h3>
          <button class="modal-close" @click="closeBatchExportModal">×</button>
        </div>
        <div class="modal-body">
          <div v-if="batchExportResult" class="batch-export-summary">
            <p class="batch-export-count">
              成功导出 <strong>{{ batchExportResult.exported || 0 }}</strong> 个，失败 <strong>{{ batchExportResult.failed || 0 }}</strong> 个
            </p>
            <p class="batch-export-dir">目录: {{ batchExportResult.dir }}</p>
            <div v-if="batchExportResult.files && batchExportResult.files.length" class="batch-export-files">
              <div v-for="f in batchExportResult.files" :key="f.filename" class="batch-export-file">
                <span class="batch-export-file-name">{{ f.filename }}</span>
                <span class="batch-export-file-size">{{ (f.size / 1024).toFixed(1) }} KB</span>
              </div>
            </div>
            <div v-else class="batch-export-empty">没有可导出的角色数据</div>
          </div>
        </div>
        <div class="modal-footer">
          <button class="modal-btn confirm" @click="closeBatchExportModal">关闭</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
@media (max-width: 767px) {
  .player-list-root .section-header { padding-inline: 12px; }
  .player-list-root .search-bar { flex-wrap: wrap; padding-inline: 12px; gap: 8px; }
  .player-list-root .search-input { flex: 1 0 100%; max-width: none; }
  .player-list-root .char-filter { margin: 0; font-size: 13px; padding: 8px 10px; }
  .player-list-root .search-bar > button { padding: 10px 12px; font-size: 13px; }
  .player-list-root .users-table-container { padding-inline: 12px; overflow-x: auto; }
  .player-list-root .users-table th,
  .player-list-root .users-table td { padding: 10px 8px; font-size: 13px; }
  .player-list-root .batch-bar { margin-inline: 0; padding: 10px; }
}
.player-list-root {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.players-content {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: visible;
  padding: 0;
}

.section-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 20px;
  padding: 0 20px;
}

.header-title {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  min-width: 0;
}
.header-actions { flex: 0 0 auto; margin-left: 12px; }
.players-result-count { font-size: 12px; color: var(--text-muted); }

.online-count-badge {
  padding: 4px 12px;
  background: var(--bg-tertiary);
  border-radius: 20px;
  font-size: 0.8rem;
  color: var(--text-muted);
  font-weight: 600;
  white-space: nowrap;
  border: 1px solid var(--border-light);
  transition: all 0.3s ease;
}

.online-count-badge.has-online {
  background: rgba(34, 197, 94, 0.12);
  color: #22c55e;
  border-color: rgba(34, 197, 94, 0.3);
}

.section-header h2 {
  margin: 0;
  color: var(--text-primary);
  font-size: 1.4rem;
  font-weight: 600;
}

.refresh-btn {
  white-space: nowrap;
  padding: 10px 20px;
  background: linear-gradient(135deg, var(--accent-primary), #4f46e5);
  color: white;
  border: none;
  border-radius: var(--radius-md);
  cursor: pointer;
  font-size: 0.9rem;
  font-weight: 500;
  transition: all 0.25s ease;
  box-shadow: var(--shadow-sm);
  display: flex;
  align-items: center;
  gap: 8px;
}

.refresh-btn:hover:not(:disabled) {
  transform: translateY(-1px);
  box-shadow: var(--shadow-md);
}

.refresh-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
  background: var(--bg-hover);
}

.pagination-bar {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 16px;
  padding: 16px 0;
}

.page-info {
  color: var(--text-muted);
  font-size: 0.85rem;
  white-space: nowrap;
}

.page-btn {
  padding: 8px 18px;
  background: var(--bg-tertiary);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-md);
  color: var(--text-primary);
  font-size: 0.85rem;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.25s ease;
}

.page-btn:hover:not(:disabled) {
  border-color: var(--accent-primary);
  color: var(--accent-primary);
}

.page-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.search-bar {
  padding: 0 20px;
  margin-bottom: 16px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}

.search-input {
  width: 100%;
  max-width: 300px;
  min-width: 0;
  box-sizing: border-box;
  padding: 12px 16px;
  background: var(--bg-tertiary);
  border: 2px solid var(--border-color);
  border-radius: var(--radius-lg);
  color: var(--text-primary);
  font-size: 0.95rem;
  transition: all 0.25s ease;
}

.search-input:focus {
  outline: none;
  border-color: var(--accent-primary);
  box-shadow: 0 0 0 3px rgba(99, 102, 241, 0.1);
}

.search-input::placeholder {
  color: var(--text-muted);
}

.player-filters {
  position: relative;
  flex: 0 0 auto;
}
.player-filters summary,
.batch-select-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 42px;
  padding: 8px 12px;
  background: var(--bg-tertiary);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-lg);
  color: var(--text-secondary);
  font-size: 0.88rem;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  user-select: none;
  box-sizing: border-box;
  list-style: none;
}
.player-filters summary::-webkit-details-marker { display: none; }
.player-filters summary svg { width: 18px; height: 18px; }
.player-filters summary:hover,
.player-filters summary.has-filters,
.batch-select-btn[aria-pressed="true"] {
  border-color: var(--accent-primary);
  color: var(--accent-primary);
}
.player-filters summary:focus-visible,
.batch-select-btn:focus-visible {
  outline: 2px solid var(--accent-primary);
  outline-offset: 3px;
}
.filter-count {
  min-width: 18px;
  padding: 1px 4px;
  border-radius: 5px;
  background: var(--accent-primary);
  color: var(--text-on-accent, #fff);
  text-align: center;
  font-size: 12px;
}
.filter-chevron { transition: transform .18s ease; }
.player-filters[open] .filter-chevron { transform: rotate(180deg); }
.filter-options {
  position: absolute;
  top: calc(100% + 8px);
  left: 0;
  z-index: 30;
  width: 310px;
  max-width: calc(100vw - 48px);
  padding: 14px;
  box-sizing: border-box;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-lg);
  background: var(--bg-secondary);
  color: var(--text-primary);
  box-shadow: var(--shadow-lg);
}
.filter-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 8px; font-size: 13px; }
.filter-heading button { padding: 2px 0; border: 0; background: transparent; color: var(--accent-primary); font: inherit; cursor: pointer; }
.filter-option { display: flex; align-items: flex-start; gap: 10px; padding: 10px 4px; margin: 0; cursor: pointer; font-size: 13px; }
.filter-option span { min-width: 0; line-height: 1.5; }
.filter-option small { display: block; margin-top: 3px; color: var(--text-muted); font-size: 12px; }
.filter-option input[type="checkbox"] {
  flex: 0 0 auto;
  width: 16px;
  height: 16px;
  margin: 2px 0 0;
  accent-color: var(--accent-primary);
  cursor: pointer;
}
.filter-option.unavailable { opacity: .6; cursor: not-allowed; }
.filter-option.unavailable input { cursor: not-allowed; }
.filter-hint { margin: 8px 0 0; padding-top: 10px; border-top: 1px solid var(--border-light); font-size: 12px; color: var(--text-muted); line-height: 1.5; }
.selection-hint { color: var(--text-muted); font-size: 12px; line-height: 1.5; }
.batch-bar { flex: 0 0 auto; }
@media (prefers-reduced-motion: reduce) { .filter-chevron { transition: none; } }

.empty-state {
  text-align: center;
  padding: 60px 20px;
  color: var(--text-muted);
}

.users-table-container {
  flex: 1;
  overflow-y: auto;
  padding: 0 20px;
}

.users-table {
  width: 100%;
  border-collapse: collapse;
  background: var(--bg-card);
  border-radius: var(--radius-xl);
  overflow: hidden;
  box-shadow: var(--shadow-lg);
  border: 1px solid var(--border-light);
}

.users-table th {
  background: var(--bg-tertiary);
  padding: 14px 20px;
  text-align: left;
  color: var(--text-secondary);
  font-weight: 600;
  font-size: 0.9rem;
  border-bottom: 2px solid var(--border-color);
}

.users-table td {
  padding: 14px 20px;
  border-bottom: 1px solid var(--border-light);
  color: var(--text-primary);
  font-size: 0.95rem;
}

.clickable-row {
  cursor: pointer;
  transition: all 0.25s ease;
}

.clickable-row:hover {
  background: var(--bg-hover);
  transform: scale(1.002);
}

.clickable-row:active {
  background: var(--accent-primary);
}

/* ═══ 批量操作：多选列 + 选中行 + 批量栏 + 结果 ═══ */
.col-select {
  width: 36px;
  text-align: center;
  padding: 14px 8px !important;
}

.col-select input[type="checkbox"] {
  width: 15px;
  height: 15px;
  cursor: pointer;
  accent-color: var(--accent-primary);
  margin: 0;
}

/* 用户名是本表主信息，给一个下限宽度，避免被新增的 QQ 列挤压 */
.col-name {
  min-width: 150px;
}

/* ═══ QQ 列：昵称（主文本）+ QQ 号（次要），昵称过长省略号截断 ═══ */
.col-qq {
  width: 190px;
  max-width: 190px;
}

.qq-cell {
  display: flex;
  align-items: baseline;
  min-width: 0;
}

/* overflow:hidden 使该 flex 项的自动最小尺寸为 0，昵称才能被省略号截断 */
.qq-nick {
  color: var(--text-primary);
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* QQ 号不允许被压掉，始终完整可见 */
.qq-number {
  flex-shrink: 0;
  color: var(--text-secondary);
  font-size: 0.85rem;
  font-variant-numeric: tabular-nums;
}

.qq-empty {
  color: var(--text-muted);
}

.selected-row {
  background: rgba(99, 102, 241, 0.08);
}

.selected-row:hover {
  background: rgba(99, 102, 241, 0.14);
}

.batch-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 10px 20px;
  margin: 12px 20px 0;
  background: var(--bg-tertiary);
  border: 1px solid var(--border-light);
  border-radius: var(--radius-md);
}

.batch-count {
  font-size: 0.85rem;
  font-weight: 600;
  color: var(--text-secondary);
  margin-right: 6px;
}

.batch-bar .btn {
  padding: 6px 12px;
  font-size: 0.8rem;
}

.batch-result {
  margin: 12px 20px 0;
  padding: 10px 16px;
  border-radius: var(--radius-md);
  font-size: 0.85rem;
}

.batch-result-ok {
  background: rgba(34, 197, 94, 0.1);
  border: 1px solid rgba(34, 197, 94, 0.3);
  color: #22c55e;
}

.batch-result-warn {
  background: rgba(245, 158, 11, 0.1);
  border: 1px solid rgba(245, 158, 11, 0.3);
  color: #f59e0b;
}

.batch-failed-toggle {
  cursor: pointer;
  text-decoration: underline;
  margin-left: 4px;
}

.batch-failed-list {
  margin: 8px 0 0;
  padding-left: 18px;
  max-height: 120px;
  overflow-y: auto;
  font-size: 0.8rem;
  color: var(--text-secondary);
}

.batch-modal-count {
  font-size: 0.88rem;
  color: var(--text-secondary);
  margin: 0 0 14px;
}

.batch-modal-desc {
  font-size: 0.85rem;
  color: var(--text-secondary);
  margin: 0;
  line-height: 1.6;
}

.invsee-btn {
  padding: 8px 16px;
  background: linear-gradient(135deg, var(--accent-secondary), #16a34a);
  color: white;
  border: none;
  border-radius: var(--radius-md);
  cursor: pointer;
  font-size: 0.85rem;
  font-weight: 500;
  transition: all 0.25s ease;
  box-shadow: var(--shadow-sm);
}

.invsee-btn:hover {
  transform: translateY(-1px);
  box-shadow: var(--shadow-md);
}

.online-indicator {
  display: inline-block;
  width: 10px;
  height: 10px;
  background: #22c55e;
  border-radius: 50%;
  box-shadow: 0 0 6px #22c55e;
}

.offline-indicator {
  display: inline-block;
  width: 10px;
  height: 10px;
  background: #6b7280;
  border-radius: 50%;
}

.create-user-btn {
  padding: 10px 20px;
  background: linear-gradient(135deg, #16a34a, #15803d);
  color: white;
  border: none;
  border-radius: var(--radius-md);
  cursor: pointer;
  font-size: 0.9rem;
  font-weight: 600;
  transition: all 0.25s ease;
  white-space: nowrap;
  box-shadow: var(--shadow-sm);
  flex-shrink: 0;
}

.create-user-btn:hover {
  transform: translateY(-1px);
  box-shadow: var(--shadow-md);
}

.clear-all-data-btn {
  padding: 10px 20px;
  background: linear-gradient(135deg, #7c3aed, #6d28d9);
  color: white;
  border: none;
  border-radius: var(--radius-md);
  cursor: pointer;
  font-size: 0.9rem;
  font-weight: 600;
  transition: all 0.25s ease;
  white-space: nowrap;
  box-shadow: var(--shadow-sm);
  flex-shrink: 0;
}

.clear-all-data-btn:hover {
  transform: translateY(-1px);
  box-shadow: 0 4px 12px rgba(124, 58, 237, 0.4);
}

.batch-export-btn {
  padding: 10px 20px;
  background: linear-gradient(135deg, #0ea5e9, #0284c7);
  color: white;
  border: none;
  border-radius: var(--radius-md);
  cursor: pointer;
  font-size: 0.9rem;
  font-weight: 600;
  transition: all 0.25s ease;
  white-space: nowrap;
  box-shadow: var(--shadow-sm);
  flex-shrink: 0;
}

.batch-export-btn:hover:not(:disabled) {
  transform: translateY(-1px);
  box-shadow: 0 4px 12px rgba(14, 165, 233, 0.4);
}

.batch-export-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.batch-export-summary {
  padding: 4px 0;
}

.batch-export-count {
  font-size: 1rem;
  margin-bottom: 6px;
  color: var(--text-primary);
}

.batch-export-dir {
  font-size: 0.85rem;
  color: var(--text-secondary);
  margin-bottom: 12px;
  word-break: break-all;
}

.batch-export-files {
  max-height: 260px;
  overflow-y: auto;
  border: 1px solid var(--border-light);
  border-radius: var(--radius-md);
}

.batch-export-file {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 12px;
  border-bottom: 1px solid var(--border-light);
  font-size: 0.85rem;
}

.batch-export-file:last-child {
  border-bottom: none;
}

.batch-export-file-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-primary);
}

.batch-export-file-size {
  color: var(--text-secondary);
  font-size: 0.78rem;
  flex-shrink: 0;
}

.batch-export-empty {
  color: var(--text-secondary);
  font-size: 0.9rem;
  padding: 12px 0;
}

.modal-danger-border {
  border: 2px solid #7c3aed;
}

.danger-warning {
  background: rgba(124, 58, 237, 0.1);
  border: 1px solid rgba(124, 58, 237, 0.3);
  border-radius: var(--radius-md);
  padding: 16px;
  margin-bottom: 20px;
}

.danger-warning p {
  margin: 6px 0;
  color: var(--text-primary);
  font-size: 0.9rem;
}

.danger-warning .warning-title {
  color: #7c3aed;
  font-size: 1rem;
  margin-bottom: 8px;
}

.modal-btn.confirm.danger-confirm {
  background: linear-gradient(135deg, #7c3aed, #6d28d9);
}

.modal-btn.confirm.danger-confirm:hover:not(:disabled) {
  opacity: 0.85;
}

/* 未登录玩家置顶区块 */
.unverified-section {
  margin: 0 20px 16px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-xl);
  overflow: hidden;
}

.unverified-header {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 12px 16px;
  background: rgba(100, 116, 139, 0.06);
  border-bottom: 1px solid var(--border-color);
}

.unverified-icon {
  font-size: 1rem;
}

.unverified-title {
  color: var(--text-primary);
  font-weight: 700;
  font-size: 0.9rem;
}

.unverified-list {
  display: flex;
  flex-direction: column;
}

.unverified-item {
  display: flex;
  width: 100%;
  min-width: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  text-align: left;
  font: inherit;
  align-items: center;
  gap: 12px;
  padding: 10px 16px;
  cursor: pointer;
  transition: all 0.2s;
  border-bottom: 1px solid rgba(239, 68, 68, 0.08);
}

.unverified-item:last-child {
  border-bottom: none;
}

.unverified-item:hover {
  background: rgba(100, 116, 139, 0.08);
}
.has-pending { border-color: rgba(245,158,11,.3); }
.has-pending .unverified-header { background: rgba(245,158,11,.07); }

.uv-status {
  padding: 2px 10px;
  border-radius: 12px;
  font-size: 0.75rem;
  font-weight: 600;
  white-space: nowrap;
}

.uv-unregistered {
  background: rgba(239, 68, 68, 0.2);
  color: #ef4444;
  border: 1px solid rgba(239, 68, 68, 0.3);
}

.uv-unverified {
  background: rgba(245, 158, 11, 0.2);
  color: #f59e0b;
  border: 1px solid rgba(245, 158, 11, 0.3);
}

.uv-nickname {
  color: var(--text-primary);
  font-weight: 500;
  font-size: 0.9rem;
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.uv-message { padding: 12px 16px; margin: 0; font-size: 13px; color: var(--text-secondary); }
.uv-summary, .uv-state { font-size: 12px; color: var(--text-muted); }
.uv-summary { margin-left: auto; }
.unverified-item:focus-visible { outline: 2px solid var(--accent-primary); outline-offset: -2px; }
@media (max-width: 600px) {
  .unverified-item { flex-wrap: wrap; gap: 8px; }
  .uv-nickname { flex-basis: calc(100% - 100px); }
  .uv-ip { overflow-wrap: anywhere; min-width: 0; }
  .uv-arrow { margin-left: auto; }
}

.uv-ip {
  color: var(--text-muted);
  font-size: 0.8rem;
  font-family: monospace;
}

.uv-arrow {
  color: var(--text-muted);
  font-size: 0.9rem;
}
.uv-warning { background: rgba(245,158,11,.14); color: var(--text-primary); border: 1px solid rgba(245,158,11,.35); }
.uv-neutral { background: rgba(100,116,139,.15); color: var(--text-secondary); border: 1px solid rgba(100,116,139,.35); }
.uv-danger { background: rgba(239,68,68,.14); color: #ef4444; border: 1px solid rgba(239,68,68,.35); }
.uv-success { background: rgba(34,197,94,.14); color: #22c55e; border: 1px solid rgba(34,197,94,.35); }

.unverified-item:hover .uv-arrow {
  color: var(--accent-primary);
}

/* 模态框通用样式 */
.modal-overlay {
  position: fixed;
  z-index: 1000;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(0, 0, 0, 0.6);
  display: flex;
  align-items: center;
  justify-content: center;
}

.modal-dialog {
  background: var(--bg-card);
  border-radius: var(--radius-xl);
  padding: 0;
  width: 90%;
  max-width: 440px;
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.4);
  border: 1px solid var(--border-light);
}

.modal-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 18px 24px;
  border-bottom: 1px solid var(--border-light);
}

.modal-header h3 {
  margin: 0;
  color: var(--text-primary);
  font-size: 1.1rem;
}

.modal-close {
  background: none;
  border: none;
  color: var(--text-muted);
  font-size: 1.5rem;
  cursor: pointer;
  padding: 0;
  line-height: 1;
}

.modal-close:hover {
  color: var(--text-primary);
}

.modal-body {
  padding: 24px;
}

.form-group {
  margin-bottom: 18px;
  position: relative;
  width: 100%;
}

.form-label {
  display: block;
  color: var(--text-primary);
  font-size: 0.9rem;
  font-weight: 600;
  margin-bottom: 6px;
}

.required {
  color: var(--accent-error);
}

.form-group :deep(.ui-select) { width: 100%; }
.form-input {
  width: 100%;
  padding: 12px 16px;
  background: var(--bg-tertiary);
  border: 2px solid var(--border-color);
  border-radius: var(--radius-md);
  color: var(--text-primary);
  font-size: 0.95rem;
  transition: all 0.25s ease;
  box-sizing: border-box;
}

.form-input:focus {
  outline: none;
  border-color: var(--accent-primary);
  box-shadow: 0 0 0 3px rgba(99, 102, 241, 0.1);
}

.form-input::placeholder {
  color: var(--text-muted);
}

.error-msg {
  padding: 10px 14px;
  background: rgba(239, 68, 68, 0.1);
  color: var(--accent-error);
  border-radius: var(--radius-md);
  border: 1px solid rgba(239, 68, 68, 0.3);
  font-size: 0.85rem;
  margin-top: 4px;
}

.success-msg {
  padding: 10px 14px;
  background: rgba(22, 163, 74, 0.1);
  color: #16a34a;
  border-radius: var(--radius-md);
  border: 1px solid rgba(22, 163, 74, 0.3);
  font-size: 0.85rem;
  margin-top: 4px;
}

.modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: 12px;
  padding: 16px 24px;
  border-top: 1px solid var(--border-light);
}

.modal-btn {
  padding: 10px 24px;
  border: none;
  border-radius: var(--radius-md);
  font-size: 0.9rem;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.2s ease;
}

.modal-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.modal-btn.cancel {
  background: var(--bg-tertiary);
  color: var(--text-primary);
  border: 1px solid var(--border-color);
}

.modal-btn.cancel:hover:not(:disabled) {
  background: var(--border-color);
}

.modal-btn.confirm {
  background: var(--accent-primary);
  color: #fff;
}

.modal-btn.confirm:hover:not(:disabled) {
  opacity: 0.85;
}
</style>
