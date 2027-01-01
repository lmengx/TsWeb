<script setup>
import { ref, watch, onUnmounted, shallowRef } from "vue";
import { useHost, useDirtyGuard } from "@tsweb/client";
import { useRouter } from "vue-router";
import { useSeedRules } from "../../utils/useSeedRules.js";
import Plans from "../../components/plans/Plans.vue";
import { createCatalog } from "../../components/plans/rules.js";
import { loadItemData } from "../../api/itemDataApi.js";
import { scanItemById, scanItems } from "../../api/antiCheatApi.js";
import { gatedRequest } from "../../utils/api.js";
import { useActivation } from "../../utils/activation.js";
import ItemSearchDialog from "../../components/ItemSearchDialog.vue";
import ActivationNotice from "../../components/ActivationNotice.vue";
import Loading from "../../components/Loading.vue";

const source = shallowRef(null);
const host = useHost(),
  router = useRouter(),
  activation = useActivation(host);
const page = ref(null),
  initial = shallowRef(null),
  error = ref(""),
  showItemSearch = ref(false);
const { report, refresh } = useSeedRules(host, "item", () => !!initial.value);
const endpoint = "/api/anticheat/item-config?plans=1";
let revision,
  sequence = 0;
useDirtyGuard(() => !!(page.value?.dirty || page.value?.saving));
function checkResponse(result) {
  if (!result?.revision || !result.workspace?.plans?.length)
    throw new Error(result?.error || "未收到多方案配置，请检查面板插件版本");
}
async function load() {
  const current = ++sequence;
  initial.value = null;
  error.value = "";
  try {
    const [result, items] = await Promise.all([
      gatedRequest(endpoint, {}, host),
      loadItemData(),
    ]);
    if (current !== sequence) return;
    checkResponse(result);
    if (!items.list?.length || !items.dict)
      throw new Error("物品库加载失败，请检查物品数据插件后重试");
    source.value = createCatalog(items);
    revision = result.revision;
    initial.value = result.workspace;
  } catch (e) {
    if (current === sequence) error.value = e.message;
  }
}
async function persist(workspace) {
  const current = sequence;
  const result = await gatedRequest(endpoint, {
    method: "POST",
    json: { revision, workspace },
  }, host);
  checkResponse(result);
  if (current === sequence) {
    revision = result.revision;
    refresh();
  }
}
async function retry() {
  activation.reset();
  if (!initial.value) return load();
  try {
    await gatedRequest(endpoint, {}, host);
  } catch (e) {
    error.value = e.message;
  }
}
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
    const result = await scanItemById(itemId, scope, host);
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

function pickHolder(item) {
  scanHoldersScope.value = "online";
  handleScanHolders(item.id, item.chinese || item.english || item.id);
}
async function scan() {
  const current = sequence;
  scanLoading.value = true;
  scanError.value = "";
  scanResult.value = null;
  try {
    const result = await scanItems(host);
    if (result.error || Number(result.status) >= 400)
      throw new Error(result.error || "扫描失败");
    if (current === sequence) scanResult.value = result;
  } catch (e) {
    if (current === sequence) scanError.value = e.message;
  } finally {
    if (current === sequence) scanLoading.value = false;
  }
}
watch(
  () => host.state.serverId,
  () => {
    scanLoading.value = false;
    scanError.value = "";
    scanResult.value = null;
    load();
  },
  { immediate: true, flush: "sync" },
);
onUnmounted(() => sequence++);
</script>
<template>
  <ActivationNotice
    v-if="activation.pending.value"
    :message="activation.message"
    @retry="retry"
  />
  <div v-else-if="error" role="alert">
    {{ error }} <button @click="retry">重试</button>
  </div>
  <Loading v-else-if="!initial" text="加载物品方案…" />
  <Plans
    v-if="initial"
    :key="host.state.serverId"
    ref="page"
    :source="source"
    :initial="initial"
    :persist="persist"
    :seed-report="report"
    @holders="showItemSearch = true"
  >
    <template #tools="{ holders }">
      <div class="help">
        <button type="button" class="secondary" @click="holders">
          查询物品持有者
        </button>
        <p>按物品查找在线玩家，也可以切换到全部有数据的玩家。</p>
        <button
          type="button"
          class="primary"
          :disabled="scanLoading"
          @click="scan"
        >
          {{ scanLoading ? "扫描中…" : "扫描在线玩家" }}
        </button>
        <p>
          按游戏服当前生效的规则立即扫描，可能触发没收和处罚。未保存的改动不参与此次扫描。
        </p>
        <p v-if="scanError" role="alert">{{ scanError }}</p>
        <div v-if="scanResult" class="scan-output">
          已扫描 {{ scanResult.scannedPlayers }} 人 ·
          {{ scanResult.violationCount || 0 }} 条违规 ·
          {{ scanResult.durationMs }} ms
          <p v-for="player in scanResult.players" :key="player.name">
            <a
              :href="
                '#/s/players/' +
                encodeURIComponent(player.accountName || player.name)
              "
              @click="openPlayer(player.accountName || player.name, $event)"
              >{{ player.name }}</a
            >
            <span v-if="!player.items?.length"> 未发现违规物品</span>
            <span v-for="(item, i) of player.items" :key="i"
              ><img :src="source.sprite(item.id)" alt="" />{{ source.dict[item.id]?.chinese || "#" + item.id }} ×
              {{ item.stack }}
            </span>
          </p>
        </div>
      </div>
    </template>
  </Plans>
  <ItemSearchDialog
    :show="showItemSearch"
    mode="scan"
    :scan-results="scanHoldersResults"
    :scan-loading="scanHoldersLoading"
    :scan-error="scanHoldersError"
    :scan-scope="scanHoldersScope"
    :scan-item="scanHoldersItem"
    @select="pickHolder"
    @back="handleScanBack"
    @search-holders="searchHolders"
    @open-player="openPlayer"
    @close="closeItemSearch"
  />
</template>
