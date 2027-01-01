<script setup>
import { fixedProgressOrder, getProgressImageUrl } from "../../components/plans/rules.js";
import { ref, onMounted, watch } from "vue";
import { useDirtyGuard, useHost } from "@tsweb/client";
import {
  getProjConfig,
  saveProjConfig,
  clearProjCache,
} from "../../api/antiCheatApi.js";
import { loadProjectileCatalog } from "../../api/projectileDataApi.js";
import ProjectileSearchDialog from "../../components/ProjectileSearchDialog.vue";
import SeedRuleList from "../../components/SeedRuleList.vue";
import { useSeedRules } from "../../utils/useSeedRules.js";
import BossRuleWorkspace from "../../components/BossRuleWorkspace.vue";
import RulePresetBar from "../../components/RulePresetBar.vue";
import { useRulePresets } from "../../utils/presets.js";
import SuccessModal from "../../components/SuccessModal.vue";
import LeaveConfirmModal from "../../components/LeaveConfirmModal.vue";
import Loading from "../../components/Loading.vue";
import ActivationNotice from "../../components/ActivationNotice.vue";
import { useActivation } from "../../utils/activation.js";
const host = useHost();
const activation = useActivation(host);
// 世界启动后必须让闸门重新放行，否则「等待激活」只能靠刷新整页解除。
const retryActivation = async () => {
  activation.reset();
  if (projConfigEdit.value && presets.ready) {
    // 重试连通性时保留当前预设和草稿，不以游戏服旧配置覆盖编辑器。
    try {
      await getProjConfig(host);
    } catch (error) {
      if (!activation.note(error)) projError.value = error.message;
    }
  } else {
    fetchProjConfig();
  }
};
const ruleWorkspace = ref(null);

const projConfig = ref(null);
const projConfigEdit = ref(null);
const projLoading = ref(false);
const projSaving = ref(false);
const projError = ref("");

// ── 保存成功模态 + 未保存离开拦截 ──
const showSaveSuccess = ref(false);
const showLeaveConfirm = ref(false);
let leaveNext = null;

const isDirty = () => {
  if (presets.dirty) return true;
  if (!projConfigEdit.value || !projConfig.value) return false;
  return (
    JSON.stringify(projConfigEdit.value) !== JSON.stringify(projConfig.value)
  );
};

useDirtyGuard(isDirty);

const cancelLeave = () => {
  showLeaveConfirm.value = false;
  leaveNext = null;
};

const confirmLeave = () => {
  showLeaveConfirm.value = false;
  const n = leaveNext;
  leaveNext = null;
  if (n) n();
};

// ── 弹幕数据（名称/图标）与可视化搜索 ──
const projData = ref({ list: [], dict: {} });
const projImageErrors = ref({});
const showProjSearch = ref(false);
const projSearchMulti = ref(false); // true=批量添加，false=单选替换
const projSearchProgress = ref(""); // 目标进度
const projSearchTargetIndex = ref(-1); // 单选替换的目标条目下标
const projSearchDefaultMethod = ref("log"); // 批量添加默认方案

const openProjSearch = (progress, index) => {
  projSearchMulti.value = false;
  projSearchProgress.value = progress;
  projSearchTargetIndex.value = index;
  showProjSearch.value = true;
};

const openProjBatchAdd = (progress) => {
  projSearchMulti.value = true;
  projSearchProgress.value = progress;
  projSearchTargetIndex.value = -1;
  projSearchDefaultMethod.value = "log";
  showProjSearch.value = true;
};

const handleProjSelect = (res) => {
  if (res && res.multi) {
    const progress = projSearchProgress.value;
    const items = res.items || [];
    if (progress && projConfigEdit.value) {
      if (!projConfigEdit.value.restrictionsMap[progress]) {
        projConfigEdit.value.restrictionsMap[progress] = [];
      }
      const target = projConfigEdit.value.restrictionsMap[progress];
      const existingIds = new Set(target.map((i) => String(i.id)));
      let added = 0;
      for (const it of items) {
        const id = it.id ?? 0;
        if (id === 0 || id === "" || existingIds.has(String(id))) continue;
        target.push({ id, method: res.method ?? "log", banDurationMinutes: res.banDurationMinutes ?? 0 });
        existingIds.add(String(id));
        added++;
      }
    }
    return;
  }
  const progress = projSearchProgress.value;
  const index = projSearchTargetIndex.value;
  if (
    progress &&
    index >= 0 &&
    projConfigEdit.value?.restrictionsMap[progress]?.[index]
  ) {
    projConfigEdit.value.restrictionsMap[progress][index].id = res.id;
  }
  // 弹窗内部播放成功动画后自行 emit close
};

