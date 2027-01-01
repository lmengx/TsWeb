<script setup>
import { computed, nextTick, ref, watch } from "vue";
import BanDurationPicker from "./BanDurationPicker.vue";
import { validBanDuration } from "../utils/banDuration.js";
import RuleCommandEditor from "./RuleCommandEditor.vue";
import RuleLocator from "./RuleLocator.vue";

const props = defineProps({
  config: { type: Object, required: true },
  saved: { type: Object, default: null },
  progresses: { type: Array, required: true },
  kind: { type: String, default: "item" },
  dirty: Boolean,
  saveScope: { type: String, default: '保存本页全部配置' },
  bossImage: { type: Function, required: true },
  catalog: { type: Object, required: true },
  ruleImage: { type: Function, required: true },
  templates: { type: Array, default: () => [] },
});
const emit = defineEmits(["add", "search", "remove", "image-error"]);
const workspace = ref(null);
const selected = ref(props.progresses[0]);
const scrollArea = ref(null);
const noun = computed(() => (props.kind === "item" ? "物品" : "弹幕"));
const ruleName = (id) => props.catalog[id]?.chinese || props.catalog[id]?.name || props.catalog[id]?.english;
const rules = computed(
  () => props.config.restrictionsMap[selected.value] || [],
);
const count = (progress) => props.config.restrictionsMap[progress]?.length || 0;
const modifiedProgresses = computed(
  () =>
    new Set(
      props.progresses.filter(
        (progress) =>
          JSON.stringify(props.config.restrictionsMap[progress] || []) !==
          JSON.stringify(props.saved?.restrictionsMap[progress] || []),
      ),
    ),
);
const changed = (progress) => modifiedProgresses.value.has(progress);
const changedCount = computed(() => modifiedProgresses.value.size);
const total = computed(() =>
  Object.values(props.config.restrictionsMap).reduce(
    (sum, list) => sum + list.length,
    0,
  ),
);
const customDrafts = new WeakMap();
const keys = new WeakMap();
let nextKey = 0;
function ruleKey(rule) {
  if (!keys.has(rule)) keys.set(rule, ++nextKey);
  return keys.get(rule);
}
const quick = (method) => ["ban", "kick", "log"].includes(method);
function setMethod(rule, method) {
  if (!quick(rule.method))
    customDrafts.set(rule, rule.method === "command" ? "" : rule.method);
  rule.method = method === "command" ? (customDrafts.get(rule) ?? "") : method;
}
watch(selected, () => {
  if (scrollArea.value) scrollArea.value.scrollTop = 0;
});
async function locate({ progress, rule }) {
  selected.value = progress;
  await nextTick();
  const index = rules.value.indexOf(rule);
  const card = scrollArea.value?.querySelectorAll(".rule-card")[index];
  if (!card) return;
  workspace.value.querySelector(".boss-card.selected")?.scrollIntoView?.({ block: "nearest" });
  card.focus({ preventScroll: true });
  // Tall cards can exceed the visible grid. Keep the name and ID at the top.
  card.scrollIntoView?.({ block: "start", inline: "nearest" });
}
async function validate() {
  for (const progress of props.progresses) {
    const list = props.config.restrictionsMap[progress] || [];
    const invalid = list.find(
      (rule) =>
        (rule.method === "ban" && !validBanDuration(rule.banDurationMinutes ?? 0)) ||
        (!quick(rule.method) && (!rule.method?.trim() || rule.method.trim() === "command")),
    );
    if (invalid) {
      selected.value = progress;
      await nextTick();
      const index = list.indexOf(invalid);
      const input = workspace.value
        ?.querySelectorAll(".rule-card")
        [index]?.querySelector(invalid.method === "ban" ? ".custom-duration input" : "textarea");
      input?.focus();
      input?.scrollIntoView?.({ block: "nearest" });
      return invalid.method === "ban"
        ? `「${progress}」的封禁时长无效，请输入正整数时长，最长 3650 天。`
        : `「${progress}」有未填写的命令，请选择模板或输入执行命令。`;
    }
  }
  return "";
}
defineExpose({ validate });
</script>

