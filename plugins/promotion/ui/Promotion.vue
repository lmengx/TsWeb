<script setup>
// Layout and interactions restored from the original PromotionConfigView.vue.
import { ref, watch, nextTick, onUnmounted } from "vue";
import { useHost, useResource, useDirtyGuard } from "@tsweb/client";

const host = useHost();
const config = ref(null);
const groupList = ref([]);
const groupsError = ref("");
const saving = ref(false);
const saveError = ref("");
const success = ref("");
const dependency = ref(true);
const push = ref(null);
const newIgnoreGroup = ref("");
const modeOptions = [
  { value: "auto", label: "自动（检查父组链，不降级）" },
  { value: "force", label: "强制（忽略当前组直接设为目标组）" },
];
let epoch = 0, loadedId = "", saveController;
function reset() {
  epoch++;
  ready = false;
  loadedId = "";
  saveController?.abort();
  clearTimeout(saveTimer);
  clearTimeout(toastTimer);
  revision = savedRevision = 0;
  saving.value = false;
  config.value = push.value = null;
  groupList.value = [];
  groupsError.value = saveError.value = success.value = newIgnoreGroup.value = "";
}
let ready = false,
  alive = true,
  saveTimer,
  toastTimer;
let revision = 0,
  savedRevision = 0;
watch(() => host.state.serverId, reset, { flush: "sync" });
const { loading, error, refresh } = useResource(async (signal) => {
  reset();
  const serverId = host.state.serverId, ticket = epoch;
  if (!serverId) throw Error("请先选择服务器");
  const headers = { "x-server-id": serverId };
  const [result, list] = await Promise.all([
    host.api("/api/promotion/config", { signal, headers }),
    host
      .api("/api/promotion/groups", { signal, headers })
      .catch((err) => ({ groups: [], error: err.message })),
  ]);
  if (signal.aborted || ticket !== epoch || !alive) return;
  if (result.serverId !== serverId || (list.serverId && list.serverId !== serverId))
    throw Error("服务器响应不匹配，请刷新后重试");
  loadedId = serverId;
  groupList.value = [
    ...new Set(
      (list.groups || [])
        .map((g) => (typeof g === "string" ? g : g.name || g.GroupName))
        .filter(Boolean),
    ),
  ].sort();
  groupsError.value =
    list.error ||
    (groupList.value.length ? "" : "暂无可用权限组，请输入组名。");
  config.value = result.config;
  const qq = result.dependencies?.qqBind;
  dependency.value = (qq?.installed ?? qq?.available) !== false;
  saveError.value = result.configError || "";
  // A fallback loaded from a corrupt file has not been persisted yet.
  savedRevision = result.configError ? -1 : revision;
  await nextTick();
  if (ticket === epoch && !signal.aborted && alive) ready = true;
  return result;
}, { server: true });
function scheduleSave() {
  if (!ready || !alive) return;
  revision++;
  success.value = "";
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 500);
}
watch(config, scheduleSave, { deep: true });
useDirtyGuard(() => ready && revision !== savedRevision);
async function save() {
  if (!ready || !alive || saving.value || revision === savedRevision) return;
  clearTimeout(saveTimer);
  const current = revision, ticket = epoch, serverId = loadedId;
  if (!serverId || serverId !== host.state.serverId) return;
  saveController = new AbortController();
  const payload = JSON.parse(JSON.stringify(config.value));
  saving.value = true;
  saveError.value = "";
  try {
    const result = await host.api("/api/promotion/config", {
      method: "POST",
      headers: { "x-server-id": serverId },
      signal: saveController.signal,
      json: { config: payload },
    });
    if (!alive || ticket !== epoch) return;
    if (result.serverId !== serverId) throw Error("服务器响应不匹配，请重新核对");
    savedRevision = current;
    const receipt = result.push?.servers?.find(item => item.id === serverId);
    push.value = result.push && {
      ok: receipt?.ok === true,
      error: receipt?.error || result.push.note || "尚未收到当前服的确认",
    };
    if (revision === current) {
      success.value = push.value && !push.value.ok ? "已保存，等待当前服同步" : "已保存";
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        success.value = "";
      }, 1500);
    }
  } catch (err) {
    if (alive && ticket === epoch) saveError.value = "保存失败: " + err.message;
  } finally {
    if (ticket === epoch && alive) {
      saving.value = false;
      // Keep edits made while the preceding request was still in flight.
      if (revision !== current) {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(save, 500);
      }
    }
  }
}
const toDays = (minutes) => Math.floor(minutes / 1440);
const toHours = (minutes) => Math.floor((minutes % 1440) / 60);
const toMins = (minutes) => minutes % 60;
const fromDHM = (d, h, m) =>
  Math.max(
    1,
    Math.max(0, parseInt(d) || 0) * 1440 +
      Math.max(0, parseInt(h) || 0) * 60 +
      Math.max(0, parseInt(m) || 0),
  );
