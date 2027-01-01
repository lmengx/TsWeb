<script setup>
import {
  ref,
  shallowRef,
  computed,
  watch,
  onMounted,
  onUnmounted,
  nextTick,
} from "vue";
import { useRoute, useRouter } from "vue-router";
import { useHost, useDirtyGuard, UiModal, UiPager } from "@tsweb/client";
import TilePreview from "../../world-preview/ui/world/TilePreview.vue";
import ClientMapLayer from "../../world-preview/ui/world/ClientMapLayer.vue";
import HouseListThumbnail from "./HouseListThumbnail.vue";
import HouseCommands from "./HouseCommands.vue";
import HouseSettings from "./HouseSettings.vue";
import HouseMembers from "./HouseMembers.vue";
import { attachMapChunks } from "../../world-preview/ui/world/map-data.js";

const host = useHost(),
  route = useRoute(),
  router = useRouter();
const pageElement = ref(null),
  detailElement = ref(null);
const archives = computed(() => route.path.endsWith("/buildings"));
const config = ref(null),
  configError = ref(""),
  error = ref(""),
  notice = ref("");
const loading = ref(false),
  busy = ref(false),
  source = ref("local"),
  query = ref(""),
  page = ref(1);
const items = ref([]),
  total = ref(0),
  selected = ref(null),
  commands = ref([]),
  original = ref("[]");
const detailTab = ref("content"),
  membersSaved = ref(0),
  settings = ref({}),
  originalSettings = ref({});
const preview = shallowRef(null),
  map = shallowRef(null),
  previewError = ref(""),
  previewLoading = ref(false),
  mapError = ref("");
const dialog = ref(""),
  destination = ref("local"),
  players = ref([]);
const placement = ref({
  anchor: "coords",
  coords: "",
  anchorPlayer: "",
  anchorHouse: "",
  align: "center",
  confirmed: false,
});
let lifetime = new AbortController(),
  selection = new AbortController(),
  listing = new AbortController();
