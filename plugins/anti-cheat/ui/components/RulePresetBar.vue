<script setup>
import { computed, ref } from "vue";
import { UiModal } from "@tsweb/client";
import RulePresetPicker from "./RulePresetPicker.vue";
const props = defineProps({
  manager: { type: Object, required: true },
  kind: String,
  disabled: Boolean,
});
const emit = defineEmits(["create", "select"]);
const opened = ref(false),
  source = ref("default"),
  name = ref(""),
  copyId = ref("");
let suggestedName = "";
const noun = computed(() => (props.kind === "item" ? "物品" : "弹幕"));
const blocked = computed(
  () => props.disabled || props.manager.busy || !props.manager.ready,
);
const options = computed(() => {
  const rows = props.manager.list.map((preset) => ({
    id: preset.id,
    name: preset.name,
    config: preset.config,
  }));
  if (props.manager.drafts.has("") || !props.manager.appliedId)
    rows.unshift({
      id: "",
      name: props.manager.appliedId ? "进入页面时的配置" : "服务器当前配置",
    });
  return rows.map((row) => {
    const draft = props.manager.drafts.get(row.id)?.edit;
    const groups = draft
      ? Object.values(draft.restrictionsMap)
      : (row.config?.限制列表 || []).map(
          (group) =>
            group[props.kind === "item" ? "限制物品" : "限制弹幕"] || [],
        );
    return {
      ...row,
      count: groups.reduce((sum, rules) => sum + rules.length, 0),
      groups: groups.filter((rules) => rules.length).length,
      applied: row.id === props.manager.appliedId,
      dirty: props.manager.changedIds.includes(row.id),
    };
  });
});
const copying = computed(() =>
  options.value.find((option) => option.id === copyId.value),
);
const modes = [
  {
    id: "default",
    title: "默认预设",
    description: "从内置规则开始",
    icon: "M5 4h14v16H5zM8 8h8M8 12h8M8 16h5",
  },
  {
    id: "blank",
    title: "空白配置",
    description: "从零配置规则",
    icon: "M6 3h8l4 4v14H6zM14 3v5h4M9 14h6M12 11v6",
  },
  {
    id: "copy",
    title: "复制已有",
    description: "沿用已有配置",
    icon: "M9 8h11v13H9zM5 16H3V3h11v2",
  },
];
function suggestName() {
  const base = (
    source.value === "copy"
      ? `${copying.value?.name || noun.value} 副本`
      : `${noun.value}${source.value === "default" ? "默认预设" : "空白配置"}`
  ).slice(0, 55);
  let candidate = base,
    index = 2;
  while (props.manager.list.some((preset) => preset.name === candidate))
    candidate = `${base} ${index++}`;
  if (!name.value || name.value === suggestedName) name.value = candidate;
  suggestedName = candidate;
}
function open() {
  source.value = "default";
  copyId.value = props.manager.selectedId;
  name.value = suggestedName = "";
  props.manager.error = "";
  suggestName();
  opened.value = true;
}
function setMode(mode) {
  source.value = mode;
  props.manager.error = "";
  suggestName();
}
function setCopy(id) {
  copyId.value = id;
  props.manager.error = "";
  suggestName();
}
async function submit() {
  if (blocked.value || !name.value.trim()) return;
  const result = await new Promise((resolve) =>
    emit(
      "create",
      {
        source: source.value,
        name: name.value.trim(),
        ...(source.value === "copy" ? { sourceId: copyId.value } : {}),
      },
      resolve,
    ),
  );
  if (result) opened.value = false;
}
</script>

