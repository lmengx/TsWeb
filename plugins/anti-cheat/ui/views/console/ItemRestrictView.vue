<script setup>
import { fixedProgressOrder, getProgressImageUrl } from "../../components/plans/rules.js";
import { ref, onMounted, onUnmounted, watch } from "vue";
import { useDirtyGuard, useHost } from "@tsweb/client";
import { useRouter } from "vue-router";
const host = useHost();
const router = useRouter();
import ItemSearchDialog from "../../components/ItemSearchDialog.vue";
import BossRuleWorkspace from "../../components/BossRuleWorkspace.vue";
import RulePresetBar from "../../components/RulePresetBar.vue";
import { useRulePresets } from "../../utils/presets.js";
import SuccessModal from "../../components/SuccessModal.vue";
import LeaveConfirmModal from "../../components/LeaveConfirmModal.vue";
import {
  getItemConfig,
  saveItemConfig,
  clearItemCache,
  scanItems,
  scanItemById,
} from "../../api/antiCheatApi.js";
import { loadItemData } from "../../api/itemDataApi.js";
import Loading from "../../components/Loading.vue";
import ActivationNotice from "../../components/ActivationNotice.vue";
import { useActivation } from "../../utils/activation.js";
const activation = useActivation(host);
// 世界启动后必须让闸门重新放行，否则「等待激活」只能靠刷新整页解除。
const retryActivation = async () => {
  activation.reset();
  if (itemConfigEdit.value && presets.ready) {
    // 重试连通性时保留当前预设和草稿，不以游戏服旧配置覆盖编辑器。
    try {
      await getItemConfig();
    } catch (error) {
      if (!activation.note(error)) itemError.value = error.message;
    }
  } else {
    fetchItemConfig();
  }
};
const ruleWorkspace = ref(null);

const itemConfig = ref(null);
const itemConfigEdit = ref(null);
const itemLoading = ref(false);
const itemSaving = ref(false);
const itemError = ref("");
const itemData = ref({ list: [], dict: {} });
const imageErrorIds = ref(new Set());

// ── 保存成功模态 + 未保存离开拦截 ──
const showSaveSuccess = ref(false);
const showLeaveConfirm = ref(false);
let leaveNext = null;