const projEnglishById = (id) => {
  if (id === undefined || id === null || id === "") return "";
  return projData.value.dict[String(id)]?.english || "";
};

const getProjImageById = (id) => {
  if (id === undefined || id === null || id === "") return "";
  const err = projImageErrors.value[id] || 0;
  if (err >= 3) return "";
  if (err === 0) {
    return `/plugins/data-projectiles/client/img/proj/proj_${id}.png`;
  }
  const en = projEnglishById(id);
  if (en)
    return `https://terraria.wiki.gg/images/${en.replace(/\s+/g, "_")}.${err === 1 ? "png" : "gif"}`;
  return "";
};

const handleProjImageError = (id) => {
  projImageErrors.value = {
    ...projImageErrors.value,
    [id]: (projImageErrors.value[id] || 0) + 1,
  };
};

const initProjData = async () => {
  projData.value = await loadProjectileCatalog();
};

const quickCommands = [
  { label: '/banp "{playername}" "违规使用{projid}"', desc: "封禁玩家" },
  { label: '/kick "{playername}" "违规使用{projid}"', desc: "踢出玩家" },
  { label: '/bc "{playername}违规使用{projid}"', desc: "广播公告" },
];

const mapProjConfigToFrontend = (config) => {
  if (!config) return null;

  const restrictionsMap = {};
  const restrictions = config["限制列表"] ?? config.restrictions ?? [];
  restrictions.forEach((r) => {
    const progress = r["进度"] ?? r.progress;
    (restrictionsMap[progress] ??= []).push(...(r["限制弹幕"] ?? r.projectiles ?? []).map(
      (p) => ({
        id: p.id ?? 0,
        method: p.method ?? "log",
        banDurationMinutes: p.banDurationMinutes ?? 0,
      }),
    ));
  });

  for (const progress of fixedProgressOrder) restrictionsMap[progress] ??= [];

  return {
    enabled: config["启用"] ?? config.enabled ?? true,
    restrictionsMap,
  };
};

const mapProjConfigToBackend = (config) => {
  if (!config) return null;

  const restrictionsList = [];
  for (const progress of new Set([...fixedProgressOrder, ...Object.keys(config.restrictionsMap)])) {
    const projectiles = config.restrictionsMap[progress] || [];
    if (projectiles.length > 0) {
      restrictionsList.push({
        进度: progress,
        限制弹幕: projectiles.map((p) => ({
          id: p.id ?? 0,
          method: p.method ?? "log",
          ...(p.method === "ban" ? { banDurationMinutes: p.banDurationMinutes ?? 0 } : {}),
        })),
      });
    }
  }

  return {
    启用: config.enabled ?? true,
    限制列表: restrictionsList,
  };
};

const presets = useRulePresets(
  host,
  "proj",
  projConfigEdit,
  projConfig,
  mapProjConfigToFrontend,
  mapProjConfigToBackend,
);
const { report, refresh } = useSeedRules(host, "proj", () => presets.ready && !!projConfigEdit.value);
async function createPreset(payload, done) {
  if (
    payload.source === "copy" &&
    (payload.sourceId === undefined || payload.sourceId === presets.selectedId)
  ) {
    const error = await ruleWorkspace.value.validate();
    if (error) {
      presets.error = error;
      done(false);
      return;
    }
  }
  done(await presets.create(payload));
}
function selectPreset(id) {
  presets.select(id);
  projError.value = "";
  showProjSearch.value = false;
}
let loadSequence = 0;
watch(
  () => host.state.serverId,
  () => {
    presets.reset();
    projConfig.value = projConfigEdit.value = null;
    projSaving.value = false;
    showSaveSuccess.value = false;
    fetchProjConfig();
  },
);