function addThreshold() {
  config.value.playtimeThresholds.push({
    minutes: 60,
    targetGroup: "default",
    mode: "auto",
  });
}
function removeThreshold(index) {
  config.value.playtimeThresholds.splice(index, 1);
}
function addIgnoreGroup() {
  const name = newIgnoreGroup.value.trim();
  if (!name) return;
  if (
    !config.value.ignoreGroups.some(
      (g) => g.toLowerCase() === name.toLowerCase(),
    )
  )
    config.value.ignoreGroups.push(name);
  newIgnoreGroup.value = "";
}
function removeIgnoreGroup(index) {
  config.value.ignoreGroups.splice(index, 1);
}
onUnmounted(() => {
  alive = false;
  reset();
});
</script>
<template>
  <div class="promotion-page tsweb-ui">
    <div class="page-header">
      <h2>权限提升配置</h2>
      <p class="page-desc">配置当前服的 QQ 绑定和游玩时长提升规则，修改后自动保存</p>
    </div>

    <p v-if="loading" class="loading-state" role="status">正在加载…</p>
    <p v-else-if="error" class="load-error" role="alert">
      {{ error }} <button @click="refresh">重试</button>
    </p>

    <div v-else-if="config" class="promotion-content">
      <p v-if="saving" class="save-status" role="status">正在保存…</p>
      <p v-if="groupsError" class="groups-warning" role="alert">
        权限组列表读取失败：{{ groupsError }}
      </p>
      <!-- ===== QQ 绑定提升 ===== -->
      <div class="section-card">
        <div class="section-header">
          <h3>QQ 绑定提升</h3>
          <label class="switch">
            <input
              type="checkbox"
              v-model="config.qqBind.enabled"
              :disabled="!dependency"
              aria-label="启用 QQ 绑定提升"
            />
            <span class="slider"></span>
          </label>
        </div>
        <p class="section-desc">玩家绑定 QQ 后自动提升权限组</p>
        <p v-if="!dependency" class="dependency-warning">
          安装并启用 QQ 绑定插件后可使用此功能。
        </p>

        <div class="form-row">
          <div class="form-group">
            <label class="form-label">目标权限组</label>
            <input
              v-if="groupsError"
              v-model="config.qqBind.targetGroup"
              class="form-input"
              :disabled="!config.qqBind.enabled || !dependency"
              aria-label="QQ 绑定目标权限组"
              placeholder="输入组名..."
            />
            <select
              v-else
              v-model="config.qqBind.targetGroup"
              aria-label="QQ 绑定目标权限组"
              class="form-select"
              :disabled="!config.qqBind.enabled || !dependency"
            >
              <option value="" disabled>选择权限组...</option>
              <option
                v-if="
                  config.qqBind.targetGroup &&
                  !groupList.includes(config.qqBind.targetGroup)
                "
                :value="config.qqBind.targetGroup"
              >
                {{ config.qqBind.targetGroup }}
              </option>
              <option v-for="g in groupList" :key="g" :value="g">
                {{ g }}
              </option>
            </select>
          </div>
          <div class="form-group">
            <label class="form-label">提升模式</label>
            <select
              v-model="config.qqBind.mode"
              aria-label="QQ 绑定提升模式"
              class="form-select"
              :disabled="!config.qqBind.enabled || !dependency"
            >
              <option
                v-for="opt in modeOptions"
                :key="opt.value"
                :value="opt.value"
              >
                {{ opt.label }}
              </option>
            </select>
          </div>
        </div>
      </div>

      <!-- ===== 游玩时长提升 ===== -->
      <div class="section-card">
        <div class="section-header">
          <h3>游玩时长提升</h3>
          <span class="badge"
            >{{ config.playtimeThresholds.length }} 条规则</span
          >
        </div>
        <p class="section-desc">
          达到指定游玩时长后自动提升权限组（取最高匹配规则）
        </p>

        <div class="threshold-list">
          <div
            v-for="(threshold, index) in config.playtimeThresholds"
            :key="index"
            class="threshold-item"
          >
            <div class="threshold-header">
              <span class="threshold-index">#{{ index + 1 }}</span>
              <button
                class="btn-remove"
                @click="removeThreshold(index)"
                :aria-label="`删除规则 ${index + 1}`"
                title="删除此规则"
              >
                <svg
                  viewBox="0 0 16 16"
                  width="12"
                  height="12"
                  aria-hidden="true"
                >
                  <path
                    d="m4 4 8 8m0-8-8 8"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.8"
                    stroke-linecap="round"
                  />
                </svg>
              </button>
            </div>

            <div class="threshold-body">
              <!-- 时长输入：天 / 小时 / 分钟 -->
              <div class="form-group time-group">
                <label class="form-label">游玩时长</label>
                <div class="dhm-inputs">
                  <div class="dhm-item">
                    <input
                      type="number"
                      min="0"
                      :aria-label="`规则 ${index + 1} 天`"
                      :value="toDays(threshold.minutes)"
                      @input="
                        threshold.minutes = fromDHM(
                          $event.target.value,
                          toHours(threshold.minutes),
                          toMins(threshold.minutes),
                        )
                      "
                      class="form-input dhm-input"
                      placeholder="0"
                    />
                    <span class="dhm-label">天</span>
                  </div>
                  <div class="dhm-item">
                    <input
                      type="number"
                      min="0"
                      max="23"
                      :aria-label="`规则 ${index + 1} 时`"
                      :value="toHours(threshold.minutes)"
                      @input="
                        threshold.minutes = fromDHM(
                          toDays(threshold.minutes),
                          $event.target.value,
                          toMins(threshold.minutes),
                        )
                      "
                      class="form-input dhm-input"
                      placeholder="0"
                    />
                    <span class="dhm-label">时</span>
                  </div>
                  <div class="dhm-item">
                    <input
                      type="number"
                      min="0"
                      max="59"
                      :aria-label="`规则 ${index + 1} 分`"
                      :value="toMins(threshold.minutes)"
                      @input="
                        threshold.minutes = fromDHM(
                          toDays(threshold.minutes),
                          toHours(threshold.minutes),
                          $event.target.value,
                        )
                      "
                      class="form-input dhm-input"
                      placeholder="0"
                    />
                    <span class="dhm-label">分</span>
                  </div>
                </div>
                <span class="time-total"
                  >= {{ threshold.minutes }} 分钟（{{
                    (threshold.minutes / 60).toFixed(1)
                  }}
                  小时）</span
                >
              </div>

              <!-- 目标组 -->
              <div class="form-group">
                <label class="form-label">目标权限组</label>
                <input
                  v-if="groupsError"
                  v-model="threshold.targetGroup"
                  class="form-input"
                  :aria-label="`规则 ${index + 1} 目标权限组`"
                  placeholder="输入组名..."
                />
                <select
                  v-else
                  v-model="threshold.targetGroup"
                  :aria-label="`规则 ${index + 1} 目标权限组`"
                  class="form-select"
                >
                  <option value="" disabled>选择权限组...</option>
                  <option
                    v-if="
                      threshold.targetGroup &&
                      !groupList.includes(threshold.targetGroup)
                    "
                    :value="threshold.targetGroup"
                  >
                    {{ threshold.targetGroup }}
                  </option>
                  <option v-for="g in groupList" :key="g" :value="g">
                    {{ g }}
                  </option>
                </select>
              </div>

              <!-- 模式 -->
              <div class="form-group">
                <label class="form-label">提升模式</label>
                <select
                  v-model="threshold.mode"
                  :aria-label="`规则 ${index + 1} 提升模式`"
                  class="form-select"
                >
                  <option
                    v-for="opt in modeOptions"
                    :key="opt.value"
                    :value="opt.value"
                  >
                    {{ opt.label }}
                  </option>
                </select>
              </div>
            </div>
          </div>
        </div>

        <button class="btn-add" @click="addThreshold">＋ 添加阈值</button>
      </div>

      <!-- ===== 忽略组 ===== -->
      <div class="section-card">
        <div class="section-header">
          <h3>忽略组</h3>
        </div>
        <p class="section-desc">
          属于以下组的玩家将<strong>始终不会被自动提升</strong>。
        </p>
        <div class="ignore-list">
          <div
            v-for="(group, index) in config.ignoreGroups"
            :key="index"
            class="ignore-tag-wrapper"
          >
            <span class="ignore-tag">{{ group }}</span>
            <button
              class="ignore-remove"
              @click="removeIgnoreGroup(index)"
              :aria-label="`移除忽略组 ${group}`"
              title="移除此组"
            >
              <svg
                viewBox="0 0 16 16"
                width="12"
                height="12"
                aria-hidden="true"
              >
                <path
                  d="m4 4 8 8m0-8-8 8"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.8"
                  stroke-linecap="round"
                />
              </svg>
            </button>
          </div>
          <div class="ignore-add-row">
            <input
              v-model="newIgnoreGroup"
              aria-label="忽略组"
              class="form-input ignore-input"
              placeholder="输入组名..."
              @keydown.enter="addIgnoreGroup"
            />
            <button
              class="btn-add-ignore"
              aria-label="添加忽略组"
              @click="addIgnoreGroup"
              :disabled="!newIgnoreGroup.trim()"
            >
              ＋
            </button>
          </div>
        </div>
      </div>
    </div>

    <section
      v-if="push"
      class="section-card push-results"
      aria-label="下发结果"
    >
      <h3>下发结果</h3>
      <p v-if="push.ok">当前服已同步</p>
      <p v-else class="push-error">当前服未同步 · {{ push.error }}</p>
    </section>
    <p v-if="saveError" class="save-error" role="alert">
      {{ saveError }} <button @click="save">重试保存</button>
    </p>

    <!-- Toast -->
    <Transition name="toast">
      <div v-if="success" class="toast toast-success" role="status">
        <svg
          class="toast-icon"
          viewBox="0 0 20 20"
          fill="currentColor"
          width="18"
          height="18"
        >
          <path
            fill-rule="evenodd"
            d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z"
            clip-rule="evenodd"
          />
        </svg>
        <span>{{ success }}</span>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.promotion-page {
  padding: 20px;
  width: 100%;
}