const isDirty = () => {
  if (presets.dirty) return true;
  if (!itemConfigEdit.value || !itemConfig.value) return false;
  return (
    JSON.stringify(itemConfigEdit.value) !== JSON.stringify(itemConfig.value)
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

// 物品搜索对话框
const showItemSearch = ref(false);
const itemSearchTargetIndex = ref(-1);
const itemSearchMode = ref("restrict");
const itemSearchProgress = ref("");
// 批量添加：目标进度 + 多选方案面板
const batchAddProgress = ref("");

const openItemSearch = (progress, index) => {
  itemSearchMode.value = "restrict";
  itemSearchProgress.value = progress;
  itemSearchTargetIndex.value = index;
  showItemSearch.value = true;
};

// 批量添加入口：打开多选 + 方案面板对话框
const openBatchAdd = (progress) => {
  itemSearchMode.value = "restrict";
  batchAddProgress.value = progress;
  itemSearchTargetIndex.value = -1;
  showItemSearch.value = true;
};

const openScanSearch = () => {
  itemSearchMode.value = "scan";
  showItemSearch.value = true;
};

const handleItemSelect = (res) => {
  // 批量添加（multi + plan）：把选中物品按方案批量写入目标进度
  if (res && res.multi) {
    const progress = batchAddProgress.value;
    const items = res.items || [];
    if (progress && itemConfigEdit.value) {
      if (!itemConfigEdit.value.restrictionsMap[progress]) {
        itemConfigEdit.value.restrictionsMap[progress] = [];
      }
      const target = itemConfigEdit.value.restrictionsMap[progress];
      const existingIds = new Set(target.map((i) => i.id));
      let added = 0;
      for (const it of items) {
        const id = it.id ?? 0;
        if (!id || existingIds.has(id)) continue;
        target.push({ id, stack: res.stack ?? 1, method: res.method ?? "log", banDurationMinutes: res.banDurationMinutes ?? 0 });
        existingIds.add(id);
        added++;
      }
    }
    // 弹窗内部播放成功动画后自行 emit close
    return;
  }
  if (itemSearchMode.value === "scan") {
    scanHoldersScope.value = "online";
    handleScanHolders(res.id, res.chinese || res.english || res.id);
    return;
  }
  const progress = itemSearchProgress.value;
  const index = itemSearchTargetIndex.value;
  if (
    progress &&
    index >= 0 &&
    itemConfigEdit.value?.restrictionsMap[progress]?.[index]
  ) {
    itemConfigEdit.value.restrictionsMap[progress][index].id = res.id;
  }
  // 弹窗内部播放成功动画后自行 emit close
};

const handleScanBack = () => {
  closeScanHolders();
};

// 按物品ID扫描持有者
const scanHoldersLoading = ref(false);
const scanHoldersResults = ref(null);
const scanHoldersError = ref("");
const scanHoldersScope = ref("online");
const scanHoldersItem = ref(null);
let holderSearchSequence = 0;

const handleScanHolders = async (itemId, itemName) => {
  const sequence = ++holderSearchSequence;
  scanHoldersItem.value = { itemId, itemName };
  const scope = scanHoldersScope.value;
  scanHoldersLoading.value = true;
  scanHoldersError.value = "";
  scanHoldersResults.value = null;

  try {
    const result = await scanItemById(itemId, scope);
    if (sequence !== holderSearchSequence) return;
    if (result.status === 500 || result.status === "500" || result.error) {
      scanHoldersError.value = result.error || "扫描失败";
    } else {
      scanHoldersResults.value = { ...result, itemName, itemId, scope };
    }
  } catch (err) {
    if (sequence !== holderSearchSequence) return;
    scanHoldersError.value = err.message;
  }

  scanHoldersLoading.value = false;
};

const closeScanHolders = () => {
  holderSearchSequence++;
  scanHoldersLoading.value = false;
  scanHoldersItem.value = null;
  scanHoldersResults.value = null;
  scanHoldersError.value = "";
};
const searchHolders = (scope) => {
  if (scanHoldersLoading.value || !scanHoldersItem.value) return;
  scanHoldersScope.value = scope;
  handleScanHolders(
    scanHoldersItem.value.itemId,
    scanHoldersItem.value.itemName,
  );
};
const closeItemSearch = () => {
  showItemSearch.value = false;
  closeScanHolders();
};
watch(() => host.state.serverId, closeItemSearch, { flush: "sync" });
onUnmounted(closeScanHolders);
const openPlayer = (username, event) => {
  if (
    event.button !== 0 ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.altKey
  )
    return;
  event.preventDefault();
  router.push("/s/players/" + encodeURIComponent(username));
};

const scanLoading = ref(false);
const scanResult = ref(null);
const scanError = ref("");

const quickCommands = [
  { label: '/banp "{playername}" "违规使用{itemname}"', desc: "封禁玩家" },
  { label: '/kick "{playername}" "违规使用{itemname}"', desc: "踢出玩家" },
  { label: '/bc "{playername}违规使用{itemtag}"', desc: "广播公告" },
  { label: "/remove {playername} {itemid}", desc: "清除物品" },
];

const getWikiImageUrl = (itemId) => {
  const itemInfo = getItemInfo(itemId);
  if (!itemInfo || !itemInfo.english) return null;
  const name = itemInfo.english.replace(/\s+/g, "_");
  return `https://terraria.wiki.gg/images/${name}.png`;
};

const getItemIconUrl = (itemId) => {
  if (imageErrorIds.value.has(itemId)) {
    const wikiUrl = getWikiImageUrl(itemId);
    if (wikiUrl) return wikiUrl;
  }
  return `/plugins/data-items/client/img/img/Item_${itemId}.png`;
};

const handleItemImageError = (itemId) => {
  imageErrorIds.value.add(itemId);
};

const getItemInfo = (itemId) => {
  return itemData.value.list.find((i) => i.id === itemId);
};

const mapItemConfigToFrontend = (config) => {
  if (!config) return null;

  const restrictionsMap = {};
  const restrictions = config["限制列表"] ?? config.restrictions ?? [];
  restrictions.forEach((r) => {
    const progress = r["进度"] ?? r.progress;
    restrictionsMap[progress] = (r["限制物品"] ?? r.items ?? []).map((i) => ({
      id: i.id ?? i.ID ?? 0,
      stack: i.stack ?? i.Stack ?? 1,
      method: i.method ?? "log",
      banDurationMinutes: i.banDurationMinutes ?? 0,
    }));
  });

  for (const progress of fixedProgressOrder) restrictionsMap[progress] ??= [];

  return {
    enabled: config["启用"] ?? config.enabled ?? true,
    autoScan: config["自动扫描"] ?? config.autoScan ?? true,
    reviewHeldItems:
      config["实时审查手持物品"] ?? config.reviewHeldItems ?? false,
    checkChestItems: config["检测存箱"] ?? config.checkChestItems ?? true,
    checkDroppedItems: config["检测丢弃"] ?? config.checkDroppedItems ?? true,
    autoScanInterval: config["扫描间隔"] ?? config.autoScanInterval ?? 600,
    confiscateItems: config["没收违禁物品"] ?? config.confiscateItems ?? false,
    restrictionsMap,
  };
};

const mapItemConfigToBackend = (config) => {
  if (!config) return null;

  const restrictionsList = [];
  for (const progress of fixedProgressOrder) {
    const items = config.restrictionsMap[progress] || [];
    if (items.length > 0) {
      restrictionsList.push({
        进度: progress,
        限制物品: items.map((i) => ({
          id: i.id ?? 0,
          stack: i.stack ?? 1,
          method: i.method ?? "log",
          ...(i.method === "ban" ? { banDurationMinutes: i.banDurationMinutes ?? 0 } : {}),
        })),
      });
    }
  }

  return {
    启用: config.enabled ?? true,
    自动扫描: config.autoScan ?? true,
    实时审查手持物品: config.reviewHeldItems ?? false,
    检测存箱: config.checkChestItems ?? true,
    检测丢弃: config.checkDroppedItems ?? true,
    扫描间隔: config.autoScanInterval ?? 600,
    没收违禁物品: config.confiscateItems ?? false,
    限制列表: restrictionsList,
  };
};

const presets = useRulePresets(
  host,
  "item",
  itemConfigEdit,
  itemConfig,
  mapItemConfigToFrontend,
  mapItemConfigToBackend,
);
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
  itemError.value = "";
  closeItemSearch();
}
let loadSequence = 0;
watch(
  () => host.state.serverId,
  () => {
    presets.reset();
    itemConfig.value = itemConfigEdit.value = null;
    itemSaving.value = false;
    showSaveSuccess.value = false;
    fetchItemConfig();
  },
);

const fetchItemConfig = async () => {
  const sequence = ++loadSequence;
  const serverId = host.state.serverId;
  itemLoading.value = true;
  itemError.value = "";

  try {
    const [config, items] = await Promise.all([
      getItemConfig(),
      loadItemData(),
    ]);
    if (sequence !== loadSequence || serverId !== host.state.serverId) return;
    itemData.value = items;
    if (config) {
      const mappedConfig = mapItemConfigToFrontend(config);
      itemConfig.value = mappedConfig;
      itemConfigEdit.value = JSON.parse(JSON.stringify(mappedConfig));
    }
    await presets.load();
  } catch (err) {
    if (sequence !== loadSequence || serverId !== host.state.serverId) return;
    if (!activation.note(err)) itemError.value = err.message;
  }

  if (sequence === loadSequence) itemLoading.value = false;
};

const handleSaveItemConfig = async () => {
  if (itemSaving.value || presets.busy || !presets.ready) return;
  itemError.value = await ruleWorkspace.value.validate();
  if (itemError.value || itemSaving.value) return;
  const snapshot = JSON.parse(JSON.stringify(itemConfigEdit.value));
  itemSaving.value = true;
  itemError.value = "";
  const serverId = host.state.serverId;

  try {
    const success = await presets.save(snapshot, saveItemConfig);
    if (serverId !== host.state.serverId) return;
    if (success) {
      clearItemCache();
      showSaveSuccess.value = true;
    } else {
      itemError.value = "保存失败";
    }
  } catch (err) {
    if (serverId !== host.state.serverId) return;
    if (!activation.note(err)) itemError.value = err.message;
  }

  if (serverId === host.state.serverId) itemSaving.value = false;
};

const removeRestrictionItem = (progress, index) => {
  if (!itemConfigEdit.value || !itemConfigEdit.value.restrictionsMap[progress])
    return;
  itemConfigEdit.value.restrictionsMap[progress].splice(index, 1);
};

const handleScanItems = async () => {
  scanLoading.value = true;
  scanError.value = "";
  scanResult.value = null;

  try {
    const result = await scanItems();

    if (result.status === 500 || result.status === "500" || result.error) {
      scanError.value = result.error || "扫描失败";
    } else {
      scanResult.value = result;
    }
  } catch (err) {
    if (!activation.note(err)) scanError.value = err.message;
  }

  scanLoading.value = false;
};

const getPlayerItemName = (itemId) => {
  const itemInfo = getItemInfo(itemId);
  return itemInfo ? itemInfo.chinese || itemInfo.name : `物品ID: ${itemId}`;
};

onMounted(() => {
  fetchItemConfig();
});

// 检测开关属于所选配置草稿，统一在保存时下发，避免启用时覆盖预设。
</script>

<template>
  <div class="proj-restrict-view">
    <div class="page-header">
      <h2>物品限制配置</h2>
      <p class="page-desc">配置不同游戏进度下的物品限制规则</p>
    </div>

    <div class="section">
      <ActivationNotice
        v-if="activation.pending.value"
        :message="activation.message"
        @retry="retryActivation"
      />
      <p v-if="itemError && !itemConfigEdit" class="error-message" role="alert">
        {{ itemError }}<button @click="fetchItemConfig">重试</button>
      </p>
      <Loading v-if="itemLoading" text="加载中..." />

      <div v-else-if="itemConfigEdit" class="config-content">
        <div class="config-controls">
          <RulePresetBar
            :key="host.state.serverId"
            :manager="presets"
            kind="item"
            :disabled="itemSaving"
            @select="selectPreset"
            @create="createPreset"
          />
          <section class="rule-settings" aria-label="检测设置">
            <h3 class="settings-title">检测设置</h3>
            <div class="config-header">
              <div class="config-row">
                <label for="item-detection-enabled">启用检测</label>
                <label class="toggle">
                  <input
                    type="checkbox"
                    id="item-detection-enabled"
                    aria-label="启用检测"
                    role="switch"
                    v-model="itemConfigEdit.enabled"
                  />
                  <span class="slider"></span>
                </label>
              </div>

              <div class="config-row">
                <label
                  for="review-held-items"
                  title="开启检测后，实时检查当前手持物品，并按现有物品规则处理。"
                  >检测手持</label
                >
                <label class="toggle">
                  <input
                    id="review-held-items"
                    type="checkbox"
                    v-model="itemConfigEdit.reviewHeldItems"
                  />
                  <span class="slider"></span>
                </label>
              </div>

              <div class="config-row">
                <label for="item-auto-scan">自动扫描</label>
                <label class="toggle">
                  <input
                    type="checkbox"
                    id="item-auto-scan"
                    v-model="itemConfigEdit.autoScan"
                  />
                  <span class="slider"></span>
                </label>
              </div>

              <div class="config-row">
                <label
                  for="item-confiscate-items"
                  title="开启后，扫描检测到违禁物品时直接移除（整格清空），并继续按原处理方式执行"
                  >没收违禁品</label
                >
                <label class="toggle">
                  <input
                    type="checkbox"
                    id="item-confiscate-items"
                    v-model="itemConfigEdit.confiscateItems"
                  />
                  <span class="slider"></span>
                </label>
              </div>

              <div class="config-row">
                <label for="item-scan-interval">扫描间隔（秒）</label>
                <input
                  type="number"
                  id="item-scan-interval"
                  v-model.number="itemConfigEdit.autoScanInterval"
                  min="1"
                  max="3600"
                  step="1"
                  class="interval-input"
                />
              </div>
            </div>
            <div class="scan-section">
              <div class="scan-toolbar">
                <button @click="openScanSearch" class="scan-search-btn">
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                  >
                    <circle cx="11" cy="11" r="8"></circle>
                    <path d="M21 21l-4.35-4.35"></path>
                    <path d="M11 8v6M8 11h6"></path>
                  </svg>
                  <span>搜索指定物品</span>
                  <span class="search-hint-badge">按物品查持有者</span>
                </button>
                <button
                  @click="handleScanItems"
                  :disabled="scanLoading"
                  class="scan-all-btn"
                >
                  <svg
                    v-if="scanLoading"
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    class="spinner"
                  >
                    <circle cx="12" cy="12" r="10"></circle>
                  </svg>
                  <svg
                    v-else
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                  >
                    <path
                      d="M21 12a9 9 0 01-9 9m9-9a9 9 0 00-9-9m9 9H3m9 9a9 9 0 01-9-9m9 9c1.657 0 3-4.03 3-9s-1.343-9-3-9m0 18c-1.657 0-3-4.03-3-9s1.343-9 3-9"
                    ></path>
                  </svg>
                  <span>{{ scanLoading ? "扫描中..." : "扫描在线玩家" }}</span>
                </button>
              </div>

              <div v-if="scanResult" class="scan-result">
                <h4>扫描结果</h4>
                <div
                  v-if="scanResult.scannedPlayers !== undefined"
                  class="scan-summary"
                >
                  扫描 {{ scanResult.scannedPlayers }} 名在线玩家，发现
                  {{ scanResult.violationCount || 0 }} 条违规，耗时
                  {{ scanResult.durationMs }}ms
                </div>
                <div v-if="scanResult.players && scanResult.players.length > 0">
                  <div
                    v-for="player in scanResult.players"
                    :key="player.name"
                    class="player-scan"
                  >
                    <a
                      class="player-name"
                      :href="
                        '#/s/players/' +
                        encodeURIComponent(player.accountName || player.name)
                      "
                      @click="
                        openPlayer(player.accountName || player.name, $event)
                      "
                      >{{ player.name }}</a
                    >
                    <div
                      v-if="player.items && player.items.length > 0"
                      class="player-items"
                    >
                      <div
                        v-for="item in player.items"
                        :key="item.id"
                        class="scan-item"
                      >
                        <img
                          :src="getItemIconUrl(item.id)"
                          :alt="getPlayerItemName(item.id)"
                          class="scan-item-icon"
                        />
                        <span class="scan-item-info"
                          >{{ getPlayerItemName(item.id) }} x{{
                            item.stack
                          }}</span
                        >
                      </div>
                    </div>
                    <div v-else class="no-violation">未发现违规物品</div>
                  </div>
                </div>
                <div v-else class="no-players">未发现违规物品</div>
              </div>

              <div v-if="scanError" class="scan-error">{{ scanError }}</div>
            </div>
          </section>
        </div>
        <BossRuleWorkspace
          ref="ruleWorkspace"
          :config="itemConfigEdit"
          :saved="itemConfig"
          :dirty="isDirty()"
          save-scope="仅保存并应用当前所选配置"
          :progresses="fixedProgressOrder"
          kind="item"
          :boss-image="getProgressImageUrl"
          :catalog="itemData.dict"
          :rule-image="getItemIconUrl"
          :templates="quickCommands"
          @add="openBatchAdd"
          @search="openItemSearch"
          @remove="removeRestrictionItem"
          @image-error="handleItemImageError"
        >
          <template #actions>
            <button
              @click="handleSaveItemConfig"
              :disabled="itemSaving || presets.busy || !presets.ready"
              class="save-btn"
            >
              <svg
                v-if="itemSaving"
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
                itemSaving
                  ? "保存中..."
                  : presets.selectionPending
                    ? "保存并应用配置"
                    : "保存配置"
              }}
            </button>
          </template>
          <template #error
            ><div v-if="itemError" class="error-message" role="alert">
              {{ itemError }}
            </div></template
          >
        </BossRuleWorkspace>
      </div>
    </div>

    <ItemSearchDialog
      :show="showItemSearch"
      :mode="itemSearchMode"
      :multi="itemSearchMode === 'restrict' && itemSearchTargetIndex === -1"
      :plan="itemSearchMode === 'restrict' && itemSearchTargetIndex === -1"
      :scan-results="scanHoldersResults"
      :scan-loading="scanHoldersLoading"
      :scan-error="scanHoldersError"
      :scan-scope="scanHoldersScope"
      :scan-item="scanHoldersItem"
      @select="handleItemSelect"
      @back="handleScanBack"
      @search-holders="searchHolders"
      @open-player="openPlayer"
      @close="closeItemSearch"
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
  padding: 20px;
  width: 100%;
  --color-ban: #ef4444;
  --color-kick: #f97316;
  --color-log: #eab308;
  --color-custom: #8b5cf6;
}