const fetchProjConfig = async () => {
  const sequence = ++loadSequence;
  const serverId = host.state.serverId;
  projLoading.value = true;
  projError.value = "";

  try {
    const config = await getProjConfig(host);
    if (sequence !== loadSequence || serverId !== host.state.serverId) return;
    if (config) {
      const mappedConfig = mapProjConfigToFrontend(config);
      projConfig.value = mappedConfig;
      projConfigEdit.value = JSON.parse(JSON.stringify(mappedConfig));
    }
    await presets.load();
  } catch (err) {
    if (sequence !== loadSequence || serverId !== host.state.serverId) return;
    if (!activation.note(err)) projError.value = err.message;
  }

  if (sequence === loadSequence) projLoading.value = false;
};

const handleSaveProjConfig = async () => {
  if (projSaving.value || presets.busy || !presets.ready) return;
  projError.value = await ruleWorkspace.value.validate();
  if (projError.value || projSaving.value) return;
  const snapshot = JSON.parse(JSON.stringify(projConfigEdit.value));
  projSaving.value = true;
  projError.value = "";
  const serverId = host.state.serverId;

  try {
    const success = await presets.save(snapshot, async (config) => {
      const latestConfig = await getProjConfig(host);
      if (serverId !== host.state.serverId)
        throw new Error("服务器已切换，已取消保存");
      return saveProjConfig({ ...latestConfig, ...config }, host);
    });
    if (serverId !== host.state.serverId) return;
    if (success) {
      clearProjCache();
      refresh();
      showSaveSuccess.value = true;
    } else {
      projError.value = "保存失败";
    }
  } catch (err) {
    if (serverId !== host.state.serverId) return;
    if (!activation.note(err)) projError.value = err.message;
  }

  if (serverId === host.state.serverId) projSaving.value = false;
};

const removeProjectile = (progress, index) => {
  if (!projConfigEdit.value || !projConfigEdit.value.restrictionsMap[progress])
    return;
  projConfigEdit.value.restrictionsMap[progress].splice(index, 1);
};

onMounted(() => {
  fetchProjConfig();
  initProjData();
});

// 检测开关属于所选配置草稿，统一在保存时下发，避免启用时覆盖预设。
</script>

<template>
  <div class="proj-restrict-view">
    <div class="page-header">
      <h2>弹幕限制配置</h2>
      <SeedRuleList
        projectile
        :key="host.state.serverId"
        :report="report"
        :dict="projData.dict"
        :sprite="getProjImageById"
      />
    </div>

    <div class="section">
      <ActivationNotice
        v-if="activation.pending.value"
        :message="activation.message"
        @retry="retryActivation"
      />
      <p v-if="projError && !projConfigEdit" class="error-message" role="alert">
        {{ projError }}<button @click="fetchProjConfig">重试</button>
      </p>
      <Loading v-if="projLoading" text="加载中..." />

      <div v-else-if="projConfigEdit" class="config-content">
        <div class="config-controls">
          <RulePresetBar
            :key="host.state.serverId"
            :manager="presets"
            kind="proj"
            :disabled="projSaving"
            @select="selectPreset"
            @create="createPreset"
          />
          <section class="rule-settings" aria-label="检测设置">
            <h3 class="settings-title">检测设置</h3>
            <div class="config-header">
              <div class="config-row">
                <label for="proj-detection-enabled">启用检测</label>
                <label class="toggle">
                  <input
                    type="checkbox"
                    id="proj-detection-enabled"
                    aria-label="启用检测"
                    role="switch"
                    v-model="projConfigEdit.enabled"
                  />
                  <span class="slider"></span>
                </label>
              </div>
            </div>
          </section>
        </div>
        <BossRuleWorkspace
          ref="ruleWorkspace"
          :config="projConfigEdit"
          :saved="projConfig"
          :dirty="isDirty()"
          save-scope="仅保存并应用当前所选配置"
          :progresses="fixedProgressOrder"
          kind="proj"
          :boss-image="getProgressImageUrl"
          :catalog="projData.dict"
          :rule-image="getProjImageById"
          :templates="quickCommands"
          @add="openProjBatchAdd"
          @search="openProjSearch"
          @remove="removeProjectile"
          @image-error="handleProjImageError"
        >
          <template #actions>
            <button
              @click="handleSaveProjConfig"
              :disabled="projSaving || presets.busy || !presets.ready"
              class="save-btn"
            >
              <svg
                v-if="projSaving"
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                class="spinner"
              >
                <circle cx="12" cy="12" r="10"></circle>
              </svg>
              {{
                projSaving
                  ? "保存中..."
                  : presets.selectionPending
                    ? "保存并应用配置"
                    : "保存配置"
              }}
            </button>
          </template>
          <template #error
            ><div v-if="projError" class="error-message" role="alert">
              {{ projError }}
            </div></template
          >
        </BossRuleWorkspace>
      </div>
    </div>

    <ProjectileSearchDialog
      :show="showProjSearch"
      :multi="projSearchMulti"
      :plan="projSearchMulti"
      :default-method="projSearchDefaultMethod"
      @select="handleProjSelect"
      @close="showProjSearch = false"
    />

    <SuccessModal
      :show="showSaveSuccess"
      text="保存成功"
      @close="showSaveSuccess = false"
    />
    <LeaveConfirmModal
      :show="showLeaveConfirm"
      @cancel="cancelLeave"
      @leave="confirmLeave"
    />
  </div>