<template>
  <section class="preset-bar" :aria-label="`${noun}配置预设`">
    <div class="preset-toolbar">
      <RulePresetPicker
        :id="`${kind}-preset-select`"
        class="main-preset-picker"
        :model-value="manager.selectedId"
        :options="options"
        :label="`${noun}配置方案`"
        :disabled="blocked"
        :state-label="manager.selectionPending ? '待应用' : '当前应用'"
        :pending="manager.selectionPending"
        @update:model-value="emit('select', $event)"
      />
      <button
        type="button"
        class="preset-new"
        :disabled="blocked"
        data-create="new"
        @click="open"
      >
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <path d="M10 4v12M4 10h12" /></svg
        >新建配置
      </button>
    </div>
    <p class="preset-hint">
      <span v-if="manager.busy">正在处理配置…</span
      ><template v-else
        >切换保留草稿，保存后应用到游戏服。<span v-if="manager.selectionPending"
          >当前仍应用「{{ manager.activeName }}」。</span
        ><span v-if="manager.otherDraftCount"
          >另有 {{ manager.otherDraftCount }} 个草稿。</span
        ></template
      >
    </p>
    <p v-if="manager.error && !opened" class="preset-error" role="alert">
      {{ manager.error
      }}<button
        v-if="!manager.ready"
        type="button"
        :disabled="manager.busy"
        @click="manager.load()"
      >
        重新加载
      </button>
    </p>
    <UiModal
      v-if="opened"
      :title="`新建${noun}配置`"
      :close-on-backdrop="!manager.busy"
      @close="!manager.busy && (opened = false)"
    >
      <form class="preset-form" @submit.prevent="submit">
        <div class="preset-form-body">
          <fieldset class="preset-origin" :disabled="manager.busy">
            <legend>选择创建方式</legend>
            <div class="origin-grid">
              <label
                v-for="mode in modes"
                :key="mode.id"
                class="origin-card"
                :class="{ active: source === mode.id }"
                :data-create="mode.id"
              >
                <input
                  type="radio"
                  :name="`${kind}-preset-source`"
                  :value="mode.id"
                  :checked="source === mode.id"
                  @change="setMode(mode.id)"
                />
                <svg class="origin-icon" viewBox="0 0 24 24" aria-hidden="true">
                  <path :d="mode.icon" />
                </svg>
                <span class="origin-copy"
                  ><strong>{{ mode.title }}</strong
                  ><small>{{ mode.description }}</small></span
                >
                <span class="origin-radio"
                  ><i v-if="source === mode.id"
                /></span>
              </label>
            </div>
          </fieldset>
          <div v-if="source === 'copy'" class="preset-field">
            <label :for="`${kind}-copy-source`">复制来源</label>
            <RulePresetPicker
              :id="`${kind}-copy-source`"
              :model-value="copyId"
              :options="options"
              label="选择要复制的配置"
              :disabled="manager.busy"
              @update:model-value="setCopy"
            />
            <small
              >复制所选配置的检测设置和全部规则，包含当前页面中该配置的未保存草稿。</small
            >
          </div>
          <div class="preset-field">
            <label :for="`${kind}-preset-name`"
              >配置名称 <span>最多 60 个字符</span></label
            >
            <input
              :id="`${kind}-preset-name`"
              v-model="name"
              class="preset-name"
              maxlength="60"
              required
              :disabled="manager.busy"
              placeholder="例如：日常服规则、开荒阶段限制"
              autocomplete="off"
            />
          </div>
          <div class="origin-summary">
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <circle cx="10" cy="10" r="7.5" />
              <path d="M10 9v5M10 6h.01" /></svg
            ><span>{{
              source === "default"
                ? "使用内置进度规则创建，可在创建后继续调整。"
                : source === "blank"
                  ? "规则列表为空，检测默认关闭。"
                  : `将复制 ${copying?.count || 0} 条规则，分布于 ${copying?.groups || 0} 个进度。`
            }}</span>
          </div>
          <p v-if="manager.error" class="preset-error" role="alert">
            {{ manager.error }}
          </p>
        </div>
        <footer class="preset-form-footer">
          <small>创建后自动选中，保存后才生效。</small>
          <div>
            <button
              type="button"
              :disabled="manager.busy"
              @click="opened = false"
            >
              取消</button
            ><button
              type="submit"
              class="preset-confirm"
              :disabled="
                manager.busy || !name.trim() || (source === 'copy' && !copying)
              "
            >
              {{ manager.busy ? "正在创建…" : "创建配置" }}
            </button>
          </div>
        </footer>
      </form>
    </UiModal>
  </section>
</template>