.page-header {
  margin-bottom: 20px;
}

.page-header h2 {
  margin: 0;
  color: var(--text-primary);
  font-size: 1.5rem;
}

.page-header .page-desc {
  margin: 6px 0 0 0;
  color: var(--text-muted);
  font-size: 0.9rem;
}

.section {
  background: var(--bg-card);
  border-radius: var(--radius-xl);
  padding: 24px;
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
  flex-wrap: wrap;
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

.interval-input {
  padding: 8px 12px;
  border: 1px solid var(--border-light);
  border-radius: 8px;
  background: var(--bg-input);
  color: var(--text-primary);
  width: 100px;
  font-size: 0.95rem;
  -moz-appearance: textfield;
}

.interval-input::-webkit-outer-spin-button,
.interval-input::-webkit-inner-spin-button {
  -webkit-appearance: none;
  margin: 0;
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

.scan-section {
  margin-bottom: 24px;
  padding: 16px 20px;
  background: var(--bg-card);
  border-radius: 12px;
  border: 1px solid var(--border-light);
}

.scan-toolbar {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
}

.scan-search-btn,
.scan-all-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 10px 20px;
  border-radius: 10px;
  font-size: 0.9rem;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.25s ease;
  white-space: nowrap;
}

.scan-search-btn {
  background: linear-gradient(135deg, #6366f1, #4f46e5);
  color: white;
  border: none;
  box-shadow: 0 2px 8px rgba(99, 102, 241, 0.3);
}

.scan-search-btn:hover {
  transform: translateY(-2px);
  box-shadow: 0 6px 20px rgba(99, 102, 241, 0.4);
}

.scan-search-btn .search-hint-badge {
  font-size: 0.7rem;
  font-weight: 400;
  opacity: 0.8;
  margin-left: 2px;
}

.scan-all-btn {
  background: transparent;
  color: var(--text-primary);
  border: 1px solid var(--border-light);
}

.scan-all-btn:hover:not(:disabled) {
  border-color: var(--accent-primary);
  background: rgba(99, 102, 241, 0.06);
  color: var(--accent-primary);
}

.scan-all-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.scan-all-btn .spinner {
  animation: spin 1s linear infinite;
}

/* 物品搜索 */
.id-search-row {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-bottom: 6px;
}

.item-search-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: 1px solid var(--border-light);
  border-radius: 6px;
  background: transparent;
  cursor: pointer;
  color: var(--text-muted);
  transition: all 0.2s;
  padding: 0;
}

.item-search-btn:hover {
  background: rgba(99, 102, 241, 0.1);
  border-color: var(--accent-primary);
  color: var(--accent-primary);
}

.search-modal-overlay {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 9999;
}

.search-modal {
  background: var(--bg-card);
  border-radius: 20px;
  width: 90%;
  max-width: 600px;
  max-height: 80vh;
  display: flex;
  flex-direction: column;
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.3);
}