</template>

<style scoped>
.proj-restrict-view {
  padding: 0;
  width: 100%;
  --color-ban: #ef4444;
  --color-kick: #f97316;
  --color-log: #eab308;
  --color-custom: #8b5cf6;
}

.page-header {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 14px;
  margin-bottom: 14px;
}

.page-header h2 {
  margin: 0;
  color: var(--text-primary);
  font-size: 18px;
  line-height: 32px;
}

.section {
  background: var(--bg-card);
  border-radius: var(--radius-xl);
  padding: 16px;
  box-shadow: var(--shadow-md);
  border: 1px solid var(--border-light);
}

.config-header {
  display: flex;
  gap: 32px;
  margin-bottom: 24px;
  padding: 16px 20px;
  background: rgba(99, 102, 241, 0.05);
  border-radius: 12px;
}

.config-row {
  display: flex;
  align-items: center;
  gap: 12px;
}

.config-row label {
  color: var(--text-secondary);
  font-weight: 500;
}

.toggle {
  position: relative;
  display: inline-block;
  width: 48px;
  height: 26px;
}

.toggle input {
  opacity: 0;
  width: 0;
  height: 0;
}

.toggle .slider {
  position: absolute;
  cursor: pointer;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background-color: var(--border-light);
  transition: 0.3s;
  border-radius: 26px;
}

.toggle .slider:before {
  position: absolute;
  content: "";
  height: 20px;
  width: 20px;
  left: 3px;
  bottom: 3px;
  background-color: white;
  transition: 0.3s;
  border-radius: 50%;
}

.toggle input:checked + .slider {
  background-color: var(--accent-primary);
}

.toggle input:checked + .slider:before {
  transform: translateX(22px);
}

.error-message {
  padding: 12px 16px;
  background: rgba(239, 68, 68, 0.1);
  color: var(--accent-error);
  border-radius: 8px;
  margin-top: 16px;
}

.enable-msg {
  padding: 8px 14px;
  border-radius: 8px;
  font-size: 0.85rem;
  align-self: center;
}

.enable-msg-success {
  background: rgba(34, 197, 94, 0.1);
  color: #22c55e;
}

.enable-msg-error {
  background: rgba(239, 68, 68, 0.1);
  color: var(--accent-error);
}

.enable-msg-info {
  background: rgba(99, 102, 241, 0.1);
  color: var(--accent-primary);
}

.save-btn {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 28px;
  background: linear-gradient(135deg, var(--accent-primary), #4f46e5);
  color: white;
  border: none;
  border-radius: 10px;
  cursor: pointer;
  font-size: 0.95rem;
  font-weight: 500;
  transition: all 0.25s ease;
}

.save-btn:hover:not(:disabled) {
  transform: translateY(-2px);
  box-shadow: 0 6px 16px rgba(99, 102, 241, 0.4);
}

.save-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.save-btn .spinner {
  animation: spin 1s linear infinite;
}

@keyframes spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}
@media (max-width: 760px) {
  .proj-restrict-view {
    padding: 0;
  }
  .section {
    padding: 14px;
    border-radius: 12px;
  }
  .config-header {
    padding: 12px;
    gap: 16px;
  }
}

