<script setup>
import UiSelect from "../../../client/ui/UiSelect.vue";
import { computed, ref, onUnmounted, watch, nextTick } from "vue";
import { useHost, useResource } from "@tsweb/client";
import { randomId } from "../../../client/core/ids.js";
import PanelScene from "./PanelScene.vue";
import { icon, npcIcons } from "./symbols.js";
import WorldIcon from "./WorldIcon.vue";
import { imageOf } from "./model.js";
const host = useHost();
const emit = defineEmits(["busy"]);
const data = ref(null),
  query = ref(""),
  filter = ref("common"),
  npcId = ref(null);
const target = ref("coordinates"),
  x = ref(""),
  y = ref(""),
  playerId = ref(""),
  count = ref(1);
const feedback = ref(null),
  inspector = ref(null),
  spawner = ref(null);
function jumpTo(el) {
  if (el === spawner.value) el.scrollTop = 0;
  el?.scrollIntoView?.({ block: "start" });
  el?.focus({ preventScroll: true });
}
const busy = ref(false),
  result = ref(null),
  failure = ref(""),
  uncertain = ref(false),
  confirming = ref(false);
watch(busy, (value) => emit("busy", value), { flush: "sync" });
let generation = 0,
  controller,
  alive = true;
function cancel() {
  generation++;
  controller?.abort();
  busy.value = false;
  confirming.value = false;
}
const { loading, error, refresh } = useResource(
  async (signal) => {
    cancel();
    const previousWorld = data.value?.worldToken;
    const value = await host.api("/api/world-info/npcs", { signal });
    if (signal.aborted || !alive) return;
    const previousPlayer = data.value?.players.find(
      (p) => p.id === playerId.value,
    );
    if (
      previousPlayer &&
      !value.players.some(
        (p) => p.id === previousPlayer.id && p.token === previousPlayer.token,
      )
    )
      playerId.value = "";
    data.value = value;
    if (previousWorld !== value.worldToken) {
      count.value = 1;
      x.value = value.spawn.x;
      y.value = value.spawn.y;
      playerId.value = "";
      target.value = "coordinates";
      npcId.value =
        value.npcs.find((n) => n.id === 22)?.id ?? value.npcs[0]?.id;
      result.value = null;
    }
    // Only a successful reread clears the lock and its warning.
    uncertain.value = false;
    failure.value = "";
    return value;
  },
  { server: true },
);
watch(
  () => host.state.serverId,
  () => {
    cancel();
    data.value = null;
  },
  { flush: "sync" },
);
onUnmounted(() => {
  alive = false;
  cancel();
});
const playerOptions = computed(() =>
  (data.value?.players || []).map((p) => ({
    label: p.name,
    value: p.id,
    detail: p.x + ", " + p.y,
    keywords: String(p.id),
  })),
);
const selected = computed(() =>
  data.value?.npcs.find((n) => n.id === npcId.value),
);
const player = computed(() =>
  data.value?.players.find((p) => p.id === playerId.value),
);
const commonIds = [
  22, 50, 4, 266, 222, 35, 668, 17, 46, 1, 113, 657, 134, 127, 125, 262, 245,
  370, 636, 439, 398,
];
const sprite = (npc) =>
  npc ? imageOf({ NPCID: npc.id }) || icon(npcIcons[npc.id]) : "";
