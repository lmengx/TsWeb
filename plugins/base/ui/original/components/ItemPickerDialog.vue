<script setup>
import { computed, ref, watch } from "vue";
import BaseDialog from "./BaseDialog.vue";
import ItemPrefixSelect from "./ItemPrefixSelect.vue";

const props = defineProps({
  show: Boolean,
  items: { type: Array, default: () => [] },
  selectedId: { type: Number, default: 0 },
  loading: Boolean,
  multiple: Boolean,
  player: String,
  prefixes: { type: Array, default: () => [] },
  busy: Boolean,
  results: { type: Array, default: () => [] },
  error: String,
  uncertain: Boolean,
});
const emit = defineEmits(["close", "select", "retry", "submit", "reset"]);
const query = ref("");
const visibleCount = ref(100);
const imageErrors = ref(new Set());
const resultsArea = ref(null);
const searchInput = ref(null);
const selection = ref([]);
const selectionNote = ref("");
const selectedIds = computed(
  () => new Set(selection.value.map((item) => item.id)),
);
const outcomes = computed(
  () => new Map(props.results.map((item) => [item.id, item])),
);
const isSelected = (id) =>
  props.multiple ? selectedIds.value.has(id) : props.selectedId === id;
const completed = (id) =>
  ["success", "unknown"].includes(outcomes.value.get(id)?.status);
const pendingItems = computed(() =>
  selection.value.filter((item) => !completed(item.id)),
);
const validAmount = (value) =>
  Number.isInteger(value) && value >= 1 && value <= 2147483647;
const canSubmit = computed(
  () =>
    !props.busy &&
    !props.uncertain &&
    !props.results.some((item) => item.status === "unknown") &&
    pendingItems.value.length > 0 &&
    pendingItems.value.every((item) => validAmount(item.amount)),
);
const totalAmount = computed(() =>
  selection.value.reduce(
    (total, item) => total + (validAmount(item.amount) ? item.amount : 0),
    0,
  ),
);
function toggleItem(item) {
  if (!props.multiple) {
    emit("select", item);
    return;
  }
  if (props.busy || completed(item.id)) return;
  if (selectedIds.value.has(item.id))
    selection.value = selection.value.filter((row) => row.id !== item.id);
  else if (selection.value.length < 100)
    selection.value.push({ ...item, amount: 1, prefix: 0 });
  else selectionNote.value = "每批最多选择 100 种物品";
}
function resetSelection() {
  if (props.busy) return;
  selection.value = [];
  selectionNote.value = "";
  emit("reset");
}
function submit() {
  if (canSubmit.value)
    emit(
      "submit",
      pendingItems.value.map(({ id, amount, prefix }) => ({
        id,
        amount,
        prefix,
      })),
    );
}
const outcomeLabel = (status) =>
  ({
    success: "已给予",
    failed: "未成功",
    unknown: "结果待确认",
    "not-sent": "尚未发送",
  })[status];
const catalog = computed(() =>
  props.items
    .filter((item) => item.id > 0)
    .map((item) => ({
      item,
      id: String(item.id),
      chinese: String(item.chinese || "").toLowerCase(),
      english: String(item.english || "").toLowerCase(),
    }))
    .sort((a, b) => a.item.id - b.item.id),
);

// Bounded one-character typo matching; numeric IDs always match literally.
function nearWord(text, word) {
  if (Math.abs(text.length - word.length) > 1 || word.length < 3) return false;
  let a = 0,
    b = 0,
    edits = 0;
  while (a < text.length && b < word.length) {
    if (text[a] === word[b]) {
      a++;
      b++;
      continue;
    }
    if (++edits > 1) return false;
    if (text.length >= word.length) a++;
    if (word.length >= text.length) b++;
  }
  return edits + (a < text.length || b < word.length ? 1 : 0) <= 1;
}
const matches = computed(() => {
  const search = query.value.trim().toLowerCase();
  if (!search) return { items: catalog.value, fuzzy: false };
  const words = search.split(/\s+/);
  const exact = catalog.value.filter((entry) =>
    words.every(
      (word) =>
        entry.id.includes(word) ||
        entry.chinese.includes(word) ||
        entry.english.includes(word),
    ),
  );
  if (exact.length) {
    // Prefer an exact ID over other IDs containing the same digits.
    return {
      items: exact
        .filter((entry) => entry.id === search)
        .concat(exact.filter((entry) => entry.id !== search)),
      fuzzy: false,
    };
  }
  return {
    items: catalog.value.filter((entry) =>
      words.every(
        (word) =>
          entry.id.includes(word) ||
          entry.chinese.includes(word) ||
          entry.english.includes(word) ||
          (!/^\d+$/.test(word) &&
            [entry.chinese, ...entry.english.split(/\s+/)].some((name) =>
              nearWord(name, word),
            )),
      ),
    ),
    fuzzy: true,
  };
});
const visibleItems = computed(() =>
  matches.value.items.slice(0, visibleCount.value),
);
watch(query, () => {
  visibleCount.value = 100;
  if (resultsArea.value) resultsArea.value.scrollTop = 0;
});
watch(
  () => props.show,
  (show) => {
    if (show) {
      query.value = "";
      visibleCount.value = 100;
      selection.value = [];
      selectionNote.value = "";
    }
  },
);
</script>