/* Keep the selected Boss workspace and save controls in view. */
.proj-restrict-view {
  box-sizing: border-box;
  min-width: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
}
.page-header {
  flex-shrink: 0;
}
.section {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}
.config-content {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}
.config-controls {
  flex: 0 1 auto;
  min-height: 100px;
  overflow-y: auto;
  overscroll-behavior: contain;
  margin-bottom: 14px;
}
.config-controls > .preset-bar {
  margin-bottom: 12px;
}
.config-controls > .rule-settings {
  margin-bottom: 0;
}
.config-content > .boss-rule-workspace {
  flex: 1 0 300px;
  height: auto;
  min-height: 300px;
}
.rule-settings {
  flex-shrink: 0;
  margin-bottom: 14px;
  padding: 12px 14px;
  border: 1px solid var(--border-light);
  border-radius: 12px;
  background: var(--bg-primary);
}
.settings-title {
  margin: 0 0 10px;
  color: var(--text-primary);
  font-size: 12px;
  font-weight: 600;
}
.rule-settings .config-header {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 8px 16px;
  margin: 0;
  padding: 0;
  background: transparent;
}
.rule-settings .config-row {
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}
.rule-settings .config-row label {
  margin-bottom: 0;
}
.rule-settings .config-row > label:not(.toggle) {
  min-width: 0;
  font-size: 12px;
  line-height: 1.4;
}
.rule-settings .toggle {
  flex-shrink: 0;
  width: 38px;
  height: 22px;
}
.rule-settings .toggle .slider:before {
  width: 16px;
  height: 16px;
}
.rule-settings .toggle input:checked + .slider:before {
  transform: translateX(16px);
}
.rule-settings .interval-input {
  min-width: 0;
  width: 60px;
  min-height: 28px;
  height: 28px;
  padding: 5px 7px;
  font-size: 12px;
}
.rule-settings .enable-msg {
  grid-column: 1 / -1;
}
.rule-settings .scan-section {
  margin: 12px 0 0;
  padding: 10px 0 0;
  border: 0;
  border-top: 1px solid var(--border-light);
  background: transparent;
  border-radius: 0;
}
.rule-settings .scan-toolbar {
  gap: 8px;
}
.rule-settings .scan-toolbar button {
  padding: 7px 10px;
  font-size: 11px;
}
.rule-settings .search-hint-badge {
  font-size: 10px;
}
.rule-settings .scan-result {
  max-height: 120px;
  overflow-y: auto;
}
@media (max-width: 1100px) {
  .rule-settings .config-header {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
@media (max-width: 760px) {
  .rule-settings {
    padding: 10px;
  }
  .rule-settings .config-header {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px 14px;
  }
  .rule-settings .config-row > label:not(.toggle) {
    font-size: 11px;
  }
  .rule-settings .interval-input {
    width: 50px;
  }
  .rule-settings .search-hint-badge {
    display: none;
  }
  .rule-settings .scan-toolbar {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .rule-settings .scan-toolbar button {
    gap: 5px;
    justify-content: center;
    padding: 7px 8px;
    min-width: 0;
  }
}
.rule-settings .config-header {
  grid-template-columns: minmax(0, 190px);
}
@media (max-width: 600px) {
  .proj-restrict-view {
    padding: 8px;
  }
  .section {
    padding: 8px;
  }
  .save-btn {
    padding: 9px 14px;
    font-size: 12px;
  }
}
.proj-restrict-view :deep(*) {
  scrollbar-width: thin;
  scrollbar-color: color-mix(
      in srgb,
      var(--accent-primary) 45%,
      var(--text-muted)
    )
    transparent;
}
@supports selector(::-webkit-scrollbar) {
  .proj-restrict-view :deep(*) {
    scrollbar-width: auto;
    scrollbar-color: auto;
  }
  .proj-restrict-view :deep(*::-webkit-scrollbar) {
    width: 8px;
    height: 8px;
  }
  .proj-restrict-view :deep(*::-webkit-scrollbar-track) {
    background: transparent;
  }
  .proj-restrict-view :deep(*::-webkit-scrollbar-thumb) {
    border: 2px solid transparent;
    border-radius: 20px;
    background: color-mix(
      in srgb,
      var(--accent-primary) 45%,
      var(--text-muted)
    );
    background-clip: padding-box;
  }
  .proj-restrict-view :deep(*::-webkit-scrollbar-thumb:hover) {
    background-color: var(--accent-primary);
  }
  .proj-restrict-view :deep(*::-webkit-scrollbar-corner) {
    background: transparent;
  }
}
</style>