<template>
  <div ref="workspace" class="boss-rule-workspace">
    <div class="boss-rail" role="complementary" aria-label="Boss 与游戏进度">
      <div class="rail-heading">
        <strong>Boss / 游戏进度</strong><span>{{ total }} 条规则</span>
      </div>
      <nav class="boss-list" aria-label="选择 Boss">
        <button
          v-for="progress in progresses"
          :key="progress"
          type="button"
          class="boss-card"
          :class="{
            selected: selected === progress,
            modified: changed(progress),
          }"
          :aria-current="selected === progress ? 'true' : undefined"
          :data-progress="progress"
          @click="selected = progress"
        >
          <span class="boss-icon"
            ><img
              v-if="bossImage(progress)"
              :src="bossImage(progress)"
              alt=""
            /><span v-else>∞</span></span
          >
          <span class="boss-label"
            ><span>{{ progress }}</span
            ><span v-if="changed(progress)" class="boss-modified"
              ><i />未保存</span
            ></span
          >
          <span class="boss-count" :aria-label="count(progress) + ' 条规则'">{{
            count(progress)
          }}</span>
        </button>
      </nav>
    </div>
    <section class="rule-workspace" :aria-label="selected + '的规则'">
      <header class="workspace-heading">
        <div>
          <p>{{ noun }}限制</p>
          <h3>
            {{ selected }}
            <span class="heading-count">{{ rules.length }} 条</span>
          </h3>
        </div>
        <RuleLocator
          :noun="noun"
          :progresses="progresses"
          :restrictions="config.restrictionsMap"
          :catalog="catalog"
          @locate="locate"
        />
        <button type="button" class="add-rule" @click="emit('add', selected)">
          ＋ 添加{{ noun }}
        </button>
      </header>
      <div v-if="changed(selected)" class="current-modified">
        <i />当前 Boss 有未保存的修改
      </div>
      <div ref="scrollArea" class="rules-scroll">
        <div v-if="rules.length" class="rule-grid" :key="selected">
          <article
            v-for="(rule, index) in rules"
            :key="ruleKey(rule)"
            class="rule-card"
            tabindex="-1"
            :class="'action-' + (quick(rule.method) ? rule.method : 'command')"
          >
            <div class="rule-heading">
              <button
                type="button"
                class="rule-identity"
                :title="catalog[rule.id]?.detail || ('重新选择' + noun)"
                @click="emit('search', selected, index)"
              >
                <span class="rule-icon"
                  ><img
                    v-if="ruleImage(rule.id)"
                    :src="ruleImage(rule.id)"
                    alt=""
                    @error="emit('image-error', rule.id)"
                  /><span v-else>?</span></span
                >
                <span class="rule-name"
                  ><strong>{{ ruleName(rule.id) || "未知" + noun }}</strong
                  ><small>{{ catalog[rule.id]?.label || ('点击更换' + noun) }}</small></span
                >
              </button>
              <button
                type="button"
                class="remove-rule"
                :aria-label="'移除' + (ruleName(rule.id) || noun)"
                @click="emit('remove', selected, index)"
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  aria-hidden="true"
                  focusable="false"
                >
                  <path d="m6 6 12 12M18 6 6 18" />
                </svg>
              </button>
            </div>
            <div class="rule-fields">
              <label
                ><span>{{ noun }} ID</span
                ><input
                  class="rule-id"
                  type="number"
                  min="0"
                  v-model.number="rule.id"
              /></label>
              <label v-if="kind === 'item'"
                ><span>最大数量</span
                ><input
                  class="rule-stack"
                  type="number"
                  min="0"
                  v-model.number="rule.stack"
              /></label>
            </div>
            <div class="rule-methods" aria-label="处理方式">
              <button
                v-for="action in [
                  { id: 'log', name: '记录' },
                  { id: 'kick', name: '踢出' },
                  { id: 'ban', name: '封禁' },
                  { id: 'command', name: '命令' },
                ]"
                :key="action.id"
                type="button"
                :data-action="action.id"
                :aria-pressed="
                  action.id === 'command'
                    ? !quick(rule.method)
                    : rule.method === action.id
                "
                :class="{
                  active:
                    action.id === 'command'
                      ? !quick(rule.method)
                      : rule.method === action.id,
                }"
                @click="setMethod(rule, action.id)"
              >
                {{ action.name }}
              </button>
            </div>
            <BanDurationPicker v-if="rule.method === 'ban'" v-model="rule.banDurationMinutes" />
            <RuleCommandEditor
              v-if="!quick(rule.method)"
              v-model="rule.method"
              :kind="kind"
              :templates="templates"
            />
          </article>
        </div>
        <div v-else class="empty-rules">
          <span class="empty-symbol">＋</span
          ><strong>这个进度还没有{{ noun }}规则</strong>
          <p>添加后，规则只会归入「{{ selected }}」。</p>
          <button type="button" class="add-rule" @click="emit('add', selected)">
            添加第一条规则
          </button>
        </div>
      </div>
      <footer class="workspace-footer">
        <div class="save-state" :class="{ dirty }" role="status">
          <span class="state-dot" /><strong>{{
            dirty ? "有修改未保存" : "配置已同步"
          }}</strong
          ><small>{{
            changedCount
              ? changedCount + " 个进度有改动 · " + saveScope
              : saveScope
          }}</small>
        </div>
        <div class="save-actions"><slot name="actions" /></div>
        <div class="save-error"><slot name="error" /></div>
      </footer>
    </section>
  </div>