<template>
  <BaseDialog
    :show="show"
    :title="multiple ? '给予物品' : '选择物品'"
    wide
    :workspace="multiple"
    :close-disabled="busy"
    @close="!busy && emit('close')"
  >
    <div class="picker-workspace" :class="{ 'is-multiple': multiple }">
      <div class="picker-catalog">
        <div class="picker-search">
          <svg
            width="19"
            height="19"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            aria-hidden="true"
          >
            <circle cx="10.5" cy="10.5" r="6.5" />
            <path d="m16 16 4.5 4.5" />
          </svg>
          <input
            ref="searchInput"
            v-model="query"
            data-autofocus
            class="picker-search-input"
            aria-label="搜索物品"
            placeholder="搜索物品名称或ID（支持多词）..."
            autocomplete="off"
          />
          <button
            v-if="query"
            class="picker-clear"
            type="button"
            aria-label="清空搜索"
            @click="
              query = '';
              searchInput?.focus();
            "
          >
            ×
          </button>
        </div>
        <p class="picker-hint" role="status" aria-live="polite">
          <template v-if="loading">正在加载物品…</template>
          <template v-else-if="matches.fuzzy && matches.items.length"
            >没有精确匹配，找到 {{ matches.items.length }} 个相近物品</template
          >
          <template v-else
            >{{ query.trim() ? "找到" : "全部" }}
            {{ matches.items.length }} 个物品<span v-if="matches.items.length">
              · {{ multiple ? "点击卡片多选" : "点击卡片选择" }}</span
            ></template
          >
        </p>
        <div ref="resultsArea" class="picker-results" :aria-busy="loading">
          <div v-if="!loading && !items.length" class="picker-empty">
            <span>物品数据暂不可用</span
            ><button class="picker-more" type="button" @click="emit('retry')">
              重新加载
            </button>
          </div>
          <div
            v-else-if="!loading && !matches.items.length"
            class="picker-empty"
          >
            <span>未找到匹配的物品</span
            ><small>试试中文名、英文名或物品 ID</small>
          </div>
          <div v-else class="picker-grid">
            <button
              v-for="{ item } in visibleItems"
              :key="item.id"
              type="button"
              class="picker-card"
              :class="{ 'is-selected': isSelected(item.id) }"
              :aria-pressed="isSelected(item.id)"
              :disabled="multiple && (busy || completed(item.id))"
              :data-item-id="item.id"
              @click="toggleItem(item)"
            >
              <span
                v-if="multiple || isSelected(item.id)"
                class="picker-selected"
                aria-hidden="true"
              >
                <svg v-if="isSelected(item.id)" width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="m4 10 4 4 8-8" /></svg>
              </span>
              <span class="picker-image"
                ><img
                  v-if="!imageErrors.has(item.id)"
                  :src="`/plugins/data-items/client/img/img/Item_${item.id}.png`"
                  alt=""
                  loading="lazy"
                  decoding="async"
                  @error="imageErrors.add(item.id)"
                /><span v-else class="picker-image-fallback">{{
                  item.id
                }}</span></span
              >
              <span class="picker-name">{{
                item.chinese || item.english || `物品 ${item.id}`
              }}</span>
              <span class="picker-id">ID: {{ item.id }}</span>
              <span class="picker-english">{{ item.english }}</span>
            </button>
          </div>
          <button
            v-if="!loading && visibleCount < matches.items.length"
            type="button"
            class="picker-more"
            @click="visibleCount += 100"
          >
            加载更多（已显示 {{ visibleItems.length }} /
            {{ matches.items.length }}）
          </button>
        </div>
      </div>
      <div v-if="multiple" class="picker-selection" role="region" aria-label="已选物品清单">
        <div class="selection-header">
          <div>
            <h4>
              待给予清单 <span>{{ selection.length }}</span>
            </h4>
            <p>给予 {{ player }} · 共 {{ totalAmount }} 个</p>
          </div>
          <button
            type="button"
            class="selection-reset"
            :disabled="busy || !selection.length"
            @click="resetSelection"
          >
            {{ results.length ? "新建批次" : "清空" }}
          </button>
        </div>
        <p v-if="!selection.length" class="selection-empty">
          从左侧选择物品<br /><small
            >添加后可分别设置数量与前缀，提交前不会发放</small
          >
        </p>
        <div v-else class="selection-list">
          <article
            v-for="item in selection"
            :key="item.id"
            class="selection-row"
            :data-selected-id="item.id"
          >
            <div class="selection-item-heading">
              <span class="selection-icon"
                ><img
                  v-if="!imageErrors.has(item.id)"
                  :src="`/plugins/data-items/client/img/img/Item_${item.id}.png`"
                  alt=""
                  @error="imageErrors.add(item.id)"
                /><small v-else>{{ item.id }}</small></span
              >
              <div class="selection-item-name">
                <strong>{{ item.chinese || item.english }}</strong
                ><small>ID: {{ item.id }}</small>
              </div>
              <button
                type="button"
                class="selection-remove"
                :aria-label="`移除${item.chinese || item.english}`"
                :disabled="busy || completed(item.id)"
                @click="toggleItem(item)"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6" /></svg>
              </button>
            </div>
            <div class="selection-fields">
              <label
                >数量<input
                  v-model.number="item.amount"
                  :aria-label="`${item.chinese || item.english}的数量`"
                  type="number"
                  min="1"
                  max="2147483647"
                  step="1"
                  :disabled="busy || completed(item.id)"
                  :aria-invalid="!validAmount(item.amount)" /></label
              ><label
                >前缀<ItemPrefixSelect
                  v-model="item.prefix"
                  :prefixes="prefixes"
                  :aria-label="`${item.chinese || item.english}的前缀`"
                  :disabled="busy || completed(item.id)"
                /></label
              >
            </div>
            <small v-if="!validAmount(item.amount)" class="selection-error"
            >数量须为 1–2147483647 的整数</small
            >
            <p
              v-if="outcomes.has(item.id)"
              class="selection-outcome"
              :class="outcomes.get(item.id).status"
            >
              {{ outcomeLabel(outcomes.get(item.id).status)
              }}<span v-if="outcomes.get(item.id).status !== 'success'">
                · {{ outcomes.get(item.id).message }}</span
              >
            </p>
          </article>
        </div>
        <p v-if="selectionNote" class="selection-error" role="status">
          {{ selectionNote }}
        </p>
        <p v-if="error" class="selection-error" role="alert">{{ error }}</p>
        <p v-if="results.length" class="selection-summary" role="status">
          已给予
          {{ results.filter((item) => item.status === "success").length }} /
          {{ results.length }} 种物品<span
            v-if="
              uncertain || results.some((item) => item.status === 'unknown')
            "
            >，请检查背包后再操作，避免重复发放</span
          >
        </p>
      </div>
    </div>
    <template v-if="multiple" #footer>
      <span class="selection-footer-hint">{{
        busy ? "正在统一提交，请稍候…" : "核对清单后，一次提交整批物品"
      }}</span>
      <button
        type="button"
        class="selection-cancel"
        :disabled="busy"
        @click="emit('close')"
      >
        {{ results.length ? "关闭" : "取消" }}
      </button>
      <button
        type="button"
        class="selection-submit"
        :disabled="!canSubmit"
        @click="submit"
      >
        {{
          busy
            ? "正在给予…"
            : uncertain || results.some((item) => item.status === 'unknown')
              ? "请先核对背包"
              : results.length && !pendingItems.length
                ? "已完成"
                : `${results.length ? '重试 / 给予' : '给予'} ${pendingItems.length} 种物品`
        }}
      </button>
    </template>
  </BaseDialog>