const kind = (npc) => (npc?.boss ? "Boss" : npc?.town ? "城镇" : "NPC");
// Search beyond the shortlist when the user starts typing.
watch(query, (value, previous) => {
  if (filter.value === "common" && !previous.trim() && value.trim())
    filter.value = "all";
});
const filtered = computed(() => {
  const term = query.value.trim().toLocaleLowerCase();
  const id = term.match(/^#?0*(\d+)$/);
  const matches = (data.value?.npcs || []).filter(
    (n) =>
      (filter.value === "all" ||
        (filter.value === "common"
          ? commonIds.includes(n.id)
          : filter.value === "town"
            ? n.town
            : n.boss)) &&
      (!term ||
        (id
          ? n.id === Number(id[1])
          : [n.name, n.internalName].some((name) =>
              name?.toLocaleLowerCase().includes(term),
            ))),
  );
  return filter.value === "common"
    ? matches.sort((a, b) => commonIds.indexOf(a.id) - commonIds.indexOf(b.id))
    : matches;
});
const selectionVisible = computed(() =>
  filtered.value.some((npc) => npc.id === npcId.value),
);
function validNumber(n, max) {
  return Number.isInteger(n) && n >= 1 && n <= max;
}
const issues = computed(() => {
  const { width, height } = data.value.world;
  const items = {};
  if (!selected.value) items.npc = "请先从图鉴中选择 NPC";
  else if (!selectionVisible.value)
    items.npc = "已选 NPC 不在当前列表中，请重新选择或清除筛选。";
  if (target.value === "player") {
    if (!player.value)
      items.player = data.value.players.length
        ? "请选择一名在线玩家"
        : "当前没有在线玩家，可改用指定坐标";
  } else {
    if (!validNumber(x.value, width - 2))
      items.x = "X 坐标需为 1 至 " + (width - 2) + " 的整数";
    if (!validNumber(y.value, height - 2))
      items.y = "Y 坐标需为 1 至 " + (height - 2) + " 的整数";
  }
  if (!validNumber(count.value, 20)) items.count = "请输入 1 至 20 的整数数量";
  return items;
});
const issue = computed(() => Object.values(issues.value)[0]);
const valid = computed(() => !issue.value);
const marker = computed(() => {
  if (issues.value.x || issues.value.y || issues.value.player) return null;
  const { width, height } = data.value.world;
  const pos =
    target.value === "player" ? player.value : { x: x.value, y: y.value };
  return {
    left: (pos.x / width) * 100 + "%",
    top: (pos.y / height) * 100 + "%",
  };
});
const destination = computed(() =>
  target.value === "player"
    ? player.value
      ? `${player.value.name} 的实时位置`
      : "尚未选择在线玩家"
    : `X ${x.value} / Y ${y.value} 格`,
);
function resetSpawn() {
  x.value = data.value.spawn.x;
  y.value = data.value.spawn.y;
  target.value = "coordinates";
  confirming.value = false;
}
function choose(npc) {
  npcId.value = npc.id;
  confirming.value = false;
}
watch([npcId, target, x, y, playerId, count, filter, query], () => {
  confirming.value = false;
});
const footer = ref(null);
async function spawn(event) {
  // A double click on the initial button must not also confirm the request.
  if (event.detail > 1) return;
  if (!valid.value || busy.value || uncertain.value || loading.value) return;
  if (!confirming.value) {
    confirming.value = true;
    await nextTick();
    footer.value?.scrollIntoView?.({ block: "nearest" });
    return;
  }
  confirming.value = false;
  busy.value = true;
  failure.value = "";
  result.value = null;
  const serverId = host.state.serverId,
    current = ++generation;
  const body = {
    worldToken: data.value.worldToken,
    requestId: randomId(),
    npcId: npcId.value,
    count: count.value,
    target: target.value,
    ...(target.value === "player"
      ? { playerId: player.value.id, playerToken: player.value.token }
      : { x: x.value, y: y.value }),
  };
  controller = new AbortController();
  const name = selected.value.name;
  try {
    const value = await host.api("/api/world-info/spawn", {
      method: "POST",
      json: body,
      signal: controller.signal,
    });
    if (!alive || current !== generation || serverId !== host.state.serverId)
      return;
    result.value = { ...value, name };
  } catch (err) {
    if (
      !alive ||
      current !== generation ||
      serverId !== host.state.serverId ||
      err.name === "AbortError"
    )
      return;
    // A timeout may occur after the game executes the request. Never automatically retry.
    uncertain.value = ![400, 409].includes(err.status);
    failure.value =
      err.message +
      (uncertain.value
        ? "。生成结果未确认，请先核对游戏内情况，再重新读取；不要重复点击。"
        : "");
  } finally {
    if (current === generation) {
      busy.value = false;
      await nextTick();
      feedback.value?.scrollIntoView?.({ block: "nearest" });
    }
  }
}
</script>
<template>
  <section
    ref="spawner"
    tabindex="-1"
    class="spawner"
    aria-label="NPC 生成器"
    @keydown.esc="confirming = false"
  >
    <div v-if="loading && !data" class="generator-empty" role="status">
      正在读取 NPC 名单与出生点…
    </div>
    <div v-else-if="error && !data" class="generator-empty" role="alert">
      {{ error }}<button class="spawn-button" @click="refresh">重新读取</button>
    </div>
    <template v-else-if="data">
      <PanelScene
        village
        v-model="query"
        title="NPC 生成器"
        label="搜索 NPC 名称或 ID"
        placeholder="搜索名称、英文名或编号，如 #050"
      />
      <div class="spawn-layout">
        <section class="npc-library" aria-label="NPC 名单">
          <header class="library-head">
            <div><h2>NPC 图鉴</h2></div>
            <button
              class="text-action"
              :disabled="loading || busy"
              @click="refresh"
            >
              <WorldIcon name="refresh" />{{ loading ? "读取中…" : "刷新名单" }}
            </button>
          </header>

          <div class="library-toolbar">
            <div class="library-filters" aria-label="NPC 筛选">
              <button
                v-for="[id, label] in [
                  ['common', '常用'],
                  ['all', '全部'],
                  ['town', '城镇'],
                  ['boss', 'Boss'],
                ]"
                :key="id"
                :aria-pressed="filter === id"
                @click="filter = id"
              >
                {{ label }}
              </button>
            </div>
            <span class="library-count"
              >{{ filtered.length }} / {{ data.npcs.length }}</span
            >
          </div>
          <div
            class="npc-results"
            :key="filter + ':' + query"
            role="region"
            aria-label="NPC 名单滚动区域"
            tabindex="0"
          >
            <button
              v-for="npc in filtered"
              :key="npc.id"
              class="npc-option"
              :class="{ selected: npcId === npc.id }"
              :aria-pressed="npcId === npc.id"
              :disabled="busy"
              @click="choose(npc)"
            >
              <span class="npc-id">#{{ String(npc.id).padStart(3, "0") }}</span
              ><span
                v-if="npcId === npc.id"
                class="selection-mark"
                aria-hidden="true"
                ><svg viewBox="0 0 16 16"><path d="m4 8 3 3 5-6" /></svg
              ></span>
              <span class="npc-art" aria-hidden="true"
                ><img
                  v-if="sprite(npc)"
                  :class="{ worm: [13, 134].includes(npc.id) }"
                  :src="sprite(npc)"
                  alt=""
                  loading="lazy" /><span
                  v-else
                  class="entity-placeholder"
                  :class="{ town: npc.town }"
                  ><svg viewBox="0 0 40 40">
                    <template v-if="npc.town">
                      <path d="M14 8h12v12H14zM10 24h20v12H10z" />
                      <path d="M17 12h1m5 0h1" class="entity-detail" />
                    </template>
                    <template v-else>
                      <path d="M12 10h16v4h5v16h-5v4H12v-4H7V14h5z" />
                      <path d="M14 20h2m8 0h2M16 27h8" class="entity-detail" />
                    </template></svg></span
              ></span>
              <span class="npc-name"
                ><strong>{{ npc.name || npc.internalName }}</strong
                ><small>{{ npc.internalName }}</small></span
              >
            </button>
            <p v-if="!filtered.length" class="no-results">
              没有匹配的 NPC。<button
                class="text-action"
                @click="
                  filter = 'all';
                  query = '';
                "
              >
                查看全部
              </button>
            </p>
          </div>
          <button
            v-if="selected && selectionVisible"
            class="jump-settings"
            @click="jumpTo(inspector)"
          >
            <span>已选 · {{ selected.name || selected.internalName }}</span
            ><strong>设置生成位置<WorldIcon name="right" /></strong>
          </button>
        </section>
        <section
          ref="inspector"
          tabindex="-1"
          class="spawn-inspector"
          aria-label="生成设置"
        >
          <div
            class="spawn-inspector-scroll"
            tabindex="0"
            aria-label="生成设置滚动区域"
            role="region"
          >
            <header class="selection-summary">
              <span class="selected-emblem" aria-hidden="true"
                ><img
                  v-if="sprite(selected)"
                  :src="sprite(selected)"
                  alt="" /><WorldIcon
                  v-else
                  :name="selected?.town ? 'npc' : 'basic'"
              /></span>
              <div>
                <span class="section-caption">{{
                  selected
                    ? kind(selected) + " / #" + selected.id
                    : "已选择实体"
                }}</span>
                <h2>{{ selected?.name || "选择一个 NPC" }}</h2>
                <p>
                  {{
                    selected && !selectionVisible
                      ? "不在当前列表中"
                      : selected?.internalName
                  }}
                </p>
              </div>
              <button class="jump-list text-action" @click="jumpTo(spawner)">
                返回图鉴
              </button>
            </header>
            <div class="spawn-section">
              <div class="section-label">
                <h3>生成位置</h3>
                <span>坐标单位：格</span>
              </div>
              <div class="destination-tabs" aria-label="生成位置类型">
                <button
                  :aria-pressed="target === 'coordinates'"
                  :disabled="busy"
                  @click="target = 'coordinates'"
                >
                  指定坐标</button
                ><button
                  :aria-pressed="target === 'player'"
                  :disabled="busy"
                  @click="target = 'player'"
                >
                  跟随玩家
                </button>
              </div>
              <template v-if="target === 'coordinates'"
                ><div class="coordinate-inputs">
                  <label
                    >X 坐标<input
                      v-model.number="x"
                      type="number"
                      step="1"
                      min="1"
                      :max="data.world.width - 2"
                      :disabled="busy"
                      aria-label="X 坐标"
                      :aria-invalid="!!issues.x" /></label
                  ><label
                    >Y 坐标<input
                      v-model.number="y"
                      type="number"
                      step="1"
                      min="1"
                      :max="data.world.height - 2"
                      :disabled="busy"
                      aria-label="Y 坐标"
                      :aria-invalid="!!issues.y"
                  /></label>
                </div>
                <div class="spawn-origin">
                  <span>出生点 {{ data.spawn.x }}, {{ data.spawn.y }}</span
                  ><button
                    class="text-action"
                    :disabled="busy"
                    @click="resetSpawn"
                  >
                    使用出生点
                  </button>
                </div></template
              >
              <template v-else
                ><div class="player-select">
                  <label for="spawn-player">在线玩家</label
                  ><UiSelect
                    id="spawn-player"
                    v-model="playerId"
                    :disabled="busy || loading"
                    label="目标玩家"
                    :options="playerOptions"
                    search-label="搜索玩家昵称或 ID"
                    :placeholder="
                      data.players.length
                        ? '选择一名在线玩家'
                        : '当前没有在线玩家'
                    "
                  />
                </div>
                <p class="spawn-helper">
                  点击生成时读取玩家实时位置；玩家离线或重连后需重新选择。
                </p></template
              >
            </div>
            <div class="spawn-section quantity-row">
              <div>
                <h3>生成数量</h3>
                <p>单次 1–20 个</p>
              </div>
              <div class="quantity-controls">
                <button
                  v-for="n in [1, 5, 10, 20]"
                  :key="n"
                  :aria-label="'设为 ' + n + ' 个'"
                  :aria-pressed="count === n"
                  :disabled="busy"
                  @click="
                    count = n;
                    confirming = false;
                  "
                >
                  {{ n }}</button
                ><input
                  v-model.number="count"
                  type="number"
                  min="1"
                  max="20"
                  step="1"
                  :disabled="busy"
                  aria-label="生成数量"
                  :aria-invalid="!!issues.count"
                />
              </div>
            </div>
            <div class="location-preview" aria-label="生成目标预览">
              <div class="plane" aria-hidden="true">
                <i v-if="marker" :style="marker"></i>
              </div>
              <div>
                <strong>{{
                  issues.x || issues.y ? "请检查生成坐标" : destination
                }}</strong
                ><small
                  >世界尺寸 {{ data.world.width }} ×
                  {{ data.world.height }} 格</small
                >
              </div>
            </div>
            <p v-if="error" class="spawn-warning" role="alert">
              {{ error }}，当前名单可能已过期。
            </p>
            <p v-if="failure" ref="feedback" class="spawn-warning" role="alert">
              {{ failure }}
            </p>
            <div
              v-if="result"
              ref="feedback"
              class="spawn-result"
              role="status"
            >
              <strong
                >上次生成 · {{ result.spawned }}/{{ result.requested }} 个
                {{ result.name }}</strong
              ><span>{{ result.message }}</span
              ><small
                >生成位置 {{ result.x }}, {{ result.y }} 格{{
                  result.player ? " · " + result.player : ""
                }}</small
              >
            </div>
          </div>
          <footer ref="footer" class="spawn-footer">
            <p v-if="issue" role="status" class="spawn-issue">{{ issue }}</p>
            <p v-else-if="confirming" class="spawn-confirm" role="status">
              确认生成 {{ count }} 个「{{
                selected.name || selected.internalName
              }}
              #{{ selected.id }}」至 {{ destination }}？
            </p>
            <p v-else-if="uncertain" class="spawn-issue">
              请核对游戏内结果，再刷新名单。
            </p>
            <p v-else-if="selected?.boss" class="spawn-issue">
              已选 Boss，确认后将直接在游戏中生成。
            </p>
            <p v-else>确认后立即生成，不会提交世界草稿。</p>
            <div class="spawn-actions">
              <button
                v-if="confirming"
                class="cancel-spawn"
                @click="confirming = false"
              >
                取消
              </button>
              <button
                class="spawn-button primary"
                :disabled="!valid || busy || uncertain || loading"
                @click="spawn"
              >
                {{ busy ? "正在生成…" : confirming ? "确认生成" : "生成 NPC"
                }}<WorldIcon name="right" />
              </button>
            </div>
          </footer>
        </section>
      </div>
    </template>
  </section>