</template>

<style scoped>
.boss-rule-workspace {
  display: grid;
  grid-template-columns: 214px minmax(0, 1fr);
  height: clamp(460px, calc(100dvh - 245px), 850px);
  border: 1px solid var(--border-light);
  border-radius: 16px;
  overflow: hidden;
  background: var(--bg-primary);
  color: var(--text-primary);
}
.boss-rule-workspace * {
  box-sizing: border-box;
}
.boss-rail {
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-right: 1px solid var(--border-light);
  background: var(--bg-card);
}
.rail-heading {
  display: grid;
  gap: 5px;
  padding: 19px 16px;
  border-bottom: 1px solid var(--border-light);
  font-size: 13px;
}
.rail-heading span {
  color: var(--text-muted);
  font-size: 11px;
}
.boss-list {
  overflow-y: auto;
  padding: 8px;
}
.boss-card {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 56px;
  padding: 9px;
  margin: 3px 0;
  border: 1px solid transparent;
  border-radius: 10px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  text-align: left;
  font: inherit;
}
.boss-card:hover {
  background: var(--bg-primary);
}
.boss-card.selected {
  background: color-mix(in srgb, var(--accent-primary) 12%, var(--bg-card));
  border-color: var(--accent-primary);
  color: var(--text-primary);
}
.boss-card.modified {
  box-shadow: inset 3px 0 #f59e0b;
}
.boss-icon {
  display: grid;
  place-items: center;
  flex: 0 0 30px;
  height: 34px;
  font-size: 25px;
  color: var(--accent-primary);
}
.boss-icon img {
  max-width: 30px;
  max-height: 32px;
  object-fit: contain;
  image-rendering: pixelated;
}
.boss-label {
  display: grid;
  gap: 5px;
  min-width: 0;
  flex: 1;
  font-size: 12px;
  overflow-wrap: anywhere;
}
.boss-count {
  min-width: 25px;
  padding: 3px 6px;
  border: 1px solid var(--border-light);
  border-radius: 6px;
  background: var(--bg-primary);
  text-align: center;
  font-size: 11px;
}
.boss-modified {
  display: flex;
  align-items: center;
  gap: 5px;
  color: var(--warn, #fbbf24);
  font-size: 10px;
  font-weight: 700;
}
.boss-modified i,
.current-modified i {
  width: 8px;
  height: 8px;
  flex: 0 0 8px;
  background: #f59e0b;
  border-radius: 50%;
  box-shadow: 0 0 0 3px #f59e0b26;
}
.rule-workspace {
  container-type: size;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}
.workspace-heading {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  padding: 18px 22px;
  border-bottom: 1px solid var(--border-light);
  background: var(--bg-card);
}
.workspace-heading p {
  margin: 0 0 5px;
  color: var(--text-muted);
  font-size: 11px;
}
.workspace-heading h3 {
  margin: 0;
  font-size: 19px;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}
.heading-count {
  padding: 3px 8px;
  background: var(--bg-primary);
  color: var(--text-muted);
  border-radius: 6px;
  font-size: 11px;
  font-weight: 400;
}
.add-rule {
  padding: 9px 13px;
  border: 1px solid var(--accent-primary);
  border-radius: 8px;
  background: var(--accent-primary);
  color: #fff;
  cursor: pointer;
  font-size: 12px;
}
.current-modified {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 10px 22px;
  border-bottom: 1px solid #f59e0b66;
  background: #f59e0b14;
  color: var(--text-primary);
  font-size: 12px;
}
.rules-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 18px;
}
.rule-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
  align-items: start;
}
.rule-card {
  scroll-margin-top: 8px;
  min-width: 0;
  display: grid;
  gap: 14px;
  padding: 15px;
  background: var(--bg-card);
  border: 1px solid var(--border-light);
  border-top: 3px solid #eab308;
  border-radius: 12px;
}
.rule-card.action-kick {
  border-top-color: #f97316;
}
.rule-card.action-ban {
  border-top-color: #ef4444;
}
.rule-card.action-command {
  border-top-color: #8b5cf6;
}
.rule-card:focus {
  outline: 2px solid var(--accent-primary);
  outline-offset: 2px;
  background: color-mix(in srgb, var(--accent-primary) 8%, var(--bg-card));
}
.rule-heading {
  display: flex;
  align-items: center;
  gap: 8px;
}
.rule-identity {
  display: flex;
  gap: 12px;
  align-items: center;
  min-width: 0;
  flex: 1;
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--text-primary);
  cursor: pointer;
  text-align: left;
}
.rule-icon {
  display: grid;
  place-items: center;
  flex: 0 0 46px;
  height: 46px;
  background: var(--bg-primary);
  border: 1px solid var(--border-light);
  border-radius: 10px;
}
.rule-icon img {
  max-width: 34px;
  max-height: 34px;
  object-fit: contain;
  image-rendering: pixelated;
}
.rule-name {
  min-width: 0;
  display: grid;
  gap: 6px;
}
.rule-name strong {
  font-size: 13px;
  overflow-wrap: anywhere;
}
.rule-name small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-muted);
  font-size: 10px;
}
.remove-rule {
  display: grid;
  place-items: center;
  align-self: center;
  flex: 0 0 30px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  line-height: 1;
  width: 30px;
  height: 30px;
  cursor: pointer;
}
.rule-heading .remove-rule:hover {
  color: #ef4444;
  border-color: #ef444466;
  background: #ef444414;
}
.rule-fields {
  display: flex;
  gap: 12px;
}
.rule-fields label {
  display: grid;
  gap: 7px;
  min-width: 0;
  flex: 1;
  color: var(--text-muted);
  font-size: 11px;
}
.rule-fields input {
  width: 100%;
  min-width: 0;
  padding: 9px 10px;
  border: 1px solid var(--border-light);
  border-radius: 7px;
  background: var(--bg-input);
  color: var(--text-primary);
  font-size: 13px;
}
.rule-methods {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 5px;
}
.rule-methods button {
  min-width: 0;
  border: 1px solid var(--border-light);
  border-radius: 6px;
  padding: 8px 0;
  background: var(--bg-primary);
  color: var(--text-muted);
  cursor: pointer;
  font-size: 12px;
}
.rule-methods button.active {
  border-color: var(--accent-primary);
  color: var(--accent-primary);
  background: color-mix(in srgb, var(--accent-primary) 10%, var(--bg-card));
}
.empty-rules {
  min-height: 230px;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-direction: column;
  gap: 10px;
  text-align: center;
}
.empty-symbol {
  font-size: 36px;
  color: var(--text-muted);
}
.empty-rules strong {
  font-size: 14px;
}
.empty-rules p {
  margin: 0 0 8px;
  font-size: 12px;
  color: var(--text-muted);
}
.workspace-footer {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  padding: 14px 18px;
  background: var(--bg-card);
  border-top: 1px solid var(--border-light);
  box-shadow: 0 -6px 20px #00000008;
}
.save-state {
  display: grid;
  grid-template-columns: 12px 1fr;
  gap: 4px 8px;
  flex: 1;
  min-width: 130px;
  color: var(--text-muted);
  font-size: 12px;
}
.save-state small {
  grid-column: 2;
  font-size: 10px;
  line-height: 1.6;
}
.state-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #22c55e;
  align-self: center;
}
.save-state.dirty {
  color: var(--text-primary);
}
.save-state.dirty .state-dot {
  width: 11px;
  height: 11px;
  background: #f59e0b;
  box-shadow: 0 0 0 4px #f59e0b30;
}
.save-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.save-error:empty {
  display: none;
}
.save-error {
  width: 100%;
}
button:focus-visible {
  outline: 2px solid var(--accent-primary);
  outline-offset: 2px;
}
@media (max-width: 1100px) {
  .rule-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (max-width: 600px) {
  .boss-rule-workspace {
    grid-template-columns: 110px minmax(0, 1fr);
    height: max(480px, calc(100dvh - 210px));
  }
  .rail-heading {
    padding: 14px 8px;
    font-size: 11px;
  }
  .boss-list {
    padding: 4px;
  }
  .boss-card {
    gap: 5px;
    padding: 8px 4px;
    flex-wrap: wrap;
  }
  .boss-icon {
    flex-basis: 22px;
  }
  .boss-icon img {
    max-width: 22px;
    max-height: 28px;
  }
  .boss-label {
    font-size: 10px;
  }
  .boss-count {
    position: absolute;
    left: 4px;
    bottom: 0;
    min-width: 17px;
    padding: 0 3px;
    font-size: 9px;
  }
  .boss-card {
    min-height: 62px;
  }
  .boss-modified {
    font-size: 9px;
    gap: 4px;
  }
  .boss-modified i {
    width: 6px;
    height: 6px;
    flex-basis: 6px;
  }
  .workspace-heading {
    padding: 12px;
  }
  .workspace-heading h3 {
    font-size: 16px;
  }
  .rules-scroll {
    padding: 8px;
  }
  .rule-card {
    padding: 10px;
    gap: 12px;
  }
  .rule-heading {
    gap: 0;
  }
  .rule-identity {
    gap: 6px;
  }
  .rule-icon {
    flex-basis: 32px;
    height: 36px;
  }
  .rule-icon img {
    max-width: 26px;
    max-height: 28px;
  }
  .rule-name strong {
    font-size: 12px;
  }
  .rule-methods {
    gap: 3px;
  }
  .rule-methods button {
    font-size: 10px;
  }
  .workspace-footer {
    padding: 12px;
    gap: 10px;
  }
  .save-actions {
    width: 100%;
  }
  .current-modified {
    padding: 10px 12px;
    font-size: 11px;
  }
  .rule-fields {
    gap: 7px;
  }
}
@container (max-width: 540px) {
  .workspace-heading {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    padding: 8px;
    gap: 6px;
  }
  .workspace-heading p {
    display: none;
  }
  .workspace-heading h3 {
    font-size: 14px;
    gap: 5px;
  }
  .workspace-heading .add-rule {
    padding: 6px;
    font-size: 11px;
  }
}
@container (max-width: 270px) {
  .heading-count {
    display: none;
  }
  .workspace-footer {
    padding: 8px;
    gap: 6px;
  }
  .rules-scroll {
    padding: 8px;
  }
}
@container (max-height: 380px) and (max-width: 360px) {
  .workspace-footer {
    padding: 6px;
  }
  .save-state {
    gap: 0 6px;
  }
  .save-state small {
    line-height: 1.2;
  }
}
</style>
