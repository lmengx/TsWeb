<script setup>
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { UiModal } from "@tsweb/client";
import { icon, matchingItems } from "./items.js";

const props = defineProps({
  dictionary: Object,
  items: Array,
  recent: Array,
  slot: Number,
  current: Object,
});
const emit = defineEmits(["choose", "close"]);
const query = ref(""),
  group = ref("all"),
  page = ref(0),
  searchInput = ref(null),
  results = ref(null);
const pageSize = 60;
const tabs = { all: "全部物品", box: "本箱物品", recent: "最近选择" };
const missing = ref(new Set());
const options = computed(() => {
  const dict = props.dictionary.dict;
  const ids =
    group.value === "box"
      ? [...new Set(props.items.map((i) => i.id))]
      : props.recent;
  const list =
    group.value === "all"
      ? props.dictionary.list || []
      : ids.map((id) => ({ id, ...dict?.[id] }));
  return matchingItems(
    list,
    query.value,
    !props.dictionary.list && group.value === "all",
  );
});
const totalPages = computed(() =>
  Math.max(1, Math.ceil(options.value.length / pageSize)),
);
const visible = computed(() =>
  options.value.slice(page.value * pageSize, (page.value + 1) * pageSize),
);
const name = (i) => i.chinese || i.english || "物品";
const emptyText = computed(() => {
  if (query.value.trim()) return "没有匹配的物品";
  if (group.value === "box") return "此箱暂无物品";
  if (group.value === "recent") return "在本次编辑中选过的物品会显示在这里";
  return "未加载物品字典，可直接输入数字 ID";
});
function resetScroll() {
  if (results.value) results.value.scrollTop = 0;
}
watch(options, () => {
  page.value = 0;
  resetScroll();
});
watch(page, resetScroll);
function switchGroup(key) {
  group.value = key;
  query.value = "";
}
function enter(event) {
  if (event.isComposing) return;
  event.preventDefault();
  if (options.value.length === 1) emit("choose", options.value[0].id);
}
onMounted(() =>
  nextTick(() => {
    if (window.matchMedia("(pointer:fine)").matches) searchInput.value?.focus();
  }),
);
</script>
<template>
  <UiModal
    :title="'选择物品 · 第 ' + (slot + 1) + ' 格'"
    @close="emit('close')"
  >
    <div class="picker">
      <div class="lookup">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="10" cy="10" r="7" />
          <path d="m15 15 6 6" />
        </svg>
        <input
          ref="searchInput"
          v-model="query"
          type="search"
          aria-label="搜索物品"
          placeholder="搜索中文名、英文名或物品 ID"
          @keydown.enter="enter"
        />
      </div>
      <div class="groups">
        <button
          type="button"
          v-for="(label, key) in tabs"
          :key="key"
          :aria-pressed="group === key"
          @click="switchGroup(key)"
        >
          {{ label }}
        </button>
        <small aria-live="polite">{{ options.length }} 种物品</small>
      </div>
      <div ref="results" class="options">
        <button
          type="button"
          v-for="item in visible"
          :key="item.id"
          :aria-pressed="item.id === current?.id"
          :title="name(item) + ' · ' + (item.english || '') + ' #' + item.id"
          @click="emit('choose', item.id)"
        >
          <span class="art">
            <img
              v-if="!missing.has(item.id)"
              :src="icon(item.id)"
              loading="lazy"
              alt=""
              @error="missing.add(item.id)"
            />
            <span v-else>?</span>
          </span>
          <span class="label"
            ><b>{{ name(item) }}</b
            ><small>#{{ item.id }}</small></span
          >
        </button>
        <div v-if="!visible.length" class="nothing">
          <span>{{ emptyText }}</span>
          <button v-if="query" type="button" @click="query = ''">
            清除搜索
          </button>
        </div>
      </div>
      <footer>
        <span v-if="current"
          >将替换
          {{ dictionary.dict?.[current.id]?.chinese || "#" + current.id }} ×
          {{ current.stack }}</span
        >
        <span v-else>选择后可设置数量和前缀</span>
        <div class="paging">
          <button type="button" :disabled="!page" @click="page--">
            上一页
          </button>
          <span>{{ page + 1 }} / {{ totalPages }}</span>
          <button
            type="button"
            :disabled="page + 1 >= totalPages"
            @click="page++"
          >
            下一页
          </button>
        </div>
      </footer>
    </div>
  </UiModal>
</template>
<style scoped>
.picker {
  min-width: 0;
  container-type: inline-size;
}
.lookup {
  position: relative;
}
.lookup svg {
  position: absolute;
  left: 13px;
  top: 50%;
  transform: translateY(-50%);
  height: 16px;
  fill: none;
  stroke: var(--muted);
  stroke-width: 1.8;
  stroke-linecap: round;
}
.lookup input {
  width: 100%;
  padding-left: 38px;
}
.groups,
footer,
.paging,
.options button {
  display: flex;
  align-items: center;
  gap: 8px;
}
.groups {
  margin: 14px 0;
}
.groups button {
  background: transparent;
  border-color: transparent;
  box-shadow: none;
  padding: 6px 10px;
  color: var(--muted);
  font-size: 13px;
}
.groups button[aria-pressed="true"] {
  color: var(--accent);
  background: color-mix(in srgb, var(--primary) 14%, transparent);
  font-weight: 600;
}
small,
footer,
.nothing {
  color: var(--muted);
  font-size: 12px;
}
.groups small {
  margin-left: auto;
}
.options {
  height: clamp(148px, calc(85dvh - 265px), 420px);
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  align-content: start;
  gap: 8px;
  overflow: auto;
  overscroll-behavior: contain;
  padding: 3px;
}
.options button {
  padding: 10px;
  min-width: 0;
  text-align: left;
  border-radius: 12px;
  background: var(--input);
  box-shadow: none;
}
.options button:hover,
.options button[aria-pressed="true"] {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--primary) 13%, var(--input));
}
.art {
  height: 40px;
  width: 40px;
  display: grid;
  place-items: center;
  border-radius: 9px;
  background: color-mix(in srgb, var(--primary) 10%, var(--surface-raised));
  flex: none;
}
img {
  width: 29px;
  height: 29px;
  object-fit: contain;
  image-rendering: pixelated;
}
.label {
  display: grid;
  min-width: 0;
  gap: 2px;
}
b {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.3;
  overflow-wrap: anywhere;
}
.nothing {
  grid-column: 1/-1;
  min-height: 140px;
  display: grid;
  align-content: center;
  justify-items: center;
  gap: 10px;
}
footer {
  border-top: 1px solid var(--border);
  padding-top: 14px;
  margin-top: 14px;
  justify-content: space-between;
  flex-wrap: wrap;
}
.paging {
  white-space: nowrap;
}
.paging button {
  padding: 6px 10px;
}
@container (max-width:710px) {
  .options {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
@container (max-width:510px) {
  .options {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 5px;
  }
  .options button {
    gap: 6px;
    padding: 7px 5px;
  }
  .art {
    width: 30px;
    height: 30px;
  }
  img {
    width: 24px;
    height: 24px;
  }
  b,
  .groups button {
    font-size: 12px;
  }
  .groups {
    gap: 2px;
    justify-content: space-between;
  }
  .groups small {
    display: none;
  }
  .groups button {
    padding: 6px;
  }
  .paging {
    width: 100%;
    justify-content: space-between;
  }
  .paging button {
    padding: 6px;
  }
}
@media (max-width: 500px) {
  .picker {
    margin-inline: -12px;
  }
}
</style>