const commandsDirty = computed(
  () => JSON.stringify(commands.value) !== original.value,
);
const settingsChanges = computed(() =>
  Object.fromEntries(
    Object.entries(settings.value).filter(
      ([key, value]) => value !== originalSettings.value[key],
    ),
  ),
);
const settingsDirty = computed(
  () => Object.keys(settingsChanges.value).length > 0,
);
const dirty = computed(() => commandsDirty.value || settingsDirty.value);
useDirtyGuard(() => dirty.value);
const labels = {
  entry: "进入",
  tp: "传送",
  place: "放置",
  break: "破坏",
  explosion: "爆炸",
  liquid: "液体",
  chest: "箱子",
  plant: "植物",
  spawn: "复活点",
  grave: "挖掘墓碑",
  switch: "开关",
  door: "门",
  fragile: "易碎物",
};
const can = (id) => host.canFeature("house:" + id);
const list = computed(() =>
  archives.value && source.value === "backend"
    ? items.value
        .filter((i) =>
          `${i.name} ${i.file} ${i.author}`
            .toLowerCase()
            .includes(query.value.toLowerCase()),
        )
        .slice((page.value - 1) * 100, page.value * 100)
    : items.value,
);
const count = computed(() =>
  archives.value && source.value === "backend"
    ? items.value.filter((i) =>
        `${i.name} ${i.file} ${i.author}`
          .toLowerCase()
          .includes(query.value.toLowerCase()),
      ).length
    : total.value,
);
const worldView = computed(() => ({
  x: 0,
  y: 0,
  width: map.value?.width || config.value?.width || 1,
  height: map.value?.height || config.value?.height || 1,
}));
const mapBox = computed(
  () => `0 0 ${worldView.value.width} ${worldView.value.height}`,
);
const markerSize = computed(() => Math.max(worldView.value.width / 22, 10));
const ready = computed(
  () => !!config.value?.world && config.value.enabled && !config.value.conflict,
);
async function api(path, options = {}, signal = lifetime.signal) {
  signal.throwIfAborted();
  const value = await host.api("/api/house/" + path, { ...options, signal });
  signal.throwIfAborted();
  return value;
}
function allowLeave() {
  return !dirty.value || confirm("房屋参数或进入指令尚未保存，放弃修改？");
}
function clearSelection() {
  selection.abort();
  selection = new AbortController();
  selected.value = null;
  preview.value = null;
  previewError.value = "";
  previewLoading.value = false;
  commands.value = [];
  original.value = "[]";
  settings.value = {};
  originalSettings.value = {};
}
async function switchTab(value) {
  if (busy.value || value === archives.value) return;
  await router.push(value ? "/s/house/buildings" : "/s/house");
}
async function switchSource(value) {
  if (busy.value || source.value === value) return;
  source.value = value;
  page.value = 1;
  clearSelection();
  await refreshList();
}
async function refreshConfig(signal = lifetime.signal) {
  try {
    config.value = await api("config", {}, signal);
    configError.value = "";
  } catch (e) {
    if (!signal.aborted) {
      config.value = null;
      configError.value = e.message;
    }
  }
}
async function refreshList() {
  listing.abort();
  listing = new AbortController();
  const signal = AbortSignal.any([lifetime.signal, listing.signal]);
  loading.value = true;
  error.value = "";
  clearSelection();
  items.value = [];
  total.value = 0;
  try {
    const value = await api(
      archives.value
        ? `files?source=${source.value}&page=${page.value}&query=${encodeURIComponent(query.value)}`
        : `houses?page=${page.value}&query=${encodeURIComponent(query.value)}`,
      {},
      signal,
    );
    items.value = value.items || [];
    total.value = value.total || 0;
    if (list.value.length) await select(list.value[0]);
  } catch (e) {
    if (!signal.aborted) {
      items.value = [];
      total.value = 0;
      error.value = e.message;
    }
  } finally {
    if (!signal.aborted) loading.value = false;
  }
}
async function refresh() {
  if (busy.value || !allowLeave()) return;
  lifetime.abort();
  lifetime = new AbortController();
  clearSelection();
  items.value = [];
  map.value = null;
  mapError.value = "";
  config.value = null;
  notice.value = "";
  const signal = lifetime.signal;
  await Promise.all([refreshConfig(signal), refreshList()]);
  if (!signal.aborted && !archives.value && ready.value) void loadMap(signal);
}
async function loadMap(signal = lifetime.signal) {
  mapError.value = "";
  try {
    let task = await api("map", {}, signal);
    while (
      ["queued", "running"].includes(task.state) ||
      (!task.state && task.taskId)
    ) {
      await new Promise((resolve, reject) => {
        const abort = () => {
          clearTimeout(timer);
          reject(signal.reason);
        };
        const timer = setTimeout(() => {
          signal.removeEventListener("abort", abort);
          resolve();
        }, 300);
        signal.addEventListener("abort", abort, { once: true });
      });
      task = await api(
        `map-task?taskId=${encodeURIComponent(task.taskId)}`,
        {},
        signal,
      ).then((r) => ({ ...r, taskId: task.taskId }));
    }
    if (task.state !== "completed") throw Error(task.error || "地图读取失败");
    map.value = attachMapChunks(
      task.result,
      (suffix, options) => api(suffix, options, options?.signal || signal),
      signal,
    );
  } catch (e) {
    if (!signal.aborted) mapError.value = e.message;
  }
}
async function select(item) {
  if (busy.value || selected.value === item || !allowLeave()) return;
  clearSelection();
  selected.value = item;
  commands.value = (item.commands || []).map((c) => ({ ...c }));
  original.value = JSON.stringify(commands.value);
  settings.value = {
    ...Object.fromEntries(
      Object.keys(labels).map((key) => [key, !!item.permissions?.[key]]),
    ),
    notifyEnter: !!item.notify?.enter,
    notifyBreakPlace: !!item.notify?.breakPlace,
    expelOnViolate: !!item.expelOnViolate,
  };
  originalSettings.value = { ...settings.value };
  if (!archives.value) return;
  const signal = AbortSignal.any([lifetime.signal, selection.signal]);
  previewLoading.value = true;
  try {
    const data = await api(
      `preview?source=${source.value}&file=${encodeURIComponent(item.file)}`,
      {},
      signal,
    );
    data.snapshot.loadChunk = async (cx, cy, viewSignal) => {
      const jobSignal = viewSignal
        ? AbortSignal.any([signal, viewSignal])
        : signal;
      return (
        await api(
          `preview/chunk?id=${encodeURIComponent(data.previewId)}&cx=${cx}&cy=${cy}`,
          {},
          jobSignal,
        )
      ).base64;
    };
    preview.value = data;
  } catch (e) {
    if (!signal.aborted) previewError.value = e.message;
  } finally {
    if (!signal.aborted) previewLoading.value = false;
  }
}
function reloadPreview() {
  const item = selected.value;
  if (!item || busy.value) return;
  clearSelection();
  void select(item);
}
async function action(fn) {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  notice.value = "";
  const signal = lifetime.signal;
  try {
    await fn(signal);
  } catch (e) {
    if (!signal.aborted) error.value = e.message;
  } finally {
    if (!signal.aborted) busy.value = false;
  }
}
async function mutate(path, body, signal) {
  if (!ready.value) throw Error("服务器房屋模块不可用，请刷新连接后重试");
  return api(
    path,
    { method: "POST", json: { ...body, world: config.value.world } },
    signal,
  );
}
function saveCommands() {
  const name = selected.value.name;
  return action(async (s) => {
    await mutate("commands", { name, commands: commands.value }, s);
    selected.value.commands = commands.value.map((c) => ({ ...c }));
    original.value = JSON.stringify(commands.value);
    notice.value = "进入指令已保存";
  });
}
function saveSettings() {
  const name = selected.value.name,
    patch = { ...settingsChanges.value };
  if (!Object.keys(patch).length) return;
  return action(async (s) => {
    await mutate("settings", { name, settings: patch }, s);
    selected.value.permissions ||= {};
    selected.value.notify ||= {};
    for (const [key, value] of Object.entries(patch)) {
      if (key === "notifyEnter") selected.value.notify.enter = Number(value);
      else if (key === "notifyBreakPlace")
        selected.value.notify.breakPlace = Number(value);
      else if (key === "expelOnViolate")
        selected.value.expelOnViolate = Number(value);
      else selected.value.permissions[key] = Number(value);
    }
    originalSettings.value = { ...settings.value };
    notice.value = "房屋参数已保存";
  });
}
function changeMember(change) {
  const item = selected.value;
  return action(async (signal) => {
    const result = await mutate(
      "members",
      { name: item.name, ...change },
      signal,
    );
    const updated = result.house;
    for (const key of [
      "author",
      "authorName",
      "owners",
      "ownerNames",
      "users",
      "userNames",
    ])
      item[key] = updated[key];
    membersSaved.value++;
    notice.value = change.role === "author" ? "房主已更换" : "成员权限已保存";
  });
}
function toggle() {
  if (
    !config.value ||
    !confirm(
      config.value.enabled
        ? "停用房屋保护和进入指令？"
        : "启用房屋保护和进入指令？",
    )
  )
    return;
  return action(async (s) => {
    await api(
      "config",
      {
        method: "POST",
        json: { world: config.value.world, enabled: !config.value.enabled },
      },
      s,
    );
    await refreshConfig(s);
    notice.value = "房屋开关已更新";
  });
}
function exportHouse() {
  return action(async (s) => {
    const result = await mutate(
      "export",
      { house: selected.value.name, destination: destination.value },
      s,
    );
    dialog.value = "";
    notice.value = result.warning || `已导出：${result.file}`;
  });
}
function transfer() {
  const file = selected.value.file;
  if (!confirm("存入后端并删除服务器本地原件？后端保存成功后才会删除。"))
    return;
  return action(async (s) => {
    const r = await mutate("transfer", { file }, s);
    notice.value = r.warning || `已转存：${r.file}`;
    await refreshList();
  });
}
function remove() {
  const file = selected.value.file;
  if (
    !confirm(
      `永久删除 ${source.value === "local" ? "服务器本地" : "后端"}存档「${file}」？`,
    )
  )
    return;
  return action(async (s) => {
    await mutate("delete", { source: source.value, file }, s);
    notice.value = "存档已删除";
    await refreshList();
  });
}
function download() {
  const file = selected.value.file;
  return action(async (s) => {
    const r = await api(
      `download?source=${source.value}&file=${encodeURIComponent(file)}`,
      {},
      s,
    );
    const bytes = Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0));
    const url = URL.createObjectURL(
      new Blob([bytes], { type: "application/json" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = r.file;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
}
function openImport() {
  placement.value = {
    anchor: "coords",
    coords: "",
    anchorPlayer: "",
    anchorHouse: "",
    align: "center",
    confirmed: false,
  };
  dialog.value = "import";
  void action(async (s) => {
    const p = await api("players", {}, s);
    players.value = p.players || [];
  });
}
function importBuilding() {
  return action(async (s) => {
    const r = await mutate(
      "import",
      { source: source.value, file: selected.value.file, ...placement.value },
      s,
    );
    dialog.value = "";
    notice.value =
      r.warning ||
      `导入完成：(${r.startX}, ${r.startY}) · ${r.width} × ${r.height}`;
    map.value = null;
  });
}
async function changePage(value) {
  if (!allowLeave() || busy.value) return;
  page.value = value;
  if (archives.value && source.value === "backend") {
    clearSelection();
    if (list.value[0]) await select(list.value[0]);
  } else await refreshList();
}
async function search() {
  if (!allowLeave() || busy.value) return;
  page.value = 1;
  if (archives.value && source.value === "backend") {
    clearSelection();
    if (list.value[0]) await select(list.value[0]);
  } else await refreshList();
}
watch([detailTab, () => selected.value?.name], async () => {
  await nextTick();
  if (detailElement.value) detailElement.value.scrollTop = 0;
});
watch([() => host.state.serverId, archives], () => {
  busy.value = false;
  dialog.value = "";
  query.value = "";
  page.value = 1;
  original.value = JSON.stringify(commands.value);
  originalSettings.value = { ...settings.value };
  void refresh();
});
onMounted(() => {
  const workspace = pageElement.value?.closest(".workspace");
  if (workspace) workspace.scrollTop = 0;
  void refresh();
});
onUnmounted(() => {
  lifetime.abort();
  selection.abort();
  listing.abort();
});
</script>

<template>
  <main ref="pageElement" class="house-page" :aria-busy="busy || loading">
    <header class="house-header">
      <div>
        <h1>房屋与建筑</h1>
        <p>房屋保护、进入指令与建筑存档</p>
      </div>
      <div class="inline">
        <span :class="{ muted: !config?.enabled }">{{
          config?.enabled ? "保护已启用" : "保护未启用"
        }}</span
        ><button
          v-if="can('houses')"
          :disabled="busy || !config"
          @click="toggle"
        >
          {{ config?.enabled ? "停用" : "启用" }}</button
        ><button :disabled="busy || loading" @click="refresh">刷新</button>
      </div>
    </header>
    <nav class="house-tabs" aria-label="模块">
      <button
        v-if="can('houses')"
        :class="{ active: !archives }"
        :disabled="busy"
        @click="switchTab(false)"
      >
        房屋管理</button
      ><button
        v-if="can('buildings')"
        :class="{ active: archives }"
        :disabled="busy"
        @click="switchTab(true)"
      >
        建筑存档
      </button>
    </nav>
    <p v-if="configError" class="house-warning">
      {{ configError
      }}<template v-if="archives"> · 后端存档仍可独立预览和下载。</template>
    </p>
    <p v-if="config?.conflict" class="house-warning">{{ config.conflict }}</p>
    <p v-if="error" class="house-error" role="alert">{{ error }}</p>
    <p v-if="notice" class="house-notice" role="status">{{ notice }}</p>
    <div class="house-workspace">
      <section class="house-list" aria-label="房屋与存档列表">
        <div v-if="archives" class="source-tabs">
          <button
            :class="{ active: source === 'local' }"
            :disabled="busy"
            @click="switchSource('local')"
          >
            服务器本地</button
          ><button
            :class="{ active: source === 'backend' }"
            :disabled="busy"
            @click="switchSource('backend')"
          >
            后端存档
          </button>
        </div>
        <form class="house-search" @submit.prevent="search">
          <input
            v-model="query"
            :placeholder="
              archives
                ? source === 'local'
                  ? '搜索文件名'
                  : '搜索名称、文件、作者'
                : '搜索房屋或创建者'
            "
            :disabled="busy"
            aria-label="搜索"
          /><button :disabled="busy || loading">搜索</button>
        </form>
        <div v-if="!archives && map" class="position-map">
          <svg :viewBox="mapBox" aria-label="当前页房屋位置缩略图">
            <ClientMapLayer :map-data="map" :view="worldView" />
            <g
              v-for="(house, i) in items"
              :key="house.name"
              class="house-marker"
              :class="{ chosen: selected?.name === house.name }"
              role="button"
              tabindex="0"
              :aria-label="house.name"
              @click="select(house)"
              @keydown.enter="select(house)"
              @keydown.space.prevent="select(house)"
            >
              <rect
                :x="house.area.x"
                :y="house.area.y"
                :width="house.area.width"
                :height="house.area.height"
                :class="{ chosen: selected?.name === house.name }"
              />
              <circle
                :cx="house.area.x + house.area.width / 2"
                :cy="house.area.y + house.area.height / 2"
                :r="markerSize / 2"
              />
              <text
                :x="house.area.x + house.area.width / 2"
                :y="house.area.y + house.area.height / 2"
                :font-size="markerSize * 0.7"
              >
                {{ (page - 1) * 100 + i + 1 }}
              </text>
              <title>{{ house.name }}</title>
            </g></svg
          ><small>房屋位置 · 当前页编号</small>
        </div>
        <p v-else-if="!archives && mapError" class="muted">
          位置图：{{ mapError }} <button @click="loadMap()">重试</button>
        </p>
        <p class="list-count">{{ loading ? "读取中…" : `共 ${count} 项` }}</p>
        <div class="house-rows">
          <button
            v-for="(item, i) in list"
            :key="item.file || item.name"
            class="house-row"
            :class="{ selected: selected === item }"
            :disabled="busy"
            @click="select(item)"
          >
            <span class="row-number">{{ (page - 1) * 100 + i + 1 }}</span
            ><HouseListThumbnail
              v-if="!archives && map"
              :data="map"
              :bounds="item.area"
            /><span
              ><strong>{{ item.name || item.file }}</strong
              ><small v-if="archives">{{ item.file }}</small
              ><small
                >{{ archives ? item.author : item.authorName || item.author }} ·
                {{ item.width || item.area?.width }} ×
                {{ item.height || item.area?.height }}</small
              ></span
            >
          </button>
          <p v-if="!loading && !list.length" class="empty">
            {{ archives ? "暂无建筑存档" : "暂无房屋" }}
          </p>
        </div>
        <UiPager
          v-if="count > 100"
          :page="page"
          :total="count"
          :size="100"
          @update:page="changePage"
        />
      </section>
      <section
        ref="detailElement"
        class="house-detail"
        aria-label="房屋与存档详情"
      >
        <template v-if="selected">
          <header class="detail-title">
            <div>
              <h2>{{ selected.name || selected.file }}</h2>
              <p>
                {{
                  archives
                    ? selected.file
                    : `房主：${selected.authorName || selected.author}`
                }}
              </p>
            </div>
            <div class="inline">
              <template v-if="archives"
                ><button
                  :disabled="busy || previewLoading"
                  @click="reloadPreview"
                >
                  重新预览</button
                ><button :disabled="busy" @click="download">下载</button
                ><button :disabled="busy || !ready" @click="openImport">
                  导入世界</button
                ><button
                  v-if="source === 'local'"
                  :disabled="busy || !ready"
                  @click="transfer"
                >
                  转存后端</button
                ><button
                  class="danger"
                  :disabled="busy || !ready"
                  @click="remove"
                >
                  删除
                </button></template
              ><button
                v-else-if="can('buildings')"
                :disabled="busy || !ready"
                @click="dialog = 'export'"
              >
                导出建筑
              </button>
            </div>
          </header>
          <template v-if="archives"
            ><p v-if="previewLoading" class="empty" role="status">
              正在读取存档内容…
            </p>
            <p v-else-if="previewError" class="house-error" role="alert">
              {{ previewError }} <button @click="reloadPreview">重试</button>
            </p>
            <TilePreview
              v-else-if="preview"
              :key="preview.previewId"
              :data="preview"
              :bounds="{
                x: 0,
                y: 0,
                width: preview.width,
                height: preview.height,
              }"
              label="存档图格内容"
            />
            <dl class="house-facts">
              <div>
                <dt>来源</dt>
                <dd>{{ source === "local" ? "服务器本地" : "后端存档" }}</dd>
              </div>
              <div>
                <dt>尺寸</dt>
                <dd>
                  {{ preview?.width || selected.width }} ×
                  {{ preview?.height || selected.height }} 格
                </dd>
              </div>
              <div>
                <dt>作者</dt>
                <dd>
                  {{ preview?.meta.author || selected.author || "未记录" }}
                </dd>
              </div>
              <div>
                <dt>创建时间</dt>
                <dd>
                  {{
                    preview?.meta.createdAt || selected.createdAt || "未记录"
                  }}
                </dd>
              </div>
              <div>
                <dt>文件大小</dt>
                <dd>{{ Math.ceil(selected.sizeBytes / 1024) }} KiB</dd>
              </div>
              <div>
                <dt>实体数量</dt>
                <dd>{{ preview?.meta.entities ?? selected.entities ?? 0 }}</dd>
              </div>
            </dl>
            <p class="muted">
              预览读取该文件保存的图格，不依赖当前世界。导入会覆盖目标区域。
            </p></template
          >
          <template v-else>
            <nav class="detail-tabs" aria-label="房屋详情">
              <button
                :class="{ active: detailTab === 'content' }"
                :aria-pressed="detailTab === 'content'"
                @click="detailTab = 'content'"
              >
                房屋内容
              </button>
              <button
                :class="{ active: detailTab === 'settings' }"
                :aria-pressed="detailTab === 'settings'"
                @click="detailTab = 'settings'"
              >
                保护参数 <i v-if="settingsDirty" aria-label="参数未保存" />
              </button>
              <button
                :class="{ active: detailTab === 'commands' }"
                :aria-pressed="detailTab === 'commands'"
                @click="detailTab = 'commands'"
              >
                进入指令 <small>{{ commands.length }}</small
                ><i v-if="commandsDirty" aria-label="指令未保存" />
              </button>
              <button
                :class="{ active: detailTab === 'members' }"
                :aria-pressed="detailTab === 'members'"
                @click="detailTab = 'members'"
              >
                成员管理
              </button>
            </nav>
            <div v-show="detailTab === 'content'" class="house-content">
              <TilePreview
                v-if="map"
                :key="selected.name"
                :data="map"
                :bounds="selected.area"
                label="房屋图格内容"
                boundary-label="房屋边界"
                :show-status="false"
                :markers="
                  selected.tp
                    ? [
                        {
                          id: 'teleport',
                          label: '传送点',
                          x: selected.tp.x,
                          y: selected.tp.y,
                        },
                      ]
                    : []
                "
              />
              <p v-else class="empty">{{ mapError || "正在读取房屋图格…" }}</p>
            </div>
            <HouseSettings
              v-show="detailTab === 'settings'"
              :model-value="settings"
              :busy="busy"
              :ready="ready"
              :dirty="settingsDirty"
              @save="saveSettings"
              @reset="settings = { ...originalSettings }"
            />
            <HouseCommands
              v-show="detailTab === 'commands'"
              v-model="commands"
              :busy="busy"
              :ready="ready"
              :dirty="commandsDirty"
              @save="saveCommands"
              @reset="commands = JSON.parse(original)"
            />
            <HouseMembers
              v-show="detailTab === 'members'"
              :key="selected.name"
              :house="selected"
              :busy="busy"
              :ready="ready"
              :saved="membersSaved"
              @change="changeMember"
            />
          </template>
        </template>
        <p v-else class="empty">
          {{ loading ? "正在读取…" : "从左侧选择房屋或建筑存档" }}
        </p>
      </section>
    </div>
    <UiModal
      v-if="dialog === 'export'"
      title="导出建筑"
      @close="!busy && (dialog = '')"
      ><form @submit.prevent="exportHouse">
        <p>导出房屋「{{ selected?.name }}」的图格、箱子和实体。</p>
        <label class="form-field"
          >保存位置<select v-model="destination" :disabled="busy">
            <option value="local">服务器本地</option>
            <option value="backend">后端存档（保存成功后删除本地原件）</option>
          </select></label
        ><button :disabled="busy">{{ busy ? "正在导出…" : "确认导出" }}</button>
      </form></UiModal
    >
    <UiModal
      v-if="dialog === 'import'"
      title="导入建筑到世界"
      @close="!busy && (dialog = '')"
      ><form @submit.prevent="importBuilding">
        <p>
          {{ selected?.file }} · {{ preview?.width || selected?.width }} ×
          {{ preview?.height || selected?.height }} 格
        </p>
        <label class="form-field"
          >定位方式<select v-model="placement.anchor" :disabled="busy">
            <option value="coords">指定坐标</option>
            <option value="player">在线玩家位置</option>
            <option value="house">现有房屋位置</option>
          </select></label
        ><label v-if="placement.anchor === 'coords'" class="form-field"
          >图格坐标<input
            v-model="placement.coords"
            required
            pattern="\s*-?\d+\s*[,， ]\s*-?\d+\s*"
            placeholder="例如 1200, 450"
            :disabled="busy" /></label
        ><label v-if="placement.anchor === 'player'" class="form-field"
          >在线玩家<select
            v-model="placement.anchorPlayer"
            required
            :disabled="busy"
          >
            <option value="" disabled>选择玩家</option>
            <option v-for="p in players" :key="p.name" :value="p.name">
              {{ p.name }} ({{ p.tileX }}, {{ p.tileY }})
            </option>
          </select></label
        ><label v-if="placement.anchor === 'house'" class="form-field"
          >房屋名称<input
            v-model="placement.anchorHouse"
            required
            :disabled="busy"
            placeholder="输入完整房屋名称" /></label
        ><label class="form-field"
          >对齐<select v-model="placement.align" :disabled="busy">
            <option value="topLeft">左上</option>
            <option value="topRight">右上</option>
            <option value="bottomLeft">左下</option>
            <option value="bottomRight">右下</option>
            <option value="center">中心</option>
          </select></label
        ><label class="overwrite"
          ><input
            v-model="placement.confirmed"
            type="checkbox"
            :disabled="busy"
            required
          />确认覆盖目标区域的图格、箱子与实体</label
        ><button :disabled="busy || !placement.confirmed || !ready">
          {{ busy ? "正在导入…" : "确认覆盖并导入" }}
        </button>
        <p v-if="error" class="house-error" role="alert">{{ error }}</p>
      </form></UiModal
    >
  </main>
</template>

<style scoped>
:global(.tsweb-ui .workspace:has(> .house-page)) {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}
:global(.tsweb-ui .workspace:has(> .house-page) > :not(.house-page)) {
  flex-shrink: 0;
}
.house-page {
  flex: 1;
  width: 100%;
  display: flex;
  flex-direction: column;
  min-height: 0;
  max-height: 100%;
  overflow: hidden;
  box-sizing: border-box;
}
.house-page > :not(.house-workspace) {
  flex-shrink: 0;
}
.house-workspace {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.house-list {
  display: flex;
  flex-direction: column;
  min-height: 0;
  max-height: 100%;
  box-sizing: border-box;
}
.house-list > :not(.house-rows) {
  flex-shrink: 0;
}
.house-list .house-rows {
  flex: 1;
  min-height: 0;
  max-height: none;
}
.house-detail {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  max-height: 100%;
  overflow: auto;
  box-sizing: border-box;
  overscroll-behavior: contain;
}
.house-detail > .detail-title,
.house-detail > .detail-tabs {
  flex-shrink: 0;
}
.house-detail > .detail-tabs {
  position: sticky;
  top: 0;
  z-index: 4;
  background: var(--surface-solid, var(--surface));
}
.house-content {
  flex: 1;
  min-height: 0;
}
.house-content :deep(.base-tile-preview) {
  height: 100%;
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.house-content :deep(.preview-tools),
.house-content :deep(.preview-status) {
  flex-shrink: 0;
}
.house-content :deep(.preview-scene) {
  flex: 1;
  min-height: 0;
  aspect-ratio: auto;
}
.house-page {
  max-width: 1500px;
  margin: 0 auto;
}
.house-header,
.detail-title {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  align-items: center;
}
.house-header h1 {
  font-size: 22px;
  margin: 0;
}
.house-header p,
.detail-title p {
  color: var(--muted);
  font-size: 13px;
  margin: 6px 0 0;
}
.inline {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}
.house-tabs {
  display: flex;
  gap: 24px;
  border-bottom: 1px solid var(--border);
  margin: 20px 0;
}
.house-tabs button {
  background: none;
  border: 0;
  border-radius: 0;
  padding: 10px 0;
  color: var(--muted);
}
.house-tabs button.active {
  color: var(--text);
  border-bottom: 2px solid var(--accent);
}
.house-workspace {
  display: grid;
  grid-template-columns: 310px minmax(0, 1fr);
  gap: 24px;
}
.house-list {
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
  align-self: start;
  background: var(--surface);
  padding: 12px;
}
.source-tabs {
  display: flex;
  gap: 4px;
  margin-bottom: 12px;
}
.source-tabs button {
  flex: 1;
  font-size: 12px;
}
.source-tabs button.active {
  background: var(--input);
  border-color: var(--accent);
}
.house-search {
  display: flex;
  gap: 6px;
}
.house-search input {
  width: 0;
  flex: 1;
}
.house-page input,
.house-page select {
  min-width: 0;
  background: var(--input);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 4px;
  padding: 7px 9px;
}
.list-count {
  font-size: 12px;
  color: var(--muted);
  margin: 12px 0 6px;
}
.house-rows {
  max-height: 580px;
  overflow: auto;
}
.house-row {
  display: flex;
  gap: 10px;
  width: 100%;
  text-align: left;
  background: none;
  border: 0;
  border-bottom: 1px solid var(--border);
  border-radius: 3px;
  padding: 12px 8px;
  line-height: 1.5;
}
.house-row.selected {
  background: var(--input);
  box-shadow: inset 3px 0 var(--accent);
}
.house-row strong {
  font-size: 14px;
  display: block;
  overflow-wrap: anywhere;
}
.house-row small {
  display: block;
  color: var(--muted);
  font-size: 11px;
  overflow-wrap: anywhere;
}
.row-number {
  font-size: 11px;
  color: var(--muted);
  padding-top: 3px;
}
.house-list :deep(.ui-pager) {
  gap: 6px;
  font-size: 11px;
  justify-content: space-between;
}
.house-list :deep(.ui-pager button) {
  font-size: 11px;
  padding: 4px;
}
.house-detail {
  min-width: 0;
}
.detail-title {
  margin-bottom: 18px;
  flex-wrap: wrap;
}
.detail-title h2 {
  margin: 0;
  font-size: 19px;
}
.detail-title p {
  overflow-wrap: anywhere;
}
.detail-tabs {
  display: flex;
  gap: 8px;
  padding: 5px;
  margin: 0 0 20px;
  background: var(--input);
  border: 1px solid var(--border);
  border-radius: 7px;
}
.detail-tabs button {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  border: 0;
  background: transparent;
  color: var(--muted);
  padding: 9px 6px;
}
.detail-tabs button.active {
  background: var(--surface);
  color: var(--text);
  box-shadow: 0 1px 4px #0002;
}
.detail-tabs small {
  font-size: 10px;
  color: var(--muted);
}
.detail-tabs i {
  width: 6px;
  height: 6px;
  background: #dc9c36;
  border-radius: 50%;
  flex: none;
}
.house-facts {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px 24px;
  padding: 16px 0;
  border-bottom: 1px solid var(--border);
  margin: 0;
}
.house-facts > div {
  display: flex;
  gap: 12px;
  font-size: 13px;
}
.house-facts dt {
  color: var(--muted);
  min-width: 60px;
}
.house-facts dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.muted,
.empty {
  color: var(--muted);
  font-size: 13px;
}
.empty {
  padding: 32px 12px;
  text-align: center;
}
.house-error {
  color: #c74c4c;
  overflow-wrap: anywhere;
}
.house-warning {
  color: var(--muted);
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 4px;
  font-size: 13px;
}
.house-notice {
  padding: 10px 12px;
  border-left: 3px solid var(--accent);
  background: var(--surface);
  font-size: 13px;
}
.danger {
  color: #c74c4c;
}
.position-map {
  margin-top: 12px;
}
.position-map svg {
  display: block;
  width: 100%;
  aspect-ratio: 3/1;
  background: var(--input);
  border: 1px solid var(--border);
  border-radius: 4px;
}
.position-map small {
  color: var(--muted);
  font-size: 11px;
}
.house-marker {
  cursor: pointer;
}
.house-marker rect {
  fill: #ffd16622;
  stroke: #fff4cf;
  stroke-width: 1.5;
  vector-effect: non-scaling-stroke;
}
.house-marker rect.chosen {
  stroke: #f0bc62;
}
.house-marker circle {
  fill: #262e3d;
  stroke: #f0bc62;
  stroke-width: 1.5;
  vector-effect: non-scaling-stroke;
}
.house-marker.chosen circle {
  fill: #ffd166;
  stroke: #fff4cf;
  stroke-width: 2;
}
.house-marker.chosen text {
  fill: #18202b;
  font-weight: 700;
}
.house-marker text {
  fill: white;
  text-anchor: middle;
  dominant-baseline: central;
}
.form-field {
  display: grid;
  gap: 7px;
  margin: 16px 0;
}
.overwrite {
  margin: 20px 0;
  font-size: 13px;
}
@media (max-width: 950px) {
  .house-workspace {
    grid-template-columns: 245px minmax(0, 1fr);
    gap: 16px;
  }
  .house-facts {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 680px) {
  .house-workspace {
    grid-template-columns: 1fr;
    grid-template-rows: minmax(126px, 0.3fr) minmax(0, 1fr);
  }
  .house-rows {
    max-height: none;
  }
  .house-header {
    align-items: flex-start;
    flex-wrap: wrap;
    gap: 8px;
  }
  .house-header h1 {
    font-size: 20px;
  }
  .house-header p,
  .house-list .list-count {
    display: none;
  }
  .house-list {
    padding: 8px;
  }
  .house-search {
    margin-bottom: 6px;
  }
  .house-row {
    padding: 6px;
  }
  .detail-tabs {
    gap: 2px;
    padding: 4px;
  }
  .detail-tabs button {
    gap: 4px;
    padding: 8px 3px;
    font-size: 11px;
    white-space: nowrap;
  }
  .position-map {
    display: none;
  }
}
</style>