.page-header {
  margin-bottom: 20px;
}

.page-header h2 {
  margin: 0;
  color: var(--text-primary);
  font-size: 1.5rem;
}

.page-desc {
  margin: 4px 0 0 0;
  color: var(--text-muted);
  font-size: 0.88rem;
}

.promotion-content {
  max-width: 800px;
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

.section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 4px;
}

.section-header h3 {
  margin: 0;
  color: var(--text-primary);
  font-size: 1.1rem;
  font-weight: 600;
}

.section-desc {
  margin: 4px 0 20px 0;
  color: var(--text-muted);
  font-size: 0.85rem;
}

.section-desc strong {
  color: var(--text-primary);
}

.badge {
  font-size: 0.78rem;
  padding: 2px 10px;
  border-radius: 12px;
  background: var(--accent-primary);
  color: white;
  font-weight: 500;
}

/* ===== 表单 ===== */
.form-row {
  display: flex;
  gap: 16px;
}

.form-group {
  flex: 1;
  margin-bottom: 12px;
}

.form-label {
  display: block;
  margin-bottom: 6px;
  color: var(--text-secondary);
  font-size: 0.85rem;
  font-weight: 500;
}

.form-select,
.form-input {
  width: 100%;
  padding: 10px 12px;
  background: var(--bg-tertiary);
  border: 2px solid var(--border-color);
  border-radius: var(--radius-md);
  color: var(--text-primary);
  font-size: 0.9rem;
  outline: none;
  transition: border-color 0.2s;
  box-sizing: border-box;
}