.search-modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 20px 24px;
  border-bottom: 1px solid var(--border-light);
}

.search-modal-header h3 {
  margin: 0;
  color: var(--text-primary);
  font-size: 1.1rem;
}

.close-btn {
  background: none;
  border: none;
  color: var(--text-muted);
  cursor: pointer;
  padding: 4px;
  border-radius: 6px;
  transition: all 0.2s;
}

.close-btn:hover {
  color: var(--text-primary);
  background: rgba(0, 0, 0, 0.1);
}

.search-modal-body {
  padding: 20px 24px;
  overflow-y: auto;
  flex: 1;
}

.search-input-lg {
  width: 100%;
  padding: 14px 18px;
  background: var(--bg-tertiary);
  border: 2px solid var(--border-color);
  border-radius: 12px;
  color: var(--text-primary);
  font-size: 1rem;
  box-sizing: border-box;
  transition: all 0.25s ease;
}

.search-input-lg:focus {
  outline: none;
  border-color: var(--accent-primary);
}

.search-hint {
  font-size: 0.85rem;
  color: var(--text-muted);
  margin: 8px 0 16px;
}

.item-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(130px, 1fr));
  gap: 10px;
}

.item-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 12px;
  background: var(--bg-primary);
  border: 2px solid var(--border-light);
  border-radius: 12px;
  cursor: pointer;
  transition: all 0.25s ease;
}