</template>

<style scoped>
.picker-workspace,
.picker-catalog {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  min-width: 0;
}
.picker-workspace.is-multiple {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(290px, 0.76fr);
  gap: 24px;
  overflow: hidden;
}
.picker-selection {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  border-left: 1px solid var(--border-color);
  padding-left: 24px;
}
.selection-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-shrink: 0;
  padding-bottom: 14px;
}
.selection-header h4 {
  margin: 0 0 6px;
  font-size: 14px;
}
.selection-header h4 span {
  color: var(--accent-primary);
  margin-left: 5px;
}
.selection-header p {
  margin: 0;
  color: var(--text-muted);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.selection-reset,
.selection-remove {
  border: 0;
  color: var(--text-muted);
  background: transparent;
  cursor: pointer;
  font: inherit;
  font-size: 12px;
  padding: 5px;
  flex-shrink: 0;
}
.selection-remove {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 1px solid color-mix(in srgb, var(--text-secondary) 45%, var(--border-color));
  border-radius: 8px;
  color: var(--text-secondary);
  background: var(--bg-secondary);
  transition: border-color 140ms, background-color 140ms, color 140ms;
}
.selection-remove:hover:not(:disabled) {
  color: var(--accent-error);
  border-color: color-mix(in srgb, var(--accent-error) 60%, var(--border-color));
  background: color-mix(in srgb, var(--accent-error) 9%, var(--bg-secondary));
}
.selection-remove:focus-visible {
  outline: 2px solid var(--accent-primary);
  outline-offset: 2px;
}
.selection-list {
  overflow-y: auto;
  min-height: 0;
  overscroll-behavior: contain;
  padding: 3px;
}
.selection-row {
  border: 1px solid var(--border-light);
  border-radius: 12px;
  padding: 12px;
  background: var(--bg-tertiary);
  margin-bottom: 10px;
}
.selection-item-heading {
  display: flex;
  gap: 10px;
  align-items: center;
  margin-bottom: 12px;
}
.selection-icon {
  width: 36px;
  height: 36px;
  display: grid;
  place-items: center;
  flex-shrink: 0;
  border-radius: 8px;
  background: var(--bg-secondary);
}
.selection-icon img {
  max-width: 28px;
  max-height: 28px;
  image-rendering: pixelated;
}
.selection-item-name {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 4px;
}
.selection-item-name strong {
  font-size: 13px;
  overflow-wrap: anywhere;
}
.selection-item-name small {
  font-size: 11px;
  color: var(--text-muted);
}
.selection-fields {
  display: grid;
  grid-template-columns: minmax(0, 0.7fr) minmax(0, 1fr);
  gap: 10px;
}
.selection-fields label {
  display: flex;
  flex-direction: column;
  gap: 5px;
  color: var(--text-secondary);
  font-size: 11px;
}
.selection-fields input {
  width: 100%;
  box-sizing: border-box;
  padding: 8px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--bg-secondary);
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
  min-width: 0;
}
.selection-fields input[aria-invalid="true"] {
  border-color: var(--accent-error);
}
.selection-empty {
  margin: auto;
  text-align: center;
  color: var(--text-secondary);
  font-size: 14px;
  line-height: 2;
  padding: 16px;
}
.selection-empty small {
  color: var(--text-muted);
  font-size: 12px;
}
.selection-error,
.selection-outcome {
  font-size: 12px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.selection-error,
.selection-outcome.failed,
.selection-outcome.unknown {
  color: var(--accent-error);
}
.selection-outcome.success {
  color: var(--accent-secondary);
}
.selection-outcome.not-sent {
  color: var(--text-muted);
}
.selection-outcome {
  margin: 8px 0 0;
}
.selection-summary {
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.6;
  flex-shrink: 0;
}
.selection-footer-hint {
  margin-right: auto;
  align-self: center;
  color: var(--text-muted);
  font-size: 12px;
}
.selection-cancel,
.selection-submit {
  padding: 10px 16px;
  border: 1px solid var(--border-color);
  border-radius: 10px;
  background: var(--bg-tertiary);
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.selection-submit {
  background: var(--accent-primary);
  border-color: transparent;
  color: white;
}
.selection-submit:disabled,
.selection-cancel:disabled,
.selection-reset:disabled,
.selection-remove:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
@media (max-width: 720px) {
  .picker-workspace.is-multiple {
    grid-template-columns: 1fr;
    grid-template-rows: minmax(180px, 1fr) minmax(170px, 0.9fr);
    gap: 14px;
    overflow-y: auto;
  }
  .picker-selection {
    border-left: 0;
    border-top: 1px solid var(--border-color);
    padding: 14px 0 0;
  }
  .selection-header {
    padding-bottom: 8px;
  }
  .selection-fields {
    grid-template-columns: minmax(0, 0.7fr) minmax(0, 1fr);
  }
  .selection-footer-hint {
    display: none;
  }
}
.picker-search {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
  border: 1px solid var(--border-color, var(--border));
  border-radius: 12px;
  background: var(--bg-tertiary);
  padding: 0 14px;
  color: var(--text-muted);
  transition:
    border-color 150ms,
    box-shadow 150ms;
}
.picker-search:focus-within {
  border-color: var(--accent-primary);
  box-shadow: 0 0 0 3px
    color-mix(in srgb, var(--accent-primary) 12%, transparent);
}
.picker-search-input {
  padding: 14px 0;
  width: 100%;
  min-width: 0;
  color: var(--text-primary);
  border: 0;
  outline: none;
  background: transparent;
  font: inherit;
  font-size: 14px;
}
.picker-search-input::placeholder {
  color: var(--text-muted);
}
.picker-search-input:focus-visible {
  outline: none;
  box-shadow: none;
}
.picker-clear {
  border: 0;
  background: transparent;
  color: var(--text-muted);
  font-size: 22px;
  cursor: pointer;
  padding: 0 4px;
}
.picker-hint {
  color: var(--text-muted);
  font-size: 12px;
  margin: 12px 0 16px;
  flex-shrink: 0;
}
.picker-results {
  overflow-y: auto;
  min-height: 0;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  padding: 3px;
}
.picker-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(132px, 1fr));
  gap: 10px;
}
.picker-card {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
  padding: 14px 10px 12px;
  border: 1px solid var(--border-light, var(--border));
  border-radius: 12px;
  background: var(--bg-tertiary);
  color: var(--text-primary);
  cursor: pointer;
  min-width: 0;
  font: inherit;
  transition:
    border-color 160ms,
    background-color 160ms,
    transform 160ms ease-out,
    box-shadow 160ms;
}
.picker-card:hover,
.picker-card:focus-visible,
.picker-card.is-selected {
  border-color: var(--accent-primary);
  background: color-mix(in srgb, var(--accent-primary) 8%, var(--bg-tertiary));
}
.picker-card:focus-visible {
  outline: 2px solid var(--accent-primary);
  outline-offset: 2px;
}
@media (hover: hover) {
  .picker-card:hover {
    transform: translateY(-2px);
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.08);
  }
}
.picker-image {
  display: grid;
  place-items: center;
  width: 52px;
  height: 52px;
  margin-bottom: 3px;
  border-radius: 10px;
  background: var(--bg-card, var(--surface-solid));
}
.picker-image img {
  max-width: 38px;
  max-height: 38px;
  object-fit: contain;
  image-rendering: pixelated;
}
.picker-image-fallback {
  color: var(--text-muted);
  font-size: 12px;
}
.picker-name {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.picker-id {
  color: var(--accent-primary);
  font-size: 11px;
}
.picker-english {
  color: var(--text-muted);
  font-size: 11px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.picker-selected {
  position: absolute;
  right: 9px;
  top: 9px;
  display: grid;
  place-items: center;
  box-sizing: border-box;
  border-radius: 6px;
  width: 22px;
  height: 22px;
  border: 1.5px solid color-mix(in srgb, var(--text-secondary) 50%, var(--border-color));
  background: var(--bg-secondary);
  color: var(--text-secondary);
  transition: background-color 150ms, border-color 150ms, box-shadow 150ms;
}
.picker-card:hover:not(:disabled) .picker-selected,
.picker-card:focus-visible .picker-selected {
  border-color: var(--accent-primary);
}
.picker-card.is-selected .picker-selected {
  background: var(--accent-primary);
  border-color: var(--accent-primary);
  color: white;
  box-shadow: 0 2px 6px color-mix(in srgb, var(--accent-primary) 22%, transparent);
}
.picker-card:disabled {
  cursor: not-allowed;
}
.picker-card:disabled .picker-selected {
  opacity: 0.6;
}
.picker-card:disabled:hover {
  transform: none;
  box-shadow: none;
}
.picker-empty {
  min-height: 200px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  color: var(--text-secondary);
  text-align: center;
}
.picker-empty small {
  color: var(--text-muted);
}
.picker-more {
  display: block;
  margin: 16px auto 0;
  padding: 10px 16px;
  border: 1px solid var(--border-color, var(--border));
  border-radius: 10px;
  background: var(--bg-tertiary);
  color: var(--text-secondary);
  cursor: pointer;
  font: inherit;
  font-size: 12px;
}
@media (max-width: 380px) {
  .picker-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }
  .picker-search {
    gap: 7px;
    padding: 0 10px;
  }
  .picker-search-input {
    font-size: 12px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .picker-card,
  .picker-selected,
  .selection-remove {
    transition: none;
  }
  .picker-card:hover {
    transform: none;
  }
}
</style>