<style scoped>
.preset-bar {
  flex-shrink: 0;
  padding: 14px;
  border: 1px solid var(--border-light);
  border-radius: 12px;
  background: var(--bg-card);
  color: var(--text-primary);
}
.preset-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}
.main-preset-picker {
  flex: 1;
  max-width: 540px;
}
.preset-bar .preset-new {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  flex-shrink: 0;
  padding: 10px 14px;
  border: 1px solid
    color-mix(in srgb, var(--accent-primary) 35%, var(--border-light));
  border-radius: 8px;
  background: color-mix(in srgb, var(--accent-primary) 8%, var(--bg-card));
  color: var(--accent-primary);
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.preset-bar .preset-new:hover:not(:disabled) {
  border-color: var(--accent-primary);
  background: color-mix(in srgb, var(--accent-primary) 13%, var(--bg-card));
}
svg {
  fill: none;
  stroke: currentColor;
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.preset-new svg {
  width: 16px;
  height: 16px;
}
.preset-hint {
  margin: 9px 2px 0;
  font-size: 11px;
  line-height: 1.6;
  color: var(--text-muted);
}
.preset-hint span + span,
.preset-hint > span:not(:first-child) {
  margin-left: 4px;
}
.preset-error {
  margin: 10px 0 0;
  color: #ef4444;
  font-size: 12px;
  overflow-wrap: anywhere;
}
.preset-form {
  display: flex;
  flex-direction: column;
  gap: 18px;
  max-height: calc(90dvh - 126px);
  min-height: 0;
  overflow: hidden;
}
.preset-form-body {
  display: grid;
  gap: 22px;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 4px;
  scrollbar-width: thin;
  scrollbar-color: var(--border-light) transparent;
}
.preset-form-body::-webkit-scrollbar {
  width: 5px;
}
.preset-form-body::-webkit-scrollbar-thumb {
  border-radius: 8px;
  background: var(--border-light);
}
.preset-form-body::-webkit-scrollbar-track {
  background: transparent;
}
.preset-origin {
  border: 0;
  padding: 0;
  margin: 0;
  min-width: 0;
}
.preset-origin legend {
  margin-bottom: 12px;
  padding: 0;
  font-size: 12px;
  font-weight: 600;
}
.origin-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}
.origin-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 14px;
  box-sizing: border-box;
  min-width: 0;
  margin: 0;
  padding: 16px;
  border: 1px solid var(--border-light);
  border-radius: 10px;
  background: var(--bg-input);
  cursor: pointer;
  transition:
    border-color 0.15s,
    background 0.15s;
}
.origin-card:hover {
  border-color: color-mix(
    in srgb,
    var(--accent-primary) 60%,
    var(--border-light)
  );
}
.origin-card.active {
  border-color: var(--accent-primary);
  background: color-mix(in srgb, var(--accent-primary) 8%, var(--bg-card));
  box-shadow: 0 0 0 1px
    color-mix(in srgb, var(--accent-primary) 15%, transparent);
}
.origin-card input {
  position: absolute;
  opacity: 0;
  width: 1px;
  height: 1px;
  margin: 0;
}
.origin-card:has(input:focus-visible) {
  outline: 2px solid var(--accent-primary);
  outline-offset: 3px;
}
.origin-card .origin-icon {
  width: 24px;
  height: 24px;
  color: var(--text-muted);
}
.origin-card.active .origin-icon {
  color: var(--accent-primary);
}
.origin-copy {
  display: grid;
  gap: 6px;
}
.origin-copy strong {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}
.origin-copy small {
  font-size: 11px;
  color: var(--text-muted);
}
.origin-radio {
  position: absolute;
  top: 16px;
  right: 14px;
  display: grid;
  place-items: center;
  width: 14px;
  height: 14px;
  border: 1px solid var(--border-light);
  border-radius: 50%;
}
.active .origin-radio {
  border-color: var(--accent-primary);
}
.origin-radio i {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent-primary);
}
.preset-field {
  display: grid;
  gap: 9px;
  min-width: 0;
}
.preset-field > label {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  margin: 0;
  font-size: 12px;
  font-weight: 600;
}
.preset-field > label span {
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 400;
}
.preset-field > small {
  color: var(--text-muted);
  font-size: 11px;
  line-height: 1.7;
}
.preset-name {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  padding: 11px 12px;
  border: 1px solid var(--border-light);
  border-radius: 8px;
  background: var(--bg-input);
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
}
.origin-summary {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 11px 12px;
  border-radius: 8px;
  background: var(--bg-input);
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.7;
}
.origin-summary svg {
  width: 16px;
  height: 16px;
  margin-top: 2px;
  flex-shrink: 0;
}
.preset-form-footer {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
  border-top: 1px solid var(--border-light);
  padding-top: 18px;
}
.preset-form-footer > small {
  font-size: 11px;
  color: var(--text-muted);
  line-height: 1.6;
}
.preset-form-footer > div {
  display: flex;
  gap: 8px;
  margin-left: auto;
}
.preset-form-footer button,
.preset-error button {
  padding: 9px 15px;
  border: 1px solid var(--border-light);
  border-radius: 8px;
  background: var(--bg-input);
  color: var(--text-primary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.preset-form-footer button:hover:not(:disabled) {
  border-color: var(--accent-primary);
  background: var(--bg-card);
}
.preset-form-footer .preset-confirm,
.preset-form-footer .preset-confirm:hover:not(:disabled) {
  border-color: var(--accent-primary);
  background: var(--accent-primary);
  color: white;
}
.preset-form-footer .preset-confirm:hover:not(:disabled) {
  filter: brightness(1.08);
}
button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
button:focus-visible,
.preset-name:focus-visible {
  outline: 2px solid var(--accent-primary);
  outline-offset: 2px;
}
@media (max-width: 600px) {
  .preset-bar {
    padding: 10px;
  }
  .preset-toolbar {
    gap: 8px;
    flex-wrap: wrap;
  }
  .main-preset-picker {
    flex-basis: 100%;
  }
  .preset-bar .preset-new {
    width: 100%;
    padding: 8px 12px;
  }
  .origin-grid {
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
  }
  .origin-card {
    flex-direction: row;
    align-items: center;
    gap: 12px;
    padding: 12px 34px 12px 12px;
  }
  .origin-card .origin-icon {
    width: 22px;
    height: 22px;
    flex-shrink: 0;
  }
  .origin-copy {
    gap: 4px;
  }
  .origin-radio {
    top: 50%;
    transform: translateY(-50%);
  }
  .preset-form {
    max-height: calc(90dvh - 114px);
    gap: 14px;
  }
  .preset-form-body {
    gap: 18px;
  }
}
</style>