.form-select:focus,
.form-input:focus {
  border-color: var(--accent-primary);
}

.form-select:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.form-select option {
  background: var(--bg-card);
  color: var(--text-primary);
}

/* ===== Switch ===== */
.switch {
  position: relative;
  display: inline-block;
  width: 50px;
  height: 28px;
  min-height: 0;
  flex-shrink: 0;
}

.switch input {
  opacity: 0;
  position: absolute;
  width: 1px;
  height: 1px;
  min-height: 0;
  padding: 0;
  margin: 0;
}

.slider {
  position: absolute;
  cursor: pointer;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: var(--bg-tertiary);
  border: 2px solid var(--border-color);
  border-radius: 28px;
  transition: all 0.3s ease;
}

.slider::before {
  content: "";
  position: absolute;
  height: 18px;
  width: 18px;
  left: 3px;
  bottom: 3px;
  background: var(--text-muted);
  border-radius: 50%;
  transition: all 0.3s ease;
}

.switch input:checked + .slider {
  background: var(--accent-primary);
  border-color: var(--accent-primary);
}

.switch input:checked + .slider::before {
  transform: translateX(20px);
  background: white;
}

/* ===== 阈值列表 ===== */
.threshold-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-bottom: 16px;
}

.threshold-item {
  background: var(--bg-tertiary);
  border-radius: var(--radius-lg);
  padding: 16px;
  border: 1px solid var(--border-color);
}