</template>
<style scoped>
.spawner {
  --space: clamp(13px, 1.5cqw, 20px);
  display: flex;
  flex-direction: column;
  gap: var(--space);
  flex: 1;
  min-height: 0;
  min-width: 0;
}
.spawn-layout {
  display: grid;
  gap: var(--space);
  grid-template-columns: minmax(0, 1fr) clamp(320px, 30cqw, 396px);
  grid-template-rows: minmax(0, 1fr);
  flex: 1;
  min-height: 0;
}
.npc-library,
.spawn-inspector {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  border: 1px solid var(--border);
  border-radius: 16px;
  background: var(--surface-solid);
  overflow: hidden;
}
.npc-library {
  padding: var(--space);
  padding-bottom: 10px;
}
h2,
h3,
p {
  margin: 0;
}
h2 {
  font-size: 17px;
}
h3 {
  font-size: 14px;
}
.library-head,
.library-toolbar,
.library-filters,
.selection-summary,
.section-label,
.destination-tabs,
.spawn-origin,
.quantity-row,
.quantity-controls,
.location-preview,
.spawn-button,
.text-action {
  display: flex;
  align-items: center;
  gap: 8px;
}
.library-head,
.library-toolbar,
.section-label,
.spawn-origin,
.quantity-row,
.spawn-button {
  justify-content: space-between;
}
.text-action {
  font-size: 12px;
  color: var(--muted);
  background: none;
  padding: 4px 0;
  border: 0;
  white-space: nowrap;
  gap: 5px;
}
.text-action svg {
  width: 15px;
}
.text-action:hover:not(:disabled) {
  background: transparent;
  color: var(--accent);
}
.library-toolbar {
  margin: 12px 0;
}
.library-filters {
  gap: 4px;
}
.library-filters button,
.destination-tabs button,
.quantity-controls button {
  color: var(--muted);
  background: transparent;
  border: 1px solid transparent;
  padding: 6px 13px;
  font-size: 13px;
}
.library-filters [aria-pressed="true"],
.destination-tabs [aria-pressed="true"],
.quantity-controls [aria-pressed="true"] {
  color: var(--accent);
  border-color: color-mix(in srgb, var(--primary) 34%, var(--border));
  background: color-mix(in srgb, var(--primary) 14%, var(--input));
}
.library-count {
  color: var(--subtle);
  font-size: 12px;
}
.npc-results,
.spawn-inspector-scroll {
  min-height: 0;
  flex: 1;
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: var(--border) transparent;
}
.npc-results {
  display: grid;
  align-content: start;
  grid-template-columns: repeat(auto-fill, minmax(123px, 1fr));
  gap: 10px;
  padding: 3px 6px 6px 2px;
}
.npc-option {
  display: flex;
  min-width: 0;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  position: relative;
  gap: 5px;
  padding: 18px 6px 10px;
  min-height: 128px;
  border-radius: 12px;
  background: var(--input);
  border: 1px solid var(--border-light);
}
.npc-option:hover:not(:disabled) {
  background: var(--surface-raised);
  border-color: var(--accent);
}
.npc-option.selected {
  border-color: var(--ok);
  background:
    radial-gradient(
      ellipse at 50% 40%,
      color-mix(in srgb, var(--ok) 14%, transparent),
      transparent 80%
    ),
    var(--input);
}
.npc-id {
  position: absolute;
  top: 7px;
  left: 9px;
  font: 10px var(--mono);
  color: var(--subtle);
}
.selection-mark {
  position: absolute;
  top: 8px;
  right: 8px;
  width: 16px;
  height: 16px;
  display: grid;
  place-items: center;
  background: var(--ok);
  color: var(--surface-solid);
  border-radius: 50%;
}
.selection-mark svg {
  width: 13px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
}
.npc-art,
.selected-emblem,
.entity-placeholder {
  display: grid;
  place-items: center;
}
.npc-art {
  height: 58px;
}
.npc-art img,
.selected-emblem img {
  width: 50px;
  height: 50px;
  object-fit: contain;
  image-rendering: pixelated;
  filter: drop-shadow(0 4px 4px #04061342);
}
.npc-art .worm {
  transform: rotate(-38deg) scale(1.24);
}
.entity-placeholder svg {
  width: 38px;
  fill: color-mix(in srgb, var(--accent) 18%, var(--surface-raised));
  stroke: var(--accent);
  stroke-width: 1.3;
}
.entity-placeholder.town svg {
  stroke: var(--ok);
  fill: color-mix(in srgb, var(--ok) 15%, var(--surface-raised));
}
.entity-detail {
  fill: none;
  stroke-width: 2;
}
.npc-name {
  display: grid;
  width: 100%;
  gap: 3px;
}
.npc-name strong,
.npc-name small {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.npc-name strong {
  font-size: 13px;
  font-weight: 550;
}
.npc-name small,
.selection-summary p {
  font: 11px var(--mono);
  color: var(--subtle);
}
.no-results,
.generator-empty {
  grid-column: 1/-1;
  padding: 35px 0;
  color: var(--muted);
  text-align: center;
}
.spawn-inspector-scroll {
  padding: 14px var(--space);
}
.selection-summary {
  gap: 14px;
  min-width: 0;
}
.selected-emblem {
  flex: none;
  width: 64px;
  height: 64px;
  background: color-mix(in srgb, var(--ok) 8%, var(--input));
  border: 1px solid color-mix(in srgb, var(--ok) 32%, var(--border));
  border-radius: 13px;
  color: var(--ok);
}
.selected-emblem img {
  width: 43px;
  height: 43px;
}
.selected-emblem svg {
  width: 34px;
  height: 34px;
}
.selection-summary > div {
  overflow-wrap: anywhere;
}
.section-caption {
  color: var(--muted);
  font-size: 11px;
}
.selection-summary h2 {
  margin: 1px 0 4px;
}
.spawn-section {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--border);
}
.section-label {
  margin-bottom: 10px;
}
.section-label span,
.spawn-origin,
.quantity-row p,
.spawn-helper,
.spawn-footer p,
.location-preview small {
  font-size: 12px;
  color: var(--muted);
}
.destination-tabs {
  gap: 3px;
  background: var(--input);
  border-radius: 9px;
  padding: 3px;
  margin-bottom: 10px;
}
.destination-tabs button {
  flex: 1;
  padding: 6px;
}
.coordinate-inputs {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.spawn-section label {
  margin-bottom: 0;
}
.spawn-section input {
  width: 100%;
  min-width: 0;
  color: var(--text);
  font: 14px var(--mono);
  padding: 7px 10px;
}
.player-select :deep(.ui-select) {
  width: 100%;
  margin-top: 6px;
}
.spawn-origin {
  margin-top: 4px;
  flex-wrap: wrap;
}
.spawn-origin button {
  color: var(--accent);
}
.quantity-row {
  flex-wrap: wrap;
}
.quantity-controls {
  gap: 4px;
}
.quantity-controls button {
  min-width: 31px;
  padding: 6px;
  border-color: var(--border);
}
.quantity-controls input {
  width: 62px;
}
.location-preview {
  background: var(--input);
  border-radius: 10px;
  padding: 6px 12px;
  gap: 14px;
  margin-top: 10px;
  overflow-wrap: anywhere;
}
.location-preview small {
  display: block;
  font-size: 11px;
}
.plane {
  position: relative;
  width: 74px;
  flex: none;
  height: 38px;
  border: 1px solid var(--border);
  border-radius: 5px;
  background:
    repeating-linear-gradient(0deg, transparent 0 8px, var(--border) 8px 9px),
    repeating-linear-gradient(90deg, transparent 0 8px, var(--border) 8px 9px);
}
.plane i {
  position: absolute;
  width: 7px;
  height: 7px;
  background: var(--ok);
  border-radius: 50%;
  transform: translate(-50%, -50%);
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--ok) 19%, transparent);
}
.spawn-warning,
.spawn-result,
.spawn-helper {
  margin-top: 10px;
  line-height: 1.6;
  font-size: 12px;
}
.spawn-warning,
.spawn-footer .spawn-confirm {
  color: var(--warn);
}
.spawn-result {
  display: grid;
  color: var(--ok);
}
.spawn-footer {
  padding: 10px var(--space) 14px;
  border-top: 1px solid var(--border);
  background: var(--surface-solid);
}
.spawn-footer p {
  margin-bottom: 9px;
  overflow-wrap: anywhere;
}
.spawn-button.primary {
  width: 100%;
  min-height: 40px;
  background: var(--gradient-primary);
  color: white;
  font-weight: 600;
  border: none;
}
@container world (max-width:800px) {
  .spawner {
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .spawn-layout {
    display: flex;
    flex-direction: column;
    flex: none;
  }
  .npc-library {
    flex: none;
  }
  .npc-results {
    flex: 0 1 auto;
    max-height: clamp(140px, calc(100dvh - 427px), 252px);
    grid-template-columns: repeat(auto-fill, minmax(94px, 1fr));
    gap: 7px;
  }
  .npc-option {
    min-height: 113px;
    padding: 17px 5px 9px;
  }
  .npc-name strong {
    font-size: 12px;
  }
  .npc-name small {
    font-size: 10px;
  }
  .npc-art {
    height: 50px;
  }
  .npc-art img {
    width: 40px;
    height: 40px;
  }
  .library-filters button {
    padding: 6px 8px;
    font-size: 12px;
  }
  .library-count {
    font-size: 11px;
  }
  .spawn-inspector-scroll {
    overflow: visible;
    flex: none;
  }
}
@container world (max-width:365px) {
  .library-toolbar {
    gap: 2px;
  }
  .library-filters {
    gap: 1px;
  }
  .library-filters button {
    padding: 5px;
  }
  .npc-results {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-height: 600px) {
  .spawner {
    overflow: auto;
  }
  .spawn-layout {
    min-height: 400px;
  }
}
.spawn-actions {
  display: flex;
  gap: 9px;
}
.cancel-spawn {
  padding: 6px 17px;
  flex: none;
  font-size: 13px;
}
.spawn-footer .spawn-issue {
  color: var(--warn);
}
.spawn-section input[aria-invalid="true"] {
  border-color: var(--danger);
}
.no-results .text-action {
  display: inline-flex;
  color: var(--accent);
}
.jump-settings,
.jump-list {
  display: none;
}
@container world (max-width:800px) {
  .jump-settings {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    color: var(--text);
    font-size: 12px;
    flex: none;
    margin-top: 8px;
    min-height: 37px;
    padding: 6px 9px;
    border: 1px solid color-mix(in srgb, var(--accent) 25%, var(--border));
    background: color-mix(in srgb, var(--accent) 9%, var(--input));
  }
  .jump-settings span {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .jump-settings strong {
    display: flex;
    align-items: center;
    flex: none;
    font-weight: 500;
    color: var(--accent);
  }
  .jump-settings svg {
    width: 14px;
    transform: rotate(90deg);
  }
  .jump-list {
    display: flex;
    flex: none;
    margin-left: auto;
    color: var(--accent);
  }
  .selection-summary > div {
    min-width: 0;
  }
}
</style>
