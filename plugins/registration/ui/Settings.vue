<script setup>
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import { useHost, useResource, useDirtyGuard } from '@tsweb/client'
const host = useHost()
const modeResource = useResource(signal => host.api('/api/registration/config', { signal }), { server: true })
const textResource = useResource(signal => host.api('/api/registration/password-message', { signal }), { server: true })
const registerMode = ref('default'), kickPasswordMessage = ref(''), loginFix = ref(true), qqLoaded = ref(false)
const options = [
  { value: 'default', label: '默认模式 - 允许手动注册' },
  { value: 'auto', label: '自动注册 - 新玩家自动创建账户' },
  { value: 'block', label: '白名单模式 - 仅已注册玩家可进入' },
]
const success = ref('')
let alive = true, generation = 0, toastTimer, statusTimer, statusController
function autosave(value, resource, url, field, enabled) {
  const saved = ref(value.value), saving = ref(false), error = ref('')
  const savedEnabled = ref(enabled?.value)
  let timer, controller
  const dirty = computed(() => !!resource.data.value && (value.value !== saved.value || (enabled && enabled.value !== savedEnabled.value)))
  watch(resource.data, data => {
    if (!data) return
    saved.value = data[field]; value.value = data[field]; error.value = ''
    if (enabled) enabled.value = savedEnabled.value = data.enabled
  })
  function schedule() { clearTimeout(timer); timer = setTimeout(save, 500) }
  watch(enabled ? [value, enabled] : value, () => { if (dirty.value) { error.value = ''; success.value = ''; schedule() } })
  async function save() {
    clearTimeout(timer)
    if (!dirty.value || saving.value || resource.loading.value) return
    if (field === 'kickPasswordMessage' && (!value.value.trim() || value.value.length > 2000)) {
      error.value = '踢出提示须为 1–2000 字的文本'; return
    }
    const current = generation, serverId = host.state.serverId, next = value.value, nextEnabled = enabled?.value
    controller = new AbortController(); saving.value = true; error.value = ''
    try {
      const result = await host.api(url, { method: 'POST', json: { [field]: next, ...(enabled ? { enabled: nextEnabled } : {}) }, headers: { 'x-server-id': serverId }, signal: controller.signal })
      if (!alive || current !== generation) return
      if (result.error || Number(result.status) >= 400 || result[field] !== next || (enabled && result.enabled !== nextEnabled)) throw new Error(result.error || '保存失败，请重试')
      saved.value = next; if (enabled) savedEnabled.value = nextEnabled
      success.value = '已保存'; clearTimeout(toastTimer); toastTimer = setTimeout(() => { success.value = '' }, 1500)
    } catch (err) {
      if (alive && current === generation && err.name !== 'AbortError') error.value = '保存失败：' + err.message
    } finally {
      if (alive && current === generation) {
        saving.value = false
        if (dirty.value && !error.value) schedule()
      }
    }
  }
  function reset() { clearTimeout(timer); controller?.abort(); saving.value = false; error.value = '' }
  return { dirty, saving, error, save, reset }
}
const modeSave = autosave(registerMode, modeResource, '/api/registration/config', 'mode')
const textSave = autosave(kickPasswordMessage, textResource, '/api/registration/password-message', 'kickPasswordMessage', loginFix)
watch(modeResource.data, data => { if (data) qqLoaded.value = data.qqLoaded === true })
watch(() => host.state.serverId, () => {
  generation++; modeSave.reset(); textSave.reset(); statusController?.abort(); qqLoaded.value = false; success.value = ''; clearTimeout(toastTimer)
})
useDirtyGuard(() => modeSave.dirty.value || textSave.dirty.value || modeSave.saving.value || textSave.saving.value)
async function refreshStatus() {
  if (statusController || !host.state.serverId) return
  const current = generation, controller = new AbortController(); statusController = controller
  try {
    const result = await host.api('/api/registration/status', { signal: controller.signal })
    if (alive && current === generation) qqLoaded.value = result.qqLoaded === true
  } catch { /* Configuration requests display actionable errors. */ }
  finally { if (statusController === controller) statusController = null }
}
onMounted(() => { refreshStatus(); statusTimer = setInterval(refreshStatus, 5000) })
onUnmounted(() => { alive = false; generation++; modeSave.reset(); textSave.reset(); statusController?.abort(); clearTimeout(toastTimer); clearInterval(statusTimer) })
</script>