.threshold-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}

.threshold-index {
  font-weight: 600;
  font-size: 0.85rem;
  color: var(--accent-primary);
}

.btn-remove {
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 50%;
  background: rgba(239, 68, 68, 0.15);
  color: #ef4444;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 0.75rem;
  transition: all 0.2s;
}

.btn-remove:hover {
  background: #ef4444;
  color: white;
}

.threshold-body {
  display: flex;
  flex-direction: column;
  gap: 0;
}

/* ===== 天/时/分 输入 ===== */
.time-group {
  margin-bottom: 8px;
}

.dhm-inputs {
  display: flex;
  gap: 8px;
  margin-bottom: 4px;
}

.dhm-item {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: 1;
}

.dhm-input {
  text-align: center;
  min-width: 0;
}

.dhm-label {
  color: var(--text-muted);
  font-size: 0.8rem;
  width: 20px;
}

.time-total {
  display: block;
  font-size: 0.78rem;
  color: var(--text-muted);
  margin-top: 2px;
}

/* ===== 添加按钮 ===== */
.btn-add {
  width: 100%;
  padding: 10px;
  border: 2px dashed var(--border-color);
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--text-muted);
  font-size: 0.9rem;
  cursor: pointer;
  transition: all 0.2s;
}

.btn-add:hover {
  border-color: var(--accent-primary);
  color: var(--accent-primary);
}