.item-card:hover {
  border-color: var(--accent-primary);
  transform: translateY(-2px);
  box-shadow: 0 4px 12px rgba(99, 102, 241, 0.15);
}

.item-card-image {
  width: 48px;
  height: 48px;
  object-fit: contain;
  image-rendering: pixelated;
}

.item-card-info {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 2px;
}

.item-card-name {
  color: var(--text-primary);
  font-size: 0.8rem;
  font-weight: 600;
  max-width: 110px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.item-card-id {
  color: var(--accent-primary);
  font-size: 0.7rem;
  font-weight: 600;
}

.no-search-results {
  grid-column: 1 / -1;
  text-align: center;
  padding: 40px;
  color: var(--text-muted);
}

/* 扫描持有者 */
.scan-holders-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border: 1px solid rgba(59, 130, 246, 0.3);
  border-radius: 8px;
  background: transparent;
  cursor: pointer;
  color: #3b82f6;
  transition: all 0.2s;
  margin-top: 6px;
  padding: 0;
}

.scan-holders-btn:hover {
  background: rgba(59, 130, 246, 0.1);
  border-color: #3b82f6;
  transform: scale(1.05);
}

.scan-holders-btn .spinner {
  animation: spin 1s linear infinite;
}

.scan-result {
  margin-top: 16px;
  padding-top: 16px;
  border-top: 1px solid rgba(59, 130, 246, 0.2);
}