<template>
  <div class="settings-page registration-settings">
    <div class="settings-content">
      <div class="settings-grid">
        <section class="section-card">
          <h3>注册模式</h3>
          <p class="section-desc">控制新玩家的注册方式</p>
          <p v-if="modeResource.loading.value" role="status">加载中...</p>
          <div v-else-if="modeResource.error.value" role="alert" class="load-error">
            <p>{{ modeResource.error.value }}</p><button @click="modeResource.refresh">重试</button>
          </div>
          <div v-else-if="modeResource.data.value" class="radio-group">
            <label v-for="opt in options" :key="opt.value" class="radio-item" :class="{ active: registerMode === opt.value }">
              <input v-model="registerMode" type="radio" name="registration-mode" :value="opt.value" class="radio-input" />
              <span class="radio-label">{{ opt.label }}</span>
            </label>
          </div>
          <p v-if="modeSave.saving.value" class="save-state" role="status">保存中...</p>
          <p v-if="modeSave.error.value" role="alert" class="save-error">{{ modeSave.error.value }} <button @click="modeSave.save">重试保存</button></p>
          <p v-if="modeResource.data.value?.qqProviderMissing" role="alert">QQ 登录组件版本不匹配，请更新 QQ 插件。更新前会暂停新的连接验证。</p>
        </section>
        <section class="section-card">
          <h3><label for="registration-kick-message">密码不匹配踢出文本</label></h3>
          <p class="section-desc">玩家使用已有账号但密码验证失败（UUID 变更触发密码挑战）时，踢出时显示的提示文本。<br />每一行即为提示中的一行，修改后自动保存。</p>
          <p v-if="textResource.loading.value" role="status">加载中...</p>
          <div v-else-if="textResource.error.value" role="alert" class="load-error">
            <p>{{ textResource.error.value }}</p><button @click="textResource.refresh">重试</button>
          </div>
          <template v-else-if="textResource.data.value">
            <label class="login-toggle"><input v-model="loginFix" type="checkbox" /> 启用已有账号密码验证</label>
            <textarea id="registration-kick-message" v-model="kickPasswordMessage" class="kick-textarea" rows="6" maxlength="2000" placeholder="输入踢出时显示的文本，每行一条提示"></textarea>
            <div class="textarea-hint">支持换行。可用变量：无（纯文本提示）。</div>
            <p v-if="!loginFix" class="textarea-hint">开启已有账号密码验证后使用此提示。</p>
          </template>
          <p v-if="textSave.saving.value" class="save-state" role="status">保存中...</p>
          <p v-if="textSave.error.value" role="alert" class="save-error">{{ textSave.error.value }} <button @click="textSave.save">重试保存</button></p>
        </section>
      </div>
      <p v-if="qqLoaded" class="qq-login-note">QQ登录会绕过白名单自动创建角色，未验证的连接无法通过自动注册抢占QQ绑定玩家的用户名</p>
      <Transition name="toast">
        <div v-if="success" class="toast toast-success" role="status">
          <svg class="toast-icon" viewBox="0 0 20 20" fill="currentColor" width="18" height="18"><path fill-rule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clip-rule="evenodd" /></svg>
          <span>{{ success }}</span>
        </div>
      </Transition>
    </div>
  </div>
</template>

<style scoped>
.settings-page {
  padding: 20px;
  width: 100%;
}

.settings-content {
  max-width: 700px;
}

.settings-grid {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.section-card {
  background: var(--bg-card);
  border-radius: var(--radius-xl);
  padding: 24px;
  box-shadow: var(--shadow-md);
  border: 1px solid var(--border-light);
}

.section-card h3 {
  margin: 0 0 4px 0;
  color: var(--text-primary);
  font-size: 1.1rem;
  font-weight: 600;
}

.section-card h3 label { display: inline; margin: 0; font: inherit; color: inherit; }

.section-desc {
  margin: 0 0 20px 0;
  color: var(--text-muted);
  font-size: 0.85rem;
  line-height: 1.6;
}

.radio-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.radio-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  background: var(--bg-tertiary);
  border: 2px solid var(--border-color);
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: all 0.2s ease;
}

.radio-item:hover {
  border-color: var(--accent-primary);
}

.radio-item.active {
  border-color: var(--accent-primary);
  background: rgba(99, 102, 241, 0.08);
}

.radio-input {
  accent-color: var(--accent-primary);
}

.radio-label {
  color: var(--text-primary);
  font-size: 0.95rem;
}

.kick-textarea {
  width: 100%;
  box-sizing: border-box;
  padding: 12px 16px;
  background: var(--bg-tertiary);
  border: 2px solid var(--border-color);
  border-radius: var(--radius-md);
  color: var(--text-primary);
  font-size: 0.95rem;
  line-height: 1.6;
  resize: vertical;
  font-family: inherit;
  transition: all 0.25s ease;
}

.kick-textarea:focus {
  outline: none;
  border-color: var(--accent-primary);
  box-shadow: 0 0 0 3px rgba(99, 102, 241, 0.1);
}

.login-toggle { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; color: var(--text-primary); font-size: .85rem; }

.textarea-hint {
  margin-top: 8px;
  color: var(--text-muted);
  font-size: 0.8rem;
}

.toast {
  position: fixed;
  top: 20px;
  right: 20px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 18px;
  border-radius: var(--radius-md);
  font-size: 0.9rem;
  z-index: 2000;
  box-shadow: var(--shadow-lg);
}

.toast-success {
  background: rgba(34, 197, 94, 0.15);
  color: var(--accent-secondary);
  border: 1px solid rgba(34, 197, 94, 0.3);
}

.toast-error {
  background: rgba(239, 68, 68, 0.15);
  color: var(--accent-error);
  border: 1px solid rgba(239, 68, 68, 0.3);
}

.toast-enter-active,
.toast-leave-active {
  transition: all 0.3s ease;
}

.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translateY(-10px);
}
.settings-page { box-sizing: border-box; }
.qq-login-note { color: var(--text-muted); font-size: .85rem; line-height: 1.6; margin: 20px 0 0; overflow-wrap: anywhere; }
.load-error, .save-error, [role="alert"] { color: var(--accent-error); overflow-wrap: anywhere; }
.save-state { color: var(--text-muted); font-size: .85rem; }
@media (max-width: 480px) {
  .settings-page { padding: 12px; }
  .section-card { padding: 18px; }
  .radio-item { padding: 12px; }
  .toast { right: 12px; left: 12px; top: 12px; }
}
@media (prefers-reduced-motion: reduce) { .radio-item, .kick-textarea, .toast-enter-active, .toast-leave-active { transition: none; } }
</style>