/* ===== 忽略组 ===== */
.ignore-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}

.ignore-tag-wrapper {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 4px 4px 12px;
  background: var(--bg-tertiary);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-md);
}

.ignore-tag {
  color: var(--text-primary);
  font-size: 0.85rem;
  font-weight: 500;
}

.ignore-remove {
  width: 20px;
  height: 20px;
  border: none;
  border-radius: 50%;
  background: rgba(239, 68, 68, 0.12);
  color: #ef4444;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 0.6rem;
  transition: all 0.2s;
  flex-shrink: 0;
}

.ignore-remove:hover {
  background: #ef4444;
  color: white;
}

.ignore-add-row {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.ignore-input {
  width: 130px;
  padding: 6px 10px !important;
  font-size: 0.82rem !important;
}

.btn-add-ignore {
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 50%;
  background: var(--accent-primary);
  color: white;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 0.9rem;
  font-weight: 600;
  transition: all 0.2s;
  flex-shrink: 0;
}

.btn-add-ignore:hover {
  opacity: 0.85;
}

.btn-add-ignore:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

/* ===== Toast ===== */
.toast {
  position: fixed;
  top: 20px;
  right: 24px;
  z-index: 9999;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 18px;
  border-radius: var(--radius-md, 8px);
  font-size: 0.88rem;
  font-weight: 500;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.15);
  pointer-events: none;
  max-width: 360px;
}

.toast-success {
  color: #065f46;
  background: #d1fae5;
  border: 1px solid #6ee7b7;
}

.toast-error {
  color: #991b1b;
  background: #fee2e2;
  border: 1px solid #fca5a5;
}

.toast-icon {
  flex-shrink: 0;
}

.toast-enter-active {
  transition: all 0.3s ease-out;
}
.toast-leave-active {
  transition: all 0.25s ease-in;
}
.toast-enter-from {
  opacity: 0;
  transform: translateX(40px);
}
.toast-leave-to {
  opacity: 0;
  transform: translateX(40px);
}
.promotion-page .switch {
  display: block;
  margin: 0;
}
.promotion-page .btn-remove,
.promotion-page .ignore-remove,
.promotion-page .btn-add-ignore {
  padding: 0;
  flex-shrink: 0;
}
.switch input:disabled + .slider {
  opacity: 0.5;
  cursor: not-allowed;
}
.switch input:focus-visible + .slider {
  outline: 2px solid var(--accent-primary);
  outline-offset: 3px;
}
.loading-state {
  padding: 24px;
  color: var(--text-muted);
}
.load-error,
.save-error,
.push-error {
  color: var(--danger);
}
.save-error,
.groups-warning,
.dependency-warning {
  margin: 0;
  padding: 12px;
  border: 1px solid currentColor;
  border-radius: var(--radius-md);
}
.groups-warning,
.dependency-warning {
  color: var(--warn);
}
.dependency-warning {
  margin-bottom: 16px;
}
.save-status {
  margin: 0;
  color: var(--text-muted);
}
.push-results {
  max-width: 800px;
  margin-top: 20px;
}
.save-error {
  max-width: 800px;
  margin-top: 16px;
}
.toast-success {
  background: var(--surface-solid);
  color: var(--ok);
  border-color: var(--ok);
}
.ignore-input {
  max-width: 100%;
}
@media (max-width: 600px) {
  .promotion-page {
    padding: 0;
  }
  .section-card {
    padding: 16px;
  }
  .form-row {
    flex-direction: column;
    gap: 0;
  }
  .dhm-inputs {
    gap: 6px;
  }
  .dhm-item {
    min-width: 0;
  }
  .toast {
    left: 16px;
    right: 16px;
    max-width: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .slider,
  .slider::before,
  .toast-enter-active,
  .toast-leave-active {
    transition: none;
  }
}
</style>