.scan-result h4 {
  margin: 0 0 12px 0;
  font-size: 0.95rem;
  font-weight: 600;
  color: var(--text-primary);
}

.scan-summary {
  margin: 0 0 12px 0;
  padding: 8px 12px;
  background: rgba(59, 130, 246, 0.08);
  border-radius: 6px;
  font-size: 0.85rem;
  color: var(--text-secondary);
}

.player-scan {
  margin-bottom: 12px;
  padding: 12px;
  background: var(--bg-card);
  border-radius: 8px;
}

.player-name {
  display: block;
  font-weight: 600;
  color: var(--text-primary);
  margin-bottom: 8px;
}

.player-items {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.scan-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  background: rgba(239, 68, 68, 0.08);
  border-radius: 8px;
  border: 1px solid rgba(239, 68, 68, 0.15);
}

.scan-item-icon {
  width: 24px;
  height: 24px;
  border-radius: 4px;
  object-fit: cover;
  background: rgba(239, 68, 68, 0.1);
}

.scan-item-info {
  font-size: 0.85rem;
  color: var(--text-secondary);
}

.no-violation {
  font-size: 0.85rem;
  color: #22c55e;
}

.no-players {
  font-size: 0.85rem;
  color: var(--text-muted);
}

.scan-error {
  margin-top: 12px;
  padding: 10px 14px;
  background: rgba(239, 68, 68, 0.1);
  color: var(--accent-error);
  border-radius: 8px;
  font-size: 0.85rem;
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
