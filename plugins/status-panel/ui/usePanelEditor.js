import { cloneJson } from "../../../client/core/clone-json.js";
import { computed, ref, watch, onMounted, onBeforeUnmount } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import { useHost, useResource } from '@tsweb/client'

const endpoint = '/api/status-panel/config'
const valid = (n, min, max) => Number.isInteger(n) && n >= min && n <= max

export function usePanelEditor() {
  const host = useHost()
  const form = ref(null)
  const defaultRows = ref([])
  const auto = ref(true)
  const saved = ref('')
  const savedAt = ref('')
  const saving = ref(false)
  const error = ref('')
  const leave = ref(null)
  const gradientDirty = ref(false)
  const gradientBlocked = ref(false)
  const signature = computed(() => JSON.stringify(form.value))
  const dirty = computed(() => !!form.value && signature.value !== saved.value)
  const problem = computed(() => {
    if (!form.value) return ''
    const { spacerWidth, panelSpacers, panels } = form.value
    if (!valid(spacerWidth, 0, 500)) return '全局行尾空格应为 0 到 500 的整数'
    for (const [name, n] of Object.entries(panelSpacers)) {
      if (!valid(n, 0, 500)) return `「${name}」的行尾空格应为 0 到 500 的整数`
    }
    for (const [name, rows] of Object.entries(panels)) {
      const i = rows.findIndex(row => row.updateInterval != null && !valid(row.updateInterval, 1, 1000000))
      if (i >= 0) return `「${name}」第 ${i + 1} 行的更新间隔应为 1 到 1000000 的整数`
    }
    return ''
  })
  let timer, request, resolveLeave
  let epoch = 0
  function schedule() {
    clearTimeout(timer)
    if (auto.value && (dirty.value || saving.value) && !leave.value && !problem.value && !error.value) {
      timer = setTimeout(save, 500)
    }
  }
  watch(signature, () => {
    if (!form.value) return
    if (request) request.followUp = false
    savedAt.value = ''
    if (dirty.value) error.value = ''
    schedule()
  }, { flush: 'sync' })
  watch(auto, () => {
    if (!auto.value && request) request.followUp = false
    schedule()
  }, { flush: 'sync' })

  // At most one request in flight. A newer edit replaces the queued snapshot.
  function save() {
    clearTimeout(timer)
    if (!form.value || problem.value || !host.state.serverId) return Promise.resolve(false)
    if (request) {
      request.followUp = true
      return request.promise
    }
    const current = { controller: new AbortController(), followUp: false }
    const serverId = host.state.serverId
    const generation = epoch
    request = current
    saving.value = true
    error.value = ''
    current.promise = (async () => {
      const sent = signature.value
      try {
        const result = await host.api(endpoint, {
          method: 'POST', json: { config: JSON.parse(sent) },
          headers: { 'x-server-id': serverId }, signal: current.controller.signal,
        })
        if (generation !== epoch) return false
        if (result.ok !== true || result.saveError || (result.serverId && result.serverId !== serverId))
          throw new Error(result.saveError || result.error || '游戏服未确认保存')
        saved.value = sent
        if (!dirty.value) {
          clearTimeout(timer)
          savedAt.value = new Date().toLocaleTimeString('zh-CN', { hour12: false })
        }
      } catch (err) {
        if (generation !== epoch) return false
        // A failed response may follow a disk write. Require confirmation even after an undo.
        saved.value = ''
        if (sent === signature.value) {
          clearTimeout(timer)
          error.value = '保存失败：' + err.message
          return false
        }
        if (!current.followUp && !auto.value) error.value = '保存失败：' + err.message
      } finally {
        if (generation === epoch) {
          request = null
          saving.value = false
        }
      }
      if (!dirty.value) return true
      if (current.followUp && !leave.value) return save()
      return false
    })()
    return current.promise
  }

  const pending = computed(() => dirty.value || saving.value)
  function askLeave(action) {
    if (leave.value) return Promise.resolve(false)
    clearTimeout(timer)
    leave.value = action
    // A pending write cannot be discarded. Continue only if this exact dialog
    // is still open and the acknowledgement covers the latest draft.
    const dialog = leave.value
    request?.promise.then(ok => {
      if (ok && leave.value === dialog && !pending.value) finishLeave(true)
    })
    return new Promise(resolve => { resolveLeave = resolve })
  }
  function finishLeave(yes) {
    leave.value = null
    resolveLeave?.(yes)
    resolveLeave = null
    if (!yes) schedule()
  }
  async function saveAndLeave() {
    const action = leave.value
    if (saving.value || !action) return
    if ((!dirty.value || await save()) && leave.value === action && !pending.value) finishLeave(true)
  }
  function canCloseGradient() {
    if (!gradientDirty.value) return true
    gradientBlocked.value = true
    return false
  }
  onBeforeRouteLeave(() => canCloseGradient() && (!pending.value || askLeave({ type: 'route' })))
  let resuming = false
  function guard(action) {
    if (!canCloseGradient()) return false
    if (resuming || !pending.value) return true
    if (leave.value) return false
    // Older hosts call the synchronous switch guard without a destination.
    if (!action?.type) {
      if (saving.value) return false
      return confirm('当前修改尚未保存，放弃修改并切换服务器？')
    }
    askLeave(action).then(yes => {
      if (!yes) return
      resuming = true
      try {
        if (action.type === 'server') host.selectServer(action.serverId)
        else if (action.type === 'logout') host.logout()
      } finally { resuming = false }
    })
    return false
  }
  function beforeUnload(e) {
    if (!pending.value && !gradientDirty.value) return
    e.preventDefault()
    e.returnValue = ''
  }
  function shortcut(e) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault()
      if (!leave.value && !e.repeat && canCloseGradient()) save()
    }
  }
  function reset() {
    epoch++
    request?.controller.abort()
    request = null
    form.value = null
    saved.value = savedAt.value = error.value = ''
    saving.value = false
    finishLeave(false)
    clearTimeout(timer)
  }
  watch(() => host.state.serverId, reset, { flush: 'sync' })
  const { loading, error: loadError, refresh } = useResource(async signal => {
    const id = host.state.serverId
    if (!id) throw new Error('请先选择服务器')
    const result = await host.api(endpoint, { signal })
    if (signal.aborted || id !== host.state.serverId) return
    if (!result.config?.panels || result.ok === false || (result.serverId && result.serverId !== id))
      throw new Error(result.error || '未读取到当前服务器的面板配置')
    const config = cloneJson(result.config)
    defaultRows.value = result.defaults?.rows || []
    config.panels.default ??= []
    config.panelSpacers ??= {}
    config.spacerWidth ??= 60
    config.logLevel ||= 'INFO'
    saved.value = JSON.stringify(config)
    form.value = config
    if (result.saveError) {
      error.value = '配置尚未保存到游戏服磁盘：' + result.saveError
      saved.value = ''
    }
  }, { server: true })
  host.leaveGuards.add(guard)
  onMounted(() => {
    window.addEventListener('beforeunload', beforeUnload)
    window.addEventListener('keydown', shortcut)
  })
  onBeforeUnmount(() => {
    host.leaveGuards.delete(guard)
    window.removeEventListener('beforeunload', beforeUnload)
    window.removeEventListener('keydown', shortcut)
    reset()
  })
  return { form, defaultRows, auto, loading, loadError, refresh, savedAt, saving, error, dirty, problem,
    save, leave, finishLeave, saveAndLeave, gradientDirty, gradientBlocked }
}
